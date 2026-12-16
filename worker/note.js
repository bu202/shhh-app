// 새 가입 길(가입 4 ~ 8)의 **봉인 쪽지**와 **「썼다」 표식 둘**. 계획서 §13 4-1 · 설계서 §14-0 ·
// 규칙 [R-SEAL-1] ~ [R-SEAL-8] · [R-ST-4] · 결정13-다(합의안).
//
// 비유: 관문을 지날 때마다 서버가 봉인한 쪽지를 손님에게 들려 보내고, 마지막 창구가 그 쪽지를 열어
// 「다섯 관문을 같은 손님이 지났다」를 안다. 서버에는 반쯤 된 손님을 적지 않는다 — 남는 것은
// 가입 시도 하나에 붙는 표식 행 하나(ⓐ 유료 확인 직전 · ⓑ 계정을 만들 때)뿐이다([R-SEAL-3]).
//
// ⛔ **이 파일은 아직 어느 창구에서도 불리지 않는다**(4-1 은 함수와 시험만). 표식 ⓐ 를 실제로 따는
//    자리는 관문 6 조각, ⓑ 는 관문 8 조각이다 — 둘을 한 동작으로 묶지 않는다.
// ⛔ **쪽지 크기 상한이 비어 있다**(`NOTE_MAX`) — 제공자 넷의 실제 열쇠 길이를 재야 정해진다
//    (설계서 §13 뒤 단계 표). 비어 있으면 쪽지를 만들지도 열지도 않는다. 시험은 값을 넣어 잰다.
import { TOMBSTONE_KEY_VERSION } from "./index.js";

const ENC = new TextEncoder();
const b64u = (bytes) => btoa(String.fromCharCode(...new Uint8Array(bytes)))
  .replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const unb64u = (s) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));

export const NOTE_V = "n1";
export const NOTE_TTL = 600e3;    // 10분 — 설계서 §25-3(`PWA3-95`)의 정해진 값
export const NOTE_MAX = null;     // 크기 상한 — 실측 전 비어 있다(위 머리말)
// 관문 번호 = 그 관문이 **낸** 쪽지의 단계. 관문 n 은 단계 n-1 의 쪽지만 받는다([R-SEAL-4]).
// 4 = 처음 오신 분의 콜백 · 5 = 사람 확인 · 6 = 본인확인 · 7 = 약관 · 나이. 마지막 창구(8)는 7 만 받는다.
export const STAGES = [4, 5, 6, 7];

// 단계마다 쪽지에 반드시 있어야 하는 값(§14-0 「담는 값」 · 「관문이 얻은 값」 · 조건 ⓐ ⓖ).
// a 가입 시도 번호 · n 쪽지 번호 · g 손님 확인값 요약 · pk 처음 오신 분의 제공자 열쇠 암호문 ·
// d / dv 구분값 요약과 그 판 · age14 본인확인 창구가 센 만 14세 판정 · bd 잠근 생년월일 ·
// pv / ta 약관 · 나이 확인의 결과(약관 묶음 판)와 그 시각.
const STR = (v) => typeof v === "string" && v.length > 0;
const NEED = {
  4: { a: STR, n: STR, g: STR, pk: STR },
  6: { d: STR, dv: STR, age14: (v) => v === true, bd: STR },
  7: { pv: STR, ta: (v) => Number.isSafeInteger(v) && v > 0 },
};
export function noteComplete(p) {
  if (!p || !STAGES.includes(p.s)) return false;
  for (const st of STAGES) {
    if (st > p.s || !NEED[st]) continue;
    for (const [k, ok] of Object.entries(NEED[st])) if (!ok(p[k])) return false;
  }
  return true;
}

// 쪽지 전용 열쇠(결정13-다). 32바이트가 아니면 닫힌다 — 짧은 키를 조용히 늘려 쓰지 않는다.
async function noteKey(env) {
  const raw = env.SIGNUP_NOTE_KEY;
  if (typeof raw !== "string" || !raw) throw new Error("SIGNUP_NOTE_KEY not configured");
  let bytes;
  try { bytes = unb64u(raw); } catch { throw new Error("SIGNUP_NOTE_KEY not base64"); }
  if (bytes.length !== 32) throw new Error("SIGNUP_NOTE_KEY must decode to 32 bytes");
  return await crypto.subtle.importKey("raw", bytes, { name: "AES-GCM" }, false, ["encrypt", "decrypt"]);
}
// 결속(검사 141q): 판 · 용도 · 제공자 · 앱 주소 · 만료. 한 칸만 달라도 안 열린다.
const noteAad = (env, provider, exp) => ENC.encode(`${NOTE_V}|note|${provider}|${env.APP_ORIGIN}|${exp}`);

