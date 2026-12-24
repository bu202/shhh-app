// 앱 다리 — 손님 종류 · 앱 번호 · 번호표. `node scripts/test-app-bridge.mjs`
//
// PWA-4 묶음 5(계획 §14 ⑤-1 ~ ⑤-3). 설계서 시험 155 · 155a~f · 115 · 116 · 116a~e · 117 · 118 · 139b · 139c ·
// 139h~k 를 실제 라우트로 잰다. ⚠️ 앱은 아직 없다 — 여기서 재는 것은 서버의 답과 저장이고, 앱 인증 창의
// 쿠키 공간 같은 실기기 사실은 `APP-1` 몫이다. 탈퇴 일감(139e·f·g·l · 142)은 묶음 6 이 잰다.
import "./_workers-shim.mjs";
import assert from "node:assert";
import { readFileSync } from "node:fs";
import { createHash, randomBytes } from "node:crypto";
import worker, {
  RETURN_MAPS, routeFor, authRoutes, makeState, BUILD_HEADER, APP_TICKET_TTL, ERROR_CODES, AUTH_FAIL, isNavPath, createAccountWithPolicy, stateTombstone,
} from "../worker/index.js";
import { BUILD_ID } from "../worker/build-id.js";
import { API_VERSION, CONTRACT_FILES, CONTRACT_HISTORY } from "../worker/api-version.js";
import {
  APP_FIELD, APP_VERIFIER_HASH_FIELD, APP_RETURN_PATH, APP_SESSION_PATH, APP_SESSION_BODY, APP_TICKET_SLOT,
  APP_SIGNUP_SLOT, APP_ERROR_SLOT, APP_FAILURES,
} from "../worker/app-contract.js";
import { GATE6 } from "../worker/note.js";
import { makeD1, makeLedger, asRequest } from "./_d1.mjs";
import cleanup from "../worker/cleanup/index.js";

let n = 0;
const t = (m) => { n++; return m; };
const SRC = readFileSync(new URL("../worker/index.js", import.meta.url), "utf8");
const ORIGIN = "https://app.test", API = "https://api.test";
const sha = (s) => createHash("sha256").update(s).digest("base64url");
const KEY32 = Buffer.alloc(32, 7).toString("base64url");
const makeEnv = (extra = {}) => ({
  APP_ORIGIN: ORIGIN, STATE_KEY: "k", RL_KEY: "k", DEV_RATE_LIMIT: "1", SIGNUP_STATE_KEY: KEY32, TOMBSTONE_KEY: "k",
  DELETION_KEY: "k", SESSION_ENVELOPE_KEY: "k", TURNSTILE_SECRET: "k", TURNSTILE_SITE_KEY: "k",
  KAKAO_ID: "id", KAKAO_SECRET: "s", NAVER_ID: "id", NAVER_SECRET: "s", DB: makeD1(), LEDGER: makeLedger(), ...extra,
});
const all = (env, sql, ...a) => env.DB._db.prepare(sql).all(...a);
const count = (env, table) => all(env, `SELECT COUNT(*) n FROM ${table}`)[0].n;

// 우리 기록을 모은다. 시험이 직접 찍는 줄은 진짜 console.log 로 나간다.
const realLog = console.log;
let logs = [];
console.log = (...a) => { logs.push(a.join(" ")); };

let ip = 0;
const hit = (env, path, { method = "GET", cookie = "", headers = {}, body } = {}) =>
  worker.fetch(new Request(API + "/api" + path, {
    method, body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body),
    headers: { ...(cookie && { Cookie: cookie }), "CF-Connecting-IP": `203.0.113.${(++ip % 250) + 1}`, ...headers },
  }), env);
const cookies = (res) => Object.fromEntries(res.headers.getSetCookie().map((c) => c.split(";")[0].split(/=(.*)/s).slice(0, 2)));
const cleared = (res) => cookies(res).shh_t === "";
const slot = (res, name) => (new URL(res.headers.get("Location") || "x:").hash.match(new RegExp(`^#${name}=(.*)$`)) || [])[1];

// 제공자 흉내. `answer` 로 토큰 · 회원 답을 바꾼다. 부른 요청을 전부 남긴다.
let calls = [];
const good = (subject) => (url) => Response.json(String(url).includes("token") ? { access_token: "tok" } : { id: subject, response: { id: subject } });
const withProvider = async (answer, fn) => {
  const real = globalThis.fetch;
  calls = [];
  globalThis.fetch = async (url, init) => { calls.push({ url: String(url), body: init && init.body ? String(init.body) : "" }); return answer(url, init); };
  try { return await fn(); } finally { globalThis.fetch = real; }
};

const startPath = (guest, vh, provider = "kakao") => `/login/${provider}?` + (guest === "app"
  ? new URLSearchParams({ [APP_FIELD]: API_VERSION, [APP_VERIFIER_HASH_FIELD]: vh })
  : new URLSearchParams({ b: BUILD_ID, n: "N1", return: ORIGIN + "/" }));
async function start(env, guest, { provider = "kakao", verifier = randomBytes(32).toString("base64url") } = {}) {
  const res = await hit(env, startPath(guest, sha(verifier), provider));
  assert.equal(res.status, 302, t(`${guest} 로그인 시작이 ${res.status} 다`));
  const u = new URL(res.headers.get("Location"));
  return { verifier, txn: cookies(res).shh_t, state: u.searchParams.get("state"), redirect: u.searchParams.get("redirect_uri") };
}
let codes = 0;   // 진짜 제공자처럼 로그인마다 새 코드다 — 같은 코드는 우리 서버가 한 번만 받는다([R-PROV-4] ②)
const callback = (env, s, { provider = "kakao", cookie = "shh_t=" + s.txn, q = "code=c" + ++codes, door = "cb" } = {}) =>
  hit(env, `/${door}/${provider}?${q}&state=${encodeURIComponent(s.state)}`, { cookie });
const mkUser = async (env, subject) => {
  const th = await stateTombstone(env, "seed-" + subject);
  await asRequest(env, (fe) => createAccountWithPolicy(fe, "kakao", subject, { stateHash: th, stateExp: Date.now() + 600e3, occurredAt: Date.now() }));
  return all(env, "SELECT id FROM users WHERE provider_subject = ?", subject)[0].id;
};
const APP_HEADERS = { Origin: ORIGIN, "Content-Type": "application/json", [APP_FIELD]: API_VERSION };
const redeem = (env, rc, verifier, over = {}, headers = {}) =>
  hit(env, APP_SESSION_PATH, { method: "POST", headers: { ...APP_HEADERS, ...headers }, body: { rc, verifier, provider: "kakao", ...over } });
