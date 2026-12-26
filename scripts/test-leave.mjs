// 나가는 중 · 탈퇴 일감 · 복구 크론 · 재개 한 묶음. `node scripts/test-leave.mjs`
//
// 비유: 문을 닫다가 정전이 났을 때, 작업표만 보고 이어 닫을 수 있는가. 되돌아 여는 길은 없는가.
// 설계서 시험 142 · 142a~c · 144 · 144a~c · 144f · 150 · 150a · 150c 와 144d · 144e 의 크론 쪽을 잰다.
// ⛔ 못 재는 것: 손님의 탈퇴 요청이 일감을 남기는 쪽(144d · 144e 의 나머지 · 144i · 137 계열)은 그 코드가
//    아직 없다 — 바깥 끊기 제한시간과 주인 표시 시간을 잰 뒤에 만든다(PWA-4 계획서 묶음 6).
import "./_workers-shim.mjs";
import "./_build-contract.mjs";
import assert from "node:assert";
import { readFileSync } from "node:fs";
import worker, { createAccountWithPolicy, newSession, issueTicket, makeResumeTicket, stateTombstone, routeTable, SessionRace }
  from "../worker/index.js";
import { LEAVE, jobAlertCount, recoverJobs } from "../worker/leave.js";
import { runCleanup } from "../worker/cleanup/index.js";
import { CONFIRMED_RETENTION, acquireLease, releaseLease, LEASE_MODES_CLEANUP } from "../worker/ledger.js";
import { withFence, bindActor, ActorGone } from "../worker/fence.js";
import { PROVIDER_KEY_KEEP } from "../worker/cleanup/index.js";
import { APP_FIELD, APP_VERIFIER_HASH_FIELD, APP_SESSION_PATH, APP_TICKET_SLOT } from "../worker/app-contract.js";
import { API_VERSION } from "../worker/api-version.js";
import { makeD1, makeLedger, asRequest } from "./_d1.mjs";

let n = 0;
const t = (m) => { n++; return m; };
const R = (p) => readFileSync(new URL("../" + p, import.meta.url), "utf8");
const ORIGIN = "https://app.test";
const KEY32 = Buffer.from(Uint8Array.from({ length: 32 }, (_, i) => i + 11)).toString("base64url");
const makeEnv = () => ({
  APP_ORIGIN: ORIGIN, STATE_KEY: "state-key-FIXTURE", RL_KEY: "rl-key-FIXTURE", DEV_RATE_LIMIT: "1",
  SIGNUP_STATE_KEY: KEY32, TOMBSTONE_KEY: "tombstone-key-FIXTURE", DELETION_KEY: "deletion-key-FIXTURE",
  SESSION_ENVELOPE_KEY: "envelope-key-FIXTURE", D1_PLAN: "free",
  KAKAO_ID: "id", KAKAO_SECRET: "s", NAVER_ID: "id", NAVER_SECRET: "s", DB: makeD1(), LEDGER: makeLedger(),
});
let seq = 0;
async function mkUser(env, provider = "kakao", sub = "sub" + ++seq) {
  const uid = await asRequest(env, (fe) => createAccountWithPolicy(fe, provider, sub,
    { stateHash: "s" + sub, stateExp: Date.now() + 600e3, occurredAt: Date.now() }));
  return { uid, sub, provider, token: await asRequest(env, (fe) => newSession(fe, uid)) };
}
const q = (db, sql, ...a) => db._db.prepare(sql).get(...a);
const run = (db, sql, ...a) => db._db.prepare(sql).run(...a);
const user = (env, uid) => q(env.DB, "SELECT suspended_at AS s, leaving_at AS l, session_version AS v FROM users WHERE id = ?", uid);
const count = (db, table, where = "1") => q(db, `SELECT COUNT(*) AS n FROM ${table} WHERE ${where}`).n;
const setSeat = (env, uid, seat) => run(env.DB,
  `UPDATE users SET suspended_at = ?, leaving_at = ? WHERE id = ?`, seat === "정지" ? 5 : null, seat === "나가는 중" ? 5 : null, uid);
const addJob = (env, uid, o = {}) => run(env.LEDGER,
  `INSERT INTO deletion_jobs (job_id, user_id, state, unlink_result, owner, owner_until, generation, created_at, updated_at)
   VALUES (?, ?, ?, ?, ?, ?, 0, ?, 0)`, o.id || "job", uid, o.state || "waiting", o.unlink ?? null,
  "guest", o.until ?? 1, o.created ?? Date.now());
const job = (env, id = "job") => q(env.LEDGER, "SELECT * FROM deletion_jobs WHERE job_id = ?", id);
const call = (env, method, path, cookies = {}, body) => {
  const h = { Cookie: Object.entries(cookies).map(([k, v]) => `${k}=${v}`).join("; ") };
  if (method !== "GET") h.Origin = ORIGIN;
  if (body !== undefined) h["Content-Type"] = "application/json";
  return worker.fetch(new Request("https://api.test/api" + path,
    { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) }), env);
};
const cookieOf = (res, name) => (res.headers.getSetCookie().find((c) => c.startsWith(name + "=")) || "")
  .slice(name.length + 1).split(";")[0];
// 운영이 도는 그 함수를 부른다. 로그는 「갈래가 우리 기록에 남나」를 재려고 모은다.
const logs = [];
const quiet = async (fn) => { const l = console.log; console.log = (...a) => logs.push(a.join(" ")); try { return await fn(); } finally { console.log = l; } };
const cron = (env, now = Date.now()) => quiet(() => runCleanup(env, now));
const OWNER = 60_000;

let codes = 0;   // 로그인마다 새 코드다 — 같은 코드는 한 번만 받는다([R-PROV-4] ②)
// `on` 은 제공자 답이 오는 순간 부르는 훅, `app` 은 앱 손님의 검증자 원문이다.
async function login(env, sub, { token = "at", app, on, cbEnv = env } = {}) {
  const real = globalThis.fetch;
  globalThis.fetch = async () => { on?.(); return new Response(JSON.stringify({ access_token: token, id: sub }),
    { headers: { "Content-Type": "application/json" } }); };
  try {
    const start = await call(env, "GET", "/login/kakao?" + (app
      ? `${APP_FIELD}=${API_VERSION}&${APP_VERIFIER_HASH_FIELD}=${await sha(app)}`
      : "return=" + encodeURIComponent(ORIGIN + "/") + "&n=abc"));
    const st = new URL(start.headers.get("Location")).searchParams.get("state");
    return await quiet(() => call(cbEnv, "GET", `/cb/kakao?code=c${++codes}&state=${encodeURIComponent(st)}`, { shh_t: cookieOf(start, "shh_t") }));
  } finally { globalThis.fetch = real; }
}
const sha = async (s) => Buffer.from(await crypto.subtle.digest("SHA-256", Buffer.from(s))).toString("base64url");
// 두 장부의 내용 전부(임차증 · 횟수 세기 제외 — 요청이 오면 언제나 움직이는 칸이다).
// `daily_counts` 는 날마다의 횟수다 — 회원을 가리키는 칸이 없어 「그 계정의 장부」가 아니다(migration-ledger 0010).
const dump = (env) => JSON.stringify([env.DB, env.LEDGER].map((d) => d._db.prepare(
  "SELECT name FROM sqlite_master WHERE type='table' AND name NOT IN ('write_leases','rate_limits','daily_counts') ORDER BY name").all()
  .map(({ name }) => [name, d._db.prepare(`SELECT * FROM ${name}`).all()])));

