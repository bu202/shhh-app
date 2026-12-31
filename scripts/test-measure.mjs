// 측정 도구(`scripts/measure-outside.mjs`)를 가짜 회사로 끝까지 돌린다. `node scripts/test-measure.mjs`
//
// 가짜 회사는 이 컴퓨터 안의 진짜 HTTP 서버다 — 연결 둘을 미리 열고 겹쳐 보내는 자리를 실제로 지난다.
// ⛔ 바깥으로 나가는 요청은 0 이다: 도구가 부른 주소를 여기서 전부 이 서버로 돌리고, 원래 주소는 따로 적어 둔다.
import "./_workers-shim.mjs";
import assert from "node:assert";
import http from "node:http";
import vm from "node:vm";
import { EventEmitter } from "node:events";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { measureLogin, measureTurnstile, openLine, hiddenInput, kit, widgetSnippet } from "./measure-outside.mjs";
import { main as putSelf, target } from "./staging-self.mjs";

let n = 0;
const t = (m) => { n++; return m; };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
let co = null;   // 지금 회사의 상태
const server = http.createServer(async (req, res) => {
  let body = ""; for await (const c of req) body += c;
  const [, host, ...rest] = req.url.split("/"), at = host + "/" + rest.join("/"), form = Object.fromEntries(new URLSearchParams(body));
  const c = co, i = c.log.push({ at, form, method: req.method, auth: req.headers.authorization || null }) - 1;
  if (c.drop === i) return req.socket.destroy();
  const say = (status, j) => { res.writeHead(status, { "Content-Type": "application/json" }); res.end(typeof j === "string" ? j : JSON.stringify(j)); };
  const use = (k) => { const u = c.used.get(k) || 0; c.used.set(k, u + 1); return u; };   // 받은 순간에 센다
  const nth = form.code ? use(form.code) : form.response ? use(form.response) : 0;
  await wait(c.slow ?? 12);
  if (c.odd && c.odd.i === i) return say(c.odd.status, c.odd.j);
  // 네이버의 끊기 두 모양 — 칸이 하나라도 다르면 모르는 요청이다.
  const cutKey = at === "nid.naver.com/oauth2.0/token" && form.grant_type === "delete" && form.service_provider === "NAVER" ? form.access_token
    : at === "nid.naver.com/oauth2.0/revoke" ? form.token : null;
  if (cutKey) {
    c.cuts = (c.cuts || 0) + 1;
    if (form.client_id !== "typed-public-client-id" || form.client_secret !== "typed-client-secret-value") return say(401, { error: "invalid_client" });
    if (c.cutError) return say(200, { error: "invalid_request" });
    if (!c.fakeCut) c.dead.add(cutKey);
    return at.endsWith("/revoke") ? (res.writeHead(200), res.end()) : say(200, { access_token: cutKey, result: "success" });
  }
  if (at.endsWith("/token")) {
    if (nth > 0 && !c.twice) { if (c.kills) c.dead.add("AT-secret-" + form.code); return say(400, { error: c.error ?? "invalid_grant", error_code: "KOE320" }); }
    return say(200, { access_token: "AT-secret-" + form.code + (nth ? "-b" : ""), refresh_token: "RT-secret-" + form.code, expires_in: "21599", refresh_token_expires_in: 5183999 });
  }
  const key = (req.headers.authorization || "").replace("Bearer ", "");
  if (at.endsWith("/unlink")) { if (!c.fakeCut) c.dead.add(key); const id = c.id; if (c.newId) c.id = 9_900_000_001; return say(200, { id }); }
  if (at.endsWith("/me")) return c.dead.has(key) ? say(401, { code: -401 }) : say(200, host.includes("naver") ? { response: { id: "NID-" + c.id } } : { id: c.id });
  if (at.endsWith("/siteverify")) return nth > 0 && !c.twice ? say(200, { success: false, "error-codes": [c.error ?? "timeout-or-duplicate"] })
    : say(200, { success: true, action: c.action ?? (form.response.includes("measure") ? "measure" : "signup"), hostname: c.host ?? "withshhh.com" });
  say(404, {});
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const LOCAL = "http://127.0.0.1:" + server.address().port + "/";

async function run(name, o = {}) {
  co = { log: [], used: new Map(), dead: new Set(), id: 4_800_000_123, ...o };
  const out = [], typed = [], slept = [], called = [];
  let k = 0, codes = 0;
  const io = {
    name, cutOnly: o.cutOnly, print: (m) => out.push(m), sleep: async (ms) => { slept.push(ms); },
    open: async (url) => {
      called.push(url);
      const send = await openLine(LOCAL + new URL(url).host + new URL(url).pathname), late = o.apart && k++ % 2;
      return (init) => (late ? wait(60).then(() => send(init)) : send(init));
    },
    hidden: async (q) => {
      const last = out.at(-1) || "";
      if (q.includes("번호")) return o.pick ?? "0";
      if (q.includes("글자 수")) { assert.match(q, /아이디 \d+ · 비밀값 \d+\n/, t("글자 수를 안 보여 줬다")); return o.match ?? "1"; }
      let v = "typed-" + (q.includes("비밀") ? "client-secret-value" : "public-client-id");
      if (o.first && !k++) return o.first;
      if (q.includes("돌아온 주소")) {
        const u = new URL(last.match(/https:\S+/)?.[0] ?? co.lastUrl); co.lastUrl = String(u);
        if (Array.isArray(o.paste) ? o.paste.length : o.paste) return Array.isArray(o.paste) ? o.paste.shift() : o.paste;
        if (o.wrong && !co.wronged) { co.wronged = true; return "https://withshhh.com/?code=other&state=other"; }
        v = u.searchParams.get("redirect_uri") + (o.denied ? "?error=access_denied" : "?code=code-secret-" + ++codes) + "&state=" + u.searchParams.get("state");
        typed.push("code-secret-" + codes);
      }
      if (q.includes("복사한 표")) v = "ticket-secret-" + ++codes + (last.includes('"measure"') ? "-measure" : "");
      typed.push(v); return v;
    },
  };
  const r = await (o.self ? o.self(io) : name === "turnstile" ? measureTurnstile(io) : measureLogin(io));
  // 어느 갈래로 끝나든: 비밀 · 회원번호가 화면과 결과에 없고, 정한 곳으로만 나간다.
  const seen = out.join("\n") + JSON.stringify(r);
  for (const x of [...typed.filter((v) => v !== "typed-public-client-id" && !v.startsWith("https://withshhh.com/?code=other")), "AT-secret", "RT-secret", "code-secret", "ticket-secret", "client-secret", "4800000123", "9900000001"])
    assert.ok(!seen.includes(x), t(`${name}: 비밀 「${x.slice(0, 14)}…」이 화면이나 결과에 나왔다`));
  for (const u of called) assert.match(u, /^https:\/\/(kauth|kapi)\.kakao\.com\/|^https:\/\/(nid|openapi)\.naver\.com\/|^https:\/\/challenges\.cloudflare\.com\//, t(`${name}: 정하지 않은 곳을 불렀다 ${u}`));
  assert.equal(r.requests, co.log.length, t(`${name}: 센 요청 수가 회사가 받은 수와 다르다`));
  return { r, out, slept, log: co.log };
}
const hits = (log, end) => log.filter((l) => l.at.endsWith(end)).length;

// ── 약속을 지키는 회사: 계획 §17-2 의 횟수 그대로 끝난다 ──
{
  const { r, log, slept } = await run("kakao");
  assert.ok(r.complete && r.stop === null, t(`카카오: 끝까지 못 갔다(${r.stop})`));
  assert.deepEqual([r.logins, hits(log, "/token"), hits(log, "/me"), hits(log, "/unlink"), log.length], [7, 14, 12, 3, 29], t("카카오: 횟수가 계획과 다르다"));
  assert.deepEqual(r.rows.map((x) => x.step), ["①", "①", "②", "②", "②③", "②③", "②③"], t("카카오: 차례가 다르다"));
  assert.ok(r.rows.every((x) => x.passed === 1 && x.keyAlive === true && x.second === "invalid_grant/KOE320" && x.accessSec === 21599 && x.refreshSec === 5183999 && x.accessLen > 10 && x.refreshLen > 10), t("카카오: 줄에 적은 값이 다르다"));
  assert.ok(r.rows.slice(2).every((x) => x.overlapped) && r.rows.slice(4).every((x) => x.deadAfterCut === true), t("카카오: 겹침이나 끊긴 뒤의 값이 다르다"));
  assert.ok(slept.length === 10 && slept.every((x) => x === 10_000), t("카카오: 열쇠를 보기 전에 10초를 안 기다린다"));
  const f = log[0].form;
  assert.deepEqual([Object.keys(f).sort().join(), f.redirect_uri], ["client_id,client_secret,code,grant_type,redirect_uri,state", "https://withshhh.com/api/cb/kakao"], t("카카오: 서버와 다른 칸으로 낸다"));
}
{
  const { r, log } = await run("naver");
  assert.ok(r.complete && r.cut === false, t(`네이버: 끝까지 못 갔다(${r.stop})`));
  assert.deepEqual([r.logins, log.length, hits(log, "/unlink")], [7, 23, 0], t("네이버: 모르는 연결 끊기를 보냈거나 횟수가 다르다"));
  assert.equal(log[0].form.redirect_uri, "https://withshhh.com/", t("네이버: 돌아올 주소가 서버와 다르다"));
}
// 네이버 연결 끊기 — 사용자가 안내를 보고 고른 모양만 보낸다. 본문 없는 200 도 답이고, 증명은 열쇠가 죽었나다.
for (const [pick, end] of [["1", "nid.naver.com/oauth2.0/token"], ["2", "nid.naver.com/oauth2.0/revoke"]]) {
  const { r, log } = await run("naver", { pick });
  assert.ok(r.complete && r.cut === true && r.rows.slice(4).every((x) => x.deadAfterCut === true), t(`네이버 끊기 ${pick}: 끝까지 못 갔다(${r.stop})`));
  assert.deepEqual([r.logins, log.length, log.filter((l) => l.at === end && !l.form.code).length], [7, 29, 3], t(`네이버 끊기 ${pick}: 횟수나 주소가 다르다`));
  for (const [o, why] of [[{ fakeCut: true }, /열쇠가 살아 있다/], [{ cutError: true }, /뜻밖의 답/]]) {
    const bad = await run("naver", { pick, ...o });
    assert.ok(!bad.r.complete && why.test(bad.r.stop || ""), t(`네이버 끊기 ${pick}: 안 끊겼는데 넘어갔다(${bad.r.stop})`));
  }
}
{ // 끊기만 — 표는 한 번씩만 내고 번호를 묻지 않는다. 한 번이라도 안 끊기면 거기서 멈춘다.
  const { r, log, slept } = await run("naver", { cutOnly: true, pick: "9" });
  assert.ok(r.complete && r.name === "naver-cut" && r.rows.length === 3 && r.rows.every((x) => x.step === "③" && x.deadAfterCut === true), t(`네이버 끊기만: 끝까지 못 갔다(${r.stop})`));
  assert.deepEqual([r.logins, log.length, log.filter((l) => l.form.code).length, log.filter((l) => l.form.grant_type === "delete").length, slept.length], [3, 12, 3, 3, 3], t("네이버 끊기만: 횟수가 다르다"));
  for (const [o, why] of [[{ fakeCut: true }, /열쇠가 살아 있다/], [{ cutError: true }, /뜻밖의 답/]]) {
    const bad = await run("naver", { cutOnly: true, ...o });
    assert.ok(!bad.r.complete && bad.r.rows.length === 1 && why.test(bad.r.stop || ""), t(`네이버 끊기만: 안 끊겼는데 넘어갔다(${bad.r.stop})`));
  }
}
{
  const { r, log } = await run("naver", { pick: "9" });
  assert.ok(!r.complete && log.length === 0, t("네이버: 모르는 번호인데 회사를 불렀다"));
}

// 첫 칸에 비밀값이 들어왔거나(같은 값 · 일부) 사람이 글자 수가 다르다고 하면, 주소도 요청도 없이 그 까닭으로 멈춘다.
for (const [name, cutOnly] of [["naver", true], ["kakao"], ["turnstile"]]) {
  for (const [o, why] of [[{ first: "typed-client-secret-value" }, /^첫 칸에 둘째 칸의 값/], [{ first: "ab-typed-client-secret-value" }, /^첫 칸에 둘째 칸의 값/],
    [{ match: "0" }, /^글자 수가 맞지 않는다/], [{ match: "" }, /^글자 수가 맞지 않는다/]]) {
    const { r, log, out } = await run(name, { cutOnly, ...o });
    assert.ok(!r.complete && why.test(r.stop || "") && !r.logins && r.rows.length === 0 && log.length === 0 && !out.some((m) => m.includes("https://")),
      t(`${name}: 두 칸을 가르지 않고 넘어갔다(${JSON.stringify(o)} · ${r.stop})`));
  }
}

// ── 약속이 깨지는 회사: 그 자리에서 멈춘다 ──
for (const [label, o, rows, why] of [
  ["차례로 두 번 통과", { twice: true }, 1, /같은 표가 두 번 통과/],
  ["둘째 표가 첫 열쇠를 죽인다", { kills: true }, 1, /첫 열쇠가 죽었다/],
  ["끊었다는데 열쇠가 산다", { fakeCut: true }, 5, /열쇠가 살아 있다/],
  ["끊은 뒤 회원번호가 바뀐다", { newId: true }, 6, /회원번호가 바뀌었다/],
  ["거절 까닭이 다르다", { error: "invalid_client" }, 1, /「이미 쓴 표」가 아니다/],
  ["첫 표가 거절된다", { odd: { i: 0, status: 401, j: { error: "invalid_client" } } }, 1, /첫 표가 거절됐다/],
  ["너무 많다", { odd: { i: 2, status: 429, j: {} } }, 1, /너무 많다/],
  ["회원번호 창구의 한도", { odd: { i: 1, status: 400, j: { code: -10 } } }, 1, /너무 많다/],
  ["뜻밖의 답", { odd: { i: 1, status: 403, j: {} } }, 1, /뜻밖의 답/],
  ["동시에 낸 둘이 다 거절", { odd: { i: 8, status: 400, j: { error: "invalid_grant" } } }, 3, /모두 거절/],
  ["로그인을 거절", { denied: true }, 1, /코드 없이 돌려보냈다: access_denied/]]) {
  const { r, log } = await run("kakao", o);
  assert.ok(!r.complete && why.test(r.stop || ""), t(`${label}: 멈춘 까닭이 다르다(${r.stop})`));
  assert.equal(r.rows.length, rows, t(`${label}: 멈춘 자리가 다르다(${r.rows.length})`));
  assert.ok(log.length < 29, t(`${label}: 멈추지 않고 다 보냈다`));
}
{ // 동시에 낼 때만 둘 다 통과하는 회사 — 차례로 재는 것만으로는 못 잡는다.
  const c = { }; const real = run("kakao", c); const at = setInterval(() => { if (co.log.length >= 8) co.twice = true; }, 1);
  const { r } = await real; clearInterval(at);
  assert.match(r.stop || "", /같은 표가 두 번 통과/, t(`동시에만 두 번 통과: ${r.stop}`));
  assert.deepEqual([r.rows.length, r.rows.at(-1).passed], [3, 2], t("동시에만 두 번 통과: 자리가 다르다"));
}

// ── 재지 못한 회차: 같은 코드를 다시 내지 않고 새 로그인으로 간다 ──
for (const [label, o, extra] of [["답이 끊긴다", { drop: 2 }, 1], ["서버 오류", { odd: { i: 0, status: 503, j: {} } }, 1], ["JSON 이 아니다", { odd: { i: 2, status: 200, j: "<html>" } }, 1]]) {
  const { r, log } = await run("kakao", o);
  assert.ok(r.complete && r.logins === 7 + extra, t(`${label}: 새 로그인으로 잇지 못했다(${r.logins} · ${r.stop})`));
  const per = Object.values(Object.groupBy(log.filter((l) => l.form.code), (l) => l.form.code)).map((x) => x.length);
  assert.ok(per.every((x) => x <= 2), t(`${label}: 답을 잃은 코드를 다시 냈다`));
  assert.equal(r.rows.filter((x) => !x.ok).length, extra, t(`${label}: 못 잰 회차를 통과로 셌다`));
}
{
  const { r, log } = await run("kakao", { apart: true, slow: 1 });
  assert.match(r.stop || "", /횟수를 넘겼다/, t(`안 겹침: ${r.stop}`));
  assert.ok(r.logins === 5 && r.rows.filter((x) => x.step === "②" && x.ok === false && x.overlapped === false).length === 3 && log.length <= 39, t("안 겹친 회차를 동시로 쳤거나 두 번보다 더 다시 했다"));
}
{
  const { r, out } = await run("kakao", { wrong: true });
  assert.ok(r.complete && r.logins === 7 && out.some((m) => m.includes("이번 로그인의 주소가 아니에요")), t("다른 로그인의 주소를 받아들였거나 로그인을 버렸다"));
}

// 못 읽은 주소는 까닭을 말한다 — 결과 줄만 받아도 무엇을 고칠지 안다. 붙인 글자는 되돌려 찍지 않는다.
for (const [paste, why] of [["https://withshhh.com/", /지워졌다 — withshhh\.com 의 자바스크립트/], ["https://nid.naver.com/oauth2.0/authorize?state=pasted-xyz", /로그인하기 전/],
  ["https://example.com/?code=pasted-xyz&state=1", /돌아올 자리의 주소가 아니다/], ["https://withshhh.com/?code=pasted-xyz&state=1", /다른 로그인의 주소다/],
  ["https://withshhh.com/?error=pasted-xyz", /로그인 표식이 없는 주소다/], ["pasted-xyz", /주소 모양이 아니다/]]) {
  const { r, log, out } = await run("naver", { cutOnly: true, paste });
  assert.ok(!r.complete && r.logins === 1 && log.length === 0 && why.test(r.stop || "") && out.filter((m) => why.test(m)).length >= 4, t(`못 읽은 주소의 까닭이 다르다(${paste} · ${r.stop})`));
  assert.ok(!out.join("\n").includes("pasted-xyz") && out.some((m) => m.includes("?code=dummy")), t("붙인 글자를 되돌려 찍었거나 먼저 볼 주소를 안 알렸다"));
}

{ // 지워진 주소를 비밀로 외우면 다음 로그인 주소까지 「비밀이 나간다」로 막힌다.
  const { r } = await run("naver", { cutOnly: true, paste: ["withshhh.com", "https://withshhh.com/"] });
  assert.ok(r.complete && r.logins === 3, t(`지워진 주소를 붙인 뒤 이어 가지 못했다(${r.stop})`));
}

// 회사가 오류 이름 자리에 우리 비밀을 되돌려 보내도 적지 않는다(run 이 화면과 결과를 훑는다).
{
  const { r } = await run("kakao", { odd: { i: 0, status: 400, j: { error: "typed-client-secret-value" } } });
  assert.equal(r.stop, "첫 표가 거절됐다: ?", t(`비밀을 되돌려 보낸 회사: ${r.stop}`));
}
{ // 마지막 두 덮개 — 비밀이 섞인 글은 찍지 않고, 정한 곳이 아니면 연결도 열지 않는다.
  const out = [], opened = [], k = kit({ print: (m) => out.push(m), open: async (u) => { opened.push(u); } });
  k.keep("abcdef-secret");
  assert.throws(() => k.say("값은 abcdef-secret"), /멈췄다/, t("비밀이 섞인 글을 막지 않았다"));
  for (const u of ["https://example.com/x", "http://kapi.kakao.com/x", "https://kapi.kakao.com.example.com/x"])
    await assert.rejects(k.send([u, {}]), /정한 곳이 아닌/, t(`${u} 로 보내려 했다`));
  assert.deepEqual([out, opened, k.count()], [[], [], 0], t("막은 뒤에도 찍거나 연결했다"));
}

// ── 사람 확인 회사 ──
{
  const { r, log, slept } = await run("turnstile");
  assert.ok(r.complete, t(`사람 확인: 끝까지 못 갔다(${r.stop})`));
  assert.deepEqual([log.length, slept.join(), r.rows.map((x) => x.step).join("")], [8, "6000", "④⑤⑤⑥"], t("사람 확인: 횟수가 계획과 다르다"));
  assert.ok(r.rows[0].again === false && r.rows[0].after6s === false && r.rows[1].passed === 1 && r.rows[3].ours === "rejected", t("사람 확인: 줄에 적은 값이 다르다"));
}
{ // 두 번 다 통과하는 것은 회사가 예고한 일이다 — 적기만 하고 멈추지 않는다.
  const { r } = await run("turnstile", { twice: true });
  assert.ok(r.complete && r.rows[0].again && r.rows[0].after6s && r.rows[1].passed === 2, t("사람 확인: 두 번 통과를 적지 않았다"));
}
for (const [label, o, why] of [["비밀값이 틀리다", { error: "invalid-input-secret" }, /「이미 쓴 표」가 아니다/],
  ["주소 칸이 다르다", { host: "example.com" }, /첫 확인이 통과하지 못했다/], ["용도 이름이 늘 signup 이다", { action: "signup" }, /대조가 일을 안 한다/]]) {
  const { r } = await run("turnstile", o);
  assert.ok(!r.complete && why.test(r.stop || ""), t(`사람 확인 · ${label}: ${r.stop}`));
}
{
  const { r } = await run("turnstile", { drop: 1 });
  assert.ok(!r.complete && r.stop === null && r.rows[0].ok === false && r.rows.length === 4, t("사람 확인: 못 잰 줄을 비우고 다음으로 가지 않았다"));
}
// 오류 상태에 실린 성공 · 거절 — 서버가 안 믿는 답이니 통과로도 거절로도 세지 않는다.
for (const [i, row] of [[1, 0], [4, 1]]) for (const j of [{ success: true, action: "signup", hostname: "withshhh.com" }, { success: false, "error-codes": ["timeout-or-duplicate"] }]) {
  const { r } = await run("turnstile", { odd: { i, status: 400, j } });
  assert.ok(!r.complete && r.stop === null && r.rows[row].ok === false && r.rows[row].passed === undefined && r.rows[row].again === undefined,
    t(`사람 확인: 오류 상태의 답을 셌다(${i} · ${j.success} · ${JSON.stringify(r.rows[row])})`));
}
for (const a of ["signup", "measure"]) assert.doesNotThrow(() => new vm.Script(widgetSnippet("0xAAAA_test-key", a)), t("개발자 도구에 붙일 글이 문법에 안 맞는다"));

// ── 안 보이는 입력 ── 붙여 넣은 긴 글을 안 자르고, 화면에는 물음만 나온다.
{
  const stdin = Object.assign(new EventEmitter(), { raw: [], setRawMode(v) { this.raw.push(v); }, setEncoding() {}, resume() {}, pause() {} });
  let shown = ""; const ask = hiddenInput({ stdin, stdout: { write: (s) => { shown += s; } } });
  const long = "x".repeat(3000), p = ask("물음: ");
  stdin.emit("data", "\n"); stdin.emit("data", long.slice(0, 1500) + "z\u007f"); stdin.emit("data", long.slice(1500) + "\r");
  assert.equal(await p, long, t("입력이 잘렸다"));
  assert.deepEqual([shown, stdin.raw.join(), stdin.listenerCount("data")], ["물음: \n", "true,false", 0], t("입력이 화면에 보였거나 터미널을 되돌리지 않았다"));
  const q = ask("물음: "); stdin.emit("data", "abc\u0003");
  await assert.rejects(q, /사용자가 멈췄다/, t("멈춤 글쇠가 안 듣는다"));
}
// 터미널이 아니면(대화 · 자동 실행) 묻지도 보내지도 않는다. 비밀을 명령 인자로 받는 길도 없다.
for (const args of [["kakao"], ["kakao", "secret"], ["google"], []]) {
  const p = spawnSync(process.execPath, [fileURLToPath(new URL("./measure-outside.mjs", import.meta.url)), ...args], { encoding: "utf8", input: "" });
  assert.equal(p.status, 2, t(`「${args}」로 돌았다`));
}
// ── 내 계정 한 줄 넣기(`staging-self.mjs`) ── 가짜 회사로 로그인하고 가짜 Cloudflare 에 넣는다.
{
  const root = JSON.parse(readFileSync(new URL("../wrangler.jsonc", import.meta.url), "utf8").replace(/^\s*\/\/.*$/gm, ""));
  const real = root.d1_databases[0].database_id, mine = root.env.preview.d1_databases.find((d) => d.binding === "DB").database_id;
  assert.equal(target(root), mine, t("진짜 설정에서 연습용 장부를 못 고른다"));
  const swap = (id, db = "shhh-db-order-staging") => ({ ...root, env: { preview: { d1_databases: [{ binding: "DB", database_name: db, database_id: id }] } } });
  for (const bad of [swap(real), swap(mine, "shhh-db")]) assert.throws(() => target(bad), /정한 것이 아니다/, t("운영 장부를 골랐다"));
  const self = async (o = {}) => {
    const rows = o.rows ?? [], calls = []; let ok;
    const fetch = async (url, init) => {
      calls.push({ url, auth: init.headers.Authorization, body: init.body ? JSON.parse(init.body) : null });
      const say = (result) => ({ json: async () => ({ success: result !== null, result, errors: [] }) }), b = calls.at(-1).body;
      if (url.endsWith("/accounts")) return say([{ id: "acc-1" }, { id: "acc-2" }]);
      if (!b) return say(url.includes("acc-2") ? { name: o.dbName ?? "shhh-db-order-staging" } : null);
      if (/^INSERT/.test(b.sql)) {
        if (o.boom) throw new Error("boom " + b.params.join());
        const had = rows.some((r) => r[1] === b.params[1] && r[2] === b.params[2]);
        if (!had && !o.lost) rows.push(b.params);
        return say([{ success: true, meta: { changes: had ? 0 : 1 }, results: [] }]);
      }
      return say([{ success: true, results: [{ n: rows.filter((r) => !b.params.length || (r[1] === b.params[0] && r[2] === b.params[1])).length }] }]);
    };
    const got = await run(o.name ?? "kakao", { ...o.company, self: async (io) => {
      ok = await putSelf({ ...io, config: root, token: "cf-token-secret", fetch });
      return { requests: co.log.length };
    } });
    const text = got.out.join("\n");
    assert.ok(!text.includes("cf-token-secret"), t("Cloudflare 열쇠가 화면에 나왔다"));
    assert.ok(calls.every((c) => c.url.startsWith("https://api.cloudflare.com/client/v4/accounts") && !c.url.includes(real) && c.auth === "Bearer cf-token-secret"), t("정한 곳이 아니거나 운영 장부를 불렀다"));
    assert.ok(calls.every((c) => !c.body || !/4800000123/.test(c.body.sql + c.url)), t("번호가 주소나 명령 글에 들어갔다"));
    return { ok, rows, text, log: got.log, writes: calls.filter((c) => c.body && !/^SELECT/.test(c.body.sql)) };
  };
  for (const [name, sub] of [["kakao", "4800000123"], ["naver", "NID-4800000123"]]) {
    const a = await self({ name });
    assert.ok(a.ok && a.rows.length === 1, t(`${name}: 한 줄이 안 들어갔다`));
    assert.deepEqual([a.rows[0][1], a.rows[0][2], a.writes.length, hits(a.log, "/token")], [name, sub, 1, 1], t(`${name}: 다른 값을 넣었거나 한 번보다 많이 했다`));
    assert.match(a.rows[0][0], /^[0-9a-f]{32}$/, t(`${name}: 내부 번호 모양이 서버와 다르다`));
    const b = await self({ name, rows: a.rows });
    assert.ok(b.ok && b.rows.length === 1 && b.text.includes("이미 있었다"), t(`${name}: 두 번째에 줄이 늘었다`));
  }
  const wrong = await self({ dbName: "shhh-db" });
  assert.ok(!wrong.ok && wrong.log.length === 0 && wrong.writes.length === 0, t("이름이 다른 장부인데 로그인까지 갔다"));
  for (const [o, why] of [[{ boom: true }, /연습용 장부가 답하지 않았다/], [{ lost: true }, /한 줄이 아니다/], [{ company: { denied: true } }, /코드 없이 돌려보냈다/]]) {
    const r = await self(o);
    assert.ok(!r.ok && why.test(r.text) && !r.text.includes("✅"), t(`실패를 성공으로 말했다(${why})`));
  }
  for (const args of [["kakao"], ["kakao", "x"], ["google"], []]) {
    const p = spawnSync(process.execPath, [fileURLToPath(new URL("./staging-self.mjs", import.meta.url)), ...args], { encoding: "utf8", input: "" });
    assert.equal(p.status, 2, t(`내 계정 넣기가 「${args}」로 돌았다`));
  }
}
server.close();
console.log(`test-measure: ${n}개 통과 — 횟수(로그인 7 · 요청 29 / 사람 확인 8) · 깨진 약속에서 멈춤 · 잃은 답은 새 로그인 · 비밀 0건 · 바깥 요청 0건`);
