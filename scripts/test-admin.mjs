// 관리자 웹 첫 조각 — 신원 확인과 읽기 탭 셋. `node scripts/test-admin.mjs`
import "./_workers-shim.mjs";
import assert from "node:assert";
import { readFileSync } from "node:fs";
import { handleAdmin } from "../worker/admin/index.js";
import { makeD1, makeLedger } from "./_d1.mjs";

const NOW = Date.UTC(2026, 11, 26, 3), S = NOW / 1000;
const TEAM = "test-team.cloudflareaccess.com", AUD = "a".repeat(64);
const alg = { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]) };
const [good, bad] = await Promise.all([1, 2].map(() => crypto.subtle.generateKey(alg, true, ["sign", "verify"])));
const jwk = { ...(await crypto.subtle.exportKey("jwk", good.publicKey)), kid: "k1" };
const b = (x) => Buffer.from(x).toString("base64url");
const claims = { iss: `https://${TEAM}`, aud: [AUD], email: "op@example.test", iat: S - 10, nbf: S - 10, exp: S + 600 };
async function token(over = {}, { key = good, head = {} } = {}) {
  const m = `${b(JSON.stringify({ alg: "RS256", kid: "k1", ...head }))}.${b(JSON.stringify({ ...claims, ...over }))}`;
  return `${m}.${b(new Uint8Array(await crypto.subtle.sign(alg.name, key.privateKey, new TextEncoder().encode(m))))}`;
}
const env0 = (o = {}) => ({ DB: makeD1(), LEDGER: makeLedger(), ACCESS_TEAM_DOMAIN: TEAM, ACCESS_AUD: AUD, ADMIN_READ_KEY: b(new Uint8Array(32).fill(7)), ...o });
const IP = { "CF-Connecting-IP": "203.0.113.9" };
const go = (env, jwt, path = "/", method = "GET", load = async () => [jwk]) => handleAdmin(
  new Request(`https://admin.test${path}`, { method, headers: { ...IP, ...(jwt ? { "Cf-Access-Jwt-Assertion": jwt } : {}) } }), env, { now: NOW, load });
let n = 0; const ok = (c, m) => { assert.ok(c, m); n++; };

const env = env0(), jwt = await token();
const home = await go(env, jwt), html = await home.text();
ok(home.status === 200 && html.includes("op@example.test") && html.includes("열려 있음"), "바른 증명서는 들어간다");
ok(home.headers.get("Cache-Control") === "no-store" && /frame-ancestors 'none'/.test(home.headers.get("Content-Security-Policy")), "저장 금지 · 끼워 넣기 금지");

// 거절은 전부 같은 답이다 — 주소가 있는지도, 왜 막혔는지도 안 알려 준다.
const [h, p, s] = jwt.split(".");
const denied = {
  "증명서 없음": null, "형식이 다름": "x.y", "서명이 다름": await token({}, { key: bad }),
  "내용을 바꿈": `${h}.${b(JSON.stringify({ ...claims, email: "evil@example.test" }))}.${s}`,
  "서명 없는 방식": `${b(JSON.stringify({ alg: "none", kid: "k1" }))}.${p}.${s}`,
  "대칭 방식": await token({}, { head: { alg: "HS256" } }), "모르는 열쇠": await token({}, { head: { kid: "k2" } }),
  "다른 팀": await token({ iss: "https://other.cloudflareaccess.com" }), "다른 앱": await token({ aud: ["b".repeat(64)] }),
  "aud 가 글자": await token({ aud: AUD }), "기한 지남": await token({ exp: S - 120 }), "기한 없음": await token({ exp: undefined }),
  "미래에 발급": await token({ iat: S + 600 }), "아직 아님": await token({ nbf: S + 600 }), "시작이 숫자가 아님": await token({ nbf: null }), "시작이 글자": await token({ nbf: "0" }), "사람이 아님": await token({ email: undefined }),
};
for (const [why, t] of Object.entries(denied)) for (const path of ["/", "/nope"]) {
  const r = await go(env, t, path);
  ok(r.status === 403 && !(await r.text()).includes("<nav>"), `${why} → 403`);
}
for (const o of [{ ACCESS_AUD: "" }, { ACCESS_TEAM_DOMAIN: "" }, { ACCESS_TEAM_DOMAIN: "evil.test/x.cloudflareaccess.com" }])
  ok((await go(env0(o), jwt)).status === 403, "설정이 없거나 틀리면 닫힌다");
ok((await go(env, await token({}, { head: { kid: "fresh" } }), "/", "GET", async () => { throw new Error("down"); })).status === 403, "열쇠를 못 받으면 닫힌다");

// 지어낸 열쇠 번호를 쏟아부어도 바깥 요청은 1분에 한 번뿐이고, 1분 뒤에는 새 열쇠를 알아본다.
{
  let calls = 0; const e = env0({ ACCESS_TEAM_DOMAIN: "flood.cloudflareaccess.com" });
  const iss = "https://flood.cloudflareaccess.com", load = async () => { calls++; return [{ ...jwk, kid: calls > 1 ? "new" : "k1" }]; };
  const at = async (kid, now) => (await handleAdmin(new Request("https://admin.test/", { headers: { ...IP,
    "Cf-Access-Jwt-Assertion": await token({ iss }, { head: { kid } }) } }), e, { now, load })).status;
  for (let i = 0; i < 5; i++) ok(await at(`x${i}`, NOW + i) === 403, "지어낸 열쇠");
  ok(calls === 1, "바깥 요청은 한 번");
  ok(await at("new", NOW + 61e3) === 200 && calls === 2, "1분 뒤 새 열쇠로 들어간다");
}

