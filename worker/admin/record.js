// 열람 대장에 적기 — **보여 주기 전에 먼저 적고, 못 적으면 안 연다**(규칙 [R-ADM-1] · `PWA3-32` 가).
// ⛔ 고치거나 지우는 문장이 없다. 열어 보려다 만 줄도 그대로 남는다(`PWA3-32a` 가). 2년 뒤 지우는 것은 정리 크론이다.
import { BARRIER_FREE_SQL } from "../ledger.js";
import { key32, b64u } from "../note.js";

// 한 사람이 아니라 화면을 연 것이면 대상 칸에 이것을 적는다.
export const NO_SUBJECT = "-";
const ENC = new TextEncoder();
async function hmac(env, text) {
  const bytes = key32(env.ADMIN_READ_KEY);
  if (!bytes) throw new Error("ADMIN_READ_KEY must be 32 bytes of base64url");
  const k = await crypto.subtle.importKey("raw", bytes, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return b64u(await crypto.subtle.sign("HMAC", k, ENC.encode(text)));
}
// 회원 번호의 되돌릴 수 없는 표식 · 그 표식을 만든 열쇠의 검사값.
export const subjectRef = (env, uid) => hmac(env, "admin-read|subject|" + uid);
export const readKeyCheck = (env) => hmac(env, "admin-read|key-check|v1");

// 적었으면 true. 사본을 뜨는 중(자물쇠)이면 두 장부의 쓰기가 모두 멈추므로([R-BK-3]) false 다. 그 밖의 실패는 던진다.
export async function record(env, { who, from, action, reason, uid = null, now = Date.now() }) {
  if (!who || !from || !action || !reason) throw new Error("admin read record is incomplete");
  const r = await env.LEDGER.prepare(
    `INSERT INTO admin_reads (id, admin_name, subject_ref, access_from, action, key_check, reason, read_at)
     SELECT ?, ?, ?, ?, ?, ?, ?, ? WHERE ${BARRIER_FREE_SQL}`)
    .bind(crypto.randomUUID(), who, uid === null ? NO_SUBJECT : await subjectRef(env, uid), from, action,
      await readKeyCheck(env), reason, now).run();
  return r.meta.changes === 1;
}
