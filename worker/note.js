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
// ⚠️ 이 파일은 `index.js` 를 불러오지 않는다 — `index.js` 가 이 파일을 불러오므로(가입 6 창구) 거꾸로
//    부르면 순환이 되고, 아래 판 상수가 초기화 전에 읽혀 터진다. 그래서 표식 열쇠 판의 원본이 여기 있다.
export const TOMBSTONE_KEY_VERSION = 1;

const ENC = new TextEncoder();
export const b64u = (bytes) => btoa(String.fromCharCode(...new Uint8Array(bytes)))
  .replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const unb64u = (s) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));

export const NOTE_V = "n1";
export const NOTE_TTL = 600e3;    // 10분 — 설계서 §25-3(`PWA3-95`)의 정해진 값
export const NOTE_MAX = null;     // 크기 상한 — 실측 전 비어 있다(위 머리말)
// 관문 6 · 7 이 쪽지에 더하는 글자(실측 229자 · 2026-12-23 진짜 브라우저). 더하는 칸은 전부 길이가 정해져 있다 —
// 요약 · 여덟 자 생년월일의 암호문 · 시각 · 판 이름 둘. 판 이름이 길어지면 `test-signup-walk` 가 잡는다. 앞 관문은 이만큼 자리를 남긴다 —
// 안 남기면 첫 쪽지는 상한 안인데 **돈 드는 본인확인을 마친 뒤** 넘쳐서, 그 가입 시도가 되돌릴 수 없이 소진된다.
export const NOTE_GROWTH = 256;
// 관문 번호 = 그 관문이 **낸** 쪽지의 단계. 관문 n 은 단계 n-1 의 쪽지만 받는다([R-SEAL-4]).
// 4 = 처음 오신 분의 콜백 · 5 = 사람 확인 · 6 = 본인확인 · 7 = 약관 · 나이. 마지막 창구(8)는 7 만 받는다.
export const STAGES = [4, 5, 6, 7];

