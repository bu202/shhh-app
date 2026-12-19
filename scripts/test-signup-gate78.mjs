// 가입 7 · 8 — 약관 · 나이 확인 창구(`POST /api/signup/terms`)와 회원증 창구(`POST /api/signup/finish`).
// `node scripts/test-signup-gate78.mjs`
//
// 계획서 §13 조각 ④ · 결정24-가 · 25-가 · 26-가 · 규칙 [R-SEAL-6] · [R-SEAL-10] · 설계 가입 단계표 7 · 8 행.
// worker/index.js 를 **그대로 불러** 진짜 sqlite(D1 셰임) 위에서 돈다. 앞 관문의 쪽지는 쪽지 함수로 직접 찍는다 —
// 그 관문들은 test-signup-gate45 · test-signup-idv 가 잰다.
import "./_workers-shim.mjs";
import "./_build-contract.mjs";
import assert from "node:assert";
import worker from "../worker/index.js";
import { makeNote, openNote, guestHash, sealBirthdate, idvSubjectHash, attemptHash, claimIdv, GATE6, IDV_KEY_VERSION, NOTE_TTL } from "../worker/note.js";
import { REQUIRED_POLICY_EVENTS } from "../worker/index.js";
import { POLICY_BUNDLE } from "../worker/policies.js";
import { makeD1, makeLedger, asRequest } from "./_d1.mjs";
import { createHash } from "node:crypto";

