// 가입 표식 표 다시 짜기(주 장부 `0010`) — 공사 도구. 계획서 §11 · 설계서 §9-2 ㄱ · 규칙 [R-MIG-1].
//
// 왜 보통 공사 폴더(`migrations/`)에 파일로 두지 않나(결정6-가): 보통 공사 명령은 폴더에서 안 돌린
// 파일을 차례로 돌린다 — 거기 두면 자물쇠도 세대 확인도 없이 돈다. 그리고 묶음의 첫 문장이 실행마다
// 다른 자물쇠 세대와 대조해야 해서 파일에 값을 박을 수 없다. 그래서 도면과 일지가 이 도구 안에 있다.
//
// ⛔ **두 값이 기록되기 전에는 시작하지 않는다**(설계서 §9-2 ㄱ · §13 뒤 단계 표): 공사 자물쇠 만료와
//    원격 장부의 「세대가 틀린 묶음은 통째로 되돌려진다」 증명. 둘 다 아래 상수이고 2026-12-24 에 정했다
//    (회의 41 · 사용자 결정). ⚠️ 채워졌다고 운영에서 돌려도 된다는 뜻이 아니다 — 승인은 그때마다 따로 받는다.
// 시작 조건은 전부 자물쇠 잡기 **전에** 본다 — 조건이 안 되면 실제 장부에 공사 자물쇠가 생기지 않는다.
// 남은 공사 자물쇠는 만료 경보만 울리고 **사람이 넘겨받는다**(`runTakeover` · 계획서 §12 · 4-0e).
import { randomBytes } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { acquireBarrier, releaseBarrier, barrierIsMine, markDrained, takeoverBarrier } from "../worker/ops.js";
import { readConfig, makeCliEnv, realRunner, verifyBackup, nodeOk, MIN_NODE } from "./backup.mjs";

export const REBUILD_NAME = "0010_signup_marks_rebuild";
// 공사 자물쇠 만료 10분 — 연습용 장부에서 도구 전체가 59.9초 걸렸고(계획서 근거 M96) 그 열 배쯤으로 **고른** 값이다.
// 자물쇠를 잡은 때가 아니라 **도구를 켠 때**부터 센다(풀어 보기까지 든다). ⚠️ 지나도 공사는 멈추지 않는다 — 경보가
// 울리고 그때부터 사람이 넘겨받을 수 있을 뿐이다. 장애가 이 안에 끝난다는 뜻도 아니다. 사본 값을 빌리지 않는다.
export const REBUILD_BARRIER_TTL_MS = 600_000;
// 원격 장부에서 「세대가 틀린 묶음은 통째로 되돌려진다」를 쟀다 — 연습용 장부에서다(계획서 근거 M91).
// 말하는 것은 그것뿐이다. 답을 잃은 묶음이 늦게 닿는 것은 이 값이 아니라 아래 ③ 의 막기가 맡는다.
export const REMOTE_ROLLBACK_PROVEN = true;
// 시간을 잰 표의 줄 수(M96). 이보다 큰 표는 재지 않았으므로 하지 않는다 — 더 큰 표로 다시 재고 올린다.
export const REBUILD_MAX_ROWS = 3050;

// 조건이 거짓이면 **SQL 오류**가 나는 확인문. 조건이 안 맞는 고치기는 0행일 뿐 오류가 아니므로,
// 거짓일 때 JSON 이 아닌 글자를 해석하게 해 묶음 전체를 되돌린다(새 트리거를 만들지 않는다).
const mustHold = (cond, why) => `SELECT json(CASE WHEN ${cond} THEN '1' ELSE '${why}' END) AS ok`;
const OLD3 = "state_hash, key_version, expires_at";

