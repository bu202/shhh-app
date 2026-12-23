// **서버가 강제하는 클라이언트 호환성 계약** (2026-08-27 · K3 · 위협 80)
//
// ── 왜 별도 스위트인가 ─────────────────────────────────────────────────
// 이미 설치된 PWA 는 **옛 화면 코드를 계속 돌린다.** 캐시 이름이 세대별로 갈려도 이미 떠 있는
// 탭까지 바꾸지는 못한다. 2026-08-26 에 넣은 `buildMatches()` 는 그 사실을 화면에서 판정하는데,
// **옛 화면에는 그 코드 자체가 없다.** 그러니 「새 클라이언트가 검사하므로 옛 PWA 도 안전하다」는
// 성립하지 않는다 — 판정이 옛 세대에 없기 때문이다.
//
// 그래서 판정을 **서버**로 옮긴다. 계정 API·OAuth 시작·콜백은 지원되는 빌드에서 온 요청만 받고,
// 그 판정은 **인증·제공자 호출·D1/ledger 접근보다 앞**이다.
//
// ⚠️ **빌드 값은 인증이 아니다.** 공격자는 현재 값을 그대로 흉내낼 수 있다(공개 파일에 들어 있다).
//    이 계약이 막는 것은 **호환되지 않는 옛 클라이언트**이지 공격자가 아니다 — 인증·CSRF·
//    readiness·EDGE_GUARD 는 그대로 각자 막는다. 아래 C5 가 그 성질을 잰다.
// ⚠️ **정적 파일·`/health`·`/policies`·서비스워커 갱신 경로는 막지 않는다.** 막으면 옛 PWA 가
//    새 코드를 받을 길이 없어져 **영영 옛 세대에 갇힌다.**
import "./_workers-shim.mjs";
import assert from "node:assert";
import worker, {
  BUILD_HEADER, compatMode, routeTable, createAccountWithPolicy, newSession, makeState,
  ERROR_CODES, withCode, AUTH_FAIL,
} from "../worker/index.js";
import { BUILD_ID } from "../worker/build-id.js";
import { makeD1, makeLedger, asRequest } from "./_d1.mjs";
import fs from "node:fs";
import { createHash } from "node:crypto";
import { extractErrorSites, siteKey } from "./_error-sites.mjs";

// PINNED_CLOCK — 시계를 세운다(test-verifier G15). 이 스위트는 한도를 재지 않지만, 아래 C10 의 기준값
//    열쇠(`상태|문장|칸`)에 상태 숫자가 글자로 들어 있고 진짜 worker 를 부른다 — 그런 스위트는 창이 갈려도
//    결과가 같도록 시계를 세운다는 규칙을 그대로 따른다(면제는 worker 를 직접 부르지 않는 스위트 몫이다).
const PINNED_NOW = Date.UTC(2026, 11, 16, 3, 0, 0);
Date.now = () => PINNED_NOW;

const ORIGIN = "https://app.test";
const KEY32 = Buffer.from(Uint8Array.from({ length: 32 }, (_, i) => i + 11)).toString("base64url");
let n = 0;
const t = (m) => { n++; return m; };

const makeEnv = (extra = {}) => ({
  APP_ORIGIN: ORIGIN, STATE_KEY: "state-key-FIXTURE-1", RL_KEY: "rl-key-FIXTURE-2",
  DEV_RATE_LIMIT: "1",
  SIGNUP_STATE_KEY: KEY32, TOMBSTONE_KEY: "tombstone-key-FIXTURE-3",
  DELETION_KEY: "deletion-key-FIXTURE-4", SESSION_ENVELOPE_KEY: "envelope-key-FIXTURE-5",
  TURNSTILE_SECRET: "ts-secret-FIXTURE-6", TURNSTILE_SITE_KEY: "site",
  KAKAO_ID: "id", KAKAO_SECRET: "s", NAVER_ID: "id", NAVER_SECRET: "s",
  DB: makeD1(), LEDGER: makeLedger(), ...extra,
});
let seq = 0;
const mkUser = async (env) => {
  const sub = "c" + ++seq;
  const uid = await asRequest(env, (fe) => createAccountWithPolicy(fe, "kakao", sub,
    { stateHash: "s-" + sub, stateExp: Date.now() + 600e3, occurredAt: Date.now() }));
  return { uid, token: await asRequest(env, (fe) => newSession(fe, uid)) };
};
const call = (env, path, { method = "GET", token, build = BUILD_ID, body } = {}) => {
  const h = {};
  if (token) h.Cookie = "shh_s=" + token;
  if (build !== null) h[BUILD_HEADER] = build;
  if (method !== "GET") h.Origin = ORIGIN;
  if (body !== undefined) h["Content-Type"] = "application/json";
  return worker.fetch(new Request("https://api.test/api" + path,
    { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) }), env);
};
const dbWrites = (env) =>
  env.DB._db.prepare("SELECT (SELECT COUNT(*) FROM users) + (SELECT COUNT(*) FROM sessions)"
    + " + (SELECT COUNT(*) FROM policy_events) AS n").get().n;
