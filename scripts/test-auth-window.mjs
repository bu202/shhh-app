// 두 로그인 창구의 기준값 표. `node scripts/test-auth-window.mjs`
//
// PWA4 묶음 5 ⑤-0(계획 §14). 묶음 5 가 창구 응답을 처음 바꾸기 **전에** 지금 응답을 칸마다 적어 둔다 —
// 판정 15가지(실패 10 · 판이 오래됨 · 정지 · 첫 가입 쪽지 · 성공 · 세션 경합)와 성공의 다른 모양 하나 ×
// 경로 두 개(/cb · /exchange) × 제공자 두 곳.
// 칸: 상태 코드 · 응답 종류(JSON · 화면 · 이동) · 이동 주소 · JSON 본문 · 화면 제목과 실패 문구 · 쿠키 전체(값만 가림) ·
// 쿠키를 뺀 헤더 전부.
// 바꾸는 묶음은 이 표의 **바뀐 칸만** 고친다 — 고치지 않은 칸이 달라지면 여기서 실패한다.
// ⚠️ 판정을 만드는 쪽(finishAuth)은 재지 않는다 — 그건 기존 스위트(가입 · 호환성 · 경합 …)의 몫이고,
//    설계서 시험 155(손님 종류별 응답)를 대신하지도 않는다. 여기는 「판정 이름 → 응답」 옮기기만 잰다.
import "./_workers-shim.mjs";
import assert from "node:assert";
import { authWindowReply, AUTH_FAIL, AUTH_KINDS, AUTH_RESULT_FIELDS, AUTH_RESULT_PENDING,
  createAccountWithPolicy, stateTombstone } from "../worker/index.js";
import { BUILD_ID } from "../worker/build-id.js";
import { makeD1, makeLedger, asRequest } from "./_d1.mjs";

const KEY32 = Buffer.from(Uint8Array.from({ length: 32 }, (_, i) => i + 7)).toString("base64url");
const env = {
  APP_ORIGIN: "https://app.test", STATE_KEY: "k", RL_KEY: "k", DEV_RATE_LIMIT: "1",
  SIGNUP_STATE_KEY: KEY32, TOMBSTONE_KEY: "k", DELETION_KEY: "k", SESSION_ENVELOPE_KEY: "k",
  DB: makeD1(), LEDGER: makeLedger(),
};
const th = await stateTombstone(env, "auth-window");
await asRequest(env, (fe) => createAccountWithPolicy(fe, "kakao", "kko-w",
  { stateHash: th, stateExp: Date.now() + 600e3, occurredAt: Date.now() }));
const user = env.DB._db.prepare("SELECT id, session_version gen FROM users").get();

const BACK = "https://app.test/";
const result = (kind, over = {}) => {
  const r = { kind, uid: null, gen: null, back: BACK, nonce: null, signedUp: null, resumeTicket: null, nextSeal: null, ...over };
  // 약속한 칸과 같은지 먼저 본다 — 칸이 늘면 이 표도 손봐야 한다는 신호다.
  assert.deepEqual(Object.keys(r).sort(), AUTH_RESULT_FIELDS.filter((k) => !Object.hasOwn(AUTH_RESULT_PENDING, k)).sort(),
    "결과 칸이 AUTH_RESULT_FIELDS 와 다르다 — 기준값 표의 입력을 다시 맞춘다");
  return r;
};
const CASES = {
  ...Object.fromEntries(Object.keys(AUTH_FAIL).map((k) => [k, () => result(k)])),
  outdated: () => result("outdated"),
  suspended: () => result("suspended", { resumeTicket: "RT" }),
  signup_note: () => result("signup_note", { nextSeal: "NS" }),
  ready: () => result("ready", { uid: user.id, gen: user.gen, nonce: "N1", signedUp: false }),
  raced: () => result("ready", { uid: user.id, gen: user.gen + 1, nonce: "N1", signedUp: false }),
  // 성공의 다른 모양 — 새 가입 표시와 주소에 실을 때 인코딩이 필요한 확인용 값(Codex 검토 13 · 사소).
  ready_new: () => result("ready", { uid: user.id, gen: user.gen, nonce: "a b&c=d", signedUp: true }),
};
assert.deepEqual(Object.keys(CASES).filter((k) => k !== "raced" && k !== "ready_new").sort(), [...AUTH_KINDS].sort(),
  "판정 종류가 늘거나 줄었다 — 기준값 표에 그 줄을 더하거나 뺀다");