// 공사 도면 — 묶음 하나. 원본은 설계서 §9-2 ㄱ 의 칸 표다. 시험(기준 모양 비교)도 이 함수를 쓴다.
export function rebuildSql({ generation, now }) {
  return [
    // ③ 첫 문장 — 본관 공사 세대가 이 실행의 자물쇠 세대와 **다르면** 묶음 전체가 되돌려진다.
    { sql: mustHold("(SELECT generation FROM migration_fence WHERE id = 1) = ?", "fence_mismatch"),
      args: [generation] },
    { sql: `CREATE TABLE consumed_signup_states_new (
  state_hash              TEXT PRIMARY KEY,
  kind                    TEXT NOT NULL DEFAULT 'legacy' CHECK (kind IN ('legacy', 'signup', 'resume', 'human')),
  key_version             INTEGER NOT NULL,
  idv_claimed_at          INTEGER,
  account_claimed_at      INTEGER,
  account_claim_nonce     TEXT,
  last_message_expires_at INTEGER,
  expires_at              INTEGER NOT NULL,
  CHECK ((account_claimed_at IS NULL) = (account_claim_nonce IS NULL)),
  CHECK (account_claimed_at IS NULL OR idv_claimed_at IS NOT NULL)
)`, args: [] },
    // 옛 세 칸을 **변환 없이 전부 「옛 것」으로** 옮긴다 — 가입인지 재개인지 추측해서 나누지 않는다.
    { sql: `INSERT INTO consumed_signup_states_new (${OLD3}, kind)
            SELECT ${OLD3}, 'legacy' FROM consumed_signup_states`, args: [] },
    // ④ 두 방향으로 빠진 행 0 · 행 수 같음 · 전부 「옛 것」. 하나라도 아니면 바꿔 달지 않는다(묶음 되돌림).
    { sql: mustHold(`(SELECT count(*) FROM consumed_signup_states) = (SELECT count(*) FROM consumed_signup_states_new)
      AND NOT EXISTS (SELECT ${OLD3} FROM consumed_signup_states EXCEPT SELECT ${OLD3} FROM consumed_signup_states_new)
      AND NOT EXISTS (SELECT ${OLD3} FROM consumed_signup_states_new EXCEPT SELECT ${OLD3} FROM consumed_signup_states)
      AND NOT EXISTS (SELECT 1 FROM consumed_signup_states_new WHERE kind <> 'legacy')`, "copy_mismatch"), args: [] },
    { sql: "DROP TABLE consumed_signup_states", args: [] },
    { sql: "ALTER TABLE consumed_signup_states_new RENAME TO consumed_signup_states", args: [] },
    { sql: "CREATE INDEX consumed_signup_states_exp ON consumed_signup_states(expires_at)", args: [] },
    // 일지 — 공사 이름 · 그 공사의 자물쇠 세대 · 시각. 공사와 **같은 묶음**이라 함께 되거나 함께 안 된다.
    { sql: `CREATE TABLE IF NOT EXISTS rebuild_history (
  name               TEXT PRIMARY KEY,
  barrier_generation INTEGER NOT NULL,
  applied_at         INTEGER NOT NULL
)`, args: [] },
    { sql: "INSERT INTO rebuild_history (name, barrier_generation, applied_at) VALUES (?, ?, ?)",
      args: [REBUILD_NAME, generation, now] },
  ];
}

// 일지 · 실제 표 모양 · 반쯤 만든 표 — 셋이 맞으면 따르고 어긋나면 멈춘다(규칙 [R-MIG-1]).
//   done: 일지 있음 · 새 모양   todo: 일지 없음 · 옛 모양   mismatch: 그 밖(반쯤 만든 표가 있으면 언제나)
// 칸 목록은 순서까지 본다 — 「새 칸 하나만 있는 엉뚱한 표」를 했다로 읽지 않는다(구현 검토 1).
export const OLD_COLS = ["state_hash", "key_version", "expires_at"];
export const NEW_COLS = ["state_hash", "kind", "key_version", "idv_claimed_at", "account_claimed_at",
  "account_claim_nonce", "last_message_expires_at", "expires_at"];
