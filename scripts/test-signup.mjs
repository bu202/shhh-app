// 회원가입 · 가입 state · 정책 기록. `node scripts/test-signup.mjs`
//
// worker/index.js 를 **그대로 불러** 진짜 sqlite(D1 셰임) 위에서 돌린다.
// 여기가 틀리면 증상이 「약관을 본 적 없는 사람의 수락 기록이 남는다」라서 사람 눈에 안 보인다.
//
// 설계서 §13-5 의 T18~T21 · T23~T35 · T48 을 구현한다(T22 는 test-policies.mjs).
// ⚠️ **가장 먼저 온다.** 운영 코드는 `crypto.subtle.timingSafeEqual()` 을 부르는데
//    Node 에는 그 메서드가 없다 — 어댑터는 `scripts/` 에만 살고 배포되지 않는다.
import "./_workers-shim.mjs";
import "./_build-contract.mjs";   // 요청에 빌드 계약을 붙인다(위협 80 · 테스트 전용)
import assert from "node:assert";
import worker, {
  createAccountWithPolicy, findUser, newSession, requiredPolicyKinds, REQUIRED_POLICY_EVENTS,
  makeSignupState, takeSignupState, stateTombstone,
  checkAuthResult, AUTH_RESULT_FIELDS, AUTH_RESULT_PENDING, AUTH_FAIL,
} from "../worker/index.js";
import { POLICY_BUNDLE } from "../worker/policies.js";
import { TURNSTILE_ACTION, providerPossible } from "../worker/index.js";
import { makeD1, makeLedger, withLatency, asRequest } from "./_d1.mjs";
import { createHash } from "node:crypto";
import fs from "node:fs";

// 서버가 state 에 싣는 표 해시와 **같은 계산**이다(b64u(SHA-256(txn))).
// 여기서 다르게 계산하면 규칙이 두 벌이 되어, 서버가 바뀌어도 테스트는 옛 규칙을 통과시킨다.
const txnHash = (txn) => createHash("sha256").update(txn).digest("base64url");

const ORIGIN = "https://app.test";
// 32바이트. 길이가 다르면 서버가 fail-closed 다(아래 A 묶음이 잰다).
const KEY32 = Buffer.from(Uint8Array.from({ length: 32 }, (_, i) => i + 7)).toString("base64url");
let n = 0;
const t = (m) => { n++; return m; };

function makeEnv(extra = {}) {
  return {
    APP_ORIGIN: ORIGIN,
    STATE_KEY: "test-signing-key", RL_KEY: "test-rl-key",
    // ⚠️ **로컬 전용 남용 방어 스위치**(2026-08-20 · 위협 50). 없으면 계정 라우트가 DB 를
    //    만지기 전에 503 이다 — 그 상태는 `test-stage34-closeout.mjs` T63-a 가 따로 잰다.
    //    이 값으로는 `/ready` 가 **절대** 200 이 되지 않는다(엣지 바인딩이라야 ready 다).
    DEV_RATE_LIMIT: "1",
    SIGNUP_STATE_KEY: KEY32, TOMBSTONE_KEY: "test-tombstone-key", DELETION_KEY: "test-deletion-key",
    SESSION_ENVELOPE_KEY: "test-session-envelope-key",
    // 사람 확인(2026-08-22 · 결정 3). 없으면 가입이 503 이다 — 그 상태는 F 블록이 따로 잰다.
    TURNSTILE_SECRET: "test-turnstile-secret", TURNSTILE_SITE_KEY: "0xTEST",
    KAKAO_ID: "id", KAKAO_SECRET: "s", NAVER_ID: "id", NAVER_SECRET: "s",
    DB: makeD1(), LEDGER: makeLedger(), ...extra,
  };
}
const rows = (env, sql, ...a) => env.DB._db.prepare(sql).all(...a);
const count = (env, table, where = "", ...a) =>
  env.DB._db.prepare(`SELECT COUNT(*) n FROM ${table} ${where}`).get(...a).n;

// 제공자 서버를 부르지 않는다. **부른 횟수를 센다** — 「거부가 외부 호출 앞에서 일어났나」가
// 여러 테스트의 핵심 단언이라, 세지 않으면 "부르고 나서 버렸다"와 구분이 안 된다.
let providerCalls = 0;
const withProvider = async (subject, fn) => {
  const real = globalThis.fetch;
  providerCalls = 0;
  globalThis.fetch = async (url, init) => {
    if (String(url).includes("challenges.cloudflare.com")) {
      turnstile.calls++;
      return new Response(JSON.stringify(turnstile.answer), { headers: { "Content-Type": "application/json" } });
    }
    providerCalls++;
    return new Response(JSON.stringify(String(url).includes("token")
      ? { access_token: "tok" }
      : { id: subject, sub: subject, response: { id: subject } }),
      { headers: { "Content-Type": "application/json" } });
  };
  try { return await fn(); } finally { globalThis.fetch = real; }
};

let ip = 0;
const asBrowser = (h = {}) => ({ ...h, "CF-Connecting-IP": `203.0.113.${(++ip % 250) + 1}` });

// Turnstile 검증 서버 대역. **부른 횟수와 마지막 본문을 기록한다** — 「거부가 외부 호출 앞에서
// 일어났나」와 「토큰을 실제로 보냈나」가 여러 단언의 핵심이다.
// ⚠️ 기본 답은 **실제 성공 응답의 모양**이다 — `success` 만 있는 답을 기본으로 두면
//    「action·hostname 을 안 보는 서버」가 그대로 통과한다(공식 문서: Validate the action
//    and hostname when specified). 그 둘이 빠지거나 어긋난 답은 아래 T70-b 가 넣어 본다.
export const TURNSTILE_HOST = new URL(ORIGIN).hostname;
export const turnstile = { calls: 0, last: null,
  answer: { success: true, action: "signup", hostname: TURNSTILE_HOST } };
const withTurnstile = (fn) => async (url, init) => {
  if (!String(url).includes("challenges.cloudflare.com")) return fn(url, init);
  turnstile.calls++;
  turnstile.last = String(init && init.body);
  return new Response(JSON.stringify(turnstile.answer), { headers: { "Content-Type": "application/json" } });
};

// 가입 시작 → { url, state, txn }. **진짜 라우트를 지난다** — 규칙을 테스트에 베끼지 않는다.
async function startSignup(env, body = {}, headers = {}) {
  const real = globalThis.fetch;
  globalThis.fetch = withTurnstile(real);
  const res = await worker.fetch(new Request(ORIGIN + "/api/signup/start", {
    method: "POST",
    headers: asBrowser({ Origin: ORIGIN, "Content-Type": "application/json", ...headers }),
    body: JSON.stringify({ provider: "kakao", terms: true, age14: true, pv: POLICY_BUNDLE.pv,
                           turnstile: "test-token", ...body }),
  }), env).finally(() => { globalThis.fetch = real; });
  const set = res.headers.get("Set-Cookie") || "";
  const j = await res.json().catch(() => null);
  return {
    status: res.status, body: j,
    state: j && j.url ? new URL(j.url).searchParams.get("state") : null,
    txn: (set.match(/shh_t=([^;]*)/) || [])[1] || "",
  };
}

// 콜백. 카카오 갈래(302)와 네이버 갈래(200 JSON)를 둘 다 쓸 수 있게.
const cb = (env, state, txn, code = "c" + Math.random(), provider = "kakao") =>
  worker.fetch(new Request(
    `https://api.test/cb/${provider}?code=${encodeURIComponent(code)}&state=${encodeURIComponent(state)}`,
    { headers: asBrowser(txn ? { Cookie: "shh_t=" + txn } : {}) }), env);

const hashOf = (loc) => (String(loc).split("#")[1] || "");

// ══ A. 가입 state 자체 (AES-256-GCM) ═════════════════════════════════════
{
  const env = makeEnv();
  const s1 = await makeSignupState(env, "kakao", { back: ORIGIN, pv: "p", occurredAt: 1, terms: true, age14: true });
  const s2 = await makeSignupState(env, "kakao", { back: ORIGIN, pv: "p", occurredAt: 1, terms: true, age14: true });

  // A1. **형식**을 고정한다. exp 가 헤더에 있어야 복호화 **전에** AAD 를 재구성할 수 있다 —
  //     5판 설계는 exp 를 암호문 안에만 두면서 AAD 에도 넣으라고 적어 모순이었다.
  assert.match(s1, /^v1\.\d+\.[\w-]+\.[\w-]+$/, t("A1: 가입 state 형식이 v1.<exp>.<nonce>.<ct> 가 아니다"));
  // A2. **로그인 state 와 접두사로 갈린다.** 콜백이 이 하나로 두 형식을 가른다.
  const login = new URL((await worker.fetch(new Request(
    "https://api.test/login/kakao?n=x", { headers: asBrowser() }), env)).headers.get("Location"))
    .searchParams.get("state");
  assert.ok(!login.startsWith("v1."), t("A2: 로그인 state 가 v1. 로 시작한다 — 두 형식을 못 가른다"));
  assert.ok(s1.startsWith("v1."), t("A2: 가입 state 가 v1. 로 시작하지 않는다"));

  // A3. ★ **평문이 들어 있지 않다.** 서명뿐이던 예전 방식이면 여기서 걸린다 —
  //     b64u 는 인코딩이지 암호화가 아니라, 약관 수락·연령 진술이 그대로 읽혔다.
  const decoded = Buffer.from(s1.split(".")[3].replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("latin1");
  for (const leak of ["age14", "terms", "occurredAt", POLICY_BUNDLE.pv, "true"])
    assert.ok(!decoded.includes(leak), t(`A3: 암호문에서 '${leak}' 가 읽힌다 — 암호화가 아니라 인코딩이다`));

  // A4. ★ **nonce 는 요청마다 다르다.** 같은 키로 nonce 를 두 번 쓰면 GCM 은 평문이 복원되고
  //     위조까지 가능해진다. 100개를 뽑아 전부 다른지 본다.
  const nonces = new Set();
  for (let i = 0; i < 100; i++) nonces.add((await makeSignupState(env, "kakao", { back: ORIGIN })).split(".")[2]);
  assert.equal(nonces.size, 100, t("A4: nonce 가 겹친다 — CSPRNG 가 아니거나 유도된 값이다"));
  assert.notEqual(s1, s2, t("A4: 같은 입력이 같은 암호문을 낸다"));

  // A5. 정상 복호화. 실은 값이 그대로 나온다.
  const p = await takeSignupState(env, s1, "kakao");
  assert.equal(p.pv, "p", t("A5: 복호화한 값이 다르다"));
  assert.equal(p.occurredAt, 1, t("A5: occurredAt 이 안 실렸다"));

  // A6. ★ **AAD 결속.** 암호문이 그대로여도 다른 제공자에서는 복호화가 실패한다.
  assert.equal(await takeSignupState(env, s1, "naver"), null, t("A6: 다른 제공자에서 가입 state 가 열렸다"));
  // 다른 오리진(= 다른 배포)에서도 안 열린다.
  assert.equal(await takeSignupState({ ...env, APP_ORIGIN: "https://evil.test" }, s1, "kakao"), null,
    t("A6: 다른 오리진에서 가입 state 가 열렸다"));

  // A7. ★ **헤더 exp 를 고치면 열리지 않는다.** AAD 에 exp 가 들어 있어서, 만료를 늘리려는
  //     시도가 그 자리에서 복호화 실패가 된다(안쪽 exp 와의 대조는 그 다음 방어다).
  const parts = s1.split(".");
  const stretched = [parts[0], String(Number(parts[1]) + 60e3), parts[2], parts[3]].join(".");
  assert.equal(await takeSignupState(env, stretched, "kakao"), null, t("A7: exp 를 늘렸는데 열렸다"));

  // A8. 모르는 버전·잘린 값·너무 긴 값은 거부.
  assert.equal(await takeSignupState(env, "v2." + parts.slice(1).join("."), "kakao"), null, t("A8: 모르는 버전이 통과했다"));
  assert.equal(await takeSignupState(env, parts.slice(0, 3).join("."), "kakao"), null, t("A8: 조각이 모자란데 통과했다"));
  assert.equal(await takeSignupState(env, "v1.1.a." + "x".repeat(4000), "kakao"), null, t("A8: 2048자 넘는 값이 통과했다"));
  assert.ok(s1.length <= 2048, t("A8: 우리가 만든 state 가 이미 2048자를 넘는다"));

  // A9. ★ **키가 32바이트가 아니면 fail-closed.** 짧은 키를 조용히 늘려 쓰면 키 강도가
  //     설정 실수에 좌우된다. 「어떻게든 돈다」가 가장 나쁜 자리다.
  for (const bad of ["short", Buffer.alloc(16).toString("base64url"), Buffer.alloc(64).toString("base64url")]) {
    await assert.rejects(() => makeSignupState({ ...env, SIGNUP_STATE_KEY: bad }, "kakao", {}),
      t(`A9: ${bad.length}자 키로 state 를 만들었다`));
  }
  await assert.rejects(() => makeSignupState({ ...env, SIGNUP_STATE_KEY: undefined }, "kakao", {}),
    t("A9: 키 없이 state 를 만들었다"));

  // A10. **키가 다르면 못 연다.** 다른 용도의 키를 겸용하고 있지 않은지 여기서 드러난다.
  const other = Buffer.alloc(32, 9).toString("base64url");
  assert.equal(await takeSignupState({ ...env, SIGNUP_STATE_KEY: other }, s1, "kakao"), null,
    t("A10: 다른 키로 가입 state 가 열렸다"));

  // A11. 소비 표식은 **전용 키 HMAC** 이고, 단순 SHA-256 이 아니다.
  const h1 = await stateTombstone(env, s1);
  const plainSha = Buffer.from(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s1)))
    .toString("base64url");
  assert.notEqual(h1, plainSha, t("A11: 소비 표식이 평문 SHA-256 이다 — state 를 본 사람이 행을 지목할 수 있다"));
  assert.notEqual(h1, await stateTombstone({ ...env, TOMBSTONE_KEY: "other" }, s1),
    t("A11: 키를 바꿔도 표식이 같다"));
  await assert.rejects(() => stateTombstone({ ...env, TOMBSTONE_KEY: undefined }, s1),
    t("A11: TOMBSTONE_KEY 없이 표식을 만들었다 — 평문 해시로 되돌아가면 안 된다"));
}

