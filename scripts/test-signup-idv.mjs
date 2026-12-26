// 가입 6 — 본인확인 창구(`POST /api/signup/idv`). `node scripts/test-signup-idv.mjs`
//
// 계획서 §13 조각 ② · 설계서 §14 가입 6 행 · 규칙 [R-ST-4] · [R-IDV-1] · [R-SEAL-10] ②.
// worker/index.js 를 **그대로 불러** 진짜 sqlite(D1 셰임) 위에서 돈다 — 규칙을 시험에 베끼지 않는다.
//
// ⚠️ **시계를 세운다**(PINNED_CLOCK). 이 묶음은 본인확인 횟수 제한(짧은 창 · 하루)과 가입 칸을 잰다 —
//    시계가 돌면 창이 갈려 「한도에 걸렸다」가 우연히 지나간다(test-verifier G15 의 이유).
//    대입은 아래 하나뿐이고 되돌리지 않는다. 시험이 창을 넘기는 것은 `clock` 변수를 옮겨서다 —
//    실제 시각은 한 번도 읽지 않는다.
import "./_workers-shim.mjs";
import "./_build-contract.mjs";
import assert from "node:assert";
import fs from "node:fs";
import { createHmac } from "node:crypto";
import worker from "../worker/index.js";
import { makeD1, makeLedger } from "./_d1.mjs";

const T0 = Date.UTC(2026, 11, 16, 3, 0, 0);
let clock = T0;
Date.now = () => clock;

const ORIGIN = "https://app.test";
const KEY32 = Buffer.from(Uint8Array.from({ length: 32 }, (_, i) => i + 7)).toString("base64url");
let n = 0;
const t = (m) => { n++; return m; };
// test-signup 의 makeEnv 와 같은 값이다(그 파일을 불러오면 그 스위트가 통째로 돈다).
const makeEnv = (extra = {}) => ({
  APP_ORIGIN: ORIGIN, STATE_KEY: "test-signing-key", RL_KEY: "test-rl-key", DEV_RATE_LIMIT: "1",
  SIGNUP_STATE_KEY: KEY32, TOMBSTONE_KEY: "test-tombstone-key", DELETION_KEY: "test-deletion-key",
  SESSION_ENVELOPE_KEY: "test-session-envelope-key",
  TURNSTILE_SECRET: "test-turnstile-secret", TURNSTILE_SITE_KEY: "0xTEST",
  KAKAO_ID: "id", KAKAO_SECRET: "s", NAVER_ID: "id", NAVER_SECRET: "s",
  DB: makeD1(), LEDGER: makeLedger(), ...extra,
});
const rows = (env, sql, ...a) => env.DB._db.prepare(sql).all(...a);
const count = (env, table, where = "", ...a) =>
  env.DB._db.prepare(`SELECT COUNT(*) n FROM ${table} ${where}`).get(...a).n;