// ══ 0. 주인 시간이 안 재졌으면 크론은 아무 일감도 안 집는다 ═══════════════
{
  assert.equal(LEAVE.ownerMs, null, t("주인 시간에 값이 들어 있다 — 실측 전에는 비어 있어야 한다(설계서 §25-5)"));
  const env = makeEnv(), a = await mkUser(env);
  addJob(env, a.uid);
  const before = dump(env);
  const out = await cron(env);
  assert.deepEqual(out.leaving, { done: 0, failed: 0 }, t("주인 시간이 비었는데 일감을 집었다"));
  assert.equal(JSON.stringify(job(env)), JSON.stringify(JSON.parse(before)[1].find(([k]) => k === "deletion_jobs")[1][0]), t("일감이 바뀌었다"));
  assert.ok(user(env, a.uid), t("회원 행이 지워졌다"));
  for (const v of [0, -1, "60000", 1.5]) {
    LEAVE.ownerMs = v;
    assert.deepEqual((await cron(env)).leaving, { done: 0, failed: 0 }, t(`주인 시간 ${JSON.stringify(v)} 로 문이 열렸다`));
  }
  LEAVE.ownerMs = null;
  const src = ["worker/index.js", "worker/leave.js", "worker/cleanup/index.js"].map(R).join("\n");
  assert.equal((src.match(/LEAVE\.ownerMs\s*=[^=]/g) || []).length, 0, t("배포물 안에서 주인 시간에 값을 넣는다"));
}

// ══ 144 · 144a · 144c. 복구표의 줄마다 — 사례의 이름은 **설계서 표에서** 뽑는다 ═══════
const plain = (s) => s.replace(/\*\*/g, "").replace(/\s+/g, " ").trim();
const design = R("docs/PWA3_SHARED_API_DESIGN.md");
const at = design.indexOf("**어디서부터 이어 하나");
const rows = design.slice(at, design.indexOf("\n\n⛔", at)).split("\n").filter((l) => /^\| \*\*/.test(l))
  .map((l) => l.split("|").slice(1, 3).map(plain));
// 표의 첫 두 칸 → 그 줄을 만드는 준비와 기대하는 결과 칸. 「그대로」는 아무것도 안 한다는 뜻이다.
const LATE = 1, ALIVE = Date.now() + 3600e3;
const CASES = {
  "대기|아직 정상": [{ seat: "정상" }, "not_called"],
  "대기|나가는 중 · ①의 결과가 비어 있음": [{ seat: "나가는 중" }, "not_called"],
  "대기|나가는 중 · ①의 결과가 부르는 중 · 주인 시간이 아직 남았다": [{ seat: "나가는 중", unlink: "calling", until: ALIVE }, "그대로"],
  "대기|나가는 중 · ①의 결과가 부르는 중 · 주인 시간이 지났다": [{ seat: "나가는 중", unlink: "calling" }, "unknown"],
  "대기|나가는 중 · ①의 결과가 끊겼다 · 분명히 못 끊었다 · 모른다 · 부르지 못했다":
    [["unlinked", "not_unlinked", "unknown", "not_called"].map((unlink) => ({ seat: "나가는 중", unlink })), "준 것"],
  "반쯤|나가는 중": [{ seat: "나가는 중", state: "half", unlink: "unlinked" }, "unlinked"],
  "반쯤|없다(회원 행이 이미 지워졌다)": [{ seat: "없음", state: "half", unlink: "unknown" }, "unknown"],
  "대기|정지": [{ seat: "정지" }, "not_called"],
  "대기 · 반쯤|없다(회원 행이 이미 없다)": [[{ seat: "없음" }, { seat: "없음", state: "half", unlink: "unlinked" }], "아무거나"],
  "완료|없음": [null, "그대로"],
};
assert.deepEqual(rows.map((r) => r.join("|")).sort(), Object.keys(CASES).sort(), t("144a: 복구표의 줄과 사례가 다르다 — 줄이 늘면 사례를 더한다"));

async function setup(c) {
  const env = makeEnv(), a = await mkUser(env), other = await mkUser(env);
  if (c.seat === "없음") run(env.DB, "DELETE FROM users WHERE id = ?", a.uid);
  else setSeat(env, a.uid, c.seat);
  addJob(env, a.uid, { state: c.state, unlink: c.unlink, until: c.until ?? LATE });
  return { env, a, other };
}
// 끝난 모양. 어디서 끊기고 몇 번을 이어 해도 이 하나여야 한다.
function finished({ env, a, other }, label) {
  const j = job(env);
  assert.equal(j.state, "done", t(`${label}: 일감이 안 끝났다(${j.state})`));
  assert.equal(j.user_id, null, t(`${label}: 끝난 일감에 회원 번호가 남았다`));
  assert.ok(j.owner && j.updated_at && j.done_at, t(`${label}: 누가 언제 돌렸는지가 안 남았다`));
  assert.equal(user(env, a.uid), undefined, t(`${label}: 회원 행이 남았다`));
  assert.equal(count(env.DB, "sessions", `user_id = '${a.uid}'`), 0, t(`${label}: 세션이 남았다`));
  assert.equal(count(env.LEDGER, "deletions", "confirmed_at IS NOT NULL"), 1, t(`${label}: 확정된 삭제 표식이 없다 — 복원 때 되살아난다`));
  assert.ok(user(env, other.uid) && count(env.DB, "sessions", `user_id = '${other.uid}'`) === 1, t(`${label}: 남의 계정이 다쳤다`));
}
LEAVE.ownerMs = OWNER;
for (const [name, [spec, want]] of Object.entries(CASES)) {
  if (!spec) continue;                       // 「완료」 줄은 아래에서 끝난 일감에 크론을 한 번 더 돌려 잰다
  for (const c of [].concat(spec)) {
    const label = `144a 「${name}」${c.unlink ? " " + c.unlink : ""}`;
    const s = await setup(c), before = dump(s.env);
    const real = globalThis.fetch; let outside = 0;
    globalThis.fetch = async () => { outside++; throw new Error("no outside calls"); };
    try { await cron(s.env); } finally { globalThis.fetch = real; }
    assert.equal(outside, 0, t(`${label}: 크론이 바깥을 불렀다`));
    if (want === "그대로") {
      assert.equal(JSON.stringify(job(s.env)), JSON.stringify(JSON.parse(before)[1].find(([k]) => k === "deletion_jobs")[1][0]), t(`${label}: 살아 있는 주인의 일감을 건드렸다`));
      assert.ok(user(s.env, s.a.uid), t(`${label}: 회원 행을 지웠다`));
      continue;
    }
    finished(s, label);
    if (want !== "아무거나") assert.equal(job(s.env).unlink_result, want === "준 것" ? c.unlink : want, t(`${label}: 결과 칸이 다르다`));
    const done = JSON.stringify(job(s.env));
    await cron(s.env, Date.now() + OWNER * 2);
    assert.equal(JSON.stringify(job(s.env)), done, t(`${label}: 끝난 일감을 다시 건드렸다(「완료」 줄)`));
  }
}