// ══ B. `POST /signup/start` 입력 검증 ════════════════════════════════════
{
  const env = makeEnv();
  // B1. 정상.
  const good = await startSignup(env);
  assert.equal(good.status, 200, t("B1: 정상 가입 시작이 막혔다"));
  assert.ok(good.state && good.txn, t("B1: state 나 표가 안 왔다"));
  assert.ok(good.body.url.startsWith("https://kauth.kakao.com/"), t("B1: 제공자 주소가 아니다"));

  // B2. ★ **필수 항목이 없거나 false 면 거부.** 「값이 있으면 통과」로 만들면 `age14: 0` 이 지나간다.
  for (const bad of [{ terms: false }, { age14: false }, { terms: undefined }, { age14: undefined },
                     { terms: "true" }, { age14: 1 }, { age14: "y" }]) {
    const r = await startSignup(env, bad);
    assert.equal(r.status, 400, t(`B2: ${JSON.stringify(bad)} 로 가입이 시작됐다`));
    assert.equal(r.body.url, undefined, t("B2: 거부했는데 제공자 주소를 돌려줬다"));
  }
  // B3. **거부는 아무것도 만들지 않는다.**
  assert.equal(count(env, "users"), 0, t("B3: 가입 시작만으로 계정이 생겼다"));
  assert.equal(count(env, "policy_events"), 0, t("B3: 가입 시작만으로 정책 기록이 생겼다"));
  assert.equal(count(env, "sessions"), 0, t("B3: 가입 시작만으로 세션이 생겼다"));
  assert.equal(count(env, "consumed_signup_states"), 0, t("B3: 가입 시작만으로 소비 표식이 생겼다"));

  // B4. Origin 이 없거나 남의 것이면 거부. (CSRF — 남의 사이트가 우리 가입을 시작시키지 못한다)
  for (const h of [{ Origin: undefined }, { Origin: "https://evil.test" }]) {
    const res = await worker.fetch(new Request(ORIGIN + "/api/signup/start", {
      method: "POST", headers: asBrowser({ "Content-Type": "application/json", ...h }),
      body: JSON.stringify({ provider: "kakao", terms: true, age14: true, pv: POLICY_BUNDLE.pv }),
    }), env);
    assert.equal(res.status, 403, t(`B4: Origin ${h.Origin} 으로 가입이 시작됐다`));
  }
  // B5. Content-Type 이 JSON 이 아니면 본문을 안 읽는다 → 필수 항목 없음으로 거부된다.
  const badCt = await startSignup(env, {}, { "Content-Type": "text/plain" });
  assert.equal(badCt.status, 400, t("B5: JSON 이 아닌 본문으로 가입이 시작됐다"));
  // B6. 없는 제공자.
  assert.equal((await startSignup(env, { provider: "facebook" })).status, 400, t("B6: 없는 제공자가 통과했다"));
  assert.equal((await startSignup(env, { provider: "__proto__" })).status, 400, t("B6: __proto__ 가 제공자로 통과했다"));
  // B7. ★ **정책 번들이 다르면 여기서 끝난다.** 제공자까지 갔다가 콜백에서 막으면 헛걸음이다.
  const stale = await startSignup(env, { pv: "0000deadbeef" });
  assert.equal(stale.status, 409, t("B7: 옛 pv 로 가입이 시작됐다"));
  assert.equal(stale.body.policyStale, true, t("B7: policyStale 을 안 알려준다"));
  // B8. 키가 없으면 가입을 **열지 않는다**(503). 이유는 밖으로 말하지 않는다.
  for (const k of ["SIGNUP_STATE_KEY", "TOMBSTONE_KEY"]) {
    const r = await startSignup({ ...env, [k]: undefined });
    assert.equal(r.status, 503, t(`B8: ${k} 없이 가입이 시작됐다`));
    assert.ok(!JSON.stringify(r.body).includes(k), t(`B8: 응답에 ${k} 이름이 새어 나왔다`));
  }
  // B9. 복귀 주소는 허용된 오리진만.
  assert.equal((await startSignup(env, { back: "https://evil.test/x" })).status, 400, t("B9: 남의 주소로 복귀가 허용됐다"));
  // B10. `/signup` 은 WRITE_ROUTES 에 없어서 **이중으로 세지 않는다**(전용 버킷 하나만 쓴다).
  //     ⚠️ 카운터는 **ledger** 다(2026-08-20 · 위협 49). 주 D1 을 세면 이제 언제나 0 이라
  //        「둘 이상 만들지 않았다」가 저절로 참이 되어 아무것도 재지 않는다.
  const rl = () => env.LEDGER._db.prepare("SELECT COUNT(*) n FROM rate_limits").get().n;
  const buckets = rl();
  await startSignup(env);
  assert.equal(rl() - buckets, 1, t(`B10: 가입 시작 한 번이 리미터 행을 ${rl() - buckets}개 만들었다`));
}

// ══ C. 정상 가입과 정책 기록 (T18 · T24 · T48) ═══════════════════════════
{
  const env = makeEnv();
  const s = await startSignup(env);
  const res = await withProvider("kko-1", () => cb(env, s.state, s.txn));

  // T18. 계정 1행 + 정책 기록 **N행**. 각 원소가 **정확히 한 번씩**.
  assert.equal(res.status, 302, t("T18: 정상 가입이 실패했다"));
  assert.match(hashOf(res.headers.get("Location")), /login=ok/, t("T18: 성공인데 실패로 돌아갔다"));
  assert.match(hashOf(res.headers.get("Location")), /new=1/, t("T18: 새 가입인데 알려주지 않는다"));
  assert.equal(count(env, "users"), 1, t("T18: 계정이 1행이 아니다"));
  assert.equal(count(env, "policy_events"), REQUIRED_POLICY_EVENTS, t("T18: 정책 기록이 N행이 아니다"));
  const ev = rows(env, "SELECT kind, action, document_version, occurred_at, recorded_at FROM policy_events");
  for (const [kind, action] of requiredPolicyKinds) {
    const hit = ev.filter((e) => e.kind === kind && e.action === action);
    assert.equal(hit.length, 1, t(`T18: ${kind}/${action} 이 정확히 한 번이 아니다(${hit.length}회)`));
    assert.equal(hit[0].document_version, POLICY_BUNDLE.docs[kind].hash,
      t(`T18: ${kind} 의 document_version 이 서버 상수와 다르다`));
  }
  // 집합 밖 이벤트 0.
  const allowed = new Set(requiredPolicyKinds.map(([k, a]) => k + "/" + a));
  for (const e of ev) assert.ok(allowed.has(e.kind + "/" + e.action), t(`T18: 집합 밖 이벤트 ${e.kind}/${e.action}`));
  // **두 시각이 다르다.** 하나로 뭉개면 「체크한 때」와 「기록된 때」를 나중에 복원할 수 없다.
  assert.ok(ev.every((e) => e.occurred_at <= e.recorded_at), t("T18: occurred_at 이 recorded_at 보다 늦다"));

  // T24. 소비 표식 1행 · 세션 1행. **표식이 정상 가입을 막지 않는다**(대조군).
  assert.equal(count(env, "consumed_signup_states"), 1, t("T24: 소비 표식이 1행이 아니다"));
  assert.equal(count(env, "sessions"), 1, t("T24: 세션이 안 생겼다"));
  // 표식에 **raw state 도 provider 정보도 없다.**
  const tomb = rows(env, "SELECT * FROM consumed_signup_states")[0];
  // 칸 목록은 다시 짠 뒤 모양(설계서 §9-2 ㄱ · 공사 도구)이다 — 늘어난 칸은 종류 · 표식 시각 · 무작위
  // 고유값 · 쪽지 만료뿐이고, 누가 가입했는지(제공자 · 회원번호 · 회원)는 여전히 없다.
  assert.equal(Object.keys(tomb).sort().join(","),
    "account_claim_nonce,account_claimed_at,expires_at,idv_claimed_at,key_version,kind,"
    + "last_message_expires_at,state_hash",
    t("T24: 소비 표식 표에 컬럼이 늘었다 — 이 표는 누가 가입했는지 몰라야 한다"));
  assert.equal(tomb.kind, "legacy", t("T24: 옛 코드의 넣기가 「옛 것」이 아니다"));
  assert.ok(!s.state.includes(tomb.state_hash) && !tomb.state_hash.includes(s.state.slice(0, 20)),
    t("T24: 표식이 raw state 를 담고 있다"));

  // T48. ★ **서로 무관한 정상 가입 두 건**이 같은 pv · **같은 occurred_at** 을 가져도 둘 다 성공한다.
  //      실패하면 누군가 `UNIQUE(pv, occurred_at)` 류의 제약을 넣었다는 뜻이고, 그 순간
  //      **같은 순간에 가입한 두 번째 사람이 막힌다.**
  const t0 = Date.now();
  for (const sub of ["same-ms-A", "same-ms-B"]) {
    const uid = await asRequest(env, (fe) => createAccountWithPolicy(fe, "naver", sub,
      { stateHash: "tomb-" + sub, stateExp: t0 + 600e3, occurredAt: t0, now: t0 }));
    assert.ok(uid, t(`T48: ${sub} 가입이 실패했다 — 같은 순간의 두 번째 가입이 막힌다`));
  }
  assert.equal(count(env, "users"), 3, t("T48: 계정이 3행이 아니다"));
  assert.equal(count(env, "policy_events"), REQUIRED_POLICY_EVENTS * 3, t("T48: 정책 기록이 3N행이 아니다"));
  // 스키마에 그런 인덱스가 **아예 없는지**도 함께 본다(테스트가 통과해도 인덱스가 생길 수 있다).
  for (const idx of env.DB._db.prepare("PRAGMA index_list(policy_events)").all()) {
    assert.equal(idx.unique, 0, t(`T48: policy_events 에 UNIQUE 인덱스가 있다: ${idx.name}`));
  }
}

// ══ D. 원자성 (T19 · T21 · T28) ══════════════════════════════════════════
// 문장 하나를 실패시켜 **batch 전체가 롤백되는지** 잰다. D1 의 batch 가 단일 트랜잭션이라는
// 전제를 문서로 믿지 않고 실제로 잰다 — 이 전제가 깨지면 「계정은 있는데 약관 기록이 없다」가 된다.
function failOn(db, needle) {
  const real = db.prepare.bind(db);
  return {
    ...db, _db: db._db,
    prepare: (sql) => {
      const st = real(sql);
      if (!sql.includes(needle)) return st;
      return { ...st, bind: (...a) => { st.bind(...a); return { run: async () => { throw new Error("injected"); },
        first: () => st.first(), all: () => st.all() }; } };
    },
    batch: db.batch.bind(db),
  };
}
{
  // T19 · T28. 정책 이벤트 하나를 강제 실패 → users 0 · policy_events 0 · 소비 표식 0.
  //   ⚠️ 표식만 남고 계정이 없으면 **사용자가 영영 그 state 로 가입하지 못한다.**
  const env = makeEnv();
  env.DB = failOn(env.DB, "INSERT INTO policy_events");
  await assert.rejects(() => asRequest(env, (fe) => createAccountWithPolicy(fe, "kakao", "atomic-1",
    { stateHash: "tomb-atomic", stateExp: Date.now() + 600e3, occurredAt: Date.now() })),
    t("T19: 이벤트가 실패했는데 예외가 안 났다"));
  assert.equal(count(env, "users"), 0, t("T19: 이벤트가 실패했는데 계정이 남았다"));
  assert.equal(count(env, "policy_events"), 0, t("T19: 부분 성공한 이벤트가 남았다"));
  assert.equal(count(env, "consumed_signup_states"), 0, t("T28: 계정은 없는데 소비 표식만 남았다"));
}
{
  // T21. 허용되지 않은 (kind, action) 조합은 **스키마 CHECK 가** 막는다.
  //      문서에만 있는 제약이 아니라 실제로 강제되는지 본다.
  const env = makeEnv();
  const db = env.DB._db;
  db.exec("INSERT INTO users (id,provider,provider_subject,session_version,created_at) VALUES ('u1','k','1',0,0)");
  for (const [kind, action] of [["age14", "accepted"], ["privacy", "accepted"], ["xborder", "accepted"],
                                ["terms", "presented"], ["terms", "withdrawn"]]) {
    assert.throws(() => db.exec(
      `INSERT INTO policy_events (user_id,kind,action,document_version,occurred_at,recorded_at)
       VALUES ('u1','${kind}','${action}','h',1,1)`),
      /CHECK/, t(`T21: ${kind}/${action} 이 들어갔다 — CHECK 가 안 걸렸다`));
  }
  assert.equal(count(env, "policy_events"), 0, t("T21: CHECK 위반 뒤에 행이 남았다"));
  // 허용된 셋은 들어간다(막는 쪽만 재면 「전부 막는 CHECK」도 통과한다).
  for (const [kind, action] of requiredPolicyKinds) {
    db.exec(`INSERT INTO policy_events (user_id,kind,action,document_version,occurred_at,recorded_at)
             VALUES ('u1','${kind}','${action}','h',1,1)`);
  }
  assert.equal(count(env, "policy_events"), REQUIRED_POLICY_EVENTS, t("T21: 허용된 조합이 막혔다"));
}
{
  // T20(적응). 원문 명세는 「같은 kind 를 두 번 담아 보낸다」인데, 이 구현에는 클라이언트가
  //   kind 를 보내는 자리가 **아예 없다** — 서버가 자기 집합을 순회한다. 그러므로 재는 것을 바꾼다:
  //   ① 서버 집합에 중복이 없다 ② 본문에 kind·이벤트를 끼워 넣어도 기록이 늘지 않는다.
  assert.equal(new Set(requiredPolicyKinds.map(([k]) => k)).size, requiredPolicyKinds.length,
    t("T20: 서버의 필수 정책 집합에 같은 kind 가 둘 있다"));
  const env = makeEnv();
  const s = await startSignup(env, {
    kinds: ["terms", "terms", "age14"], events: [{ kind: "terms", action: "accepted" }],
    policy_events: [{ kind: "xborder", action: "accepted" }],
  });
  await withProvider("inject-1", () => cb(env, s.state, s.txn));
  assert.equal(count(env, "policy_events"), REQUIRED_POLICY_EVENTS,
    t("T20: 본문에 끼워 넣은 항목이 기록에 반영됐다"));
  assert.equal(count(env, "policy_events", "WHERE kind = 'xborder'"), 0, t("T20: xborder 가 기록됐다"));
}