const ORIGIN = "https://app.test";
const key = (f) => Buffer.from(Uint8Array.from({ length: 32 }, (_, i) => f(i) & 255)).toString("base64url");
const KEY32 = key((i) => i + 7), NOTE_KEY = key((i) => 90 + i), PTK = key((i) => 5 * i + 2), BD_KEY = key((i) => 40 + 3 * i);
const CAP = 8192;
let n = 0;
const t = (m) => { n++; return m; };
const makeEnv = (extra = {}) => ({
  APP_ORIGIN: ORIGIN, STATE_KEY: "test-signing-key", RL_KEY: "test-rl-key", DEV_RATE_LIMIT: "1",
  SIGNUP_STATE_KEY: KEY32, TOMBSTONE_KEY: "test-tombstone-key", DELETION_KEY: "test-deletion-key",
  SESSION_ENVELOPE_KEY: "test-session-envelope-key",
  TURNSTILE_SECRET: "test-turnstile-secret", TURNSTILE_SITE_KEY: "0xTEST",
  KAKAO_ID: "id", KAKAO_SECRET: "s", NAVER_ID: "id", NAVER_SECRET: "s",
  SIGNUP_NOTE_KEY: NOTE_KEY, PROVIDER_TOKEN_KEY: PTK, IDV_SUBJECT_KEY: "test-idv-subject-key", BIRTHDATE_KEY: BD_KEY,
  DB: makeD1(), LEDGER: makeLedger(), ...extra,
});
// 횟수 제한 칸(창구 앞 공통 장치)은 빼고 센다 — 그 칸은 모든 창구가 쓴다.
const rows = (env) => {
  let c = 0;
  for (const db of [env.DB._db, env.LEDGER._db])
    for (const { name } of db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE 'd1_%' AND name <> 'rate_limits'").all())
      c += db.prepare(`SELECT COUNT(*) n FROM "${name}"`).get().n;
  return c;
};
// 바깥을 부르면 센다 — 가입 7 은 바깥을 부르지 않는다.
let outside = 0;
globalThis.fetch = async () => { outside++; return new Response("{}", { status: 500 }); };

const G = "guest-raw-secret-gate78";
let ipn = 0;
// 단계 6 쪽지 — 본인확인 창구가 내는 모양 그대로(같은 시도 · 같은 손님 · 열쇠 · 구분값 · 판정 · 잠근 생년월일).
async function note6(env, o = {}) {
  return makeNote(env, o.provider || "kakao", {
    s: 6, a: o.a || "attempt-" + Math.random(), g: await guestHash(o.guest || G), pk: "PK-gate78", u: o.u || "subject-" + Math.random(),
    d: await idvSubjectHash(env, o.di || "di-" + Math.random()), dv: IDV_KEY_VERSION, age14: true,
    bd: await sealBirthdate(env, "20000101"), ...(o.x || {}),
  }, { noteMax: CAP });
}
async function terms(env, noteText, o = {}) {
  const h = { "Content-Type": "application/json", "CF-Connecting-IP": `198.51.100.${(++ipn % 250) + 1}` };
  if (o.origin !== null) h.Origin = ORIGIN;
  if (noteText) h.Cookie = "shh_g=" + noteText;
  if (o.guest !== null) h["X-Shh-Guest"] = o.guest ?? G;
  const body = { provider: o.provider || "kakao", terms: true, age14: true, pv: POLICY_BUNDLE.pv, ...(o.body || {}) };
  outside = 0;
  const res = await worker.fetch(new Request(ORIGIN + "/api/signup/terms", { method: "POST", headers: h, body: JSON.stringify(body) }), env);
  const raw = await res.text();
  let j = null; try { j = raw ? JSON.parse(raw) : null; } catch { /* 본문 없음 */ }
  const set = res.headers.get("Set-Cookie");
  return { status: res.status, body: j, set, note: ((set || "").match(/shh_g=([^;]*)/) || [])[1] || null };
}
const open7 = (env, text) => openNote(env, text, { provider: "kakao", expect: 7, guest: G, noteMax: CAP });

GATE6.noteMax = CAP;

// ══ T1. 정상 — 204 · 단계 7 쪽지가 앞 값을 그대로 옮기고 지금 판과 시각을 싣는다 · 바깥 0 · 장부 0 ══
{
  const env = makeEnv();
  const text = await note6(env);
  const p6 = await openNote(env, text, { provider: "kakao", expect: 6, guest: G, noteMax: CAP });
  const before = rows(env);
  const t0 = Date.now();
  const r = await terms(env, text);
  assert.equal(r.status, 204, t(`T1: 정상 약관 확인이 ${r.status} 다 ${JSON.stringify(r.body)}`));
  const p7 = await open7(env, r.note);
  assert.ok(p7, t("T1: 단계 7 쪽지를 안 줬다"));
  for (const k of ["a", "g", "pk", "u", "d", "dv", "age14", "bd"])
    assert.deepEqual(p7[k], p6[k], t(`T1: 단계 7 쪽지가 앞 쪽지의 ${k} 를 옮기지 않았다`));
  assert.equal(p7.pv, POLICY_BUNDLE.pv, t("T1: 서명한 판이 지금 판이 아니다"));
  assert.ok(p7.ta >= t0 && p7.ta <= Date.now(), t("T1: 서명 시각이 서버 시각이 아니다"));
  assert.equal(outside, 0, t("T1: 약관 창구가 바깥을 불렀다"));
  assert.equal(rows(env), before, t("T1: 약관 창구가 장부에 썼다"));
  assert.match(r.set, /HttpOnly/, t("T1: 가입 쿠키 속성이 다르다"));
}

// ══ T2. 쪽지가 안 통하면 409 · 쿠키 0 — 입력이 틀려도 쪽지 검사가 먼저다 ══
{
  const env = makeEnv();
  const text = await note6(env);
  const s5 = await makeNote(env, "kakao", { s: 5, a: "a5", g: await guestHash(G), pk: "PK", u: "s5" }, { noteMax: CAP });
  const ok = await terms(env, text);
  for (const [label, nt, o] of [["쪽지 없음", null, {}], ["단계 5 쪽지", s5, {}], ["단계 7 쪽지", ok.note, {}],
      ["다른 손님", text, { guest: "x" }], ["손님 값 없음", text, { guest: null }], ["다른 제공자", text, { provider: "naver" }],
      ["모르는 제공자", text, { provider: "google" }], ["망가진 쪽지", text + "x", {}],
      ["쪽지 없음 · 입력도 틀림", null, { body: { terms: false } }]]) {
    const r = await terms(env, nt, o);
    assert.equal(r.status, 409, t(`T2(${label}): ${r.status} 다`));
    assert.equal(r.set, null, t(`T2(${label}): 실패 답이 가입 쿠키를 건드렸다`));
  }
}

// ══ T3. 결정25-가 — 진술은 정확히 「예」 · 판은 지금 판 · 실패 답은 쿠키를 안 건드린다 ══
{
  const env = makeEnv();
  const text = await note6(env);
  for (const bad of [{ terms: false }, { terms: undefined }, { terms: "true" }, { terms: 1 },
                     { age14: false }, { age14: undefined }, { age14: 1 }, { age14: "y" }]) {
    const r = await terms(env, text, { body: bad });
    assert.equal(r.status, 400, t(`T3: ${JSON.stringify(bad)} 로 지났다(${r.status})`));
    assert.deepEqual(r.body.needed, ["terms", "age14"], t("T3: 무엇이 필요한지 안 알려준다"));
    assert.equal(r.set, null, t(`T3: ${JSON.stringify(bad)} 실패 답이 쿠키를 건드렸다`));
  }
  for (const pv of ["old-pv", "", undefined]) {
    const r = await terms(env, text, { body: { pv } });
    assert.equal(r.status, 409, t(`T3: 판 ${pv} 로 ${r.status} 다`));
    assert.equal(r.body.error, "약관이 새로 바뀌었어요. 다시 가입해 주세요", t("T3: 판이 바뀐 답의 문장이 다르다"));
    assert.equal(r.set, null, t("T3: 판이 바뀐 답이 쿠키를 건드렸다"));
  }
  // 같은 쪽지로 고쳐 다시 내면 지난다 — 실패가 시도를 소진하지 않는다.
  assert.equal((await terms(env, text)).status, 204, t("T3: 실패 뒤 같은 쪽지로 다시 낸 것이 막혔다"));
}

// ══ T4. Origin · 준비 검사 — 403 · 503 · 쿠키 0 ══
{
  const base = makeEnv();
  const text = await note6(base);
  const r0 = await terms(base, text, { origin: null });
  assert.equal(r0.status, 403, t("T4: Origin 없는 요청이 403 이 아니다"));
  for (const [label, extra, cap] of [["쪽지 열쇠 없음", { SIGNUP_NOTE_KEY: undefined }, CAP],
      ["세션 봉투 열쇠 없음", { SESSION_ENVELOPE_KEY: undefined }, CAP], ["상한 비었음", {}, null],
      ["쪽지의 제공자 설정이 빠짐", { KAKAO_ID: undefined }, CAP]]) {
    GATE6.noteMax = cap;
    const r = await terms({ ...base, ...extra }, text);
    assert.equal(r.status, 503, t(`T4(${label}): ${r.status} 다`));
    assert.equal(r.set, null, t(`T4(${label}): 준비 안 된 창구가 쿠키를 건드렸다`));
  }
  GATE6.noteMax = CAP;
}

// ══════════════════════════ 가입 8 — 회원증 창구 ══════════════════════════
const RE_SG = /shh_g=([^;]*)/;
// 단계 7 쪽지 + 본인확인 창구가 땄을 표식 ⓐ 행. 쪽지 함수 · 표식 함수를 그대로 쓴다.
async function note7(env, o = {}) {
  const a = o.a || "attempt-" + Math.random();
  const now = o.now ?? Date.now();
  if (o.claim !== false) {
    const hash = await attemptHash(env, a);
    assert.ok(await asRequest(env, (fe) => claimIdv(fe, { hash, noteExp: now + NOTE_TTL, lastExp: now + 2 * NOTE_TTL, now })),
      t("준비: 표식 ⓐ 를 못 땄다"));
  }
  const text = await makeNote(env, o.provider || "kakao", {
    s: 7, a, g: await guestHash(G), pk: "k1.nonce.cipher-" + a, u: o.u || "subject-" + a,
    d: await idvSubjectHash(env, o.di || "di-" + a), dv: o.dv || IDV_KEY_VERSION, age14: true, bd: "b1.bdcipher-" + a,
    pv: o.pv || POLICY_BUNDLE.pv, ta: now - 1000,
  }, { now, noteMax: CAP });
  return { a, text, now };
}
async function finish(env, noteText, o = {}) {
  const h = { "Content-Type": "application/json", "CF-Connecting-IP": `203.0.113.${(++ipn % 250) + 1}` };
  if (o.origin !== null) h.Origin = ORIGIN;
  if (noteText) h.Cookie = "shh_g=" + noteText;
  if (o.guest !== null) h["X-Shh-Guest"] = o.guest ?? G;
  outside = 0;
  const res = await worker.fetch(new Request(ORIGIN + "/api/signup/finish", { method: "POST", headers: h,
    body: JSON.stringify({ provider: o.provider || "kakao" }) }), env);
  const raw = await res.text();
  let j = null; try { j = raw ? JSON.parse(raw) : null; } catch { /* 본문 없음 */ }
  const set = res.headers.get("Set-Cookie") || "";
  return { status: res.status, body: j, set, session: ((set.match(/shh_s=([^;]*)/) || [])[1]) || null,
           clearsSignup: /shh_g=;[^,]*Max-Age=0/.test(set), touchesSignup: RE_SG.test(set) };
}
const q = (env, sql, ...a) => env.DB._db.prepare(sql).all(...a);
const n1 = (env, tb) => env.DB._db.prepare(`SELECT COUNT(*) n FROM ${tb}`).get().n;
const sha = (s) => createHash("sha256").update(s).digest("base64url");

// ══ F1. 성공 — 한 묶음에 계정 · 표식 ⓑ · 정책 기록 · 출입증 · 맡긴 열쇠 · 생년월일 · 마지막 방문 ══
{
  const env = makeEnv();
  const { a, text, now } = await note7(env);
  const t0 = Date.now();
  const r = await finish(env, text);
  assert.equal(r.status, 200, t(`F1: 성공이 ${r.status} 다 ${JSON.stringify(r.body)}`));
  assert.deepEqual(r.body, { ok: true }, t("F1: 본문에 성공 표시 말고 다른 것이 실렸다(결정24-가)"));
  assert.ok(r.session && r.session.length > 20, t("F1: 출입증 쿠키를 안 줬다"));
  assert.match(r.set, /shh_s=[^;]+; HttpOnly; Secure; SameSite=Lax; Path=\/api; Max-Age=\d+/, t("F1: 출입증 쿠키 속성이 지금 로그인과 다르다"));
  assert.ok(r.clearsSignup, t("F1: 성공 답이 가입 쿠키를 안 지웠다([R-SEAL-10] ②)"));
  assert.ok(!JSON.stringify(r.body).includes(r.session), t("F1: 본문에 출입증이 실렸다"));
  const u = q(env, "SELECT * FROM users");
  assert.equal(u.length, 1, t("F1: 계정이 하나가 아니다"));
  const row = u[0];
  assert.equal(row.provider, "kakao", t("F1: 제공자가 다르다"));
  assert.equal(row.provider_subject, "subject-" + a, t("F1: 회원번호가 쪽지의 것이 아니다(결정27-가)"));
  assert.equal(row.idv_subject_hmac, await idvSubjectHash(env, "di-" + a), t("F1: 본인확인 요약이 쪽지의 것이 아니다"));
  assert.equal(row.idv_key_version, IDV_KEY_VERSION, t("F1: 본인확인 요약 판이 다르다"));
  assert.equal(row.birthdate_enc, "b1.bdcipher-" + a, t("F1: 생년월일 암호문을 풀거나 바꿨다"));
  assert.equal(row.provider_token_enc, "k1.nonce.cipher-" + a, t("F1: 맡긴 열쇠 암호문을 풀거나 바꿨다"));
  assert.equal(row.provider_token_key_version, "k1", t("F1: 맡긴 열쇠 판이 다르다"));
  assert.ok(row.last_login_at >= t0 && row.last_login_at <= Date.now(), t("F1: 마지막 방문 날짜가 없다"));
  assert.equal(row.session_version, 0, t("F1: 세대가 0 이 아니다"));
  const ev = q(env, "SELECT * FROM policy_events WHERE user_id = ?", row.id);
  assert.equal(ev.length, REQUIRED_POLICY_EVENTS, t("F1: 정책 기록 수가 다르다"));
  for (const e of ev) {
    assert.equal(e.document_version, POLICY_BUNDLE.docs[e.kind].hash, t(`F1: ${e.kind} 기록의 판이 다르다`));
    assert.equal(e.occurred_at, now - 1000, t(`F1: ${e.kind} 기록 시각이 쪽지의 서명 시각이 아니다(141t)`));
  }
  const ss = q(env, "SELECT * FROM sessions");
  assert.ok(ss.length === 1 && ss[0].user_id === row.id && ss[0].token_hash === sha(decodeURIComponent(r.session)),
    t("F1: 출입증 행이 그 계정 · 그 쿠키의 것이 아니다"));
  const mk = q(env, "SELECT * FROM consumed_signup_states WHERE state_hash = ?", await attemptHash(env, a))[0];
  assert.ok(mk && mk.account_claimed_at > 0 && mk.account_claim_nonce, t("F1: 표식 ⓑ 가 안 찍혔다"));
  assert.equal(outside, 0, t("F1: 회원증 창구가 바깥을 불렀다"));
  // 출입증이 실제로 통한다 — 지금 로그인과 같은 길로 「나」를 묻는다.
  const me = await worker.fetch(new Request(ORIGIN + "/api/me", { headers: { Origin: ORIGIN, Cookie: "shh_s=" + r.session } }), env);
  assert.equal(me.status, 200, t(`F1: 받은 출입증으로 「나」를 물으니 ${me.status} 다`));

  // ══ F2. 같은 마지막 쪽지를 두 번 — 둘째는 한 답 거절 · 가입 쿠키를 지운다 · 아무것도 더 안 생긴다 ══
  const r2 = await finish(env, text);
  assert.equal(r2.status, 409, t(`F2: 같은 쪽지 두 번째가 ${r2.status} 다`));
  assert.equal(r2.body.error, "이미 처리된 가입 요청이에요. 다시 시작해 주세요", t("F2: 거절 문장이 다르다"));
  assert.ok(r2.clearsSignup && !r2.session, t("F2: 거절 답이 가입 쿠키를 안 지웠거나 출입증을 줬다"));
  assert.ok(n1(env, "users") === 1 && n1(env, "sessions") === 1 && n1(env, "policy_events") === REQUIRED_POLICY_EVENTS,
    t("F2: 두 번째 쪽지가 무언가를 더 적었다"));
}

// ══ F3. 같은 가입 시도의 서로 다른 마지막 쪽지 둘 — 동시에 내도 계정은 하나([R-SEAL-8] · 141b) ══
{
  const env = makeEnv();
  const x = await note7(env, { a: "attempt-same" });
  const y = await note7(env, { a: "attempt-same", claim: false });
  assert.notEqual(x.text, y.text, t("F3: 준비 — 두 쪽지가 같다"));
  const rs = await Promise.all([finish(env, x.text), finish(env, y.text)]);
  assert.deepEqual(rs.map((r) => r.status).sort(), [200, 409], t(`F3: 답이 ${rs.map((r) => r.status)} 다`));
  assert.ok(n1(env, "users") === 1 && n1(env, "sessions") === 1 && n1(env, "policy_events") === REQUIRED_POLICY_EVENTS,
    t("F3: 같은 시도로 계정 · 기록이 둘 생겼다"));
}

// ══ F4. 표식 ⓐ 가 없는 시도(본인확인을 안 지났다) — 조건 ⓒ 거절 · 아무것도 안 적는다 ══
{
  const env = makeEnv();
  const { text } = await note7(env, { claim: false });
  const r = await finish(env, text);
  assert.ok(r.status === 409 && r.clearsSignup, t(`F4: 표식 ⓐ 없는 쪽지가 ${r.status} 다`));
  assert.ok(n1(env, "users") === 0 && n1(env, "sessions") === 0 && n1(env, "policy_events") === 0, t("F4: 무언가를 적었다"));
}

// ══ F5. 쪽지가 안 통하면 한 답 거절 · 가입 쿠키를 지운다 · 표식 ⓑ 도 안 찍힌다 ══
{
  const env = makeEnv();
  const ok = await note7(env, { a: "attempt-f5" });
  const s6 = await note6(env, { a: "attempt-f5" });
  const old = await note7(env, { a: "attempt-f5-old", now: Date.now() - NOTE_TTL - 5 });
  const badDv = await note7(env, { a: "attempt-f5-dv", dv: "v0" });
  for (const [label, nt, o] of [["쪽지 없음", null, {}], ["단계 6 쪽지", s6, {}], ["만료", old.text, {}], ["옛 본인확인 판", badDv.text, {}],
      ["다른 손님", ok.text, { guest: "x" }], ["손님 값 없음", ok.text, { guest: null }], ["다른 제공자", ok.text, { provider: "naver" }],
      ["모르는 제공자", ok.text, { provider: "google" }], ["망가진 쪽지", ok.text + "x", {}]]) {
    const r = await finish(env, nt, o);
    assert.equal(r.status, 409, t(`F5(${label}): ${r.status} 다`));
    assert.ok(r.clearsSignup && !r.session, t(`F5(${label}): 거절 답이 가입 쿠키를 안 지웠거나 출입증을 줬다`));
  }
  assert.ok(n1(env, "users") === 0 && n1(env, "sessions") === 0, t("F5: 안 통한 쪽지가 무언가를 적었다"));
  assert.equal(q(env, "SELECT COUNT(*) n FROM consumed_signup_states WHERE account_claimed_at IS NOT NULL")[0].n, 0, t("F5: 표식 ⓑ 가 찍혔다"));
  assert.equal((await finish(env, ok.text)).status, 200, t("F5: 거절들 뒤에 멀쩡한 쪽지가 안 통했다"));
}

// ══ F6 · F7. 이미 회원(같은 로그인 계정 · 같은 본인확인 요약) — 「이미 가입돼 있어요」 · 아무것도 안 적는다 ══
// 결정26-가: 가입 쿠키는 건드리지 않는다 · 표식 ⓑ 는 묶음과 함께 되돌아간다([R-DUP-1]).
for (const [label, setup] of [
  ["같은 로그인 계정", (env, a) => env.DB._db.prepare("INSERT INTO users (id, provider, provider_subject, session_version, created_at) VALUES ('old1', 'kakao', ?, 0, 1)").run("subject-" + a)],
  ["같은 본인확인 요약", async (env, a) => env.DB._db.prepare("INSERT INTO users (id, provider, provider_subject, session_version, created_at, idv_subject_hmac) VALUES ('old2', 'naver', 'other', 0, 1, ?)").run(await idvSubjectHash(env, "di-" + a))],
]) {
  const env = makeEnv();
  const { a, text } = await note7(env);
  await setup(env, a);
  const r = await finish(env, text);
  assert.equal(r.status, 409, t(`F6(${label}): ${r.status} 다`));
  assert.equal(r.body.error, "이미 가입돼 있어요. 로그인해 주세요", t(`F6(${label}): 답 문장이 다르다`));
  assert.ok(!r.touchesSignup && !r.session, t(`F6(${label}): 가입 쿠키를 건드렸거나 출입증을 줬다`));
  assert.ok(n1(env, "users") === 1 && n1(env, "sessions") === 0 && n1(env, "policy_events") === 0, t(`F6(${label}): 무언가를 적었다`));
  assert.equal(q(env, "SELECT COUNT(*) n FROM consumed_signup_states WHERE account_claimed_at IS NOT NULL")[0].n, 0,
    t(`F6(${label}): 표식 ⓑ 가 되돌아가지 않았다`));
}

// ══ F8. 7 과 8 사이에 약관이 바뀜 — 기록하지 않는다 · 가입 쿠키를 건드리지 않는다 ══
{
  const env = makeEnv();
  const { text } = await note7(env, { pv: "old-pv" });
  const r = await finish(env, text);
  assert.equal(r.status, 409, t(`F8: 옛 판 쪽지가 ${r.status} 다`));
  assert.equal(r.body.error, "약관이 새로 바뀌었어요. 다시 가입해 주세요", t("F8: 답 문장이 다르다"));
  assert.ok(!r.touchesSignup && !r.session, t("F8: 가입 쿠키를 건드렸거나 출입증을 줬다"));
  assert.ok(n1(env, "users") === 0 && n1(env, "policy_events") === 0, t("F8: 옛 판으로 기록했다"));
}

// ══ F9. Origin · 준비 검사 — 403 · 503 · 쿠키 0 · 아무것도 안 적는다 ══
{
  const base = makeEnv();
  const { text } = await note7(base);
  const r0 = await finish(base, text, { origin: null });
  assert.ok(r0.status === 403 && !r0.set, t("F9: Origin 없는 요청이 403 이 아니거나 쿠키를 건드렸다"));
  for (const [label, extra, cap] of [["쪽지 열쇠 없음", { SIGNUP_NOTE_KEY: undefined }, CAP],
      ["세션 봉투 열쇠 없음", { SESSION_ENVELOPE_KEY: undefined }, CAP], ["상한 비었음", {}, null],
      ["쪽지의 제공자 설정이 빠짐", { KAKAO_ID: undefined }, CAP]]) {
    GATE6.noteMax = cap;
    const r = await finish({ ...base, ...extra }, text);
    assert.ok(r.status === 503 && !r.set, t(`F9(${label}): ${r.status} 다 또는 쿠키를 건드렸다`));
  }
  GATE6.noteMax = CAP;
  assert.equal(n1(base, "users"), 0, t("F9: 준비 안 된 창구가 계정을 만들었다"));
}

GATE6.noteMax = null;
console.log(`test-signup-gate78: ${n}개 통과 — 가입 7 약관 · 나이 확인 창구(단계 7 쪽지가 앞 값을 옮기고 지금 판 · 서버 시각을 싣는다 · `
  + `바깥 0 · 장부 0 · 쪽지 검사 먼저 · 진술은 정확히 예 · 판이 바뀌면 다시 가입 · 실패 답은 쿠키를 안 건드림 · Origin · 준비 검사) · `
  + `가입 8 회원증 창구(한 묶음 · 쪽지 값 그대로 · 출입증 쿠키 · 같은 쪽지 두 번 · 같은 시도 두 쪽지 · 표식 ⓐ 없음 · 쪽지 거절은 쿠키 지움 · 이미 회원 · 약관 바뀜 · Origin · 준비 검사)`);