// 단계마다 쪽지에 반드시 있어야 하는 값(§14-0 「담는 값」 · 「관문이 얻은 값」 · 조건 ⓐ ⓖ).
// a 가입 시도 번호 · n 쪽지 번호 · g 손님 확인값 요약 · pk 처음 오신 분의 제공자 열쇠 암호문 ·
// u 그 문(제공자)의 회원번호 — 마지막 창구가 회원 행에 적는 원본(결정27-가 · [R-SEAL-2]) ·
// d / dv 구분값 요약과 그 판 · age14 본인확인 창구가 센 만 14세 판정 · bd 잠근 생년월일 ·
// pv / ta 약관 · 나이 확인의 결과(약관 묶음 판)와 그 시각.
const STR = (v) => typeof v === "string" && v.length > 0;
const NEED = {
  4: { a: STR, n: STR, g: STR, pk: STR, u: STR },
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
  if (out.length + (payload.s < 6 ? NOTE_GROWTH : 0) > noteMax) throw new Error("note too long");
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
// 지금 표식(가입 값 원문 · 재개 표 원문)과 **다른 함수**이고, 입력에 「attempt|」 머리말을 붙여
// 입력이 섞이지 않는다(사람 확인 표의 지문은 「human|」). 열쇠는 그 표 기본키를 이미 요약하는 표식 열쇠다 — 그래서 판 번호도 같다.
// ⛔ 그 열쇠의 교체는 교체 절차가 생기기 전까지 하지 않는다(조건 2 · 계획서 §13).
export const ATTEMPT_KEY_VERSION = TOMBSTONE_KEY_VERSION;
async function markHash(env, label, value) {
  if (!env.TOMBSTONE_KEY) throw new Error("TOMBSTONE_KEY not configured");
  if (typeof value !== "string" || !value) throw new Error(label + " value missing");
  const k = await crypto.subtle.importKey("raw", ENC.encode(env.TOMBSTONE_KEY),
    { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return b64u(await crypto.subtle.sign("HMAC", k, ENC.encode(label + "|" + value)));
}
export const attemptHash = (env, attemptId) => markHash(env, "attempt", attemptId);

// ── 사람 확인 표의 지문 — 표 한 장은 한 번만 통과한다([R-HUM-1] ③ · 결정30-가) ─────────────
// 비유: 검표소가 통과시킨 표의 지문을 우리 공책에도 적는다. 같은 지문은 한 줄만 들어가므로, 거의 동시에
// 온 같은 표를 회사가 둘 다 통과시켜도(공식 문서가 그럴 수 있다고 적는다) 먼저 적은 하나만 다음으로 간다.
// ⛔ 「있나 보고 적기」로 바꾸지 않는다 — 둘이 함께 「없다」를 보고 둘 다 지나간다.
// ⛔ 회사가 통과시킨 **뒤에만** 부른다. 거절된 표까지 적으면 아무 글자나 보내 공책을 채울 수 있다.
// ⛔ 다시 확인 창구(`APP-2`)도 이 함수를 지난다 — 같은 표가 두 창구를 하나씩 지나는 길도 이것이 막는다.
// 표는 발급 뒤 5분만 산다(공식 문서). 지문은 적은 때부터 그 두 배를 남긴다 — 먼저 지워지면 다시 통과한다.
export const HUMAN_MARK_TTL = 600e3;
export async function claimHuman(env, { token, now = Date.now() }) {
  const r = await env.DB.prepare(
    `INSERT INTO consumed_signup_states (state_hash, kind, key_version, expires_at)
     SELECT ?, 'human', ?, ? WHERE {FENCE}
     ON CONFLICT (state_hash) DO NOTHING`)
    .bind(await markHash(env, "human", token), TOMBSTONE_KEY_VERSION, now + HUMAN_MARK_TTL).run();
  return (r.meta?.changes ?? 0) === 1;
}

// ── 로그인 코드의 지문 — 같은 코드로 제공자를 부르는 콜백은 하나뿐이다([R-PROV-4] ② · 결정31-가) ─────────
// 비유: 매표소에 표를 보내기 **전에** 표 번호를 우리 공책에 적고, 먼저 적은 한 사람만 보낸다. 네이버는 같은 코드를
// 동시에 두 번 내면 둘 다 통과시켰다(2026-12-24 실측) — 그래서 「한 번만」을 회사의 약속이 아니라 여기서 지킨다.
// ⛔ 제공자를 부른 **뒤**로 옮기지 않는다. 그러면 부름 둘이 이미 나가 있고, 진 쪽이 받은 열쇠가 어디에도 안 남는다.
// ⛔ 이 왕복의 것임을 확인한 뒤에만 부른다(`bound`) — 앞에 두면 남이 만든 아무 주소나 공책을 채운다.
// 종류 칸은 비워 표의 기본값(`legacy`)에 맡긴다. 어느 코드도 그 칸으로 고르지 않고, 새 이름을 더하려면 표를 다시
// 짜야 한다. 무엇의 지문인지는 요약의 머리말(「code|」)이 가른다 — 다른 지문과 섞이지 않는다.
// 서명된 표가 10분만 산다. 지문은 그 두 배를 남긴다 — 먼저 지워지면 같은 코드가 다시 나간다.
export const LOGIN_CODE_MARK_TTL = 1200e3;
export async function claimLoginCode(env, { provider, code, now = Date.now() }) {
  const r = await env.DB.prepare(
    `INSERT INTO consumed_signup_states (state_hash, key_version, expires_at)
     SELECT ?, ?, ? WHERE {FENCE}
     ON CONFLICT (state_hash) DO NOTHING`)
    .bind(await markHash(env, "code", provider + "|" + code), TOMBSTONE_KEY_VERSION, now + LOGIN_CODE_MARK_TTL).run();
  return (r.meta?.changes ?? 0) === 1;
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

// ── 가입 6(본인확인 창구 · `POST /api/signup/idv`)이 쓰는 값 — 계획서 §13 조각 ② ─────────────
// 비유: 창구를 지었지만 **자물쇠 숫자가 비어 있다.** 몇 번까지 받을지(`PWA3-45a`) · 어느 회사에
// 묻는지 · 쪽지 상한은 실계약(`APP-5`)과 실측 뒤에 채운다. 하나라도 비어 있으면 창구는
// `idv_disabled` 로만 답하고 회사를 한 번도 안 부른다(규칙 [R-IDV-1] · 검사 135 · 135a).
// ⛔ 잠정 숫자를 넣어 여는 길은 닫혀 있다(`PWA3-48` 가).
// ponytail: 이 객체에 값을 넣는 것은 시험뿐이다 — 배포물 안에서 이 칸에 대입하는 코드는 0 이고
//   test-signup 이 소스로 그것을 잰다. 숫자가 정해지면 여기 상수로 적는다.
export const GATE6 = Object.seal({
  idvShort: null,       // { windowMs, max } — 짧은 창(`PWA3-45` 가 · 접속 위치 기준)
  idvDaily: null,       // { max } — 하루 총량(24시간 고정 창)
  idvVerifyUrl: null,   // 본인확인 회사의 결과 확인 주소(결정17-가: 한 번 주고받기)
  noteMax: NOTE_MAX,    // 쪽지 크기 상한(머리말 · 실측 전)
});
const posInt = (v) => Number.isSafeInteger(v) && v > 0;
export const gate6Open = () => !!(GATE6.idvShort && posInt(GATE6.idvShort.windowMs) && posInt(GATE6.idvShort.max)
  && GATE6.idvDaily && posInt(GATE6.idvDaily.max) && typeof GATE6.idvVerifyUrl === "string" && GATE6.idvVerifyUrl);
export const IDV_DAY_MS = 86_400_000;

// 구분값 요약의 판(§5-3 ㄱ `idv_key_version`). 쪽지의 `dv` 와 회원 행에 같이 간다.
// ⛔ 판 교체 절차([R-KEY-3])는 아직 없다 — 그 전까지 이 값을 바꾸지 않는다.
export const IDV_KEY_VERSION = "v1";

// 본인확인 구분값의 열쇠 있는 요약(§5-3 ㅁ 「본인확인 구분값을 요약하는 열쇠」). 원문은 어디에도 안 남는다.
// ⛔ 다른 용도의 열쇠를 겸하지 않는다([R-DB-4]) — 그래서 `IDV_SUBJECT_KEY` 하나만 읽는다.
export async function idvSubjectHash(env, di) {
  if (typeof env.IDV_SUBJECT_KEY !== "string" || !env.IDV_SUBJECT_KEY) throw new Error("IDV_SUBJECT_KEY not configured");
  if (typeof di !== "string" || !di) throw new Error("idv subject missing");
  const k = await crypto.subtle.importKey("raw", ENC.encode(env.IDV_SUBJECT_KEY),
    { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return b64u(await crypto.subtle.sign("HMAC", k, ENC.encode(`idv|${IDV_KEY_VERSION}|${di}`)));
}

// 생년월일 잠금(§5-3 ㅁ 「생년월일을 잠그는 열쇠」 · 2026-11-15 결정 나′). 가입 8 은 이 암호문을
// **풀지 않고** `birthdate_enc` 에 적는다. 32바이트가 아니면 닫힌다(쪽지 열쇠와 같은 규칙).
export const BIRTHDATE_V = "b1";
// 열쇠 모양 판정은 이 함수 하나다 — 창구의 준비 검사가 **회사를 부르기 전에** 같은 판정을 쓴다.
// 존재만 보고 길이를 잠글 때 처음 보면, 잘못 넣은 열쇠가 표식 · 회사 호출 뒤에야 500 으로 드러난다.
// 32바이트 base64url 이 아니면 null — 생년월일 · 쪽지 · 제공자 열쇠가 같은 판정을 쓴다(조각 ③ 에서 하나로 모았다).
export const key32 = (raw) => {
  if (typeof raw !== "string" || !raw) return null;
  try { const b = unb64u(raw); return b.length === 32 ? b : null; } catch { return null; }
};
export const birthdateKeyBytes = (env) => key32(env.BIRTHDATE_KEY);
export async function sealBirthdate(env, ymd) {
  const bytes = birthdateKeyBytes(env);
  if (!bytes) throw new Error("BIRTHDATE_KEY must be 32 bytes of base64url");
  const key = await crypto.subtle.importKey("raw", bytes, { name: "AES-GCM" }, false, ["encrypt"]);
  const nonce = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt({ name: "AES-GCM", iv: nonce,
    additionalData: ENC.encode(`${BIRTHDATE_V}|birthdate|${env.APP_ORIGIN}`) }, key, ENC.encode(ymd));
  return `${BIRTHDATE_V}.${b64u(nonce)}.${b64u(ct)}`;
}

// 푸는 자리는 관리자 웹의 「생년월일 하나 열기」뿐이다. 열쇠 · 판 · 주소가 하나라도 다르면 던진다.
export async function openBirthdate(env, sealed) {
  const bytes = birthdateKeyBytes(env), [v, nonce, ct, extra] = String(sealed).split(".");
  if (!bytes || v !== BIRTHDATE_V || !ct || extra !== undefined) throw new Error("birthdate cannot be opened");
  const key = await crypto.subtle.importKey("raw", bytes, { name: "AES-GCM" }, false, ["decrypt"]);
  return new TextDecoder().decode(await crypto.subtle.decrypt({ name: "AES-GCM", iv: unb64u(nonce),
    additionalData: ENC.encode(`${BIRTHDATE_V}|birthdate|${env.APP_ORIGIN}`) }, key, unb64u(ct)));
}

// 만 14세 판정(가입 6 · 서버가 센다). 생년월일은 `YYYYMMDD` 이고 오늘은 **한국 날짜**로 센다.
// 모양이 틀리거나 없는 날짜면 null — 부르는 쪽은 그것을 깨진 답(`idv_failed`)으로 본다.
// 생일 당일부터 한 살을 더한다(만 나이).
export function age14Ok(ymd, now = Date.now()) {
  if (typeof ymd !== "string" || !/^\d{8}$/.test(ymd)) return null;
  const y = +ymd.slice(0, 4), m = +ymd.slice(4, 6), d = +ymd.slice(6, 8);
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) return null;
  const k = new Date(now + 9 * 3600e3);          // 한국 시각(UTC+9 · 일광절약 없음)
  const ky = k.getUTCFullYear(), km = k.getUTCMonth() + 1, kd = k.getUTCDate();
  if (y * 10000 + m * 100 + d > ky * 10000 + km * 100 + kd) return null;   // 미래 날짜는 깨진 답
  const age = ky - y - (km * 100 + kd < m * 100 + d ? 1 : 0);
  return age >= 14;
}

// ── 가입 4 · 5 — 첫 쪽지 입구와 사람 확인 창구(계획서 §13 조각 ③ · 규칙 [R-SEAL-10] · [R-ST-1]) ──
// 짝 열쇠 요약(결정15-가): 기기가 만든 원문의 SHA-256 을 base64url 로 — `guestHash` 와 같은 모양(43자).
export const GUEST_HASH_RE = /^[A-Za-z0-9_-]{43}$/;
export const noteKeyOk = (env) => !!key32(env.SIGNUP_NOTE_KEY);
export const providerKeyBytes = (env) => key32(env.PROVIDER_TOKEN_KEY);
// 처음 오신 분에게 쪽지를 낼 수 있나 — 제공자 호출 **앞에서** 본다. 하나라도 아니면 지금처럼
// 「아직 가입하지 않으셨어요」로 끝난다(로그인은 그대로 된다). 크기 상한은 하나다 — 가입 6 설정 칸을 같이 쓴다.
export const gate4Open = (env) => posInt(GATE6.noteMax) && noteKeyOk(env) && !!providerKeyBytes(env);
// 제공자 열쇠 잠금([R-SEAL-10] ① · [R-PROV-1]). 본관에는 적지 않는다 — 쪽지 안에만 실린다.
export const PROVIDER_KEY_V = "k1";
export async function sealProviderKey(env, provider, token) {
  const bytes = providerKeyBytes(env);
  if (!bytes) throw new Error("PROVIDER_TOKEN_KEY must be 32 bytes of base64url");
  if (typeof token !== "string" || !token) throw new Error("no provider key to seal");
  const key = await crypto.subtle.importKey("raw", bytes, { name: "AES-GCM" }, false, ["encrypt"]);
  const nonce = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt({ name: "AES-GCM", iv: nonce,
    additionalData: ENC.encode(`${PROVIDER_KEY_V}|provider-key|${provider}|${env.APP_ORIGIN}`) }, key, ENC.encode(token));
  return `${PROVIDER_KEY_V}.${b64u(nonce)}.${b64u(ct)}`;
}