// ══ E. state 재사용 (T23 · T25~T31 · T35) ════════════════════════════════
{
  // T23. state 를 받은 뒤 **정책 번들이 바뀌면** 기록하지 않는다.
  const env = makeEnv();
  const s = await startSignup(env);
  // 서버 상수를 바꿀 수는 없으니, 반대로 **옛 pv 가 든 state** 를 직접 만들어 같은 상황을 만든다.
  const oldState = await makeSignupState(env, "kakao", {
    back: ORIGIN, pv: "0000staleaa", occurredAt: Date.now(), terms: true, age14: true, txn: txnHash(s.txn),
  });
  const r = await withProvider("stale-1", () => cb(env, oldState, s.txn));
  assert.equal(providerCalls, 0, t("T23: 옛 pv 인데 제공자를 불렀다 — 검사가 code 교환 뒤에 있다"));
  assert.match(hashOf(r.headers.get("Location")), /login=(stale|denied)/, t("T23: 옛 pv 가 통과했다"));
  assert.equal(count(env, "users"), 0, t("T23: 옛 pv 로 계정이 생겼다"));
  assert.equal(count(env, "policy_events"), 0, t("T23: 옛 pv 로 정책 기록이 생겼다"));
}
{
  // T25. **순차 재사용은 쿠키 삭제로 막힌다** — 소비 표식이 없어도 여기까지는 막혔다.
  //      그래서 T26·T27(동시)이 진짜 시험대다.
  const env = makeEnv();
  const s = await startSignup(env);
  await withProvider("seq-1", () => cb(env, s.state, s.txn));
  const before = { u: count(env, "users"), e: count(env, "policy_events"),
                   ss: count(env, "sessions"), c: count(env, "consumed_signup_states") };
  const again = await withProvider("seq-1", () => cb(env, s.state, ""));   // 표가 지워진 정상 브라우저
  assert.equal(providerCalls, 0, t("T25: 표 없이 왔는데 제공자를 불렀다"));
  assert.equal(again.status, 400, t("T25: 표 없는 재사용이 통과했다"));
  assert.deepEqual({ u: count(env, "users"), e: count(env, "policy_events"),
                     ss: count(env, "sessions"), c: count(env, "consumed_signup_states") }, before,
    t("T25: 순차 재사용이 무언가를 바꿨다"));

  // T29. 쿠키를 **수동으로 되돌려** bound() 를 통과시켜도 소비 표식이 막는다. fail-closed 다.
  const r = await withProvider("seq-1", () => cb(env, s.state, s.txn));
  assert.equal(r.status, 302, t("T29: 응답 형태가 바뀌었다"));
  assert.match(hashOf(r.headers.get("Location")), /login=used/, t("T29: 이미 쓴 state 가 다시 통했다"));
  assert.deepEqual({ u: count(env, "users"), e: count(env, "policy_events"),
                     c: count(env, "consumed_signup_states") },
    { u: before.u, e: before.e, c: before.c }, t("T29: 재소비가 무언가를 만들었다"));
}
{
  // T30. **다른 브라우저**(표 없음/불일치)는 400 이고, code 교환 **전**이라 표식도 안 생긴다.
  const env = makeEnv();
  const s = await startSignup(env);
  const other = await startSignup(env);
  for (const txn of ["", other.txn]) {
    const r = await withProvider("other-1", () => cb(env, s.state, txn));
    assert.equal(providerCalls, 0, t("T30: 표가 안 맞는데 제공자를 불렀다"));
    assert.equal(r.status, 400, t("T30: 남의 표로 통과했다"));
  }
  assert.equal(count(env, "consumed_signup_states"), 0, t("T30: 인증 전에 소비 표식이 생겼다"));
  assert.equal(count(env, "users"), 0, t("T30: 인증 전에 계정이 생겼다"));
}
{
  // T31. **만료가 먼저 걸린다.** 만료된 state 는 표식을 보지도 않고 거부된다.
  const env = makeEnv();
  const s = await startSignup(env);
  const real = Date.now;
  Date.now = () => real() + 600e3 + 1000;     // 10분 + 1초
  const r = await withProvider("exp-1", () => cb(env, s.state, s.txn));
  Date.now = real;
  assert.equal(providerCalls, 0, t("T31: 만료된 state 인데 제공자를 불렀다"));
  assert.equal(r.status, 400, t("T31: 만료된 state 가 통과했다"));
  assert.equal(count(env, "consumed_signup_states"), 0, t("T31: 만료된 state 가 표식을 만들었다"));
}
{
  // T26 · T27. ★ **동시 재사용** — 이 묶음이 4판의 핵심이다.
  //   두 요청을 겹치게 띄운다. 둘 다 같은 `shh_t` 를 싣고 **서로 다른 새 code** 를 쓴다.
  //   T27 은 **서로 다른 제공자 회원번호**다 — `UNIQUE(provider, provider_subject)` 가
  //   여기서 아무것도 막지 못한다. 막는 것은 소비 표식뿐이다.
  for (const [label, subA, subB, users] of [["T26", "con-same", "con-same", 1],
                                            ["T27", "con-a", "con-b", 1]]) {
    const env = makeEnv();
    const s = await startSignup(env);
    env.DB = withLatency(env.DB, 3);          // 셰임은 동기라 지연을 넣어야 실제로 겹친다
    const mk = (sub) => {
      const real = globalThis.fetch;
      return async () => {
        globalThis.fetch = async (url) => new Response(JSON.stringify(String(url).includes("token")
          ? { access_token: "t" } : { id: sub, sub, response: { id: sub } }),
          { headers: { "Content-Type": "application/json" } });
        try { return await cb(env, s.state, s.txn, "code-" + sub + Math.random()); }
        finally { globalThis.fetch = real; }
      };
    };
    const [r1, r2] = await Promise.all([mk(subA)(), mk(subB)()]);
    const locs = [r1, r2].map((r) => hashOf(r.headers.get("Location")));
    assert.equal(locs.filter((l) => /login=ok/.test(l)).length, 1,
      t(`${label}: 성공이 정확히 하나가 아니다 — ${locs.join(" / ")}`));
    assert.equal(locs.filter((l) => /login=used/.test(l)).length, 1,
      t(`${label}: 거부가 stateUsed 가 아니다 — ${locs.join(" / ")}`));
    assert.equal(count(env, "users"), users, t(`${label}: 계정이 ${users}행이 아니다`));
    assert.equal(count(env, "policy_events"), REQUIRED_POLICY_EVENTS,
      t(`${label}: 정책 기록이 N행이 아니다 — 하나의 정책 행위가 두 곳에 귀속됐다`));
    assert.equal(count(env, "consumed_signup_states"), 1, t(`${label}: 소비 표식이 1행이 아니다`));
  }
}
{
  // T35. **로그인 state 는 동시 재사용을 감수한다** — 실린 증거가 없기 때문이다.
  //   붙이면 인증 없는 자리의 쓰기가 되살아나 DoS 표면이 커진다.
  //   ⚠️ 이 테스트가 「실패」로 바뀌면 그건 **설계 변경**이지 버그 수정이 아니다.
  const env = makeEnv();
  await asRequest(env, (fe) => createAccountWithPolicy(fe, "kakao", "login-1",
    { stateHash: "pre-login", stateExp: Date.now() + 600e3, occurredAt: Date.now() }));
  const before = { u: count(env, "users"), e: count(env, "policy_events") };
  const r = await worker.fetch(new Request("https://api.test/login/kakao?n=x", { headers: asBrowser() }), env);
  const state = new URL(r.headers.get("Location")).searchParams.get("state");
  const txn = ((r.headers.get("Set-Cookie") || "").match(/shh_t=([^;]*)/) || [])[1];
  env.DB = withLatency(env.DB, 3);
  const [a, b] = await Promise.all([
    withProvider("login-1", () => cb(env, state, txn, "c1")),
    withProvider("login-1", () => cb(env, state, txn, "c2")),
  ]);
  assert.equal(count(env, "users"), before.u, t("T35: 로그인이 계정을 만들었다"));
  assert.equal(count(env, "policy_events"), before.e, t("T35: 로그인이 정책 기록을 만들었다"));
  assert.ok([a, b].every((x) => x.status === 302), t("T35: 로그인 응답 형태가 바뀌었다"));
}

// ══ F. 로그인 경로가 계정을 만들지 않는다 ════════════════════════════════
{
  const env = makeEnv();
  const r = await worker.fetch(new Request("https://api.test/login/kakao?n=x", { headers: asBrowser() }), env);
  const state = new URL(r.headers.get("Location")).searchParams.get("state");
  const txn = ((r.headers.get("Set-Cookie") || "").match(/shh_t=([^;]*)/) || [])[1];
  const res = await withProvider("newbie", () => cb(env, state, txn));
  // ★ 이번 단계의 핵심 변경. 예전에는 이 자리가 곧 가입이었다.
  assert.match(hashOf(res.headers.get("Location")), /login=signup_required/,
    t("F1: 로그인 경로로 신규 사용자가 통과했다 — 가입 화면을 우회한다"));
  assert.equal(count(env, "users"), 0, t("F1: 로그인 경로가 계정을 만들었다"));
  assert.equal(count(env, "policy_events"), 0, t("F1: 로그인 경로가 정책 기록을 만들었다"));
  assert.equal(count(env, "sessions"), 0, t("F1: 로그인 경로가 세션을 만들었다"));
  // 네이버 갈래도 같은 문을 쓴다. 한쪽만 막으면 공격자는 막힌 쪽을 안 쓴다.
  const r2 = await worker.fetch(new Request("https://api.test/login/naver?n=x", { headers: asBrowser() }), env);
  const st2 = new URL(r2.headers.get("Location")).searchParams.get("state");
  const tx2 = ((r2.headers.get("Set-Cookie") || "").match(/shh_t=([^;]*)/) || [])[1];
  const ex = await withProvider("newbie", () => worker.fetch(new Request(
    "https://api.test/exchange/naver?code=c&state=" + encodeURIComponent(st2),
    { headers: asBrowser({ Cookie: "shh_t=" + tx2 }) }), env));
  assert.equal(ex.status, 404, t("F2: /exchange 로 신규 사용자가 통과했다"));
  assert.equal((await ex.json()).signupRequired, true, t("F2: signupRequired 를 안 알려준다"));
  assert.equal(count(env, "users"), 0, t("F2: /exchange 가 계정을 만들었다"));

  // F3. **이미 계정이 있는 사람이 가입 state 로 와도** 계정이 늘지 않는다(세션만 발급).
  await asRequest(env, (fe) => createAccountWithPolicy(fe, "kakao", "already",
    { stateHash: "pre-already", stateExp: Date.now() + 600e3, occurredAt: Date.now() }));
  const evBefore = count(env, "policy_events"), tombBefore = count(env, "consumed_signup_states");
  const s = await startSignup(env);
  const dup = await withProvider("already", () => cb(env, s.state, s.txn));
  assert.match(hashOf(dup.headers.get("Location")), /login=ok/, t("F3: 기존 계정이 가입 화면으로 오면 막힌다"));
  assert.ok(!/new=1/.test(hashOf(dup.headers.get("Location"))), t("F3: 기존 계정에 「가입했다」고 말한다"));
  assert.equal(count(env, "users"), 1, t("F3: 기존 계정이 있는데 계정이 늘었다"));
  assert.equal(count(env, "policy_events"), evBefore, t("F3: 기존 계정에 정책 기록이 또 쌓였다"));
  assert.equal(count(env, "consumed_signup_states"), tombBefore + 1,
    t("F3: 기존 계정 경로가 표식을 안 남겼다 — 그 state 를 다시 쓸 수 있게 된다"));
}

