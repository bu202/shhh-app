// 앱과의 약속 — **앱이 보는 값만** 둔다(설계서 docs/PWA3_SHARED_API_DESIGN.md §4-12 · 규칙 [R-APP-3]).
//
// ⛔ 앱이 보는 값을 이 파일 밖에 따로 적지 않는다. 라우트 표와 창구도 여기서 가져다 쓴다 —
//    두 곳에 적으면 한쪽만 바뀐 날 이미 깔린 앱이 조용히 깨진다.
// ⛔ 번호도 지문도 여기 두지 않는다(자기 자신을 가리키는 고리가 생긴다). 그것은 `worker/api-version.js` 다.
// ⚠️ **이 파일을 한 글자라도 고치면 `worker/api-version.js` 의 번호를 올리고 새 짝을 더한다** —
//    `scripts/test-app-bridge.mjs` 가 대조한다. 번호를 올리면 옛 앱은 새로 받기 전까지 계정 기능을 못 쓴다.

// 앱이 쓰는 두 주소(`/api` 뒤).
export const APP_RETURN_PATH = "/app/return";     // 인증 창이 끝나면 앱이 가져가는 문
export const APP_SESSION_PATH = "/app/session";   // 번호표를 세션으로 바꾸는 창구

// 앱이 자기를 밝히는 칸. 주소의 물음표 뒤와 머리글에서 **같은 이름**을 쓴다. 값은 앱 번호다.
export const APP_FIELD = "x-shh-app";
// 로그인 시작에 싣는 검증자 요약(원문의 SHA-256 · base64url 43자). 원문은 로그인할 때마다 새로 만든다.
export const APP_VERIFIER_HASH_FIELD = "vh";

// 앱 복귀 주소의 `#` 뒤 칸.
export const APP_TICKET_SLOT = "rc";    // 번호표
export const APP_SIGNUP_SLOT = "sg";    // 첫 가입 쪽지 — ⛔ 이름만 정했다(결정18-가 · 앱 단계에서 연다)
export const APP_ERROR_SLOT = "e";      // 실패 이름표. 문장은 싣지 않는다

// 번호표 창구에 내는 몸통의 칸: 번호표 · 검증자 원문 · 로그인을 시작한 제공자.
export const APP_SESSION_BODY = Object.freeze(["rc", "verifier", "provider"]);

// 앱이 갈라 읽는 실패 이름표 — 앱 복귀 주소의 `#e=` 와 번호표 창구의 `code` 에 오는 것.
export const APP_FAILURES = Object.freeze([
  "account_blocked", "app_provider_unavailable", "bad_format", "client_outdated", "internal", "login_canceled",
  "login_device_mismatch", "login_disabled", "login_failed", "login_retry", "login_unavailable",
  "session_stale", "signup_required", "suspended_resume", "ticket_invalid",
]);
