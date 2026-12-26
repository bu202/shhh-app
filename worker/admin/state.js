// 관리자 웹의 읽기 — 운영 상태만 읽는다(ADM-4). ⛔ 쓰는 문장도, 회원 정보도 없다.
// ⚠️ 항목마다 따로 읽고, 못 읽은 것은 `null` 이다 — 못 읽은 것을 0 이나 「정상」으로 보이면 거짓말이 된다.
import { readMode, barrierAlert, drainState, cleanupState, pendingTotalCount, pendingAlertCount,
         overdueResolutions } from "../ledger.js";
import { fenceInSync } from "../fence.js";
import { jobAlertCount } from "../leave.js";

const read = async (fn) => { try { return (await fn()) ?? null; } catch { return null; } };
const MODES = { open: "열려 있음", maintenance: "점검 중(읽기만 됨)", restore_closed: "완전히 닫힘" };
const BACKUP = { pending: "준비 중", uploading: "올리는 중", uploaded: "올렸고 확인 전", ready: "쓸 수 있음",
  deleted: "지움", aborted: "중단됨", failed: "실패", discarded: "버림" };
const count = (n) => typeof n === "number" ? { text: `${n}건`, warn: n > 0 } : null;
const when = (ms) => ({ at: ms ?? null });

export async function statusRows(env, now = Date.now()) {
  const [mode, alert, sync, drain] = await Promise.all([
    read(() => readMode(env)), read(() => barrierAlert(env, now)), read(() => fenceInSync(env)), read(() => drainState(env, now))]);
  return [
    ["지금 상태", mode && mode.bound ? { text: MODES[mode.mode] || mode.mode, warn: mode.mode !== "open" } : null],
    ["점검이 너무 오래 걸려 있나", alert === null ? null : { text: alert ? "확인 필요" : "아니요", warn: alert }],
    ["두 장부의 점검 번호가 같은가", sync === null ? null : { text: sync ? "같음" : "같다고 확인하지 못함", warn: !sync }],
    ["지금 처리 중인 작업", drain && { text: `${drain.live}건` }],
    ["끝났다는 표시 없이 남은 작업", drain && count(drain.stale)],
  ];
}

export async function cleanupRows(env, now = Date.now()) {
  const [run, pending, late, jobs, kept] = await Promise.all([
    read(() => cleanupState(env)), read(() => pendingTotalCount(env)), read(() => pendingAlertCount(env, now)),
    read(() => jobAlertCount(env, now)), read(() => overdueResolutions(env, now))]);
  return [
    ["마지막으로 성공한 정리", run && when(run.last_ok_at)],
    ["마지막으로 시도한 정리", run && when(run.last_try_at)],
    ["연달아 실패한 횟수", run && { text: `${run.fail_streak}번`, warn: run.fail_streak > 0 }],
    ["확정을 기다리는 삭제 표식", pending === null ? null : { text: `${pending}건` }],
    ["너무 오래 기다린 삭제 표식", count(late)],
    ["막혔거나 오래된 탈퇴 작업", count(jobs)],
    ["보관 기간이 지난 해제 기록", count(kept)],
  ];
}

export const BACKUP_ROWS = 20;
export async function backupRows(env) {
  const r = await read(() => env.LEDGER.prepare(
    `SELECT snapshot_at, status, verified_at, last_error_code FROM backups
      ORDER BY snapshot_at DESC LIMIT ${BACKUP_ROWS}`).all());
  return r && r.results.map((b) => ({
    snapshotAt: b.snapshot_at, status: BACKUP[b.status] || b.status, verifiedAt: b.verified_at, error: b.last_error_code }));
}