// ══ G. 표식 정리 (T33 · T34) ═════════════════════════════════════════════
{
  const env = makeEnv();
  const now = Date.now();
  const db = env.DB._db;
  db.exec(`INSERT INTO consumed_signup_states (state_hash, key_version, expires_at) VALUES ('fresh',1,${now + 600e3})`);
  db.exec(`INSERT INTO consumed_signup_states (state_hash, key_version, expires_at) VALUES ('stale',1,${now - 1000})`);
  // 가입이 성공하면 그 끝에서 만료된 것만 치운다.
  const s = await startSignup(env);
  await withProvider("sweep-1", () => cb(env, s.state, s.txn));
  // T33. **만료 전에 지우면 그 순간 replay 창이 다시 열린다.**
  assert.equal(count(env, "consumed_signup_states", "WHERE state_hash = 'fresh'"), 1,
    t("T33: 아직 안 만료된 표식을 지웠다 — replay 창이 다시 열린다"));
  // T34. 만료된 것만 사라지고, 새 가입은 정상 성공한다.
  assert.equal(count(env, "consumed_signup_states", "WHERE state_hash = 'stale'"), 0,
    t("T34: 만료된 표식이 안 지워졌다"));
  assert.equal(count(env, "users"), 1, t("T34: 정리가 정상 가입을 방해했다"));
}

// ══ H. 로그 (T32) ════════════════════════════════════════════════════════
{
  // ★ **raw state · state_hash · pv · provider_subject 가 로그에 0회.**
  //   운영 로그가 「누가 언제 무엇에 동의했는가」의 사본이 되면 안 된다.
  const env = makeEnv();
  const logs = [];
  const realLog = console.log;
  console.log = (...a) => logs.push(a.map(String).join(" "));
  let s, hash;
  try {
    s = await startSignup(env);
    hash = await stateTombstone(env, s.state);
    await withProvider("log-subject-xyz", () => cb(env, s.state, s.txn));
    // 실패 경로도 함께 지난다 — 오류 자리가 가장 흔한 유출 지점이다.
    await withProvider("log-subject-xyz", () => cb(env, s.state, s.txn));
    await withProvider("log-subject-xyz", () => cb(env, "v1.1.a.b", s.txn));
    await worker.fetch(new Request("https://api.test/cb/kakao?code=x&state=bogus",
      { headers: asBrowser() }), env);
  } finally { console.log = realLog; }
  const joined = logs.join("\n");
  for (const [what, v] of [["raw state", s.state], ["state_hash", hash],
                           ["pv", POLICY_BUNDLE.pv], ["provider_subject", "log-subject-xyz"],
                           ["표 원본", s.txn]]) {
    assert.ok(!joined.includes(v), t(`T32: 로그에 ${what} 가 남았다`));
  }
  // 소스에도 없어야 한다 — 지금 안 찍는다고 다음 사람이 안 찍는 것은 아니다.
  const src = (await import("node:fs")).readFileSync(new URL("../worker/index.js", import.meta.url), "utf8");
  for (const bad of [/console\.log\([^)]*\bstate\b/, /console\.log\([^)]*stateHash/,
                     /console\.log\([^)]*provider_subject/, /console\.log\([^)]*\bsubject\b/]) {
    assert.ok(!bad.test(src), t(`T32: worker 소스에 ${bad} 형태의 로그가 있다`));
  }
}

// ══ I. 우회로가 없는가 (R8) ══════════════════════════════════════════════
{
  // 「어떻게든 통과」 경로가 소스에 없어야 한다. 한 번 만들면 급할 때 쓰이고,
  // 급할 때가 정확히 쓰면 안 되는 때다.
  const fs = await import("node:fs");
  // ⚠️ **주석을 지우고 본다.** 「이런 우회로를 만들지 않는다」고 적은 주석 자체가 걸리면,
  //    검사를 통과시키려고 그 설명을 지우게 된다 — 규칙을 적는 것이 벌이 되면 안 된다.
  const strip = (src) => src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");
  for (const f of ["worker/index.js", "worker/ops.js", "worker/ledger.js", "worker/cleanup/index.js"]) {
    const src = strip(fs.readFileSync(new URL("../" + f, import.meta.url), "utf8"));
    for (const bad of [/\bforce\s*[:=]\s*true/i, /skipChecks/i, /ignoreTombstone/i,
                       /allowStale/i, /bypass/i, /pending_signups/]) {
      assert.ok(!bad.test(src), t(`I1: ${f} 에 우회 경로 ${bad} 가 있다`));
    }
  }
}

// ══ J. T70 — Turnstile 은 공개 회원가입에만, 그리고 **서버가 결과를 본다** ══
//
// 사용자 결정 3(2026-08-22). ⛔ 이 블록이 없으면 Turnstile 은 **화면 장식**이 된다 —
// 위젯을 붙여 놓고 서버가 그 결과를 한 번도 안 보는 구성이 가장 흔한 실패다.
{
  const st = (extra) => ({ ...extra });

  // ── T70-a. ★ 토큰이 없거나 비면 가입이 시작되지 않는다.
  {
    const env = makeEnv();
    for (const tk of [undefined, "", null, 123, {}, "x".repeat(2049)]) {
      turnstile.calls = 0;
      const r = await startSignup(env, { turnstile: tk });
      assert.equal(r.status, 400, t(`T70-a: turnstile=${JSON.stringify(tk)} 로 가입이 시작됐다`));
      assert.equal(r.body.humanCheck, true, t("T70-a: 사람 확인 실패를 화면이 구분할 수 없다"));
      assert.equal(r.state, null, t("T70-a: 거부했는데 state 를 줬다"));
      // 모양이 틀린 토큰은 **외부 호출도 안 나간다** — 그 호출 자체가 우리 비용이다.
      if (tk !== "x".repeat(2049) && tk !== undefined && tk !== "" && tk !== null)
        assert.equal(turnstile.calls, 0, t(`T70-a: 모양이 틀린 토큰(${typeof tk})으로 외부를 불렀다`));
    }
  }

  // ── T70-b. ★ 검증 서버가 거절하면 가입이 안 된다(위조·재사용·만료가 전부 여기로 온다).
  {
    const env = makeEnv();
    for (const ans of [{ success: false, "error-codes": ["invalid-input-response"] },
                       { success: false, "error-codes": ["timeout-or-duplicate"] },
                       { success: "true" }, { ok: true }, {}]) {
      turnstile.answer = ans;
      const r = await startSignup(env);
      assert.equal(r.status, 400, t(`T70-b: ${JSON.stringify(ans)} 인데 가입이 시작됐다`));
      assert.ok(!JSON.stringify(r.body).includes("timeout-or-duplicate"),
        t("T70-b: Cloudflare 오류 코드가 사용자 응답에 실렸다"));
    }
    turnstile.answer = { success: true, action: "signup", hostname: TURNSTILE_HOST };
  }

  // ── T70-c. ★ 검증 서버가 죽으면(네트워크 오류) **통과시키지 않는다.**
  {
    const env = makeEnv();
    const real = globalThis.fetch;
    globalThis.fetch = async (url, init) =>
      String(url).includes("challenges.cloudflare.com") ? Promise.reject(new Error("down")) : real(url, init);
    const res = await worker.fetch(new Request(ORIGIN + "/api/signup/start", {
      method: "POST", headers: asBrowser({ Origin: ORIGIN, "Content-Type": "application/json" }),
      body: JSON.stringify({ provider: "kakao", terms: true, age14: true, pv: POLICY_BUNDLE.pv,
                             turnstile: "tok" }),
    }), env).finally(() => { globalThis.fetch = real; });
    assert.equal(res.status, 400, t("T70-c: 검증 서버가 죽었는데 가입이 시작됐다 — fail-open 이다"));
  }

  // ── T70-d. ★ 시크릿이 없으면 **가입 자체가 열리지 않는다**(503, readiness 도 거짓).
  {
    const env = makeEnv({ TURNSTILE_SECRET: undefined });
    const r = await startSignup(env);
    assert.equal(r.status, 503, t("T70-d: TURNSTILE_SECRET 없이 가입이 시작됐다"));
    const h = await (await worker.fetch(new Request("https://api.test/health"), env)).json();
    assert.equal(h.signupReady, false, t("T70-d: 시크릿이 없는데 가입 준비됨이라고 말한다"));
    const h2 = await (await worker.fetch(new Request("https://api.test/health"),
      makeEnv({ TURNSTILE_SITE_KEY: undefined }))).json();
    assert.equal(h2.signupReady, false, t("T70-d: site key 가 없는데 가입 준비됨이라고 말한다"));
    assert.equal(h2.turnstileSiteKey, null, t("T70-d: 없는 site key 를 있다고 말한다"));
  }

  // ── T70-e. ★ **서버가 실제로 토큰을 보냈나.** 「검증했다」를 흉내만 내면 여기서 걸린다.
  {
    const env = makeEnv();
    turnstile.calls = 0; turnstile.last = null;
    await startSignup(env, { turnstile: "the-token" });
    assert.equal(turnstile.calls, 1, t(`T70-e: 검증 서버를 ${turnstile.calls}번 불렀다`));
    assert.ok(turnstile.last.includes("response=the-token"), t("T70-e: 사용자 토큰을 안 보냈다"));
    assert.ok(turnstile.last.includes("secret=test-turnstile-secret"), t("T70-e: 시크릿을 안 보냈다"));
  }

  // ── T70-f. ★ **콜백이 그 결과를 본다.** state 에 `hv` 가 없으면 계정이 안 만들어진다.
  //   Turnstile 을 지나지 않고 만든 state(= 가입 시작을 건너뛴 경로)를 그대로 흉내낸다.
  {
    const env = makeEnv();
    const txn = "txn-" + Math.random();
    const forged = await makeSignupState(env, "kakao", {
      back: ORIGIN, pv: POLICY_BUNDLE.pv, occurredAt: Date.now(), terms: true, age14: true,
      // 워커와 같은 방식으로 표 해시를 만든다(b64url SHA-256).
      n: "", txn: createHash("sha256").update(txn).digest("base64url"),   // hv 가 없다
    });
    const r = await withProvider("no-hv", () => cb(env, forged, txn));
    assert.notEqual(r.status, 302, t("T70-f: 사람 확인을 안 지난 state 로 가입이 끝났다"));
    assert.equal(count(env, "users"), 0, t("T70-f: 사람 확인 없이 계정이 만들어졌다"));
    assert.equal(providerCalls, 0, t("T70-f: 거부가 제공자 호출 뒤에 일어났다"));
  }

  // ── T70-g. ★ **정상 가입은 끝까지 간다.** 막는 쪽만 재면 「늘 거부」로 고쳐도 통과한다.
  {
    const env = makeEnv();
    const good = await startSignup(env);
    const r = await withProvider("hv-ok", () => cb(env, good.state, good.txn));
    assert.equal(r.status, 302, t(`T70-g: 사람 확인을 지난 정상 가입이 ${r.status} 로 끝났다`));
    assert.equal(count(env, "users"), 1, t("T70-g: 정상 가입인데 계정이 안 생겼다"));
  }

  // ── T70-h. 로그인과 인증된 읽기·쓰기에는 **적용하지 않는다**(결정 3: 초기 출시 범위).
  //   여기를 넓히는 날 이 단언을 **의도적으로** 고치게 만드는 자리다.
  {
    const env = makeEnv();
    const real = globalThis.fetch;
    let called = 0;
    globalThis.fetch = async (url, init) => {
      if (String(url).includes("challenges.cloudflare.com")) { called++; }
      return real(url, init);
    };
    try {
      await worker.fetch(new Request("https://api.test/login/kakao"), env);
    } finally { globalThis.fetch = real; }
    assert.equal(called, 0, t("T70-h: 로그인 시작이 Turnstile 을 부른다 — 결정 3 의 범위 밖이다"));
  }
}

