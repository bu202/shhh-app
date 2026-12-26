// 관리자 웹 — 신원 확인 · 읽기 탭 여섯 · 회원 조치. `node scripts/test-admin.mjs`
import "./_workers-shim.mjs";
import assert from "node:assert";
import { readFileSync } from "node:fs";
import { handleAdmin } from "../worker/admin/index.js";
import { subjectRef } from "../worker/admin/record.js";
import { sealBirthdate } from "../worker/note.js";
import { deletionMark, tally } from "../worker/ledger.js";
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
for (const path of ["/status", "/cleanup", "/backups", "/idv", "/providers", "/reads", "/members"]) {
  const t = await page(dead, path);
  ok(t.includes("읽지 못했어요") && !t.includes("secret_table") && !t.includes("0건"), `${path} 읽기 실패를 그대로 말한다`);
}
// ── 횟수 탭 둘 · 열람 기록 탭 ──
{
  const e = env0(), C = e.LEDGER._db, DAY = 86400e3;
  for (const [at, scope, outcome, times] of [[NOW, "idv", "passed", 2], [NOW - 3 * DAY, "idv", "no_answer", 1], [NOW - 20 * DAY, "idv", "rejected", 4],
    [NOW - 40 * DAY, "idv", "passed", 9], [NOW, "login/kakao", "ready", 5], [NOW, "login/naver", "provider_failed", 1], [NOW, "signup/kakao", "done", 1]])
    for (let i = 0; i < times; i++) await tally(e, scope, outcome, at);
  const flat = (t) => t.replace(/<[^>]+>/g, "|").replace(/\|+/g, "|");
  const idv = flat(await page(e, "/idv"));
  ok(idv.includes("|통과|2번|2번|2번|") && idv.includes("|중단 — 확인 회사의 답이 끊김|0번|1번|1번|") && idv.includes("|실패 — 확인되지 않음|0번|0번|4번|"), "오늘 · 7일 · 30일로 묶는다");
  ok(!idv.includes("9번") && !idv.includes("로그인 성공"), "30일이 지난 것 · 다른 종류는 안 섞인다");
  const prov = flat(await page(e, "/providers"));
  ok(prov.includes("|카카오|로그인 성공|5번|") && prov.includes("|네이버|실패 — 제공자가 거절|1번|") && prov.includes("|카카오|가입 완료|1번|"), "제공자별로 갈라 보인다");
  ok(flat(await page(e, "/status")).includes("|오늘 서버가 답하지 못한 요청|0건|"), "오류 없음");
  await tally(e, "error", "/book", NOW); await tally(e, "error", "/book", NOW - 3 * DAY); await tally(e, "error", "/me", NOW);
  const st = await page(e, "/status");
  ok(/답하지 못한 요청<\/th><td class="warn">2건/.test(st) && flat(st).includes("|3건|") && st.includes("/book (2건)"), "서버 오류를 센다");
  ok(JSON.stringify(C.prepare("PRAGMA table_info(daily_counts)").all().map((c) => c.name)) === '["day","scope","outcome","n"]', "횟수 표에 누구인지 담을 칸이 없다");
  C.exec("UPDATE maintenance SET barrier_kind = 'backup', barrier_owner = 'x', barrier_generation = 1, barrier_expires_at = 9e15 WHERE id = 1");
  await tally(e, "idv", "passed", NOW);
  ok(C.prepare("SELECT n FROM daily_counts WHERE outcome = 'passed' ORDER BY day DESC").get().n === 2, "저장이 멈춘 동안에는 안 센다");
  await tally({ LEDGER: { prepare() { throw new Error("down"); } } }, "idv", "passed", NOW); ok(true, "못 세도 던지지 않는다");
  C.exec("UPDATE maintenance SET barrier_kind = NULL, barrier_owner = NULL, barrier_expires_at = NULL WHERE id = 1");
  const log = await page(e, "/reads");
  ok(log.includes("실제로 본 횟수가 아니라") && log.includes("확정 전 문구") && flat(log).includes("|op@example.test|203.0.113.9|보기: 본인확인|화면 열기|"), "열람 기록이 보이고 안내 글은 확정 전이라고 적는다");
}