const WEB_LOGIN = async (env, subject) => {
  const s = await start(env, "web");
  return cookies(await withProvider(good(subject), () => callback(env, s))).shh_s;
};
async function ticket(env, subject = "m1") {
  const s = await start(env, "app");
  const res = await withProvider(good(subject), () => callback(env, s));
  assert.equal(res.status, 302, t("앱 로그인 끝이 이동이 아니다"));
  const rc = slot(res, APP_TICKET_SLOT);
  assert.ok(rc, t(`앱 로그인이 번호표를 안 줬다: ${res.headers.get("Location")}`));
  return { rc, verifier: s.verifier, res };
}

// ══ 약속 번호와 지문(설계서 §4-12) ═════════════════════════════════════════
{
  const fp = createHash("sha256").update(CONTRACT_FILES.map((f) => readFileSync(new URL("../" + f, import.meta.url), "utf8")).join("")).digest("hex");
  const last = CONTRACT_HISTORY.at(-1);
  const say = `앱과의 약속이 바뀌었다 — worker/api-version.js 의 앱 번호를 올리고 새 짝 ["<새 번호>", "${fp}"] 을 맨 끝에 더하라`;
  assert.equal(last[1], fp, t(say));
  assert.equal(last[0], API_VERSION, t("맨 끝 짝의 번호가 API_VERSION 이 아니다"));
  const by = new Map();
  for (const [v, f] of CONTRACT_HISTORY) { assert.ok(!by.has(v) || by.get(v) === f, t(`${say} (번호 ${v} 가 두 지문을 가졌다)`)); by.set(v, f); }
  assert.ok(!CONTRACT_FILES.includes("worker/api-version.js"), t("번호 파일이 약속 목록에 들어가 고리가 생겼다"));
  // 앱이 보는 두 주소 · 칸 이름의 글자는 약속 파일 한 곳에만 있다.
  const code = SRC.split("\n").filter((l) => !/^\s*\/\//.test(l)).join("\n");
  for (const lit of ["/app/return", "/app/session", APP_FIELD, "app\\/return", "app\\/session"])
    assert.ok(!code.includes(`"${lit}"`) && !code.includes(lit + "$/"), t(`약속 글자 ${lit} 를 index.js 에 또 적었다`));
  assert.deepEqual([...APP_SESSION_BODY].sort(), ["provider", "rc", "verifier"], t("번호표 창구의 몸통 칸이 약속과 다르다"));
  assert.equal(new Set([APP_TICKET_SLOT, APP_SIGNUP_SLOT, APP_ERROR_SLOT]).size, 3, t("앱 복귀 조각의 칸 이름이 겹친다"));
  for (const c of APP_FAILURES) assert.ok(Object.values(ERROR_CODES).includes(c) || c === "suspended_resume", t(`약속한 이름표 ${c} 를 내는 답이 없다`));
}

// ══ 문마다 어느 번호를 보나(설계서 §4-11 · PWA3-30 · 30a) ══════════════════
{
  const env = makeEnv();
  const vh = sha("v");
  const app = `${APP_FIELD}=${API_VERSION}&${APP_VERIFIER_HASH_FIELD}=${vh}`;
  const login = async (q) => { const r = await hit(env, "/login/kakao?" + q); return [r.status, (r.headers.get("Content-Type") || "").split(";")[0], r.headers.getSetCookie().length]; };
  assert.deepEqual((await login(app))[0], 302, t("맞는 앱 번호가 로그인 시작에서 막혔다"));
  assert.deepEqual(await login(app.replace("=" + API_VERSION, "=0")), [426, "text/html", 0], t("옛 앱 번호가 로그인 시작을 지났다"));
  assert.deepEqual(await login(`${APP_FIELD}=${BUILD_ID}&${APP_VERIFIER_HASH_FIELD}=${vh}`), [426, "text/html", 0], t("앱 칸의 웹 번호가 통했다"));
  assert.deepEqual(await login("b=" + API_VERSION), [426, "text/html", 0], t("웹 칸의 앱 번호가 통했다"));
  assert.deepEqual(await login(`${app}&b=${BUILD_ID}`), [400, "text/html", 0], t("두 칸을 다 적은 요청이 지났다"));
  assert.deepEqual(await login(`${APP_FIELD}=&b=${BUILD_ID}`), [400, "text/html", 0], t("빈 앱 칸 + 웹 칸이 웹으로 읽혔다"));
  // 검증자 요약이 없거나 모양이 다르면 시작하지 않는다.
  for (const bad of ["", "short", vh + "x"])
    assert.deepEqual(await login(`${APP_FIELD}=${API_VERSION}&${APP_VERIFIER_HASH_FIELD}=${bad}`), [400, "text/html", 0], t(`검증자 요약 「${bad}」 로 앱 로그인이 시작됐다`));

  const book = async (h) => { const r = await hit(env, "/book", { headers: h }); return [r.status, (await r.json()).code]; };
  assert.deepEqual(await book({ [APP_FIELD]: API_VERSION }), [401, "auth_required"], t("앱 번호를 든 계정 요청이 판에서 막혔다"));
  assert.deepEqual(await book({ [APP_FIELD]: "0" }), [426, "client_outdated"], t("옛 앱 번호가 계정 문을 지났다"));
  assert.deepEqual(await book({ [APP_FIELD]: API_VERSION, [BUILD_HEADER]: BUILD_ID }), [400, "bad_format"], t("두 칸을 다 적은 계정 요청이 지났다"));
  assert.deepEqual(await book({}), [426, "client_outdated"], t("아무 칸도 없는 계정 요청이 지났다"));
  // 번호표 창구는 웹 번호를 보지 않는다.
  const r = await hit(env, APP_SESSION_PATH, { method: "POST", headers: { Origin: ORIGIN, [BUILD_HEADER]: BUILD_ID }, body: {} });
  assert.deepEqual([r.status, (await r.json()).code], [426, "client_outdated"], t("번호표 창구가 웹 번호로 열렸다"));
  // 앱 화면이 보내는 미리 묻기에도 앱 칸이 있다.
  const pre = await hit(env, "/book", { method: "OPTIONS", headers: { Origin: ORIGIN } });
  assert.ok(pre.headers.get("Access-Control-Allow-Headers").toLowerCase().includes(APP_FIELD), t("허용 머리글에 앱 칸이 없다"));
}

// ══ 155b · c · d · e. 표와 돌아갈 주소 ═════════════════════════════════════
{
  const env = makeEnv();
  const open = (state) => Buffer.from(state.slice(0, state.lastIndexOf(".")), "base64url").toString();
  const seen = {};
  for (const guest of ["web", "app"]) {
    const s = await start(env, guest);
    const body = open(s.state);
    assert.ok(JSON.parse(body).includes(guest) && JSON.parse(body).includes(1), t(`155b: ${guest} 표에 손님 종류나 지도 판이 없다`));
    assert.doesNotMatch(body, /https?:|app\.test|api\.test|\/api|%2F/i, t(`155b: ${guest} 표에 주소 글자가 있다: ${body}`));
    const res = await withProvider(good("nobody"), () => callback(env, s));
    const sent = new URLSearchParams(calls[0].body).get("redirect_uri");
    assert.equal(sent, s.redirect, t(`155c: ${guest} 의 인가 때와 교환 때 복귀 주소가 다르다`));
    assert.equal(res.status, 302, t(`155c: ${guest} 처음 오신 분의 답이 ${res.status} 다`));
    seen[guest] = s.redirect;
  }
  assert.equal(seen.web, seen.app, t("155e: 웹과 앱의 복귀 주소가 다르다"));
  assert.equal(seen.web, API + "/api/cb/kakao", t("155e: 복귀 주소에 다른 글자가 붙었다"));
  // 모르는 손님 종류 · 검증자 요약 없는 앱 표는 못 읽은 표다 — 서명이 맞아도.
  for (const odd of [{ guest: "ios" }, { guest: "" }, { guest: "app" }, { guest: "app", vh: "short" }]) {
    const res = await callback(env, { state: await makeState(env, { provider: "kakao", txn: sha("raw"), ...odd }), txn: "raw" });
    assert.deepEqual([res.status, res.headers.getSetCookie().length], [400, 0], t(`155b: 표 ${JSON.stringify(odd)} 가 통했다`));
  }
  // 155c: 복귀 주소 글자를 만드는 코드는 지도 안에만 있다.
  const code = SRC.split("\n").filter((l) => !/^\s*\/\//.test(l)).join("\n");
  const mapSrc = code.slice(code.indexOf("export const RETURN_MAPS"), code.indexOf("const returnMapNow"));
  assert.ok(mapSrc.includes('"/api/cb/"'), t("155c: 지도를 소스에서 못 읽었다 — 검사기가 낡았다"));
  assert.ok(!code.replace(mapSrc, "").includes("/api/cb/"), t("155c: 지도 밖에서 복귀 주소를 만든다"));

  // 155d: 시작한 뒤 새 판이 배포돼도 옛 판으로 계산한다 — 표 수명 끝 직전까지.
  for (const guest of ["web", "app"]) {
    const s = await start(env, guest);
    const real = Date.now, t0 = real();
    RETURN_MAPS[2] = (e, origin, name) => ({ ...RETURN_MAPS[1](e, origin, name), redirect: "https://new.test/cb", web: "https://new.test/", app: "https://new.test/app" });
    try {
      Date.now = () => t0 + 599e3;
      const res = await withProvider(good("nobody"), () => callback(env, s));
      assert.equal(new URLSearchParams(calls[0].body).get("redirect_uri"), s.redirect, t(`155d: ${guest} 의 옛 표가 새 지도로 계산됐다`));
      assert.ok(res.headers.get("Location").startsWith(ORIGIN + "/"), t(`155d: ${guest} 의 옛 표가 새 주소로 돌아갔다`));
      Date.now = real;
      assert.equal((await start(env, guest)).redirect, "https://new.test/cb", t("155d: 새로 시작한 로그인이 새 판을 안 쓴다"));
    } finally { Date.now = real; delete RETURN_MAPS[2]; }
    // 옛 판으로 받은 번호표는 새 판이 배포된 뒤에도 통하고, 옛 판이 치워지면 안 통한다(2026-12-23 Codex 검토 16).
    if (guest === "app") {
      await mkUser(env, "m1");
      const x = await ticket(env), y = await ticket(env);
      const only = RETURN_MAPS[1];
      RETURN_MAPS[2] = (e, origin, name) => ({ ...only(e, origin, name), app: "https://new.test/app" });
      try {
        logs.length = 0;
        assert.equal((await redeem(env, x.rc, x.verifier)).status, 200, t("155d: 배포 직전에 받은 번호표가 새 판에서 거절됐다"));
        assert.deepEqual(logs.filter((l) => l.includes("ticket_invalid")), [], t("155d: 성공한 로그인에 실패 기록이 남았다"));
        delete RETURN_MAPS[1];
        assert.equal((await redeem(env, y.rc, y.verifier)).status, 401, t("155d: 돌아갈 주소가 다른 번호표가 통했다"));
      } finally { RETURN_MAPS[1] = only; delete RETURN_MAPS[2]; }
    }
    // 지도에 없는 판의 표는 못 읽은 표다.
    RETURN_MAPS[2] = RETURN_MAPS[1];
    const s2 = await start(env, guest);
    delete RETURN_MAPS[2];
    assert.equal((await callback(env, s2)).status, 400, t("155d: 모르는 지도 판의 표가 통했다"));
  }
}

// ══ 155 · 155a · 155f. 끝의 답 · 거래 쿠키 · 기록 ══════════════════════════
{
  const env = makeEnv();
  await mkUser(env, "m1");
  // 제공자를 부르러 간 콜백은 코드의 지문 한 줄을 남긴다([R-PROV-4] ②) — 그것 말고는 0 이어야 한다.
  const stored = () => [count(env, "sessions"), count(env, "app_handoff_tickets"),
    all(env, "SELECT COUNT(*) n FROM consumed_signup_states WHERE kind <> 'legacy'")[0].n].join();
  const before = stored();
  const guests = () => logs.filter((l) => l.startsWith("[auth]")).map((l) => (l.match(/guest=(\S+)/) || [])[1]);

  // 표를 못 읽는다(없음 · 서명이 틀림 · 만료): 화면 · 쿠키 그대로 · 손님 「알 수 없음」.
  let page;
  for (const guest of ["web", "app"]) {
    const s = await start(env, guest);
    const real = Date.now;
    for (const [why, bad, clock] of [["없음", { ...s, state: "" }, 0], ["서명", { ...s, state: s.state + "x" }, 0], ["만료", s, 601e3]]) {
      logs = [];
      Date.now = () => real() + clock;
      const res = await callback(env, bad).finally(() => { Date.now = real; });
      page = await res.text();
      assert.deepEqual([res.status, res.headers.get("Content-Type"), res.headers.getSetCookie().length], [400, "text/html; charset=utf-8", 0], t(`155: ${guest} · 표 ${why} 의 답이 다르다`));
      assert.deepEqual(guests(), ["unknown"], t(`155a: ${guest} · 표 ${why} 의 손님 종류가 채워졌다`));
    }
    // 읽었지만 이 브라우저의 왕복이 아니다 — 방금 시작한 다른 왕복의 쿠키일 수 있어 지우지 않는다.
    logs = [];
    const res = await callback(env, s, { cookie: "shh_t=other" });
    assert.equal(res.headers.getSetCookie().length, 0, t(`155: ${guest} · 남의 왕복이 거래 쿠키를 지웠다`));
    assert.deepEqual(guests(), [guest], t(`155a: ${guest} · 읽은 표의 손님 종류가 안 남았다`));
    if (guest === "app") assert.equal(slot(res, APP_ERROR_SLOT), "login_device_mismatch", t("155: 앱이 이름표를 못 받았다"));
  }

  // 예외 출구: 표를 읽은 뒤 던져도 같은 화면 · 손님 「알 수 없음」 · 기계용 본문 0.
  for (const guest of ["web", "app"]) {
    const s = await start(env, guest);
    logs = [];
    const res = await withProvider(good("m1"), () => callback({ ...env, DB: { ...env.DB, prepare: (q) => { if (/FROM users/.test(q)) throw new Error("boom"); return env.DB.prepare(q); } } }, s));
    assert.equal(res.status, 500, t(`155f: ${guest} 예외가 ${res.status} 다`));
    assert.equal(await res.text(), page, t(`155f: ${guest} 예외의 화면이 표를 못 읽은 화면과 다르다`));
    assert.deepEqual(guests(), ["unknown"], t(`155a: ${guest} 예외 뒤 손님 종류가 채워졌다`));
  }

  // 확인한 뒤의 실패: 이름표 · 상태 · 저장 0 · 거래 쿠키 지움.
  const j = (o, status = 200) => () => Response.json(o, { status });
  const me = (body) => (url) => (String(url).includes("token") ? Response.json({ access_token: "tok" }) : typeof body === "string" ? new Response(body) : Response.json(body));
  const CASES = [
    ["정상 거절", j({ error: "invalid_grant" }, 400), "login_failed", 400],
    ["200 거절", j({ error: "invalid_request" }), "login_failed", 400],
    ["카카오 숫자 코드", j({ error_code: "KOE320" }, 400), "login_failed", 400],
    ["네트워크", () => { throw new TypeError("net"); }, "login_retry", 502],
    ["시간 초과", () => { throw new DOMException("t", "TimeoutError"); }, "login_retry", 502],
    ["깨진 본문", () => new Response("<html>"), "login_retry", 502],
    ["제공자 서버 오류", j({ error: "server_error" }, 503), "login_retry", 502],
    ["열쇠 없는 성공", j({}), "login_retry", 502],
    ["회원번호 없음", me({}), "login_retry", 502],
    ["회원 답 깨짐", me("oops"), "login_retry", 502],
  ];
  for (const [why, answer, label, status] of CASES) {
    const a = await start(env, "app");
    const ra = await withProvider(answer, () => callback(env, a));
    assert.deepEqual([ra.status, slot(ra, APP_ERROR_SLOT), cleared(ra)], [302, label, true], t(`155: 앱 · ${why}`));
    const w = await start(env, "web");
    const rw = await withProvider(answer, () => callback(env, w));
    assert.deepEqual([slot(rw, "login"), cleared(rw)], [label === "login_retry" ? "retry" : "fail", true], t(`155: 웹 · ${why}`));
    const x = await start(env, "web", { provider: "naver" });
    const rx = await withProvider(answer, () => callback(env, x, { provider: "naver", door: "exchange" }));
    const bx = await rx.json();
    assert.deepEqual([rx.status, bx.code, cleared(rx)], [status, label, true], t(`155: 교환 창구 · ${why}`));
    if (label === "login_retry") assert.equal(bx.error, "로그인 확인이 잠시 안 돼요. 잠시 뒤 다시 해 주세요", t("155: 문장이 다르다"));
  }
  // 처음 오신 앱 손님 — 짝 열쇠를 실어도 쪽지를 안 준다(결정18-가). 취소 · 옛 앱 판.
  const first = await start(env, "app");
  const rf = await withProvider(good("newcomer"), () => callback(env, first));
  assert.deepEqual([slot(rf, APP_ERROR_SLOT), Object.keys(cookies(rf))], ["signup_required", ["shh_t"]], t("155: 처음 오신 앱 손님의 답"));
  // 첫 쪽지 입구가 열려 있고 표에 짝 열쇠가 실려도 앱 손님은 그대로다. 웹 손님은 같은 조건에서 쪽지를 받는다.
  const key = (x) => Buffer.alloc(32, x).toString("base64url");
  const openEnv = { ...env, SIGNUP_NOTE_KEY: key(8), PROVIDER_TOKEN_KEY: key(9) };
  const cap = GATE6.noteMax;
  GATE6.noteMax = 3500;
  for (const [guest, got] of [["app", false], ["web", true]]) {
    const state = await makeState(openEnv, { provider: "kakao", txn: sha("raw"), b: guest === "app" ? API_VERSION : BUILD_ID,
      g: sha("guest"), guest, ...(guest === "app" && { vh: sha("v") }) });
    const r = await withProvider(good("newcomer"), () => callback(openEnv, { state, txn: "raw" }));
    assert.equal("shh_g" in cookies(r), got, t(`결정18-가: ${guest} 손님의 첫 쪽지가 ${!got} 다`));
  }
  GATE6.noteMax = cap;
  const no = await withProvider(good("m1"), async () => callback(env, await start(env, "app"), { q: "error=access_denied" }));
  assert.deepEqual([slot(no, APP_ERROR_SLOT), calls.length], ["login_canceled", 0], t("155: 취소한 앱 손님의 답"));
  // 네이버 앱 손님(결정29-나): 두 문 다 제공자를 부르기 전에 끝난다.
  for (const [door, type] of [["cb", "text/html"], ["exchange", "application/json"]]) {
    const s = await start(env, "app", { provider: "naver" });
    const r = await withProvider(good("m1"), () => callback(env, s, { provider: "naver", door }));
    const text = await r.text();
    assert.deepEqual([r.status, r.headers.get("Content-Type").split(";")[0], calls.length, cleared(r)], [403, type, 0, true], t(`결정29-나: 네이버 앱 손님 /${door}`));
    assert.ok(text.includes(AUTH_FAIL.app_provider.m), t(`결정29-나: /${door} 에 안내 문장이 없다`));
  }
  // 앱 손님의 카카오 표를 교환 창구로 가져와도 세션이 안 생긴다 — 번호표를 건너뛰는 길이 없다.
  const side = await withProvider(good("m1"), async () => callback(env, await start(env, "app"), { door: "exchange" }));
  assert.deepEqual([side.status, "shh_s" in cookies(side)], [403, false], t("앱 표로 교환 창구에서 세션이 나왔다"));
  assert.equal(stored(), before, t("155: 실패가 저장을 남겼다"));
  assert.ok(APP_FAILURES.includes("login_failed") && [...CASES.map((c) => c[2]), "signup_required", "login_canceled", "login_device_mismatch"].every((c) => APP_FAILURES.includes(c)), t("앱이 받는 이름표가 약속 목록 밖이다"));

  // 정상 손님: 앱은 번호표만(세션 쿠키 0), 웹은 세션 쿠키만(번호표 0).
  const { res } = await ticket(env);
  assert.deepEqual(Object.keys(cookies(res)), ["shh_t"], t("155: 앱 손님에게 세션 쿠키가 나갔다"));
  assert.ok(res.headers.get("Location").startsWith(ORIGIN + "/api" + APP_RETURN_PATH + "#"), t("155: 앱 복귀 주소가 다르다"));
  assert.ok(await WEB_LOGIN(env, "m1"), t("155: 웹 손님이 세션을 못 받았다"));
  assert.equal(count(env, "app_handoff_tickets"), 1, t("155: 웹 로그인이 번호표를 만들었다"));

  // 정지한 앱 손님: 이름표 + 재개 쿠키, 번호표 0.
  env.DB._db.exec("UPDATE users SET suspended_at = 1");
  const rs = await withProvider(good("m1"), async () => callback(env, await start(env, "app")));
  assert.deepEqual([slot(rs, APP_ERROR_SLOT), !!cookies(rs).shh_rz, count(env, "app_handoff_tickets")], ["suspended_resume", true, 1], t("155: 정지한 앱 손님의 답"));
}

// ══ 앱 복귀 문 — 아무 저장소도 안 만지는 안내 한 장 ════════════════════════
{
  const boom = new Proxy({}, { get: () => { throw new Error("저장소를 만졌다"); } });
  for (const env of [{ APP_ORIGIN: ORIGIN, DB: boom, LEDGER: boom }, {}]) {
    const res = await hit(env, APP_RETURN_PATH);
    const text = await res.text();
    assert.deepEqual([res.status, res.headers.get("Content-Type"), res.headers.get("Cache-Control"), res.headers.getSetCookie().length], [200, "text/html; charset=utf-8", "no-store", 0], t("앱 복귀 문의 답이 다르다"));
    assert.ok(!/<script/i.test(text) && res.headers.get("Content-Security-Policy").includes("default-src 'none'"), t("앱 복귀 문이 스크립트를 돌릴 수 있다"));
  }
}

// ══ 원장 검사 칸 — 앱 길([R-SES-1] · [R-SES-2] · [R-APP-4] · [R-APP-10] · [R-APP-13]) ══════
{
  const { lease: l1, bucket: b1, compat: c1 } = routeFor("GET", APP_RETURN_PATH), { lease: l2, bucket: b2, compat: c2 } = routeFor("POST", APP_SESSION_PATH);
  assert.deepEqual([l1, b1, c1, l2, b2, c2], [false, null, null, true, "login", "header"], t("설계서 §4-2 표의 두 줄과 라우트 표가 다르다"));
  const env = makeEnv();
  await mkUser(env, "m1");
  // 웹과 앱의 세션 쿠키는 이름 · 속성 · 날수가 같다 — 값만 다르다.
  const shape = (res) => res.headers.getSetCookie().find((c) => c.startsWith("shh_s=")).replace(/=[^;]*/, "=");
  const web = await withProvider(good("m1"), async () => callback(env, await start(env, "web")));
  const x = await ticket(env);
  assert.equal(shape(await redeem(env, x.rc, x.verifier)), shape(web), t("앱의 세션 쿠키가 웹과 다르다"));
  // 앱 번호는 인증이 아니다 — 세션을 요구하는 문마다 세션 없이는 401, 출처 없는 상태 변경은 403.
  const doors = [["DELETE", "/session"], ["GET", "/book"], ["PUT", "/book"], ["GET", "/me"], ["PUT", "/me"], ["DELETE", "/me"], ["PUT", "/me/nickname"], ["GET", "/me/export"],
    ["POST", "/me/suspend"], ["GET", "/friends"], ["POST", "/friends"], ["POST", "/friends/code"], ["POST", "/friends/code/ensure"],
    ["GET", "/friends/x/book"], ["PUT", "/friends/x"], ["DELETE", "/friends/x"]];
  assert.equal(doors.filter(([m, p]) => routeFor(m, p).auth).length, authRoutes().length, t(`세션을 요구하는 문 ${authRoutes().length}개를 다 적지 않았다`));
  for (const [method, path] of doors) {
    const headers = { [APP_FIELD]: API_VERSION };
    assert.equal((await hit(env, path, { method, headers: { ...headers, Origin: ORIGIN } })).status, 401, t(`${method} ${path}: 앱 번호만으로 계정 문을 지났다`));
    if (method !== "GET") assert.equal((await hit(env, path, { method, headers, cookie: "shh_s=" + cookies(web).shh_s })).status, 403, t(`${method} ${path}: 출처 없는 앱 요청이 지났다`));
  }
}

// ══ 115 ~ 118 · 139b · 139c · 139h ~ k. 번호표 ═════════════════════════════
const body401 = async (res) => [res.status, JSON.stringify(await res.json()), [...res.headers.keys()].sort().join()];
{
  const env = makeEnv();
  const uid = await mkUser(env, "m1");
  const row = (rc) => all(env, "SELECT * FROM app_handoff_tickets WHERE ticket_hash = ?", sha(JSON.stringify([rc, "app", "kakao", ORIGIN + "/api" + APP_RETURN_PATH])))[0];

  // 한 번은 된다. 답에 토큰이 없고 쿠키로 온다. 그 쿠키로 계정 문이 열린다.
  const a = await ticket(env);
  assert.equal(row(a.rc).user_id, uid, t("번호표가 다른 계정에 묶였다"));
  assert.ok(!JSON.stringify(row(a.rc)).includes(a.rc) && !JSON.stringify(row(a.rc)).includes(a.verifier), t("장부에 번호표나 검증자 원문이 있다"));
  const ok = await redeem(env, a.rc, a.verifier);
  assert.deepEqual([ok.status, await ok.json()], [200, { ok: true, via: "kakao" }], t("번호표가 세션으로 안 바뀐다"));
  const sess = cookies(ok).shh_s;
  assert.equal((await hit(env, "/book", { cookie: "shh_s=" + sess, headers: { [APP_FIELD]: API_VERSION } })).status, 200, t("바꾼 세션으로 계정 문이 안 열린다"));
  // 116: 차례로 두 번.
  const REF = await body401(await redeem(env, a.rc, a.verifier));
  assert.deepEqual(REF.slice(0, 2), [401, JSON.stringify({ error: "로그인이 완료되지 않았어요. 다시 로그인해 주세요", code: "ticket_invalid" })], t("116 · 139i: 두 번째 답이 다르다"));
  assert.equal(count(env, "sessions"), 1, t("116: 같은 번호표가 세션을 둘 만들었다"));

  // 116a · 139c: 같은 시각에 동시에 둘 — 세션은 하나.
  const b = await ticket(env);
  const real = Date.now, fixed = real();
  Date.now = () => fixed;
  const two = await Promise.all([redeem(env, b.rc, b.verifier), redeem(env, b.rc, b.verifier)]).finally(() => { Date.now = real; });
  assert.deepEqual(two.map((r) => r.status).sort(), [200, 401], t("139c: 동시에 둘 중 하나만 돼야 한다"));
  assert.equal(count(env, "sessions"), 2, t("139c: 동시에 둘이 세션을 둘 만들었다"));

  // 116c · 118: 사이에서 죽으면 둘 다 취소된다. 그 뒤 같은 번호표가 그대로 통한다.
  const c = await ticket(env);
  env.DB._db.exec("CREATE TRIGGER boom BEFORE INSERT ON sessions BEGIN SELECT RAISE(ABORT, 'boom'); END");
  assert.equal((await redeem(env, c.rc, c.verifier)).status, 500, t("116c: 강제 실패가 실패로 안 끝났다"));
  assert.equal(row(c.rc).consumed_at, null, t("116c: 세션은 없는데 번호표가 쓰였다"));
  env.DB._db.exec("DROP TRIGGER boom");
  assert.equal((await redeem(env, c.rc, c.verifier)).status, 200, t("116c: 취소된 번호표가 다시 안 통한다"));

  // 139b · h · i · j · k · 115 · 117: 소비 문장의 WHERE 조건마다 하나씩 어긋나게 한다. 조건 목록은 소스에서 뽑는다.
  const fnSrc = SRC.slice(SRC.indexOf("export async function redeemTicket"));
  const where = fnSrc.slice(fnSrc.indexOf("WHERE", fnSrc.indexOf("UPDATE app_handoff_tickets")), fnSrc.indexOf("`).bind(now, mark"));
  const conds = where.replace(/\s+/g, " ").replace(/^WHERE |EXISTS \(SELECT 1 FROM users u WHERE |\)/g, "").split(" AND ").map((x) => x.trim()).filter(Boolean);
  const set = (sql) => (x) => env.DB._db.prepare(sql).run(sha(JSON.stringify([x.rc, "app", "kakao", ORIGIN + "/api" + APP_RETURN_PATH])));
  const BREAK = {
    "ticket_hash = ?": { why: "missing", send: { rc: mkRc() } },
    "consumed_at IS NULL": { why: "used", prep: set("UPDATE app_handoff_tickets SET consumed_at = 1, consumed_by = 'x' WHERE ticket_hash = ?") },
    "expires_at > ?": { why: "expired", prep: set("UPDATE app_handoff_tickets SET expires_at = 1 WHERE ticket_hash = ?") },
    "verifier_hash = ?": { why: "verifier", send: { verifier: "not-mine" } },
    // 회원 행이 사라지면 번호표도 함께 사라진다(ON DELETE CASCADE) — 우리 기록에는 「없음」으로 남는다.
    "u.id = user_id": { why: "missing", gone: true, prep: () => env.DB._db.prepare("DELETE FROM users WHERE id = ?").run(uid) },
    "u.suspended_at IS NULL": { why: "suspended", prep: () => env.DB._db.exec("UPDATE users SET suspended_at = 1"), undo: () => env.DB._db.exec("UPDATE users SET suspended_at = NULL") },
    "u.leaving_at IS NULL": { why: "leaving", prep: () => env.DB._db.exec("UPDATE users SET leaving_at = 1"), undo: () => env.DB._db.exec("UPDATE users SET leaving_at = NULL") },
    "u.session_version = app_handoff_tickets.session_version": { why: "generation", prep: () => env.DB._db.exec("UPDATE users SET session_version = session_version + 1") },
    "{FENCE}": null,   // 유지보수 울타리 — 0행이 아니라 503 이다. 아래에서 따로 잰다
  };
  function mkRc() { return randomBytes(32).toString("base64url"); }
  assert.deepEqual([...conds].sort(), Object.keys(BREAK).sort(), t("139b: 소비 문장의 조건과 사례가 다르다 — 조건이 늘면 사례를 더한다"));
  for (const [cond, how] of Object.entries(BREAK).sort(([, x], [, y]) => !!(x && x.gone) - !!(y && y.gone))) {
    if (!how) continue;
    const x = await ticket(env);
    if (how.prep) how.prep(x);
    const was = JSON.stringify(row(x.rc)), sessions = count(env, "sessions");
    logs = [];
    const res = await redeem(env, how.send?.rc || x.rc, how.send?.verifier || x.verifier);
    assert.deepEqual(await body401(res), REF, t(`139h: 「${cond}」 갈래의 답이 다르다`));
    assert.equal(count(env, "sessions"), sessions, t(`139b: 「${cond}」 갈래에서 세션이 생겼다`));
    assert.equal(JSON.stringify(row(x.rc)), was, t(`139k: 「${cond}」 갈래가 번호표 행을 바꿨다`));
    assert.deepEqual(logs.filter((l) => l.startsWith("[app-session]")), ["[app-session] ticket_invalid " + how.why], t(`139j: 「${cond}」 갈래의 이유가 기록에 없다`));
    how.undo?.();
  }
}
{
  // 다섯 묶기 가운데 제공자 — 다른 제공자로 낸 번호표는 없는 번호표다. 돌아갈 주소도 같다.
  const env = makeEnv();
  await mkUser(env, "m1");
  const a = await ticket(env);
  assert.equal((await redeem(env, a.rc, a.verifier, { provider: "naver" })).status, 401, t("§4-4: 다른 제공자로 번호표가 통했다"));
  assert.equal((await hit({ ...env, APP_ORIGIN: "https://other.test" }, APP_SESSION_PATH, { method: "POST", headers: { ...APP_HEADERS, Origin: "https://other.test" }, body: { rc: a.rc, verifier: a.verifier, provider: "kakao" } })).status, 401, t("§4-4: 다른 복귀 주소에서 번호표가 통했다"));
  // 모양이 틀린 요청 · 출처 없는 요청은 번호표를 보기 전에 끝난다.
  for (const [over, why] of [[{ rc: 1 }, "숫자"], [{ verifier: "" }, "빈 값"], [{ provider: "google" }, "잠긴 제공자"], [{ rc: "x".repeat(257) }, "긴 값"]])
    assert.equal((await redeem(env, a.rc, a.verifier, over)).status, 400, t(`번호표 창구가 ${why} 를 받았다`));
  for (const raw of ["", "null", "[]", "{", '"x"'])
    assert.equal((await hit(env, APP_SESSION_PATH, { method: "POST", headers: APP_HEADERS, body: raw })).status, 400, t(`번호표 창구가 몸통 ${raw} 를 받았다`));
  const { Origin, ...bare } = APP_HEADERS;
  for (const h of [bare, { ...bare, Origin: "https://evil.test" }])
    assert.equal((await hit(env, APP_SESSION_PATH, { method: "POST", headers: h, body: { rc: a.rc, verifier: a.verifier, provider: "kakao" } })).status, 403, t("번호표 창구가 낯선 출처를 받았다"));
  assert.equal(count(env, "sessions"), 0, t("막힌 요청이 세션을 만들었다"));

  // 116e: 수명의 원본은 상수 하나 — 직전은 되고 직후는 안 된다.
  assert.equal(APP_TICKET_TTL, 60e3, t("116e: 번호표 수명이 설계(1분)와 다르다"));
  const real = Date.now, t0 = real();
  try {
    Date.now = () => t0;
    const [x, y] = [await ticket(env), await ticket(env)];
    assert.notEqual(x.rc, y.rc, t("116d: 같은 시각 · 같은 회원의 번호표가 같다"));
    assert.equal(Buffer.from(x.rc, "base64url").length, 32, t("116d: 번호표가 32바이트가 아니다"));
    Date.now = () => t0 + APP_TICKET_TTL - 1;
    assert.equal((await redeem(env, x.rc, x.verifier)).status, 200, t("116e: 수명 직전에 막혔다"));
    Date.now = () => t0 + APP_TICKET_TTL;
    assert.equal((await redeem(env, y.rc, y.verifier)).status, 401, t("116e: 수명이 지났는데 통했다"));
  } finally { Date.now = real; }
  const issue = SRC.slice(SRC.indexOf("export async function issueTicket"), SRC.indexOf("// 번호표를 세션으로 바꾼다"));
  assert.match(issue, /const rc = mkToken\(\);/, t("116d: 번호표를 무작위 함수로 안 만든다"));
  assert.equal((SRC.match(/60e3/g) || []).length, 1, t("116e: 1분을 적은 자리가 상수 말고 또 있다"));
}

// ══ 116b · 117. 로그아웃 · 정지와 겹친다 ═══════════════════════════════════
{
  for (const [name, path, method] of [["로그아웃", "/session", "DELETE"], ["정지", "/me/suspend", "POST"]]) {
    // 그쪽이 먼저 끝나면 번호표가 죽는다.
    let env = makeEnv();
    await mkUser(env, "m1");
    let web = await WEB_LOGIN(env, "m1");
    let x = await ticket(env);
    const act = () => hit(env, path, { method, cookie: "shh_s=" + web, headers: { Origin: ORIGIN, [BUILD_HEADER]: BUILD_ID } });
    assert.equal((await act()).status, 200, t(`116b: ${name} 이 안 됐다`));
    assert.deepEqual([(await redeem(env, x.rc, x.verifier)).status, count(env, "sessions")], [401, 0], t(`117: ${name} 뒤에 번호표가 통했다`));
    // 교환이 먼저 끝나면 그 세션이 그쪽과 함께 끊긴다.
    env = makeEnv();
    await mkUser(env, "m1");
    web = await WEB_LOGIN(env, "m1");
    x = await ticket(env);
    const sess = cookies(await redeem(env, x.rc, x.verifier)).shh_s;
    assert.equal((await act()).status, 200, t(`116b: ${name} 이 안 됐다`));
    assert.equal((await hit(env, "/book", { cookie: "shh_s=" + sess, headers: { [APP_FIELD]: API_VERSION } })).status, 401, t(`116b: ${name} 뒤에 번호표로 만든 세션이 산다`));
  }
  // 제공자에 다녀오는 사이 로그아웃이 끝났다 — 번호표가 안 나간다.
  const env = makeEnv();
  await mkUser(env, "m1");
  const s = await start(env, "app");
  const prepare = env.DB.prepare;
  env.DB.prepare = (q) => { if (/INSERT INTO app_handoff_tickets/.test(q)) env.DB._db.exec("UPDATE users SET session_version = session_version + 1"); return prepare(q); };
  const res = await withProvider(good("m1"), () => callback(env, s));
  assert.deepEqual([slot(res, APP_ERROR_SLOT), count(env, "app_handoff_tickets")], ["session_stale", 0], t("117: 자격이 바뀌었는데 번호표가 나갔다"));
  // 유지보수로 바뀐 사이의 교환은 번호표를 안 쓰고 다시 오게 한다.
  env.DB.prepare = prepare;
  const y = await ticket(env);
  const batch = env.DB.batch;
  env.DB.batch = (st) => { env.DB._db.exec("UPDATE write_fence SET epoch = epoch + 1"); return batch(st); };
  assert.equal((await redeem(env, y.rc, y.verifier)).status, 503, t("울타리 불일치가 503 이 아니다"));
  assert.equal(all(env, "SELECT COUNT(*) n FROM app_handoff_tickets WHERE consumed_at IS NOT NULL")[0].n, 0, t("울타리 불일치가 번호표를 썼다"));
}

// ══ 155 · [R-PROV-4] ②. 같은 코드로 제공자를 부르는 콜백은 하나뿐이다(결정31-가) ══
// 가짜 제공자는 같은 코드를 **몇 번이든 통과시킨다** — 네이버가 실제로 그랬다(2026-12-24). 막는 것은 우리 장부다.
{
  const tokens = () => calls.filter((c) => c.url.includes("token")).length;
  const marks = (env) => all(env, "SELECT * FROM consumed_signup_states WHERE state_hash NOT IN (SELECT state_hash FROM consumed_signup_states WHERE expires_at = 1)");
  const seeded = async (extra) => { const env = makeEnv(extra); await mkUser(env, "m1"); env.DB._db.exec("UPDATE consumed_signup_states SET expires_at = 1"); return env; };
  const won = { web: (r) => slot(r, "login")?.startsWith("ok"), app: (r) => !!slot(r, APP_TICKET_SLOT), exchange: (r) => r.status === 200 };
  const lost = { web: (r) => slot(r, "login") === "fail", app: (r) => slot(r, APP_ERROR_SLOT) === "login_failed", exchange: (r) => r.status === 400 };
  for (const [name, guest, o] of [["web", "web", {}], ["app", "app", {}], ["exchange", "web", { provider: "naver", door: "exchange" }]]) {
    const env = await seeded();
    if (name === "exchange") env.DB._db.exec("UPDATE users SET provider = 'naver'");
    const s = await start(env, guest, o), q = "code=one-code-raw-" + name, before = Date.now();
    const rs = await withProvider(good("m1"), () => Promise.all([0, 1].map(() => callback(env, s, { ...o, q }))));
    assert.equal(tokens(), 1, t(`155 동시: ${name} — 같은 코드로 제공자를 ${tokens()}번 불렀다`));
    assert.deepEqual([rs.filter(won[name]).length, rs.filter(lost[name]).length], [1, 1], t(`155 동시: ${name} — 이긴 쪽과 진 쪽이 하나씩이 아니다(${rs.map((r) => r.status + " " + r.headers.get("Location"))})`));
    assert.equal(count(env, "sessions") + count(env, "app_handoff_tickets"), 1, t(`155 동시: ${name} — 출입증이나 번호표가 하나가 아니다`));
    // 쿠키를 남긴 채 다시 내도 제공자를 부르지 않는다.
    const again = await withProvider(good("m1"), () => callback(env, s, { ...o, q }));
    assert.deepEqual([tokens(), lost[name](again), cleared(again)], [0, true, true], t(`155 재시도: ${name} — 이미 쓴 코드로 또 불렀거나 답이 다르다`));
    // 지문 한 줄 — 원문은 없고, 서명된 표(10분)보다 오래 남는다.
    const m = marks(env);
    assert.ok(m.length === 1 && m[0].expires_at > before + 600e3 && !JSON.stringify(m).includes("one-code-raw"), t(`155: ${name} — 코드 지문이 한 줄이 아니거나 원문이 있거나 표보다 먼저 지워진다`));
    // 새 코드면 다시 들어온다 — 막는 것은 코드이지 손님이 아니다.
    assert.ok(won[name](await withProvider(good("m1"), async () => callback(env, await start(env, guest, o), o))), t(`155: ${name} — 새 코드인데 막혔다`));
  }
  { // 다른 회사가 우연히 같은 글자의 코드를 줘도 서로 막지 않는다.
    const env = await seeded(), q = "code=same-letters";
    const k = await withProvider(good("m1"), async () => callback(env, await start(env, "web"), { q }));
    const n2 = await withProvider(good("m1"), async () => callback(env, await start(env, "web", { provider: "naver" }), { q, provider: "naver", door: "exchange" }));
    assert.ok(won.web(k) && tokens() === 1 && (await n2.json()).code === "signup_required", t("155: 다른 회사의 같은 글자 코드를 이미 쓴 것으로 봤다"));
  }
  // 지문을 적은 뒤 회사가 거절하거나 답을 못 해도 손님은 갇히지 않는다 — 그 코드만 끝나고, 새 로그인은 바로 된다.
  for (const [why, answer] of [["거절", () => Response.json({ error: "invalid_grant" }, { status: 400 })], ["무응답", () => { throw new TypeError("net"); }]]) {
    const env = await seeded(), s = await start(env, "web"), q = "code=spent-" + marks(env).length;
    await withProvider(answer, () => callback(env, s, { q }));
    const same = await withProvider(good("m1"), () => callback(env, s, { q }));
    assert.deepEqual([slot(same, "login"), calls.length], ["fail", 0], t(`155 회복: ${why} 뒤 같은 코드로 제공자를 또 불렀다`));
    assert.ok(won.web(await withProvider(good("m1"), async () => callback(env, await start(env, "web")))), t(`155 회복: ${why} 뒤 새 로그인이 막혔다`));
  }
  { // 이 왕복의 것이 아니거나 코드가 없으면 공책에도 안 적는다 — 남이 만든 주소로 공책을 채우지 못한다.
    const env = await seeded(), s = await start(env, "web");
    for (const o of [{ cookie: "shh_t=other" }, { cookie: "" }, { q: "error=access_denied" }, { q: "code=" }])
      await withProvider(good("m1"), () => callback(env, s, o));
    assert.deepEqual([marks(env).length, tokens()], [0, 0], t("155: 제공자를 부르지 않는 콜백이 코드 지문을 적었다"));
  }
  { // 적지 못하면 부르지 않는다 — 장부 고장 · 점검이 끼어든 때 · 지문 열쇠가 없는 배포.
    const env = await seeded();
    env.DB._db.exec("CREATE TRIGGER no_mark BEFORE INSERT ON consumed_signup_states BEGIN SELECT RAISE(ABORT, 'broken'); END");
    const r = await withProvider(good("m1"), async () => callback(env, await start(env, "web")));
    assert.deepEqual([r.status, calls.length, count(env, "sessions")], [500, 0, 0], t("155: 지문을 못 적었는데 제공자를 불렀다"));
    const env2 = await seeded(), s2 = await start(env2, "web");
    const r2 = await withProvider(good("m1"), () => callback({ ...env2, TOMBSTONE_KEY: undefined }, s2));
    assert.deepEqual([slot(r2, "login"), calls.length], ["fail", 0], t("155: 지문 열쇠가 없는 배포가 제공자를 불렀다"));
    const env3 = await seeded(), s3 = await start(env3, "web"), prepare = env3.DB.prepare;
    env3.DB.prepare = (q) => { if (/INSERT INTO consumed_signup_states/.test(q)) env3.DB._db.exec("UPDATE write_fence SET epoch = epoch + 1"); return prepare(q); };
    await withProvider(good("m1"), () => callback(env3, s3));
    assert.deepEqual([calls.length, count(env3, "sessions")], [0, 0], t("155: 점검이 끼어들었는데 제공자를 불렀다"));
  }
}

// ══ 정리 크론 ══════════════════════════════════════════════════════════════
{
  const env = makeEnv();
  const uid = await mkUser(env, "m1");
  const put = (h, x) => env.DB._db.prepare("INSERT INTO app_handoff_tickets (ticket_hash, user_id, verifier_hash, session_version, expires_at) VALUES (?,?,'v',0,?)").run(h, uid, x);
  put("old", Date.now() - 1); put("new", Date.now() + 60e3);
  let job;
  await cleanup.scheduled({}, env, { waitUntil: (p) => { job = p; } });
  await job;
  assert.deepEqual(all(env, "SELECT ticket_hash h FROM app_handoff_tickets").map((r) => r.h), ["new"], t("정리 크론이 지난 번호표만 치우지 않았다"));
}
assert.ok(!isNavPath(APP_RETURN_PATH), t("앱 복귀 문이 최상위 로그인 경로로 잡힌다"));

console.log = realLog;
console.log(`test-app-bridge: ${n}개 확인 — 손님 종류 · 지도 판 · 앱 번호 · 거래 쿠키 · 번호표(한 번 · 1분 · 다섯 묶기 · 경합)`);