const ledgerWrites = (env) =>
  env.LEDGER._db.prepare("SELECT (SELECT COUNT(*) FROM write_leases)"
    + " + (SELECT COUNT(*) FROM rate_limits) AS n").get().n;

// ══ C1. 계정 라우트는 **빌드 계약 없이는 열리지 않는다** ═══════════════════
{
  const env = makeEnv();
  const A = await mkUser(env);
  const cases = [
    ["헤더 없음", null],
    ["옛 버전", "v10-000000000000"],
    ["빈 문자열", ""],
    ["모양이 틀림", "not-a-build"],
    ["공백만", "   "],
    ["앞뒤에 값이 더 붙음", BUILD_ID + " , x"],
    ["대소문자만 다름", BUILD_ID.toUpperCase()],
    ["아주 긴 값", "v".repeat(5000)],
  ];
  for (const [label, build] of cases) {
    const before = [dbWrites(env), ledgerWrites(env)];
    const res = await call(env, "/book", { token: A.token, build });
    assert.equal(res.status, 426,
      t(`C1: ${label} 인데 ${res.status} 다 — 옛 클라이언트가 계정 API 에 닿는다`));
    const d = await res.json();
    assert.equal(d.updateRequired, true, t(`C1: ${label} 응답에 갱신 필요 표시가 없다`));
    assert.ok(!JSON.stringify(d).includes(A.uid), t(`C1: ${label} 응답에 내부값이 실렸다`));
    // ⛔ **DB 를 만지기 전에 끝난다.** 옛 클라이언트가 자원을 태우지 못한다.
    assert.deepEqual([dbWrites(env), ledgerWrites(env)], before,
      t(`C1: ${label} 인데 DB 를 만졌다 — 판정이 DB 접근보다 뒤다`));
  }
  // 양성 대조 — 맞는 값이면 그대로 열린다.
  assert.equal((await call(env, "/book", { token: A.token })).status, 200,
    t("C1: 현재 빌드인데도 막았다 — 아무도 앱을 못 쓴다"));
}

// ══ C2. 인증이 필요 없는 계정 라우트도 같다 (가입 5 사람 확인 · 로그인 시작) ══════
{
  const env = makeEnv();
  const before = [dbWrites(env), ledgerWrites(env)];
  const su = await call(env, "/signup/human", { method: "POST", build: "v1-old",
    body: { provider: "kakao" } });
  assert.equal(su.status, 426, t(`C2: 옛 빌드의 가입 5 요청이 ${su.status} 다`));
  // 로그인 시작은 **최상위 이동**이라 헤더를 붙일 수 없다 — 계약은 쿼리다.
  const noQ = await worker.fetch(new Request("https://api.test/api/login/kakao?return=" + ORIGIN), env);
  assert.equal(noQ.status, 426, t(`C2: 빌드 없는 로그인 시작이 ${noQ.status} 다 — 제공자로 보낸다`));
  const old = await worker.fetch(
    new Request(`https://api.test/api/login/kakao?return=${ORIGIN}&b=v1-old`), env);
  assert.equal(old.status, 426, t(`C2: 옛 빌드의 로그인 시작이 ${old.status} 다`));
  assert.deepEqual([dbWrites(env), ledgerWrites(env)], before,
    t("C2: 거절하면서 DB 를 만졌다"));
  const ok = await worker.fetch(
    new Request(`https://api.test/api/login/kakao?return=${ORIGIN}&b=${BUILD_ID}`), env);
  assert.equal(ok.status, 302, t(`C2: 현재 빌드의 로그인 시작이 ${ok.status} 다`));
  assert.ok(!(ok.headers.get("Location") || "").includes("b=v1-old"), t("C2: 옛 값이 제공자로 나갔다"));
}

// ══ C3. **정적 화면·상태·정책·서비스워커 갱신 경로는 막지 않는다** ═════════
// 막으면 옛 PWA 가 새 코드를 받을 길이 없어 영영 갇힌다.
{
  const env = makeEnv();
  for (const p of ["/health", "/ready", "/policies"]) {
    const res = await worker.fetch(new Request("https://api.test/api" + p), env);
    assert.notEqual(res.status, 426,
      t(`C3: ${p} 가 426 이다 — 옛 PWA 가 자기가 낡았다는 것조차 알 수 없다`));
  }
  // `/health` 는 옛 클라이언트가 **자기 세대를 확인하는 유일한 창구**다. 빌드를 답해야 한다.
  const h = await (await worker.fetch(new Request("https://api.test/api/health"), env)).json();
  assert.equal(h.build, BUILD_ID, t("C3: /health 가 서버 세대를 안 알려준다"));
}

