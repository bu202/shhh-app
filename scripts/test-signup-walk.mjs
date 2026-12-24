// 가입 처음부터 끝까지 — 로그인 시작 → 제공자 → 관문 4 ~ 8 → 로그아웃 → 다시 로그인. `node scripts/test-signup-walk.mjs`
//
// 비유: 창구 다섯을 따로 검사한 뒤, 손님 한 명이 첫 문부터 출구까지 실제로 걸어 본다.
// 관문마다의 거절은 test-signup-gate45 · idv · gate78 이 잰다. 여기서는 **창구끼리 이어지는지**만 본다 —
// 쪽지를 시험이 직접 찍지 않고, 앞 창구가 준 쿠키만 다음 창구에 낸다(브라우저의 쿠키 통과 같은 일).
//
// T91 넓히기: 본인확인 회사와 제공자가 이름 · 전화번호 · CI 까지 얹어 줘도 두 장부 · 응답 · 기록 어디에도 남지 않는다.
//
// ⚠️ 구글은 **이 시험 안에서만** 목록에 더한다(회의 17 · 계획서 §15 ㉤). 여는 것이 아니다 — 닫혀 있는지는 T90 이 잰다.
import "./_workers-shim.mjs";
import "./_build-contract.mjs";
import assert from "node:assert";
import { createHash } from "node:crypto";
import worker, { ENABLED_PROVIDERS } from "../worker/index.js";
import { GATE6, NOTE_GROWTH, guestHash } from "../worker/note.js";
import { POLICY_BUNDLE } from "../worker/policies.js";
import { makeD1, makeLedger } from "./_d1.mjs";

let n = 0;
const t = (m) => { n++; return m; };
const ORIGIN = "https://app.test", VERIFY = "https://idv.test/verify", SECRET = "PTOK-provider-access-key";
const k32 = (s) => createHash("sha256").update(s).digest("base64url");
const env = {
  APP_ORIGIN: ORIGIN, STATE_KEY: "k", RL_KEY: "k", DEV_RATE_LIMIT: "1", TOMBSTONE_KEY: "k", DELETION_KEY: "k", SESSION_ENVELOPE_KEY: "k",
  SIGNUP_STATE_KEY: k32("a"), SIGNUP_NOTE_KEY: k32("b"), PROVIDER_TOKEN_KEY: k32("c"), BIRTHDATE_KEY: k32("d"), IDV_SUBJECT_KEY: "k",
  TURNSTILE_SECRET: "s", TURNSTILE_SITE_KEY: "0x", KAKAO_ID: "id", KAKAO_SECRET: "s", NAVER_ID: "id", NAVER_SECRET: "s", GOOGLE_ID: "id", GOOGLE_SECRET: "s",
  DB: makeD1(), LEDGER: makeLedger(),
};
assert.deepEqual(ENABLED_PROVIDERS, ["kakao", "naver"], t("초기 개방 목록이 둘이 아니다"));
ENABLED_PROVIDERS.push("google");
Object.assign(GATE6, { idvShort: { windowMs: 60_000, max: 100 }, idvDaily: { max: 1000 }, idvVerifyUrl: VERIFY, noteMax: 8192 });

// 살찐 답 — 달라고 하지 않은 것까지 얹어 준다. 회사가 답을 늘려도 우리가 안 받는지 잰다.
const FAT = { name: "홍길동", phone: "010-1234-5678", ci: "CI-raw-value-88", gender: "female-xx", email: "leak@example.com" };
const heard = [];                                   // 응답 머리글 · 본문과 서버 기록을 전부 모은다
for (const k of ["log", "warn", "error"]) { const real = console[k]; console[k] = (...a) => { heard.push(a.map(String).join(" ")); if (k === "log") real(...a); }; }
let who = "", TOKEN_LEN = 0;
const asked = [];
let tickets = 0; const ticket = () => "ticket-" + ++tickets;   // 사람 확인 표는 한 번만 쓴다
globalThis.fetch = async (url) => {
  const u = String(url); asked.push(u);
  if (u.includes("challenges.cloudflare.com")) return Response.json({ success: true, action: "signup", hostname: "app.test" });
  if (u === VERIFY) return Response.json({ success: true, di: "DI-" + who, birthdate: "19990101", ...FAT });
  if (u.includes("token")) return Response.json({ access_token: SECRET + "x".repeat(TOKEN_LEN), id_token: JSON.stringify(FAT) });
  return Response.json({ id: who, sub: who, response: { id: who, ...FAT }, ...FAT });
};