// ══ K. T73 — **부분 시크릿에서는 가입이 시작조차 되지 않는다** (2026-08-22) ══
//
// ⛔ 재현(고치기 전): `SESSION_ENVELOPE_KEY` 만 빠진 makeEnv 에서 `signupReady` 가 **참**이었고,
//    `/signup/start` 가 200 을 냈고, 콜백이 **users 1행 · policy_events 3행 · sessions 1행**을
//    만들고 제공자를 2번 불렀다. 그렇게 만든 세션은 다음 요청부터 전부 503 이라 **쓸 수 없는
//    계정**이 남는다 — 지우려면 `DELETION_KEY` 가 또 있어야 한다.
//    ⚠️ 이것은 「배포자가 조심하면 된다」가 아니다. 시크릿 12개를 손으로 넣는 절차에서
//       하나 빠지는 것은 **정상 범위의 사고**이고, 그때 사용자 데이터가 생기면 안 된다.
{
  // 뺐을 때 **가입이 열려서는 안 되는** 값 전부. 하나씩 빼고 세 자리를 같이 잰다.
  const REQUIRED = ["STATE_KEY", "RL_KEY", "SIGNUP_STATE_KEY", "TOMBSTONE_KEY",
                    "DELETION_KEY", "SESSION_ENVELOPE_KEY", "TURNSTILE_SECRET", "TURNSTILE_SITE_KEY"];

  // ── T73-a. 화면이 **버튼을 그리지 않는다.** `/health` 가 준비됐다고 말하면 사용자가 먼저 안다.
  for (const key of REQUIRED) {
    const env = makeEnv({ [key]: undefined });
    const h = await (await worker.fetch(new Request("https://api.test/health"), env)).json();
    assert.equal(h.signupReady, false, t(`T73-a: ${key} 가 없는데 가입 준비됨이라고 말한다`));
  }
  // 세션 서명 키가 없으면 **로그인 버튼도** 안 그린다 — 눌러도 쓸 수 없는 세션을 받는다.
  {
    const h = await (await worker.fetch(new Request("https://api.test/health"),
      makeEnv({ SESSION_ENVELOPE_KEY: undefined }))).json();
    assert.deepEqual(h.providers, [], t("T73-a: 세션 서명 키가 없는데 로그인 버튼을 그린다"));
  }
  // 반대쪽도 잰다 — 전부 있으면 참이어야 한다. 안 그러면 「늘 거짓」으로 고쳐도 통과한다.
  {
    const h = await (await worker.fetch(new Request("https://api.test/health"), makeEnv())).json();
    assert.equal(h.signupReady, true, t("T73-a: 전부 갖췄는데 가입 준비가 안 됐다고 말한다"));
    assert.ok(h.providers.length > 0, t("T73-a: 전부 갖췄는데 제공자가 비었다"));
  }

  // ── T73-b. ★ `/signup/start` 가 **503** 이다. 200 이면 그 뒤가 전부 열린다.
  for (const key of REQUIRED) {
    const env = makeEnv({ [key]: undefined });
    turnstile.calls = 0;
    const r = await startSignup(env);
    assert.equal(r.status, 503, t(`T73-b: ${key} 없이 가입 시작이 ${r.status} 로 열렸다`));
    assert.equal(r.state, null, t(`T73-b: ${key} 없이 state 를 발급했다`));
    // 설정이 덜 된 상태에서 **외부 호출을 내보내지 않는다** — 그 호출부터가 우리 비용이다.
    assert.equal(turnstile.calls, 0, t(`T73-b: ${key} 없이 검증 서버를 불렀다`));
  }

  // ── T73-c. ★★ 콜백까지 갔을 때 **어느 표에도 한 줄이 안 생긴다.**
  //   state 는 **온전한 env** 로 만들고(= 가입 시작은 지났던 왕복), 콜백만 시크릿이 빠진
  //   배포에서 처리한다. 배포 도중 시크릿이 지워진 상황이 정확히 이 모양이다.
  for (const key of REQUIRED) {
    const full = makeEnv();
    const good = await startSignup(full);
    assert.ok(good.state, t("T73-c: 준비용 정상 가입 시작이 실패했다"));
    // 같은 DB·ledger 를 쓰되 시크릿만 뺀다 — 행이 생기는지 봐야 하므로 저장소는 공유한다.
    const crippled = { ...full, [key]: undefined };
    const r = await withProvider("partial-" + key, () => cb(crippled, good.state, good.txn));
    assert.ok(!String(r.headers.get("Location") || "").includes("#login=ok"),
      t(`T73-c: ${key} 가 없는데 가입이 끝났다`));
    assert.equal(count(full, "users"), 0, t(`T73-c: ${key} 없이 계정이 만들어졌다`));
    assert.equal(count(full, "policy_events"), 0, t(`T73-c: ${key} 없이 정책 기록이 남았다`));
    assert.equal(count(full, "sessions"), 0, t(`T73-c: ${key} 없이 세션이 만들어졌다`));
    assert.equal(count(full, "consumed_signup_states"), 0,
      t(`T73-c: ${key} 없이 소비 표식이 남았다`));
    assert.equal(providerCalls, 0, t(`T73-c: ${key} 가 없는데 제공자를 ${providerCalls}번 불렀다`));
  }

  // ── T73-d. ★ **로그인도 같다.** 기존 사용자가 눌러도 쓸 수 없는 세션을 받으면 안 된다.
  {
    const full = makeEnv();
    const good = await startSignup(full);
    await withProvider("login-base", () => cb(full, good.state, good.txn));
    assert.equal(count(full, "users"), 1, t("T73-d: 준비용 가입이 안 됐다"));
    const before = count(full, "sessions");
    // 세션 서명 키만 빼고 **로그인** 왕복을 돈다.
    const crippled = { ...full, SESSION_ENVELOPE_KEY: undefined };
    const start = await worker.fetch(new Request("https://api.test/login/kakao"), crippled);
    assert.equal(start.status, 503, t(`T73-d: 세션 서명 키 없이 로그인 시작이 ${start.status} 였다`));
    // 시작을 막아도 **옛 링크가 콜백으로 직접 올 수 있다.** 거기서도 세션이 안 생겨야 한다.
    const lg = await worker.fetch(new Request("https://api.test/login/kakao"), full);
    const lstate = new URL(lg.headers.get("Location")).searchParams.get("state");
    const ltxn = (lg.headers.get("Set-Cookie").match(/shh_t=([^;]*)/) || [])[1];
    const r = await withProvider("login-partial", () => cb(crippled, lstate, ltxn));
    // ⚠️ 실패도 302 다(앱으로 되돌려보낸다). **상태 코드가 아니라 어디로 보내는지**를 본다.
    assert.ok(!String(r.headers.get("Location") || "").includes("#login=ok"),
      t("T73-d: 세션 서명 키 없이 로그인 콜백이 성공했다"));
    assert.equal(r.headers.get("Set-Cookie") === null
      || !/shh_s=[^;]+/.test(r.headers.get("Set-Cookie")), true,
      t("T73-d: 세션 서명 키 없이 세션 쿠키를 심었다"));
    assert.equal(count(full, "sessions"), before, t("T73-d: 세션 서명 키 없이 세션 행이 늘었다"));
    assert.equal(providerCalls, 0, t("T73-d: 거부가 제공자 호출 뒤에 일어났다"));
  }

  // ── T73-e. ★ 서명 함수 자체가 **없는 키로 조용히 돌지 않는다.**
  //   ⚠️ 이 단언은 **명시 검사가 없어도 통과한다** — `TextEncoder.encode(undefined)` 는 길이 0
  //      바이트라 `importKey` 가 거기서 던지기 때문이다(돌연변이 M6 이 살아남는 이유이고,
  //      그 사실을 보고서에 그대로 적었다). 그래도 재는 이유는 「없는 키로 세션이 만들어지지
  //      않는다」가 지켜야 할 성질이기 때문이다 — 나중에 서명 방식을 바꿔 길이 0 이 통과하는
  //      원시함수를 쓰게 되면 이 단언이 먼저 깨진다.
  {
    const noKey = { ...makeEnv(), SESSION_ENVELOPE_KEY: undefined };
    await assert.rejects(() => asRequest(noKey, (fe) => newSession(fe, "u1")),
      t("T73-e: 세션 서명 키가 없는데 토큰이 만들어졌다"));
    n += 1;
  }
}

// ══ L. T74 — Turnstile 응답의 **action 과 hostname 까지** 본다 (2026-08-22) ══
//
// ⛔ 재현(고치기 전): `turnstileOk` 가 `success === true` 하나만 봤다. 그래서
//    ① 다른 자리(문의 폼 등)에 붙인 위젯의 토큰을 가입에 그대로 쓸 수 있고
//    ② 다른 도메인에 우리 site key 로 붙인 위젯에서 푼 토큰도 통과했다.
//    공식 문서는 「Validate the action and hostname when specified」라고 적는다.
{
  const HOST = TURNSTILE_HOST;
  const good = { success: true, action: "signup", hostname: HOST };

  // ── T74-a. ★ action 이 다르거나 없으면 거부다.
  for (const ans of [{ ...good, action: "contact" }, { ...good, action: "" },
                     { success: true, hostname: HOST }]) {
    turnstile.answer = ans;
    const r = await startSignup(makeEnv());
    assert.equal(r.status, 400, t(`T74-a: action=${JSON.stringify(ans.action)} 인데 가입이 시작됐다`));
  }

  // ── T74-b. ★ hostname 이 다르거나 없으면 거부다.
  for (const ans of [{ ...good, hostname: "evil.test" }, { ...good, hostname: "" },
                     { success: true, action: "signup" }]) {
    turnstile.answer = ans;
    const r = await startSignup(makeEnv());
    assert.equal(r.status, 400, t(`T74-b: hostname=${JSON.stringify(ans.hostname)} 인데 가입이 시작됐다`));
  }

  // ── T74-c. ★ 기준은 **`APP_ORIGIN`** 이지 **요청이 도착한 주소**가 아니다.
  //   같은 코드가 여러 주소로 뜬다(프로덕션 별칭 · `<해시>.pages.dev` · preview alias).
  //   도착 주소를 기준으로 삼으면 그중 아무 데서나 푼 토큰이 통과한다 — 호스트 잠금이
  //   막으려는 것과 같은 종류의 우회로다(위협 55).
  {
    const env = makeEnv();
    turnstile.answer = { ...good, hostname: "preview.example" };
    const real = globalThis.fetch;
    globalThis.fetch = withTurnstile(real);
    // 요청은 **다른 호스트**로 도착하지만 Origin 은 우리 것이다(같은 코드의 다른 별칭).
    const res = await worker.fetch(new Request("https://preview.example/api/signup/start", {
      method: "POST", headers: asBrowser({ Origin: ORIGIN, "Content-Type": "application/json" }),
      body: JSON.stringify({ provider: "kakao", terms: true, age14: true, pv: POLICY_BUNDLE.pv,
                             turnstile: "tok" }),
    }), env).finally(() => { globalThis.fetch = real; });
    assert.equal(res.status, 400,
      t("T74-c: 요청이 도착한 주소를 기준으로 삼아 다른 별칭에서 푼 토큰이 통과했다"));
    turnstile.answer = good;
  }

  // ── T74-c2. ★★ **`success` 를 독립적으로 잰다** (2026-08-22 · 돌연변이 M10 생존).
  //   ⛔ 왜 생겼나: T70-b 가 넣던 실패 응답에는 `action`·`hostname` 이 **없었다.** 그래서
  //      `success` 검사를 통째로 지워도 action/hostname 검사가 대신 막아 **스위트가 통과했다** —
  //      즉 「거절을 통과로 바꾸지 않는다」가 실제로는 다른 두 필드에 얹혀 있었다.
  //      세 필드는 각각 다른 것을 막으므로 **각각 재야 한다.**
  //   ⚠️ 여기 넣는 응답은 **셋 중 success 만 거짓**이다. 나머지 둘은 우리 값과 같다.
  for (const ans of [
    { success: false, action: "signup", hostname: HOST },
    { success: false, action: "signup", hostname: HOST, "error-codes": ["timeout-or-duplicate"] },
    { action: "signup", hostname: HOST },                       // success 자체가 없다
    { success: "true", action: "signup", hostname: HOST },      // 문자열은 참이 아니다
    { success: 1, action: "signup", hostname: HOST },           // 숫자도 아니다
  ]) {
    turnstile.answer = ans;
    const r = await startSignup(makeEnv());
    assert.equal(r.status, 400,
      t(`T74-c2: success=${JSON.stringify(ans.success)} 인데 가입이 시작됐다 — 나머지 필드에 얹혀 있다`));
  }
  turnstile.answer = good;

  // ── T74-d. ★ 정상 응답은 통과한다. 막는 쪽만 재면 「늘 거부」로 고쳐도 통과한다.
  {
    turnstile.answer = good;
    const r = await startSignup(makeEnv());
    assert.equal(r.status, 200, t(`T74-d: 정상 사람 확인이 ${r.status} 로 막혔다`));
  }

  // ── T74-e. ★ `APP_ORIGIN` 이 주소가 아니면 **부르지도 않고** 거부한다.
  {
    turnstile.answer = good;
    turnstile.calls = 0;
    const r = await startSignup(makeEnv({ APP_ORIGIN: "not-a-url" }));
    assert.notEqual(r.status, 200, t("T74-e: 대조 기준이 없는데 가입이 시작됐다"));
    assert.equal(turnstile.calls, 0, t("T74-e: 대조 기준도 없이 검증 서버를 불렀다"));
    turnstile.answer = good;
  }

  // ── T74-f. 화면과 서버가 **같은 action 문자열**을 쓴다. 다르면 정상 가입이 전부 막힌다.
  {
    const client = (await import("node:fs")).readFileSync(new URL("../js/auth.js", import.meta.url), "utf8");
    const m = client.match(/TURNSTILE_ACTION\s*=\s*"([^"]+)"/);
    assert.ok(m, t("T74-f: 화면 코드에 action 상수가 없다 — 위젯이 action 을 안 싣는다"));
    assert.equal(m[1], TURNSTILE_ACTION,
      t(`T74-f: 화면 action(${m && m[1]}) 과 서버 action(${TURNSTILE_ACTION}) 이 다르다`));
    assert.ok(/action:\s*TURNSTILE_ACTION/.test(client),
      t("T74-f: 화면이 위젯에 action 을 안 넘긴다"));
    n += 3;
  }
}

