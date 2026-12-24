// 가입 4 · 5 — 첫 쪽지 입구(처음 오신 분의 콜백)와 사람 확인 창구(`POST /api/signup/human`).
// `node scripts/test-signup-gate45.mjs`
//
// 계획서 §13 조각 ③ · 결정 18-가 · 19-다 · 20-가 · 21-가 · 규칙 [R-SEAL-10] ① ② ④ · [R-ST-1] · [R-ST-4].
// worker/index.js 를 **그대로 불러** 진짜 sqlite(D1 셰임) 위에서 돈다 — 규칙을 시험에 베끼지 않는다.
// 가짜 제공자 · 가짜 사람 확인 회사는 **여기에만** 있다 — 서버가 부르는 주소를 시험이 가로챈다.
import "./_workers-shim.mjs";
import "./_build-contract.mjs";
import assert from "node:assert";
import fs from "node:fs";
import worker from "../worker/index.js";
import { APP_SIGNUP_SLOT, APP_TICKET_SLOT, APP_ERROR_SLOT } from "../worker/app-contract.js";
import { openNote, guestHash, age14Ok, GATE6, NOTE_TTL, HUMAN_MARK_TTL } from "../worker/note.js";
import { makeD1, makeLedger } from "./_d1.mjs";

const ORIGIN = "https://app.test";
const HOST = new URL(ORIGIN).hostname;
const key = (f) => Buffer.from(Uint8Array.from({ length: 32 }, (_, i) => f(i) & 255)).toString("base64url");
const KEY32 = key((i) => i + 7), NOTE_KEY = key((i) => 90 + i), PTK = key((i) => 5 * i + 2);
const CAP = 8192;
let n = 0;
const t = (m) => { n++; return m; };
// test-signup 의 makeEnv 와 같은 값에 가입 4 · 5 의 두 열쇠를 더했다(그 파일을 불러오면 그 스위트가 통째로 돈다).
const makeEnv = (extra = {}) => ({
  APP_ORIGIN: ORIGIN, STATE_KEY: "test-signing-key", RL_KEY: "test-rl-key", DEV_RATE_LIMIT: "1",
  SIGNUP_STATE_KEY: KEY32, TOMBSTONE_KEY: "test-tombstone-key", DELETION_KEY: "test-deletion-key",
  SESSION_ENVELOPE_KEY: "test-session-envelope-key",
  TURNSTILE_SECRET: "test-turnstile-secret", TURNSTILE_SITE_KEY: "0xTEST",
  KAKAO_ID: "id", KAKAO_SECRET: "s", NAVER_ID: "id", NAVER_SECRET: "s",
  SIGNUP_NOTE_KEY: NOTE_KEY, PROVIDER_TOKEN_KEY: PTK,
  DB: makeD1(), LEDGER: makeLedger(), ...extra,
});
const count = (env, table) => env.DB._db.prepare(`SELECT COUNT(*) n FROM ${table}`).get().n;
const dumpAll = (env) => {
  const out = [];
  for (const db of [env.DB._db, env.LEDGER._db])
    for (const { name } of db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").all())
      for (const row of db.prepare(`SELECT * FROM "${name}"`).all()) out.push(Object.values(row).map(String).join(" "));
  return out.join("\n");
};
// 콜백은 로그인 코드의 지문을 한 줄씩 남긴다([R-PROV-4] ②). 사람 확인 · 본인확인이 남긴 줄만 본다.
const marksOf = (env) => env.DB._db.prepare("SELECT * FROM consumed_signup_states WHERE kind <> 'legacy'").all();
const setCap = (v) => { GATE6.noteMax = v; };

// ── 가짜 바깥 — 제공자(열쇠 · 회원번호)와 사람 확인 회사. **부른 횟수를 센다.** ──
const TOKEN = "PTOK-very-secret-provider-access-key";
const ext = { provider: 0, turnstile: 0, tsBody: null, sub: "sub-1", token: TOKEN,
  ts: { success: true, action: "signup", hostname: HOST }, tsStatus: 200, tsRaw: null, tsThrow: false, tsGate: null };
const realFetch = globalThis.fetch;
globalThis.fetch = async (url, init) => {
  const u = String(url);
  if (u.includes("challenges.cloudflare.com")) {
    ext.turnstile++; ext.tsBody = String(init && init.body);
    if (ext.tsGate) await ext.tsGate();
    if (ext.tsThrow) throw new TypeError("network");
    return new Response(ext.tsRaw ?? JSON.stringify(ext.ts), { status: ext.tsStatus, headers: { "Content-Type": "application/json" } });
  }
  if (/kauth|kapi|nid\.naver|openapi\.naver/.test(u)) {
    ext.provider++;
    const body = u.includes("token") ? (ext.token ? { access_token: ext.token } : { error: "nope" })
      : { id: ext.sub, response: { id: ext.sub } };
    return new Response(JSON.stringify(body), { headers: { "Content-Type": "application/json" } });
  }
  return realFetch(url, init);
};

let ipn = 0;
const ip = () => `192.0.2.${(++ipn % 250) + 1}`;
const G = "guest-raw-secret-gate45";
const GH = await guestHash(G);
// 로그인 시작 → 제공자 → 콜백. **진짜 라우트를 지난다.**
async function roundTrip(env, { g = GH, provider = "kakao", via = "cb", sub = "sub-" + Math.random() } = {}) {
  ext.sub = sub;
  const q = g === null ? "" : "&g=" + encodeURIComponent(g);
  const r = await worker.fetch(new Request(`https://api.test/login/${provider}?n=x${q}`,
    { headers: { "CF-Connecting-IP": ip() } }), env);
  const state = new URL(r.headers.get("Location")).searchParams.get("state");
  const txn = ((r.headers.get("Set-Cookie") || "").match(/shh_t=([^;]*)/) || [])[1];
  ext.provider = 0; ext.turnstile = 0;
  const res = await worker.fetch(new Request(
    `https://api.test/${via}/${provider}?code=c${Math.random()}&state=${encodeURIComponent(state)}`,
    { headers: { "CF-Connecting-IP": ip(), Cookie: "shh_t=" + txn } }), env);
  const set = res.headers.get("Set-Cookie") || "";
  return { res, set, loc: res.headers.get("Location") || "", note: (set.match(/shh_g=([^;,]*)/) || [])[1] || null };
}
let tsn = 0;   // 표는 한 번만 쓴다(결정30-가) — 같은 표를 일부러 다시 내는 시험만 token 을 준다
const human = async (env, note, o = {}) => {
  const h = { Origin: ORIGIN, "Content-Type": "application/json", "CF-Connecting-IP": ip() };
  if (note) h.Cookie = "shh_g=" + note;
  if (o.guest !== null) h["X-Shh-Guest"] = o.guest ?? G;
  if (o.origin === null) delete h.Origin;
  if (!o.keep) { ext.turnstile = 0; ext.provider = 0; }
  const res = await worker.fetch(new Request(ORIGIN + "/api/signup/human", { method: "POST", headers: h,
    body: JSON.stringify({ provider: o.provider || "kakao", turnstile: o.token ?? `ts-token-${++tsn}` }) }), env);
  const raw = await res.text();
  let body = null; try { body = raw ? JSON.parse(raw) : null; } catch { /* 본문 없음 */ }
  const set = res.headers.get("Set-Cookie");
  return { status: res.status, body, set, note: ((set || "").match(/shh_g=([^;]*)/) || [])[1] || null };
};
const open4 = (env, text, o = {}) => openNote(env, text, { provider: "kakao", expect: 4, guest: G, noteMax: CAP, ...o });

// 상태 확인 답(결정22-다). 입구 표시는 따로 싣고 전체 준비 판정(`ready`)에는 안 섞는다.
const health = async (env) => (await (await worker.fetch(new Request(ORIGIN + "/api/health"), env)).json());

// ══ S1. 잠긴 입구 — 상한 · 쪽지 열쇠 · 제공자 열쇠 중 하나라도 없으면 처음 오신 분은 지금과 같다 ══
{
  for (const [label, cap, extra] of [["상한 비었음", null, {}], ["쪽지 열쇠 없음", CAP, { SIGNUP_NOTE_KEY: undefined }],
      ["제공자 열쇠 없음", CAP, { PROVIDER_TOKEN_KEY: undefined }],
      ["제공자 열쇠가 31바이트", CAP, { PROVIDER_TOKEN_KEY: Buffer.alloc(31, 1).toString("base64url") }],
      ["제공자 열쇠가 base64url 아님", CAP, { PROVIDER_TOKEN_KEY: "!!!not-base64!!!" }]]) {
    setCap(cap);
    const env = makeEnv(extra);
    const r = await roundTrip(env);
    assert.equal(r.res.status, 302, t(`S1(${label}): 콜백이 302 가 아니다 (${r.res.status}) — 설정 실수가 500 이 됐다`));
    assert.match(r.loc, /#login=signup_required/, t(`S1(${label}): 처음 오신 분에게 다른 답이 나갔다`));
    assert.equal(r.note, null, t(`S1(${label}): 잠긴 입구가 가입 쿠키를 끼웠다`));
    assert.equal(count(env, "users"), 0, t(`S1(${label}): 계정이 생겼다`));
    assert.equal(ext.turnstile, 0, t(`S1(${label}): 잠긴 입구가 사람 확인 회사를 불렀다`));
    const h = await health(env);
    assert.equal(h.signupEntrance, false, t(`S1(${label}): 상태 확인 답이 잠긴 입구를 열렸다고 말한다`));
  }
}

setCap(CAP);
// S1b · 결정22-다. 다 맞으면 입구 표시가 참이 되고, 전체 준비 판정은 입구 표시와 무관하다.
{
  // 전체 준비 판정이 「예」인 배포 모양으로 잰다 — 시험 기본값(dev)은 늘 「아니요」라 섞여도 못 본다.
  const prod = () => makeEnv({ EDGE_GUARD: "ratelimit", RL: { limit: async () => ({ success: true }) } });
  const open = await health(prod());
  setCap(null);
  const shut = await health(prod());
  setCap(CAP);
  assert.equal(shut.ready, true, t("S1b: 배포 모양 환경이 준비 판정 「예」가 아니다 — 이 검사가 아무것도 안 잰다"));
  assert.equal(open.signupEntrance, true, t("S1b: 입구가 열릴 수 있는데 상태 확인 답이 아니라고 한다"));
  assert.equal(open.ready, shut.ready, t("S1b: 입구 표시가 전체 준비 판정에 섞였다 — 잠긴 입구가 앱 전체를 준비 안 됨으로 만든다"));
}

// ══ S2. 가입 4 — 처음 오신 웹 손님은 단계 4 쪽지를 가입 쿠키로 받는다(/cb 갈래) ══
{
  const env = makeEnv();
  const logs = [];
  const realLog = console.log, realErr = console.error;
  console.log = (...a) => logs.push(a.map(String).join(" "));
  console.error = (...a) => logs.push(a.map(String).join(" "));
  let r;
  try { r = await roundTrip(env, { sub: "first-1" }); } finally { console.log = realLog; console.error = realErr; }
  assert.equal(r.res.status, 302, t("S2: 첫 쪽지 콜백이 302 가 아니다"));
  assert.match(r.loc, /^https:\/\/app\.test\/?#login=signup$/, t(`S2: 돌아가는 주소가 다르다 ${r.loc}`));
  assert.ok(r.note, t("S2: 가입 쿠키가 없다"));
  const cookie = r.set.split(/,(?=\s*shh_)/).find((c) => c.includes("shh_g="));
  for (const a of ["Secure", "HttpOnly", "SameSite=Lax", "Path=/api"])
    assert.ok(cookie.includes(a), t(`S2: 가입 쿠키에 ${a} 가 없다`));
  const maxAge = +(cookie.match(/Max-Age=(\d+)/) || [])[1];
  assert.ok(maxAge > 0 && maxAge <= 600 && maxAge === NOTE_TTL / 1000, t(`S2: 가입 쿠키 수명이 ${maxAge}초다`));
  assert.match(r.set, /shh_t=;[^,]*Max-Age=0/, t("S2: 왕복 표를 지우지 않았다"));
  // 쪽지는 우리만 연다 — 단계 4 · 같은 손님 · 제공자 열쇠는 잠긴 채(k1.) 실려 있다.
  const p = await open4(env, r.note);
  assert.ok(p && p.s === 4 && p.g === GH && typeof p.a === "string" && p.a.length >= 16, t("S2: 단계 4 쪽지가 안 열린다"));
  assert.match(p.pk, /^k1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/, t("S2: 제공자 열쇠가 잠긴 모양이 아니다"));
  assert.ok(!p.pk.includes(TOKEN) && !r.note.includes(TOKEN), t("S2: 제공자 열쇠가 평문으로 실렸다"));
  // 결정27-가 — 그 문의 회원번호가 봉인 안에 실린다(마지막 창구가 회원 행에 적는 원본) · 봉인 밖 글자에는 없다.
  assert.equal(p.u, "first-1", t("S2: 쪽지에 그 문의 회원번호가 없다"));
  assert.ok(!r.note.includes("first-1"), t("S2: 회원번호가 쪽지 밖 글자에 드러났다"));
  assert.equal(await open4(env, r.note, { guest: "someone-else" }), null, t("S2: 다른 손님의 짝 열쇠로 쪽지가 열렸다"));
  assert.equal(await open4(env, r.note, { provider: "naver" }), null, t("S2: 다른 제공자로 쪽지가 열렸다"));
  // [R-SEAL-10] ① — 본관에 아무것도 안 남는다(계정 · 세션 · 정책 기록 · 열쇠).
  for (const tb of ["users", "sessions", "policy_events"])
    assert.equal(count(env, tb), 0, t(`S2: 첫 쪽지 콜백이 ${tb} 에 썼다`));
  // 남는 것은 로그인 코드의 지문 한 줄뿐이다([R-PROV-4] ②) — 요약과 만료만 있고 누구인지는 없다.
  assert.equal(count(env, "consumed_signup_states"), 1, t("S2: 첫 쪽지 콜백의 표식이 코드 지문 하나가 아니다"));
  const all = dumpAll(env);
  for (const [what, v] of [["제공자 열쇠", TOKEN], ["쪽지", r.note], ["잠긴 열쇠", p.pk], ["회원번호", "first-1"]])
    assert.ok(!all.includes(v), t(`S2: 두 DB 에 ${what} 가 남았다`));
  // 156 — 쪽지 · 열쇠의 글자가 기록 · 주소에 없다.
  const joined = logs.join("\n");
  for (const [what, v] of [["제공자 열쇠", TOKEN], ["쪽지", r.note], ["잠긴 열쇠", p.pk], ["회원번호", "first-1"]]) {
    assert.ok(!joined.includes(v), t(`S2 · 156: 기록에 ${what} 가 남았다`));
    assert.ok(!r.loc.includes(v), t(`S2 · 156: 돌아가는 주소에 ${what} 가 실렸다`));
  }
  assert.equal(ext.turnstile, 0, t("S2 · 136: 콜백이 사람 확인 회사를 불렀다"));
}

// ══ S3. /exchange 갈래(웹 화면이 JSON 으로 받는다) — 같은 쪽지를 쿠키로, 본문에는 안 싣는다 ══
{
  const env = makeEnv();
  const r = await roundTrip(env, { provider: "naver", via: "exchange", sub: "first-ex" });
  assert.equal(r.res.status, 200, t(`S3: /exchange 첫 쪽지 답이 ${r.res.status} 다`));
  const body = await r.res.json();
  assert.deepEqual(body, { ok: true, signup: true }, t(`S3: /exchange 본문이 다르다 ${JSON.stringify(body)}`));
  assert.ok(r.note && !JSON.stringify(body).includes(r.note), t("S3: 쪽지가 쿠키가 아니라 본문에 실렸다"));
  assert.ok(await openNote(env, r.note, { provider: "naver", expect: 4, guest: G, noteMax: CAP }), t("S3: 네이버 쪽지가 안 열린다"));
  assert.equal(count(env, "users"), 0, t("S3: /exchange 가 계정을 만들었다"));
}

// ══ S4. 손님 값이 없거나 모양이 틀리면 쪽지 없이 지금처럼 끝난다 ══
{
  const env = makeEnv();
  for (const [label, g] of [["없음", null], ["짧음", "abc"], ["글자 밖", "+".repeat(43)], ["44자", "A".repeat(44)]]) {
    const r = await roundTrip(env, { g });
    assert.match(r.loc, /#login=signup_required/, t(`S4(${label}): 처음 오신 분에게 다른 답이 나갔다`));
    assert.equal(r.note, null, t(`S4(${label}): 손님 값 없이 쪽지가 나갔다`));
  }
}

// ══ S5. [R-SEAL-10] ④ · 156a — 상한을 넘으면 쪽지 0 · 열쇠 없는 성공 답이면 쪽지 0 ══
{
  const env = makeEnv();
  setCap(64);   // 실제 쪽지는 이보다 길다 — 열쇠를 빼거나 자르지 않고 쪽지 없이 한 답이다
  const over = await roundTrip(env, { sub: "over-1" });
  // 「가입에 실패했어요」(signup_failed · 500)의 콜백 이름표는 `fail` 이다 — /exchange 갈래는 500 으로 같은 판정을 본다.
  assert.match(over.loc, /#login=fail$/, t(`S5: 상한을 넘었는데 다른 답이다 ${over.loc}`));
  const overEx = await roundTrip(env, { provider: "naver", via: "exchange", sub: "over-ex" });
  assert.equal(overEx.res.status, 500, t(`S5: /exchange 에서 상한을 넘었는데 ${overEx.res.status} 다`));
  assert.equal(overEx.note, null, t("S5: /exchange 에서 상한을 넘었는데 쪽지가 나갔다"));
  assert.equal(over.note, null, t("S5: 상한을 넘었는데 쪽지가 나갔다"));
  assert.equal(count(env, "users"), 0, t("S5: 상한을 넘은 콜백이 계정을 만들었다"));
  setCap(CAP);
  ext.token = null;
  const noKey = await roundTrip(env, { sub: "nokey-1" });
  ext.token = TOKEN;
  assert.ok(!/#login=(signup|ok)$/.test(noKey.loc), t(`S5 · 156a: 열쇠 없는 성공 답이 통과했다 ${noKey.loc}`));
  assert.equal(noKey.note, null, t("S5 · 156a: 열쇠 없는 답으로 쪽지가 나갔다"));
}

// ══ S6. 가입 5 — 쪽지 검사 → 사람 확인 → 단계 5 쪽지 ══
{
  const env = makeEnv();
  const { note } = await roundTrip(env, { sub: "h-1" });
  const p4 = await open4(env, note);
  // 정상 — 204 · 단계 5 쪽지가 같은 시도(a) · 같은 손님(g) · 같은 잠긴 열쇠(pk)를 옮긴다.
  const ok = await human(env, note);
  assert.equal(ok.status, 204, t(`S6: 정상 사람 확인이 ${ok.status} 다`));
  assert.equal(ext.turnstile, 1, t("S6: 사람 확인 회사를 한 번 부르지 않았다"));
  assert.ok(ext.tsBody.includes("ts-token"), t("S6: 손님의 사람 확인 표를 회사에 보내지 않았다"));
  const p5 = await openNote(env, ok.note, { provider: "kakao", expect: 5, guest: G, noteMax: CAP });
  assert.ok(p5 && p5.a === p4.a && p5.g === p4.g && p5.pk === p4.pk && p5.u === p4.u && !!p5.u, t("S6: 단계 5 쪽지가 앞 쪽지의 값을 옮기지 않았다"));
  const marks = marksOf(env);
  assert.ok(marks.length === 1 && marks[0].kind === "human" && marks[0].idv_claimed_at === null && marks[0].account_claimed_at === null,
    t("S6 · 141r: 가입 5 가 남긴 것이 표 지문 한 줄이 아니다 — 본인확인 표식은 가입 6 의 몫이다"));
  assert.equal(ext.provider, 0, t("S6: 가입 5 가 제공자를 불렀다"));
  // 쪽지가 안 통하면 사람 확인 회사를 부르기 전에 409 — 쿠키는 건드리지 않는다.
  for (const [label, text, o] of [["쪽지 없음", null, {}], ["단계 5 쪽지", ok.note, {}], ["다른 손님", note, { guest: "x" }],
      ["손님 값 없음", note, { guest: null }], ["다른 제공자", note, { provider: "naver" }], ["모르는 제공자", note, { provider: "google" }],
      ["망가진 쪽지", note + "x", {}]]) {
    const r = await human(env, text, o);
    assert.equal(r.status, 409, t(`S6(${label}): ${r.status} 다`));
    assert.equal(r.set, null, t(`S6(${label}): 실패 답이 가입 쿠키를 건드렸다`));
    assert.equal(ext.turnstile, 0, t(`S6(${label}): 쪽지가 안 통했는데 사람 확인 회사를 불렀다`));
  }
  // 사람 확인 실패 — 성공 아님 · 다른 목적(action) · 다른 주소(hostname) · 빠진 칸 → 400 · 쿠키 없음.
  for (const [label, ts] of [["성공 아님", { success: false }], ["성공 아님 · 목적 주소는 맞음", { success: false, action: "signup", hostname: HOST }], ["목적 다름", { success: true, action: "login", hostname: HOST }],
      ["주소 다름", { success: true, action: "signup", hostname: "evil.test" }]]) {
    ext.ts = ts;
    const r = await human(env, note);
    assert.equal(r.status, 400, t(`S6(${label}): 사람 확인 실패가 ${r.status} 다`));
    assert.equal(r.body && r.body.humanCheck, true, t(`S6(${label}): 사람 확인이 필요하다고 안 알려준다`));
    assert.equal(r.body && r.body.code, "human_check_required", t(`S6(${label}): 이름표가 다르다`));
    assert.equal(r.set, null, t(`S6(${label}): 사람 확인 실패가 가입 쿠키를 건드렸다`));
    assert.equal(marksOf(env).length, 1, t(`S6(${label}): 통과하지 못한 표의 지문을 적었다`));
  }
  ext.ts = { success: true, action: "signup", hostname: HOST };
  // Origin 없음 → 403 · 회사 호출 0.
  const noOrigin = await human(env, note, { origin: null });
  assert.equal(noOrigin.status, 403, t("S6: Origin 없는 요청이 403 이 아니다"));
  assert.equal(ext.turnstile, 0, t("S6: Origin 없는 요청이 회사를 불렀다"));
}

// ══ S6b · 151. 회사가 답하지 않으면 「사람 확인 실패」가 아니라 「잠시 뒤 다시」다([R-HUM-1] ④) ══
{
  const env = makeEnv();
  const { note } = await roundTrip(env, { sub: "retry-1" });
  const good = { success: true, action: "signup", hostname: HOST };
  for (const [label, o] of [["네트워크 오류", { tsThrow: true }], ["5xx", { tsStatus: 503 }], ["5xx 거절 모양", { tsStatus: 500, ts: { success: false } }],
      ["400 인데 성공 모양", { tsStatus: 400 }], ["302 인데 성공 모양", { tsStatus: 302 }],
      ["400 거절 모양", { tsStatus: 400, ts: { success: false } }], ["403 거절 모양", { tsStatus: 403, ts: { success: false } }],
      ["JSON 아님", { tsRaw: "<html>" }], ["성공 칸 없음", { ts: { action: "signup", hostname: HOST } }], ["빈 답(null)", { tsRaw: "null" }],
      ["용도 이름 없음", { ts: { success: true, hostname: HOST } }], ["주소 없음", { ts: { success: true, action: "signup" } }],
      ["용도 이름 다르고 주소 없음", { ts: { success: true, action: "login" } }], ["주소 다르고 용도 이름 없음", { ts: { success: true, hostname: "evil.test" } }]]) {
    Object.assign(ext, o);
    const r = await human(env, note);
    Object.assign(ext, { ts: good, tsStatus: 200, tsRaw: null, tsThrow: false });
    assert.equal(r.status, 502, t(`S6b(${label}): ${r.status} 다`));
    assert.equal(r.body.code, "human_check_retry", t(`S6b(${label}): 이름표가 ${r.body.code} 다`));
    assert.equal(r.body.error, "사람 확인을 잠시 사용할 수 없어요. 잠시 뒤 다시 시도해 주세요", t(`S6b(${label}): 문장이 다르다`));
    assert.equal(r.set, null, t(`S6b(${label}): 가입 쿠키를 건드렸다`));
    assert.equal(marksOf(env).length, 0, t(`S6b(${label}): 통과하지 못한 표의 지문을 적었다`));
  }
}

// ══ S6c · 188. 사람 확인 표 한 장은 한 번만 통과한다 — 회사가 두 번 다 통과시켜도(결정30-가) ══
{
  const env = makeEnv(), T = "one-ticket-raw-value";
  const a = await roundTrip(env, { sub: "once-a" }), b = await roundTrip(env, { sub: "once-b" });
  // 회사가 거절한 표는 적지 않는다 — 그 표가 나중에 통과하면 지나간다.
  ext.ts = { success: false };
  assert.equal((await human(env, a.note, { token: T })).status, 400, t("S6c: 거절된 표가 통과했다"));
  ext.ts = { success: true, action: "signup", hostname: HOST };
  const before = Date.now(), first = await human(env, a.note, { token: T });
  assert.equal(first.status, 204, t(`S6c: 처음 통과한 표가 ${first.status} 다`));
  // 차례로 다시 — 같은 가입이든 다른 가입이든 안 된다. 답은 사람 확인 실패와 글자까지 같다.
  ext.ts = { success: false };
  const refused = await human(env, a.note);
  ext.ts = { success: true, action: "signup", hostname: HOST };
  for (const [label, note] of [["같은 가입", a.note], ["다른 가입", b.note]]) {
    const r = await human(env, note, { token: T });
    assert.equal(ext.turnstile, 1, t(`S6c(${label}): 회사가 통과시킨 갈래를 안 쟀다`));
    assert.equal(r.status, 400, t(`S6c(${label}): 이미 쓴 표가 ${r.status} 다`));
    assert.deepEqual(r.body, refused.body, t(`S6c(${label}): 답이 사람 확인 실패와 다르다 — 까닭이 샌다`));
    assert.equal(r.set, null, t(`S6c(${label}): 이미 쓴 표가 가입 쿠키를 건드렸다`));
  }
  // 지문 한 줄 — 원문은 어디에도 없고, 표가 살아 있는 5분보다 오래 남는다.
  const row = marksOf(env);
  assert.equal(row.length, 1, t(`S6c: 지문이 ${row.length}줄이다`));
  assert.ok(HUMAN_MARK_TTL >= 300e3 && row[0].expires_at >= before + HUMAN_MARK_TTL, t("S6c: 표보다 지문이 먼저 지워진다"));
  assert.ok(!dumpAll(env).includes(T), t("S6c: 표 원문이 장부에 남았다"));
  // 새 표면 같은 앞 쪽지로 다시 지난다 — 막는 것은 표이지 손님이 아니다.
  assert.equal((await human(env, b.note)).status, 204, t("S6c: 새 표인데 막혔다"));
}
// 동시 — 둘 다 회사를 지난 **뒤에** 함께 적으러 간다. 하나만 다음 쪽지를 받는다.
{
  const env = makeEnv(), a = await roundTrip(env, { sub: "race-a" }), b = await roundTrip(env, { sub: "race-b" });
  let waiting = 0, go; const both = new Promise((r) => { go = r; });
  ext.turnstile = 0;
  ext.tsGate = async () => { if (++waiting === 2) go(); await both; };
  const rs = await Promise.all([a, b].map((x) => human(env, x.note, { token: "race-ticket", keep: true })));
  ext.tsGate = null;
  assert.equal(ext.turnstile, 2, t("S6c 동시: 회사가 둘 다 통과시킨 경우를 안 쟀다"));
  assert.deepEqual(rs.map((r) => r.status).sort(), [204, 400], t(`S6c 동시: ${rs.map((r) => r.status)}`));
  assert.equal(rs.filter((r) => r.set).length, 1, t("S6c 동시: 다음 쪽지가 하나가 아니다"));
}
// 적지 못하면 통과가 아니다 — 장부가 고장 났거나 점검이 끼어들면 쪽지를 내지 않는다.
{
  const env = makeEnv(), { note } = await roundTrip(env, { sub: "broken-1" });
  env.DB._db.exec("CREATE TRIGGER no_mark BEFORE INSERT ON consumed_signup_states BEGIN SELECT RAISE(ABORT, 'broken'); END");
  const r = await human(env, note);
  assert.equal(r.status, 500, t(`S6c: 지문을 못 적었는데 ${r.status} 다`));
  assert.equal(r.set, null, t("S6c: 지문을 못 적었는데 다음 쪽지가 나갔다"));
}

// ══ S7. 가입 5 준비 검사 — 하나라도 없으면 503 · 회사 호출 0 · 쿠키 없음 ══
{
  const base = makeEnv();
  const { note } = await roundTrip(base, { sub: "r-1" });
  // 「세션 봉투 열쇠 없음」 — 공통 열쇠가 하나라도 없으면 가입 창구가 열리지 않는다(옛 T73 을 이 창구로 옮겼다).
  for (const [label, extra, cap] of [["사람 확인 비밀값 없음", { TURNSTILE_SECRET: undefined }, CAP],
      ["세션 봉투 열쇠 없음", { SESSION_ENVELOPE_KEY: undefined }, CAP],
      // 쪽지를 받은 뒤 그 제공자의 설정이 빠진 경우(카카오는 ID 가 없으면 못 돈다) — 회사 호출 0.
      ["쪽지의 제공자 설정이 빠짐", { KAKAO_ID: undefined }, CAP],
      ["쪽지 열쇠 없음", { SIGNUP_NOTE_KEY: undefined }, CAP], ["쪽지 열쇠 31바이트", { SIGNUP_NOTE_KEY: Buffer.alloc(31, 2).toString("base64url") }, CAP],
      ["상한 비었음", {}, null]]) {
    setCap(cap);
    const r = await human({ ...base, ...extra }, note);
    assert.equal(r.status, 503, t(`S7(${label}): ${r.status} 다`));
    assert.equal(ext.turnstile, 0, t(`S7(${label}): 준비 안 된 창구가 회사를 불렀다`));
    assert.equal(r.set, null, t(`S7(${label}): 준비 안 된 창구가 가입 쿠키를 건드렸다`));
  }
  setCap(CAP);
}

// ══ S8 · 141l. 사람 확인을 건너뛰고 가입 6 으로 가지 못한다 — 단계 4 쪽지는 본인확인 창구에서 안 통한다 ══
{
  const env = makeEnv();
  const { note } = await roundTrip(env, { sub: "skip-1" });
  const res = await worker.fetch(new Request(ORIGIN + "/api/signup/idv", { method: "POST",
    headers: { Origin: ORIGIN, "Content-Type": "application/json", "CF-Connecting-IP": ip(), Cookie: "shh_g=" + note, "X-Shh-Guest": G },
    body: JSON.stringify({ provider: "kakao", idv: "result-token" }) }), env);
  assert.notEqual(res.status, 204, t("S8 · 141l: 사람 확인 없이 본인확인 창구를 지났다"));
  assert.equal(marksOf(env).length, 0, t("S8 · 141l: 사람 확인 없이 표식 ⓐ 가 남았다"));
}

// ══ S9 · 136 · 141v. 소스 — 사람 확인을 부르는 자리는 가입 5 하나 · 크론 밖에서 표식을 지우는 길 0 · 옛 문 0 ══
{
  const strip = (src) => src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");
  const src = strip(fs.readFileSync(new URL("../worker/index.js", import.meta.url), "utf8"));
  const calls = [...src.matchAll(/\baskTurnstile\(/g)].map((m) => m.index);
  assert.equal(calls.length, 2, t(`S9 · 136: askTurnstile 이 정의 말고 ${calls.length - 1}곳에서 불린다`));
  const handler = src.lastIndexOf('if (path === "/signup/', calls[1]);
  assert.ok(src.startsWith('if (path === "/signup/human")', handler), t("S9 · 136: 사람 확인을 부르는 자리가 가입 5 창구가 아니다"));
  assert.ok(!/signup\/start/.test(src), t("S9 · 결정20-가: 옛 가입 시작 창구가 코드에 남았다"));
  for (const f of fs.readdirSync(new URL("../worker/", import.meta.url)).filter((f) => f.endsWith(".js"))) {
    const s = strip(fs.readFileSync(new URL("../worker/" + f, import.meta.url), "utf8"));
    assert.ok(!/DELETE\s+FROM\s+consumed_signup_states/i.test(s), t(`S9 · 141v: worker/${f} 가 크론 밖에서 표식을 지운다`));
  }
  const web = fs.readFileSync(new URL("../js/authApi.js", import.meta.url), "utf8")
    + fs.readFileSync(new URL("../js/auth.js", import.meta.url), "utf8");
  assert.ok(!/signup\/start/.test(web), t("S9 · 결정19-다: 화면이 닫힌 옛 가입 문을 부른다"));
}

// ══ S9b · 결정18-가. 앱 복귀 조각의 쪽지 칸 이름은 정해 두었고, 인수증 칸과 겹치지 않는다 ══
{
  assert.match(APP_SIGNUP_SLOT, /^[a-z]{2}$/, t("S9b: 앱 쪽지 칸 이름의 모양이 바뀌었다"));
  const design = fs.readFileSync(new URL("../docs/PWA3_SHARED_API_DESIGN.md", import.meta.url), "utf8");
  const rc = (design.match(/\/api\/app\/return#(\w+)=<인수증>/) || [])[1];
  assert.ok(rc, t("S9b: 설계서에서 인수증 칸 이름을 못 읽었다 — 검사기가 낡았다"));
  assert.notEqual(APP_SIGNUP_SLOT, rc, t("S9b: 앱 쪽지 칸이 인수증 칸과 같은 이름이다"));
}

// ══ S10 · 결정21-가. 2월 29일생은 평년 3월 1일(한국 시각)부터 만 14세다 ══
{
  const kst = (y, m, d) => Date.UTC(y, m - 1, d) - 9 * 3600e3 + 60e3;   // 그날 한국 시각 0시 1분
  assert.equal(age14Ok("20120229", kst(2026, 2, 28)), false, t("S10: 평년 2월 28일에 벌써 만 14세다"));
  assert.equal(age14Ok("20120229", kst(2026, 3, 1)), true, t("S10: 평년 3월 1일에 아직 만 14세가 아니다"));
  assert.equal(age14Ok("20120229", kst(2026, 2, 28) + 23 * 3600e3), false, t("S10: 2월 28일 밤에 만 14세가 됐다"));
  assert.equal(age14Ok("20120301", kst(2026, 3, 1)), true, t("S10: 3월 1일생이 생일에 만 14세가 아니다"));
  assert.equal(age14Ok("20120302", kst(2026, 3, 1)), false, t("S10: 3월 2일생이 하루 일찍 만 14세다"));
}

setCap(null);
globalThis.fetch = realFetch;
console.log(`test-signup-gate45: ${n}개 통과 — 가입 4 첫 쪽지 입구(잠긴 입구 5경우 · 쿠키 모양 · 우리만 연다 · 본관 0행 · `
  + `/exchange 갈래 · 손님 값 모양 · 상한 넘음 · 열쇠 없는 답 · 기록 · 주소에 글자 0) · 가입 5 사람 확인 창구(쪽지 먼저 · `
  + `회사 한 번 · 목적 · 주소 대조 · 실패 답은 쿠키를 안 건드림 · 준비 검사 · 회사 무응답은 502 · 표 한 장은 한 번만) · 사람 확인을 건너뛴 본인확인 0 · `
  + `사람 확인 한 자리 · 크론 밖 표식 지우기 0 · 2월 29일생`);