// ══ C4. 라우트 표 전수 — 계약이 없는 라우트가 하나도 없다 ══════════════════
{
  const rows = routeTable();
  assert.ok(rows.length >= 20, t(`C4: 라우트 표를 못 읽었다 (${rows.length})`));
  const exempt = rows.filter((r) => r.compat === null).map((r) => r.src);
  // 넷째(앱 복귀 문)는 저장소를 안 만지는 고정 안내 화면이다 — 앱이 못 가져간 주소를 사람이 볼 때만 뜬다(설계서 §4-2).
  assert.deepEqual(exempt, ["/^\\/health$/", "/^\\/ready$/", "/^\\/policies$/", "/^\\/app\\/return$/"],
    t(`C4: 계약 면제 라우트가 넷(health·ready·policies·app/return)이 아니다: ${exempt}`));
  for (const r of rows)
    assert.ok(r.compat === null || ["header", "query", "state"].includes(r.compat),
      t(`C4: 모르는 계약 방식이다: ${r.src} → ${r.compat}`));
  // 함수와 표가 같은 말을 하나.
  assert.equal(compatMode("GET", "/book"), "header", t("C4: /book 계약이 헤더가 아니다"));
  assert.equal(compatMode("GET", "/login/kakao"), "query", t("C4: 로그인 시작 계약이 쿼리가 아니다"));
  assert.equal(compatMode("GET", "/cb/kakao"), "state", t("C4: 콜백 계약이 state 가 아니다"));
  assert.equal(compatMode("GET", "/health"), null, t("C4: /health 가 면제가 아니다"));
}

// ══ C5. **빌드 값은 인증이 아니다** ════════════════════════════════════════
// 맞는 값을 그대로 흉내내도 인증·CSRF 는 그대로 막는다.
{
  const env = makeEnv();
  assert.equal((await call(env, "/book")).status, 401,
    t("C5: 빌드만 맞으면 세션 없이 단어장을 준다"));
  assert.equal((await call(env, "/book", { method: "PUT", body: { words: [] } })).status, 401,
    t("C5: 빌드만 맞으면 세션 없이 저장된다"));
  const A = await mkUser(env);
  const res = await worker.fetch(new Request("https://api.test/api/book", {
    method: "PUT", headers: { Cookie: "shh_s=" + A.token, [BUILD_HEADER]: BUILD_ID,
                              Origin: "https://evil.test", "Content-Type": "application/json" },
    body: JSON.stringify({ words: [] }) }), env);
  assert.equal(res.status, 403, t("C5: 빌드가 맞으면 낯선 origin 의 쓰기가 통과한다"));
}

// 이 브라우저가 시작한 왕복이라는 표. 판이 낡았다는 답은 이 결속을 지난 뒤에만 나온다(PWA-4 묶음 5).
const TXN_RAW = "txn-raw";
const TXN_HASH = createHash("sha256").update(TXN_RAW).digest("base64url");

// ══ C6. 콜백은 **state 안의 빌드**를 제공자 호출 앞에서 본다 ════════════════
{
  const env = makeEnv();
  let hits = 0;
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (...a) => { hits++; return realFetch(...a); };
  try {
    // 옛 빌드로 시작한 state 는 만들 수 없다(시작 자체가 426). 그래서 **직접 만든** 옛 state 로
    // 콜백을 두드린다 — 실제로 일어나는 경우다: 시작한 뒤에 새 배포가 나가면 그렇게 된다.
    const { makeState } = await import("../worker/index.js");
    const stale = await makeState(env, { provider: "kakao", txn: TXN_HASH, b: "v1-old" });
    const res = await worker.fetch(new Request(
      `https://api.test/api/cb/kakao?code=abc&state=${encodeURIComponent(stale)}`,
      { headers: { Cookie: "shh_t=" + TXN_RAW } }), env);
    assert.notEqual(res.status, 500, t("C6: 옛 state 콜백이 500 이다"));
    const loc = res.headers.get("Location") || "";
    assert.ok(res.status === 302 ? /#login=(stale|outdated)/.test(loc) : res.status === 426,
      t(`C6: 옛 빌드로 시작한 콜백이 그대로 진행됐다 (${res.status} ${loc})`));
    assert.equal(hits, 0, t(`C6: ★ 제공자 호출이 ${hits}번 나갔다 — code 가 소비된다`));
    assert.equal(dbWrites(env), 0, t("C6: 옛 빌드 콜백이 계정·세션을 만들었다"));
  } finally { globalThis.fetch = realFetch; }
}

// ══ C7. 브라우저가 그 헤더를 실제로 보낼 수 있나 ═══════════════════════════
// 커스텀 헤더 하나가 붙는 순간 **preflight 가 생긴다.** 허용 목록에 없으면 브라우저가
// `OPTIONS` 단계에서 막아, 다른 origin(개발용 localhost)에서는 계정 기능이 통째로 죽는다.
{
  const env = makeEnv({ DEV_ORIGINS: "1" });
  const res = await worker.fetch(new Request("https://api.test/api/book",
    { method: "OPTIONS", headers: { Origin: "http://localhost:8000" } }), env);
  const allow = res.headers.get("Access-Control-Allow-Headers") || "";
  assert.ok(allow.toLowerCase().includes(BUILD_HEADER),
    t(`C7: 허용 헤더 목록에 계약 헤더가 없다 — preflight 에서 막힌다: "${allow}"`));
}