// ══ M. T77 — **제공자별 부분 시크릿도 fail-closed** (2026-08-22 · 위협 61) ══
//
// ⛔ 재현(고치기 전 · 실제 라우트 호출): `NAVER_ID` 만 있고 `NAVER_SECRET` 이 없는 배포에서
//      /health          providers=[]  signupReady=false   ← 여기는 **맞게** 답했다
//      POST /signup/start   **200** · Turnstile 검증 **1회 호출** · 네이버 OAuth 주소 발급
//      GET  /login/naver    **302** — 제공자까지 보냈다
//    구글도 같았다. 즉 「쌍이 맞아야 제공자로 친다」는 규칙이 **화면에만** 있었고 실제 문에는
//    없었다. 사용자는 제공자 화면까지 갔다가 토큰 교환에서 실패하고, 우리는 그 왕복만큼
//    외부 호출과 리미터를 태운다.
//
// ⚠️ **소스를 훑는 검사로 대신하지 않는다.** 위 재현이 정확히 「코드에 규칙은 있는데 그 자리에서
//    안 부른다」였다 — 문자열 검색은 그 상태를 통과시킨다. 여기서는 전부 **진짜 라우트**를 부른다.
{
  const BASE = { KAKAO_ID: undefined, KAKAO_SECRET: undefined, NAVER_ID: undefined,
                 NAVER_SECRET: undefined, GOOGLE_ID: undefined, GOOGLE_SECRET: undefined };
  // [이름, 제공자, env, 열려야 하나]
  const CASES = [
    ["naver: ID 만",            "naver",  { NAVER_ID: "id" }, false],
    ["naver: SECRET 만",        "naver",  { NAVER_SECRET: "s" }, false],
    ["naver: 둘 다",            "naver",  { NAVER_ID: "id", NAVER_SECRET: "s" }, true],
    // ⚠️ **구글 행은 여기서 뺐다**(2026-08-26). 구글은 초기 계정 개방의 제공자 목록 밖이라
    //    「시크릿이 맞으면 열린다」가 성립하지 않는다 — 시크릿과 무관하게 닫혀 있어야 하고,
    //    그건 **다른 상태 코드**(설정 부족 503 이 아니라 없는 제공자 400·404)다.
    //    같은 표에 섞으면 그 차이가 지워진다. T90 이 따로 잰다.
    // 카카오만 secret 이 선택이다(콘솔에서 끌 수 있다). **기존 정책을 그대로 유지한다.**
    ["kakao: ID 만(정책상 허용)", "kakao",  { KAKAO_ID: "id" }, true],
    ["kakao: SECRET 만",        "kakao",  { KAKAO_SECRET: "s" }, false],
    ["kakao: 둘 다",            "kakao",  { KAKAO_ID: "id", KAKAO_SECRET: "s" }, true],
  ];

  for (const [name, prov, creds, open] of CASES) {
    const env = makeEnv({ ...BASE, ...creds });

    // ── T77-a. `/health` 가 잘못 구성된 제공자를 목록에 넣지 않는다.
    const h = await (await worker.fetch(new Request("https://api.test/health"), env)).json();
    assert.equal(h.providers.includes(prov), open,
      t(`T77-a[${name}]: /health providers=${JSON.stringify(h.providers)}`));

    // ── T77-b. ★ `/signup/start` — **Turnstile 검증 앞에서** 끝난다.
    turnstile.calls = 0;
    const r = await startSignup(env, { provider: prov });
    if (open) {
      assert.equal(r.status, 200, t(`T77-b[${name}]: 정상 구성인데 가입 시작이 ${r.status} 다`));
      assert.ok(r.state, t(`T77-b[${name}]: 정상 구성인데 state 가 없다`));
    } else {
      assert.equal(r.status, 503, t(`T77-b[${name}]: 가입 시작이 ${r.status} 로 열렸다`));
      assert.equal(r.state, null, t(`T77-b[${name}]: 막았다면서 state 를 줬다`));
      assert.equal(turnstile.calls, 0,
        t(`T77-b[${name}]: 설정이 덜 됐는데 검증 서버를 ${turnstile.calls}번 불렀다`));
    }

    // ── T77-c. ★ `/login/:provider` — 302 로 제공자까지 보내지 않는다.
    const lg = await worker.fetch(new Request(`https://api.test/login/${prov}`,
      { headers: asBrowser() }), env);
    assert.equal(lg.status, open ? 302 : 503,
      t(`T77-c[${name}]: /login/${prov} 가 ${lg.status} 다`));

    // ── T77-d. ★ 막힌 경우 **어느 표에도 한 줄이 안 생긴다.**
    if (!open) {
      for (const tb of ["users", "sessions", "policy_events", "consumed_signup_states"])
        assert.equal(count(env, tb), 0, t(`T77-d[${name}]: ${tb} 에 행이 생겼다`));
    }
  }

  // ── T77-e. ★★ **콜백 시점에 secret 만 사라진 경우.** 시작을 막아도 옛 링크는 콜백으로
  //   직접 온다. 거기서 통과하면 `code` 를 태우고 교환에서 실패한다 — 되돌릴 수 없는 실패다.
  {
    const full = makeEnv({ ...BASE, NAVER_ID: "id", NAVER_SECRET: "s" });
    const good = await startSignup(full, { provider: "naver" });
    assert.ok(good.state, t("T77-e: 준비용 정상 가입 시작이 실패했다"));
    const crippled = { ...full, NAVER_SECRET: undefined };
    const res = await withProvider("naver-partial", () => cb(crippled, good.state, good.txn, "c1", "naver"));
    assert.ok(!String(res.headers.get("Location") || "").includes("#login=ok"),
      t("T77-e: secret 이 사라졌는데 콜백이 성공했다"));
    assert.equal(providerCalls, 0, t(`T77-e: 거부가 제공자 호출 ${providerCalls}회 뒤에 일어났다`));
    assert.equal(count(full, "users"), 0, t("T77-e: 계정이 만들어졌다"));
    assert.equal(count(full, "sessions"), 0, t("T77-e: 세션이 만들어졌다"));
    assert.equal(count(full, "consumed_signup_states"), 0, t("T77-e: 소비 표식이 남았다"));
  }

  // ── T77-f. ★ 반대쪽 — 온전한 구성에서는 **끝까지 간다.** 「늘 거부」로 고치면 여기서 걸린다.
  {
    const full = makeEnv({ ...BASE, NAVER_ID: "id", NAVER_SECRET: "s" });
    const good = await startSignup(full, { provider: "naver" });
    const res = await withProvider("naver-ok", () => cb(full, good.state, good.txn, "c2", "naver"));
    assert.equal(count(full, "users"), 1,
      t(`T77-f: 정상 구성인데 계정이 안 생겼다 (status ${res.status})`));
  }

  // ── T77-g. 모르는 제공자 이름은 어느 자리에서도 참이 아니다.
  {
    const env = makeEnv();
    for (const bad of ["__proto__", "constructor", "toString", "", "kakao2"])
      assert.equal(providerPossible(env, bad), false,
        t(`T77-g: providerPossible(${JSON.stringify(bad)}) 가 참이다`));
    // 그리고 실제 라우트에서도 404(표에 없는 경로)다.
    const r = await worker.fetch(new Request("https://api.test/login/__proto__",
      { headers: asBrowser() }), env);
    assert.equal(r.status, 404, t(`T77-g: /login/__proto__ 가 ${r.status} 다`));
  }
}

// == T91 - 회원가입 데이터 최소화가 **코드·스키마·OAuth 요청**에 다 있는가 =====
//    (2026-08-26 사용자 결정: 실명·전화번호·이메일을 회원 필드로 받지 않는다)
//
// ⛔ **방침에만 적는 것으로는 못 지킨다.** 「받지 않습니다」는 문장이고, 실제로 받지 않는 것은
//    ① 제공자에게 요청하는 범위(scope) ② 응답에서 꺼내 저장하는 값 ③ 저장할 자리(스키마)
//    셋이 함께 정한다. 하나만 열려도 그 문장이 거짓이 된다.
{
  // -- a. **요청 범위.** 이름·이메일·전화번호를 부르는 scope 가 늘면 실패한다.
  //   허용 목록으로 잰다 - 금지 낱말 목록은 새 이름이 생기면 조용히 통과한다.
  const src = fs.readFileSync(new URL("../worker/index.js", import.meta.url), "utf8");
  const scopes = [...src.matchAll(/scope:\s*"([^"]*)"/g)].map((x) => x[1]);
  assert.ok(scopes.length >= 3, t(`T91-a: 제공자 scope 를 ${scopes.length}개밖에 못 찾았다 — 검사기가 낡았다`));
  for (const sc of scopes)
    assert.ok(sc === "" || sc === "openid",
      t(`T91-a: 최소 범위 밖의 scope 가 생겼다: "${sc}" — 신원 정보를 요청하게 된다`));

  // -- b. **저장할 자리.** users 표의 칸을 스키마에서 읽어 고정한다.
  //   ⚠️ 칸이 늘어나는 것 자체를 막는다. `email TEXT` 한 줄이면 그날부터 받을 수 있다.
  const schema = fs.readFileSync(new URL("../worker/schema.sql", import.meta.url), "utf8");
  const tbl = schema.slice(schema.indexOf("CREATE TABLE IF NOT EXISTS users ("));
  const cols = tbl.slice(0, tbl.indexOf(");")).split("\n").slice(1)
    .map((l) => (l.trim().match(/^([a-z_]+)\s/) || [])[1]).filter(Boolean);
  //   ⚠️ `suspended_at` 은 2026-08-26 에 늘었다(migration 0007 · 처리정지). **제공자에게
  //      받은 값이 아니라 사용자가 앱에서 만든 상태 시각**이라 최소수집 원칙과 충돌하지 않는다 —
  //      그래도 목록에 손으로 더해야 통과하도록 남긴다. 칸이 느는 순간 사람이 한 번 보는 것,
  //      그것이 이 검사의 값이다.
  //   ⚠️ 2026-12-10 에 여섯이 늘었다(migration 0008 · PWA-4 묶음 2 · 설계서 §5-3 ㄱ). 사람이 한 번 본 결과:
  //      · `idv_subject_hmac` · `idv_key_version` — 본인확인 구분값의 **열쇠 있는 요약**과 그 열쇠 판. 원문이 아니다.
  //      · `birthdate_enc` — 본인확인이 준 생년월일을 **암호화한 값**. 저장 자체는 사용자 결정이다
  //        (2026-09-02 사용자 결정 1 · `docs/ROADMAP.md` 게이트 R6 · 2단계 결정서 §29-1a). 제공자 응답에서 오지 않는다.
  //      · `last_login_at` — 앱이 만든 시각. · `provider_token_enc` · `provider_token_key_version` — 탈퇴 때 연결을
  //        끊으려고 맡아 두는 제공자 열쇠의 **암호화한 값**과 그 판(설계서 §5-3 ㄱ).
  //      ⛔ 이름 · 전화번호 · 이메일 칸은 여전히 없다. 본인확인 응답의 이름 · 전화번호가 저장되지 않는지는
  //         그 응답을 받는 코드가 생기는 묶음 4 에서 아래 c 를 넓혀 잰다(T91 넓히기).
  assert.deepEqual(cols.sort(),
    ["birthdate_enc", "created_at", "id", "idv_key_version", "idv_subject_hmac", "last_login_at", "provider",
     "provider_subject", "provider_token_enc", "provider_token_key_version", "session_version", "suspended_at"],
    t(`T91-b: users 표의 칸이 바뀌었다 — ${cols.join(",")}`));

  // -- c. **제공자가 더 줘도 저장하지 않는다.** 살찐 응답으로 실제 가입을 끝까지 돌리고
  //   두 DB 를 통째로 훑어 그 값들이 **어디에도** 없는지 본다.
  //   ⚠️ 소스를 훑는 검사로 대신하지 않는다 - 「어딘가에서 j.email 을 읽는다」가 아니라
  //      「저장된 것 중에 그 값이 있나」를 재야 한다. 새 저장 경로가 생겨도 이 검사는 잡는다.
  const PII = { email: "leak@example.com", name: "홍길동", phone: "010-1234-5678",
                nickname: "닉네임유출", profile_image: "https://x/y.png", birthday: "0101" };
  const env = makeEnv();
  const st = await startSignup(env);
  assert.equal(st.status, 200, t("T91-c: 가입 시작이 열리지 않았다 — 검사기가 낡았다"));

  const real = globalThis.fetch;
  globalThis.fetch = async (url) => new Response(JSON.stringify(
    String(url).includes("token")
      ? { access_token: "tok", ...PII }
      : { id: "fat-1", sub: "fat-1", response: { id: "fat-1", ...PII },
          kakao_account: { ...PII }, properties: { ...PII }, ...PII }),
    { headers: { "Content-Type": "application/json" } });
  const res = await cb(env, st.state, st.txn).finally(() => { globalThis.fetch = real; });
  assert.equal(res.status, 302, t(`T91-c: 살찐 응답으로 가입이 끝나지 않았다 (${res.status}) — 검사기가 낡았다`));
  assert.equal(count(env, "users"), 1, t("T91-c: 계정이 안 만들어졌다 — 검사기가 낡았다"));

  const dump = [];
  for (const db of [env.DB._db, env.LEDGER._db]) {
    for (const { name } of db.prepare(
      "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").all())
      for (const row of db.prepare(`SELECT * FROM "${name}"`).all())
        dump.push(Object.values(row).map(String).join(" "));
  }
  assert.ok(dump.length > 0, t("T91-c: 두 DB 에서 읽은 행이 0개다 — 아무것도 안 재고 있다"));
  const all = dump.join(" ");
  for (const [k, v] of Object.entries(PII))
    assert.ok(!all.includes(v),
      t(`T91-c: 제공자가 준 ${k} 가 저장됐다 — 필요 없는 프로필 정보를 영속화한다`));
  // 저장돼야 하는 것은 회원 식별 번호 하나다. 없으면 위 검사가 「빈 DB 라 통과」한 것이다.
  assert.ok(all.includes("fat-1"), t("T91-c: 회원 식별 번호가 저장되지 않았다 — 위 단언이 헛돌았다"));
}