const G = "guest-walk-secret";
let ips = 0;
// 브라우저 하나. 손님마다 주소가 달라야 횟수 제한에 먼저 걸리지 않는다. 받은 쿠키만 다음 요청에 싣고, 지우라면 지운다.
const browser = () => {
  const jar = new Map(), ip = `198.51.100.${++ips}`;
  return { jar, async go(path, { method = "GET", body, headers = {} } = {}) {
    const res = await worker.fetch(new Request(ORIGIN + "/api" + path, { method,
      headers: { ...(method === "GET" ? {} : { Origin: ORIGIN, "Content-Type": "application/json", "X-Shh-Guest": G }), ...headers, "CF-Connecting-IP": ip,
        Cookie: [...jar].map(([k, v]) => `${k}=${v}`).join("; ") },
      body: body && JSON.stringify(body) }), env);
    heard.push([...res.headers].join(" ") + " " + await res.clone().text());
    for (const c of res.headers.getSetCookie()) {
      const [, k, v] = c.match(/^([^=]+)=([^;]*)/);
      if (/Max-Age=0/.test(c)) jar.delete(k); else jar.set(k, v);
    }
    return res;
  } };
};
let codes = 0;   // 로그인마다 새 코드다([R-PROV-4] ②)
// 로그인 시작 → 제공자가 돌려보냄. 네이버만 화면이 code 를 받아 교환 창구로 넘긴다.
async function login(b, provider) {
  const s = await b.go(`/login/${provider}?n=N1&g=${encodeURIComponent(await guestHash(G))}`);
  assert.equal(s.status, 302, t(`${provider}: 로그인 시작이 ${s.status} 다`));
  const state = encodeURIComponent(new URL(s.headers.get("Location")).searchParams.get("state"));
  return b.go(`/${provider === "naver" ? "exchange" : "cb"}/${provider}?code=c${++codes}&state=${state}`);
}
const users = () => env.DB._db.prepare("SELECT * FROM users ORDER BY created_at").all();

for (const provider of ENABLED_PROVIDERS) {
  who = "sub-" + provider;
  const b = browser();
  const first = await login(b, provider);
  assert.ok(b.jar.has("shh_g") && !b.jar.has("shh_s") && !b.jar.has("shh_t"), t(`${provider}: 처음 온 사람이 가입 쿠키만 든 상태가 아니다(${[...b.jar.keys()]}) ${first.status}`));
  assert.equal(users().filter((u) => u.provider === provider).length, 0, t(`${provider}: 관문 전에 계정이 생겼다`));
  const seen = new Set([b.jar.get("shh_g")]);
  for (const [door, body] of [["human", { turnstile: ticket() }], ["idv", { idv: "x" }], ["terms", { terms: true, age14: true, pv: POLICY_BUNDLE.pv }]]) {
    const r = await b.go("/signup/" + door, { method: "POST", body: { provider, ...body } });
    assert.equal(r.status, 204, t(`${provider}: 관문 ${door} 이 ${r.status} 다 ${await r.text()}`));
    seen.add(b.jar.get("shh_g"));
  }
  assert.equal(seen.size, 4, t(`${provider}: 관문을 지나도 쪽지가 안 바뀌었다`));
  const sizes = [...seen].map((x) => x.length);
  assert.ok(Math.max(...sizes) - sizes[0] <= NOTE_GROWTH && sizes[3] > sizes[0], t(`${provider}: 쪽지가 남겨 둔 자리보다 많이 자란다(${sizes})`));
  assert.equal(users().filter((u) => u.provider === provider).length, 0, t(`${provider}: 마지막 관문 전에 계정이 생겼다`));
  const done = await b.go("/signup/finish", { method: "POST", body: { provider } });
  assert.ok(done.ok, t(`${provider}: 마지막 관문이 ${done.status} 다`));
  assert.deepEqual([...b.jar.keys()], ["shh_s"], t(`${provider}: 가입이 끝난 뒤 출입증만 남지 않았다`));
  const mine = users().filter((u) => u.provider === provider);
  assert.deepEqual(mine.map((u) => u.provider_subject), [who], t(`${provider}: 계정이 하나가 아니거나 회원번호가 다르다`));
  const me = await (await b.go("/book")).json();
  assert.equal(me.me, mine[0].id, t(`${provider}: 가입한 사람의 출입증이 아니다`));

  // 로그아웃 → 같은 제공자로 다시 오면 가입이 아니라 로그인이다.
  assert.equal((await b.go("/session", { method: "DELETE" })).status, 200, t(`${provider}: 로그아웃이 안 된다`));
  assert.equal((await b.go("/book")).status, 401, t(`${provider}: 로그아웃했는데 출입증이 통한다`));
  await login(b, provider);
  assert.deepEqual([...b.jar.keys()], ["shh_s"], t(`${provider}: 다시 온 회원이 로그인되지 않았다`));
  assert.equal((await (await b.go("/book")).json()).me, mine[0].id, t(`${provider}: 다시 온 회원이 다른 계정이 됐다`));
}
assert.equal(users().length, 3, t("계정이 셋이 아니다"));
// [R-ST-3] 로그인이냐 가입이냐는 **그 문의 회원번호가 우리에게 있나** 하나로 갈린다 — 다른 문에서 온 같은 번호는 처음 온 사람이다.
{
  who = "sub-kakao";
  const b = browser();
  await login(b, "naver");
  assert.deepEqual([b.jar.has("shh_g"), b.jar.has("shh_s"), users().length], [true, false, 3], t("다른 제공자의 같은 번호를 우리 회원으로 읽었다"));
}
// [R-ACC-2] 탈퇴한 사람은 곧바로 다시 가입할 수 있고 새 회원이다 — 같은 제공자 · 같은 본인확인이 아무 데도 안 걸린다.
{
  const b = browser(), old = users().find((u) => u.provider === "kakao");
  await login(b, "kakao");
  assert.equal((await b.go("/me", { method: "DELETE" })).status, 200, t("탈퇴가 안 된다"));
  await login(b, "kakao");
  assert.ok(b.jar.has("shh_g") && !b.jar.has("shh_s"), t("탈퇴한 사람을 알아봤다"));
  for (const [door, body] of [["human", { turnstile: ticket() }], ["idv", { idv: "x" }], ["terms", { terms: true, age14: true, pv: POLICY_BUNDLE.pv }], ["finish", {}]])
    assert.ok((await b.go("/signup/" + door, { method: "POST", body: { provider: "kakao", ...body } })).ok, t(`탈퇴한 사람의 재가입이 ${door} 에서 막혔다`));
  const now = users().find((u) => u.provider === "kakao");
  assert.ok(users().length === 3 && now.id !== old.id && now.idv_subject_hmac === old.idv_subject_hmac, t("다시 가입한 사람이 옛 회원이거나 본인확인이 다르다 — 위가 헛돈다"));
  assert.deepEqual(await (await b.go("/book")).json().then((x) => x.me), now.id, t("다시 가입한 사람의 출입증이 아니다"));
}
// 표 이름을 적지 않고 두 장부의 모든 표를 읽는다 — 새 표가 생겨도 이 검사가 저절로 넓어진다.
const stored = JSON.stringify([env.DB._db, env.LEDGER._db].map((db) => db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").all()
  .map(({ name }) => db.prepare(`SELECT * FROM "${name}"`).all())));