// ══ C9. 안내 화면은 **APP_ORIGIN 을 모를 때도** 쓸 수 있어야 한다 ═════════
// 이 화면의 유일한 쓸모가 링크 하나다. `appOrigin()` 이 `null` 일 때 그 값을 그대로 쓰면
// `null/` 이 박혀 **누를 수는 있는데 아무 데도 안 가는 링크**가 된다.
{
  for (const bad of [{}, { APP_ORIGIN: "not a url" }, { APP_ORIGIN: "https://x.test/" }]) {
    const env = { ...makeEnv(), ...bad };
    if (!("APP_ORIGIN" in bad)) delete env.APP_ORIGIN;
    const res = await worker.fetch(new Request("https://api.test/api/login/kakao?b=old"), env);
    const html = await res.text();
    assert.equal(res.status, 426, t(`C9: ${JSON.stringify(bad)} 에서 상태가 ${res.status} 다`));
    assert.doesNotMatch(html, /"null\/?"|>null</,
      t(`C9: ★ ${JSON.stringify(bad)} 에서 화면에 null 이 박혔다`));
    assert.match(html, /<a[^>]+href="[^"]*\/"/,
      t(`C9: ★ ${JSON.stringify(bad)} 에서 누를 수 있는 링크가 사라졌다`));
  }
}

// ══ C8. 옛 설치형 PWA 가 **읽을 수 있는 화면** ═════════════════════════════
// 426 을 상태코드로만 돌려주면 top-level navigation 에서는 브라우저가 그 본문을 그대로
// 그린다 — 옛 클라이언트에는 그것을 해석할 코드가 없다. 사용자가 보는 것은 회색 화면에
// 적힌 영문 오류이거나, 콜백에서는 **아무 설명도 없는 `#login=outdated` 조각**이다.
// 그래서 이 두 자리는 **Worker 가 직접 만든 자립형 한국어 HTML** 을 준다.
//
// ⚠️ 자립형이란: 새 JS·CSS·서비스워커·외부 자원을 **하나도** 불러오지 않는다는 뜻이다.
//    옛 PWA 는 그것들을 못 받거나 옛 판을 캐시에서 꺼낸다.
{
  const env = makeEnv();
  const pages = [];
  for (const provider of ["naver", "kakao"]) {
    // ── a. 로그인 시작(top-level navigation)
    const res = await worker.fetch(new Request(
      `https://api.test/api/login/${provider}?b=old-build`,
      { headers: { Accept: "text/html,application/xhtml+xml" } }), env);
    assert.equal(res.status, 426, t(`C8-a(${provider}): 상태가 426 이 아니다 (${res.status})`));
    assert.match(res.headers.get("Content-Type") || "", /^text\/html; ?charset=utf-8$/i,
      t(`C8-a(${provider}): ★ 옛 클라이언트에게 HTML 이 아닌 것을 줬다`
        + ` (${res.headers.get("Content-Type")})`));
    assert.match(res.headers.get("Cache-Control") || "", /no-store/,
      t(`C8-a(${provider}): 안내 화면이 캐시될 수 있다`));
    pages.push(await res.text());
  }

  // ── b. 콜백 세대 불일치도 같은 화면이다(옛 판은 조각을 못 읽는다)
  {
    const st = await makeState(env, { provider: "kakao", nonce: "n", txn: TXN_HASH, b: "old-build" });
    const realFetch = globalThis.fetch;
    let hits = 0;
    globalThis.fetch = async () => { hits++; return new Response("{}"); };
    try {
      const res = await worker.fetch(new Request(
        `https://api.test/api/cb/kakao?code=zzz&state=${encodeURIComponent(st)}`,
        { headers: { Accept: "text/html", Cookie: "shh_t=" + TXN_RAW } }), env);
      assert.equal(res.status, 426,
        t(`C8-b: ★ 콜백 불일치가 옛 조각 redirect 로 끝났다 (${res.status} `
          + `${res.headers.get("Location") || ""})`));
      assert.match(res.headers.get("Content-Type") || "", /text\/html/,
        t("C8-b: ★ 콜백 불일치가 HTML 안내를 안 준다"));
      assert.equal(hits, 0, t(`C8-b: 안내 화면을 주면서 제공자를 ${hits}번 불렀다`));
      pages.push(await res.text());
    } finally { globalThis.fetch = realFetch; }
  }

  // ── c. 화면이 실제로 쓸모가 있나 — 자립·한국어·최신 앱으로 가는 길
  for (const [i, html] of pages.entries()) {
    const w = t(`C8-c[${i}]`);
    assert.match(html, /<html[^>]*lang="ko"/, w + ": lang=ko 가 없다");
    assert.match(html, /<meta[^>]+name="viewport"/, w + ": viewport 가 없다 — 390px 에서 깨진다");
    assert.ok(/오래된|최신|업데이트/.test(html), w + ": ★ 한국어 설명이 없다");
    // ⚠️ **주소가 글자로 있는 것과 「누를 수 있는 것」은 다르다**(돌연변이 M127 이 처음에
    //    살아남았다 — 링크를 지워도 본문에 주소가 남아 있어 통과했다).
    assert.match(html, new RegExp(`<a[^>]+href="${ORIGIN}/?"`),
      w + ": ★ 최신 앱으로 갈 수 있는 링크가 없다");
    assert.ok(html.includes(ORIGIN), w + ": ★ 최신 앱으로 가는 주소가 없다");
    // 자립: 바깥 자원을 부르지 않는다.
    assert.doesNotMatch(html, /<script/i, w + ": ★ 스크립트를 넣었다 — 옛 PWA 에서 안 돈다");
    assert.doesNotMatch(html, /<link[^>]+stylesheet/i, w + ": ★ 바깥 CSS 를 불렀다");
    assert.doesNotMatch(html, /<img|<iframe/i, w + ": ★ 바깥 자원을 불렀다");
    assert.doesNotMatch(html, /http-equiv="refresh"/i, w + ": ★ 자동 새로고침을 넣었다 — 고리가 된다");
    // 민감값 0건.
    assert.doesNotMatch(html, /zzz|code=|state=|shh_s|shh_t/, w + ": ★ OAuth 값이 화면에 실렸다");
  }
}