// ══ PWA4-B1. 로그인 완료 심사관의 결과 계약(2026-12-09 · PWA-4 묶음 1 · 설계서 §4-3) ══════════════
// 두 창구(/exchange · /cb)가 쓰기 전에 지나는 `checkAuthResult` 를 합성 입력으로 잰다.
// 실제 왕복(위 T 묶음 전부)도 그 검사를 지나므로, 결과에서 값이 빠지면 거기서도 실패한다.
{
  const ready = () => ({ kind: "ready", uid: 1, gen: 0, back: ORIGIN + "/", nonce: "n1",
                         signedUp: false, resumeTicket: null });
  assert.doesNotThrow(() => checkAuthResult(ready()), t("PWA4-B1-a: 정상 결과가 거절됐다"));
  // 약속한 칸 = 설계 목록 − 차이 표(묶음이 배정된 값).
  for (const k of AUTH_RESULT_FIELDS.filter((k) => !Object.hasOwn(AUTH_RESULT_PENDING, k))) {
    const r = ready(); delete r[k];
    assert.throws(() => checkAuthResult(r), t(`PWA4-B1-b: 칸 ${k} 가 빠졌는데 통과했다`));
  }
  // 차이 표에 적힌 값을 미리 채우거나 모르는 칸을 더해도 실패다 — 차이 표를 고치지 않고 목록을 바꾸지 못한다.
  for (const k of [...Object.keys(AUTH_RESULT_PENDING), "extra"])
    assert.throws(() => checkAuthResult({ ...ready(), [k]: null }), t(`PWA4-B1-c: 칸 ${k} 가 더해졌는데 통과했다`));
  // 완성된 응답 · 평범하지 않은 객체는 거절한다 — 칸이 다 맞아도.
  class NotPlain {}
  assert.throws(() => checkAuthResult(new Response(null)), t("PWA4-B1-d: 응답을 돌려줬는데 통과했다"));
  assert.throws(() => checkAuthResult(Object.assign(new NotPlain(), ready())),
    t("PWA4-B1-d: 평범한 객체가 아닌데 통과했다"));
  assert.throws(() => checkAuthResult({ ...ready(), kind: "nope" }), t("PWA4-B1-e: 모르는 판정이 통과했다"));
  // 숨은 칸 · 심벌 칸 · 읽을 때 계산되는 칸도 「더한 칸」이다(2026-12-09 Codex 검토 · 중요).
  { const r = ready(); r[Symbol("x")] = 1;
    assert.throws(() => checkAuthResult(r), t("PWA4-B1-c: 심벌 칸이 더해졌는데 통과했다")); }
  { const r = ready(); Object.defineProperty(r, "extra", { value: 1, enumerable: false });
    assert.throws(() => checkAuthResult(r), t("PWA4-B1-c: 숨은 칸이 더해졌는데 통과했다")); }
  { const r = ready(); delete r.uid; Object.defineProperty(r, "uid", { get: () => 1, enumerable: true });
    assert.throws(() => checkAuthResult(r), t("PWA4-B1-c: 읽을 때 계산되는 칸이 통과했다")); }
  // 판정마다 그 판정이 쓰는 값이 실제로 차 있어야 한다.
  for (const [k, v] of [["uid", null], ["nonce", null], ["signedUp", null], ["back", null], ["back", ""],
                        ["gen", "0"], ["gen", NaN]])
    assert.throws(() => checkAuthResult({ ...ready(), [k]: v }), t(`PWA4-B1-f: 발급 직전인데 ${k} 가 비었다`));
  assert.throws(() => checkAuthResult({ ...ready(), kind: "suspended", uid: null }),
    t("PWA4-B1-f: 정지 판정에 재개 표가 없다"));
  assert.throws(() => checkAuthResult({ ...ready(), kind: "suspended", resumeTicket: "" }),
    t("PWA4-B1-f: 정지 판정의 재개 표가 비었다"));
  assert.doesNotThrow(() => checkAuthResult({ ...ready(), kind: "suspended", resumeTicket: "tk" }),
    t("PWA4-B1-f: 재개 표가 있는 정지 판정이 거절됐다"));
  assert.doesNotThrow(() => checkAuthResult({ ...ready(), gen: null }),
    t("PWA4-B1-f: 자격을 못 읽은 발급 직전 판정(세대 없음)이 거절됐다"));
  assert.throws(() => checkAuthResult({ ...ready(), kind: "denied", back: null }),
    t("PWA4-B1-f: 돌려보낼 판정에 주소가 없다"));
  assert.doesNotThrow(() => checkAuthResult({ ...ready(), kind: "state_invalid", back: null }),
    t("PWA4-B1-f: 주소를 믿기 전 판정은 주소 없이 끝나야 한다"));
  // 차이 표: 칸은 설계 목록 안에 있고, 채울 묶음이 PWA-4 의 묶음 번호(2~7)다.
  for (const [k, b] of Object.entries(AUTH_RESULT_PENDING)) {
    assert.ok(AUTH_RESULT_FIELDS.includes(k), t(`PWA4-B1-g: 차이 표의 ${k} 가 설계 목록에 없다`));
    assert.ok(Number.isInteger(b) && b >= 2 && b <= 7, t(`PWA4-B1-g: ${k} 를 채울 묶음이 없다`));
  }
  // 설계 목록이 늘거나 줄면 이 칸 목록도 따라가야 한다 — 설계서 §4-3 표의 행 수와 대조한다.
  const design = fs.readFileSync(new URL("../docs/PWA3_SHARED_API_DESIGN.md", import.meta.url), "utf8");
  const sec = design.slice(design.indexOf("### 4-3."), design.indexOf("### 4-4."));
  const rows = sec.slice(sec.indexOf("| 돌려주는 것 | 무엇 |")).split("\n\n")[0]
    .split("\n").filter((l) => l.startsWith("|")).slice(2);
  assert.equal(rows.length, AUTH_RESULT_FIELDS.length,
    t(`PWA4-B1-h: 설계서 §4-3 표는 ${rows.length}행인데 칸 목록은 ${AUTH_RESULT_FIELDS.length}개다`));
  // 실패 판정은 전부 창구가 바꿀 문구와 상태를 갖는다.
  for (const [k, f] of Object.entries(AUTH_FAIL))
    assert.ok(Number.isInteger(f.s) && typeof f.m === "string" && f.m, t(`PWA4-B1-i: ${k} 의 응답 정보가 없다`));
}