assert.ok(stored.includes("sub-google") && heard.length > 30, t("장부나 응답을 실제로 읽지 않았다 — 아래가 헛돈다"));
for (const raw of [SECRET, "DI-sub-", "19990101", "1999-01-01", ...Object.values(FAT)]) {
  assert.ok(!stored.includes(raw), t(`T91: 「${raw}」 원문이 장부에 남았다`));
  assert.ok(!heard.some((h) => h.includes(raw)), t(`T91: 「${raw}」 원문이 응답이나 기록에 나갔다`));
}
assert.ok(asked.some((u) => u.includes("oauth2.googleapis.com/token")) && asked.some((u) => u.includes("openidconnect.googleapis.com")), t("구글 창구를 실제로 거치지 않았다"));
// 상한에 걸리는 손님은 **첫 관문에서** 걸린다 — 돈 드는 본인확인을 마친 뒤에 넘치면 그 시도가 소진된다.
{
  who = "sub-long"; GATE6.noteMax = 800;
  let last = null;
  for (let len = 0; len < 400; len += 7) {
    TOKEN_LEN = len; asked.length = 0;
    const b = browser(), r = await login(b, "kakao");
    if (!b.jar.has("shh_g")) { assert.match(r.headers.get("Location") || "", /#login=fail$/, t(`상한이 아닌 까닭으로 멈췄다(${r.headers.get("Location")})`)); last = len; break; }
    const st = [];
    for (const [door, body] of [["human", { turnstile: ticket() }], ["idv", { idv: "x" }], ["terms", { terms: true, age14: true, pv: POLICY_BUNDLE.pv }]])
      st.push((await b.go("/signup/" + door, { method: "POST", body: { provider: "kakao", ...body } })).status);
    assert.deepEqual(st, [204, 204, 204], t(`열쇠 ${len}자: 첫 관문을 지났는데 뒤에서 넘쳤다`));
  }
  assert.ok(last > 0, t("상한에 걸리는 길이를 못 찾았다 — 위가 헛돈다"));
  assert.ok(!asked.some((u) => u === VERIFY), t("첫 관문에서 걸렸는데 본인확인을 불렀다"));
  TOKEN_LEN = 0; GATE6.noteMax = 8192;
}
ENABLED_PROVIDERS.pop();
assert.equal((await browser().go("/login/google?n=N1")).status, 404, t("시험이 끝났는데 구글이 열려 있다"));
console.log(`test-signup-walk: ${n}개 통과 — 카카오 · 네이버 · 구글(시험 안에서만) 가입 → 로그아웃 → 재로그인 · 쿠키가 창구 사이를 잇는다 · T91 이름 · 전화번호 · CI 0건`);