// ══ PWA4-G6 가입 6 본인확인 창구(계획서 §13 조각 ② · 검사 135 · 135a · 141c · 141f · 141g · 141h · 141i ·
//    141k · 141m · 141n · 141o · 141u · 141v) ══
// 가짜 본인확인 회사는 **여기에만** 있다(결정10-가) — 서버는 `GATE6.idvVerifyUrl` 로 부르고 시험이 가로챈다.
{
  const note = await import("../worker/note.js");
  const { makeNote, openNote, guestHash, attemptHash, idvSubjectHash, age14Ok, GATE6, NOTE_TTL, IDV_KEY_VERSION } = note;
  const { runCleanup } = await import("../worker/cleanup/index.js");
  const NOTE_KEY = Buffer.from(Uint8Array.from({ length: 32 }, (_, i) => 90 + i)).toString("base64url");
  const BD_KEY = Buffer.from(Uint8Array.from({ length: 32 }, (_, i) => 3 * i + 1)).toString("base64url");
  const CAP = 8192;
  const VERIFY = "https://idv.test/verify";
  const G = "guest-g6-secret";
  const mkEnv = (x = {}) => makeEnv({ SIGNUP_NOTE_KEY: NOTE_KEY, IDV_SUBJECT_KEY: "test-idv-subject-key", BIRTHDATE_KEY: BD_KEY, ...x });
  const OPEN = { idvShort: { windowMs: 60_000, max: 100 }, idvDaily: { max: 1000 }, idvVerifyUrl: VERIFY, noteMax: CAP };
  const CLOSED = { idvShort: null, idvDaily: null, idvVerifyUrl: null, noteMax: null };
  const setGate = (o) => Object.assign(GATE6, o);
  // 회사. **부른 횟수와 받은 표**를 센다 — 「회사를 부르기 전에 끝났나」가 이 묶음의 핵심 단언이다.
  const co = { calls: 0, last: null, answer: null, throwAfter: false };
  const DI = () => "DI-" + Math.random().toString(36).slice(2);
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    if (String(url) !== VERIFY) return realFetch(url, init);
    co.calls++; co.last = JSON.parse(init.body);
    if (co.throwAfter) throw new Error("connection cut");
    const a = typeof co.answer === "function" ? co.answer() : co.answer;
    if (a && a.status) return new Response("x", { status: a.status });
    return new Response(JSON.stringify(a), { headers: { "Content-Type": "application/json" } });
  };
  const ok = (birthdate = "19990101", di = DI()) => ({ success: true, di, birthdate });
  let attempt = 0;
  const stage = async (env, s, o = {}) => {
    const a = o.a || "att-g6-" + (++attempt);
    const extra = s >= 6 ? { d: "x", dv: IDV_KEY_VERSION, age14: true, bd: "y" } : {};
    const x = s >= 7 ? { pv: "p", ta: 1 } : {};
    return { a, text: await makeNote(env, o.provider || "kakao", { s, a, g: await guestHash(o.guest || G), pk: "PK-g6", u: "subject-g6", ...extra, ...x },
      { now: o.now ?? Date.now(), noteMax: CAP }) };
  };
  let ipn = 0;
  const idv = async (env, text, o = {}) => {
    const h = { Origin: ORIGIN, "Content-Type": "application/json",
      "CF-Connecting-IP": o.ip || `198.51.100.${(++ipn % 250) + 1}` };
    if (text !== null) h.Cookie = "shh_g=" + text;
    if (o.guest !== null) h["X-Shh-Guest"] = o.guest ?? G;
    if (o.origin === null) delete h.Origin;
    const res = await worker.fetch(new Request(ORIGIN + "/api/signup/idv", { method: "POST", headers: h,
      body: JSON.stringify({ provider: o.provider || "kakao", idv: o.token ?? "result-token" }) }), env);
    const raw = await res.text();
    let body = null; try { body = raw ? JSON.parse(raw) : null; } catch { /* 본문 없음 */ }
    return { status: res.status, body, code: body && body.code, set: res.headers.get("Set-Cookie"), headers: res.headers };
  };
  const claimRow = async (env, a) => rows(env, "SELECT * FROM consumed_signup_states WHERE state_hash = ?", await attemptHash(env, a))[0];
  const nRows = (env) => count(env, "consumed_signup_states");

  // G1 · 135. 문이 잠겨 있으면 회사를 안 부르고 `idv_disabled` — 503 · 두 칸뿐 · Retry-After 없음.
  //    네 칸 가운데 하나만 비어도 잠긴다(잠정 숫자로 여는 길은 없다).
  {
    const env = mkEnv();
    setGate(CLOSED);
    for (const partial of [{}, { ...OPEN, idvShort: null }, { ...OPEN, idvDaily: null }, { ...OPEN, idvVerifyUrl: null },
                           { ...OPEN, idvShort: { windowMs: 0, max: 5 } }, { ...OPEN, idvDaily: { max: -1 } }]) {
      setGate({ ...CLOSED, ...partial });
      co.calls = 0;
      const { text } = await stage(env, 5);
      const r = await idv(env, text);
      assert.equal(r.status, 503, t("G1: 잠긴 문이 503 이 아니다"));
      assert.deepEqual(Object.keys(r.body).sort(), ["code", "error"], t("G1: 잠긴 문의 답에 다른 칸이 있다"));
      assert.equal(r.code, "idv_disabled", t("G1: 잠긴 문의 이름표가 다르다"));
      assert.equal(r.body.error, "본인확인이 아직 준비되지 않았어요", t("G1: 잠긴 문의 문장이 다르다"));
      assert.equal(r.headers.get("Retry-After"), null, t("G1: 잠긴 문에 Retry-After 가 붙었다"));
      assert.equal(co.calls, 0, t("G1: 잠긴 문에서 회사를 불렀다"));
      assert.equal(r.set, null, t("G1: 잠긴 문이 가입 쿠키를 건드렸다"));
    }
    assert.equal(nRows(env), 0, t("G1: 잠긴 문이 표식을 남겼다"));
  }

  // G2 · 135a. 잠긴 동안 갈래마다(처음 · 같은 손님이 거듭 · 결과를 흉내 낸 값) 전부 `idv_disabled`.
  {
    const env = mkEnv();
    setGate(CLOSED);
    co.calls = 0;
    const { text } = await stage(env, 5);
    const codes = [];
    for (let i = 0; i < 4; i++) codes.push((await idv(env, text, { ip: "198.51.100.200" })).code);
    codes.push((await idv(env, text, { token: JSON.stringify({ success: true, di: "forged", birthdate: "19900101" }) })).code);
    codes.push((await idv(env, "garbage", { guest: null })).code);
    assert.ok(codes.every((c) => c === "idv_disabled"), t(`G2: 잠긴 동안 다른 답이 나왔다 ${codes}`));
    assert.equal(co.calls, 0, t("G2: 잠긴 동안 회사를 불렀다"));
  }

  setGate(OPEN);

  // G3. 문은 열렸어도 열쇠가 하나라도 없으면 `signup_disabled` — 회사 0 · 표식 0.
  for (const drop of ["SIGNUP_NOTE_KEY", "IDV_SUBJECT_KEY", "BIRTHDATE_KEY", "TOMBSTONE_KEY"]) {
    const env = mkEnv();
    const { text } = await stage(env, 5);
    env[drop] = undefined;
    co.calls = 0;
    const r = await idv(env, text);
    assert.ok(r.status === 503 && r.code === "signup_disabled", t(`G3: ${drop} 없이 창구가 돌았다 ${r.status} ${r.code}`));
    assert.equal(co.calls + nRows(env), 0, t(`G3: ${drop} 없이 회사나 표식이 움직였다`));
  }
  // G3b. 생년월일 열쇠가 **있지만 모양이 틀리면**(base64url 이 아님 · 32바이트가 아님) 같은 자리에서 닫힌다.
  //    잠글 때 처음 보면 회사 호출 · 표식 뒤에 500 으로 드러나 그 가입 시도가 소진된다(Codex 검토 2026-12-16).
  for (const bad of ["!!!not-b64!!!", Buffer.alloc(16, 1).toString("base64url"), Buffer.alloc(33, 1).toString("base64url")]) {
    const env = mkEnv({ BIRTHDATE_KEY: bad });
    const { text } = await stage(env, 5);
    co.calls = 0; co.answer = ok();
    const r = await idv(env, text);
    assert.ok(r.status === 503 && r.code === "signup_disabled" && r.set === null, t(`G3b: 틀린 생년월일 열쇠로 창구가 돌았다 ${r.status} ${r.code}`));
    assert.equal(co.calls + nRows(env), 0, t("G3b: 틀린 생년월일 열쇠로 회사나 표식이 움직였다"));
  }

  // G4. Origin 이 없거나 남의 것이면 403 — 쪽지도 안 연다.
  {
    const env = mkEnv();
    const { text } = await stage(env, 5);
    co.calls = 0;
    assert.equal((await idv(env, text, { origin: null })).status, 403, t("G4: Origin 없이 지났다"));
    assert.equal(co.calls + nRows(env), 0, t("G4: Origin 없이 회사나 표식이 움직였다"));
  }

  // G5 · 141u. 성공 — 204 · 단계 6 쪽지를 가입 쿠키로 · 속성 · 실은 값 · 표식 행 하나만 는다.
  {
    const env = mkEnv();
    const { a, text } = await stage(env, 5);
    const tables = rows(env, "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").map((r) => r.name);
    const snap = () => Object.fromEntries(tables.map((tb) => [tb, JSON.stringify(rows(env, `SELECT * FROM ${tb}`))]));
    const before = snap();
    const di = DI();
    co.calls = 0; co.answer = ok("20000229", di);
    const r = await idv(env, text, { token: "tok-G5" });
    assert.equal(r.status, 204, t(`G5: 성공이 204 가 아니다 ${r.status} ${r.code}`));
    assert.equal(co.calls, 1, t("G5: 회사를 한 번 부르지 않았다"));
    assert.deepEqual(co.last, { token: "tok-G5" }, t("G5: 회사에 손님의 결과 표를 그대로 보내지 않았다"));
    const m = /^shh_g=([^;]+); HttpOnly; Secure; SameSite=Lax; Path=\/api; Max-Age=(\d+)$/.exec(r.set || "");
    assert.ok(m && Number(m[2]) <= 600 && Number(m[2]) > 0, t(`G5: 가입 쿠키 모양 · 속성이 다르다 ${r.set}`));
    assert.ok(!/Domain/i.test(r.set), t("G5: 가입 쿠키에 Domain 이 있다"));
    const p = await openNote(env, m[1], { provider: "kakao", expect: 6, guest: G, noteMax: CAP });
    assert.ok(p, t("G5: 새 쪽지가 단계 6 으로 안 열린다"));
    assert.equal(p.a, a, t("G5: 가입 시도 번호가 안 옮겨졌다"));
    assert.equal(p.pk, "PK-g6", t("G5: 제공자 열쇠 암호문이 안 옮겨졌다"));
    assert.equal(p.u, "subject-g6", t("G5: 회원번호가 안 옮겨졌다(결정27-가)"));
    assert.equal(p.g, await guestHash(G), t("G5: 손님 확인값 요약이 안 옮겨졌다"));
    assert.equal(p.d, await idvSubjectHash(env, di), t("G5: 구분값 요약이 다르다"));
    // 서버 함수와 **따로** 계산한다 — 같은 함수로 기대값을 만들면 그 함수가 바뀌어도 시험이 따라간다.
    const indep = createHmac("sha256", "test-idv-subject-key").update(`idv|${IDV_KEY_VERSION}|${di}`).digest("base64url");
    assert.equal(p.d, indep, t("G5: 구분값 요약이 정한 열쇠 · 판 · 원문으로 만든 값이 아니다"));
    assert.equal(p.dv, IDV_KEY_VERSION, t("G5: 구분값 판이 다르다"));
    assert.equal(p.age14, true, t("G5: 만 14세 판정이 실리지 않았다"));
    assert.ok(!m[1].includes(di) && !JSON.stringify(p).includes(di), t("G5: 구분값 원문이 쪽지에 있다"));
    assert.ok(!JSON.stringify(p).includes("20000229"), t("G5: 생년월일 원문이 쪽지에 있다"));
    const [bv, bn, bc] = p.bd.split(".");
    const bk = await crypto.subtle.importKey("raw", Buffer.from(BD_KEY, "base64url"), { name: "AES-GCM" }, false, ["decrypt"]);
    const plain = new TextDecoder().decode(await crypto.subtle.decrypt({ name: "AES-GCM", iv: Buffer.from(bn, "base64url"),
      additionalData: new TextEncoder().encode(`b1|birthdate|${ORIGIN}`) }, bk, Buffer.from(bc, "base64url")));
    assert.ok(bv === "b1" && plain === "20000229", t("G5: 잠근 생년월일을 풀면 본인확인 결과와 다르다"));
    const row = await claimRow(env, a);
    assert.ok(row && row.idv_claimed_at > 0 && row.account_claimed_at === null && row.kind === "signup", t("G5: 표식 ⓐ 행이 다르다"));
    const after = snap();
    const changed = tables.filter((tb) => before[tb] !== after[tb]);
    assert.deepEqual(changed, ["consumed_signup_states"], t(`G5: 표식 ⓐ 말고 본관이 바뀌었다 ${changed}`));
    assert.equal(nRows(env), 1, t("G5: 표식 행이 하나가 아니다"));

    // G6 · 141f. 같은 쪽지를 몇 번 다시 내도 회사는 그 시도에 한 번 — 나머지는 안 부르고 `signup_state_used`.
    for (let i = 0; i < 3; i++) {
      const again = await idv(env, text);
      assert.ok(again.status === 409 && again.code === "signup_state_used" && again.set === null,
        t(`G6: 같은 쪽지의 ${i + 2}번째가 ${again.status} ${again.code}`));
    }
    assert.equal(co.calls, 1, t("G6: 같은 가입 시도로 회사를 다시 불렀다"));
  }

  // G7 · 141c(가입 6 몫). 건너뛴 쪽지(단계 4) · 앞선 쪽지(단계 6 · 7)는 거절 — 표식 · 호출 0.
  {
    const env = mkEnv();
    co.calls = 0; co.answer = ok();
    for (const s of [4, 6, 7]) {
      const r = await idv(env, (await stage(env, s)).text);
      assert.ok(r.status === 409 && r.code === "signup_state_used" && r.set === null, t(`G7: 단계 ${s} 쪽지가 가입 6 을 지났다`));
    }
    assert.equal(co.calls + nRows(env), 0, t("G7: 건너뛴 쪽지로 회사나 표식이 움직였다"));
  }

  // G8 · 141o. 봉인 · 제공자 · 단계 · 만료 · 손님이 안 맞으면 횟수 제한 **앞에서** 끝난다 — 표식 · 호출 0,
  //    그 요청은 본인확인 횟수 칸을 쓰지도 않는다(한도 1 에서 뒤의 정상 요청이 지난다).
  {
    const env = mkEnv();
    setGate({ ...OPEN, idvShort: { windowMs: 60_000, max: 1 } });
    co.calls = 0; co.answer = ok();
    const IP = "198.51.100.250";
    const good = await stage(env, 5);
    const bads = [
      [good.text + "x", {}], [good.text, { provider: "naver" }], [good.text, { guest: "other-guest" }],
      [good.text, { guest: null }], [null, {}], [(await stage(env, 5, { now: Date.now() - NOTE_TTL - 1 })).text, {}],
      [(await stage(env, 5, { provider: "naver" })).text, {}], [good.text, { provider: "__proto__" }],
    ];
    for (const [text, o] of bads) {
      const r = await idv(env, text, { ip: IP, ...o });
      assert.ok(r.status === 409 && r.code === "signup_state_used" && r.set === null,
        t(`G8: 안 맞는 쪽지가 ${r.status} ${r.code} ${JSON.stringify(o)}`));
    }
    assert.equal(co.calls + nRows(env), 0, t("G8: 안 맞는 쪽지로 회사나 표식이 움직였다"));
    const r = await idv(env, good.text, { ip: IP });
    assert.equal(r.status, 204, t("G8: 안 맞는 쪽지가 본인확인 횟수를 썼다"));
    setGate(OPEN);
  }

  // G9 · 141h. 회사가 실패 · 깨진 답 · 답을 못 봄 — 전부 `idv_failed` 이고 그 시도는 소진됐다.
  {
    const env = mkEnv();
    for (const ans of [{ status: 500 }, { success: false }, { success: false, di: "x", birthdate: "19990101" }, { success: "true", di: "x", birthdate: "19990101" }, { success: true, birthdate: "19990101" },
                       { success: true, di: "", birthdate: "19990101" }, { success: true, di: "x", birthdate: "1999-01-01" },
                       { success: true, di: "x", birthdate: "19990230" }, { success: true, di: "x", birthdate: "29990101" },
                       { success: true, di: "x" }, null]) {
      co.calls = 0; co.answer = ans;
      const { a, text } = await stage(env, 5);
      const r = await idv(env, text);
      assert.ok(r.status === 400 && r.code === "idv_failed" && r.set === null, t(`G9: 실패 답이 ${r.status} ${r.code} ${JSON.stringify(ans)}`));
      assert.ok(await claimRow(env, a), t("G9: 실패한 시도에 표식이 없다"));
      co.answer = ok();
      const again = await idv(env, text);
      assert.ok(again.code === "signup_state_used" && co.calls === 1, t("G9: 실패한 시도로 회사를 다시 불렀다"));
    }
    // 결과 표가 없으면 회사를 안 부르지만 시도는 소진된다(표식이 부르기 전에 찍혔다).
    co.calls = 0;
    const { a, text } = await stage(env, 5);
    const r = await idv(env, text, { token: "" });
    assert.ok(r.code === "idv_failed" && co.calls === 0 && await claimRow(env, a), t("G9: 결과 표 없는 요청이 다르게 끝났다"));
  }

  // G10 · 141i. 부른 직후 끊겨도 같은 시도로 다시 안 부른다.
  {
    const env = mkEnv();
    co.calls = 0; co.throwAfter = true;
    const { text } = await stage(env, 5);
    const r = await idv(env, text);
    co.throwAfter = false; co.answer = ok();
    assert.ok(r.code === "idv_failed" && co.calls === 1, t("G10: 끊긴 호출이 다르게 끝났다"));
    assert.equal((await idv(env, text)).code, "signup_state_used", t("G10: 끊긴 뒤 같은 쪽지가 지났다"));
    assert.equal(co.calls, 1, t("G10: 끊긴 뒤 회사를 다시 불렀다"));
  }

  // G11 · 141k. 표식을 딴 **직후 부르기 전에** 장애 — 호출 0 · 다시 오면 안 부르고 `signup_state_used`.
  {
    const env = mkEnv();
    const raw = env.DB;
    env.DB = { ...raw, _db: raw._db, batch: raw.batch.bind(raw), prepare: (sql) => {
      const st = raw.prepare(sql);
      if (!sql.includes("INSERT INTO consumed_signup_states")) return st;
      return { bind: (...a) => { const b = st.bind(...a); return { run: async () => { await b.run(); throw new Error("injected after claim"); } }; } };
    } };
    co.calls = 0; co.answer = ok();
    const { a, text } = await stage(env, 5);
    const r = await idv(env, text);
    assert.equal(r.status, 500, t(`G11: 표식 뒤 장애가 500 이 아니다 ${r.status}`));
    assert.ok(co.calls === 0 && await claimRow(env, a), t("G11: 표식 뒤 장애에서 회사를 불렀거나 표식이 없다"));
    env.DB = raw;
    const again = await idv(env, text);
    assert.ok(again.code === "signup_state_used" && co.calls === 0, t("G11: 장애 뒤 같은 쪽지로 회사를 불렀다"));
  }

  // G12 · 141n. 본인확인 횟수 제한 — 걸리면 표식 0 · 호출 0 · `idv_rate_limited`, 창이 풀리면 한 번 부른다.
  {
    const env = mkEnv();
    const T = clock;
    try {
      clock = T;
      setGate({ ...OPEN, idvShort: { windowMs: 60_000, max: 1 } });
      co.calls = 0; co.answer = ok();
      const IP = "198.51.100.251";
      const A = await stage(env, 5, { now: T });
      const B = await stage(env, 5, { now: T });
      assert.equal((await idv(env, A.text, { ip: IP })).status, 204, t("G12: 첫 요청이 안 지났다"));
      const r = await idv(env, B.text, { ip: IP });
      assert.ok(r.status === 429 && r.code === "idv_rate_limited" && r.set === null, t(`G12: 한도 넘은 요청이 ${r.status} ${r.code}`));
      assert.equal(r.headers.get("Retry-After"), "60", t("G12: 짧은 창의 Retry-After 가 다르다"));
      assert.ok(co.calls === 1 && !(await claimRow(env, B.a)), t("G12: 한도에 걸린 요청이 회사나 표식을 움직였다"));
      clock = T + 60_001;
      assert.equal((await idv(env, B.text, { ip: IP })).status, 204, t("G12: 창이 풀린 뒤 같은 시도가 안 지났다"));
      assert.equal(co.calls, 2, t("G12: 창이 풀린 뒤 회사를 한 번 부르지 않았다"));
      // 하루 총량도 같은 규칙이다.
      setGate({ ...OPEN, idvDaily: { max: 1 } });
      const IP2 = "198.51.100.252";
      const C = await stage(env, 5, { now: T + 60_001 }), D = await stage(env, 5, { now: T + 60_001 });
      assert.equal((await idv(env, C.text, { ip: IP2 })).status, 204, t("G12: 하루 총량 첫 요청이 안 지났다"));
      const rd = await idv(env, D.text, { ip: IP2 });
      assert.ok(rd.code === "idv_rate_limited" && !(await claimRow(env, D.a)), t("G12: 하루 총량을 넘은 요청이 지났다"));
    } finally { clock = T0; setGate(OPEN); }
  }

  // G13 · 141g(웹 몫). 같은 가입 시도의 쪽지 둘이 동시에 — 다툼에 든 요청 수 0 · 1 · 2 를 강제한다.
  {
    const env = mkEnv();
    const two = async () => { const a = "att-g13-" + (++attempt); return [await stage(env, 5, { a }), await stage(env, 5, { a })]; };
    // 0: 둘 다 쪽지에서 막힌다.
    co.calls = 0; co.answer = ok();
    let [x, y] = await two();
    let rs = await Promise.all([idv(env, x.text + "x"), idv(env, y.text, { guest: "nope" })]);
    assert.ok(rs.every((r) => r.code === "signup_state_used" && r.set === null) && co.calls === 0 && !(await claimRow(env, x.a)),
      t("G13: 둘 다 막혔는데 표식이나 호출이 있다"));
    // 1: 하나는 쪽지에서, 하나는 지난다.
    [x, y] = await two();
    rs = await Promise.all([idv(env, x.text + "x"), idv(env, y.text)]);
    assert.ok(rs[0].code === "signup_state_used" && rs[0].set === null && rs[1].status === 204 && co.calls === 1,
      t("G13: 하나만 든 다툼이 다르게 끝났다"));
    // 1: 하나는 가입 칸(분당 40 · 결정16-다)에서 `rate_limited`, 하나는 지난다 · 막혔던 쪽지를 다시 내면 소진이다.
    [x, y] = await two();
    const IPX = "198.51.100.253";
    for (let i = 0; i < 40; i++) await idv(env, "junk", { ip: IPX });
    rs = await Promise.all([idv(env, x.text, { ip: IPX }), idv(env, y.text)]);
    assert.ok(rs[0].status === 429 && rs[0].code === "rate_limited" && rs[0].set === null && rs[1].status === 204 && co.calls === 2,
      t(`G13: 가입 칸에 걸린 다툼이 다르게 끝났다 ${rs.map((r) => r.code || r.status)}`));
    const re = await idv(env, x.text);
    assert.ok(re.code === "signup_state_used" && co.calls === 2, t("G13: 막혔던 쪽지를 다시 내자 회사를 불렀다"));
    // 2: 둘 다 든다 — 표식을 딴 하나만 부른다 · 진 요청은 쿠키를 안 건드린다.
    [x, y] = await two();
    rs = await Promise.all([idv(env, x.text), idv(env, y.text)]);
    const won = rs.filter((r) => r.status === 204), lost = rs.filter((r) => r.status !== 204);
    assert.ok(won.length === 1 && won[0].set && lost.length === 1 && lost[0].code === "signup_state_used" && lost[0].set === null,
      t("G13: 둘 다 든 다툼에서 이긴 쪽이 하나가 아니다"));
    assert.equal(co.calls, 3, t("G13: 둘 다 든 다툼에서 회사를 두 번 불렀다"));
    assert.equal((await idv(env, x.text)).code, "signup_state_used", t("G13: 다툼 뒤 같은 쪽지가 지났다"));
    assert.equal(co.calls, 3, t("G13: 다툼 뒤 회사를 다시 불렀다"));
  }

  // G14. 구분값이 이미 회원 행에 있으면 `already_member` — 쿠키 없음 · 시도는 소진.
  {
    const env = mkEnv();
    const di = DI();
    env.DB._db.prepare("INSERT INTO users (id, provider, provider_subject, created_at, idv_subject_hmac, idv_key_version) VALUES (?, 'naver', 'n-1', 1, ?, ?)")
      .run("u-g14", await idvSubjectHash(env, di), IDV_KEY_VERSION);
    co.calls = 0; co.answer = ok("19900101", di);
    const { a, text } = await stage(env, 5);
    const r = await idv(env, text);
    assert.ok(r.status === 409 && r.code === "already_member" && r.set === null, t(`G14: 겹침이 ${r.status} ${r.code}`));
    assert.ok(!JSON.stringify(r.body).includes("naver"), t("G14: 겹침 답이 어느 문인지 말했다"));
    assert.ok(co.calls === 1 && await claimRow(env, a), t("G14: 겹침 시도의 표식 · 호출이 다르다"));
    // 만 14세 미만은 횟수에도 안 남는다 — 이미 회원 행과 겹쳐도, 안 겹쳐도.
    const counts = () => JSON.stringify(env.LEDGER._db.prepare("SELECT outcome, n FROM daily_counts WHERE scope = 'idv' ORDER BY outcome").all());
    const before = counts();
    assert.equal(before, '[{"outcome":"already_member","n":1}]', t(`G14: 겹침을 다르게 셌다 ${before}`));
    co.answer = ok("20200101", di);
    assert.equal((await idv(env, (await stage(env, 5)).text)).code, "already_member", t("G14: 겹친 미만의 답이 바뀌었다"));
    co.answer = ok("20200101");
    assert.equal((await idv(env, (await stage(env, 5)).text)).code, "age_not_allowed", t("G14: 미만의 답이 다르다"));
    assert.equal(counts(), before, t("G14: 만 14세 미만이 횟수에 남았다"));
  }

  // G15. 만 14세 — 한국 날짜로 생일 당일부터 넘는다 · 미만이면 `age_not_allowed` 이고 다음 쪽지가 없다.
  {
    const kstMidnight = Date.UTC(2026, 11, 15, 15, 0, 0);   // 2026-12-16 00:00 KST
    assert.equal(age14Ok("20121216", kstMidnight), true, t("G15: 14번째 생일 당일(한국 자정)이 미만이다"));
    assert.equal(age14Ok("20121216", kstMidnight - 1), false, t("G15: 14번째 생일 전날이 넘었다"));
    assert.equal(age14Ok("20121217", kstMidnight), false, t("G15: 생일 하루 전이 넘었다"));
    assert.equal(age14Ok("20121115", kstMidnight), true, t("G15: 달이 지난 생일이 미만이다"));
    for (const bad of ["2012121", "201212160", "20121301", "20120230", "abcdefgh", "", null, 20121216, "20261217"])
      assert.equal(age14Ok(bad, kstMidnight), null, t(`G15: 깨진 생년월일이 판정됐다 ${bad}`));
    const env = mkEnv();
    co.calls = 0;
    try {
      clock = kstMidnight - 1;
      co.answer = ok("20121216");
      const { a, text } = await stage(env, 5, { now: kstMidnight - 1 });
      const r = await idv(env, text);
      assert.ok(r.status === 403 && r.code === "age_not_allowed" && r.set === null, t(`G15: 미만이 ${r.status} ${r.code}`));
      assert.ok(await claimRow(env, a), t("G15: 미만 시도에 표식이 없다"));
      clock = kstMidnight;
      const ok14 = await idv(env, (await stage(env, 5, { now: kstMidnight })).text);
      assert.equal(ok14.status, 204, t("G15: 생일 당일이 안 지났다"));
    } finally { clock = T0; }
  }

  // G16 · 141m · 141v(ⓐ 만 있는 행 몫). 정리 크론과 살아 있는 쪽지 — 같은 시도의 가장 늦은 단계 5 쪽지가
  //    살아 있는 동안 치우기 0행, 그 뒤에는 행을 통째로 치우고 ⓐ 칸만 비운 행은 0, 치운 뒤 온 쪽지는 선점 전에 거절.
  {
    const env = mkEnv();
    const T = Date.UTC(2027, 0, 5, 3, 0, 0);
    try {
      co.calls = 0; co.answer = ok();
      const a = "att-g16";
      const A = await stage(env, 5, { a, now: T });
      // 단계 4 쪽지가 살아 있는 끝자락(T + 수명 - 1)에 같은 시도의 단계 5 쪽지가 하나 더 났다.
      const B = await stage(env, 5, { a, now: T + NOTE_TTL - 1 });
      clock = T + 1;
      assert.equal((await idv(env, A.text)).status, 204, t("G16: 첫 쪽지가 안 지났다"));
      const keep = (await claimRow(env, a)).expires_at;
      assert.ok(keep >= T + 2 * NOTE_TTL - 1, t(`G16: 표식 행이 같은 시도의 늦은 쪽지보다 먼저 치워질 수 있다 ${keep - T}`));
      await runCleanup(env, T + NOTE_TTL + 5);          // A 만료 뒤 · B 는 살아 있다
      assert.ok(await claimRow(env, a), t("G16: 살아 있는 쪽지가 있는데 표식 행이 치워졌다"));
      clock = T + NOTE_TTL + 6;
      assert.equal((await idv(env, B.text)).code, "signup_state_used", t("G16: 같은 시도의 늦은 쪽지가 다시 지났다"));
      assert.equal(co.calls, 1, t("G16: 같은 시도의 늦은 쪽지로 회사를 다시 불렀다"));
      await runCleanup(env, keep + 1);
      assert.equal(await claimRow(env, a), undefined, t("G16: 만료 뒤 표식 행이 통째로 치워지지 않았다"));
      assert.equal(count(env, "consumed_signup_states", "WHERE idv_claimed_at IS NULL AND kind = 'signup'"), 0,
        t("G16: ⓐ 칸만 비운 행이 남았다"));
      clock = keep + 2;
      assert.equal((await idv(env, B.text)).code, "signup_state_used", t("G16: 치운 뒤 온 쪽지가 지났다"));
      assert.ok(co.calls === 1 && !(await claimRow(env, a)), t("G16: 치운 뒤 온 쪽지가 선점하거나 회사를 불렀다"));
    } finally { clock = T0; }
  }

  // G17. 배포물에는 가짜 회사가 없고, 잠긴 숫자를 채우는 코드도 없다(결정10-가 · [R-IDV-1]).
  {
    const dir = new URL("../worker/", import.meta.url);
    const srcs = fs.readdirSync(dir, { recursive: true }).filter((f) => String(f).endsWith(".js"))
      .map((f) => fs.readFileSync(new URL(String(f), dir), "utf8"));
    assert.ok(srcs.every((s) => !s.includes("idv.test")), t("G17: 배포물에 가짜 회사 주소가 있다"));
    assert.ok(srcs.every((s) => !/GATE6\s*\.\s*\w+\s*=(?!=)|Object\.assign\(\s*GATE6/.test(s)), t("G17: 배포물이 잠긴 숫자를 채운다"));
  }


  // G18 · 리미터 저장소가 고장 나면 본인확인 창구는 닫힌다 — 503 · 표식 0 · 호출 0 · 쿠키 없음.
  //    가입 칸(라우트 리미터)은 그대로 두고 **본인확인의 짧은 창 · 하루 창**만 하나씩 고장 낸다.
  //    한 요청이 리미터 문장을 몇 번 보내는지 먼저 세어, 마지막 둘이 본인확인의 두 창이다.
  {
    setGate(OPEN);
    const env = mkEnv();
    const raw = env.LEDGER;
    let seen = 0, failAt = -1;
    env.LEDGER = Object.create(raw, { prepare: { value: (sql) => {
      if (sql.includes("INSERT INTO rate_limits") && seen++ === failAt) throw new Error("ledger down");
      return raw.prepare(sql);
    } } });
    co.calls = 0; co.answer = ok();
    const base = await idv(env, (await stage(env, 5)).text);
    assert.equal(base.status, 204, t(`G18: 고장 전 기준 요청이 안 지났다 ${base.code} ${JSON.stringify(base.body)}`));
    const n = seen;
    assert.ok(n >= 2, t(`G18: 리미터 문장이 ${n}번뿐이다 — 두 창을 세지 않는다`));
    for (const k of [n - 2, n - 1]) {
      seen = 0; failAt = k; co.calls = 0;
      const { a, text } = await stage(env, 5);
      const r = await idv(env, text);
      assert.ok(r.status === 503 && r.set === null, t(`G18: 본인확인 창 ${k} 고장에 ${r.status} ${r.code}`));
      assert.ok(co.calls === 0 && !(await claimRow(env, a)), t(`G18: 본인확인 창 ${k} 고장에 회사나 표식이 움직였다`));
    }
    env.LEDGER = raw;
  }

  // G19 · 같은 생년월일을 두 번 잠그면 글자가 다르다(잠글 때마다 새 nonce).
  {
    setGate(OPEN);
    const env = mkEnv();
    const bds = [];
    for (let i = 0; i < 2; i++) {
      co.answer = ok("19990101");
      const r = await idv(env, (await stage(env, 5)).text);
      const m = /^shh_g=([^;]+);/.exec(r.set || "");
      const p = m && await openNote(env, m[1], { provider: "kakao", expect: 6, guest: G, noteMax: CAP });
      assert.ok(p && typeof p.bd === "string", t("G19: 다음 쪽지에 생년월일 암호문이 없다"));
      bds.push(p.bd);
    }
    assert.notEqual(bds[0], bds[1], t("G19: 같은 생년월일의 암호문이 두 번 같다 — nonce 가 고정이다"));
  }

  setGate(CLOSED);
  globalThis.fetch = realFetch;
}

console.log(`test-signup-idv: ${n}개 통과 — 가입 6 본인확인 창구(잠긴 문 · 준비 · Origin · 쪽지 먼저 · 한 번만 · `
  + `소진 · 표식 뒤 장애 · 횟수 제한 두 창 · 동시 0·1·2 · 겹침 · 만 14세 · 정리 크론 · 배포물)`);