// 손님만 가진 확인값의 요약([R-SEAL-5]). 쪽지에는 원문이 아니라 이 요약만 싣는다.
export async function guestHash(guest) {
  return b64u(await crypto.subtle.digest("SHA-256", ENC.encode(String(guest))));
}

// 봉인. 쪽지 번호(n)를 새로 매기고 만료(exp)를 지금 + 10분으로 적는다. 그 단계에 있어야 할 값이
// 하나라도 빠졌으면 **만들지 않는다**(던진다) — 빠진 쪽지가 다음 관문에 닿는 길을 처음부터 없앤다.
export async function makeNote(env, provider, payload, { now = Date.now(), noteMax = NOTE_MAX } = {}) {
  if (!(Number.isSafeInteger(noteMax) && noteMax > 0)) throw new Error("note size cap not set");
  const exp = now + NOTE_TTL;
  const body = { ...payload, n: b64u(crypto.getRandomValues(new Uint8Array(16))), p: provider, exp };
  if (!noteComplete(body)) throw new Error("note missing values for its stage");
  // nonce 는 봉인마다 CSPRNG 다 — 같은 값을 두 번 봉인해도 쪽지 글자가 다르다.
  const nonce = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt({ name: "AES-GCM", iv: nonce, additionalData: noteAad(env, provider, exp) },
    await noteKey(env), ENC.encode(JSON.stringify(body)));
  const out = `${NOTE_V}.${exp}.${b64u(nonce)}.${b64u(ct)}`;
  if (out.length > noteMax) throw new Error("note too long");
  return out;
}

// 열기. **실패는 전부 null 하나다** — 위조 · 만료 · 단계 · 제공자 · 손님 불일치를 갈라 말하면 그
// 자체가 「그 쪽지는 존재한다」를 알려 준다(§7-1 ㄱ 「쪽지가 안 통할 때의 답」).
// expect: 이 관문이 받는 단계(관문 n 은 n-1) · activeIdvVersion: 마지막 창구의 조건 ⓕ(주면 대조한다).
export async function openNote(env, text, { provider, expect, guest, now = Date.now(),
  noteMax = NOTE_MAX, activeIdvVersion } = {}) {
  if (!(Number.isSafeInteger(noteMax) && noteMax > 0)) return null;
  if (typeof text !== "string" || text.length > noteMax) return null;
  const parts = text.split(".");
  if (parts.length !== 4 || parts[0] !== NOTE_V) return null;
  const exp = Number(parts[1]);
  if (!Number.isSafeInteger(exp) || !(now < exp)) return null;          // 조건 ⓑ
  let p;
  try {
    const plain = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: unb64u(parts[2]), additionalData: noteAad(env, provider, exp) },
      await noteKey(env), unb64u(parts[3]));
    p = JSON.parse(new TextDecoder().decode(plain));
  } catch { return null; }                                                // 조건 ⓐ(봉인)
  if (!p || p.exp !== exp || p.p !== provider) return null;
  if (p.s !== expect) return null;                                        // [R-SEAL-4] · 조건 ⓔ
  if (!noteComplete(p)) return null;                                      // 조건 ⓐ(값) · ⓖ
  if (typeof guest !== "string" || !guest) return null;                   // [R-SEAL-5] · 조건 ⓓ
  const [x, y] = await Promise.all([
    crypto.subtle.digest("SHA-256", ENC.encode(await guestHash(guest))),
    crypto.subtle.digest("SHA-256", ENC.encode(String(p.g))),
  ]);
  if (!crypto.subtle.timingSafeEqual(x, y)) return null;
  if (activeIdvVersion !== undefined && p.dv !== activeIdvVersion) return null;   // 조건 ⓕ
  return p;
}