// ══ 144b · 144g. 어느 질의 직후에 끊겨도 다음 회차가 같은 끝에 닿는다 ═══════════
// 끊긴 자리마다 순서가 지켜졌는지도 본다: 반쯤 표시보다 회원 행이 먼저 사라진 갈래 0.
{
  const cut = (env, k) => {
    let left = k;
    const gate = async (fn) => { if (left-- <= 0) throw new Error("cut"); return fn(); };
    const wrap = (s) => ({ _s: s, bind: (...a) => wrap(s.bind(...a)), first: (c) => gate(() => s.first(c)), all: () => gate(() => s.all()), run: () => gate(() => s.run()) });
    const db = (d) => ({ _db: d._db, prepare: (sql) => wrap(d.prepare(sql)), batch: (l) => gate(() => d.batch(l.map((x) => x._s))) });
    return { env: { ...env, DB: db(env.DB), LEDGER: db(env.LEDGER) }, spent: () => k - left };
  };
  for (const seat of ["정상", "정지"]) {
    let k = 0, whole = false;
    for (; !whole; k++) {
      assert.ok(k < 60, t("144b: 끝나는 자리를 못 찾았다"));
      const s = await setup({ seat });
      const lease = await acquireLease(s.env, LEASE_MODES_CLEANUP);
      const c = cut(s.env, k);
      let out = null;
      try { out = await quiet(() => recoverJobs(withFence(c.env, lease), lease)); } catch { /* 일감을 찾는 질의에서 끊겼다 */ }
      whole = !!out && out.done === 1;
      await releaseLease(s.env, lease);
      const j = job(s.env), u = user(s.env, s.a.uid);
      assert.ok(u || j.state !== "waiting", t(`144g: ${k}번째에서 끊었더니 반쯤 표시 전에 회원 행이 지워졌다`));
      assert.ok(!u || u.l !== null ? true : j.state === "waiting", t(`144b: ${k}번째 — 문을 안 잠갔는데 반쯤으로 갔다`));
      assert.ok(!u || u.l === null || (u.s === null && count(s.env.DB, "sessions", `user_id = '${s.a.uid}'`) === 0),
        t(`144b: ${k}번째 — 나가는 중인데 정지 표시나 세션이 남았다`));
      await cron(s.env, Date.now() + OWNER * 2);
      finished(s, `144b ${seat} ${k}번째`);
    }
    assert.ok(k > 8, t(`144b: 끊어 본 자리가 ${k}개뿐이다 — 끊기가 안 걸린다`));
  }
}

// ══ 늦게 돌아온 옛 주인은 아무것도 못 적는다 · 두 크론이 겹쳐도 하나만 한다 ═══════
{
  const s = await setup({ seat: "정상" });
  const l1 = await acquireLease(s.env, LEASE_MODES_CLEANUP), l2 = await acquireLease(s.env, LEASE_MODES_CLEANUP);
  const [x, y] = await quiet(() => Promise.all([recoverJobs(withFence(s.env, l1), l1), recoverJobs(withFence(s.env, l2), l2)]));
  assert.equal(x.done + y.done, 1, t("두 회차가 같은 일감을 둘 다 끝냈다고 한다"));
  assert.equal(job(s.env).generation, 1, t("빼앗기가 두 번 됐다"));
  finished(s, "겹친 두 회차");

  // 옛 주인이 멈춘 사이 다른 회차가 빼앗았다 — 옛 주인의 다음 쓰기는 0행이고 실패로 끝난다.
  const z = await setup({ seat: "정상" });
  const lz = await acquireLease(z.env, LEASE_MODES_CLEANUP);
  let stolen = false;
  const steal = { ...z.env, DB: { ...z.env.DB, prepare: (sql) => z.env.DB.prepare(sql), batch: async (l) => {
    const r = await z.env.DB.batch(l);
    if (!stolen) { stolen = true; run(z.env.LEDGER, "UPDATE deletion_jobs SET owner = 'other', generation = generation + 1, owner_until = ?", ALIVE); }
    return r;
  } } };
  const r = await quiet(() => recoverJobs(withFence(steal, lz), lz));
  assert.deepEqual([stolen, r.failed, job(z.env).state, job(z.env).owner, job(z.env).fail_streak], [true, 1, "waiting", "other", 0],
    t("빼앗긴 옛 주인이 일감을 옮겼거나 새 주인의 실패로 셌다"));
  assert.ok(user(z.env, z.a.uid), t("빼앗긴 옛 주인이 회원 행을 지웠다"));
}