// 쿠키는 **값만** 가린다(세션 토큰은 매번 새로 만든다) — 이름 · 속성(HttpOnly · Secure · SameSite · Path ·
// Max-Age)과 그 순서는 글자 그대로 남긴다. 속성 하나가 빠져도 여기서 실패한다(Codex 검토 13 · 중요).
const cookieShape = (c) => c.replace(/^([^=;]+)=([^;]*)/, (_, name, val) => `${name}=${val ? "<값>" : ""}`);
async function shot(path, kind) {
  const url = new URL("https://api.test" + path);
  const log = console.log; console.log = () => {};
  let res;
  // 세션 발급 질의의 {FENCE} 는 요청 한 건의 울타리 안에서만 풀린다(진짜 요청 경로와 같다).
  try { res = await asRequest(env, (fe) => authWindowReply(fe, new Request(url), url, path, path.split("/")[2], CASES[kind]())); }
  finally { console.log = log; }
  const ct = res.headers.get("Content-Type") || "";
  // 쿠키를 뺀 헤더 전부(Content-Type 전체 값 · 캐시 · 보안 헤더 · Location …)를 이름순으로 남긴다.
  const headers = [...res.headers].filter(([k]) => k !== "set-cookie").sort(([a], [b]) => a.localeCompare(b))
    .map(([k, v]) => `${k}: ${v}`);
  const row = { s: res.status, type: res.headers.get("Location") ? "이동" : ct.includes("json") ? "JSON" : ct.includes("html") ? "화면" : ct };
  if (row.type === "이동") row.loc = res.headers.get("Location");
  if (row.type === "JSON") {
    row.body = await res.json();
    // 빌드마다 바뀌는 값은 이름으로 적는다 — 칸이 있다는 사실과 값이 이 빌드의 것이라는 사실만 잰다.
    if ("build" in row.body) row.body.build = row.body.build === BUILD_ID ? "<BUILD_ID>" : row.body.build;
  }
  if (row.type === "화면") {
    const text = await res.text();
    row.title = (text.match(/<title>(.*?)<\/title>/) || [])[1];
    // 실패 안내 화면은 제목이 같아서 본문이 그 판정의 문구를 띄우는지도 본다.
    if (AUTH_FAIL[kind]) row.says = text.includes(AUTH_FAIL[kind].m);
  }
  if (row.type === "이동") { const text = await res.text(); if (text) row.text = text; }
  row.cookies = res.headers.getSetCookie().map(cookieShape);
  row.headers = headers;
  return row;
}

// 경로 × 제공자 네 조합. 지금 운영에서 쓰는 것은 /cb/kakao 와 /exchange/naver 이지만, 응답은 **경로**가
// 가르고(최상위 이동인가) 제공자 이름은 주소의 `via=` 에만 들어간다 — 그 둘이 섞이지 않는지까지 고정한다.
const WINDOWS = ["/cb/kakao", "/cb/naver", "/exchange/naver", "/exchange/kakao"];
const got = {};
for (const k of Object.keys(CASES)) for (const w of WINDOWS) got[`${k} ${w}`] = await shot(w, k);
if (process.argv.includes("--print")) { console.log(JSON.stringify(got, null, 1)); process.exit(0); }