// ── 회원 탭과 조치 ──
{
  const STEP = "c".repeat(64), key = b(new Uint8Array(32).fill(9));
  const e = env0({ ACCESS_STEPUP_AUD: STEP, BIRTHDATE_KEY: key, APP_ORIGIN: "https://app.test", DELETION_KEY: "dk" });
  const D = e.DB._db, uid = (c) => c.repeat(32), get = (u) => ({ ...D.prepare("SELECT suspended_at s, blocked_at b, session_version v, leaving_at l FROM users WHERE id = ?").get(u) });
  const add = async (c, o = {}) => D.prepare("INSERT INTO users (id, provider, provider_subject, session_version, created_at, suspended_at, leaving_at, birthdate_enc) VALUES (?,?,?,0,?,?,?,?)")
    .run(uid(c), "kakao", "SUBJECT-" + c, NOW, o.s ?? null, o.l ?? null, o.birth ? await sealBirthdate(e, o.birth) : null);
  await add("a", { birth: "19990102" }); await add("b", { s: NOW - 5000 }); await add("d", { l: NOW - 1 });
  D.prepare("INSERT INTO books (user_id, nickname, words, updated_at) VALUES (?,?,?,?)").run(uid("a"), "<b>별이</b>", "[]", NOW);
  const login = (u) => D.prepare("INSERT INTO sessions (token_hash, user_id, session_version, expires_at) VALUES (?,?,0,?)").run("t" + u, u, NOW + 1e9);
  login(uid("a")); login(uid("b"));

  const list = await page(e, "/members");
  ok(list.includes("카카오") && list.includes("이용 중") && list.includes("회원이 스스로 멈춤") && list.includes("나가는 중"), "회원 상태가 보인다");
  ok(!list.includes("<b>별이") && !list.includes("SUBJECT-") && !list.includes("1999") && list.includes("가려 둠"), "생년월일 · 제공자 회원번호는 목록에 없다");
  ok(e.LEDGER._db.prepare("SELECT COUNT(*) n FROM write_leases").get().n === 0, "임차증을 돌려준다");

  const step = await token({ aud: [STEP] });
  const act = async (body, { jwt: t = step, path = "/act/do", origin = "https://admin.test", env: ev = e } = {}) => {
    const r = await handleAdmin(new Request(`https://admin.test${path}`, { method: "POST", body: new URLSearchParams(body).toString(),
      headers: { ...IP, "Content-Type": "application/x-www-form-urlencoded", ...(origin ? { Origin: origin } : {}), ...(t ? { "Cf-Access-Jwt-Assertion": t } : {}) } }),
      ev, { now: NOW, load: async () => [jwk] });
    return { s: r.status, t: await r.text(), h: r.headers };
  };
  const log = () => e.LEDGER._db.prepare("SELECT action, reason, subject_ref FROM admin_reads WHERE subject_ref <> '-'").all();
  const A = uid("a"), block = { uid: A, act: "block", reason: "신고 확인" };

  // 들어오는 문 — 하나라도 어긋나면 기록도 조치도 없다.
  ok((await act(block, { jwt })).s === 403, "보통 증명서로는 조치 못 한다");
  ok((await act(block, { jwt: await token({ aud: [STEP], iat: S - 700 }) })).s === 403, "10분이 지난 다시 확인은 안 통한다");
  ok((await go(e, step, "/members")).status === 403, "조치용 증명서는 보통 화면을 안 연다");
  for (const o of [{ ACCESS_STEPUP_AUD: "" }, { ACCESS_STEPUP_AUD: AUD }])
    ok((await act(block, { env: { ...e, ...o }, jwt: await token({ aud: [AUD, STEP] }) })).s === 403, "조치용 규칙이 없거나 보통 것과 같으면 닫힌다");
  for (const origin of [null, "null", "https://evil.test"]) ok((await act(block, { origin })).s === 403, "다른 곳에서 온 요청");
  for (const x of [{ reason: " " }, { reason: "가".repeat(201) }, { act: "constructor" }, { act: "" }, { uid: "x" }, { act: "delete" }, { act: "delete", confirm: "네" }])
    ok((await act({ ...block, ...x })).s === 400, `모자란 요청 ${JSON.stringify(x).slice(0, 30)}`);
  ok(log().length === 0 && get(A).b === null, "막힌 요청은 아무것도 안 바꾼다");
  ok((await go(e, step, "/act/do")).status === 200 && (await go(e, step, "/act/nope")).status === 404, "다시 확인을 마친 안내");

  const seen = await act({ uid: A }, { path: "/act/member" });
  ok(seen.s === 200 && seen.t.includes("막기") && !seen.t.includes("1999") && !seen.t.includes("SUBJECT-") && log().length === 1, "한 사람 화면도 가려져 있고 기록된다");
  ok(/form-action 'self'/.test(seen.h.get("Content-Security-Policy")) && seen.h.get("Referrer-Policy") === "same-origin", "폼이 우리에게만 간다");

  // 생년월일
  const birth = await act({ uid: A, act: "birthdate", reason: "본인 문의" });
  ok(birth.s === 200 && birth.t.includes("19990102"), "생년월일 하나가 열린다");
  const last = log().at(-1);
  ok(last.action === "생년월일 열기" && last.reason === "본인 문의" && last.subject_ref !== A && last.subject_ref === await subjectRef(e, A), "까닭과 되돌릴 수 없는 표식이 남는다");
  ok((await act({ uid: uid("b"), act: "birthdate", reason: "x" })).t.includes("보관한 생년월일이 없어요"), "없는 생년월일");
  const wrong = await act({ uid: A, act: "birthdate", reason: "x" }, { env: { ...e, BIRTHDATE_KEY: b(new Uint8Array(32).fill(1)) } });
  ok(wrong.s === 500 && !wrong.t.includes("1999"), "열쇠가 다르면 안 열린다");

  // 막기 · 풀기
  ok((await act(block)).s === 200, "막기");
  ok(get(A).b === NOW && get(A).s === NOW && get(A).v === 1 && !D.prepare("SELECT 1 FROM sessions WHERE user_id = ?").get(A), "막으면 정지까지 차고 모든 세션이 끊긴다");
  ok((await act(block)).s === 409 && get(A).v === 1, "두 번 막아도 바뀌는 것이 없다");
  ok((await page(e, "/members")).includes("운영자가 막음"), "막힌 것이 보인다");
  ok((await act({ ...block, act: "unblock" })).s === 200 && get(A).b === null && get(A).s === null, "풀면 원래대로");
  ok((await act({ ...block, act: "unblock" })).s === 409, "안 막힌 회원은 풀 것이 없다");
  const B = uid("b");
  await act({ ...block, uid: B }); ok(get(B).b === NOW && get(B).s === NOW - 5000, "스스로 멈춘 때를 덮지 않는다");
  await act({ ...block, uid: B, act: "unblock" }); ok(get(B).b === null && get(B).s === NOW - 5000, "회원이 스스로 멈춘 것은 운영자가 풀지 않는다");
  ok((await act({ ...block, uid: B, act: "unblock" })).s === 409 && get(B).s === NOW - 5000, "풀기만으로 회원의 정지를 풀 수 없다");

  D.prepare("UPDATE users SET suspended_at = ? WHERE id = ?").run(NOW, B);
  await act({ ...block, uid: B }); await act({ ...block, uid: B, act: "unblock" });
  ok(get(B).b === null && get(B).s === NOW, "같은 순간에 스스로 멈춘 것도 운영자가 풀지 않는다");

  // 나가는 중 · 탈퇴 일감 · 없는 회원
  for (const a of ["block", "unblock", "birthdate", "delete"])
    ok((await act({ uid: uid("d"), act: a, reason: "x", confirm: "삭제" })).t.includes("탈퇴가 진행 중"), `나가는 중에는 ${a} 를 안 한다`);
  e.LEDGER._db.prepare("INSERT INTO deletion_jobs (job_id, user_id, state, owner, owner_until, created_at, updated_at) VALUES ('j',?,'waiting','o',1,1,1)").run(B);
  ok((await act({ ...block, uid: B })).t.includes("탈퇴가 진행 중") && get(B).b === null, "살아 있는 탈퇴 일감이 있으면 안 한다");
  e.LEDGER._db.exec("DELETE FROM deletion_jobs");
  ok((await act({ ...block, uid: uid("f") })).t.includes("그 회원이 없어요"), "없는 회원");

  // 점검 중 · 저장 멈춤
  e.LEDGER._db.exec("UPDATE maintenance SET mode = 'maintenance' WHERE id = 1");
  ok((await act(block)).s === 503 && get(A).b === null, "점검 중에는 조치하지 않는다");
  e.LEDGER._db.exec("UPDATE maintenance SET mode = 'restore_closed' WHERE id = 1");
  const shut = await page(e, "/members"); ok(shut.includes("점검 중이라") && !shut.includes("별이"), "완전히 닫히면 회원을 읽지도 않는다");
  e.LEDGER._db.exec("UPDATE maintenance SET mode = 'open', barrier_kind = 'backup', barrier_owner = 'x', barrier_generation = 1, barrier_expires_at = 9e15 WHERE id = 1");
  const before = log().length;
  ok((await act(block)).s === 503 && get(A).b === null && log().length === before, "저장이 멈춘 동안에는 적지도 하지도 않는다");
  e.LEDGER._db.exec("UPDATE maintenance SET barrier_kind = NULL, barrier_owner = NULL, barrier_expires_at = NULL WHERE id = 1");
  ok((await act(block, { env: { ...e, ADMIN_READ_KEY: "" } })).s === 503 && get(A).b === null, "기록을 못 남기면 조치도 안 한다");

  // 삭제 — 회원 탈퇴와 같은 표식이 남고, 열쇠가 앱과 다르면 지우지 않는다.
  const del = { uid: A, act: "delete", reason: "본인 요청", confirm: "삭제" };
  ok((await act(del, { env: { ...e, DELETION_KEY: "" } })).s === 500 && D.prepare("SELECT 1 FROM users WHERE id = ?").get(A), "삭제 열쇠가 없으면 안 지운다");
  ok((await act(del)).s === 200 && !D.prepare("SELECT 1 FROM users WHERE id = ?").get(A) && !D.prepare("SELECT 1 FROM books WHERE user_id = ?").get(A), "회원과 단어장이 지워진다");
  const mark = e.LEDGER._db.prepare("SELECT mark, confirmed_at FROM deletions").all();
  ok(mark.length === 1 && mark[0].confirmed_at && mark[0].mark === await deletionMark(e, A), "확정된 삭제 표식이 회원 탈퇴와 같은 값으로 남는다");
  ok((await act({ ...del, uid: B }, { env: { ...e, DELETION_KEY: "other" } })).s === 500 && D.prepare("SELECT 1 FROM users WHERE id = ?").get(B), "앱과 다른 열쇠로는 안 지운다");
  ok(e.LEDGER._db.prepare("SELECT COUNT(*) n FROM write_leases").get().n === 0, "임차증이 남지 않는다");

  // 쪽 넘기기
  for (let i = 0; i < 51; i++) D.prepare("INSERT INTO users (id, provider, provider_subject, session_version, created_at) VALUES (?,?,?,0,?)").run(i.toString(16).padStart(32, "0"), "naver", "p" + i, 1000 + i);
  ok((await page(e, "/members")).includes("/members?p=2") && !(await page(e, "/members?p=2")).includes("p=3") && (await go(e, jwt, "/members?p=-1")).status === 200, "50명씩 넘긴다");
}

// 읽기만 한다 — 쓰는 문장도 회원 표를 읽는 문장도 없다.
const src = readFileSync(new URL("../worker/admin/state.js", import.meta.url), "utf8");
ok(!/\b(INSERT|UPDATE|DELETE|REPLACE)\b/.test(src) && !/\b(FROM|JOIN)\s+(users|books|friendships|sessions)\b/.test(src), "상태 읽기는 쓰지도 회원을 보지도 않는다");
console.log(`관리자 웹 ${n}개 통과`);