// ══ 144f. 경보 — 연속 3회 실패 또는 세 시간 ══════════════════════════════
{
  const HOUR = 3600e3, now0 = Date.now();
  const s = await setup({ seat: "나가는 중" });
  run(s.env.LEDGER, "UPDATE deletion_jobs SET created_at = ?", now0);
  const block = (on) => s.env.LEDGER._db.exec(on
    ? "CREATE TRIGGER stop_half BEFORE UPDATE OF state ON deletion_jobs WHEN NEW.state <> OLD.state BEGIN SELECT RAISE(ABORT, 'blocked'); END" : "DROP TRIGGER stop_half");
  block(true);
  for (let i = 1; i <= 3; i++) {
    const now = now0 + i * OWNER * 2;
    const out = await cron(s.env, now);
    assert.equal(out.leaving.failed, 1, t("144f: 실패가 안 세졌다"));
    assert.equal(job(s.env).fail_streak, i, t(`144f: ${i}번째 실패 수가 다르다`));
    assert.equal(await jobAlertCount(s.env, now), i >= 3 ? 1 : 0, t(`144f: 실패 ${i}회의 경보가 다르다`));
  }
  assert.ok(!("error" in (await cron(s.env, now0 + OWNER * 8))), t("144f: 일감 하나의 실패가 정리 회차를 멈췄다"));
  // 나아가면 0 으로 돌아간다 — 반쯤까지만 가게 하고 회원 행 지우기를 막는다.
  block(false);
  const s2 = await setup({ seat: "나가는 중" });
  run(s2.env.LEDGER, "UPDATE deletion_jobs SET created_at = ?, fail_streak = 2", now0);
  s2.env.DB._db.exec("CREATE TRIGGER keep_user BEFORE DELETE ON users BEGIN SELECT RAISE(ABORT, 'blocked'); END");
  await cron(s2.env, now0 + 10);
  assert.deepEqual([job(s2.env).state, job(s2.env).fail_streak], ["half", 1], t("144f: 한 칸 나아갔는데 연속 실패가 안 끊겼다"));
  assert.equal(await jobAlertCount(s2.env, now0 + 3 * HOUR - 1), 0, t("144f: 세 시간 전에 울렸다"));
  assert.equal(await jobAlertCount(s2.env, now0 + 3 * HOUR), 1, t("144f: 세 시간째에 안 울린다"));
  assert.equal(await jobAlertCount(s2.env, now0 + 900 * HOUR), 1, t("144f: 안 끝났는데 경보가 꺼졌다"));
  // 안 끝난 일감은 아무리 오래돼도 안 지워지고, 끝난 일감은 보유기간 뒤에 지워진다.
  LEAVE.ownerMs = null;
  await cron(s2.env, now0 + CONFIRMED_RETENTION * 3);
  assert.equal(count(s2.env.LEDGER, "deletion_jobs"), 1, t("144f: 안 끝난 일감을 치웠다"));
  LEAVE.ownerMs = OWNER;
  const f = await setup({ seat: "정상" });
  await cron(f.env);
  await cron(f.env, job(f.env).done_at + CONFIRMED_RETENTION);
  assert.equal(count(f.env.LEDGER, "deletion_jobs"), 1, t("끝난 일감을 보유기간 안에 치웠다"));
  await cron(f.env, job(f.env).done_at + CONFIRMED_RETENTION + 1);
  assert.equal(count(f.env.LEDGER, "deletion_jobs"), 0, t("끝난 일감이 보유기간 뒤에도 남는다"));
}

// ══ 142a. 나가는 중에서 돌아오는 화살표가 소스에 없다 ═══════════════════════
{
  const src = ["worker/index.js", "worker/leave.js", "worker/note.js", "worker/ops.js", "worker/ledger.js", "worker/cleanup/index.js"].map((f) => R(f).replace(/^\s*(\/\/|\*).*$/gm, "")).join("\n");
  const sets = [...src.matchAll(/UPDATE users SET([\s\S]*?)WHERE/g)].map((m) => m[1]).filter((s) => /leaving_at/.test(s));
  assert.deepEqual(sets.map((s) => (s.match(/leaving_at\s*=\s*[^,]+/) || [""])[0].trim()), ["leaving_at = ?"], t("142a: 나가는 중을 쓰는 문장이 옮기는 문장 하나가 아니다"));
  assert.ok(/leaving_at = \?, suspended_at = NULL/.test(sets[0]), t("142a: 나가는 중으로 옮길 때 정지 표시를 안 비운다"));
}