const BASELINE = {
  "state_invalid /cb/kakao": {"s": 400, "type": "화면", "title": "로그인을 마치지 못했어요 · shhh!", "says": true, "cookies": ["shh_t=; HttpOnly; Secure; SameSite=Lax; Path=/api; Max-Age=0"], "headers": ["cache-control: no-store", "content-security-policy: default-src 'none'; style-src 'unsafe-inline'; img-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'", "content-type: text/html; charset=utf-8", "referrer-policy: no-referrer", "x-content-type-options: nosniff"]},
  "state_invalid /cb/naver": {"s": 400, "type": "화면", "title": "로그인을 마치지 못했어요 · shhh!", "says": true, "cookies": ["shh_t=; HttpOnly; Secure; SameSite=Lax; Path=/api; Max-Age=0"], "headers": ["cache-control: no-store", "content-security-policy: default-src 'none'; style-src 'unsafe-inline'; img-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'", "content-type: text/html; charset=utf-8", "referrer-policy: no-referrer", "x-content-type-options: nosniff"]},
  "state_invalid /exchange/naver": {"s": 400, "type": "JSON", "body": {"error": "로그인 요청이 만료됐어요. 다시 눌러 주세요.", "code": "login_state_expired"}, "cookies": ["shh_t=; HttpOnly; Secure; SameSite=Lax; Path=/api; Max-Age=0"], "headers": ["cache-control: private, no-store", "content-type: application/json; charset=utf-8", "vary: Origin", "x-content-type-options: nosniff"]},
  "state_invalid /exchange/kakao": {"s": 400, "type": "JSON", "body": {"error": "로그인 요청이 만료됐어요. 다시 눌러 주세요.", "code": "login_state_expired"}, "cookies": ["shh_t=; HttpOnly; Secure; SameSite=Lax; Path=/api; Max-Age=0"], "headers": ["cache-control: private, no-store", "content-type: application/json; charset=utf-8", "vary: Origin", "x-content-type-options: nosniff"]},
  "back_not_allowed /cb/kakao": {"s": 400, "type": "화면", "title": "로그인을 마치지 못했어요 · shhh!", "says": true, "cookies": ["shh_t=; HttpOnly; Secure; SameSite=Lax; Path=/api; Max-Age=0"], "headers": ["cache-control: no-store", "content-security-policy: default-src 'none'; style-src 'unsafe-inline'; img-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'", "content-type: text/html; charset=utf-8", "referrer-policy: no-referrer", "x-content-type-options: nosniff"]},
  "back_not_allowed /cb/naver": {"s": 400, "type": "화면", "title": "로그인을 마치지 못했어요 · shhh!", "says": true, "cookies": ["shh_t=; HttpOnly; Secure; SameSite=Lax; Path=/api; Max-Age=0"], "headers": ["cache-control: no-store", "content-security-policy: default-src 'none'; style-src 'unsafe-inline'; img-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'", "content-type: text/html; charset=utf-8", "referrer-policy: no-referrer", "x-content-type-options: nosniff"]},
  "back_not_allowed /exchange/naver": {"s": 400, "type": "JSON", "body": {"error": "허용되지 않은 주소예요", "code": "origin_forbidden"}, "cookies": ["shh_t=; HttpOnly; Secure; SameSite=Lax; Path=/api; Max-Age=0"], "headers": ["cache-control: private, no-store", "content-type: application/json; charset=utf-8", "vary: Origin", "x-content-type-options: nosniff"]},
  "back_not_allowed /exchange/kakao": {"s": 400, "type": "JSON", "body": {"error": "허용되지 않은 주소예요", "code": "origin_forbidden"}, "cookies": ["shh_t=; HttpOnly; Secure; SameSite=Lax; Path=/api; Max-Age=0"], "headers": ["cache-control: private, no-store", "content-type: application/json; charset=utf-8", "vary: Origin", "x-content-type-options: nosniff"]},
  "unbound /cb/kakao": {"s": 400, "type": "화면", "title": "로그인을 마치지 못했어요 · shhh!", "says": true, "cookies": ["shh_t=; HttpOnly; Secure; SameSite=Lax; Path=/api; Max-Age=0"], "headers": ["cache-control: no-store", "content-security-policy: default-src 'none'; style-src 'unsafe-inline'; img-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'", "content-type: text/html; charset=utf-8", "referrer-policy: no-referrer", "x-content-type-options: nosniff"]},
  "unbound /cb/naver": {"s": 400, "type": "화면", "title": "로그인을 마치지 못했어요 · shhh!", "says": true, "cookies": ["shh_t=; HttpOnly; Secure; SameSite=Lax; Path=/api; Max-Age=0"], "headers": ["cache-control: no-store", "content-security-policy: default-src 'none'; style-src 'unsafe-inline'; img-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'", "content-type: text/html; charset=utf-8", "referrer-policy: no-referrer", "x-content-type-options: nosniff"]},
  "unbound /exchange/naver": {"s": 400, "type": "JSON", "body": {"error": "이 기기에서 시작한 로그인이 아니에요. 앱에서 다시 로그인해 주세요.", "code": "login_device_mismatch"}, "cookies": ["shh_t=; HttpOnly; Secure; SameSite=Lax; Path=/api; Max-Age=0"], "headers": ["cache-control: private, no-store", "content-type: application/json; charset=utf-8", "vary: Origin", "x-content-type-options: nosniff"]},
  "unbound /exchange/kakao": {"s": 400, "type": "JSON", "body": {"error": "이 기기에서 시작한 로그인이 아니에요. 앱에서 다시 로그인해 주세요.", "code": "login_device_mismatch"}, "cookies": ["shh_t=; HttpOnly; Secure; SameSite=Lax; Path=/api; Max-Age=0"], "headers": ["cache-control: private, no-store", "content-type: application/json; charset=utf-8", "vary: Origin", "x-content-type-options: nosniff"]},
  "provider_unready /cb/kakao": {"s": 302, "type": "이동", "loc": "https://app.test/#login=fail", "cookies": ["shh_t=; HttpOnly; Secure; SameSite=Lax; Path=/api; Max-Age=0"], "headers": ["cache-control: private, no-store", "location: https://app.test/#login=fail", "vary: Origin", "x-content-type-options: nosniff"]},
  "provider_unready /cb/naver": {"s": 302, "type": "이동", "loc": "https://app.test/#login=fail", "cookies": ["shh_t=; HttpOnly; Secure; SameSite=Lax; Path=/api; Max-Age=0"], "headers": ["cache-control: private, no-store", "location: https://app.test/#login=fail", "vary: Origin", "x-content-type-options: nosniff"]},
  "provider_unready /exchange/naver": {"s": 503, "type": "JSON", "body": {"error": "로그인이 아직 준비되지 않았어요", "code": "login_disabled"}, "cookies": ["shh_t=; HttpOnly; Secure; SameSite=Lax; Path=/api; Max-Age=0"], "headers": ["cache-control: private, no-store", "content-type: application/json; charset=utf-8", "vary: Origin", "x-content-type-options: nosniff"]},
  "provider_unready /exchange/kakao": {"s": 503, "type": "JSON", "body": {"error": "로그인이 아직 준비되지 않았어요", "code": "login_disabled"}, "cookies": ["shh_t=; HttpOnly; Secure; SameSite=Lax; Path=/api; Max-Age=0"], "headers": ["cache-control: private, no-store", "content-type: application/json; charset=utf-8", "vary: Origin", "x-content-type-options: nosniff"]},
  "login_unready /cb/kakao": {"s": 302, "type": "이동", "loc": "https://app.test/#login=fail", "cookies": ["shh_t=; HttpOnly; Secure; SameSite=Lax; Path=/api; Max-Age=0"], "headers": ["cache-control: private, no-store", "location: https://app.test/#login=fail", "vary: Origin", "x-content-type-options: nosniff"]},
  "login_unready /cb/naver": {"s": 302, "type": "이동", "loc": "https://app.test/#login=fail", "cookies": ["shh_t=; HttpOnly; Secure; SameSite=Lax; Path=/api; Max-Age=0"], "headers": ["cache-control: private, no-store", "location: https://app.test/#login=fail", "vary: Origin", "x-content-type-options: nosniff"]},
  "login_unready /exchange/naver": {"s": 503, "type": "JSON", "body": {"error": "로그인이 아직 준비되지 않았어요", "code": "login_disabled"}, "cookies": ["shh_t=; HttpOnly; Secure; SameSite=Lax; Path=/api; Max-Age=0"], "headers": ["cache-control: private, no-store", "content-type: application/json; charset=utf-8", "vary: Origin", "x-content-type-options: nosniff"]},
  "login_unready /exchange/kakao": {"s": 503, "type": "JSON", "body": {"error": "로그인이 아직 준비되지 않았어요", "code": "login_disabled"}, "cookies": ["shh_t=; HttpOnly; Secure; SameSite=Lax; Path=/api; Max-Age=0"], "headers": ["cache-control: private, no-store", "content-type: application/json; charset=utf-8", "vary: Origin", "x-content-type-options: nosniff"]},
  "denied /cb/kakao": {"s": 302, "type": "이동", "loc": "https://app.test/#login=denied", "cookies": ["shh_t=; HttpOnly; Secure; SameSite=Lax; Path=/api; Max-Age=0"], "headers": ["cache-control: private, no-store", "location: https://app.test/#login=denied", "vary: Origin", "x-content-type-options: nosniff"]},
  "denied /cb/naver": {"s": 302, "type": "이동", "loc": "https://app.test/#login=denied", "cookies": ["shh_t=; HttpOnly; Secure; SameSite=Lax; Path=/api; Max-Age=0"], "headers": ["cache-control: private, no-store", "location: https://app.test/#login=denied", "vary: Origin", "x-content-type-options: nosniff"]},
  "denied /exchange/naver": {"s": 400, "type": "JSON", "body": {"error": "취소됐어요", "code": "login_canceled"}, "cookies": ["shh_t=; HttpOnly; Secure; SameSite=Lax; Path=/api; Max-Age=0"], "headers": ["cache-control: private, no-store", "content-type: application/json; charset=utf-8", "vary: Origin", "x-content-type-options: nosniff"]},
  "denied /exchange/kakao": {"s": 400, "type": "JSON", "body": {"error": "취소됐어요", "code": "login_canceled"}, "cookies": ["shh_t=; HttpOnly; Secure; SameSite=Lax; Path=/api; Max-Age=0"], "headers": ["cache-control: private, no-store", "content-type: application/json; charset=utf-8", "vary: Origin", "x-content-type-options: nosniff"]},
  "provider_failed /cb/kakao": {"s": 302, "type": "이동", "loc": "https://app.test/#login=fail", "cookies": ["shh_t=; HttpOnly; Secure; SameSite=Lax; Path=/api; Max-Age=0"], "headers": ["cache-control: private, no-store", "location: https://app.test/#login=fail", "vary: Origin", "x-content-type-options: nosniff"]},
  "provider_failed /cb/naver": {"s": 302, "type": "이동", "loc": "https://app.test/#login=fail", "cookies": ["shh_t=; HttpOnly; Secure; SameSite=Lax; Path=/api; Max-Age=0"], "headers": ["cache-control: private, no-store", "location: https://app.test/#login=fail", "vary: Origin", "x-content-type-options: nosniff"]},
  "provider_failed /exchange/naver": {"s": 502, "type": "JSON", "body": {"error": "로그인에 실패했어요", "code": "login_failed"}, "cookies": ["shh_t=; HttpOnly; Secure; SameSite=Lax; Path=/api; Max-Age=0"], "headers": ["cache-control: private, no-store", "content-type: application/json; charset=utf-8", "vary: Origin", "x-content-type-options: nosniff"]},
  "provider_failed /exchange/kakao": {"s": 502, "type": "JSON", "body": {"error": "로그인에 실패했어요", "code": "login_failed"}, "cookies": ["shh_t=; HttpOnly; Secure; SameSite=Lax; Path=/api; Max-Age=0"], "headers": ["cache-control: private, no-store", "content-type: application/json; charset=utf-8", "vary: Origin", "x-content-type-options: nosniff"]},
  "resume_unready /cb/kakao": {"s": 302, "type": "이동", "loc": "https://app.test/#login=fail", "cookies": ["shh_t=; HttpOnly; Secure; SameSite=Lax; Path=/api; Max-Age=0"], "headers": ["cache-control: private, no-store", "location: https://app.test/#login=fail", "vary: Origin", "x-content-type-options: nosniff"]},
  "resume_unready /cb/naver": {"s": 302, "type": "이동", "loc": "https://app.test/#login=fail", "cookies": ["shh_t=; HttpOnly; Secure; SameSite=Lax; Path=/api; Max-Age=0"], "headers": ["cache-control: private, no-store", "location: https://app.test/#login=fail", "vary: Origin", "x-content-type-options: nosniff"]},
  "resume_unready /exchange/naver": {"s": 503, "type": "JSON", "body": {"error": "지금은 로그인할 수 없어요", "code": "login_unavailable"}, "cookies": ["shh_t=; HttpOnly; Secure; SameSite=Lax; Path=/api; Max-Age=0"], "headers": ["cache-control: private, no-store", "content-type: application/json; charset=utf-8", "vary: Origin", "x-content-type-options: nosniff"]},
  "resume_unready /exchange/kakao": {"s": 503, "type": "JSON", "body": {"error": "지금은 로그인할 수 없어요", "code": "login_unavailable"}, "cookies": ["shh_t=; HttpOnly; Secure; SameSite=Lax; Path=/api; Max-Age=0"], "headers": ["cache-control: private, no-store", "content-type: application/json; charset=utf-8", "vary: Origin", "x-content-type-options: nosniff"]},
  "signup_required /cb/kakao": {"s": 302, "type": "이동", "loc": "https://app.test/#login=signup_required", "cookies": ["shh_t=; HttpOnly; Secure; SameSite=Lax; Path=/api; Max-Age=0"], "headers": ["cache-control: private, no-store", "location: https://app.test/#login=signup_required", "vary: Origin", "x-content-type-options: nosniff"]},
  "signup_required /cb/naver": {"s": 302, "type": "이동", "loc": "https://app.test/#login=signup_required", "cookies": ["shh_t=; HttpOnly; Secure; SameSite=Lax; Path=/api; Max-Age=0"], "headers": ["cache-control: private, no-store", "location: https://app.test/#login=signup_required", "vary: Origin", "x-content-type-options: nosniff"]},
  "signup_required /exchange/naver": {"s": 404, "type": "JSON", "body": {"error": "아직 가입하지 않으셨어요", "signupRequired": true, "code": "signup_required"}, "cookies": [], "headers": ["cache-control: private, no-store", "content-type: application/json; charset=utf-8", "vary: Origin", "x-content-type-options: nosniff"]},
  "signup_required /exchange/kakao": {"s": 404, "type": "JSON", "body": {"error": "아직 가입하지 않으셨어요", "signupRequired": true, "code": "signup_required"}, "cookies": [], "headers": ["cache-control: private, no-store", "content-type: application/json; charset=utf-8", "vary: Origin", "x-content-type-options: nosniff"]},
  "signup_failed /cb/kakao": {"s": 302, "type": "이동", "loc": "https://app.test/#login=fail", "cookies": ["shh_t=; HttpOnly; Secure; SameSite=Lax; Path=/api; Max-Age=0"], "headers": ["cache-control: private, no-store", "location: https://app.test/#login=fail", "vary: Origin", "x-content-type-options: nosniff"]},
  "signup_failed /cb/naver": {"s": 302, "type": "이동", "loc": "https://app.test/#login=fail", "cookies": ["shh_t=; HttpOnly; Secure; SameSite=Lax; Path=/api; Max-Age=0"], "headers": ["cache-control: private, no-store", "location: https://app.test/#login=fail", "vary: Origin", "x-content-type-options: nosniff"]},
  "signup_failed /exchange/naver": {"s": 500, "type": "JSON", "body": {"error": "가입에 실패했어요", "code": "signup_failed"}, "cookies": ["shh_t=; HttpOnly; Secure; SameSite=Lax; Path=/api; Max-Age=0"], "headers": ["cache-control: private, no-store", "content-type: application/json; charset=utf-8", "vary: Origin", "x-content-type-options: nosniff"]},
  "signup_failed /exchange/kakao": {"s": 500, "type": "JSON", "body": {"error": "가입에 실패했어요", "code": "signup_failed"}, "cookies": ["shh_t=; HttpOnly; Secure; SameSite=Lax; Path=/api; Max-Age=0"], "headers": ["cache-control: private, no-store", "content-type: application/json; charset=utf-8", "vary: Origin", "x-content-type-options: nosniff"]},
  "outdated /cb/kakao": {"s": 426, "type": "화면", "title": "앱이 오래된 판이에요 · shhh!", "cookies": [], "headers": ["cache-control: no-store", "content-security-policy: default-src 'none'; style-src 'unsafe-inline'; img-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'", "content-type: text/html; charset=utf-8", "referrer-policy: no-referrer", "x-content-type-options: nosniff"]},
  "outdated /cb/naver": {"s": 426, "type": "화면", "title": "앱이 오래된 판이에요 · shhh!", "cookies": [], "headers": ["cache-control: no-store", "content-security-policy: default-src 'none'; style-src 'unsafe-inline'; img-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'", "content-type: text/html; charset=utf-8", "referrer-policy: no-referrer", "x-content-type-options: nosniff"]},
  "outdated /exchange/naver": {"s": 426, "type": "JSON", "body": {"error": "앱이 오래된 판이에요. 새로고침한 뒤 다시 시도해 주세요", "updateRequired": true, "build": "<BUILD_ID>", "code": "client_outdated"}, "cookies": [], "headers": ["cache-control: private, no-store", "content-type: application/json; charset=utf-8", "vary: Origin", "x-content-type-options: nosniff"]},
  "outdated /exchange/kakao": {"s": 426, "type": "JSON", "body": {"error": "앱이 오래된 판이에요. 새로고침한 뒤 다시 시도해 주세요", "updateRequired": true, "build": "<BUILD_ID>", "code": "client_outdated"}, "cookies": [], "headers": ["cache-control: private, no-store", "content-type: application/json; charset=utf-8", "vary: Origin", "x-content-type-options: nosniff"]},
  "suspended /cb/kakao": {"s": 302, "type": "이동", "loc": "https://app.test/#login=suspended", "cookies": ["shh_rz=<값>; HttpOnly; Secure; SameSite=Lax; Path=/api; Max-Age=600", "shh_t=; HttpOnly; Secure; SameSite=Lax; Path=/api; Max-Age=0"], "headers": ["cache-control: private, no-store", "location: https://app.test/#login=suspended", "vary: Origin", "x-content-type-options: nosniff"]},
  "suspended /cb/naver": {"s": 302, "type": "이동", "loc": "https://app.test/#login=suspended", "cookies": ["shh_rz=<값>; HttpOnly; Secure; SameSite=Lax; Path=/api; Max-Age=600", "shh_t=; HttpOnly; Secure; SameSite=Lax; Path=/api; Max-Age=0"], "headers": ["cache-control: private, no-store", "location: https://app.test/#login=suspended", "vary: Origin", "x-content-type-options: nosniff"]},
  "suspended /exchange/naver": {"s": 403, "type": "JSON", "body": {"error": "처리정지 중인 계정이에요", "code": "suspended_resume", "suspended": true}, "cookies": ["shh_rz=<값>; HttpOnly; Secure; SameSite=Lax; Path=/api; Max-Age=600", "shh_t=; HttpOnly; Secure; SameSite=Lax; Path=/api; Max-Age=0"], "headers": ["cache-control: private, no-store", "content-type: application/json; charset=utf-8", "vary: Origin", "x-content-type-options: nosniff"]},
  "suspended /exchange/kakao": {"s": 403, "type": "JSON", "body": {"error": "처리정지 중인 계정이에요", "code": "suspended_resume", "suspended": true}, "cookies": ["shh_rz=<값>; HttpOnly; Secure; SameSite=Lax; Path=/api; Max-Age=600", "shh_t=; HttpOnly; Secure; SameSite=Lax; Path=/api; Max-Age=0"], "headers": ["cache-control: private, no-store", "content-type: application/json; charset=utf-8", "vary: Origin", "x-content-type-options: nosniff"]},
  "signup_note /cb/kakao": {"s": 302, "type": "이동", "loc": "https://app.test/#login=signup", "cookies": ["shh_g=<값>; HttpOnly; Secure; SameSite=Lax; Path=/api; Max-Age=600", "shh_t=; HttpOnly; Secure; SameSite=Lax; Path=/api; Max-Age=0"], "headers": ["cache-control: private, no-store", "location: https://app.test/#login=signup", "vary: Origin", "x-content-type-options: nosniff"]},
  "signup_note /cb/naver": {"s": 302, "type": "이동", "loc": "https://app.test/#login=signup", "cookies": ["shh_g=<값>; HttpOnly; Secure; SameSite=Lax; Path=/api; Max-Age=600", "shh_t=; HttpOnly; Secure; SameSite=Lax; Path=/api; Max-Age=0"], "headers": ["cache-control: private, no-store", "location: https://app.test/#login=signup", "vary: Origin", "x-content-type-options: nosniff"]},
  "signup_note /exchange/naver": {"s": 200, "type": "JSON", "body": {"ok": true, "signup": true}, "cookies": ["shh_g=<값>; HttpOnly; Secure; SameSite=Lax; Path=/api; Max-Age=600", "shh_t=; HttpOnly; Secure; SameSite=Lax; Path=/api; Max-Age=0"], "headers": ["cache-control: private, no-store", "content-type: application/json; charset=utf-8", "vary: Origin", "x-content-type-options: nosniff"]},
  "signup_note /exchange/kakao": {"s": 200, "type": "JSON", "body": {"ok": true, "signup": true}, "cookies": ["shh_g=<값>; HttpOnly; Secure; SameSite=Lax; Path=/api; Max-Age=600", "shh_t=; HttpOnly; Secure; SameSite=Lax; Path=/api; Max-Age=0"], "headers": ["cache-control: private, no-store", "content-type: application/json; charset=utf-8", "vary: Origin", "x-content-type-options: nosniff"]},
  "ready /cb/kakao": {"s": 302, "type": "이동", "loc": "https://app.test/#login=ok&via=kakao&n=N1", "cookies": ["shh_s=<값>; HttpOnly; Secure; SameSite=Lax; Path=/api; Max-Age=7776000", "shh_t=; HttpOnly; Secure; SameSite=Lax; Path=/api; Max-Age=0"], "headers": ["cache-control: private, no-store", "location: https://app.test/#login=ok&via=kakao&n=N1", "vary: Origin", "x-content-type-options: nosniff"]},
  "ready /cb/naver": {"s": 302, "type": "이동", "loc": "https://app.test/#login=ok&via=naver&n=N1", "cookies": ["shh_s=<값>; HttpOnly; Secure; SameSite=Lax; Path=/api; Max-Age=7776000", "shh_t=; HttpOnly; Secure; SameSite=Lax; Path=/api; Max-Age=0"], "headers": ["cache-control: private, no-store", "location: https://app.test/#login=ok&via=naver&n=N1", "vary: Origin", "x-content-type-options: nosniff"]},
  "ready /exchange/naver": {"s": 200, "type": "JSON", "body": {"ok": true, "n": "N1", "signedUp": false}, "cookies": ["shh_s=<값>; HttpOnly; Secure; SameSite=Lax; Path=/api; Max-Age=7776000", "shh_t=; HttpOnly; Secure; SameSite=Lax; Path=/api; Max-Age=0"], "headers": ["cache-control: private, no-store", "content-type: application/json; charset=utf-8", "vary: Origin", "x-content-type-options: nosniff"]},
  "ready /exchange/kakao": {"s": 200, "type": "JSON", "body": {"ok": true, "n": "N1", "signedUp": false}, "cookies": ["shh_s=<값>; HttpOnly; Secure; SameSite=Lax; Path=/api; Max-Age=7776000", "shh_t=; HttpOnly; Secure; SameSite=Lax; Path=/api; Max-Age=0"], "headers": ["cache-control: private, no-store", "content-type: application/json; charset=utf-8", "vary: Origin", "x-content-type-options: nosniff"]},
  "raced /cb/kakao": {"s": 302, "type": "이동", "loc": "https://app.test/#login=fail", "cookies": ["shh_t=; HttpOnly; Secure; SameSite=Lax; Path=/api; Max-Age=0"], "headers": ["cache-control: private, no-store", "location: https://app.test/#login=fail", "vary: Origin", "x-content-type-options: nosniff"]},
  "raced /cb/naver": {"s": 302, "type": "이동", "loc": "https://app.test/#login=fail", "cookies": ["shh_t=; HttpOnly; Secure; SameSite=Lax; Path=/api; Max-Age=0"], "headers": ["cache-control: private, no-store", "location: https://app.test/#login=fail", "vary: Origin", "x-content-type-options: nosniff"]},
  "raced /exchange/naver": {"s": 409, "type": "JSON", "body": {"error": "로그인 상태가 바뀌었어요. 다시 로그인해 주세요", "raced": true, "code": "session_stale"}, "cookies": [], "headers": ["cache-control: private, no-store", "content-type: application/json; charset=utf-8", "vary: Origin", "x-content-type-options: nosniff"]},
  "raced /exchange/kakao": {"s": 409, "type": "JSON", "body": {"error": "로그인 상태가 바뀌었어요. 다시 로그인해 주세요", "raced": true, "code": "session_stale"}, "cookies": [], "headers": ["cache-control: private, no-store", "content-type: application/json; charset=utf-8", "vary: Origin", "x-content-type-options: nosniff"]},
  "ready_new /cb/kakao": {"s": 302, "type": "이동", "loc": "https://app.test/#login=ok&via=kakao&n=a%20b%26c%3Dd&new=1", "cookies": ["shh_s=<값>; HttpOnly; Secure; SameSite=Lax; Path=/api; Max-Age=7776000", "shh_t=; HttpOnly; Secure; SameSite=Lax; Path=/api; Max-Age=0"], "headers": ["cache-control: private, no-store", "location: https://app.test/#login=ok&via=kakao&n=a%20b%26c%3Dd&new=1", "vary: Origin", "x-content-type-options: nosniff"]},
  "ready_new /cb/naver": {"s": 302, "type": "이동", "loc": "https://app.test/#login=ok&via=naver&n=a%20b%26c%3Dd&new=1", "cookies": ["shh_s=<값>; HttpOnly; Secure; SameSite=Lax; Path=/api; Max-Age=7776000", "shh_t=; HttpOnly; Secure; SameSite=Lax; Path=/api; Max-Age=0"], "headers": ["cache-control: private, no-store", "location: https://app.test/#login=ok&via=naver&n=a%20b%26c%3Dd&new=1", "vary: Origin", "x-content-type-options: nosniff"]},
  "ready_new /exchange/naver": {"s": 200, "type": "JSON", "body": {"ok": true, "n": "a b&c=d", "signedUp": true}, "cookies": ["shh_s=<값>; HttpOnly; Secure; SameSite=Lax; Path=/api; Max-Age=7776000", "shh_t=; HttpOnly; Secure; SameSite=Lax; Path=/api; Max-Age=0"], "headers": ["cache-control: private, no-store", "content-type: application/json; charset=utf-8", "vary: Origin", "x-content-type-options: nosniff"]},
  "ready_new /exchange/kakao": {"s": 200, "type": "JSON", "body": {"ok": true, "n": "a b&c=d", "signedUp": true}, "cookies": ["shh_s=<값>; HttpOnly; Secure; SameSite=Lax; Path=/api; Max-Age=7776000", "shh_t=; HttpOnly; Secure; SameSite=Lax; Path=/api; Max-Age=0"], "headers": ["cache-control: private, no-store", "content-type: application/json; charset=utf-8", "vary: Origin", "x-content-type-options: nosniff"]},
};
let n = 0;
for (const key of Object.keys(BASELINE)) { assert.deepEqual(got[key], BASELINE[key], `기준값 표 [${key}] 가 바뀌었다`); n++; }
assert.deepEqual(Object.keys(got).sort(), Object.keys(BASELINE).sort(), "기준값 표에 없는 칸이 생겼거나 빠졌다");
console.log(`test-auth-window: 판정 ${Object.keys(CASES).length} × 창구 ${WINDOWS.length} = ${n}칸 기준값과 같다(헤더 · 쿠키 속성 포함)`);