// ── 가입 시도 번호의 요약(결정13-다 조건 1) ─────────────────────────────────
// 지금 표식(가입 값 원문 · 재개 표 원문)과 **다른 함수**이고, 입력에 「attempt|」 머리말을 붙여 두
// 입력이 섞이지 않는다. 열쇠는 그 표 기본키를 이미 요약하는 표식 열쇠다 — 그래서 판 번호도 같다.
// ⛔ 그 열쇠의 교체는 교체 절차가 생기기 전까지 하지 않는다(조건 2 · 계획서 §13).
export const ATTEMPT_KEY_VERSION = TOMBSTONE_KEY_VERSION;
export async function attemptHash(env, attemptId) {
  if (!env.TOMBSTONE_KEY) throw new Error("TOMBSTONE_KEY not configured");
  if (typeof attemptId !== "string" || !attemptId) throw new Error("attempt id missing");
  const k = await crypto.subtle.importKey("raw", ENC.encode(env.TOMBSTONE_KEY),
    { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return b64u(await crypto.subtle.sign("HMAC", k, ENC.encode("attempt|" + attemptId)));
}

// ── 표식 ⓐ — 유료 확인을 부르기 **전에** 따는 한 문장([R-ST-4] ② · [R-SEAL-7]) ─────────────
// 넣기다(그 가입 시도의 첫 행). **쪽지가 살아 있을 때만**(noteExp > now) 넣고, 같은 번호의 행이
// 이미 있으면 0행이다 — 이긴 요청 하나만 바깥을 부른다. 0행이면 부르지 않고 `signup_state_used`.
// lastExp: 이 가입 시도에서 나간 쪽지 가운데 가장 늦은 만료 — 표식 행은 그보다 먼저 치워지지 않는다.
// ⛔ 부르는 쪽 값을 그대로 믿지 않는다 — 지금 연 쪽지(noteExp)보다 짧으면 쪽지가 살아 있는 동안
//    청소가 행을 지워 같은 가입 시도가 유료 확인을 다시 부를 수 있다. 그래서 둘 중 늦은 쪽을 적는다.
// ⚠️ 부르는 쪽이 감싼 env(`withFence`)를 넘긴다 — `{FENCE}` 가 저장 멈춤 세대를 같은 문장에서 본다.
export async function claimIdv(env, { hash, noteExp, lastExp, now = Date.now() }) {
  if (!Number.isSafeInteger(noteExp) || !Number.isSafeInteger(lastExp)) throw new Error("expiry must be integers");
  const keep = Math.max(noteExp, lastExp);
  const r = await env.DB.prepare(
    `INSERT INTO consumed_signup_states
       (state_hash, kind, key_version, idv_claimed_at, last_message_expires_at, expires_at)
     SELECT ?, 'signup', ?, ?, ?, ? WHERE ? > ? AND {FENCE}
     ON CONFLICT (state_hash) DO NOTHING`)
    .bind(hash, ATTEMPT_KEY_VERSION, now, keep, keep, noteExp, now).run();
  return (r.meta?.changes ?? 0) === 1;
}

// 쪽지를 낼 때마다 그 가입 시도 행의 두 만료를 **최댓값으로 함께** 올린다(§9-2 ㄱ). 행이 아직
// 없으면(ⓐ 앞) 0행이고 그것이 맞다 — 반쯤 된 손님을 적지 않는다.
export async function bumpNoteExpiry(env, { hash, exp }) {
  await env.DB.prepare(
    `UPDATE consumed_signup_states
        SET last_message_expires_at = MAX(last_message_expires_at, ?), expires_at = MAX(expires_at, ?)
      WHERE state_hash = ? AND kind = 'signup' AND {FENCE}`)
    .bind(exp, exp, hash).run();
}

// ── 표식 ⓑ — 계정을 만드는 묶음의 **첫 문장**(§9-2 ㄱ · [R-SEAL-8]) ───────────────────────
// 넣기가 아니라 조건부 고치기다(ⓐ 가 같은 행을 이미 만들었다). 고유값(nonce)을 얻은 한 요청만
// 이긴다. ⓑ 가 있으면 ⓐ 도 있다(장부 제약). 0행은 그 자체로 묶음 실패가 아니므로, 같은 묶음의
// 계정 넣기 · 정책 넣기 각각에 `accountClaimGuard()` 를 붙여 「그 고유값을 얻은 요청인가」를 본다.
export function claimAccountStmt(env, { hash, nonce, noteExp, now = Date.now() }) {
  return env.DB.prepare(
    `UPDATE consumed_signup_states SET account_claimed_at = ?, account_claim_nonce = ?
      WHERE state_hash = ? AND kind = 'signup' AND idv_claimed_at IS NOT NULL
        AND account_claimed_at IS NULL AND ? > ? AND {FENCE}`)
    .bind(now, nonce, hash, noteExp, now);
}
// 같은 묶음의 뒤 문장에 넣는 조건. 바인딩 둘(hash, nonce)을 그 자리에 함께 넘긴다.
export const ACCOUNT_CLAIM_GUARD =
  "EXISTS (SELECT 1 FROM consumed_signup_states WHERE state_hash = ? AND account_claim_nonce = ?)";