const same = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);
export async function rebuildState(env) {
  const tables = (await env.DB.prepare(
    `SELECT name FROM sqlite_master WHERE type = 'table'
      AND name IN ('consumed_signup_states', 'consumed_signup_states_new', 'rebuild_history')`).all())
    .results.map((r) => r.name);
  const cols = tables.includes("consumed_signup_states")
    ? (await env.DB.prepare("PRAGMA table_info(consumed_signup_states)").all()).results.map((r) => r.name) : [];
  let hist = null, lastGen = 0;
  if (tables.includes("rebuild_history")) {
    hist = await env.DB.prepare("SELECT barrier_generation FROM rebuild_history WHERE name = ?")
      .bind(REBUILD_NAME).first();
    const m = await env.DB.prepare("SELECT COALESCE(MAX(barrier_generation), 0) AS g FROM rebuild_history").first();
    lastGen = Number(m && m.g) || 0;
  }
  const idx = await env.DB.prepare(`SELECT 1 AS ok FROM sqlite_master WHERE type = 'index'
    AND name = 'consumed_signup_states_exp' AND tbl_name = 'consumed_signup_states'`).first();
  const newShape = !!idx && same(cols, NEW_COLS), oldShape = !!idx && same(cols, OLD_COLS);
  const half = tables.includes("consumed_signup_states_new");
  const state = half ? "mismatch" : hist && newShape ? "done" : !hist && oldShape ? "todo" : "mismatch";
  return { state, lastGen, histGen: hist ? Number(hist.barrier_generation) : null };
}

// 앞 공사 순서(설계서 §9-0a 2차 표): 본관은 열 번째 앞 공사가 다 올라갔고, 별관은 전부 올라갔다.
// ⚠️ **보통 공사 일지(`d1_migrations`)로 재지 않는다** — 절차서가 별관 공사 전부와 본관 일부를 일지를
//    안 남기는 실행 명령(`d1 execute --file`)으로 올린다. 그래서 원본인 공사 파일을 메모리 장부에 돌려
//    **나와야 할 모양**(표 · 칸 · 인덱스 · 트리거)을 만들고, 원격에 그것이 전부 있는지 본다.
// ⚠️ **이름이 있는지만 본다** — 같은 이름의 트리거 · 제약이 다른 정의로 있어도 통과한다(구현 재검토 2).
//    정의 글자 비교는 원격이 글자를 다르게 저장하면 영원히 거절하게 된다. 이 도구의 안전은 그 트리거가
//    아니라 묶음 첫 문장(세대 같음)과 「낮을 때만」 맞추기에 걸려 있다.
const listSql = (dir, keep) => readdirSync(new URL(dir, import.meta.url))
  .filter((f) => f.endsWith(".sql") && keep(Number(f.slice(0, 4)))).sort();
