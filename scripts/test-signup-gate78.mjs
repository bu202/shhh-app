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
import { makeNote, openNote, guestHash, sealBirthdate, idvSubjectHash, GATE6, IDV_KEY_VERSION } from "../worker/note.js";
import { POLICY_BUNDLE } from "../worker/policies.js";
import { makeD1, makeLedger } from "./_d1.mjs";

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
    s: 6, a: o.a || "attempt-" + Math.random(), g: await guestHash(o.guest || G), pk: "PK-gate78",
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
  for (const k of ["a", "g", "pk", "d", "dv", "age14", "bd"])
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
  const s5 = await makeNote(env, "kakao", { s: 5, a: "a5", g: await guestHash(G), pk: "PK" }, { noteMax: CAP });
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

GATE6.noteMax = null;
console.log(`test-signup-gate78: ${n}개 통과 — 가입 7 약관 · 나이 확인 창구(단계 7 쪽지가 앞 값을 옮기고 지금 판 · 서버 시각을 싣는다 · `
  + `바깥 0 · 장부 0 · 쪽지 검사 먼저 · 진술은 정확히 예 · 판이 바뀌면 다시 가입 · 실패 답은 쿠키를 안 건드림 · Origin · 준비 검사)`);