// ── C10. 실패 답의 기계용 이름표 (2026-12-11 · PWA-4 묶음 3 · 설계서 §6-3 · 명세 126~128 · 140) ──
// 실패 답은 `{ error, code }` 다. 앱은 `code` 만 보고, 웹 화면은 `error` 문장을 그대로 띄운다.
// ⛔ **손으로 센 목록을 원본으로 삼지 않는다**([R-ERR-10]) — 실패 답 자리를 소스에서 기계로 뽑고
//    (`scripts/_error-sites.mjs`), 이름표 값은 설계 표에서 기계로 뽑아 대조한다.
// ⚠️ 「한 이름표는 한 뜻」(명세 127)은 뜻을 기계가 판정할 수 없어 여기서 재지 않는다 — 한 문장에
//    이름표가 둘 붙지 않는다는 것만 표의 모양(문장이 열쇠)으로 보장된다.
{
  const src = fs.readFileSync(new URL("../worker/index.js", import.meta.url), "utf8");
  const design = fs.readFileSync(new URL("../docs/PWA3_SHARED_API_DESIGN.md", import.meta.url), "utf8")
    .split("\n");
  const base = JSON.parse(fs.readFileSync(
    new URL("./fixtures/error-sites-baseline.json", import.meta.url), "utf8")).sites;
  const now = extractErrorSites(src);

  // ── 설계 표에서 이름표 · 문장 · 「말해도 되나」를 뽑는다(R-ERR-4 가 정한 원본 자리) ──
  const sec = (head) => {
    const a = design.findIndex((l) => l.startsWith(head));
    assert.ok(a >= 0, t(`C10: 설계서에서 「${head}」 절을 못 찾았다 — 검사기가 낡았다`));
    const lvl = head.match(/^#+/)[0].length;
    const b = design.findIndex((l, i) => i > a && /^#+ /.test(l) && l.match(/^#+/)[0].length <= lvl);
    return design.slice(a, b < 0 ? undefined : b);
  };
  const cells = (l) => l.trim().replace(/^\||\|$/g, "").split("|").map((c) => c.trim());
  const rows = [];   // { label, sentence?, say? }
  for (const part of [sec("### 6-3."), sec("#### ㄴ. §6 — 이름표"), sec("### 29-1.")]) {
    for (let i = 0; i + 1 < part.length; i++) {
      if (!part[i].startsWith("|") || !/^\|\s*-/.test(part[i + 1])) continue;
      const h = cells(part[i]);
      const li = h.findIndex((c) => c.includes("이름표"));
      if (li < 0) continue;
      const si = h.findIndex((c) => c.includes("사람에게 보이는 문장"));
      const yi = h.findIndex((c) => c.includes("말해도 되나"));
      for (let j = i + 2; j < part.length && part[j].startsWith("|"); j++) {
        const c = cells(part[j]);
        const lab = (c[li] || "").match(/`([a-z_]+)`/);
        if (!lab) continue;
        rows.push({ label: lab[1], sentence: si >= 0 ? c[si] : undefined,
          say: yi >= 0 ? (/×/.test(c[yi]) ? "×" : /○/.test(c[yi]) ? "○" : undefined) : undefined });
      }
    }
  }
  const labels = new Set(rows.map((r) => r.label));
  assert.ok(labels.size >= 40, t(`C10: 설계 표에서 이름표를 ${labels.size}개밖에 못 뽑았다 — 검사기가 낡았다`));
  const secret = new Set(rows.filter((r) => r.say === "×").map((r) => r.label));
  assert.ok(secret.has("not_actionable") && secret.has("internal"),
    t("C10: 설계 표의 「말해도 되나 ×」를 못 읽었다 — 검사기가 낡았다"));

  // a. 이름표는 소문자와 밑줄뿐이고(126c) 전부 설계 표에 있다(126e).
  const literalCodes = [...src.matchAll(/\bcode: "([^"]*)"/g)].map((m) => m[1]);
  for (const c of [...Object.values(ERROR_CODES), ...literalCodes]) {
    assert.match(c, /^[a-z_]+$/, t(`C10: 이름표 「${c}」가 소문자 · 밑줄 모양이 아니다`));
    assert.ok(labels.has(c), t(`C10: 이름표 「${c}」가 설계 표에 없다 — 지어낸 이름표다`));
  }
  // b. 설계 표가 문장과 이름표를 짝지어 둔 줄은 그 짝 그대로다(문장이 같으면 이름표도 같다).
  //    ⚠️ 콜백 쪽 426 의 문장 하나는 설계 표에 없다 — 같은 뜻(오래된 판)이라 같은 이름표다.
  const NOT_IN_DESIGN = new Set(["앱이 오래된 판이에요. 새로고침하거나 앱을 다시 열어 주세요"]);
  for (const [sen, code] of Object.entries(ERROR_CODES)) {
    const hit = rows.filter((r) => r.sentence === sen);
    if (NOT_IN_DESIGN.has(sen)) { assert.equal(hit.length, 0, t(`C10: 「${sen}」가 이제 설계 표에 있다 — 예외를 지운다`)); continue; }
    assert.ok(hit.length > 0, t(`C10: 문장 「${sen}」가 설계 표에 없다`));
    for (const r of hit) assert.equal(code, r.label, t(`C10: 「${sen}」의 이름표가 설계 표(${r.label})와 다르다: ${code}`));
  }

  // c. 실패 답 자리마다 이름표가 붙는다(126) — 문장을 직접 적은 자리는 표에 있어야 하고,
  //    문장을 변수로 넘기는 자리는 아는 둘뿐이어야 한다(새 간접 자리가 생기면 여기서 멈춘다).
  const indirect = [];
  for (const s of now) {
    const lit = s.error.match(/^"([^"]*)"$/);
    if (!lit) { indirect.push(s.error); continue; }
    if (s.keys.includes("code")) continue;
    assert.ok(ERROR_CODES[lit[1]], t(`C10: 실패 답 「${lit[1]}」(${s.status})에 이름표가 없다`));
  }
  assert.deepEqual(indirect.sort(), ["f.m", "msg"], t(`C10: 모르는 간접 실패 답 자리가 있다: ${indirect}`));
  for (const [k, f] of Object.entries(AUTH_FAIL))
    assert.ok(ERROR_CODES[f.m], t(`C10: 콜백 실패 「${k}」에 이름표가 없다`));

  // d. 기준값과 비교해 바뀐 것은 예상한 것뿐이다(126b · 126d) — 문장 · 숫자 · 칸은 그대로이고,
  //    바뀌는 것은 친구 세 자리(설계서 §14-0)와 직접 이름표를 적은 콜백 정지 답 하나다.
  const count = (list) => list.reduce((m, s) => m.set(siteKey(s), (m.get(siteKey(s)) || 0) + 1), new Map());
  const want = count(base);
  const take = (k) => { assert.ok(want.get(k) > 0, t(`C10: 기준값에 없는 예상 변경 「${k}」 — 기준값이 낡았다`)); want.set(k, want.get(k) - 1); };
  take('403|"친구가 아니에요"|error'); take('400|"받은 요청이 아니에요"|error'); take('404|"친구가 아니에요"|error');
  take('403|"처리정지 중인 계정이에요"|error,suspended');
  // 세 자리는 한 함수(`notActionable`)를 부르므로 답을 만드는 자리는 하나다 — 세 갈래가 그 한
  //    자리를 지나는지는 아래 g 가 실제 요청으로 잰다.
  want.set('404|"그 요청은 처리할 수 없어요"|error', 1);
  want.set('403|"처리정지 중인 계정이에요"|code,error,suspended', 1);
  // 가입 6 본인확인 창구(2026-12-16 · PWA-4 조각 ② · 설계서 §6-3 ㄴ · §12-2 ㄴ)가 새로 낸 답 자리 여덟.
  //    옛 답의 문장 · 숫자 · 칸은 그대로다 — 늘어난 자리만 적는다.
  const add = (k) => want.set(k, (want.get(k) || 0) + 1);
  for (const k of ['403|"허용되지 않은 요청이에요"|error', '503|"회원가입이 아직 준비되지 않았어요"|error',
    '503|"본인확인이 아직 준비되지 않았어요"|error', '409|"이미 처리된 가입 요청이에요. 다시 시작해 주세요"|error',
    '429|"본인확인을 너무 자주 시도하셨어요. 잠시 뒤에 다시 시도해 주세요"|error',
    '400|"본인확인이 끝나지 않았어요. 다시 시도해 주세요"|error', '409|"이미 가입돼 있어요. 로그인해 주세요"|error',
    '403|"만 14세 미만은 가입하실 수 없어요"|error']) add(k);
  // 조각 ③(2026-12-16 · 결정20-가): 옛 가입 시작 창구를 지워 그 답 자리가 사라지고, 가입 5 사람 확인 창구가
  //    같은 문장의 답 자리를 새로 낸다. 남은 답의 문장 · 숫자 · 칸은 그대로다 — 자리 수만 바뀐다.
  const drop = (k) => { assert.ok(want.get(k) > 0, t(`C10: 지운 자리 「${k}」가 기준값에 없다`)); want.set(k, want.get(k) - 1); };
  for (const k of ['405|"안 되는 요청이에요"|error', '400|"그런 로그인 방식이 없어요"|error',
    '503|"회원가입이 아직 준비되지 않았어요"|error', '503|"회원가입이 아직 준비되지 않았어요"|error',
    '400|"필수 항목을 확인해 주세요"|error,needed', '409|"약관이 새로 바뀌었어요. 앱을 새로고침해 주세요"|error,policyStale,pv',
    '400|"허용되지 않은 주소예요"|error', '403|"허용되지 않은 요청이에요"|error',
    '400|"사람 확인이 필요해요. 다시 시도해 주세요"|error,humanCheck']) drop(k);
  for (const k of ['403|"허용되지 않은 요청이에요"|error', '503|"회원가입이 아직 준비되지 않았어요"|error',
    '409|"이미 처리된 가입 요청이에요. 다시 시작해 주세요"|error',
    '400|"사람 확인이 필요해요. 다시 시도해 주세요"|error,humanCheck']) add(k);
  // Codex 검토(2026-12-16): 사람 확인 창구가 쪽지의 제공자 설정을 회사 호출 전에 다시 본다 — 같은 문장의 자리 하나.
  add('503|"회원가입이 아직 준비되지 않았어요"|error');
  // 조각 ④ 커밋 1(결정25-가): 가입 7 약관 창구가 낸 답 자리. 문장 · 숫자 · 칸은 옛 답 그대로다.
  for (const k of ['403|"허용되지 않은 요청이에요"|error', '503|"회원가입이 아직 준비되지 않았어요"|error',
    '503|"회원가입이 아직 준비되지 않았어요"|error', '409|"이미 처리된 가입 요청이에요. 다시 시작해 주세요"|error',
    '400|"필수 항목을 확인해 주세요"|error,needed', '409|"약관이 새로 바뀌었어요. 다시 가입해 주세요"|error']) add(k);
  // 조각 ④ 커밋 2(결정24-가 · 26-가): 가입 8 회원증 창구가 낸 답 자리. 문장 · 숫자 · 칸은 옛 답 그대로다.
  for (const k of ['403|"허용되지 않은 요청이에요"|error', '503|"회원가입이 아직 준비되지 않았어요"|error',
    '503|"회원가입이 아직 준비되지 않았어요"|error', '409|"이미 처리된 가입 요청이에요. 다시 시작해 주세요"|error',
    '409|"이미 가입돼 있어요. 로그인해 주세요"|error', '409|"약관이 새로 바뀌었어요. 다시 가입해 주세요"|error']) add(k);
  // 묶음 5(앱 다리 · 2026-12-23): 두 칸을 다 적은 요청의 거절과 번호표 창구가 낸 답 자리. 옛 답은 그대로다.
  for (const k of ['400|"형식이 올바르지 않아요"|error', '400|"형식이 올바르지 않아요"|error',
    '403|"허용되지 않은 요청이에요"|error', '503|"로그인이 아직 준비되지 않았어요"|error',
    '401|"로그인이 완료되지 않았어요. 다시 로그인해 주세요"|error']) add(k);
  // 묶음 6(2026-12-23): 나가는 중의 답 자리 둘(탈퇴 · 재개). 재개가 한 묶음이 되어([R-RES-1]) 그 409 갈래는 없다.
  add('503|"탈퇴가 아직 끝나지 않았어요"|error'); add('503|"탈퇴가 아직 끝나지 않았어요"|error');
  drop('409|"로그인 상태가 바뀌었어요. 다시 로그인해 주세요"|error,raced');
  // 별명 창구([R-NICK-1]): 새 문의 답 자리 셋과, 단어장 저장이 별명 칸을 거절하는 자리 하나.
  for (const k of ['409|"다른 계정으로 로그인돼 있어요. 앱을 새로고침해 주세요"|accountChanged,error', '400|"형식이 올바르지 않아요"|error',
    '400|"형식이 올바르지 않아요"|error', '400|"그 별명은 쓸 수 없어요. 다른 별명을 골라 주세요"|error']) add(k);
  // 가입 5 가 「회사가 답하지 않음」을 거절과 갈라 낸다([R-HUM-1] ④ · 2026-12-23) — 새 자리 하나.
  add('502|"사람 확인을 잠시 사용할 수 없어요. 잠시 뒤 다시 시도해 주세요"|error');
  const got = count(now);
  const diff = [...new Set([...want.keys(), ...got.keys()])]
    .filter((k) => (want.get(k) || 0) !== (got.get(k) || 0)).map((k) => `${k} 기준 ${want.get(k) || 0} · 지금 ${got.get(k) || 0}`);
  assert.deepEqual(diff, [], t(`C10: 실패 답이 기준값과 다르다 — 문장 · 숫자 · 칸을 바꿨다:\n  ${diff.join("\n  ")}`));

  // e. 이름표를 붙이는 한 자리는 칸 하나만 더한다(126d) — 값은 그대로, 직접 적은 값이 이긴다.
  const sample = { error: "다른 기기에서 먼저 저장했어요", conflict: true, master: 1 };
  assert.deepEqual(withCode(sample), { ...sample, code: "version_conflict" }, t("C10: 이름표 말고 칸 · 값이 바뀌었다"));
  assert.deepEqual(withCode({ ok: true }), { ok: true }, t("C10: 성공 답에 이름표를 붙였다"));
  assert.equal(withCode({ error: "처리정지 중인 계정이에요", code: "suspended_resume" }).code, "suspended_resume",
    t("C10: 자리에서 직접 적은 이름표를 표가 덮었다"));

  // f. 「말해도 되나 ×」인 답에는 자세한 이유가 없다(128) — 문장 · 이름표 말고 칸이 없다.
  for (const s of now) {
    const lit = s.error.match(/^"([^"]*)"$/);
    const code = lit && ERROR_CODES[lit[1]];
    if (code && secret.has(code))
      assert.deepEqual(s.keys.filter((k) => k !== "code"), ["error"], t(`C10: × 이름표 「${code}」 답에 칸이 더 실렸다: ${s.keys}`));
  }
  for (const [k, f] of Object.entries(AUTH_FAIL))
    if (secret.has(ERROR_CODES[f.m])) assert.ok(!f.extra, t(`C10: × 콜백 실패 「${k}」에 칸이 더 실렸다`));

  // g. 실제로 나가는 답에 실린다 — 로그인 없음 · 옛 판 · 친구 세 자리.
  const env = makeEnv();
  const noAuth = await (await call(env, "/book")).json();
  assert.deepEqual(noAuth, { error: "로그인이 필요해요", code: "auth_required" }, t(`C10: 로그인 없는 답이 ${JSON.stringify(noAuth)} 다`));
  const old = await call(env, "/book", { build: "v1-old" });
  const od = await old.json();
  assert.equal(od.code, "client_outdated", t(`C10: 옛 판 답의 이름표가 ${od.code} 다`));
  assert.deepEqual(Object.keys(od).sort(), ["build", "code", "error", "updateRequired"], t("C10: 옛 판 답의 칸이 바뀌었다"));

  const A = await mkUser(env), B = await mkUser(env);
  const logs = [];
  const orig = console.log;
  console.log = (...a) => { if (a[0] === "[friends] not_actionable") logs.push(a[1]); else orig(...a); };
  let three;
  try {
    three = [
      await call(env, "/friends/" + B.uid + "/book", { token: A.token }),
      await call(env, "/friends/" + B.uid, { method: "PUT", token: A.token }),
      await call(env, "/friends/" + B.uid, { method: "DELETE", token: A.token }),
    ];
  } finally { console.log = orig; }
  const texts = await Promise.all(three.map((r) => r.text()));
  for (const r of three) assert.equal(r.status, 404, t(`C10: 친구 쪽 「안 되는 요청」이 ${r.status} 다 — 세 숫자가 같아야 한다`));
  assert.deepEqual(JSON.parse(texts[0]), { error: "그 요청은 처리할 수 없어요", code: "not_actionable" },
    t(`C10: 합친 답이 설계 계약과 다르다: ${texts[0]}`));
  assert.ok(texts.every((x) => x === texts[0]), t("C10: ★ 친구 세 자리의 답이 글자까지 같지 않다 — 그 차이가 누출이다"));
  assert.deepEqual(logs, ["not_friend", "request_not_found", "not_friend"], t(`C10: 진짜 이유가 기록에 갈라 남지 않았다: ${logs}`));
  // 그 옛 문장 · 옛 이름표를 견주는 화면 자리가 0 이다(140b).
  for (const f of fs.readdirSync(new URL("../js/", import.meta.url)).filter((x) => x.endsWith(".js"))) {
    const js = fs.readFileSync(new URL("../js/" + f, import.meta.url), "utf8");
    assert.doesNotMatch(js, /친구가 아니에요|받은 요청이 아니에요|not_friend|request_not_found/,
      t(`C10: js/${f} 가 옛 친구 문장 · 옛 이름표를 본다`));
  }
}

console.log(`test-compat: ${n}개 통과 — 계정 API·가입·로그인 시작·콜백의 빌드 계약 · `
  + `DB 접근 앞에서 거절 · 정적/상태/정책은 열림 · 라우트 표 전수 · 빌드는 인증이 아니다 · `
  + `실패 답의 기계용 이름표 · 친구 쪽 한 답`);