// ══ PWA4-N 봉인 쪽지와 「썼다」 표식 둘(계획서 §13 4-1 · 설계서 §14-0 · 검사 141 · 141c · 141p · 141q) ══
// ⛔ 창구는 아직 없다 — 함수와 장부 문장만 잰다. 표식을 실제로 따는 자리는 관문 6 · 8 조각이다.
{
  const note = await import("../worker/note.js");
  const { makeNote, openNote, noteComplete, guestHash, attemptHash, claimIdv, bumpNoteExpiry,
          claimAccountStmt, ACCOUNT_CLAIM_GUARD, NOTE_MAX, NOTE_TTL, ATTEMPT_KEY_VERSION } = note;
  const { FenceMismatch } = await import("../worker/fence.js");
  const { syncFenceForTest } = await import("./_d1.mjs");
  const { setMode } = await import("../worker/ops.js");
  const { acquireLease } = await import("../worker/ledger.js");
  const { withFence } = await import("../worker/fence.js");
  const NOTE_KEY = Buffer.from(Uint8Array.from({ length: 32 }, (_, i) => 200 - i)).toString("base64url");
  const CAP = 8192;
  const env = makeEnv({ SIGNUP_NOTE_KEY: NOTE_KEY });
  syncFenceForTest(env.DB, env.LEDGER);
  const T0 = 1_800_000_000_000;
  const G = "guest-secret-value";
  const base = { a: "attempt-AAAA", g: await guestHash(G), pk: "PKCIPHER-xyz" };
  const at6 = { d: "IDVSUMMARY-qq", dv: "mockidv-v1", age14: true, bd: "BDCIPHER-zz" };
  const at7 = { pv: "PVHASH-77", ta: T0 - 5 };
  const mk = (s, extra = {}, o = {}) => makeNote(env, "kakao", { s, ...base, ...(s >= 6 ? at6 : {}), ...(s >= 7 ? at7 : {}), ...extra },
    { now: T0, noteMax: CAP, ...o });
  const op = (text, expect, o = {}) => openNote(env, text, { provider: "kakao", expect, guest: G, now: T0 + 1, noteMax: CAP, ...o });

  // N1. 크기 상한이 비어 있으면 만들지도 열지도 않는다.
  assert.equal(NOTE_MAX, null, t("N1: 쪽지 크기 상한이 실측 전에 채워졌다"));
  await assert.rejects(makeNote(env, "kakao", { s: 4, ...base }, { now: T0 }), /size cap/, t("N1: 상한 없이 쪽지를 만들었다"));
  const n4 = await mk(4);
  assert.equal(await openNote(env, n4, { provider: "kakao", expect: 4, guest: G, now: T0 + 1 }), null,
    t("N1: 상한 없이 쪽지를 열었다"));

  // N2. 정상 — 단계마다 그 단계의 쪽지만 열린다(141c · R-SEAL-4).
  for (const s of [4, 5, 6, 7]) {
    const x = await mk(s);
    const p = await op(x, s);
    assert.ok(p && p.s === s && p.a === base.a && p.p === "kakao" && p.exp === T0 + NOTE_TTL, t(`N2: 단계 ${s} 쪽지가 안 열렸다`));
    for (const other of [4, 5, 6, 7].filter((v) => v !== s))
      assert.equal(await op(x, other), null, t(`N2: 단계 ${s} 쪽지가 단계 ${other} 자리에서 열렸다`));
  }

  // N3. 그 단계에 있어야 할 값이 빠지면 만들지 않는다(조건 ⓐ · ⓖ).
  for (const [s, drop] of [[4, "a"], [4, "g"], [4, "pk"], [6, "d"], [6, "dv"], [6, "bd"], [7, "pv"], [7, "ta"]]) {
    await assert.rejects(mk(s, { [drop]: undefined }), /missing values/, t(`N3: 단계 ${s} 에서 ${drop} 없이 쪽지를 만들었다`));
  }
  await assert.rejects(mk(6, { age14: false }), /missing values/, t("N3: 만 14세 판정이 거짓인 쪽지를 만들었다"));
  assert.equal(noteComplete({ s: 8 }), false, t("N3: 모르는 단계를 완전하다고 봤다"));

  // N4. 손님 확인값(R-SEAL-5 · 조건 ⓓ) — 다르거나 없으면 null.
  const n6 = await mk(6);
  assert.equal(await op(n6, 6, { guest: "someone-else" }), null, t("N4: 다른 손님 확인값으로 열렸다"));
  assert.equal(await op(n6, 6, { guest: "" }), null, t("N4: 손님 확인값 없이 열렸다"));
  assert.equal(await op(n6, 6, { guest: base.g }), null, t("N4: 요약을 그대로 내도 열렸다 — 원문이 아니다"));

  // N5. 만료(조건 ⓑ) · 머리 고치기.
  assert.equal(await op(n6, 6, { now: T0 + NOTE_TTL }), null, t("N5: 만료 순간에 열렸다"));
  assert.ok(await op(n6, 6, { now: T0 + NOTE_TTL - 1 }), t("N5: 만료 직전에 안 열렸다"));
  const parts = n6.split(".");
  assert.equal(await op([parts[0], String(T0 + NOTE_TTL + 60e3), parts[2], parts[3]].join("."), 6), null,
    t("N5: 만료 머리를 늘린 쪽지가 열렸다"));
  assert.equal(await op(["n2", ...parts.slice(1)].join("."), 6), null, t("N5: 판 머리를 바꾼 쪽지가 열렸다"));
  assert.equal(await op(n6 + "x", 6), null, t("N5: 암호문을 고친 쪽지가 열렸다"));
  for (const bad of ["n1.x", `n1.${parts[1]}.@@@.${parts[3]}`, `n1.${parts[1]}.${parts[2]}.${parts[3]}.extra`, "", null])
    assert.equal(await op(bad, 6), null, t(`N5: 모양이 틀린 쪽지가 열렸거나 터졌다 ${String(bad).slice(0, 12)}`));

  // N6. 결속(141q) — 제공자 · 앱 주소가 다르면 안 열린다 · 같은 값을 두 번 봉인하면 글자가 다르다.
  assert.equal(await op(n6, 6, { provider: "naver" }), null, t("N6: 다른 제공자 자리에서 열렸다"));
  const envOther = { ...env, APP_ORIGIN: "https://other.test" };
  assert.equal(await openNote(envOther, n6, { provider: "kakao", expect: 6, guest: G, now: T0 + 1, noteMax: CAP }), null,
    t("N6: 다른 앱 주소에서 열렸다"));
  assert.notEqual(await mk(6), await mk(6), t("N6: 같은 값을 두 번 봉인했는데 글자가 같다"));
  // nonce 자리만 따로 본다 — 쪽지 번호가 봉인마다 달라 글자 전체 비교로는 nonce 재사용이 안 보인다.
  assert.notEqual((await mk(6)).split(".")[2], (await mk(6)).split(".")[2], t("N6: 두 봉인이 같은 nonce 를 썼다"));
  // 열쇠를 가진 쪽만 만들 수 있는 쪽지로 결속 · 겉속 대조를 따로 잰다(속 값과 결속 중 하나만 남아도 막히는지).
  const rawSeal = async (body, aadProvider, outerExp) => {
    const k = await crypto.subtle.importKey("raw", Buffer.from(NOTE_KEY, "base64url"), { name: "AES-GCM" }, false, ["encrypt"]);
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const ct = await crypto.subtle.encrypt({ name: "AES-GCM", iv,
      additionalData: new TextEncoder().encode(`n1|note|${aadProvider}|${ORIGIN}|${outerExp}`) }, k, new TextEncoder().encode(JSON.stringify(body)));
    return `n1.${outerExp}.${Buffer.from(iv).toString("base64url")}.${Buffer.from(ct).toString("base64url")}`;
  };
  const E = T0 + NOTE_TTL;
  const good = { s: 6, ...base, ...at6, n: "nid", p: "kakao", exp: E };
  assert.ok(await op(await rawSeal(good, "kakao", E), 6), t("N6: 손으로 봉인한 정상 쪽지가 안 열렸다 — 시험 도구가 틀렸다"));
  assert.equal(await op(await rawSeal(good, "naver", E), 6), null, t("N6: 결속의 제공자가 다른데 열렸다"));
  assert.equal(await op(await rawSeal({ ...good, exp: E + 60e3 }, "kakao", E), 6), null, t("N6: 속 만료가 겉과 다른데 열렸다"));
  assert.equal(await op(await rawSeal({ ...good, p: "naver" }, "kakao", E), 6), null, t("N6: 속 제공자가 겉과 다른데 열렸다"));

  // N7. 141p — 우리만 연다: 글자 · base64url 을 풀어도 담는 값이 0건 · 다른 열쇠로는 안 열린다.
  const decoded = n6.split(".").map((x) => { try { return Buffer.from(x, "base64url").toString("latin1"); } catch { return ""; } }).join("|");
  for (const v of [base.a, base.pk, at6.d, at6.dv, at6.bd, base.g])
    assert.ok(!n6.includes(v) && !decoded.includes(v), t(`N7: 쪽지 글자에 담는 값 ${v} 가 보인다`));
  for (const k of [KEY32, Buffer.from(Uint8Array.from({ length: 32 }, (_, i) => i)).toString("base64url")])
    assert.equal(await openNote({ ...env, SIGNUP_NOTE_KEY: k }, n6, { provider: "kakao", expect: 6, guest: G, now: T0 + 1, noteMax: CAP }), null,
      t("N7: 다른 열쇠로 열렸다"));
  await assert.rejects(makeNote({ ...env, SIGNUP_NOTE_KEY: "short" }, "kakao", { s: 4, ...base }, { now: T0, noteMax: CAP }),
    /32 bytes|base64/, t("N7: 32바이트가 아닌 열쇠로 봉인했다"));

  // N8. 마지막 창구의 조건 ⓕ — 판이 다르면 안 열린다.
  const n7 = await mk(7);
  assert.ok(await op(n7, 7, { activeIdvVersion: "mockidv-v1" }), t("N8: 활성 판 쪽지가 안 열렸다"));
  assert.equal(await op(n7, 7, { activeIdvVersion: "mockidv-v2" }), null, t("N8: 옛 판 쪽지가 열렸다"));

  // N9. 크기 상한을 넘으면 만들지 않는다.
  await assert.rejects(mk(4, {}, { noteMax: 100 }), /too long/, t("N9: 상한을 넘는 쪽지를 만들었다"));
  assert.equal(await op(n6, 6, { noteMax: n6.length - 1 }), null, t("N9: 상한을 넘는 쪽지를 열었다"));

  // N10. 가입 시도 번호의 요약 — 다른 함수 · 「attempt|」 머리말 · 같은 열쇠 판.
  const h1 = await attemptHash(env, "attempt-AAAA");
  assert.equal(h1, await attemptHash(env, "attempt-AAAA"), t("N10: 같은 번호의 요약이 다르다"));
  assert.notEqual(h1, await attemptHash(env, "attempt-BBBB"), t("N10: 다른 번호의 요약이 같다"));
  assert.notEqual(h1, await stateTombstone(env, "attempt-AAAA"), t("N10: 머리말 없이 지금 표식 요약과 같다"));
  assert.equal(ATTEMPT_KEY_VERSION, 1, t("N10: 판 번호가 표식 열쇠 판과 다르다"));
  await assert.rejects(attemptHash({ ...env, TOMBSTONE_KEY: "" }, "x"), /not configured/, t("N10: 열쇠 없이 요약했다"));

  // N11. 표식 ⓐ — 쪽지가 살아 있을 때만 · 한 번만 · 동시에 둘이면 하나.
  const req = (fn) => asRequest(env, fn);
  const row = (h) => env.DB._db.prepare("SELECT * FROM consumed_signup_states WHERE state_hash = ?").get(h);
  const hA = await attemptHash(env, "N11-a");
  assert.equal(await req((fe) => claimIdv(fe, { hash: hA, noteExp: T0, lastExp: T0 + NOTE_TTL, now: T0 })), false,
    t("N11: 만료 순간의 쪽지로 표식을 땄다"));
  assert.equal(row(hA), undefined, t("N11: 만료 쪽지가 행을 남겼다"));
  assert.equal(await req((fe) => claimIdv(fe, { hash: hA, noteExp: T0 + 5, lastExp: T0 + NOTE_TTL, now: T0 })), true,
    t("N11: 살아 있는 쪽지로 표식을 못 땄다"));
  const r = row(hA);
  assert.deepEqual([r.kind, Number(r.key_version), r.idv_claimed_at, r.account_claimed_at, r.last_message_expires_at, r.expires_at],
    ["signup", 1, T0, null, T0 + NOTE_TTL, T0 + NOTE_TTL], t("N11: 표식 행 모양 " + JSON.stringify(r)));
  assert.equal(await req((fe) => claimIdv(fe, { hash: hA, noteExp: T0 + 5, lastExp: T0 + NOTE_TTL, now: T0 })), false,
    t("N11: 같은 가입 시도로 표식을 두 번 땄다"));
  // 부르는 쪽이 지금 쪽지보다 짧은 만료를 줘도 행은 지금 쪽지만큼은 산다.
  const hS = await attemptHash(env, "N11-short");
  assert.equal(await req((fe) => claimIdv(fe, { hash: hS, noteExp: T0 + 500, lastExp: T0 + 1, now: T0 })), true, t("N11: 짧은 만료로 못 땄다"));
  assert.deepEqual([row(hS).last_message_expires_at, row(hS).expires_at], [T0 + 500, T0 + 500], t("N11: 표식 행이 지금 쪽지보다 먼저 만료된다"));
  await assert.rejects(req((fe) => claimIdv(fe, { hash: hS, noteExp: T0 + 5, lastExp: undefined, now: T0 })), /integers/, t("N11: 만료 없이 표식 문장을 보냈다"));
  const hB = await attemptHash(env, "N11-b");
  const both = await Promise.all([1, 2].map(() => req((fe) => claimIdv(fe, { hash: hB, noteExp: T0 + 5, lastExp: T0 + 9, now: T0 }))));
  assert.deepEqual(both.filter(Boolean).length, 1, t("N11: 동시에 둘이 다 표식을 땄거나 둘 다 못 땄다"));

  // N12. 만료 올리기 — 위로만 · 두 칸 함께 · 행이 없으면 안 만든다.
  await req((fe) => bumpNoteExpiry(fe, { hash: hA, exp: T0 + 1 }));
  assert.deepEqual([row(hA).last_message_expires_at, row(hA).expires_at], [T0 + NOTE_TTL, T0 + NOTE_TTL], t("N12: 만료를 내렸다"));
  await req((fe) => bumpNoteExpiry(fe, { hash: hA, exp: T0 + 2 * NOTE_TTL }));
  assert.deepEqual([row(hA).last_message_expires_at, row(hA).expires_at], [T0 + 2 * NOTE_TTL, T0 + 2 * NOTE_TTL], t("N12: 만료를 안 올렸다"));
  const hNone = await attemptHash(env, "N12-none");
  await req((fe) => bumpNoteExpiry(fe, { hash: hNone, exp: T0 + 1 }));
  assert.equal(row(hNone), undefined, t("N12: 표식 앞의 가입 시도를 장부에 적었다"));

  // N13. 표식 ⓑ — ⓐ 가 있어야 · 쪽지가 살아 있어야 · 고유값 하나만 이기고 뒤 문장은 이긴 쪽만.
  env.DB._db.exec("CREATE TABLE IF NOT EXISTS probe_n13 (who TEXT)");
  const finish = (fe, h, nonce, noteExp, now = T0) => fe.DB.batch([
    claimAccountStmt(fe, { hash: h, nonce, noteExp, now }),
    fe.DB.prepare(`INSERT INTO probe_n13 (who) SELECT ? WHERE ${ACCOUNT_CLAIM_GUARD} AND {FENCE}`).bind(nonce, h, nonce),
  ]);
  const probes = () => env.DB._db.prepare("SELECT who FROM probe_n13 ORDER BY who").all().map((x) => x.who);
  await req((fe) => finish(fe, hNone, "nz", T0 + 5));
  assert.deepEqual(probes(), [], t("N13: 표식 ⓐ 없이 계정 묶음이 지났다"));
  // ⓐ 없이 생긴 가입 행(지금 코드로는 안 생긴다)에도 조용히 0행 — 장부 제약 오류로 터지지 않는다.
  const hRaw = await attemptHash(env, "N13-raw");
  env.DB._db.prepare("INSERT INTO consumed_signup_states (state_hash, kind, key_version, expires_at) VALUES (?, 'signup', 1, ?)").run(hRaw, T0 + 9);
  await req((fe) => finish(fe, hRaw, "nr", T0 + 5));
  assert.deepEqual([probes(), row(hRaw).account_claimed_at], [[], null], t("N13: 표식 ⓐ 없는 가입 행으로 계정 묶음이 지났다"));
  await req((fe) => finish(fe, hB, "late", T0));
  assert.deepEqual(probes(), [], t("N13: 만료 순간의 쪽지로 계정 묶음이 지났다"));
  await Promise.all(["n1", "n2"].map((nc) => req((fe) => finish(fe, hB, nc, T0 + 5))));
  const won = probes();
  assert.equal(won.length, 1, t("N13: 동시에 둘이 계정 묶음을 지났거나 둘 다 못 지났다 " + JSON.stringify(won)));
  assert.equal(row(hB).account_claim_nonce, won[0], t("N13: 이긴 고유값과 장부의 고유값이 다르다"));
  await req((fe) => finish(fe, hB, "n3", T0 + 5));
  assert.equal(probes().length, 1, t("N13: 계정 묶음이 두 번 지났다"));

  // N14. 문장은 울타리를 지난다 — 감싸지 않은 장부로는 죽고, 옛 세대로는 0행 + 불일치.
  await assert.rejects(claimIdv(env, { hash: await attemptHash(env, "N14"), noteExp: T0 + 5, lastExp: T0 + 9, now: T0 }),
    t("N14: 울타리 없이 표식 문장이 돌았다"));
  const stale = await acquireLease(env);
  await setMode(env, "maintenance");
  await assert.rejects(claimIdv(withFence(env, stale), { hash: await attemptHash(env, "N14b"), noteExp: T0 + 5, lastExp: T0 + 9, now: T0 }),
    (e) => e instanceof FenceMismatch, t("N14: 옛 세대로 표식을 땄다"));
  assert.equal(row(await attemptHash(env, "N14b")), undefined, t("N14: 옛 세대가 행을 남겼다"));
}

console.log(`test-signup: ${n}개 통과 — 가입 state AEAD(nonce·AAD·키 길이·키 분리) · `
  + `필수 항목 fail-closed · 정책 기록 ${REQUIRED_POLICY_EVENTS}종 원자성 · CHECK 강제 · `
  + `소비 표식(순차·동시·재소비) · 로그인 경로가 계정을 안 만듦 · 만료 정리 · 로그 0건 · `
  + `T70 Turnstile(토큰 없음·위조·재사용·만료·검증 실패·시크릿 부재·콜백 대조·범위) · `
  + `T73 부분 시크릿(화면·시작·콜백·로그인에서 행 0건) · T74 action·hostname 대조 · `
  + `T77 제공자별 시크릿 쌍(9경우 · 카카오 선택 정책 유지 · 외부 호출 0) · `
  + `T91 데이터 최소화(scope 허용목록 · users 칸 고정 · 살찐 응답의 PII 가 두 DB 어디에도 0건) · `
  + `PWA4-B1 로그인 완료 심사관의 결과 계약(빠진 칸 · 더한 칸 · 응답 금지 · 차이 표 · 설계 행 수) · `
  + `PWA4-N 봉인 쪽지(크기 상한 · 단계 · 빠진 값 · 손님 확인값 · 만료 · 결속 · 우리만 연다 · 활성 판)와 표식 ⓐ ⓑ(살아 있을 때만 · 한 번만 · 동시 하나 · 울타리)`);
