// 점검 문을 원격에서 닫고 여는 스위치 — 절차서(`docs/OPS_RUNBOOK.md` §19)가 부르는 운영 도구.
//
// 비유: 가게 셔터 스위치다. 셔터를 내리고(close) · 안에 손님이 없는지 보고(drain) · 다시 올린다(open).
// 내리고 올릴 때마다 두 장부의 번호가 함께 오르므로, 처음 두 장부를 맞추는 일도 이 두 번이면 끝난다.
//
// 왜 있나: 판정은 전부 `worker/ops.js` 에 있는데 그것을 원격 장부에 대고 부르는 길이 없었다.
// 여기서는 새로 판정하지 않는다 — 부르고 답을 적는다.
// ⛔ 복원 준비로 들어가는 명령과 거기서 나오는 명령은 없다(복원은 금지다 · `docs/OPS_RUNBOOK.md` §10).
// ⛔ 남은 임차증 해제(`resolveStaleLeases`)도 없다 — 문장 여럿을 한 묶음으로 보내는데, 만들 때는 명령줄로 보낸
//    묶음이 통째로 되돌려지는지 안 쟀다(회의 19). 다른 묶음 넷은 이제 쟀지만(계획서 근거 M91 · M93) 넣는 일은 따로 정한다.
// ⛔ `--approved` 는 실수로 누르지 않게 하는 덮개일 뿐 사용자의 승인이 아니다. 승인은 실행하기 전에 따로 받는다.
import { pathToFileURL } from "node:url";
import { setMode, markDrained, drainReport } from "../worker/ops.js";
import { makeCliEnv, realRunner, nodeOk, MIN_NODE, sameSite } from "./backup.mjs";

export async function opsStatus(e, now = Date.now()) {
  const m = await e.LEDGER.prepare(
    "SELECT mode, epoch, drained_at, pending_transition, barrier_kind FROM maintenance WHERE id = 1").first();
  // 전환 표시만 있고 기록이 없으면 `setMode` 가 이어 끝내지 못한다 — 사람이 절차서 §19-6 으로 푼다.
  const orphan = !!(m && m.pending_transition) && !(await e.LEDGER.prepare(
    "SELECT 1 AS x FROM transitions WHERE transition_id = ?").bind(m.pending_transition).first());
  const f = await e.DB.prepare("SELECT epoch FROM write_fence WHERE id = 1").first();
  if (!m || !f) throw new Error("장부의 상태 줄이 없다");
  const { drain } = await drainReport(e, now);
  return { mode: m.mode, epoch: Number(m.epoch), fence: Number(f.epoch), pending: m.pending_transition, orphan,
           synced: m.pending_transition === null && Number(m.epoch) === Number(f.epoch),
           drained: m.drained_at !== null, leases: { live: drain.live, stale: drain.stale }, barrier: m.barrier_kind };
}

const GO = { close: ["open", "maintenance"], open: ["maintenance", "open"] };

// 던지지 않는다. 바꾸기 전 상태와 바꾼 뒤 상태를 함께 돌려준다.
export async function runOps({ cmd, approved = false, env = process.env, run = realRunner, cliEnv, now = Date.now() } = {}) {
  if (!["status", "close", "drain", "open"].includes(cmd)) return { ok: false, code: "usage" };
  if (cmd !== "status" && approved !== true) return { ok: false, code: "approval" };
  const cfg = { mainDb: env.BACKUP_MAIN_DB, ledgerDb: env.BACKUP_LEDGER_DB };
  // 기본 이름을 두지 않는다 — 시험 장부를 만지려다 운영 장부를 만지는 길을 막는다.
  // 연습용과 운영용을 섞어도 같은 사고다 — 번호를 엉뚱한 쪽에 적는다.
  if (!cfg.mainDb || !cfg.ledgerDb || !sameSite(cfg.mainDb, cfg.ledgerDb)) return { ok: false, code: "config" };
  const e = cliEnv || makeCliEnv({ cfg, run });
  let before;
  try { before = await opsStatus(e, now); } catch { return { ok: false, code: "unreadable", ...cfg }; }
  if (cmd === "status") return { ok: true, ...cfg, now: before };
  try {
    if (cmd === "drain") {
      const d = await markDrained(e, now);
      return { ok: d.drained, code: d.drained ? null : "not_drained", ...cfg, before, now: await opsStatus(e, now) };
    }
    const [from, to] = GO[cmd];
    // 끝나지 않은 전환이 있으면 `setMode` 가 그것부터 마저 끝낸다 — 그때는 지금 상태로 막지 않는다.
    if (before.mode === "restore_closed" || (!before.pending && before.mode !== from))
      return { ok: false, code: "wrong_mode", ...cfg, now: before };
    await setMode(e, to, { now });
    const after = await opsStatus(e, now);
    return { ok: after.mode === to && after.synced, code: after.mode === to && after.synced ? null : "not_synced", ...cfg, before, now: after };
  } catch (err) {
    // 원격 오류 원문은 적지 않는다 — 장부 문장이 섞여 있을 수 있다.
    return { ok: false, code: err && err.code === "contended" ? "contended" : "failed", ...cfg, before };
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] || "").href) {
  if (!nodeOk()) { console.error(`[ops] Node ${MIN_NODE} 이상이 필요합니다.`); process.exit(3); }
  const r = await runOps({ cmd: process.argv[2], approved: process.argv.includes("--approved") });
  if (r.code === "usage") console.log("사용법: node scripts/ops.mjs status | close --approved | drain --approved | open --approved");
  console.log(JSON.stringify(r));
  process.exit(r.ok ? 0 : 1);
}
