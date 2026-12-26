// 회원 — 가린 목록 · 생년월일 하나 열기 · 막기 · 풀기 · 삭제. 규칙의 원본은 설계서 §4-13 「관리자 조치 셋의 규칙」.
// `env` 는 **울타리를 두른 것**이고 부르는 쪽(index.js)이 임차증을 쥔 채 부른다. 열람 대장에 적는 것도 부르는 쪽이 먼저 한다.
import { deletionMark, deletionEvidenceUsable, leaseAlive, markConfirmed, markPending } from "../ledger.js";
import { liveJob } from "../leave.js";
import { openBirthdate } from "../note.js";

export const MEMBER_ROWS = 50;
const COLS = `u.id, u.provider, b.nickname, u.created_at, u.suspended_at, u.blocked_at, u.leaving_at,
              u.birthdate_enc IS NOT NULL AS has_birthdate
         FROM users u LEFT JOIN books b ON b.user_id = u.id`;
const shape = (r) => ({
  uid: r.id, provider: r.provider, nickname: r.nickname || "", createdAt: r.created_at, hasBirthdate: !!r.has_birthdate,
  state: r.leaving_at !== null ? "leaving" : r.blocked_at !== null ? "blocked" : r.suspended_at !== null ? "suspended" : "active",
});

// ponytail: 찾기 칸이 없다 — 최근 가입부터 50명씩 넘긴다. 회원이 수백을 넘으면 별명 찾기를 더한다.
// ⚠️ 번호를 매긴 자리표여야 한다 — 울타리의 값은 맨 뒤에 붙으므로 `?` 로 쓰면 쪽 번호와 서로 바뀐다.
export async function memberRows(env, page) {
  const { results } = await env.DB.prepare(
    `SELECT ${COLS} WHERE {FENCE} ORDER BY u.created_at DESC, u.id LIMIT ${MEMBER_ROWS + 1} OFFSET ?1`)
    .bind((page - 1) * MEMBER_ROWS).all();
  return { rows: results.slice(0, MEMBER_ROWS).map(shape), more: results.length > MEMBER_ROWS };
}
export async function memberOf(env, uid) {
  const r = await env.DB.prepare(`SELECT ${COLS} WHERE u.id = ? AND {FENCE}`).bind(uid).first();
  return r ? shape(r) : null;
}

const one = (r) => (r.meta && r.meta.changes) === 1;

// 결과는 이름 하나다: done · unchanged(이미 그 상태) · 그 밖은 index.js 의 문장표.
const ACTS = {
  async birthdate(env, { uid }) {
    const r = await env.DB.prepare("SELECT birthdate_enc AS b FROM users WHERE id = ? AND leaving_at IS NULL AND {FENCE}").bind(uid).first();
    if (!r || !r.b) return { code: "no_birthdate" };
    return { code: "done", birthdate: await openBirthdate(env, r.b) };
  },
  // 회원이 바로 이 순간에 스스로 멈췄으면 1을 더해 두 값을 가른다 — 같으면 풀기가 회원의 멈춤까지 푼다.
  // `suspended_at` 을 함께 채워 정지를 보는 자리가 모두 그대로 막는다. 세션 삭제가 먼저다 — 뒤 문장이 조건을 거짓으로 바꾼다.
  async block(env, { uid, now }) {
    const free = "leaving_at IS NULL AND blocked_at IS NULL";
    const rs = await env.DB.batch([
      env.DB.prepare(`DELETE FROM sessions WHERE user_id = ? AND EXISTS (SELECT 1 FROM users WHERE id = ? AND ${free}) AND {FENCE}`).bind(uid, uid),
      env.DB.prepare(
        `UPDATE users SET blocked_at = CASE WHEN suspended_at = ? THEN ? + 1 ELSE ? END,
                suspended_at = COALESCE(suspended_at, ?), session_version = session_version + 1
          WHERE id = ? AND ${free} AND {FENCE}`).bind(now, now, now, now, uid),
    ]);
    return { code: one(rs[1]) ? "done" : "unchanged" };
  },
  // 막을 때 함께 채운 정지만 비운다 — 회원이 스스로 멈춘 것은 그대로 둔다.
  async unblock(env, { uid }) {
    const r = await env.DB.prepare(
      `UPDATE users SET suspended_at = CASE WHEN suspended_at = blocked_at THEN NULL ELSE suspended_at END, blocked_at = NULL
        WHERE id = ? AND blocked_at IS NOT NULL AND leaving_at IS NULL AND {FENCE}`).bind(uid).run();
    return { code: one(r) ? "done" : "unchanged" };
  },
  // 회원 본인 탈퇴(`DELETE /me`)와 같은 차례다(ADM-4d ④): 표식 대기 → 임차증 재확인 → 삭제 → 부재 확인 → 확정.
  async delete(env, { uid, now, lease }) {
    // 이 Worker 에는 열쇠를 따로 등록한다. 앱과 다른 열쇠면 표식이 안 맞아 복원 때 그 사람이 되살아난다 — 지우기 전에 본다.
    if (!env.DELETION_KEY || !(await deletionEvidenceUsable(env)).ok) return { code: "key_mismatch" };
    const mark = await deletionMark(env, uid);
    if (!(await markPending(env, lease, mark, now)) || !(await leaseAlive(env, lease, now))) return { code: "failed" };
    await env.DB.prepare("DELETE FROM users WHERE id = ? AND leaving_at IS NULL AND {FENCE}").bind(uid).run();
    if (await env.DB.prepare("SELECT 1 AS x FROM users WHERE id = ? AND {FENCE}").bind(uid).first()) return { code: "failed" };
    // 여기부터 계정은 없다. 확정을 못 적으면 뒤에 대조가 승격한다 — 회원 탈퇴와 같다.
    try { await markConfirmed(env, lease, mark, now); } catch { /* 위 */ }
    return { code: "done" };
  },
};
export const isAct = (act) => Object.hasOwn(ACTS, act);

export async function runAct(env, { act, uid, now, lease }) {
  const m = await memberOf(env, uid);
  if (!m) return { code: "no_member" };
  if (m.state === "leaving" || await liveJob(env, uid)) return { code: "leaving" };
  return ACTS[act](env, { uid, now, lease });
}