for (const m of ["POST", "PUT", "DELETE", "PATCH"]) ok((await go(env, jwt, "/status", m)).status === 405, `${m} 은 받지 않는다`);
ok((await go(env, jwt, "/constructor")).status === 404, "없는 화면");

// 열기 전에 먼저 적는다. 못 적으면 안 연다.
{
  const e = env0(), rows = () => e.LEDGER._db.prepare("SELECT * FROM admin_reads").all();
  await go(e, null); await go(e, jwt, "/nope"); await go(e, jwt, "/status", "POST");
  ok(rows().length === 0, "못 들어온 요청 · 없는 화면은 열람이 아니다");
  await go(e, jwt, "/cleanup"); await go(e, jwt, "/cleanup");
  const [r] = rows();
  ok(rows().length === 2 && r.admin_name === "op@example.test" && r.access_from === "203.0.113.9" && r.action === "보기: 정리"
    && r.subject_ref === "-" && r.key_check && r.read_at === NOW, "누가 · 언제 · 어디서 · 무엇을 이 요청마다 한 줄씩 남는다");
  for (const o of [{ ADMIN_READ_KEY: "" }, { ADMIN_READ_KEY: "short" }]) {
    const x = await go(env0(o), jwt), t = await x.text();
    ok(x.status === 503 && !t.includes("<table>") && !t.includes("ADMIN_READ_KEY"), "기록용 열쇠가 없으면 안 연다");
  }
  const noip = await handleAdmin(new Request("https://admin.test/", { headers: { "Cf-Access-Jwt-Assertion": jwt } }), e, { now: NOW, load: async () => [jwk] });
  ok(noip.status === 503 && rows().length === 2, "어디서 왔는지 모르면 안 연다");
  e.LEDGER._db.exec("UPDATE maintenance SET barrier_kind = 'backup', barrier_owner = 'x', barrier_generation = 1, barrier_expires_at = 9e15 WHERE id = 1");
  const held = await go(e, jwt);
  ok(held.status === 503 && (await held.text()).includes("저장을 멈춰") && rows().length === 2, "저장이 멈춘 동안에는 적지도 열지도 않는다");
}

const page = async (e, path) => (await go(e, jwt, path)).text();
const L = env.LEDGER._db;
L.exec("UPDATE maintenance SET mode = 'maintenance' WHERE id = 1");
ok((await page(env, "/status")).includes("점검 중(읽기만 됨)"), "점검 상태가 보인다");
L.exec(`INSERT INTO write_leases VALUES ('stuck',1,1,${NOW - 1})`);
ok(/끝났다는 표시 없이 남은 작업<\/th><td class="warn">1건/.test(await page(env, "/status")), "남은 작업을 경고로 센다");
L.exec(`INSERT INTO deletions (mark, key_version, pending_at, confirmed_at, pending_alert_at, expires_at) VALUES ('SECRET-MARK',1,1,NULL,${NOW - 1},${NOW})`);
const clean = await page(env, "/cleanup");
ok(/너무 오래 기다린 삭제 표식<\/th><td class="warn">1건/.test(clean) && !clean.includes("SECRET-MARK"), "밀린 표식은 수만 보인다");
ok((await page(env, "/backups")).includes("백업이 아직 없어요"), "백업 없음");
L.exec(`INSERT INTO backups (backup_id, snapshot_at, created_at, status, last_error_code) VALUES ('b1',${NOW},${NOW},'failed','<script>x</script>')`);
const bk = await page(env, "/backups");
ok(bk.includes("실패") && !bk.includes("<script>"), "글자를 그대로 심지 않는다");

// 못 읽은 것을 0 이나 정상으로 보이지 않는다.
const live = makeLedger();
const dead = env0({ LEDGER: { prepare: (q) => { if (/^\s*INSERT INTO admin_reads/.test(q)) return live.prepare(q); throw new Error("no such table: secret_table"); } } });
for (const path of ["/status", "/cleanup", "/backups"]) {
  const t = await page(dead, path);
  ok(t.includes("읽지 못했어요") && !t.includes("secret_table") && !t.includes("0건"), `${path} 읽기 실패를 그대로 말한다`);
}
// 읽기만 한다 — 쓰는 문장도 회원 표를 읽는 문장도 없다.
const src = readFileSync(new URL("../worker/admin/state.js", import.meta.url), "utf8");
ok(!/\b(INSERT|UPDATE|DELETE|REPLACE)\b/.test(src) && !/\b(FROM|JOIN)\s+(users|books|friendships|sessions)\b/.test(src), "상태 읽기는 쓰지도 회원을 보지도 않는다");
console.log(`관리자 웹 ${n}개 통과`);
