// 탈퇴 일감 — 도중에 끊긴 탈퇴를 이어 끝낸다(설계서 §12-2 ㄱ · 규칙 [R-DEL-1] ~ [R-DEL-9]).
//
// 비유: 문을 닫는 작업표다. 누가 하다 말았든 표에 적힌 자리부터 이어 한다. 되돌리는 칸은 없다.
//
// ⚠️ **지금은 읽는 쪽과 이어 하는 쪽만 있다.** 일감을 남기는 쪽(손님의 탈퇴 요청)은 바깥 끊기 제한시간과
//    주인 표시 시간을 잰 뒤에 만든다(계획서 §15). 그때까지 `DELETE /me` 는 지금 길 그대로다.
import { deletionMark, markPending, markConfirmed, leaseAlive, LEASE_GUARD_SQL } from "./ledger.js";

// 주인 표시가 풀리는 시간. ⛔ **고르는 숫자가 아니라 재서 정하는 값이다**(설계서 §25-5) — 비어 있으면
// 크론은 일감을 하나도 집지 않고 경보만 센다. 이 칸에 대입하는 것은 시험뿐이다(`GATE6` 과 같은 무늬).
export const LEAVE = Object.seal({ ownerMs: null });
const recoveryOpen = () => Number.isSafeInteger(LEAVE.ownerMs) && LEAVE.ownerMs > 0;

// 「끝내 안 됨」의 기준(설계서 §25-2 · 2026-09-22 사용자 결정) — 둘 중 하나만 닿아도 울린다.
const JOB_FAIL_ALERT = 3;
const JOB_AGE_ALERT = 3 * 3600e3;
// ponytail: 한 회차에 둘. 일감 하나가 장부 질의를 열댓 번 쓰는데 무료 요금제는 한 실행의 질의 수가 좁다 —
//   밀리기 시작하면(경보가 먼저 안다) 올린다.
const JOB_LIMIT = 2;

// 이 계정에 살아 있는 일감이 있나. **답을 고르는 읽기이지 보장이 아니다**([R-ST-10] ②) — 보장은 나가는
// 중으로 옮기는 묶음이 세대를 올려서 한다.
export async function liveJob(env, uid) {
  return !!(await env.LEDGER.prepare(
    "SELECT 1 AS ok FROM deletion_jobs WHERE user_id = ? AND state <> 'done'").bind(uid).first());
}

export async function jobAlertCount(env, now = Date.now()) {
  const r = await env.LEDGER.prepare(
    `SELECT COUNT(*) AS n FROM deletion_jobs
      WHERE state <> 'done' AND (fail_streak >= ? OR created_at <= ?)`)
    .bind(JOB_FAIL_ALERT, now - JOB_AGE_ALERT).first();
  return r.n;
}

// 주인 시간이 지난 일감을 복구표대로 잇는다. `env` 는 울타리를 두른 것이다.
// ⚠️ 일감 하나의 실패는 **그 일감에만** 센다 — 다른 일감도, 정리 회차도 막지 않는다.
export async function recoverJobs(env, lease, now = Date.now()) {
  const out = { done: 0, failed: 0 };
  if (!recoveryOpen()) return out;
  const { results } = await env.LEDGER.prepare(
    `SELECT job_id, user_id, state, generation FROM deletion_jobs
      WHERE state <> 'done' AND owner_until < ? ORDER BY owner_until LIMIT ${JOB_LIMIT}`).bind(now).all();
  for (const j of results) {
    const job = { ...j, owner: "cron:" + lease.id, generation: Number(j.generation) + 1 };
    let mine = false;
    try {
      // 빼앗기. 세대가 오르므로 늦게 돌아온 옛 주인은 이 뒤로 아무것도 못 적는다.
      const took = await env.LEDGER.prepare(
        `UPDATE deletion_jobs SET owner = ?, owner_until = ?, generation = generation + 1, updated_at = ?
          WHERE job_id = ? AND generation = ? AND state <> 'done' AND ${LEASE_GUARD_SQL}`)
        .bind(job.owner, now + LEAVE.ownerMs, now, job.job_id, j.generation, lease.id, now).run();
      mine = took.meta.changes === 1;
      if (!mine) continue;
      await resumeJob(env, lease, job, now);
      out.done++;
    } catch (e) {
      out.failed++;
      console.log("[leave] job failed", String(e && e.message).slice(0, 120));
      // 집히기 전에 죽은 것은 이 일감의 실패로 세지 않는다(§25-2).
      if (mine) try {
        await env.LEDGER.prepare(
          `UPDATE deletion_jobs SET fail_streak = fail_streak + 1, updated_at = ?
            WHERE job_id = ? AND owner = ? AND generation = ? AND state <> 'done'`)
          .bind(now, job.job_id, job.owner, job.generation).run();
      } catch { /* 못 세면 나이(3시간)가 대신 울린다 */ }
    }
  }
  return out;
}