// ══ 142 · 142b · 142c. 라우트 표의 문을 **전부** 두드린다 ══════════════════════
{
  const PATHS = (uid) => [["/health"], ["/ready"], ["/policies"], ["/login/kakao"], ["/signup/human"], ["/signup/idv"], ["/signup/terms"], ["/signup/finish"],
    ["/cb/kakao"], ["/app/return"], ["/app/session"], ["/session"], ["/book"], ["/me"], ["/me/nickname"], ["/me/export"], ["/me/suspend"], ["/me/resume"],
    ["/friends"], ["/friends/code/ensure"], ["/friends/code"], [`/friends/${uid}/book`], [`/friends/${uid}`]].flat();
  const doors = (uid) => {
    const out = [], left = new Set(routeTable().map((r) => r.src));
    for (const { src, methods } of routeTable()) {
      const p = PATHS(uid).find((x) => new RegExp(src.slice(1, -1)).test(x));
      if (p) { left.delete(src); for (const m of methods) out.push([m, p]); }
    }
    assert.deepEqual([...left], [], t("142b: 두드릴 주소가 없는 문이 있다 — 새 문이 생기면 주소를 더한다"));
    return out;
  };
  for (const seat of ["나가는 중", "정지"]) {
    const env = makeEnv(), a = await mkUser(env), b = await mkUser(env, "kakao", "friend");
    run(env.DB, "INSERT INTO books (user_id, words, nickname, version, updated_at) VALUES (?, '[\"비밀낱말\"]', '비밀별명', 1, 1)", a.uid);
    run(env.DB, "INSERT INTO friendships (requester_id, addressee_id, pair_key, status, created_at, accepted_at) VALUES (?, ?, ?, 'accepted', 1, 2)",
      a.uid, b.uid, [a.uid, b.uid].sort().join("|"));
    // 옛 자격: 살아남은 세션(경합을 흉내낸다) · 나가는 중이 되기 전에 받은 재개 티켓.
    const v = user(env, a.uid).v;
    const ticket = await makeResumeTicket(env, a.uid, "kakao", a.sub, seat === "정지" ? v - 1 : v);
    setSeat(env, a.uid, seat);
    const before = dump(env), jar = { shh_s: a.token, shh_rz: ticket };
    for (const [m, p] of doors(b.uid)) {
      if (seat === "정지" && p === "/session") continue;   // 정지에서 열어 둔 한 자리(로그아웃) — test-rights E3
      const res = await quiet(() => call(env, m, p, jar, m === "GET" ? undefined : {}));
      const text = await res.text();
      assert.ok(!/비밀낱말|비밀별명/.test(text) && !text.includes(a.uid) && !text.includes(a.sub), t(`142b: ${seat} · ${m} ${p} 가 그 계정의 값을 말한다`));
      assert.ok(!cookieOf(res, "shh_s"), t(`142b: ${seat} · ${m} ${p} 가 세션을 준다`));
      assert.equal(dump(env), before, t(`142b: ${seat} · ${m} ${p} 가 장부를 바꿨다`));
    }
    // 제공자 로그인까지 통과한 콜백.
    const cb = await login(env, a.sub);
    assert.equal(new URL(cb.headers.get("Location")).hash.slice(0, 14), seat === "정지" ? "#login=suspend" : "#login=leaving", t(`142: ${seat} 로그인의 답이 다르다`));
    assert.ok(!cookieOf(cb, "shh_s"), t(`142: ${seat} 인데 세션이 나왔다`));
    assert.equal(!!cookieOf(cb, "shh_rz"), seat === "정지", t(`142: ${seat} 의 재개 티켓이 다르다`));
    // 친구에게도 별명 · 단어가 안 나간다.
    const list = await (await call(env, "GET", "/friends", { shh_s: b.token })).text();
    assert.ok(!/비밀낱말|비밀별명/.test(list) && list.includes(a.uid), t(`142: ${seat} 인 친구의 별명이 보인다`));
    assert.equal((await quiet(() => call(env, "GET", `/friends/${a.uid}/book`, { shh_s: b.token }))).status, 404, t(`142: ${seat} 인 친구의 단어장이 열린다`));
    // 초대 코드만 아는 남 · 이미 친구인 사람 · 받은 요청을 수락하는 사람 — 상대 한 명을 답하는 네 갈래 전부.
    run(env.DB, "INSERT INTO invite_codes (code, user_id, created_at) VALUES ('leakcode0001', ?, 1)", a.uid);
    for (const [who, rel] of [["친구", "accepted"], ["보낸 요청", "sent"], ["받은 요청", "got"], ["남", null]]) {
      const c = await mkUser(env);
      const [from, to] = rel === "got" ? [a.uid, c.uid] : [c.uid, a.uid];
      if (rel) run(env.DB, "INSERT INTO friendships (requester_id, addressee_id, pair_key, status, created_at, accepted_at) VALUES (?, ?, ?, ?, 1, ?)",
        from, to, [a.uid, c.uid].sort().join("|"), rel === "accepted" ? "accepted" : "pending", rel === "accepted" ? 2 : null);
      const ask = rel === "got" ? ["PUT", `/friends/${a.uid}`, {}] : ["POST", "/friends", { code: "leakcode0001" }];   // 받은 요청은 수락한다
      const res = await quiet(() => call(env, ask[0], ask[1], { shh_s: c.token }, ask[2]));
      assert.equal(res.status, 200, t(`142b: ${seat} · ${who} 갈래의 답이 200 이 아니다 — 새는지 재지 못한다`));
      const { friend } = await res.json();
      assert.ok(friend.uid === a.uid && friend.name === "" && !friend.count, t(`142b: ${seat} 인 사람의 별명 · 개수가 ${who}에게 나갔다(${JSON.stringify(friend)})`));
    }
    // 142c — 정리 크론도 자리를 정상으로 못 돌린다.
    await cron(env);
    const u = user(env, a.uid);
    assert.ok(seat === "정지" ? u.s !== null : u.l !== null, t(`142c: ${seat} 에서 정상으로 돌아갔다`));
  }
  // 요청 초입을 지난 뒤에 나가는 중이 됐다 — 세대가 그대로여도 문장마다 막힌다(142b 의 늦은 요청).
  {
    const env = makeEnv(), a = await mkUser(env), v = user(env, a.uid).v;
    run(env.DB, "INSERT INTO books (user_id, words, version, updated_at) VALUES (?, '[]', 1, 1)", a.uid);
    setSeat(env, a.uid, "나가는 중");
    await assert.rejects(asRequest(env, async (fe) => {
      bindActor(fe, { uid: a.uid, gen: v });
      return fe.DB.prepare("SELECT words FROM books WHERE user_id = ? AND {FENCE}").bind(a.uid).first();
    }), (e) => e instanceof ActorGone && e.reason === "stale", t("142b: 늦은 요청이 나가는 중인 계정을 읽었다"));
    await assert.rejects(asRequest(env, (fe) => newSession(fe, a.uid, v)), SessionRace, t("142: 나가는 중인데 세션을 냈다"));
    await assert.rejects(asRequest(env, (fe) => issueTicket(fe, { uid: a.uid, gen: v, nonce: "v".repeat(43), back: ORIGIN + "/api/app/return" }, "kakao")),
      SessionRace, t("142: 나가는 중인데 앱 번호표를 냈다"));
  }
  // 살아 있는 일감이 있으면 자리가 아직 정상 · 정지여도 아무것도 안 낸다([R-ST-10] ②).
  for (const seat of ["정상", "정지"]) {
    const env = makeEnv(), a = await mkUser(env);
    setSeat(env, a.uid, seat); addJob(env, a.uid, { until: ALIVE });
    const cb = await login(env, a.sub);
    assert.match(cb.headers.get("Location"), /#login=leaving$/, t(`142: 일감이 있는 ${seat} 계정의 로그인 답이 다르다`));
    assert.ok(!cookieOf(cb, "shh_s") && !cookieOf(cb, "shh_rz"), t(`142: 일감이 있는 ${seat} 계정에 자격을 냈다`));
    if (seat === "정상") {
      const before = dump(env), del = await call(env, "DELETE", "/me", { shh_s: a.token });
      assert.deepEqual([del.status, (await del.json()).code, del.headers.get("Retry-After")], [503, "delete_in_progress", null], t("R-ERR-5: 이미 시작된 탈퇴의 답이 다르다"));
      assert.equal(dump(env), before, t("R-ERR-5: 새 탈퇴 절차가 시작됐다"));
    } else {
      const tk = await makeResumeTicket(env, a.uid, "kakao", a.sub, user(env, a.uid).v), before = dump(env);
      const r = await call(env, "POST", "/me/resume", { shh_rz: tk });
      assert.deepEqual([r.status, (await r.json()).code, dump(env) === before], [503, "delete_in_progress", true], t("R-RES-1 ③: 일감이 있는데 재개가 티켓을 썼다"));
    }
  }
}

// ══ 150 · 150a · 150c. 재개는 셋 다 되거나 셋 다 안 된다 ══════════════════════
{
  const fresh = async () => {
    const env = makeEnv(), a = await mkUser(env);
    run(env.DB, "DELETE FROM sessions"); setSeat(env, a.uid, "정지");
    const v = user(env, a.uid).v;
    return { env, a, v, tk: (o = {}, now) => makeResumeTicket(env, a.uid, o.p || "kakao", o.sub || a.sub, o.gen ?? v, now) };
  };
  const resume = (env, tk) => quiet(() => call(env, "POST", "/me/resume", { shh_rz: tk }));
  // 성공 하나.
  const s = await fresh(), one = await s.tk();
  const marks = (env) => env.DB._db.prepare("SELECT * FROM consumed_signup_states WHERE kind = 'resume'").all();
  const ok = await resume(s.env, one);
  assert.equal(ok.status, 200, t("150: 재개가 안 된다"));
  assert.deepEqual([user(s.env, s.a.uid).s, count(s.env.DB, "sessions"), marks(s.env).length], [null, 1, 1], t("150: 셋이 함께 생기지 않았다"));
  assert.equal(marks(s.env)[0].state_hash, await stateTombstone(s.env, one), t("150a: 표식의 이름이 티켓의 요약이 아니다"));
  assert.ok(!JSON.stringify(marks(s.env)).includes(one), t("150a: 티켓 원문이 저장됐다"));
  assert.equal((await call(s.env, "GET", "/me", { shh_s: cookieOf(ok, "shh_s") })).status, 200, t("150: 재개로 받은 세션이 안 통한다"));
  // 세 문장 하나하나를 실패하게 하면 아무것도 안 남고, 그 뒤 같은 티켓으로 된다.
  for (const [table, op] of [["consumed_signup_states", "INSERT"], ["sessions", "INSERT"], ["users", "UPDATE"]]) {
    const x = await fresh(), tk = await x.tk(), before = dump(x.env);
    x.env.DB._db.exec(`CREATE TRIGGER boom BEFORE ${op} ON ${table} BEGIN SELECT RAISE(ABORT, 'boom'); END`);
    assert.equal((await resume(x.env, tk)).status, 500, t(`150: ${table} 실패가 성공으로 보인다`));
    assert.equal(dump(x.env), before, t(`150: ${table} 에서 끊겼는데 앞의 것이 남았다`));
    x.env.DB._db.exec("DROP TRIGGER boom");
    assert.equal((await resume(x.env, tk)).status, 200, t(`150: ${table} 실패 뒤 같은 티켓으로 못 한다`));
  }
  // 안 되는 갈래 — 답은 글자까지 같고 갈래는 우리 기록에만 있다.
  const GONE = {
    used: async (x) => { const tk = await x.tk(); await resume(x.env, tk); return tk; },
    too_late: (x) => x.tk({}, Date.now() - 3600e3),
    bad_seal: async (x) => (await x.tk()).slice(0, -4) + "AAAA",
    old_generation: async (x) => { const tk = await x.tk(); run(x.env.DB, "UPDATE users SET session_version = session_version + 1"); return tk; },
    not_suspended: async (x) => { const tk = await x.tk(); setSeat(x.env, x.a.uid, "정상"); return tk; },
    no_account: async (x) => { const tk = await x.tk(); run(x.env.DB, "DELETE FROM users"); return tk; },
    other_subject: (x) => x.tk({ sub: "someone-else" }),
  };
  const seen = new Set();
  for (const [why, make] of Object.entries(GONE)) {
    const x = await fresh(), tk = await make(x), before = dump(x.env);
    logs.length = 0;
    const r = await resume(x.env, tk), body = await r.text();
    seen.add(JSON.stringify([r.status, body, r.headers.getSetCookie()]));
    assert.ok(logs.some((l) => l === `[resume] expired ${why}`), t(`150c: 「${why}」 갈래가 우리 기록에 없다(${logs})`));
    assert.ok(!body.includes(why), t(`150c: 「${why}」 가 답에 실렸다`));
    assert.equal(dump(x.env), before, t(`150: 「${why}」 가 장부를 바꿨다`));
  }
  assert.equal(seen.size, 1, t("150: 갈래마다 답이 다르다"));
  const [status, body, cookies] = JSON.parse([...seen][0]);
  assert.deepEqual([status, JSON.parse(body).code], [401, "resume_expired"], t("150: 안 되는 답이 다르다"));
  assert.match(cookies.join(), /shh_rz=;/, t("150: 못 쓰는 티켓을 기기에 남긴다"));
  // 이미 정상인데 같은 표식이 있는 계정에 세션이 하나 더 생기지 않는다(문장 순서의 까닭).
  const y = await fresh(), ty = await y.tk();
  await resume(y.env, ty); await resume(y.env, ty);
  assert.equal(count(y.env.DB, "sessions"), 1, t("150: 쓴 티켓을 다시 냈더니 세션이 더 생겼다"));
  // 동시에 둘 — 같은 티켓 · 세대가 같은 다른 티켓.
  for (const same of [true, false]) {
    const x = await fresh(), t1 = await x.tk(), t2 = same ? t1 : await x.tk();
    const st = (await quiet(() => Promise.all([t1, t2].map((k) => call(x.env, "POST", "/me/resume", { shh_rz: k }))))).map((r) => r.status).sort();
    assert.deepEqual([st, count(x.env.DB, "sessions"), marks(x.env).length], [[200, 401], 1, 1], t(`150: 동시에 낸 ${same ? "같은" : "다른"} 티켓 둘의 결과가 다르다`));
  }
  // 읽기 뒤에 크론이 먼저 나가는 중으로 옮겼으면 묶음은 0행이고 답은 「아직 안 끝났다」다.
  const w = await fresh(), tw = await w.tk();
  const late = { ...w.env, DB: { ...w.env.DB, prepare: (sql) => w.env.DB.prepare(sql), batch: async (l) => {
    setSeat(w.env, w.a.uid, "나가는 중"); run(w.env.DB, "UPDATE users SET session_version = session_version + 1"); return w.env.DB.batch(l); } } };
  const rw = await resume(late, tw);
  assert.deepEqual([rw.status, (await rw.json()).code, marks(w.env).length, count(w.env.DB, "sessions")], [503, "delete_in_progress", 0, 0], t("144e: 크론이 이긴 뒤의 재개가 다르다"));
}
LEAVE.ownerMs = null;

// ══ 맡아 둔 제공자 열쇠와 마지막 방문 날짜 — 시험 119a~c · 120a · 155 의 열쇠 · 날짜 갈래 ══════════
{
  const PTK = Buffer.alloc(32, 77).toString("base64url"), RAW = "provider-access-key-RAW-1";
  const kEnv = (extra = {}) => ({ ...makeEnv(), PROVIDER_TOKEN_KEY: PTK, ...extra });
  const held = (env, uid) => ({ ...q(env.DB, "SELECT provider_token_enc AS k, provider_token_key_version AS v, last_login_at AS d FROM users WHERE id = ?", uid) });
  const NONE = { k: null, v: null, d: null };
  const open = async (enc, key, provider = "kakao") => {
    const [v, iv, ct] = enc.split("."), b = (s) => Buffer.from(s, "base64url");
    const k = await crypto.subtle.importKey("raw", b(key), { name: "AES-GCM" }, false, ["decrypt"]);
    return Buffer.from(await crypto.subtle.decrypt({ name: "AES-GCM", iv: b(iv),
      additionalData: Buffer.from(`${v}|provider-key|${provider}|${ORIGIN}`) }, k, b(ct))).toString();
  };
  const fresh = (h, from, to) => h.v === "k1" && h.d >= from && h.d <= to;
  const mk = async (seat, extra) => { const env = kEnv(extra), a = await mkUser(env); run(env.DB, "DELETE FROM sessions"); if (seat) setSeat(env, a.uid, seat); return { env, a }; };

  // ── 다음 표를 내는 세 갈래(웹 세션 · 앱 번호표 · 재개 티켓)에서 열쇠와 날짜가 함께 적힌다 ──
  for (const [seat, app, has] of [[null, null, (e, r) => count(e.DB, "sessions") === 1 && cookieOf(r, "shh_s")],
                                  [null, "V".repeat(43), (e, r) => count(e.DB, "app_handoff_tickets") === 1 && r.headers.get("Location").includes(APP_TICKET_SLOT)],
                                  ["정지", null, (e, r) => cookieOf(r, "shh_rz") && count(e.DB, "sessions") === 0],
                                  ["정지", "V".repeat(43), (e, r) => cookieOf(r, "shh_rz") && count(e.DB, "app_handoff_tickets") === 0]]) {
    const name = `${seat || "정상"} · ${app ? "앱" : "웹"}`;
    const { env, a } = await mk(seat), from = Date.now();
    logs.length = 0;
    const r = await login(env, a.sub, { token: RAW, app });
    assert.ok(has(env, r), t(`155: ${name} 갈래가 다음 표를 안 냈다(${r.status} ${r.headers.get("Location")})`));
    const h = held(env, a.uid);
    assert.ok(h.k && fresh(h, from, Date.now()), t(`155: ${name} 갈래에서 열쇠 · 판 번호 · 날짜가 함께 안 적혔다(${JSON.stringify(h)})`));
    assert.equal(await open(h.k, PTK), RAW, t(`120a: ${name} — 잠금 열쇠로 풀어도 제공자가 준 열쇠가 아니다`));
    for (const other of [KEY32, Buffer.alloc(32, 78).toString("base64url")])
      await assert.rejects(open(h.k, other), t(`120a: ${name} — 다른 용도의 열쇠로 풀렸다`));
    await assert.rejects(open(h.k, PTK, "naver"), t(`120a: ${name} — 다른 제공자의 열쇠로 풀렸다`));
    assert.ok(!dump(env).includes(RAW) && !logs.join("\n").includes(RAW) && !(await r.clone().text()).includes(RAW)
      && ![...r.headers].flat().join().includes(RAW), t(`120a: ${name} — 열쇠 원문이 장부 · 기록 · 답에 있다`));
    // 앱이 번호표를 세션으로 바꿔도, 정지 회원이 재개해도 날짜는 그대로다 — 다음 표를 낸 때만 센다.
    if (app && !seat) {
      const rc = decodeURIComponent(r.headers.get("Location").split("#" + APP_TICKET_SLOT + "=")[1]);
      const ex = await worker.fetch(new Request("https://api.test/api" + APP_SESSION_PATH, { method: "POST",
        headers: { Origin: ORIGIN, "Content-Type": "application/json", [APP_FIELD]: API_VERSION },
        body: JSON.stringify({ rc, verifier: app, provider: "kakao" }) }), env);
      assert.equal(ex.status, 200, t("119a: 번호표 교환이 실패했다"));
    }
    if (seat) assert.equal((await quiet(() => call(env, "POST", "/me/resume", { shh_rz: cookieOf(r, "shh_rz") }))).status, 200, t("119a: 재개가 실패했다"));
    assert.deepEqual(held(env, a.uid), h, t(`119a: ${name} — 표를 쓴 요청이 날짜나 열쇠를 바꿨다`));
  }

  // ── 잠글 열쇠가 없거나 모양이 틀리면 아무것도 안 적고 로그인은 그대로다 ──
  for (const bad of [undefined, "", "!!!", Buffer.alloc(31, 1).toString("base64url")]) for (const seat of [null, "정지"]) {
    const { env, a } = await mk(seat, { PROVIDER_TOKEN_KEY: bad });
    const r = await login(env, a.sub, { token: RAW });
    assert.ok(cookieOf(r, seat ? "shh_rz" : "shh_s"), t(`R-PROV-1: 잠금 열쇠가 「${bad}」 일 때 ${seat || "정상"} 로그인이 막혔다`));
    assert.deepEqual(held(env, a.uid), NONE, t(`R-PROV-1: 잠금 열쇠가 「${bad}」 인데 무엇인가 적었다`));
  }

  // ── 나가는 중 · 살아 있는 일감이면 아무것도 안 적는다 ──
  for (const how of ["자리", "일감"]) {
    const { env, a } = await mk(how === "자리" ? "나가는 중" : null);
    if (how === "일감") addJob(env, a.uid);
    const before = dump(env), r = await login(env, a.sub, { token: RAW });
    assert.match(r.headers.get("Location"), /#login=leaving$/, t(`155: 나가는 중(${how})인데 다른 답이다`));
    // 남는 것은 로그인 코드의 지문 한 줄뿐이다 — 누구의 것인지 적히지 않는다. 그것을 빼면 그대로다.
    const marks = env.DB._db.prepare("DELETE FROM consumed_signup_states WHERE state_hash <> ? RETURNING kind, idv_claimed_at").all("s" + a.sub);
    assert.deepEqual(marks.map((m) => ({ ...m })), [{ kind: "legacy", idv_claimed_at: null }], t(`155: 나가는 중(${how})의 표식이 코드 지문 하나가 아니다`));
    assert.equal(dump(env), before, t(`155: 나가는 중(${how})인데 장부가 바뀌었다`));
  }

  // ── 자격을 읽은 뒤 자리가 바뀌면 표도 열쇠도 0 이다 ──
  // 일감을 읽는 질의가 자격을 읽은 바로 다음이라, 그 순간에 다른 요청이 자리를 바꾼 것으로 만든다.
  for (const [seat, app, change] of [[null, null, "session_version = session_version + 1"], [null, "V".repeat(43), "suspended_at = 9"],
                                     ["정지", null, "suspended_at = NULL"], ["정지", null, "session_version = session_version + 1"],
                                     ["정지", null, "leaving_at = 9"]]) {
    const { env, a } = await mk(seat);
    const cbEnv = { ...env, LEDGER: { ...env.LEDGER, prepare: (sql) => {
      if (/FROM deletion_jobs/.test(sql)) run(env.DB, `UPDATE users SET ${change} WHERE id = ?`, a.uid);
      return env.LEDGER.prepare(sql); } } };
    const r = await login(env, a.sub, { token: RAW, app, cbEnv });
    assert.deepEqual([held(env, a.uid), count(env.DB, "sessions"), count(env.DB, "app_handoff_tickets"), cookieOf(r, "shh_s"), cookieOf(r, "shh_rz")],
      [NONE, 0, 0, "", ""], t(`R-PROV-1: ${seat || "정상"} 회원이 「${change}」 뒤에 표나 열쇠를 얻었다`));
    assert.match(r.headers.get("Location"), app ? /#e=session_stale$/ : /#login=fail$/, t(`R-PROV-1: 「${change}」 뒤의 답이 다르다`));
  }

  // ── 묶음의 한 문장이 실패하면 전부 그대로다 ──
  for (const [seat, app] of [[null, null], [null, "V".repeat(43)], ["정지", null]]) {
    const { env, a } = await mk(seat);
    env.DB._db.exec("CREATE TRIGGER boom BEFORE UPDATE OF last_login_at ON users BEGIN SELECT RAISE(ABORT, 'boom'); END");
    const r = await login(env, a.sub, { token: RAW, app });
    assert.deepEqual([r.status, held(env, a.uid), count(env.DB, "sessions"), count(env.DB, "app_handoff_tickets"), cookieOf(r, "shh_s"), cookieOf(r, "shh_rz")],
      [500, NONE, 0, 0, "", ""], t(`155: ${seat || "정상"} ${app ? "앱" : "웹"} — 묶음이 반만 됐다`));
  }

  // ── 119a: 날짜를 적는 자리는 정해진 셋뿐이고, 언제나 세 칸을 함께 만진다 ──
  const COLS = ["provider_token_enc", "provider_token_key_version", "last_login_at"];
  const writes = [];
  for (const f of ["index", "note", "leave", "ledger", "fence", "cleanup/index"])
    for (const [, sql] of R(`worker/${f}.js`).matchAll(/`([^`]*)`/g))
      if (/^\s*(UPDATE users|INSERT INTO users)/.test(sql) && COLS.some((c) => (sql.split(/\bWHERE\b/)[0]).includes(c)))
        writes.push([f, /^\s*INSERT/.test(sql) ? "가입" : /last_login_at = NULL/.test(sql) ? "비움" : "방문", COLS.filter((c) => sql.split(/\bWHERE\b/)[0].includes(c)).length]);
  assert.deepEqual(writes, [["index", "방문", 3], ["index", "가입", 3], ["cleanup/index", "비움", 3]], t("119a: 열쇠 · 날짜를 적는 문장이 정해진 셋이 아니거나 한쪽만 만진다"));
  {
    const env = kEnv(), a = await mkUser(env);
    run(env.DB, "UPDATE users SET provider_token_enc='k1.a.b', provider_token_key_version='k1', last_login_at=1234567 WHERE id=?", a.uid);
    const h = held(env, a.uid);
    for (const [m, p, b] of [["GET", "/book"], ["PUT", "/book", { words: ["사랑"], updated: 1 }], ["GET", "/friends"], ["POST", "/logout"]])
      { await quiet(() => call(env, m, p, { shh_s: a.token }, b)); assert.deepEqual(held(env, a.uid), h, t(`119a: ${m} ${p} 가 날짜를 바꿨다`)); }
    // 다음 표를 못 낸 콜백도 날짜를 안 만진다.
    await login(env, a.sub, { token: "" });
    assert.deepEqual(held(env, a.uid), h, t("119a: 제공자가 열쇠를 안 준 콜백이 날짜를 바꿨다"));
  }

  // ── 119b · 119c: 30일을 넘긴 열쇠만 버리고 세션은 산다 ──
  const DAY = 86400e3, now = Date.now();
  assert.equal(PROVIDER_KEY_KEEP, 30 * DAY, t("119b: 보관 기간이 30일이 아니다"));
  for (const [age, gone] of [[30 * DAY - 1, false], [30 * DAY, false], [30 * DAY + 1, true]]) {
    const env = kEnv(), a = await mkUser(env);
    run(env.DB, "UPDATE users SET provider_token_enc='k1.a.b', provider_token_key_version='k1', last_login_at=? WHERE id=?", now - age, a.uid);
    const h = held(env, a.uid);
    if (gone) {
      env.DB._db.exec("CREATE TRIGGER boom BEFORE UPDATE OF last_login_at ON users BEGIN SELECT RAISE(ABORT, 'boom'); END");
      await assert.rejects(cron(env, now), t("119c: 정리 문장이 실패했는데 성공이라 했다"));
      assert.deepEqual(held(env, a.uid), h, t("119c: 실패한 정리가 한쪽만 비웠다"));
      env.DB._db.exec("DROP TRIGGER boom");
      run(env.LEDGER, "DELETE FROM write_leases");
    }
    await cron(env, now);
    assert.deepEqual(held(env, a.uid), gone ? NONE : h, t(`119b: 마지막 방문 ${age}ms 뒤의 정리가 다르다`));
    assert.equal(count(env.DB, "sessions"), 1, t("119b: 열쇠를 버리며 세션을 건드렸다"));
    assert.equal((await quiet(() => call(env, "GET", "/book", { shh_s: a.token }))).status, 200, t("119b: 열쇠를 버린 뒤 세션이 안 통한다"));
    if (gone) {   // 오래된 회원이 다시 오면 새 열쇠와 날짜가 남고, 이어 도는 정리가 그것을 안 지운다.
      run(env.DB, "UPDATE users SET provider_token_enc='k1.a.b', provider_token_key_version='k1', last_login_at=? WHERE id=?", now - age, a.uid);
      await login(env, a.sub, { token: RAW }); await cron(env);
      assert.equal(await open(held(env, a.uid).k, PTK), RAW, t("155: 다시 온 회원의 새 열쇠를 정리가 지웠다"));
    }
  }
}
console.log(`test-leave: ${n}개 통과 — 복구표 ${rows.length}줄(설계서에서 뽑음) · 질의마다 끊고 잇기 · 빼앗긴 주인 · 경보 3회/3시간 · `
  + "나가는 중의 문 전수 · 재개 한 묶음과 갈래 · 제공자 열쇠와 방문일(세 갈래 · 경합 · 30일)");
