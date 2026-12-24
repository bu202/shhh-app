// **운영 교차 행렬** — 백업 생산자 · 수동 reconcile · 정리 크론이 겹칠 때
// (2026-08-28 · 위협 88·89·90)
//
// ── 왜 별도 스위트인가 ─────────────────────────────────────────────────
// `test-backup.mjs` 는 백업 하나를 **혼자 돌렸을 때**를 재고, `test-cleanup.mjs` 는 크론 하나를
// **혼자 돌렸을 때**를 잰다. 둘 다 통과하는데도 아래가 재현됐다(2026-08-28):
//
//   ① `insertPending` 뒤 첫 export 앞에 수동 reconcile 이 끼어들면 → R2 가 아직 「없다」고
//      답하므로 `pending → aborted` 로 닫힌다. 그 뒤 생산자가 깨어나 **실제로 업로드한다.**
//      결과: `{ finalInventoryStatus: "aborted", objectPresent: true }`.
//      `aborted` 는 「객체가 없음을 확인했다」이고 **삭제 표식 정리를 막지 않는** 유일한 상태다 —
//      즉 데이터를 담은 백업이 살아 있는데 표식이 지워진다.
//   ② 크론 reconciliation 이 `ORDER BY snapshot_at LIMIT 25` 라, 앞 25개가 계속 살아 있으면
//      26번째는 **몇 회차가 지나도 검사되지 않는다**(실측: 3회차까지 상태 그대로).
//      그 행이 표식 정리를 막으므로 보유기간이 사실상 무한이 된다.
//
// ⚠️ **고정 sleep 이 아니라 실제 함수 진입 지점에 배리어를 둔다.** 「빠르니까 안 겹친다」로는
//    아무것도 증명되지 않는다 — `test-actor-fence.mjs` 와 같은 방식이다.
// ⚠️ **inventory 는 진짜 SQL 이다.** `makeInventory` 가 만드는 문장을 그대로 받아 실제 ledger
//    스키마(CHECK 제약 포함) 위에서 돌린다 — 가짜 객체로 흉내내면 CAS 를 아무것도 재지 못한다.
import assert from "node:assert";
import { mkdtemp, writeFile, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { readFileSync } from "node:fs";
import {
  runBackup as runBackupRaw, reconcile, makeInventory, objectKeyFor, MIN_NODE, nodeOk, assertNode,
  REQUIRED_TABLES, REQUIRED_INDEXES,
} from "./backup.mjs";
import { reconcileBackups, RECON_LIMIT, runCleanup } from "../worker/cleanup/index.js";
import { BACKUP_NEXT, backupCanTransition, BACKUP_BLOCKS_SQL } from "../worker/ledger.js";
import { makeD1, makeLedger } from "./_d1.mjs";
import { DatabaseSync } from "node:sqlite";
import { makeCliEnv, runBackupTakeover } from "./backup.mjs";
import { runOps } from "./ops.mjs";
import { acquireBarrier, releaseBarrier, BACKUP_TAKEOVER_MS } from "../worker/ops.js";
import { acquireLease, LEASE_MODES_REQUEST } from "../worker/ledger.js";
import { runRebuild, runTakeover, rebuildState, rebuildSql, REBUILD_NAME, REBUILD_BARRIER_TTL_MS, REMOTE_ROLLBACK_PROVEN, REBUILD_MAX_ROWS,
         MAIN_BEFORE, LEDGER_BEFORE, runStatus } from "./rebuild.mjs";
// 이 파일의 백업은 **진짜 자물쇠**를 통역사째 돈다(계획서 §10) — 잡기 · 선등록 · 주인 조건 · 풀기가 전부 진짜
// 장부의 진짜 SQL 이다. 정지 확인 질의 하나만 가짜 점검 상태(세대 7 · 비움)를 답한다.
const runBackup = runBackupRaw;

let n = 0;
const t = (m) => { n++; return m; };

const tmp = await mkdtemp(path.join(tmpdir(), "shhh-race-"));
const keyFile = path.join(tmp, "key");
await writeFile(keyFile, Buffer.alloc(32, 7).toString("base64"));
const ENV = { BACKUP_MAIN_DB: "shhh-db", BACKUP_LEDGER_DB: "shhh-ledger",
              BACKUP_R2_BUCKET: "shhh-backups", BACKUP_KEY_FILE: keyFile };

const dump = (which) => [
  ...REQUIRED_TABLES[which].map((x) => `CREATE TABLE ${x} (a);`),
  ...REQUIRED_INDEXES[which].map((x, i) => `CREATE INDEX ${x} ON ${REQUIRED_TABLES[which][i]}(a);`),
].join("\n");

// ── 가짜 wrangler. **inventory SQL 은 진짜 ledger 스키마 위에서 돈다** ────
function mkRun(LEDGER, put, { onExport, r2Down = false, quiet = {} } = {}) {
  const maint = { mode: "maintenance", epoch: 7, drained_at: 1, pending_transition: null, ...quiet };
  return async (cmd, args) => {
    const kind = args[1] === "d1" && args[2] === "export" ? "export"
      : args[1] === "d1" ? "d1"
      : args[1] === "r2" && args[3] === "put" ? "put"
      : args[1] === "r2" ? "get" : "?";
    if (kind === "d1") {
      const sql = args[args.indexOf("--command") + 1];
      if (/write_leases/.test(sql)) return d1json([{ n: 0 }]);
      if (/write_fence/.test(sql)) return d1json([{ epoch: 7 }]);
      // 정지 확인 질의만 가짜로 답한다 — 자물쇠 칸 셋은 **진짜 장부**의 값을 싣는다(내 자물쇠인지는 진짜로 잰다).
      if (/^\s*SELECT mode, epoch, drained_at, pending_transition, barrier_kind/.test(sql)) {
        const b = LEDGER._db.prepare(
          "SELECT barrier_kind, barrier_owner, barrier_generation FROM maintenance WHERE id = 1").get();
        return d1json([{ ...maint, ...b, ...quiet }]);
      }
      // 묶음 — 통역사가 문장을 `;` 줄바꿈으로 이어 보낸다. 한 트랜잭션으로 돌린다(원격에서
      // 어디까지 쟀는지는 근거 M91).
      const parts = sql.split(/;\n/);
      if (parts.length > 1) {
        const db = LEDGER._db;
        db.exec("BEGIN");
        try {
          const out = parts.map((q) => {
            const st = db.prepare(q);
            return /^\s*select/i.test(q) ? { results: st.all(), meta: { changes: 0 } }
              : { results: [], meta: { changes: Number(st.run().changes) } };
          });
          db.exec("COMMIT");
          return { code: 0, err: "", out: JSON.stringify(out) };
        } catch (e) { db.exec("ROLLBACK"); return { code: 1, out: "", err: String(e && e.message) }; }
      }
      // 그 밖은 전부 inventory 문장 — **실제 ledger DB 에 그대로 던진다.**
      try {
        const st = LEDGER._db.prepare(sql);
        if (/^\s*select/i.test(sql)) return d1json(st.all());
        const r = st.run();
        return { code: 0, err: "",
                 out: JSON.stringify([{ results: [], meta: { changes: Number(r.changes) } }]) };
      } catch (e) { return { code: 1, out: "", err: String(e && e.message) }; }
    }
    if (kind === "export") {
      if (onExport) await onExport();
      await writeFile(args[args.indexOf("--output") + 1],
                      dump(args[3].includes("ledger") ? "ledger" : "main"));
      return { code: 0, out: "", err: "" };
    }
    if (args[1] === "r2" && args[2] === "bucket") return { code: r2Down ? 1 : 0, out: "", err: "" };
    const key = String(args[4] || "").split("/").slice(1).join("/");
    if (kind === "put") {
      put.set(key, await readFile(args[args.indexOf("--file") + 1]));
      return { code: 0, out: "", err: "" };
    }
    if (r2Down) return { code: 1, out: "", err: "network unreachable" };
    if (!put.has(key)) return { code: 1, out: "", err: "The specified key does not exist (10007)" };
    await writeFile(args[args.indexOf("--file") + 1], put.get(key));
    return { code: 0, out: "", err: "" };
  };
}
const d1json = (results) =>
  ({ code: 0, err: "", out: JSON.stringify([{ results, meta: { changes: 0 } }]) });

const rowOf = (LEDGER, id) =>
  LEDGER._db.prepare("SELECT * FROM backups WHERE backup_id = ?").get(id);
const statuses = (LEDGER) =>
  LEDGER._db.prepare("SELECT status, COUNT(*) AS n FROM backups GROUP BY status").all();

// ══ R0. 전이표가 **업로드 권리**를 실제로 표현하나 ═════════════════════════
// `pending → uploaded` 가 남아 있으면 생산자는 권리를 따지 않고도 올린 것을 기록할 수 있다.
{
  assert.ok(Object.prototype.hasOwnProperty.call(BACKUP_NEXT, "uploading"),
    t("R0: ★ 전이표에 uploading 이 없다 — 업로드 권리를 표현할 자리가 없다"));
  assert.equal(backupCanTransition("pending", "uploaded"), false,
    t("R0: ★ pending 에서 곧장 uploaded 로 갈 수 있다 — 권리 없이 올린 것이 기록된다"));
  assert.equal(backupCanTransition("pending", "uploading"), true,
    t("R0: pending → uploading 이 막혀 있다 — 아무도 업로드할 수 없다"));
  assert.equal(backupCanTransition("uploading", "uploaded"), true,
    t("R0: uploading → uploaded 가 막혀 있다"));
  // `aborted` 는 **업로드가 시작되지 않았음을 아는** 상태에서만 간다.
  assert.deepEqual(Object.keys(BACKUP_NEXT).filter((f) => BACKUP_NEXT[f].includes("aborted")),
    ["pending"],
    t("R0: ★ pending 말고 다른 상태에서도 aborted 로 갈 수 있다 — 부재를 모르는 채로 닫힌다"));
}

// ══ R1. **생산자 ↔ 수동 reconcile 교차** — 자물쇠가 걸린 동안 reconcile 은 내 행을 못 닫는다 ══
// 배리어: 자물쇠를 잡고 사본 행을 미리 적은 뒤, **첫 export 직전**에 수동 reconcile 을 완주시킨다.
// ⚠️ 자물쇠 전(계획서 §9 이전)에는 여기서 reconcile 이 `pending → aborted` 로 닫았고, 업로드 권리의 CAS 가
//    둘째 자물쇠였다. 이제 첫째 자물쇠(장벽)가 reconcile 을 막는다 — 둘째 자물쇠는 R1-b 가 따로 잰다.
{
  const LEDGER = makeLedger(), put = new Map();
  const inv = makeInventory({ ledgerDb: "shhh-ledger" }, mkRun(LEDGER, put));
  let fired = false, out = null;
  const run = mkRun(LEDGER, put, { onExport: async () => {
    if (fired) return; fired = true;
    out = await reconcile({ env: ENV, run: mkRun(LEDGER, put), inventory: inv });
  } });
  const r = await runBackup({ env: ENV, run, inventory: inv });
  const row = rowOf(LEDGER, r.backupId);
  assert.ok(fired, t("R1: 배리어가 안 걸렸다 — 교차를 재지 못했다"));
  assert.equal(r.ok, true, t(`R1: ★ 자물쇠를 쥔 백업이 reconcile 때문에 실패했다 (${r.code})`));
  assert.equal(row.status, "ready", t(`R1: ★ 자물쇠를 쥔 내 행을 reconcile 이 닫았다 (${row.status})`));
  assert.equal(put.has(objectKeyFor(r.backupId)), true, t("R1: 준비됐다는데 객체가 없다"));
  assert.equal(r.released, true, t("R1: 성공했는데 자물쇠를 안 풀었다"));
}

// ══ R1-b. **둘째 자물쇠** — 누가 내 행을 먼저 닫으면 업로드 권리를 못 딴다 ══
// 배리어: 첫 export 직전에 내 행을 `aborted` 로 직접 닫는다(넘겨받기의 버림과 같은 자리).
{
  const LEDGER = makeLedger(), put = new Map();
  const inv = makeInventory({ ledgerDb: "shhh-ledger" }, mkRun(LEDGER, put));
  let fired = false;
  const run = mkRun(LEDGER, put, { onExport: async () => {
    if (fired) return; fired = true;
    LEDGER._db.prepare("UPDATE backups SET status = 'aborted' WHERE status = 'pending'").run();
  } });
  const r = await runBackup({ env: ENV, run, inventory: inv });
  const row = rowOf(LEDGER, r.backupId);
  const present = put.has(objectKeyFor(r.backupId));
  assert.ok(fired, t("R1-b: 배리어가 안 걸렸다"));
  assert.ok(!(row.status === "aborted" && present),
    t(`R1-b: ★ aborted 인데 객체가 있다 (status=${row.status} present=${present}) — `
      + "삭제 표식 정리가 데이터를 담은 백업을 무시한다"));
  assert.equal(present, false, t(`R1-b: ★ 닫힌 backup_id 로 업로드가 나갔다 (status=${row.status})`));
  assert.equal(r.ok, false, t("R1-b: 권리를 못 땄는데 성공이라 한다"));
  assert.equal(r.code, "claim", t(`R1-b: 실패 코드가 claim 이 아니다 (${r.code})`));
  assert.equal(r.released, true, t("R1-b: ★ 실패했는데 자물쇠를 안 풀었다"));
}

// ══ R2. **반대 순서** — 생산자가 먼저 권리를 따면 reconcile 이 못 닫는다 ═══
// 배리어: 생산자가 `uploading` 을 딴 **직후**(= put 직전) 수동 reconcile 을 완주시킨다.
{
  const LEDGER = makeLedger(), put = new Map();
  const inv = makeInventory({ ledgerDb: "shhh-ledger" }, mkRun(LEDGER, put));
  let out = null;
  const run = async (cmd, args) => {
    if (args[1] === "r2" && args[3] === "put" && !out)
      out = await reconcile({ env: ENV, run: mkRun(LEDGER, put), inventory: inv });
    return mkRun(LEDGER, put)(cmd, args);
  };
  const r = await runBackup({ env: ENV, run, inventory: inv });
  assert.ok(out, t("R2: 배리어가 안 걸렸다 " + JSON.stringify(r)));
  assert.equal(r.ok, true, t(`R2: ★ 권리를 딴 백업이 실패했다 (${r.code})`));
  assert.equal(rowOf(LEDGER, r.backupId).status, "ready",
    t("R2: ★ 권리를 딴 백업이 ready 로 안 끝났다"));
  assert.equal(put.has(objectKeyFor(r.backupId)), true, t("R2: 객체가 안 올라갔다"));
  // reconcile 은 그 행을 **닫지 못했고, 그 사실을 실패로 말한다.**
  assert.equal(out.ok, false,
    t("R2: ★ reconcile 이 진행 중인 업로드를 정상으로 넘겼다"));
}

// ══ R3. **생산자 ↔ 정리 크론 교차** — 자동도 수동과 같은 규칙이다 ══════════
// 「운영자가 동시에 안 돌리겠지」는 안전 근거가 아니다. 크론은 **매시간 스스로** 돈다.
{
  const LEDGER = makeLedger(), put = new Map();
  const inv = makeInventory({ ledgerDb: "shhh-ledger" }, mkRun(LEDGER, put));
  const cronEnv = { LEDGER, BACKUPS: { head: async (k) => (put.has(k) ? { size: 1 } : null) } };
  let fired = false;
  const run = mkRun(LEDGER, put, { onExport: async () => {
    if (fired) return; fired = true;
    await reconcileBackups(cronEnv, Date.now());
  } });
  const r = await runBackup({ env: ENV, run, inventory: inv });
  const row = rowOf(LEDGER, r.backupId);
  assert.ok(!(row.status === "aborted" && put.has(objectKeyFor(r.backupId))),
    t(`R3: ★ 크론이 닫은 뒤 객체가 생겼다 (status=${row.status})`));
  assert.equal(r.code, "claim", t(`R3: 크론이 닫았는데 생산자가 진행했다 (${r.code})`));
}

// ══ R4. **크론 ↔ 진행 중인 업로드** — 순간 부재로 자동 종결하지 않는다 ═════
{
  const LEDGER = makeLedger();
  const now = Date.now();
  LEDGER._db.prepare("INSERT INTO backups (backup_id, snapshot_at, created_at, status)"
    + " VALUES (?,?,?,'uploading')").run("a".repeat(32), now, now);
  const env = { LEDGER, BACKUPS: { head: async () => null } };   // 아직 안 보인다
  const out = await reconcileBackups(env, now + 1000);
  assert.equal(rowOf(LEDGER, "a".repeat(32)).status, "uploading",
    t("R4: ★ 진행 중인 업로드를 순간 부재만으로 닫았다"));
  assert.equal(out.gone, 0, t("R4: 닫지 않았는데 닫았다고 센다"));
  // 오래 방치된 것은 **닫지 않고 알린다** — 사람이 판단한다.
  const old = "b".repeat(32);
  LEDGER._db.prepare("INSERT INTO backups (backup_id, snapshot_at, created_at, status)"
    + " VALUES (?,?,?,'uploading')").run(old, now, now - 12 * 3600e3);
  const out2 = await reconcileBackups(env, now + 2000);
  assert.equal(rowOf(LEDGER, old).status, "uploading",
    t("R4: ★ 방치된 uploading 을 시간만 보고 닫았다"));
  assert.ok(out2.stuck >= 1, t("R4: ★ 방치된 uploading 이 경보로 올라가지 않는다"));
}

// ══ R5. **25행 이후가 굶지 않는다** (2026-08-28 재현) ══════════════════════
{
  const LEDGER = makeLedger();
  const now = Date.now();
  const ids = [];
  for (let i = 0; i < 60; i++) {
    const id = String(i).padStart(32, "0");
    ids.push(id);
    LEDGER._db.prepare("INSERT INTO backups (backup_id, snapshot_at, created_at, status)"
      + " VALUES (?,?,?,'uploaded')").run(id, now - (60 - i) * 1000, now);
  }
  assert.equal(RECON_LIMIT, 25, t(`R5: 페이지 크기가 25가 아니다 (${RECON_LIMIT})`));
  // 앞 25개는 계속 present, 26번째만 absent.
  const target = ids[25];
  const env = { LEDGER, BACKUPS: {
    head: async (k) => (k.includes(target) ? null : { size: 1 }) } };
  let closedAt = 0;
  const rounds = Math.ceil(60 / RECON_LIMIT) + 1;
  for (let i = 1; i <= rounds; i++) {
    await reconcileBackups(env, now + i * 1000);
    if (!closedAt && rowOf(LEDGER, target).status === "deleted") closedAt = i;
  }
  assert.ok(closedAt > 0,
    t(`R5: ★ 26번째 행이 ${rounds}회차 안에 검사되지 않았다 — 영구 기아다`));
  assert.ok(closedAt <= rounds,
    t(`R5: 26번째 행이 ${closedAt}회차에야 닫혔다 — 유한 시간 보장이 없다`));
  // 커서는 **영속**이다. 회차마다 처음으로 돌아가면 위 성질이 저절로 깨진다.
  const cur = LEDGER._db.prepare("SELECT recon_cursor FROM cleanup_runs WHERE id = 1").get();
  assert.ok(cur && typeof cur.recon_cursor === "string",
    t("R5: ★ reconciliation 커서를 저장할 자리가 없다"));

  // ── 한 바퀴 뒤에 **다시** 검사되는가 (wrap-around) ──────────────────────
  // 위까지는 「한 바퀴 안에 전부 본다」만 잰다. 그런데 R2 lifecycle 은 **나중에** 지운다 —
  // 첫 바퀴에 present 였던 행이 그 다음에 사라지는 것이 정상 순서다. 커서가 끝에 닿은 뒤
  // 처음으로 돌아오지 않으면 그 행은 **영원히** 다시 안 보이고, 삭제 표식 정리를 계속 막는다.
  const late = ids[3];                              // **첫 페이지**의 행이어야 의미가 있다
  assert.equal(rowOf(LEDGER, late).status, "uploaded", t("R5: 첫 페이지 행이 벌써 닫혔다"));
  const env2 = { LEDGER, BACKUPS: {
    head: async (k) => (k.includes(late) || k.includes(target) ? null : { size: 1 }) } };
  let lapClosed = 0;
  const lap = Math.ceil(60 / RECON_LIMIT) + 2;      // 한 바퀴 + 여유
  for (let i = 1; i <= lap; i++) {
    await reconcileBackups(env2, now + (rounds + i) * 1000);
    if (!lapClosed && rowOf(LEDGER, late).status === "deleted") lapClosed = i;
  }
  assert.ok(lapClosed > 0,
    t(`R5: ★ 첫 페이지 행이 한 바퀴(${lap}회차) 뒤에도 다시 검사되지 않았다`
      + " — 커서가 끝에서 멈춘다(wrap-around 없음)"));
}

// ══ R6. **모르는 행 하나가 나머지를 영구 차단하지 않는다** ═════════════════
{
  const LEDGER = makeLedger();
  const now = Date.now();
  const bad = "f".repeat(32);
  LEDGER._db.prepare("INSERT INTO backups (backup_id, snapshot_at, created_at, status)"
    + " VALUES (?,?,?,'uploaded')").run(bad, now, now);
  const gone = [];
  for (let i = 0; i < 30; i++) {
    const id = "e" + String(i).padStart(31, "0");
    gone.push(id);
    LEDGER._db.prepare("INSERT INTO backups (backup_id, snapshot_at, created_at, status)"
      + " VALUES (?,?,?,'uploaded')").run(id, now, now);
  }
  const env = { LEDGER, BACKUPS: { head: async (k) => {
    if (k.includes(bad)) throw new Error("R2 down");
    return null;
  } } };
  for (let i = 1; i <= 4; i++) await reconcileBackups(env, now + i * 1000);
  const left = LEDGER._db.prepare(
    "SELECT COUNT(*) AS n FROM backups WHERE status = 'uploaded'").get().n;
  assert.equal(left, 1,
    t(`R6: ★ 모르는 행 하나 때문에 ${left - 1}개가 닫히지 못했다`));
  assert.equal(rowOf(LEDGER, bad).status, "uploaded",
    t("R6: 모르는 행을 근거 없이 닫았다"));
  assert.equal(rowOf(LEDGER, bad).deletion_checked_at, null,
    t("R6: ★ 확인하지 못한 행에 확인 시각을 적었다"));
}

// ══ R7. **수동 명령이 자동 크론보다 약한 규칙을 쓰지 않는다** ══════════════
{
  const LEDGER = makeLedger(), put = new Map();
  const now = Date.now();
  const inv = makeInventory({ ledgerDb: "shhh-ledger" }, mkRun(LEDGER, put));
  const up = "c".repeat(32);
  LEDGER._db.prepare("INSERT INTO backups (backup_id, snapshot_at, created_at, status)"
    + " VALUES (?,?,?,'uploading')").run(up, now, now);
  const stuck = "d".repeat(32);
  LEDGER._db.prepare("INSERT INTO backups (backup_id, snapshot_at, created_at, status)"
    + " VALUES (?,?,?,'uploading')").run(stuck, now, now - 12 * 3600e3);
  const out = await reconcile({ env: ENV, now, run: mkRun(LEDGER, put), inventory: inv });
  assert.equal(rowOf(LEDGER, up).status, "uploading",
    t("R7: ★ 수동 reconcile 이 진행 중인 업로드를 닫았다 — 크론보다 약하다"));
  assert.equal(out.ok, false, t("R7: 수동 reconcile 이 닫지 못한 행을 정상으로 넘겼다"));
  // ⚠️ **상태가 남았다는 것만으로는 부족하다**(2026-08-28 · 위협 91 을 고치자마자 드러났다).
  //    `uploading` 갈래를 통째로 건너뛰어도 전이표가 UPDATE 를 0행으로 막아 **행은 그대로 남는다** —
  //    그래서 옛 R7 은 그 변이를 못 잡았다. 그런데 그때 운영자가 받는 것은 「진행 중」·「방치」가
  //    아니라 **「경합」**이다. 방치된 업로드를 사람이 보고 `failed` 로 옮기는 절차
  //    (runbook §18-2-1)가 그 신호에 걸려 있으므로, **세는 칸까지 같아야** 규칙이 같은 것이다.
  assert.equal(out.uploading, 2,
    t(`R7: ★ 진행 중인 업로드를 uploading 으로 안 센다 (${out.uploading}) — 운영자 신호가 바뀐다`));
  assert.equal(out.stuck, 1,
    t(`R7: ★ 12시간 방치된 업로드가 방치로 안 올라간다 (${out.stuck})`));
  assert.equal(out.raced, 0,
    t(`R7: ★ 진행 중인 업로드를 경합으로 셌다 (${out.raced}) — 사람이 볼 신호가 사라진다`));
  assert.equal(out.closed, 0, t(`R7: 닫으면 안 되는 행을 ${out.closed}개 닫았다`));
}

// ══ R13. **크론의 CAS** — 조회와 UPDATE 사이에 생산자가 옮긴 행을 닫지 않는다 ══
// (2026-08-28 · 위협 91 을 고치자마자 드러난 공백)
// `backupFroms(to)` 만으로는 부족하다. `uploaded` 로 읽은 행이 그 사이 `ready` 가 되면
// **`ready` 도 `deleted` 의 출발 상태**라 그대로 통과한다 — 관측한 값을 조건에 걸어야 막힌다.
{
  const LEDGER = makeLedger();
  const now = Date.now();
  const id = "e".repeat(32);
  // `ready` 로 옮길 수 있어야 하므로 CHECK 가 요구하는 값을 전부 채운다.
  const full = "f".repeat(64);
  LEDGER._db.prepare("INSERT INTO backups (backup_id, snapshot_at, created_at, status,"
    + " main_db_hash, ledger_db_hash, object_key, object_bytes, object_hash,"
    + " maintenance_epoch, key_fingerprint) VALUES (?,?,?,'uploaded',?,?,?,?,?,?,?)")
    .run(id, now, now, full, full, objectKeyFor(id), 10, full, 7, "0".repeat(16));
  let moved = 0;
  const env = { LEDGER, BACKUPS: { head: async () => {
    // **조회 뒤 · UPDATE 앞.** 생산자가 그 사이에 한 칸 옮긴다.
    if (!moved++) LEDGER._db.prepare("UPDATE backups SET status='ready' WHERE backup_id=?").run(id);
    return null;                                   // 그리고 객체는 없다
  } } };
  const out = await reconcileBackups(env, now);
  assert.equal(rowOf(LEDGER, id).status, "ready",
    t("R13: ★ 그 사이에 생산자가 옮긴 행을 닫았다 — 관측 상태 CAS 가 없다"));
  assert.equal(out.gone, 0, t(`R13: ★ 닫지 못한 행을 「닫았다」로 셌다 (gone ${out.gone})`));
  assert.equal(out.failed, 1, t(`R13: ★ 경합을 실패로 안 센다 (failed ${out.failed})`));
}

// ══ R14. **수동 명령의 CAS** — 0행을 「닫았다」로 세지 않는다 ═══════════════
// (2026-08-28 · 위협 91 을 고치자마자 드러난 공백)
{
  const LEDGER = makeLedger(), put = new Map();
  const now = Date.now();
  const id = "f".repeat(32);
  // `ready` 로 옮길 수 있어야 하므로 CHECK 가 요구하는 값을 전부 채운다.
  const full = "f".repeat(64);
  LEDGER._db.prepare("INSERT INTO backups (backup_id, snapshot_at, created_at, status,"
    + " main_db_hash, ledger_db_hash, object_key, object_bytes, object_hash,"
    + " maintenance_epoch, key_fingerprint) VALUES (?,?,?,'uploaded',?,?,?,?,?,?,?)")
    .run(id, now, now, full, full, objectKeyFor(id), 10, full, 7, "0".repeat(16));
  const base = mkRun(LEDGER, put);
  let moved = 0;
  const run = async (c, a) => {
    // 부재 확인(`r2 object get`) 자리 = **조회 뒤 · markGone 앞**.
    if (a[1] === "r2" && a[3] === "get" && !moved++)
      LEDGER._db.prepare("UPDATE backups SET status='ready' WHERE backup_id=?").run(id);
    return base(c, a);
  };
  const out = await reconcile({ env: ENV, now, run, inventory: makeInventory({ ledgerDb: "shhh-ledger" }, run) });
  assert.equal(rowOf(LEDGER, id).status, "ready",
    t("R14: ★ 그 사이에 생산자가 옮긴 행을 닫았다"));
  assert.equal(out.closed, 0, t(`R14: ★ 0행을 「닫았다」로 셌다 (closed ${out.closed})`));
  assert.equal(out.raced, 1, t(`R14: ★ 경합을 안 센다 (raced ${out.raced}) — 통계에서 사라진다`));
  assert.equal(out.ok, false, t("R14: 경합이 있는데 명령이 성공으로 끝난다"));
}

// ══ R8. **R2 가 답하지 않으면 아무것도 안 적는다** (양쪽 진입점) ═══════════
{
  const LEDGER = makeLedger(), put = new Map();
  const now = Date.now();
  const id = "d".repeat(32);
  LEDGER._db.prepare("INSERT INTO backups (backup_id, snapshot_at, created_at, status)"
    + " VALUES (?,?,?,'uploaded')").run(id, now, now);
  const inv = makeInventory({ ledgerDb: "shhh-ledger" }, mkRun(LEDGER, put));
  const out = await reconcile({ env: ENV, now,
    run: mkRun(LEDGER, put, { r2Down: true }), inventory: inv });
  assert.equal(out.ok, false, t("R8: R2 가 죽었는데 성공이라 한다"));
  const row = rowOf(LEDGER, id);
  assert.equal(row.status, "uploaded", t("R8: ★ 모르는데 상태를 옮겼다"));
  assert.equal(row.deletion_checked_at, null, t("R8: ★ 모르는데 확인 시각을 적었다"));
}

// ══ R9. **Node 런타임 계약** ═══════════════════════════════════════════════
// `node:sqlite` 는 22.13 부터 플래그 없이 쓸 수 있다. 그 아래에서는 **이해할 수 있는 메시지로
// 즉시 멈춰야** 한다 — 애매한 import 오류로 끝나면 운영자가 「백업이 원래 안 되는 것」으로 읽는다.
{
  assert.equal(MIN_NODE, "22.13.0", t(`R9: 최소 Node 판이 22.13.0 이 아니다 (${MIN_NODE})`));
  for (const v of ["18.20.4", "20.11.0", "22.4.0", "22.12.9"])
    assert.equal(nodeOk(v), false, t(`R9: ★ Node ${v} 를 지원한다고 답한다`));
  for (const v of ["22.13.0", "22.14.1", "23.4.0", "24.14.0", "30.0.0"])
    assert.equal(nodeOk(v), true, t(`R9: Node ${v} 를 못 쓴다고 답한다`));
  assert.throws(() => assertNode("20.11.0"), /22\.13\.0/,
    t("R9: ★ 지원하지 않는 Node 에서 던지지 않거나 필요한 판을 안 말한다"));
  assert.doesNotThrow(() => assertNode(process.versions.node),
    t("R9: 지금 Node 에서 백업 도구가 막힌다"));
  // 선언이 **한 자리**에서 나오나. 문서·설정이 코드와 갈라지면 아무 소용이 없다.
  const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
  assert.equal(pkg.engines && pkg.engines.node, `>=${MIN_NODE}`,
    t(`R9: ★ package.json 의 engines.node 가 코드와 다르다 (${pkg.engines?.node})`));
  const nvmrc = readFileSync(new URL("../.nvmrc", import.meta.url), "utf8").trim();
  assert.equal(nvmrc, MIN_NODE, t(`R9: ★ .nvmrc 가 코드와 다르다 (${nvmrc})`));
}

// ══ R10. 교차 뒤에도 **막는 행이 남아 있으면 정리를 막는다** ═══════════════
// 이번 수정이 「닫히지 않는 행」을 늘리는 방향이므로, 그 행이 실제로 막는지 확인한다.
{
  const LEDGER = makeLedger();
  const now = Date.now();
  // `ready` 는 CHECK 가 값들을 요구한다 — 전부 채워 넣는다.
  const full = "f".repeat(64);
  for (const [i, st] of ["pending", "uploading", "uploaded", "ready", "failed"].entries())
    LEDGER._db.prepare("INSERT INTO backups (backup_id, snapshot_at, created_at, status,"
      + " main_db_hash, ledger_db_hash, object_key, object_bytes, object_hash,"
      + " maintenance_epoch, key_fingerprint) VALUES (?,?,?,?,?,?,?,?,?,?,?)")
      .run(String(i).repeat(32).slice(0, 32), now - 1000, now, st,
           full, full, "shhh/x.enc", 10, full, 7, "0".repeat(16));
  const blocking = LEDGER._db.prepare(
    `SELECT COUNT(*) AS n FROM backups b WHERE ${BACKUP_BLOCKS_SQL} AND b.snapshot_at <= ?`).get(now).n;
  assert.equal(blocking, 5,
    t(`R10: ★ 막아야 할 상태가 ${blocking}개다 — uploading 이 정리를 안 막는다`));
}

// ══ R11. **모든 중단 지점에서** 교차시킨다 — 남은 순서가 하나도 없나 ══════
// R1·R3 은 배리어를 한 자리에 뒀다. 「거기만 안전한 것」과 「어디서든 안전한 것」은 다르다.
//
// **배리어를 어디에 거나 (2026-08-28 · 위협 92).** 생산자가 내는 **외부 명령 전부** 앞이다 —
// `runBackup` 이 직접 내는 것뿐 아니라 **inventory 가 내는 SQL 도 같은 runner** 를 지난다.
// 그래서 상태 전이(`insertPending` · `setUploading` · `setUploaded` · `setReady`)가 각각
// 실제로 실행된 경계가 된다. 마지막 자리(`at === steps`)는 명령이 없으므로 **반환 직후**에
// 완주시킨다. ⛔ 옛 판은 그 자리를 `fired || at === steps` 로 통과시켜서 **reconciliation 을
// 한 번도 안 돌린 회차를 「경계를 쟀다」로 셌다.** 이제 `fired` 를 그냥 요구한다.
// ⚠️ 「전수」는 **여기서 실제로 실행한 경계**에만 쓴다 — 실행 목록은 아래 pre-pass 가 만든다.
{
  // 한 번의 정상 백업이 내는 명령 수를 먼저 잰다(배리어 자리 수).
  let steps = 0;
  const cmds = [];
  {
    const LEDGER = makeLedger(), put = new Map();
    const base = mkRun(LEDGER, put);
    const run = async (c, a) => { steps++; cmds.push((a || []).join(" ")); return base(c, a); };
    await runBackup({ env: ENV, run, inventory: makeInventory({ ledgerDb: "shhh-ledger" }, run) });
    assert.ok(steps >= 12, t(`R11: 배리어 자리가 ${steps}개뿐이다 — 교차를 다 못 잰다`));
    // 핵심 상태 전이가 **실행 목록 안에** 실제로 있어야 한다. 없으면 그 전이 앞에서는
    // 아무도 끼어들지 않은 것이고, 그러면 아래 「전수」는 거짓말이다.
    for (const need of ["'pending'", "'uploading'", "'uploaded'", "'ready'", "object put"])
      assert.ok(cmds.some((c) => c.includes(need)),
        t(`R11: ★ 실행한 경계에 ${need} 가 없다 — 그 전이는 교차를 안 쟀다`));
  }
  for (let at = 0; at <= steps; at++) {
    for (const who of ["manual", "cron"]) {
      const LEDGER = makeLedger(), put = new Map();
      const cronEnv = { LEDGER, BACKUPS: { head: async (k) => (put.has(k) ? { size: 1 } : null) } };
      let i = 0, fired = false;
      const base = mkRun(LEDGER, put);
      let inv;
      const cross = async () => {
        fired = true;
        if (who === "manual") await reconcile({ env: ENV, run: mkRun(LEDGER, put), inventory: inv });
        else await reconcileBackups(cronEnv, Date.now());
      };
      const run = async (c, a) => {
        if (i++ === at) await cross();      // 한 번만 — `i` 가 `at` 과 같아지는 순간은 하나다
        return base(c, a);
      };
      inv = makeInventory({ ledgerDb: "shhh-ledger" }, run);
      const r = await runBackup({ env: ENV, run, inventory: inv });
      if (!fired) await cross();          // 마지막 자리: 명령이 없으므로 **반환 직후**에 완주시킨다
      const row = rowOf(LEDGER, r.backupId);
      const present = put.has(objectKeyFor(r.backupId));
      // ⛔ **이 조합이 하나라도 나오면 삭제 표식이 근거 없이 지워진다.**
      assert.ok(!(row && row.status === "aborted" && present),
        t(`R11: ★ ${who} 이 ${at}번째 명령 앞에서 끼어들었더니 aborted + 객체 존재다`));
      // 성공했다면 반드시 ready 이고, 실패했다면 객체가 없거나 「모른다」로 남아 막는다.
      if (r.ok) assert.equal(row.status, "ready", t(`R11: ${who}/${at} 성공인데 ${row.status} 다`));
      else assert.ok(!present || (row && row.status !== "aborted"),
        t(`R11: ${who}/${at} 실패인데 객체가 남고 행이 안 막는다 (${row && row.status})`));
      // ⛔ 예외 통과 없음. 실행하지 않은 경계를 「전수」에 세지 않는다.
      assert.ok(fired, t(`R11: ${who}/${at} reconciliation 을 아예 안 돌렸다`));
    }
  }
}

// ══ R12. **`uploading` 이 영원히 막지는 않는다** — 닫히는 길이 실제로 있다 ══
// 새 상태가 「절대 안 닫히는 행」을 만들면 위협 85 가 고친 상태로 되돌아간다.
{
  const LEDGER = makeLedger(), put = new Map();
  const now = Date.now();
  const id = "9".repeat(32);
  LEDGER._db.prepare("INSERT INTO backups (backup_id, snapshot_at, created_at, status)"
    + " VALUES (?,?,?,'uploading')").run(id, now, now - 12 * 3600e3);
  const env = { LEDGER, BACKUPS: { head: async () => null } };
  // 1) 크론은 닫지 않고 **경보**로 올린다.
  const a = await reconcileBackups(env, now);
  assert.equal(rowOf(LEDGER, id).status, "uploading", t("R12: 크론이 방치된 행을 스스로 닫았다"));
  assert.ok(a.stuck >= 1, t("R12: 방치가 경보로 안 올라간다"));
  // 2) 운영자가 runbook 절차대로 `failed` 로 옮긴다(⛔ `aborted` 가 아니다).
  const upd = LEDGER._db.prepare(
    "UPDATE backups SET status = 'failed', last_error_code = 'stuck_upload'"
    + " WHERE backup_id = ? AND status = 'uploading'").run(id);
  assert.equal(Number(upd.changes), 1, t("R12: ★ 운영자 절차가 전이표에 막힌다 — 닫는 길이 없다"));
  // 3) 그 다음 회차가 **부재를 확인해** 닫는다.
  await reconcileBackups(env, now + 1000);
  const row = rowOf(LEDGER, id);
  assert.equal(row.status, "deleted", t(`R12: ★ 부재를 확인해도 안 닫힌다 (${row.status})`));
  assert.ok(row.deleted_at, t("R12: deleted 인데 확인 시각이 없다"));
  // 4) 닫힌 행은 더 이상 삭제 표식 정리를 막지 않는다.
  const blocking = LEDGER._db.prepare(
    `SELECT COUNT(*) AS n FROM backups b WHERE ${BACKUP_BLOCKS_SQL}`).get().n;
  assert.equal(blocking, 0, t("R12: ★ 닫힌 행이 아직도 막는다 — 보유기간이 무한이 된다"));
}

// ══ R-장벽. **남의 자물쇠** — 백업은 자물쇠를 못 잡고 아무것도 안 적으며, 재대조도 행을 못 닫는다 ══
// (PWA-4 묶음 4-0b · 4-0c · 계획서 §9 · §10). 백업 행은 이제 **자물쇠를 잡는 묶음**만 적는다 — 그래서
// 남의 자물쇠 중에는 잡기에서 멈추고(`barrier_lost`) 행도 객체도 없다.
{
  const LEDGER = makeLedger(), put = new Map();
  LEDGER._db.prepare("UPDATE maintenance SET barrier_kind = 'migration', barrier_owner = 'other',"
    + " barrier_expires_at = 9e15, barrier_generation = 1 WHERE id = 1").run();
  const inv = makeInventory({ ledgerDb: "shhh-ledger" }, mkRun(LEDGER, put));
  const r = await runBackup({ env: ENV, run: mkRun(LEDGER, put), inventory: inv });
  assert.equal(r.ok, false, t("R-장벽: 남의 자물쇠 중에 백업이 성공했다"));
  assert.equal(r.code, "barrier_lost", t(`R-장벽: 자물쇠 잡기가 아닌 곳에서 멈췄다 (${r.code})`));
  assert.equal(LEDGER._db.prepare("SELECT barrier_owner o FROM maintenance WHERE id = 1").get().o, "other",
    t("R-장벽: ★ 남의 자물쇠를 건드렸다"));
  assert.equal(LEDGER._db.prepare("SELECT COUNT(*) n FROM backups").get().n, 0,
    t("R-장벽: ★ 남의 자물쇠 중에 백업 행이 발급됐다"));
  assert.equal(put.size, 0, t("R-장벽: 남의 자물쇠 중에 객체를 올렸다"));
  // 재대조 — 객체가 없는 발급 행이 있어도 중단으로 닫지 않는다.
  const BKX = "ab".repeat(16);
  LEDGER._db.prepare("INSERT INTO backups (backup_id, snapshot_at, created_at, status, object_key)"
    + " VALUES (?, 1, 1, 'pending', ?)").run(BKX, objectKeyFor(BKX));
  await reconcile({ env: ENV, run: mkRun(LEDGER, put), inventory: inv, now: Date.now() });
  assert.equal(rowOf(LEDGER, BKX).status, "pending", t("R-장벽: ★ 남의 자물쇠 중에 재대조가 행을 닫았다"));
  // 자물쇠를 풀면 같은 재대조가 닫는다 — 위 0행이 자물쇠 때문이었음을 확인한다.
  LEDGER._db.prepare("UPDATE maintenance SET barrier_kind = NULL, barrier_owner = NULL,"
    + " barrier_expires_at = NULL WHERE id = 1").run();
  await reconcile({ env: ENV, run: mkRun(LEDGER, put), inventory: inv, now: Date.now() });
  assert.equal(rowOf(LEDGER, BKX).status, "aborted", t("R-장벽: 자물쇠가 없는데도 재대조가 닫지 못했다"));
}

// ══ R-장벽-통합. **백업 도구가 진짜 자물쇠 위에서 돈다**(PWA-4 묶음 4-0c · 계획서 §10) ══
// 통역사째 진짜 장부를 쓴다. 잡기 · 선등록 · 바깥 단계 앞뒤 주인 확인 · 실패해도 풀기 · 실패 기록과 풀기 한 묶음.
{
  const maintOf = (L) => L._db.prepare(
    "SELECT mode, barrier_kind k, barrier_owner o, barrier_generation g FROM maintenance WHERE id = 1").get();
  const failExport = (inner) => async (c, a) =>
    a[1] === "d1" && a[2] === "export" ? { code: 1, out: "", err: "boom" } : inner(c, a);

  // ㄱ. 선등록 — 잡기 묶음이 정해진 객체 이름과 자물쇠 세대를 적는다. 성공하면 풀고 점검을 연다.
  {
    const L = makeLedger(), put = new Map();
    let seen = null;
    const run = mkRun(L, put, { onExport: async () => {
      if (seen) return;
      seen = { row: L._db.prepare("SELECT * FROM backups").get(), m: maintOf(L) };
    } });
    const r = await runBackup({ env: ENV, run, inventory: makeInventory({ ledgerDb: "shhh-ledger" }, run) });
    assert.equal(r.ok, true, t(`통합-ㄱ: 자물쇠 위 백업이 실패했다 (${r.code})`));
    assert.equal(seen.row.status, "pending", t("통합-ㄱ: export 전에 사본 행이 「대기」로 없다"));
    assert.equal(seen.row.object_key, objectKeyFor(r.backupId), t("통합-ㄱ: ★ 객체 이름을 미리 적지 않았다"));
    assert.equal(Number(seen.row.barrier_generation), Number(seen.m.g), t("통합-ㄱ: ★ 사본 행의 세대가 자물쇠 세대가 아니다"));
    assert.equal(seen.m.o, r.backupId, t("통합-ㄱ: export 중 자물쇠 주인이 이 백업이 아니다"));
    assert.equal(seen.m.k, "backup", t("통합-ㄱ: 사본 자물쇠가 아니다"));
    const m = maintOf(L);
    assert.ok(m.k === null && m.mode === "open", t(`통합-ㄱ: ★ 성공했는데 자물쇠가 남았다 (${JSON.stringify(m)})`));
  }

  // ㄴ. 올리기 전 실패 — 「중단」으로 닫고 반드시 푼다.
  {
    const L = makeLedger(), put = new Map();
    const run = failExport(mkRun(L, put));
    const r = await runBackup({ env: ENV, run, inventory: makeInventory({ ledgerDb: "shhh-ledger" }, run) });
    assert.equal(r.ok, false, t("통합-ㄴ: export 가 실패했는데 성공이라 한다"));
    assert.equal(rowOf(L, r.backupId).status, "aborted", t("통합-ㄴ: 올린 적 없는 실패가 「중단」이 아니다"));
    assert.equal(r.released, true, t("통합-ㄴ: ★ 실패했는데 자물쇠를 안 풀었다"));
    assert.equal(maintOf(L).k, null, t("통합-ㄴ: ★ 실패 뒤 자물쇠가 남았다"));
  }

  // ㄷ. 올리기의 답을 잃었다 — 「실패」 기록과 풀기가 한 묶음이다.
  {
    const L = makeLedger(), put = new Map();
    const inner = mkRun(L, put);
    const run = async (c, a) => a[1] === "r2" && a[3] === "put" ? { code: 1, out: "", err: "timeout" } : inner(c, a);
    const r = await runBackup({ env: ENV, run, inventory: makeInventory({ ledgerDb: "shhh-ledger" }, run) });
    assert.equal(rowOf(L, r.backupId).status, "failed", t("통합-ㄷ: 답을 잃은 올리기가 「실패(모름)」가 아니다"));
    assert.equal(r.released, true, t("통합-ㄷ: 실패 기록 뒤 자물쇠를 안 풀었다"));
  }

  // ㄹ. 그 묶음이 안 되면 자물쇠가 남는다 — 실패 기록 없이 풀리지 않는다(넘겨받기가 푼다).
  {
    const L = makeLedger(), put = new Map();
    const inner = mkRun(L, put);
    let upFailed = false;
    const run = async (c, a) => {
      if (a[1] === "r2" && a[3] === "put") { upFailed = true; return { code: 1, out: "", err: "timeout" }; }
      if (upFailed && a[1] === "d1" && String(a[a.indexOf("--command") + 1]).includes(";\n"))
        return { code: 1, out: "", err: "network" };
      return inner(c, a);
    };
    const r = await runBackup({ env: ENV, run, inventory: makeInventory({ ledgerDb: "shhh-ledger" }, run) });
    assert.equal(r.released, false, t("통합-ㄹ: 풀기 묶음이 실패했는데 풀었다고 한다"));
    assert.equal(maintOf(L).o, r.backupId, t("통합-ㄹ: ★ 실패 기록 없이 자물쇠가 풀렸다"));
    assert.equal(rowOf(L, r.backupId).status, "uploading", t("통합-ㄹ: ★ 묶음이 반만 됐다"));
  }

  // ㅁ. 바깥 단계 앞뒤 주인 확인 — export 도중 넘겨받기면 아무것도 쓰지 않고 멈추고 남의 자물쇠를 안 푼다.
  {
    const L = makeLedger(), put = new Map();
    const run = mkRun(L, put, { onExport: async () => {
      L._db.prepare("UPDATE maintenance SET barrier_owner = 'other', barrier_generation = barrier_generation + 1"
        + " WHERE id = 1").run();
      L._db.prepare("UPDATE backups SET status = 'discarded', discarded_at = 1").run();
    } });
    const r = await runBackup({ env: ENV, run, inventory: makeInventory({ ledgerDb: "shhh-ledger" }, run) });
    assert.equal(r.code, "barrier_lost", t(`통합-ㅁ: 넘겨받긴 뒤의 답이 자물쇠 잃음이 아니다 (${r.code})`));
    assert.equal(put.size, 0, t("통합-ㅁ: ★ 자물쇠를 잃고도 올렸다"));
    assert.equal(maintOf(L).o, "other", t("통합-ㅁ: ★ 남의 자물쇠를 풀었다"));
    assert.equal(rowOf(L, r.backupId).status, "discarded", t("통합-ㅁ: ★ 버린 행을 덮어썼다"));
  }

  // ㅅ. 백업 기록 쓰기의 「내가 주인일 때만」 — 올리는 중에 주인만 바뀌면(행은 그대로) 「올림」을 못 적는다.
  {
    const L = makeLedger(), put = new Map();
    const inner = mkRun(L, put);
    const run = async (c, a) => {
      const out = await inner(c, a);
      if (a[1] === "r2" && a[3] === "put")
        L._db.prepare("UPDATE maintenance SET barrier_owner = 'other' WHERE id = 1").run();
      return out;
    };
    const r = await runBackup({ env: ENV, run, inventory: makeInventory({ ledgerDb: "shhh-ledger" }, run) });
    assert.equal(r.code, "barrier_lost", t(`통합-ㅅ: 주인이 바뀌었는데 답이 ${r.code} 다`));
    assert.equal(rowOf(L, r.backupId).status, "uploading", t("통합-ㅅ: ★ 주인이 아닌데 「올림」을 적었다"));
  }

  // ㅇ. 예상 밖 예외(명령이 던진다)도 실패다 — 올리기 전이면 「중단」, 올리기 중이면 「실패」, 둘 다 푼다.
  for (const [where, want] of [["export", "aborted"], ["put", "failed"]]) {
    const L = makeLedger(), put = new Map();
    const inner = mkRun(L, put);
    const run = async (c, a) => {
      if (where === "export" && a[1] === "d1" && a[2] === "export") throw new Error("spawn EAGAIN");
      if (where === "put" && a[1] === "r2" && a[3] === "put") throw new Error("spawn EAGAIN");
      return inner(c, a);
    };
    const r = await runBackup({ env: ENV, run, inventory: makeInventory({ ledgerDb: "shhh-ledger" }, run) });
    assert.equal(r.code, "unexpected", t(`통합-ㅇ: ${where} 예외의 답이 ${r.code} 다`));
    assert.equal(rowOf(L, r.backupId).status, want, t(`통합-ㅇ: ★ ${where} 예외 뒤 기록이 ${want} 가 아니다`));
    assert.equal(maintOf(L).k, null, t(`통합-ㅇ: ★ ${where} 예외 뒤 자물쇠가 남았다`));
  }

  // ㅈ. 첫 내려받기 중에 넘겨받기면 둘째 내려받기를 시작하지 않는다 · 권리를 딴 뒤 넘겨받기면 올리지 않는다.
  {
    const L = makeLedger(), put = new Map();
    let exports = 0;
    const inner = mkRun(L, put);
    const run = async (c, a) => {
      if (a[1] === "d1" && a[2] === "export" && ++exports === 1)
        L._db.prepare("UPDATE maintenance SET barrier_owner = 'other' WHERE id = 1").run();
      return inner(c, a);
    };
    const r = await runBackup({ env: ENV, run, inventory: makeInventory({ ledgerDb: "shhh-ledger" }, run) });
    assert.equal(r.code, "barrier_lost", t(`통합-ㅈ: 넘겨받긴 뒤 답이 ${r.code} 다`));
    assert.equal(exports, 1, t("통합-ㅈ: ★ 자물쇠를 잃고도 둘째 내려받기를 시작했다"));
  }
  {
    const L = makeLedger(), put = new Map();
    const inner = mkRun(L, put);
    const run = async (c, a) => {
      const out = await inner(c, a);
      if (a[1] === "d1" && /SET status = 'uploading'/.test(String(a[a.indexOf("--command") + 1])))
        L._db.prepare("UPDATE maintenance SET barrier_owner = 'other' WHERE id = 1").run();
      return out;
    };
    const r = await runBackup({ env: ENV, run, inventory: makeInventory({ ledgerDb: "shhh-ledger" }, run) });
    assert.equal(r.code, "barrier_lost", t(`통합-ㅈ: 권리 뒤 넘겨받기의 답이 ${r.code} 다`));
    assert.equal(put.size, 0, t("통합-ㅈ: ★ 자물쇠를 잃고도 올렸다"));
  }

  // ㅂ. 적는 만료는 언제나 코드의 값 하나다(회의 43 · 결정4-가 를 바꿨다) — 환경값으로 못 바꾼다.
  for (const v of [undefined, "1", "3600000"]) {
    const L = makeLedger(), put = new Map(), T0 = 5e12;
    let exp = null;
    const run = mkRun(L, put, { onExport: async () => { exp = L._db.prepare("SELECT barrier_expires_at e FROM maintenance").get().e; } });
    const r = await runBackup({ env: { ...ENV, BACKUP_BARRIER_TTL_MS: v }, now: T0, run, inventory: makeInventory({ ledgerDb: "shhh-ledger" }, run) });
    assert.equal(r.ok, true, t(`통합-ㅂ: 시작하지 못했다 (${r.code})`));
    assert.equal(Number(exp), T0 + BACKUP_TAKEOVER_MS, t(`통합-ㅂ: ★ 적은 만료가 정한 값이 아니다 (${v})`));
  }
  assert.equal(BACKUP_TAKEOVER_MS, 600_000, t("통합-ㅂ: 정한 값(10분)이 바뀌었다 — 다시 재고 승인받은 커밋에서만 바꾼다"));

  // ── 사본 자물쇠를 사람이 넘겨받아 푼다(회의 43) ──
  // 도구가 첫 내려받기에서 죽은 세상. `alive()` 를 부르면 죽은 줄 알았던 도구가 깨어나 끝까지 간다.
  const T0 = 5e12, LATE = T0 + BACKUP_TAKEOVER_MS + 1;
  const stuck = async (at = (a) => a[1] === "d1" && a[2] === "export") => {
    const L = makeLedger(), put = new Map(), run = mkRun(L, put);
    let wake, reached;
    const gate = new Promise((ok) => { wake = ok; }), died = new Promise((ok) => { reached = ok; });
    let once = false;
    const tool = runBackup({ env: ENV, now: T0, inventory: makeInventory({ ledgerDb: "shhh-ledger" }, (...x) => slow(...x)),
      run: (...x) => slow(...x) });
    async function slow(c, a) {
      if (!once && at(a)) { once = true; reached(); await gate; }
      return run(c, a);
    }
    await died;
    return { L, put, run, alive: () => { wake(); return tool; } };
  };
  const take = (w, o = {}) => runBackupTakeover({ env: ENV, now: LATE, run: w.run, confirm: true, ...o });
  const row = (w) => w.L._db.prepare("SELECT backup_id, status FROM backups").get();

  // ㅊ. 만료 뒤 넘겨받으면 버리고 · 풀고 · 연다. 늦게 깨어난 도구는 올리지 못하고 성공이라 하지 않는다.
  {
    const w = await stuck();
    const early = await take(w, { now: T0 + BACKUP_TAKEOVER_MS });
    assert.deepEqual([early.ok, early.code, maintOf(w.L).k], [false, "not_expired", "backup"],
      t("통합-ㅊ: ★ 정확히 만료 시각에(아직 안 지났는데) 넘겨받았다 " + JSON.stringify(early)));
    const no = await take(w, { confirm: false });
    assert.deepEqual([no.ok, no.code, maintOf(w.L).g], [false, "config", 1], t("통합-ㅊ: ★ 확인 없이 넘겨받았다"));
    const r = await take(w);
    assert.deepEqual([r.ok, r.step, r.discarded], [true, "released", 1], t("통합-ㅊ: 답 " + JSON.stringify(r)));
    const m = maintOf(w.L);
    assert.deepEqual([m.mode, m.k, m.g], ["open", null, 2], t("통합-ㅊ: ★ 넘겨받았는데 안 열렸다 " + JSON.stringify(m)));
    assert.equal(row(w).status, "discarded", t("통합-ㅊ: 죽은 회차의 사본을 안 버렸다"));
    const late = await w.alive();
    assert.deepEqual([late.ok, late.code, w.put.size], [false, "barrier_lost", 0], t("통합-ㅊ: ★ 넘겨받긴 도구가 계속 갔다 " + JSON.stringify(late)));
    assert.deepEqual([maintOf(w.L).mode, row(w).status], ["open", "discarded"], t("통합-ㅊ: 늦은 도구가 장부를 바꿨다"));
    assert.equal((await take(w)).code, "no_barrier", t("통합-ㅊ: 풀린 뒤 다시 친 답이 「잠금 없음」이 아니다"));
  }
  // ㅋ. 「준비됨」을 적은 뒤 풀기 앞에서 멈췄다가 넘겨받겼다 — 사본은 버려졌으므로 성공이 아니다.
  {
    const w = await stuck((a) => a[1] === "d1" && /barrier_kind = NULL/.test(String(a[a.indexOf("--command") + 1])));
    assert.equal(row(w).status, "ready", t("통합-ㅋ: 준비가 안 됐다"));
    // 배리어가 넘겨받기의 풀기까지 잡지 않게 진짜 통로로 보낸다.
    assert.equal((await take(w)).ok, true, t("통합-ㅋ: 못 넘겨받았다"));
    const late = await w.alive();
    assert.deepEqual([late.ok, late.step, late.code, row(w).status], [false, "release", "barrier_lost", "discarded"],
      t("통합-ㅋ: ★ 버려진 사본을 성공이라 했다 " + JSON.stringify(late)));
  }
  // ㅌ. 사본 자물쇠가 아니면 — 공사든 나중에 생길 모르는 종류든 — 만료됐어도 이 명령이 건드리지 않는다.
  for (const kind of ["migration", "someday"]) {
    const w = await stuck();
    w.L._db.prepare("UPDATE maintenance SET barrier_kind = ?").run(kind);
    const before = maintOf(w.L), r = await take(w);
    assert.deepEqual([r.ok, r.code], [false, "not_backup"], t("통합-ㅌ: " + JSON.stringify(r)));
    assert.deepEqual(maintOf(w.L), before, t(`통합-ㅌ: ★ ${kind} 자물쇠를 건드렸다`));
    await w.alive();   // 임시 폴더를 치우게 끝까지 보낸다
  }
  // ㅍ. 풀고 셔터를 올리다 끊기면 성공이라 하지 않는다 · 설정이 없거나 섞이면 아무것도 안 보낸다.
  {
    const w = await stuck();
    let freed = false;
    const r = await take(w, { run: async (c, a) => {
      if (freed) return { code: 1, out: "", err: "network" };
      const out = await w.run(c, a);
      if (/barrier_kind = NULL/.test(String(a[a.indexOf("--command") + 1]))) freed = true;
      return out;
    } });
    assert.deepEqual([r.ok, r.step, maintOf(w.L).mode, maintOf(w.L).k], [false, "reopen", "maintenance", null],
      t("통합-ㅍ: ★ 셔터가 내려간 채 성공이라 했다 " + JSON.stringify(r)));
    for (const bad of [{ BACKUP_LEDGER_DB: "" }, { BACKUP_LEDGER_DB: "shhh-ledger-staging" }]) {
      let sent = 0;
      const c = await take(w, { env: { ...ENV, ...bad }, run: async () => { sent++; return { code: 1 }; } });
      assert.deepEqual([c.code, sent], ["config", 0], t("통합-ㅍ: ★ 잘못된 설정으로 명령을 보냈다"));
    }
    await w.alive();
  }
  // ㅎ. 도구가 **어느 명령 앞뒤에서** 죽어도 — 자물쇠가 남았으면 이 명령이 풀고 손님이 다시 되고, 깨어난 도구는
  //     성공이라 하지 않고 장부를 안 바꾼다. 자물쇠가 안 남았으면 이 명령은 아무것도 안 바꾼다(근거 M99).
  //     같은 자리를 **정리 크론**이 푸는 것으로도 전부 돈다(회의 46) — 크론은 정리도 하므로 셔터 줄만 견준다.
  {
    let total = 0, held = 0;
    { const L = makeLedger(), run = mkRun(L, new Map()), counted = async (c, a) => { total++; return run(c, a); };
      assert.equal((await runBackup({ env: ENV, now: T0, run: counted })).ok, true, t("통합-ㅎ: 기준 회차가 실패했다")); }
    const see = (w) => JSON.stringify([maintOf(w.L), w.L._db.prepare("SELECT backup_id, status FROM backups").all()]);
    const cron = async (w) => {
      const env = { D1_PLAN: "free", DB: makeD1(), LEDGER: w.L, BACKUPS: { head: async () => null } };
      env.DB._db.prepare("UPDATE write_fence SET epoch = ?").run(w.L._db.prepare("SELECT epoch FROM maintenance").get().epoch);
      try { return { ok: !(await runCleanup(env, LATE)).skipped }; } catch (e) { return { ok: e.message === "backup reconcile incomplete", e: e.message }; }
    };
    for (const by of ["사람", "크론"]) for (let at = 0; at < total; at++) for (const done of [false, true]) {
      const L = makeLedger(), run = mkRun(L, new Map()), w = { L, run };
      let i = 0, wake, reached;
      const gate = new Promise((ok) => { wake = ok; }), died = new Promise((ok) => { reached = ok; });
      const tool = runBackup({ env: ENV, now: T0, run: async (c, a) => {
        if (i++ !== at) return run(c, a);
        const out = done ? await run(c, a) : null;
        reached(); await gate;
        return out || run(c, a);
      } });
      await died;
      const where = `${by} · ${at}번째 명령 ${done ? "뒤" : "앞"}`, before = see(w), was = maintOf(L), left = was.k;
      const r = await (by === "크론" ? cron(w) : take(w));
      if (!left && by === "크론") {
        assert.deepEqual(maintOf(L), was, t(`통합-ㅎ: ★ ${where} — 잠금이 없는데 셔터를 건드렸다`));
      } else if (!left) {
        assert.deepEqual([r.code, see(w)], ["no_barrier", before], t(`통합-ㅎ: ★ ${where} — 잠금이 없는데 장부를 바꿨다`));
      } else {
        held++;
        assert.deepEqual([r.ok, maintOf(L).mode, maintOf(L).k], [true, "open", null], t(`통합-ㅎ: ★ ${where} — 못 풀었다 ` + JSON.stringify(r)));
        assert.ok(await acquireLease(makeCliEnv({ cfg: { mainDb: "shhh-db", ledgerDb: "shhh-ledger" }, run }), LEASE_MODES_REQUEST, LATE + 1),
          t(`통합-ㅎ: ★ ${where} — 풀었는데 손님이 안 된다`));
      }
      const freed = see(w);
      wake();
      const late = await tool;
      if (left) assert.deepEqual([late.ok, see(w)], [false, freed], t(`통합-ㅎ: ★ ${where} — 깨어난 도구가 성공이라 하거나 장부를 바꿨다 ` + JSON.stringify(late)));
    }
    assert.ok(held >= 80, t(`통합-ㅎ: 잠금이 남는 자리가 ${held}곳뿐이다 — 재현이 헛돈다`));
  }
}

// ── 공사 도구(계획서 §11 · 4-0d) — 가입 표식 표 다시 짜기 ─────────────────────────────────────
// 주 장부는 **열 번째 앞까지의 진짜 공사 파일**로 만든 옛 모양이고, 별관은 진짜 장부 스키마다. 명령줄은
// 장부 이름으로 갈라 진짜 SQL 을 돌린다(여러 문장은 한 트랜잭션 — 원격에서 어디까지 쟀는지는 근거 M91).
{
  const LIM = { ttlMs: 600e3, rollbackProven: true };
  const BID = "b".repeat(32);
  const okVerify = async () => ({ ok: true });
  const mkMain = () => {
    const db = new DatabaseSync(":memory:");
    db.exec("PRAGMA foreign_keys = ON");
    for (const f of MAIN_BEFORE) db.exec(readFileSync(new URL("../migrations/" + f, import.meta.url), "utf8"));
    for (const [h, v, x] of [["h1", 1, 100], ["h2", 2, 200], ["h'3", 1, 300]])
      db.prepare("INSERT INTO consumed_signup_states (state_hash, key_version, expires_at) VALUES (?, ?, ?)").run(h, v, x);
    return db;
  };
  const mkSide = ({ bg = 1, maintGen = 1, status = "ready" } = {}) => {
    const LW = makeLedger(), L = LW._db;
    L.prepare("UPDATE maintenance SET barrier_generation = ? WHERE id = 1").run(maintGen);
    L.prepare(`INSERT INTO backups (backup_id, snapshot_at, created_at, status, main_db_hash, ledger_db_hash,
                 object_key, object_bytes, object_hash, maintenance_epoch, key_fingerprint, barrier_generation)
               VALUES (?, 1, 1, ?, 'm', 'l', 'k', 1, 'o', 0, 'f', ?)`).run(BID, status, bg);
    return { M: mkMain(), L, LW };
  };
  // hook(db, sql) — 명령 하나를 가로챈다. 답을 돌려주면 그것을 쓰고, 글자를 돌려주면 그 글자로 돌린다.
  const cliRun = ({ M, L }, hook = () => undefined) => async (cmd, args) => {
    const name = args[3], db = name === "shhh-db" ? M : L;
    let sql = args[args.indexOf("--command") + 1];
    const h = await hook(name, sql);
    if (h && typeof h === "object") return h;
    if (typeof h === "string") sql = h;
    db.exec("BEGIN");
    try {
      const out = sql.split(/;\n/).map((q) => {
        const st = db.prepare(q);
        return /^\s*(select|pragma)/i.test(q) ? { results: st.all(), meta: { changes: 0 } }
          : { results: [], meta: { changes: Number(st.run().changes) } };
      });
      db.exec("COMMIT");
      return { code: 0, err: "", out: JSON.stringify(out) };
    } catch (e) { db.exec("ROLLBACK"); return { code: 1, out: "", err: String(e && e.message) }; }
  };
  const go = (side, o = {}) => runRebuild({ env: ENV, now: 1000, run: cliRun(side, o.hook), backupId: BID,
    approved: true, limits: LIM, verify: okVerify, ...o });
  const marks = (M) => M.prepare("SELECT * FROM consumed_signup_states ORDER BY state_hash").all()
    .map((r) => ({ state_hash: r.state_hash, key_version: r.key_version, expires_at: r.expires_at,
                   ...("kind" in r ? { kind: r.kind } : {}) }));
  const cols = (M) => M.prepare("PRAGMA table_info(consumed_signup_states)").all().map((c) => c.name);
  const bar = (L) => ({ ...L.prepare("SELECT mode, barrier_kind, barrier_generation FROM maintenance WHERE id = 1").get() });
  const fence = (M) => M.prepare("SELECT generation FROM migration_fence WHERE id = 1").get().generation;
  const untouched = (side, label, gen = 1) => {
    assert.equal(cols(side.M).includes("kind"), false, t(`${label}: 표가 다시 짜였다`));
    assert.deepEqual(bar(side.L), { mode: "open", barrier_kind: null, barrier_generation: gen },
      t(`${label}: 자물쇠 칸이 움직였다 ` + JSON.stringify(bar(side.L))));
  };

  // 공사-ㄱ. 시작 조건 — 하나라도 안 되면 **자물쇠를 잡지 않는다**(4-0d-나).
  for (const [label, o, prep, code, step] of [
    ["만료 값 없음", { limits: { ...LIM, ttlMs: null } }, null, "config", "barrier_ttl"],
    ["만료 값 0", { limits: { ...LIM, ttlMs: 0 } }, null, "config", "barrier_ttl"],
    ["만료 값 음수", { limits: { ...LIM, ttlMs: -1 } }, null, "config", "barrier_ttl"],
    ["되돌림 증명 없음", { limits: { ...LIM, rollbackProven: false } }, null, "config", "rollback_unproven"],
    ["승인 없음", { approved: false }, null, "config", "approval"],
    // 앞 공사는 일지가 아니라 **모양**으로 잰다(절차서가 일지를 안 남기는 명령으로 올린다) — 표 · 트리거 · 칸.
    ["본관 아홉 번째 표 없음", {}, (s) => s.M.exec("DROP TABLE migration_fence"), "order"],
    ["별관 여덟 번째 트리거 없음", {}, (s) => s.L.exec("DROP TRIGGER backups_discarded_terminal"), "order"],
    ["별관 표의 칸 빠짐", {}, (s) => s.L.exec(
        "ALTER TABLE write_leases RENAME TO wl_old; CREATE TABLE write_leases (lease_id TEXT PRIMARY KEY)"), "order"],
    ["사진 준비 안 됨", {}, (s) => s.L.prepare("UPDATE backups SET status = 'failed'").run(), "backup_not_ready"],
    ["사진이 지난 공사 앞", {}, (s) => { s.M.exec(`CREATE TABLE rebuild_history (name TEXT PRIMARY KEY,
        barrier_generation INTEGER NOT NULL, applied_at INTEGER NOT NULL)`);
        s.M.prepare("INSERT INTO rebuild_history VALUES ('earlier', 1, 0)").run(); }, "backup_stale"],
    ["사진 세대가 지금보다 큼", {}, (s) => s.L.prepare("UPDATE backups SET barrier_generation = 5").run(), "backup_stale"],
    ["다시 풀어 보기 실패", { verify: async () => ({ ok: false, code: "verify" }) }, null, "backup_verify"],
  ]) {
    const side = mkSide();
    if (prep) prep(side);
    const r = await go(side, o);
    assert.equal(r.code, code, t(`공사-ㄱ(${label}): 답이 다르다 ` + JSON.stringify(r)));
    if (step) assert.equal(r.step, step, t(`공사-ㄱ(${label}): 막은 자리가 다르다 ` + JSON.stringify(r)));
    untouched(side, `공사-ㄱ(${label})`);
  }
  // 값 셋은 회의 41 에서 정했다(2026-12-24 사용자 결정 가) — 다시 재지 않고 바꾸면 여기서 멈춘다.
  assert.deepEqual([REBUILD_BARRIER_TTL_MS, REMOTE_ROLLBACK_PROVEN, REBUILD_MAX_ROWS], [600_000, true, 3050],
    t("공사-ㄱ: 정한 값이 바뀌었다"));
  // 인자 없이 부르면 그 값으로 시작한다 — 자물쇠의 만료는 **도구를 켠 때**부터 10분이다.
  {
    const side = mkSide();
    let exp = null;
    const r = await go(side, { limits: undefined, hook: () => {
      exp ??= side.L.prepare("SELECT barrier_expires_at AS x FROM maintenance").get().x; } });
    assert.deepEqual([r.ok, r.rebuilt, exp], [true, true, 1000 + 600_000], t("공사-ㄱ(정한 값 그대로): " + JSON.stringify(r)));
  }

  // 공사-ㅋ. 줄 수 — 잰 만큼(3,050)은 되고 한 줄 더 많으면 본관에 아무것도 안 쓰고 푼다. 세는 때는 자물쇠 뒤다:
  // 시작할 때 맞았어도 비움 뒤에 넘으면 막는다.
  const fill = (M, n) => M.prepare(`INSERT INTO consumed_signup_states WITH RECURSIVE c(i) AS
    (SELECT 1 UNION ALL SELECT i + 1 FROM c WHERE i < ?) SELECT 'fill' || i, 1, 500 FROM c`).run(n);
  for (const [label, first, late, want] of [["딱 맞음", 3047, 0, true], ["하나 많음", 3048, 0, false], ["비움 직전에 늘어남", 3047, 1, false]]) {
    const side = mkSide();
    fill(side.M, first);
    let grown = false;
    const r = await go(side, { hook: (n, sql) => {
      if (late && !grown && /SET drained_at = /.test(sql)) {
        grown = true;
        side.M.prepare("INSERT INTO consumed_signup_states VALUES ('late', 1, 1)").run();
      }
    } });
    assert.equal(grown, !!late, t(`공사-ㅋ(${label}): 끼어들 자리를 못 찾았다`));
    assert.deepEqual([r.ok, r.code, r.released], want ? [true, null, true] : [false, "too_many_rows", true],
      t(`공사-ㅋ(${label}): ` + JSON.stringify(r)));
    assert.deepEqual([cols(side.M).includes("kind"), fence(side.M), bar(side.L).barrier_kind], [want, want ? 2 : 0, null],
      t(`공사-ㅋ(${label}): 막았는데 본관에 썼거나 안 풀었다`));
  }
  {
    const side = mkSide();
    const r = await go(side, { hook: (n, sql) => /^SELECT count\(\*\) AS n FROM consumed_signup_states$/.test(sql)
      ? { code: 1, out: "", err: "network" } : undefined });
    assert.deepEqual([r.step, r.code, r.released, fence(side.M)], ["size", "ledger_error", true, 0],
      t("공사-ㅋ(못 셈): " + JSON.stringify(r)));
  }

  // 공사-ㄴ. 정상 — 옛 행이 전부 「옛 것」으로 그대로 · 일지 한 줄 · 본관 공사 세대 = 자물쇠 세대 · 풀었다.
  {
    const side = mkSide();
    const before = marks(side.M);
    const r = await go(side);
    assert.deepEqual([r.ok, r.rebuilt, r.generation, r.released], [true, true, 2, true], t("공사-ㄴ: 답 " + JSON.stringify(r)));
    assert.deepEqual(marks(side.M), before.map((x) => ({ ...x, kind: "legacy" })), t("공사-ㄴ: 옛 행이 그대로 옮겨지지 않았다"));
    assert.ok(cols(side.M).includes("account_claim_nonce"), t("공사-ㄴ: 새 모양이 아니다"));
    assert.equal(side.M.prepare("SELECT count(*) AS n FROM sqlite_master WHERE name = 'consumed_signup_states_new'").get().n, 0,
      t("공사-ㄴ: 반쯤 만든 표가 남았다"));
    assert.ok(side.M.prepare("SELECT 1 FROM sqlite_master WHERE type = 'index' AND name = 'consumed_signup_states_exp'").get(),
      t("공사-ㄴ: 만료 인덱스가 없다"));
    assert.deepEqual({ ...side.M.prepare("SELECT name, barrier_generation FROM rebuild_history").get() },
      { name: REBUILD_NAME, barrier_generation: 2 }, t("공사-ㄴ: 일지가 틀렸다"));
    // 공사 뒤에 옛 코드로 되돌려도 가입 표식이 적힌다 — 배포된 옛 판(`cf0ea50`)이 쓰는 세 칸짜리 문장 그대로.
    side.M.prepare("INSERT INTO consumed_signup_states (state_hash, key_version, expires_at) VALUES ('old-code', 1, 400)").run();
    assert.equal(side.M.prepare("SELECT kind FROM consumed_signup_states WHERE state_hash = 'old-code'").get().kind, "legacy",
      t("공사-ㄴ: 옛 코드가 적은 표식이 「옛 것」이 아니다"));
    assert.equal(fence(side.M), 2, t("공사-ㄴ: 본관 공사 세대가 자물쇠 세대가 아니다"));
    assert.deepEqual(bar(side.L), { mode: "open", barrier_kind: null, barrier_generation: 2 }, t("공사-ㄴ: 풀지 않았다"));

    // 공사-ㄷ. 다시 돌리면 일지 · 모양이 「했다」 — 자물쇠를 잡지 않고 그대로 따른다(두 번 하지 않는다).
    const again = await go(side);
    assert.deepEqual([again.ok, again.step, again.rebuilt], [true, "already", false], t("공사-ㄷ: " + JSON.stringify(again)));
    assert.equal(bar(side.L).barrier_generation, 2, t("공사-ㄷ: 했는데 자물쇠를 또 잡았다"));
  }

  // 공사-ㄹ. 일지와 모양이 어긋나면 손대지 않고 멈춘다 — 일지만 「했다」 · 반쯤 만든 표.
  for (const [label, prep] of [
    ["일지만 했다", (s) => { s.M.exec(`CREATE TABLE rebuild_history (name TEXT PRIMARY KEY,
        barrier_generation INTEGER NOT NULL, applied_at INTEGER NOT NULL)`);
        s.M.prepare("INSERT INTO rebuild_history VALUES (?, 1, 0)").run(REBUILD_NAME); }],
    ["반쯤 만든 표", (s) => s.M.exec("CREATE TABLE consumed_signup_states_new (x INTEGER)")],
  ]) {
    const side = mkSide();
    prep(side);
    const r = await go(side);
    assert.equal(r.code, "state_mismatch", t(`공사-ㄹ(${label}): ` + JSON.stringify(r)));
    untouched(side, `공사-ㄹ(${label})`);
  }
  // 일지는 있는데 표가 새 모양과 다르다(칸 하나만 있음 · 인덱스 없음) — 했다로 읽지 않는다.
  for (const [label, wreck, code] of [
    ["새 칸이 하나뿐", "DROP TABLE consumed_signup_states; CREATE TABLE consumed_signup_states (state_hash TEXT PRIMARY KEY, kind TEXT, key_version INTEGER, expires_at INTEGER); CREATE INDEX consumed_signup_states_exp ON consumed_signup_states(expires_at)", "state_mismatch"],
    // 인덱스가 없으면 앞 공사 모양 확인(다섯 번째 공사의 인덱스)에서 먼저 막힌다.
    ["인덱스 없음", "DROP INDEX consumed_signup_states_exp", "order"],
  ]) {
    const side = mkSide();
    const r0 = await go(side);
    side.M.exec(wreck);
    const r = await go(side);
    assert.equal(r0.ok && r.code, code, t(`공사-ㄹ(일지 + ${label}): ` + JSON.stringify(r)));
  }
  // 모양만 바뀌었다(일지 없음) — 같은 갈래다.
  {
    const side = mkSide();
    const r0 = await go(side);
    side.M.exec("DROP TABLE rebuild_history");
    const r = await go(side);
    assert.equal(r0.ok && r.code, "state_mismatch", t("공사-ㄹ(모양만 바뀜): " + JSON.stringify(r)));
  }

  // 공사-ㅁ. 첫 문장 — 본관 공사 세대가 이 실행의 세대와 다르면 **묶음 전체**가 되돌려진다.
  for (const set of [0, 9]) {
    const side = mkSide();
    side.M.prepare("UPDATE migration_fence SET generation = ? WHERE id = 1").run(set);
    const e = makeCliEnv({ cfg: { mainDb: "shhh-db", ledgerDb: "shhh-ledger" }, run: cliRun(side) });
    await assert.rejects(e.DB.batch(rebuildSql({ generation: 2, now: 1 }).map((s) => e.DB.prepare(s.sql).bind(...s.args))),
      t(`공사-ㅁ(세대 ${set}): 틀린 세대의 묶음이 통과했다`));
    assert.equal(cols(side.M).includes("kind"), false, t(`공사-ㅁ(세대 ${set}): 표가 다시 짜였다`));
    assert.equal(side.M.prepare("SELECT count(*) AS n FROM sqlite_master WHERE name IN ('consumed_signup_states_new', 'rebuild_history')").get().n,
      0, t(`공사-ㅁ(세대 ${set}): 되돌려지지 않은 조각이 남았다`));
  }
  // 본관 공사 세대가 이미 자물쇠 세대보다 크면(넘겨받긴 뒤) 맞추기가 낮추지 않고 멈추며 표는 그대로다.
  {
    const side = mkSide();
    side.M.prepare("UPDATE migration_fence SET generation = 9 WHERE id = 1").run();
    const r = await go(side);
    assert.equal(r.code, "fence_ahead", t("공사-ㅁ(세대가 이미 큼): " + JSON.stringify(r)));
    assert.equal(fence(side.M), 9, t("공사-ㅁ: 본관 공사 세대가 낮아졌다"));
    assert.deepEqual([cols(side.M).includes("kind"), r.released, bar(side.L).barrier_kind], [false, true, null],
      t("공사-ㅁ: 표가 바뀌었거나 풀지 않았다"));
  }

  // 공사-ㅂ. 복사 대조가 안 맞으면 바꿔 달지 않고(묶음 되돌림) **그래도 푼다**.
  {
    const side = mkSide();
    const before = marks(side.M);
    const r = await go(side, { hook: (n, sql) => /consumed_signup_states_new/.test(sql)
      ? sql.replace("SELECT state_hash, key_version, expires_at, 'legacy' FROM consumed_signup_states",
                    "SELECT state_hash, key_version, expires_at, 'legacy' FROM consumed_signup_states LIMIT 2") : undefined });
    assert.deepEqual([r.ok, r.code, r.released], [false, "rebuild_failed", true], t("공사-ㅂ: " + JSON.stringify(r)));
    assert.deepEqual(marks(side.M), before, t("공사-ㅂ: 옛 표가 바뀌었다"));
    assert.equal(bar(side.L).barrier_kind, null, t("공사-ㅂ: 못 바꿔 달았는데 자물쇠가 남았다"));
  }

  // 공사-ㅅ. 공사 묶음의 답을 잃었다 — 일지 · 모양으로 「했다」를 보고 그대로 따른다(풀기까지).
  {
    const side = mkSide();
    const real = cliRun(side);
    const r = await go(side, { run: async (c, a) => {
      const out = await real(c, a);
      return /rebuild_history \(name, barrier_generation/.test(a[a.indexOf("--command") + 1])
        ? { code: 1, out: "", err: "network" } : out; } });
    assert.deepEqual([r.ok, r.rebuilt, r.released], [true, true, true], t("공사-ㅅ: " + JSON.stringify(r)));
    assert.ok(cols(side.M).includes("kind"), t("공사-ㅅ: 표가 새 모양이 아니다"));
  }
  // 맞추기의 답을 한 번 잃으면(장부에는 적혔든 안 적혔든) 같은 맞추기를 한 번 더 보낸다.
  for (const applied of [false, true]) {
    const side = mkSide();
    const real = cliRun(side);
    let sent = 0;
    const r = await go(side, { run: async (c, a) => {
      if (/^UPDATE migration_fence/.test(a[a.indexOf("--command") + 1]) && sent++ === 0) {
        if (applied) await real(c, a);
        return { code: 1, out: "", err: "network" };
      }
      return real(c, a); } });
    assert.deepEqual([sent, r.ok, fence(side.M)], [2, true, 2],
      t(`공사-ㅅ(맞추기 다시 · 적힘 ${applied}): ` + JSON.stringify(r)));
  }

  // 공사-ㅌ. 늦게 닿는 묶음(회의 41) — 답을 잃었고 아직 안 됐다. 도구가 푼 **뒤에** 그 묶음이 닿아도 첫 문장에서
  // 통째로 되돌려진다. 다시 돌리면 그대로 된다.
  const isBatch = (sql) => /INSERT INTO rebuild_history/.test(sql);
  const isFence = (sql) => /^UPDATE migration_fence/.test(sql);
  const LOST = { code: 1, out: "", err: "network" };
  const arrive = (side, sql) => cliRun(side)("", ["", "", "", "shhh-db", "--command", sql]);
  {
    const side = mkSide();
    let held = null;
    const r = await go(side, { hook: (n, sql) => isBatch(sql) ? (held = sql, LOST) : undefined });
    assert.deepEqual([r.code, r.released, bar(side.L).mode], ["rebuild_failed", true, "open"], t("공사-ㅌ: " + JSON.stringify(r)));
    side.M.prepare("INSERT INTO consumed_signup_states VALUES ('guest', 1, 999)").run();
    const before = marks(side.M);
    const late = await arrive(side, held);
    assert.deepEqual([late.code, marks(side.M)], [1, before], t("공사-ㅌ: ★ 푼 뒤에 닿은 옛 묶음이 표를 바꿨다"));
    // 둘째 실행이 맞추기를 보내기 직전에 또 닿아도 막히고, 둘째 실행은 끝난다.
    let again = null;
    const r2 = await go(side, { hook: async (n, sql) => { if (!again && isFence(sql)) again = await arrive(side, held); } });
    assert.deepEqual([again && again.code, r2.ok, r2.rebuilt, r2.generation, marks(side.M).length], [1, true, true, 3, 4],
      t("공사-ㅌ(다시 돌림): " + JSON.stringify(r2)));
  }
  // 막기와 상태 읽기 **사이**에 닿아도 답이 맞다 — 읽은 뒤에 막으면 「안 됐다」고 답하고 표는 바뀐다.
  {
    const side = mkSide();
    let held = null, sent = false;
    const r = await go(side, { hook: async (n, sql) => {
      if (isBatch(sql) && !held) { held = sql; return LOST; }
      if (held && !sent && n === "shhh-db" && /sqlite_master/.test(sql)) {
        sent = true;
        const out = await arrive(side, sql);
        await arrive(side, held);
        return out;
      }
    } });
    assert.deepEqual([sent, r.code, cols(side.M).includes("kind")], [true, "rebuild_failed", false],
      t("공사-ㅌ(읽는 사이): ★ 「안 됐다」고 답했는데 표가 바뀌었다 " + JSON.stringify(r)));
  }
  // 막기의 답을 한 번만 잃으면 한 번 더 보내고 푼다.
  {
    const side = mkSide();
    let held = null, lost = 0;
    const r = await go(side, { hook: (n, sql) => isBatch(sql) ? (held = sql, LOST) : held && isFence(sql) && !lost++ ? LOST : undefined });
    assert.deepEqual([lost, r.code, r.released, (await arrive(side, held)).code], [2, "rebuild_failed", true, 1],
      t("공사-ㅌ(막기 한 번 더): " + JSON.stringify(r)));
  }
  // 못 막으면 풀지 않는다 — 두 번 다 실패 · 됐다고 답했는데 값이 그대로 · 값을 못 읽음. 사람의 넘겨받기가 막고 푼다.
  for (const [label, seal] of [
    ["두 번 다 실패", (sql) => isFence(sql) ? LOST : undefined],
    ["값이 그대로", (sql) => isFence(sql) ? "SELECT 1" : undefined],
    ["값을 못 읽음", (sql) => /^SELECT generation FROM migration_fence/.test(sql) ? LOST : undefined],
  ]) {
    const side = mkSide();
    let held = null;
    const r = await go(side, { hook: (n, sql) => isBatch(sql) ? (held = sql, LOST) : held ? seal(sql) : undefined });
    assert.deepEqual([r.ok, r.step, r.code, r.released, bar(side.L).barrier_kind], [false, "seal", "unknown", false, "migration"],
      t(`공사-ㅌ(${label}): ★ 못 막고 풀었다 ` + JSON.stringify(r)));
    const T2 = await runTakeover({ env: ENV, now: 1e12, run: cliRun(side), owner: "c".repeat(32), confirm: true, limits: LIM });
    assert.deepEqual([T2.ok, bar(side.L).barrier_kind, (await arrive(side, held)).code, cols(side.M).includes("kind")],
      [true, null, 1, false], t(`공사-ㅌ(${label} → 넘겨받기): ` + JSON.stringify(T2)));
  }

  // 옛 도구가 묶음을 보내고 멈춘 사이 사람이 넘겨받아 풀었고, 그 뒤 옛 도구가 깨어나 막기를 보낸다 — 세대를 낮추지도
  // 더 올리지도 않고 남의 상태를 건드리지 않는다. 새 회차가 이미 끝냈어도 같다.
  for (const [label, rerun, code, gen] of [["넘겨받기만", false, "rebuild_failed", 3], ["새 회차까지 끝남", true, "state_mismatch", 4]]) {
    const side = mkSide();
    let held = null, mid = null;
    const r = await go(side, { hook: async (n, sql) => {
      if (!isBatch(sql) || held) return undefined;
      held = sql;
      mid = await runTakeover({ env: ENV, now: 1e12, run: cliRun(side), owner: "c".repeat(32), confirm: true, limits: LIM });
      if (rerun) mid = await go(side, { now: 1e12 });
      return LOST;
    } });
    assert.deepEqual([mid && mid.ok, r.ok, r.code, r.released], [true, false, code, false],
      t(`공사-ㅌ(깨어난 옛 도구 · ${label}): ` + JSON.stringify([mid, r])));
    assert.deepEqual([fence(side.M), bar(side.L), cols(side.M).includes("kind"), (await arrive(side, held)).code],
      [gen, { mode: "open", barrier_kind: null, barrier_generation: gen }, rerun, 1],
      t(`공사-ㅌ(깨어난 옛 도구 · ${label}): ★ 남이 푼 뒤의 상태를 바꿨다`));
  }

  // 공사-ㅍ. 확인 명령 — 도구의 판정 그대로이고 아무것도 안 쓴다. 읽는 사이 자물쇠가 바뀌면 답하지 않는다.
  {
    const side = mkSide();
    const sent = [];
    const look = (hook) => runStatus({ env: ENV, run: cliRun(side, (n, sql) => { sent.push([n, sql]); return hook && hook(n, sql); }) });
    const at = async (want, label) => assert.deepEqual(await look(), { ok: true, step: "status", code: null, ...want }, t(`공사-ㅍ(${label})`));
    await at({ barrier: null, state: "todo" }, "안 됨");
    side.L.prepare("UPDATE maintenance SET barrier_kind = 'migration', barrier_owner = 'x', barrier_expires_at = 1").run();
    await at({ barrier: "migration", state: "todo" }, "잠김");
    side.L.prepare("UPDATE maintenance SET barrier_kind = NULL, barrier_owner = NULL, barrier_expires_at = NULL").run();
    assert.equal((await go(side)).ok, true, t("공사-ㅍ: 준비 공사가 안 됐다"));
    await at({ barrier: null, state: "done" }, "됨");
    side.M.prepare("DELETE FROM rebuild_history").run();
    await at({ barrier: null, state: "mismatch" }, "칸은 새것인데 일지 줄이 없다");
    for (const db of ["shhh-db", "shhh-ledger"]) assert.deepEqual(await look((n) => n === db ? { code: 1, out: "", err: "network" } : undefined),
      { ok: false, step: "status", code: "ledger_error" }, t(`공사-ㅍ(${db} 못 읽음)`));
    assert.deepEqual(await runStatus({ env: {}, run: cliRun(side) }).then((r) => [r.ok, r.step, r.code]), [false, "config", "config"], t("공사-ㅍ(설정 없음)"));
    // 본관을 읽는 사이 자물쇠가 잡혔다 · 잡혔다가 풀렸다(종류는 앞뒤가 같고 세대만 다르다).
    for (const [label, change] of [
      ["잡혔다 풀림", "barrier_kind = NULL, barrier_owner = NULL, barrier_expires_at = NULL, barrier_generation = barrier_generation + 1"],
      ["잡힘", "barrier_kind = 'migration', barrier_owner = 'x', barrier_expires_at = 1, barrier_generation = barrier_generation + 1"]]) {
      let hit = false;
      const r = await look((n) => { if (n === "shhh-db" && !hit) { hit = true; side.L.prepare(`UPDATE maintenance SET ${change}`).run(); } });
      assert.deepEqual([hit, r], [true, { ok: false, step: "status", code: "moving" }], t(`공사-ㅍ(읽는 사이 ${label}): ★ 서로 다른 때의 답을 섞었다`));
    }
    // 공사가 됐는데 풀기 전에 죽었다 — 다시 돌리면 「이미 됐다」지만 자물쇠는 남아 있고, 확인 명령이 그것을 보인다.
    {
      const s2 = mkSide();
      assert.equal((await go(s2, { hook: (n, sql) => n === "shhh-ledger" && /SET[^;]*barrier_kind = NULL/.test(sql) ? { code: 1, out: "", err: "network" } : undefined })).released, false,
        t("공사-ㅍ: 풀기 전에 죽은 자리를 못 만들었다"));
      assert.equal((await go(s2)).step, "already", t("공사-ㅍ(남은 자물쇠): 다시 돌린 답"));
      const r = await runStatus({ env: ENV, run: cliRun(s2) });
      assert.deepEqual([r.barrier, r.state], ["migration", "done"], t("공사-ㅍ(남은 자물쇠): ★ 「이미 됐다」 뒤에 남은 자물쇠가 안 보인다"));
    }
    assert.ok(sent.every(([, sql]) => sql.split(/;\n/).every((q) => /^\s*(select|pragma table_info)/i.test(q))), t("공사-ㅍ: ★ 확인 명령이 장부에 썼다"));
  }

  // 공사-ㅇ. 다른 자물쇠가 걸려 있으면 하나만 진행된다 — 표는 그대로다.
  {
    const side = mkSide();
    side.L.prepare(`UPDATE maintenance SET mode = 'maintenance', barrier_kind = 'backup', barrier_owner = 'other',
                      barrier_expires_at = 9e15 WHERE id = 1`).run();
    const r = await go(side);
    assert.equal(r.ok, false, t("공사-ㅇ: 걸린 자물쇠를 지나쳤다"));
    assert.deepEqual([cols(side.M).includes("kind"), bar(side.L).barrier_kind], [false, "backup"],
      t("공사-ㅇ: 표가 바뀌었거나 남의 자물쇠를 건드렸다"));
  }

  // 공사-ㅊ. 맞추기 뒤 · 공사 묶음 앞에 자물쇠를 잃었다(넘겨받기) — 아무것도 쓰지 않고 멈춘다.
  {
    const side = mkSide();
    const r = await go(side, { hook: (n, sql) => {
      if (n === "shhh-db" && /^SELECT generation FROM migration_fence/.test(sql)) {
        side.L.prepare("UPDATE maintenance SET barrier_owner = 'thief', barrier_generation = barrier_generation + 1 WHERE id = 1").run();
      }
    } });
    assert.equal(r.code, "barrier_lost", t("공사-ㅊ: " + JSON.stringify(r)));
    assert.deepEqual([cols(side.M).includes("kind"), bar(side.L).barrier_kind], [false, "migration"],
      t("공사-ㅊ: 잃은 자물쇠로 공사했거나 남의 자물쇠를 풀었다"));
  }
  // 맞추기 **앞**에 잃었다 — 본관 공사 세대에도 쓰지 않는다.
  {
    const side = mkSide();
    let stolen = false;
    const r = await go(side, { hook: (n, sql) => {
      if (!stolen && n === "shhh-ledger" && /^SELECT barrier_kind, barrier_owner/.test(sql)
          && side.L.prepare("SELECT barrier_kind FROM maintenance").get().barrier_kind === "migration"
          && side.L.prepare("SELECT drained_at FROM maintenance").get().drained_at !== null) {
        stolen = true;
        side.L.prepare("UPDATE maintenance SET barrier_owner = 'thief', barrier_generation = barrier_generation + 1 WHERE id = 1").run();
      }
    } });
    assert.deepEqual([stolen, r.code, r.step, fence(side.M)], [true, "barrier_lost", "align", 0],
      t("공사-ㅊ(맞추기 앞): " + JSON.stringify(r)));
  }

  // 공사-ㅈ. 진행 중 일이 안 비면 공사하지 않고 푼다.
  {
    const side = mkSide();
    side.L.prepare("INSERT INTO write_leases (lease_id, epoch, started_at, expires_at) VALUES ('busy', 0, 0, 9e15)").run();
    const r = await go(side);
    assert.deepEqual([r.code, r.released], ["not_drained", true], t("공사-ㅈ: " + JSON.stringify(r)));
    assert.equal(cols(side.M).includes("kind"), false, t("공사-ㅈ: 안 비었는데 공사했다"));
  }

  // ── 넘겨받기(계획서 §12 · 4-0e · 검사 132) — 옛 주인이 공사 자물쇠를 잡고 본관 공사 세대를 맞춘 뒤 죽었다.
  const OLD = "a".repeat(32), HUMAN = "c".repeat(32), HUMAN2 = "d".repeat(32);
  const LATER = 10_000_000;   // 옛 자물쇠 만료(600e3) 뒤
  const CFG = { mainDb: "shhh-db", ledgerDb: "shhh-ledger" };
  const stuck = async (side, { aligned = true } = {}) => {
    const e = makeCliEnv({ cfg: CFG, run: cliRun(side) });
    const a = await acquireBarrier(e, { kind: "migration", owner: OLD, ttlMs: LIM.ttlMs, now: 0 });
    assert.equal(a.ok, true, t("넘겨받기 준비: 옛 주인이 못 잡았다 " + JSON.stringify(a)));
    if (aligned) side.M.prepare("UPDATE migration_fence SET generation = ? WHERE id = 1").run(a.generation);
    return { e, g: a.generation };
  };
  const take = (side, o = {}) => runTakeover({ env: ENV, now: LATER, run: cliRun(side, o.hook), owner: HUMAN,
    confirm: true, limits: LIM, ...o });
  const plate = (L) => ({ ...L.prepare("SELECT mode, barrier_kind, barrier_owner, barrier_generation FROM maintenance").get() });
  const guestOk = async (side) => !!(await acquireLease({ LEDGER: side.LW }, LEASE_MODES_REQUEST, LATER));
  const oldBatch = (e, g) => e.DB.batch(rebuildSql({ generation: g, now: 1 }).map((x) => e.DB.prepare(x.sql).bind(...x.args)));

  // 넘겨-ㄱ. 막는 자리 — 아무것도 바꾸지 않는다.
  for (const [label, o, prep, code, step] of [
    ["만료 값 없음(결정8-가)", { limits: { ttlMs: null } }, "stuck", "config", "barrier_ttl"],
    ["사람 확인 없음", { confirm: false }, "stuck", "config", "operator"],
    ["이름표 모양이 아님", { owner: "x" }, "stuck", "config", "owner"],
    ["자물쇠 없음", {}, null, "no_barrier"],
    ["사본 자물쇠", {}, "backup", "not_migration"],
    ["만료 전", { now: 1 }, "stuck", "not_expired"],
    ["이어 가기인데 명패에 없는 이름표", { resume: true }, "stuck", "not_owner"],
  ]) {
    const side = mkSide();
    if (prep === "stuck") await stuck(side);
    if (prep === "backup") await acquireBarrier(makeCliEnv({ cfg: CFG, run: cliRun(side) }),
      { kind: "backup", owner: OLD, ttlMs: LIM.ttlMs, now: 0 });
    const before = [plate(side.L), fence(side.M)];
    const r = await take(side, o);
    assert.equal(r.code, code, t(`넘겨-ㄱ(${label}): ` + JSON.stringify(r)));
    if (step) assert.equal(r.step, step, t(`넘겨-ㄱ(${label}): 막은 자리가 다르다 ` + JSON.stringify(r)));
    assert.deepEqual([plate(side.L), fence(side.M)], before, t(`넘겨-ㄱ(${label}): 무언가 바뀌었다`));
  }

  // 넘겨-ㄴ. 정상 — 세대 한 번 오름 · 본관 공사 세대 = 그 세대 · 풀림 · 손님 쓰기 하나 · 고른 사진은 그대로.
  {
    const side = mkSide();
    const { e, g } = await stuck(side);
    assert.equal(await guestOk(side), false, t("넘겨-ㄴ: 자물쇠 아래로 손님 임차증이 나갔다"));
    const r = await take(side);
    assert.deepEqual([r.ok, r.generation], [true, g + 1], t("넘겨-ㄴ: " + JSON.stringify(r)));
    assert.deepEqual(plate(side.L), { mode: "open", barrier_kind: null, barrier_owner: null, barrier_generation: g + 1 },
      t("넘겨-ㄴ: 명패 " + JSON.stringify(plate(side.L))));
    assert.equal(fence(side.M), g + 1, t("넘겨-ㄴ: 본관 공사 세대를 올리지 않았다"));
    assert.equal(side.L.prepare("SELECT status FROM backups WHERE backup_id = ?").get(BID).status, "ready",
      t("넘겨-ㄴ: 공사 넘겨받기가 공사 전 사진을 버렸다"));
    assert.equal(await guestOk(side), true, t("넘겨-ㄴ: 푼 뒤 손님 쓰기가 안 된다"));

    // 넘겨-ㄷ. 그 뒤 옛 주인이 늦게 깨어난다 — 묶음은 첫 문장에서 통째로 되돌려지고, 맞추기는 낮추지 못하며,
    // 풀기는 0행이다.
    await assert.rejects(oldBatch(e, g), t("넘겨-ㄷ: 옛 주인의 늦은 묶음이 지났다"));
    assert.deepEqual([cols(side.M).includes("kind"),
      side.M.prepare("SELECT count(*) AS n FROM sqlite_master WHERE name IN ('consumed_signup_states_new', 'rebuild_history')").get().n],
      [false, 0], t("넘겨-ㄷ: 옛 묶음의 조각이 남았다"));
    await e.DB.prepare("UPDATE migration_fence SET generation = ? WHERE id = 1 AND generation < ?").bind(g, g).run();
    assert.equal(fence(side.M), g + 1, t("넘겨-ㄷ: 옛 주인의 늦은 맞추기가 세대를 낮췄다"));
    assert.equal((await releaseBarrier(e, { owner: OLD, generation: g, now: LATER })).code, "takeover_lost",
      t("넘겨-ㄷ: 옛 주인의 풀기가 0행이 아니다"));

    // 넘겨-ㅈ. 그 뒤 새 회차는 새로 잡고 자기 세대로 맞춘 뒤 첫 문장을 지난다.
    side.L.exec("DELETE FROM write_leases");   // 위에서 잰 손님 임차증이 끝났다
    const again = await go(side, { now: LATER });
    assert.deepEqual([again.ok, again.rebuilt, again.generation], [true, true, g + 2], t("넘겨-ㅈ: " + JSON.stringify(again)));
  }

  // 넘겨-ㄹ. 사람이 올리기 **전에** 옛 주인의 묶음이 끝나면 그 결과는 자물쇠가 걸린 채 남는다(손님 쓰기 0) —
  // 넘겨받기가 마저 풀고, 공사 도구는 그 뒤 「했다」로 읽는다.
  {
    const side = mkSide();
    const { e, g } = await stuck(side);
    await oldBatch(e, g);
    assert.deepEqual([cols(side.M).includes("kind"), await guestOk(side)], [true, false],
      t("넘겨-ㄹ: 옛 묶음 결과가 자물쇠 밖으로 나갔다"));
    const r = await take(side);
    assert.equal(r.ok, true, t("넘겨-ㄹ: " + JSON.stringify(r)));
    assert.equal((await rebuildState(e)).state, "done", t("넘겨-ㄹ: 공사 도구가 했다로 안 읽는다"));
  }

  // 넘겨-ㅁ. ① 뒤에 끊긴다(올리기 둘 다 실패) — 자물쇠가 남아 손님 쓰기 0 · 본관 공사 세대는 옛 값. 같은
  // 이름표로 이어 가면 세대는 한 번만 오르고 한 번만 풀린다.
  {
    const side = mkSide();
    const { g } = await stuck(side);
    const r1 = await take(side, { hook: (n, sql) => /^UPDATE migration_fence/.test(sql) ? { code: 1, out: "", err: "net" } : undefined });
    assert.deepEqual([r1.ok, r1.code, plate(side.L).barrier_owner, plate(side.L).barrier_generation, fence(side.M)],
      [false, "ledger_error", HUMAN, g + 1, g], t("넘겨-ㅁ: 끊긴 자리 " + JSON.stringify(r1)));
    assert.equal(await guestOk(side), false, t("넘겨-ㅁ: 끊겼는데 손님 쓰기가 됐다"));
    assert.equal((await take(side)).code, "owner_in_use", t("넘겨-ㅁ: 이어 가기 표시 없이 같은 이름표로 넘어갔다"));
    const r2 = await take(side, { resume: true });
    assert.deepEqual([r2.ok, plate(side.L).barrier_generation, fence(side.M), plate(side.L).barrier_kind],
      [true, g + 1, g + 1, null], t("넘겨-ㅁ: 이어 가기 " + JSON.stringify(r2)));
  }

  // 넘겨-ㅂ. ② 뒤에 끊긴다(풀기 실패) — 자물쇠가 남고 본관 공사 세대는 이미 새 값. 이어 가면 한 번만 풀리고,
  // 한 번 더 이어 가면 풀 것이 없다.
  {
    const side = mkSide();
    const { g } = await stuck(side);
    const r1 = await take(side, { hook: (n, sql) => /SET barrier_kind = NULL/.test(sql) ? { code: 1, out: "", err: "net" } : undefined });
    assert.deepEqual([r1.ok, plate(side.L).barrier_kind, fence(side.M)], [false, "migration", g + 1],
      t("넘겨-ㅂ: 끊긴 자리 " + JSON.stringify(r1)));
    assert.equal(await guestOk(side), false, t("넘겨-ㅂ: 끊겼는데 손님 쓰기가 됐다"));
    const r2 = await take(side, { resume: true });
    assert.deepEqual([r2.ok, plate(side.L).barrier_generation], [true, g + 1], t("넘겨-ㅂ: 이어 가기 " + JSON.stringify(r2)));
    assert.equal((await take(side, { resume: true })).code, "no_barrier", t("넘겨-ㅂ: 두 번 풀었다"));
  }

  // 넘겨-ㅅ. 두 사람이 동시에 넘겨받는다 — 주인은 하나 · 세대는 한 번만.
  {
    const side = mkSide();
    const { g } = await stuck(side);
    const rs = await Promise.all([take(side), take(side, { owner: HUMAN2 })]);
    assert.equal(rs.filter((r) => r.ok).length, 1, t("넘겨-ㅅ: 둘 다 이겼거나 둘 다 졌다 " + JSON.stringify(rs)));
    assert.deepEqual(rs.filter((r) => !r.ok).map((r) => r.code), ["takeover_lost"], t("넘겨-ㅅ: 진 쪽이 문장 조건에서 지지 않았다"));
    assert.deepEqual([plate(side.L).barrier_generation, plate(side.L).barrier_kind, fence(side.M)], [g + 1, null, g + 1],
      t("넘겨-ㅅ: 세대가 두 번 올랐거나 안 풀렸다"));
  }

  // 넘겨-ㅇ. ① 뒤에 끊긴 넘겨받기를 같은 이름표로 둘이 동시에 이어 간다 — 하나만 푼다.
  {
    const side = mkSide();
    const { g } = await stuck(side);
    await take(side, { hook: (n, sql) => /^UPDATE migration_fence/.test(sql) ? { code: 1, out: "", err: "net" } : undefined });
    const rs = await Promise.all([take(side, { resume: true }), take(side, { resume: true })]);
    assert.equal(rs.filter((r) => r.ok).length, 1, t("넘겨-ㅇ: 같은 이름표 둘이 둘 다 풀었거나 둘 다 못 풀었다 " + JSON.stringify(rs)));
    assert.deepEqual(rs.filter((r) => !r.ok).map((r) => r.code), ["takeover_lost"], t("넘겨-ㅇ: 진 쪽이 문장 조건에서 지지 않았다"));
    assert.deepEqual([plate(side.L).barrier_generation, plate(side.L).barrier_kind], [g + 1, null], t("넘겨-ㅇ: 명패"));
  }

  // 넘겨-ㅊ · ㅌ. ① 직후 남이 또 넘겨받았거나(ㅊ) 본관 공사 세대가 이미 더 크면(ㅌ) 올리지도 풀지도 않는다.
  for (const [label, after, code] of [
    ["ㅊ", (side) => side.L.prepare("UPDATE maintenance SET barrier_owner = 'thief', barrier_generation = barrier_generation + 1").run(), "barrier_lost"],
    ["ㅌ", (side) => side.M.prepare("UPDATE migration_fence SET generation = 99").run(), "fence_ahead"],
  ]) {
    const side = mkSide();
    await stuck(side);
    const real = cliRun(side);
    const before = fence(side.M);
    const r = await take(side, { run: async (c, a) => {
      const out = await real(c, a);
      if (/barrier_generation = barrier_generation \+ 1/.test(a[a.indexOf("--command") + 1])) after(side);
      return out; } });
    assert.equal(r.code, code, t(`넘겨-${label}: ` + JSON.stringify(r)));
    assert.equal(plate(side.L).barrier_kind, "migration", t(`넘겨-${label}: 풀었다`));
    if (label === "ㅊ") assert.equal(fence(side.M), before, t("넘겨-ㅊ: 잃은 자물쇠로 본관에 썼다"));
    else assert.equal(fence(side.M), 99, t("넘겨-ㅌ: 본관 공사 세대를 낮췄다"));
  }

  // 넘겨-ㅍ. ① 이 장부에는 적혔는데 답을 잃었다 — 도구는 실패로 끝나고 명패는 이미 내 이름표다. 출력 첫 줄의
  // 이름표로 이어 가면 ①을 건너뛰어 세대가 한 번만 오른다.
  {
    const side = mkSide();
    const { g } = await stuck(side);
    const real = cliRun(side);
    const r1 = await take(side, { run: async (c, a) => {
      const out = await real(c, a);
      return /barrier_generation = barrier_generation \+ 1/.test(a[a.indexOf("--command") + 1])
        ? { code: 1, out: "", err: "net" } : out; } });
    assert.deepEqual([r1.ok, plate(side.L).barrier_owner, plate(side.L).barrier_generation], [false, HUMAN, g + 1],
      t("넘겨-ㅍ: 끊긴 자리 " + JSON.stringify(r1)));
    const r2 = await take(side, { resume: true });
    assert.deepEqual([r2.ok, plate(side.L).barrier_generation, fence(side.M), plate(side.L).barrier_kind],
      [true, g + 1, g + 1, null], t("넘겨-ㅍ: 이어 가기 " + JSON.stringify(r2)));
  }

  // 넘겨-ㅋ. 올리기의 답을 잃었다(장부에는 적혔다) — 같은 올리기를 한 번 더 보내고 마친다.
  {
    const side = mkSide();
    const { g } = await stuck(side);
    const real = cliRun(side);
    let sent = 0;
    const r = await take(side, { run: async (c, a) => {
      if (/^UPDATE migration_fence/.test(a[a.indexOf("--command") + 1]) && sent++ === 0) {
        await real(c, a); return { code: 1, out: "", err: "net" }; }
      return real(c, a); } });
    assert.deepEqual([sent, r.ok, fence(side.M), plate(side.L).barrier_kind], [2, true, g + 1, null],
      t("넘겨-ㅋ: " + JSON.stringify(r)));
  }

  // ── 점검 스위치(`scripts/ops.mjs` · 절차서 §19) — 명령줄로 보낸 진짜 문장이 진짜 장부에서 돈다.
  const OENV = { BACKUP_MAIN_DB: "shhh-db", BACKUP_LEDGER_DB: "shhh-ledger" };
  const sw = (side, cmd, o = {}) => runOps({ cmd, approved: true, env: OENV, run: cliRun(side, o.hook), now: 1000, ...o });
  const where = (side) => [side.L.prepare("SELECT mode FROM maintenance").get().mode, side.L.prepare("SELECT epoch FROM maintenance").get().epoch,
    side.M.prepare("SELECT epoch FROM write_fence").get().epoch];
  {
    // 스위치-ㄱ. 갓 올린 두 장부는 번호가 어긋나 있고, 내렸다 올리면 맞는다 — 처음 맞추기가 이 두 번이다.
    const side = mkSide();
    side.L.prepare("UPDATE maintenance SET epoch = 7").run();
    assert.deepEqual([(await sw(side, "status")).now.synced, where(side)], [false, ["open", 7, 0]], t("스위치-ㄱ: 어긋남을 못 본다"));
    const c = await sw(side, "close");
    assert.deepEqual([c.ok, c.before.mode, where(side)], [true, "open", ["maintenance", 8, 8]], t("스위치-ㄱ: 내리기 " + JSON.stringify(c)));
    assert.equal((await sw(side, "close")).code, "wrong_mode", t("스위치-ㄱ: 이미 내린 셔터를 또 내렸다 — 비움 증거가 지워진다"));
    // 손님이 남아 있으면 비움을 인증하지 않는다.
    side.L.prepare("INSERT INTO write_leases (lease_id, epoch, started_at, expires_at) VALUES ('busy', 7, 0, 9e15)").run();
    const no = await sw(side, "drain");
    assert.deepEqual([no.ok, no.code, no.now.leases.live, no.now.drained], [false, "not_drained", 1, false], t("스위치-ㄱ: 손님이 있는데 비었다고 했다"));
    side.L.prepare("DELETE FROM write_leases").run();
    assert.deepEqual([(await sw(side, "drain")).now.drained, (await sw(side, "open")).now.synced, where(side)],
      [true, true, ["open", 9, 9]], t("스위치-ㄱ: 비우고 올리기"));
    assert.equal((await sw(side, "open")).code, "wrong_mode", t("스위치-ㄱ: 열린 셔터를 또 올렸다"));
  }
  // 스위치-ㄴ. 막는 자리 — 장부에 한 줄도 안 쓴다.
  for (const [label, cmd, o, prep, code] of [
    ["승인 덮개 없음", "close", { approved: false }, "", "approval"],
    ["장부 이름 없음", "close", { env: { BACKUP_MAIN_DB: "shhh-db" } }, "", "config"],
    ["연습용과 운영용이 섞임", "close", { env: { BACKUP_MAIN_DB: "shhh-db", BACKUP_LEDGER_DB: "shhh-ledger-staging" } }, "", "config"],
    ["모르는 명령", "restore", {}, "", "usage"],
    ["임차증 해제는 없다", "leases", {}, "", "usage"],
    ["복원 준비에서 열기", "open", {}, "UPDATE maintenance SET mode = 'restore_closed'", "wrong_mode"],
    ["남의 자물쇠", "close", {}, "UPDATE maintenance SET barrier_kind = 'backup', barrier_owner = 'x', barrier_expires_at = 1", "contended"],
  ]) {
    const side = mkSide();
    if (prep) side.L.prepare(prep).run();
    const before = where(side), r = await sw(side, cmd, o);
    assert.deepEqual([r.ok, r.code, where(side)], [false, code, before], t(`스위치-ㄴ(${label}): ` + JSON.stringify(r)));
  }
  {
    // 스위치-ㄷ. 두 장부 사이에서 통신이 끊겼다 — 다시 치면 그 전환을 마저 끝내고 원하는 곳에 닿는다.
    const side = mkSide();
    let cut = true;
    const hook = (name, sql) => (cut && /UPDATE maintenance SET mode/.test(sql) ? { code: 1, out: "", err: "net" } : undefined);
    const r = await sw(side, "close", { hook });
    const st = (await sw(side, "status")).now;
    assert.deepEqual([r.code, st.mode, st.synced, st.orphan], ["failed", "open", false, false], t("스위치-ㄷ: 끊김 " + JSON.stringify([r, st])));
    cut = false;
    const again = await sw(side, "close", { hook });
    assert.deepEqual([again.ok, again.now.mode, again.now.synced], [true, "maintenance", true], t("스위치-ㄷ: 이어 끝내지 못했다 " + JSON.stringify(again)));
    // 표시만 적고 기록을 못 적었으면 상태가 그것을 말하고, 명령은 억지로 풀지 않는다.
    side.L.prepare("UPDATE maintenance SET pending_transition = 'lost'").run();
    const lost = await sw(side, "open");
    assert.deepEqual([lost.code, lost.before.orphan, lost.before.pending], ["contended", true, "lost"], t("스위치-ㄷ: 기록 없는 표시 " + JSON.stringify(lost)));
  }
  {
    // 스위치-ㅁ. 사본 도구의 자물쇠는 **열린 상태에서만** 잡힌다 — 내려 둔 채로는 `not_open`, 올리면 잡힌다(절차서 §19-6 의 차례).
    // 임차증이 남아 있어도 올릴 수 있다 — 번호가 올라 옛 요청은 못 쓴다(번호 자체는 test-fence 7 이 잰다).
    const side = mkSide();
    const e = makeCliEnv({ cfg: { mainDb: "shhh-db", ledgerDb: "shhh-ledger" }, run: cliRun(side) });
    const grab = () => acquireBarrier(e, { kind: "backup", owner: "b1", ttlMs: 1000, now: 1000 });
    await sw(side, "close");
    const held = side.L.prepare("SELECT epoch FROM maintenance").get().epoch;
    side.L.prepare("INSERT INTO write_leases (lease_id, epoch, started_at, expires_at) VALUES ('dead', ?, 0, 1)").run(held - 1);
    assert.deepEqual([(await grab()).code, side.L.prepare("SELECT barrier_kind k FROM maintenance").get().k], ["not_open", null], t("스위치-ㅁ: 내려 둔 채로 사본 자물쇠가 잡혔다"));
    const o = await sw(side, "open");
    assert.deepEqual([o.ok, o.now.synced, where(side)[2] > held], [true, true, true], t("스위치-ㅁ: 죽은 임차증 때문에 못 올렸다 " + JSON.stringify(o)));
    assert.equal((await grab()).ok, true, t("스위치-ㅁ: 올린 뒤에도 사본 자물쇠가 안 잡힌다"));
  }
  {
    // 스위치-ㅂ. 살아 있는 전환을 고아로 잘못 보고 절차서의 문장으로 풀었다 — 닫힌 쪽으로 어긋나고, 다시 치면 맞는다.
    const side = mkSide();
    const fix = /"(UPDATE maintenance SET pending_transition = NULL[^"]+)"/.exec(readFileSync(new URL("../docs/OPS_RUNBOOK.md", import.meta.url), "utf8"))[1];
    let freed = 0;
    const r = await sw(side, "close", { hook: (name, sql) => {
      if (freed || !/INSERT INTO transitions/.test(sql)) return undefined;
      const p = side.L.prepare("SELECT pending_transition p FROM maintenance").get().p;
      freed = Number(side.L.prepare(fix.replaceAll("<pending 글자>", p)).run().changes);
    } });
    assert.deepEqual([freed, r.ok, r.code, r.now.synced, r.now.mode], [1, false, "not_synced", false, "open"], t("스위치-ㅂ: 잘못 푼 뒤의 상태 " + JSON.stringify(r)));
    const again = await sw(side, "close");
    assert.deepEqual([again.ok, again.now.synced, again.now.mode], [true, true, "maintenance"], t("스위치-ㅂ: 다시 쳐도 안 맞는다 " + JSON.stringify(again)));
  }
  assert.equal((await sw(mkSide(), "status", { run: async () => ({ code: 1, out: "", err: "SELECT secret" }) })).code, "unreadable", t("스위치-ㄹ: 못 읽은 상태를 답했다"));
}

await rm(tmp, { recursive: true, force: true });

console.log(`test-ops-race: ${n}개 통과 — 생산자↔수동 reconcile↔크론 교차 · 업로드 권리 CAS · `
  + `진행 중 업로드는 시간만으로 안 닫는다 · 25행 이후 기아 없음 · Node 런타임 계약`);