// 복구표 한 줄을 고르고 끝까지 민다. **바깥은 부르지 않는다** — 열쇠를 안 남기므로 다시 부를 길이 없다([R-DEL-7]).
async function resumeJob(env, lease, job, now) {
  const uid = job.user_id;
  const seat = () => env.DB.prepare("SELECT leaving_at AS l FROM users WHERE id = ? AND {FENCE}").bind(uid).first();
  // 이 일감의 다음 칸을 적는다. 내가 아직 주인이고 세대가 그대로일 때만이고, 나아가면 연속 실패가 0 이 된다.
  const move = async (set, from, ...args) => {
    const r = await env.LEDGER.prepare(
      `UPDATE deletion_jobs SET ${set}, fail_streak = 0, updated_at = ?
        WHERE job_id = ? AND owner = ? AND generation = ? AND state IN (${from}) AND ${LEASE_GUARD_SQL}`)
      .bind(...args, now, job.job_id, job.owner, job.generation, lease.id, now).run();
    if (r.meta.changes !== 1) throw new Error("deletion job moved under us");
  };

  const at = await seat();
  if (at && job.state === "waiting") {
    // 2 — 문을 잠근다. 크론은 정상도 정지도 받는다([R-DEL-5]). 조건이 **두 문장 모두에** 있어 셋 다 되거나
    //     셋 다 안 된다. 세션 삭제가 먼저다 — 뒤 문장이 자리를 바꾸면 앞 문장의 조건이 거짓이 된다.
    if (at.l === null)
      await env.DB.batch([
        env.DB.prepare(
          `DELETE FROM sessions WHERE user_id = ?
             AND EXISTS (SELECT 1 FROM users WHERE id = ? AND leaving_at IS NULL) AND {FENCE}`).bind(uid, uid),
        env.DB.prepare(
          `UPDATE users SET leaving_at = ?, suspended_at = NULL, session_version = session_version + 1
            WHERE id = ? AND leaving_at IS NULL AND {FENCE}`).bind(now, uid),
      ]);
    // 3 · 4 — 결과 칸을 닫고 반쯤으로. 안 불렀으면 「부르지 못했다」, 부르는 중이었으면 「모른다」다.
    await move(`state = 'half', unlink_result = CASE WHEN unlink_result IS NULL THEN 'not_called'
                  WHEN unlink_result = 'calling' THEN 'unknown' ELSE unlink_result END`, "'waiting'");
  }
  // 5 — 회원 행을 지운다. 삭제 표식이 앞뒤로 붙는 것은 지금 탈퇴와 같다 — 없으면 복원 때 되살아난다.
  const mark = await deletionMark(env, uid);
  if (!(await markPending(env, lease, mark, now))) throw new Error("deletion mark not written");
  if (at) {
    if (!(await leaseAlive(env, lease, now))) throw new Error("lease gone before delete");
    await env.DB.prepare("DELETE FROM users WHERE id = ? AND leaving_at IS NOT NULL AND {FENCE}").bind(uid).run();
    if (await seat()) throw new Error("user row still there");
  }
  await markConfirmed(env, lease, mark, now);
  await move("state = 'done', user_id = NULL, done_at = ?", "'waiting', 'half'", now);
}