export const MAIN_BEFORE = listSql("../migrations/", (n) => n < 10);
export const LEDGER_BEFORE = listSql("../migrations-ledger/", () => true);
// `node:sqlite` 는 늦게 부른다 — 지원하지 않는 Node 에서 명령줄의 판 확인보다 먼저 깨지지 않게(사본 도구와 같다).
export async function expectedShape(dir, files) {
  const { DatabaseSync } = await import("node:sqlite");
  const db = new DatabaseSync(":memory:");
  for (const f of files) db.exec(readFileSync(new URL(dir + f, import.meta.url), "utf8"));
  const objs = db.prepare(`SELECT type, name FROM sqlite_master
    WHERE type IN ('table', 'index', 'trigger') AND name NOT LIKE 'sqlite_%' ORDER BY name`).all()
    .map((r) => `${r.type}:${r.name}`);
  const cols = Object.fromEntries(db.prepare(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all()
    .map(({ name }) => [name, db.prepare(`PRAGMA table_info(${name})`).all().map((c) => c.name)]));
  db.close();
  return { objs, cols };
}
async function hasShape(side, { objs, cols }) {
  const got = new Set((await side.prepare(`SELECT type, name FROM sqlite_master
    WHERE type IN ('table', 'index', 'trigger')`).all()).results.map((r) => `${r.type}:${r.name}`));
  if (!objs.every((o) => got.has(o))) return false;
  const tables = Object.keys(cols);
  const out = await side.batch(tables.map((t) => side.prepare(`PRAGMA table_info(${t})`)));
  return tables.every((t, i) => {
    const have = new Set((out[i].results || []).map((c) => c.name));
    return cols[t].every((c) => have.has(c));
  });
}

const fail = (step, code, extra = {}) => ({ ok: false, step, code, ...extra });

// 돌려주는 것은 영수증 하나다. 던지지 않는다.
//   { ok, step, code, generation?, rebuilt?, released? }
export async function runRebuild({
  env = process.env, now = Date.now(), run = realRunner, cliEnv, backupId, approved = false,
  limits = { ttlMs: REBUILD_BARRIER_TTL_MS, rollbackProven: REMOTE_ROLLBACK_PROVEN },
  verify = verifyBackup, log = () => {},
} = {}) {
  // ── 시작 조건 — **전부 자물쇠 잡기 전**(4-0d-나). 여기서 막히면 장부에 남는 것이 없다.
  if (!(Number.isSafeInteger(limits.ttlMs) && limits.ttlMs > 0)) return fail("barrier_ttl", "config");
  if (limits.rollbackProven !== true) return fail("rollback_unproven", "config");
  // 별도 승인 — 도구가 잴 수 없는 사람 절차다. 담당자가 실행할 때 명시한다(기록하지 않는다).
  if (approved !== true) return fail("approval", "config");
  const { cfg, miss } = readConfig(env);
  if (miss.length) return fail("config", "config", { missing: miss });
  const e = cliEnv || makeCliEnv({ cfg, run });

  try {
    if (!await hasShape(e.DB, await expectedShape("../migrations/", MAIN_BEFORE))
        || !await hasShape(e.LEDGER, await expectedShape("../migrations-ledger/", LEDGER_BEFORE)))
      return fail("order", "order");
  } catch { return fail("order", "ledger_error"); }

  let st;
  try { st = await rebuildState(e); } catch { return fail("state", "ledger_error"); }
  if (st.state === "done") return { ok: true, step: "already", code: null, rebuilt: false, generation: st.histGen };
  if (st.state !== "todo") { log("일지와 표 모양이 어긋난다 — 손대지 않는다"); return fail("state", "state_mismatch"); }

  // 공사 전 사진(결정5-가): 고른 사진이 준비됨 · 지난 공사 뒤 · 지금 자물쇠 세대 이하(잡으면 우리는 +1 이다)
  // · 그 자리에서 다시 풀어 보기 성공. 점검 회차 같음은 보지 않는다(사진과 공사 사이 쓰기는 설계가 받아들였다).
  let b, cur;
  try {
    b = await e.LEDGER.prepare("SELECT status, barrier_generation FROM backups WHERE backup_id = ?")
      .bind(String(backupId ?? "")).first();
    cur = await e.LEDGER.prepare("SELECT barrier_generation FROM maintenance WHERE id = 1").first();
  } catch { return fail("backup", "ledger_error"); }
  if (!b || b.status !== "ready" || b.barrier_generation === null || b.barrier_generation === undefined)
    return fail("backup", "backup_not_ready");
  const bg = Number(b.barrier_generation);
  if (!(bg > st.lastGen && cur && bg <= Number(cur.barrier_generation))) return fail("backup", "backup_stale");
  const v = await Promise.resolve().then(() => verify({ backupId, env, now, run, log }))
    .catch(() => ({ ok: false, code: "verify_error" }));
  if (!v || v.ok !== true) return fail("backup", "backup_verify", { verifyCode: v && v.code });

  // ── 자물쇠
  const owner = randomBytes(16).toString("hex");
  const got = await acquireBarrier(e, { kind: "migration", owner, ttlMs: limits.ttlMs, now });
  if (!got.ok && got.generation === undefined)
    return fail("barrier", got.code, got.held === "unknown" ? { released: false } : {});
  const g = got.generation;
  const mine = { owner, generation: g };

  // ⑤ 바꿔 달았든 못 달았든 **반드시 푼다**. 풀기가 던져도 결과로 바꾼다. 안 거치는 것은 둘뿐이다 — 자물쇠를
  // 이미 잃었을 때 · 답을 잃은 묶음을 막은 것을 확인하지 못했을 때(아래 ③).
  const finish = async (out) => {
    const r = await Promise.resolve().then(() => releaseBarrier(e, { ...mine, now: Date.now() }))
      .catch(() => ({ ok: false, code: "ledger_error" }));
    if (!r.ok) log(`자물쇠를 못 풀었다: ${r.code}`);
    return { ...out, generation: g, released: r.ok };
  };
  try {
    if (!got.ok) return await finish(fail(got.step, got.code));
    if (!got.drained) {
      const d = await markDrained(e, now, { barrier: mine });
      if (!d.drained) return await finish(fail("drain", "not_drained"));
    }
    if (bg >= g) return await finish(fail("backup", "backup_stale"));

    // 줄 수 — **비운 뒤에** 센다. 자물쇠 앞에서 세면 세고 나서 잡기까지 손님이 늘릴 수 있다(회의 41).
    let rows;
    try { rows = Number((await e.DB.prepare("SELECT count(*) AS n FROM consumed_signup_states").first()).n); }
    catch { return await finish(fail("size", "ledger_error")); }
    if (!(rows <= REBUILD_MAX_ROWS)) return await finish(fail("size", "too_many_rows", { rows }));

    // 맞추기 **앞**에도 내 자물쇠인지 본다(구현 검토 1). 맞추기는 내 세대까지만 올리므로 넘겨받은 쪽의
    // 세대를 넘지는 못하지만, 잃은 자물쇠로는 본관에 아무것도 쓰지 않는다.
    if (!await barrierIsMine(e, mine)) { log("자물쇠를 잃었다: align"); return fail("align", "barrier_lost", { generation: g }); }
    // 본관 공사 세대를 이 자물쇠 세대로 — **낮을 때만**. 답을 잃으면 같은 맞추기를 한 번 더 보낸다.
    const align = () => e.DB.prepare("UPDATE migration_fence SET generation = ? WHERE id = 1 AND generation < ?")
      .bind(g, g).run();
    try { await align(); } catch { try { await align(); } catch { return await finish(fail("align", "ledger_error")); } }
    let f;
    try { f = await e.DB.prepare("SELECT generation FROM migration_fence WHERE id = 1").first(); }
    catch { return await finish(fail("align", "ledger_error")); }
    // 이미 더 크면 사람이 넘겨받으며 올린 것이다 — 이 실행의 묶음은 첫 문장에서 어차피 막힌다.
    if (!f || Number(f.generation) !== g) return await finish(fail("align", "fence_ahead"));

    if (!await barrierIsMine(e, mine)) { log("자물쇠를 잃었다: rebuild"); return fail("rebuild", "barrier_lost", { generation: g }); }

    // ③ 공사 묶음.
    let batchErr = false;
    try { await e.DB.batch(rebuildSql({ generation: g, now }).map((s) => e.DB.prepare(s.sql).bind(...s.args))); }
    catch { batchErr = true; }
    if (batchErr) {
      // 답을 잃었을 수 있고, 그 묶음이 **아직 안 닿았을 수도** 있다. 이대로 풀면 늦게 닿은 묶음이 손님이 있는
      // 채로 표를 바꾼다(회의 41 · 재현). 그래서 **먼저** 본관 공사 세대를 하나 올려 그 묶음을 첫 문장에서 막고,
      // 막힌 것을 확인한 **뒤에** 됐는지 본다 — 거꾸로면 보고 나서 막기까지 닿을 수 있다. 다음 자물쇠의 세대가
      // g+1 이상이라 다시 돌리기도 넘겨받기도 막지 않는다. 못 막으면 풀지 않는다 — 사람의 넘겨받기가 막고 푼다.
      const seal = () => e.DB.prepare("UPDATE migration_fence SET generation = ? WHERE id = 1 AND generation < ?")
        .bind(g + 1, g + 1).run();
      let sealed = null;
      try {
        await seal().catch(seal);
        sealed = await e.DB.prepare("SELECT generation FROM migration_fence WHERE id = 1").first();
      } catch { /* 아래에서 못 막은 것으로 읽는다 */ }
      if (!(sealed && Number(sealed.generation) > g)) {
        log("옛 묶음을 못 막았다 — 자물쇠를 풀지 않는다. 만료 뒤 takeover 로 넘겨받는다");
        return fail("seal", "unknown", { generation: g, released: false });
      }
      // 일지와 모양으로 정말 안 됐는지 본다.
      let after;
      try { after = await rebuildState(e); } catch { return await finish(fail("rebuild", "unknown")); }
      if (after.state === "done" && after.histGen === g) return await finish({ ok: true, step: "rebuilt", code: null, rebuilt: true });
      if (after.state === "todo") return await finish(fail("rebuild", "rebuild_failed"));
      return await finish(fail("rebuild", "state_mismatch"));
    }
    return await finish({ ok: true, step: "rebuilt", code: null, rebuilt: true });
  } catch {
    return await finish(fail("rebuild", "unexpected"));
  }
}

// 지금 어떤가 — **읽기만 한다.** 절차서가 판정법을 손으로 베끼지 않게 도구의 판정을 그대로 보여 준다(검토 42-3).
// 두 장부를 한 번에 못 읽으므로 자물쇠를 **앞뒤로** 읽는다: 종류와 세대가 같아야 한 시점의 답이다(세대는 잡을 때마다
// 오른다). 그 사이 바뀌었으면 답하지 않고 `moving` — 다시 치면 된다.
export async function runStatus({ env = process.env, run = realRunner } = {}) {
  const { cfg, miss } = readConfig(env);
  if (miss.length) return fail("config", "config", { missing: miss });
  const e = makeCliEnv({ cfg, run });
  try {
    const lock = () => e.LEDGER.prepare("SELECT barrier_kind, barrier_generation FROM maintenance WHERE id = 1").first();
    const m = await lock(), { state } = await rebuildState(e), m2 = await lock();
    if (!m || !m2) return fail("status", "ledger_error");
    if (m.barrier_kind !== m2.barrier_kind || m.barrier_generation !== m2.barrier_generation) return fail("status", "moving");
    return { ok: true, step: "status", code: null, barrier: m.barrier_kind ?? null, state };
  } catch { return fail("status", "ledger_error"); }
}

// ── 사람의 넘겨받기(계획서 §12 · 결정7-가 · 결정8-가 · 규칙 [R-MIG-1] · 경계 B-36 · 검사 132) ──────────────
// ① 별관 주인 바꾸기(세대 +1) → ② 본관 공사 세대를 그 세대로(낮을 때만) → ③ 풀기. ②가 있어야 옛 주인이
// 늦게 보낸 묶음이 첫 문장에서 통째로 되돌려진다. 끊기면 **같은 이름표로 이어 간다** — 명패가 이미 그
// 이름이면 ①을 건너뛰어 세대가 한 번만 오른다. ②는 낮을 때만 · ③은 주인 · 세대 조건이라 다시 보내도
// 0행이고, 같은 이름표로 둘이 동시에 이어 가도 하나만 푼다.
// 만료 값은 공사 자물쇠의 것을 그대로 쓴다(결정8-가) — 비어 있으면 거절한다. 그 값이 비어 있는 동안에는
// 공사 도구도 시작하지 않으므로 넘겨받을 공사 자물쇠가 생기지 않는다. ⛔ 그래서 그 값은 이 절차가 들어간
// 뒤에만 채운다.
export async function runTakeover({
  env = process.env, now = Date.now(), run = realRunner, cliEnv, owner, resume = false, confirm = false,
  limits = { ttlMs: REBUILD_BARRIER_TTL_MS }, log = () => {},
} = {}) {
  if (!(Number.isSafeInteger(limits.ttlMs) && limits.ttlMs > 0)) return fail("barrier_ttl", "config");
  if (confirm !== true) return fail("operator", "config");
  if (typeof owner !== "string" || !/^[0-9a-f]{32}$/.test(owner)) return fail("owner", "config");
  let e = cliEnv;
  if (!e) {
    const { cfg, miss } = readConfig(env);
    if (miss.length) return fail("config", "config", { missing: miss });
    e = makeCliEnv({ cfg, run });
  }
  let row;
  try {
    row = await e.LEDGER.prepare(
      "SELECT barrier_kind, barrier_owner, barrier_generation FROM maintenance WHERE id = 1").first();
  } catch { return fail("read", "ledger_error"); }
  if (!row || !row.barrier_kind) return fail("none", "no_barrier");
  if (row.barrier_kind !== "migration") return fail("kind", "not_migration");
  let g;
  if (row.barrier_owner === owner) {
    // 이어 가기 — ①은 이미 됐다. 처음 하는 넘겨받기가 자기 이름표를 이미 명패에서 보는 일은 없다(무작위).
    if (!resume) return fail("owner", "owner_in_use");
    g = Number(row.barrier_generation);
  } else {
    if (resume) return fail("resume", "not_owner");   // 이름표가 명패에 없다 — 남이 넘겨받았거나 ①이 안 됐다
    const t = await takeoverBarrier(e, { owner, ttlMs: limits.ttlMs, now, confirmedByOperator: true });
    if (!t.ok) return t;
    g = t.generation;
  }
  const mine = { owner, generation: g };
  if (!await barrierIsMine(e, mine)) return fail("align", "barrier_lost", { generation: g });
  // ② 낮을 때만. 답을 잃으면 같은 올리기를 한 번 더 보낸다.
  const raise = () => e.DB.prepare("UPDATE migration_fence SET generation = ? WHERE id = 1 AND generation < ?")
    .bind(g, g).run();
  try { await raise(); } catch { try { await raise(); } catch { return fail("align", "ledger_error", { generation: g }); } }
  let f;
  try { f = await e.DB.prepare("SELECT generation FROM migration_fence WHERE id = 1").first(); }
  catch { return fail("align", "ledger_error", { generation: g }); }
  // 같아야 한다 — 크면 그 뒤에 누가 또 넘겨받은 것이다(그 사람이 마무리한다).
  if (!f || Number(f.generation) !== g) return fail("align", "fence_ahead", { generation: g });
  // ③
  const r = await releaseBarrier(e, { owner, generation: g, now });
  if (!r.ok) { log(`자물쇠를 못 풀었다: ${r.code}`); return { ...r, generation: g }; }
  return { ok: true, step: "released", code: null, generation: g };
}

if (import.meta.url === pathToFileURL(process.argv[1] || "").href) {
  if (!nodeOk()) { console.error(`[rebuild] Node ${MIN_NODE} 이상이 필요합니다.`); process.exit(3); }
  const log = (m) => console.log("[rebuild]", m);
  if (process.argv[2] === "status") {
    const r = await runStatus();
    console.log(JSON.stringify(r));
    process.exit(r.ok ? 0 : 1);
  }
  if (process.argv[2] === "takeover") {
    // 이름표를 **먼저** 보여 준다 — 끊기면 이 이름표로 `--resume` 한다(결정7-가).
    const at = process.argv.indexOf("--resume");
    const resume = at > 0;
    const owner = resume ? process.argv[at + 1] : randomBytes(16).toString("hex");
    console.log(JSON.stringify({ owner }));
    const r = await runTakeover({ owner, resume, confirm: process.argv.includes("--confirm"), log });
    console.log(JSON.stringify(r));
    process.exit(r.ok ? 0 : 1);
  }
  const at = process.argv.indexOf("--backup");
  const r = await runRebuild({
    backupId: at > 0 ? process.argv[at + 1] : null,
    approved: process.argv.includes("--approved"),
    log,
  });
  console.log(JSON.stringify(r));
  process.exit(r.ok ? 0 : 1);
}
