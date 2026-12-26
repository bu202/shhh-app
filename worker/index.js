// shhh! 로그인 + 단어장 동기화 (Cloudflare Pages Functions + D1)
//
// 왜 서버가 생겼나: 「안 할 것: 서버」를 깬 건 로그인 때문이 아니라 **저장소** 때문이다.
// 로그인만으로는 단어장이 여전히 기기 안에만 남아 폰을 바꾸면 사라진다 — 그러면 로그인 화면만
// 하나 늘고 사용자에겐 아무것도 안 달라진다. "나만의 단어장"은 DB 문제였다.
//
// **왜 KV 에서 D1 으로 옮겼나** (2026-08-11). 처음엔 "사용자 → 단어 배열 하나뿐이라 쿼리도 조인도
// 없다"고 판단해 KV 를 골랐다. 그 판단은 **친구 기능이 생기면서 틀린 것이 됐다** —
// 친구 관계는 두 사람에 걸친 데이터라 KV 로는 두 곳에 적어야 하고, 트랜잭션이 없어서
//   ① 첫 쓰기만 성공하면 반쪽이 남고(그 상태에서 남의 단어장이 열리지 않게 막는 코드가 따로 필요했다)
//   ② 로그아웃이 `list()` 에 기대는데 최종 일관성이라 60초 창이 닫히지 않았고
//   ③ 계정 삭제가 6번의 개별 삭제라 중간에 죽으면 반쯤 지워진 계정이 남았다.
// D1 에서는 관계가 **행 하나**, 로그아웃이 **세대 +1**, 삭제가 **CASCADE 한 문장**이라
// 그 세 가지가 증상이 아니라 원인 자체로 사라진다. 스키마는 worker/schema.sql.
//
// 받는 개인정보: **제공자가 주는 고유 번호뿐**. 이름·이메일·프로필 사진 어느 것도 요청하지 않는다.
// 그래서 카카오 비즈앱 전환도, 구글 민감 범위 심사도 필요 없다. privacy.html 이 이 사실에 맞춰져 있으니
// scope 를 늘릴 거면 그 문서를 **먼저** 고칠 것.
// 그 번호는 `users` 행 안에서만 살고 **밖으로 나가는 건 우리가 만든 무작위 id** 다.
//
// ⚠️ KV 바인딩은 아직 wrangler.jsonc 에 남아 있지만 **이 파일은 KV 를 쓰지 않는다.**
//    롤백(옛 배포로 되돌리기)이 성립하려면 그때 코드가 읽을 KV 가 있어야 해서 남겨 둔 것이다.
//    D1 이 안정되면 바인딩과 네임스페이스를 지운다(docs/D1_MIGRATION.md 의 5번).
//
// state 는 어디에도 저장하지 않는다. `/login` 은 인증이 없는 자리라 거기서 저장소를 쓰면
// `curl` 반복만으로 무료 한도를 태울 수 있다 — 서명해서 들려 보낸다(makeState).

import { POLICY_BUNDLE } from "./policies.js";
import { withFence, bindActor, FenceMismatch, ActorGone, fenceInSync } from "./fence.js";
import { overdueResolutions, barrierAlert } from "./ledger.js";
// 빌드가 만들어 박는 값. **손으로 고치지 않는다** — `scripts/build.mjs` 가 다시 쓰고
// `scripts/test-dist.mjs` 가 서버 값과 화면 값이 같은 원본에서 나왔는지 대조한다.
import { BUILD_ID } from "./build-id.js";
import { API_VERSION } from "./api-version.js";
import {
  APP_RETURN_PATH, APP_SESSION_PATH, APP_FIELD, APP_VERIFIER_HASH_FIELD, APP_TICKET_SLOT, APP_ERROR_SLOT,
} from "./app-contract.js";
import {
  TOMBSTONE_KEY_VERSION, GATE6, gate6Open, IDV_DAY_MS, IDV_KEY_VERSION, openNote, makeNote, attemptHash, claimHuman, claimLoginCode,
  claimIdv, idvSubjectHash, sealBirthdate, birthdateKeyBytes, age14Ok, NOTE_TTL,
  GUEST_HASH_RE, gate4Open, noteKeyOk, providerKeyBytes, sealProviderKey, claimAccountStmt, ACCOUNT_CLAIM_GUARD,
} from "./note.js";
import { liveJob, jobAlertCount } from "./leave.js";
import { NICKNAME_MAX, nicknameBlocked } from "./nickname.js";
import {
  deletionMark, DELETION_KEY_VERSION, readMode, ledgerAnswers, drainState,
  acquireLease, leaseAlive, releaseLease, LEASE_MODES_REQUEST,
  markPending, markConfirmed, tally, sweepConfirmed, cleanupState, deletionEvidenceUsable,
} from "./ledger.js";

const P = {
  kakao: {
    auth: "https://kauth.kakao.com/oauth/authorize",
    token: "https://kauth.kakao.com/oauth/token",
    me: "https://kapi.kakao.com/v2/user/me",
    scope: "",                       // 동의항목 0개. 회원번호만 받는다.
    uid: (j) => j.id,
    // 카카오만 secret 이 선택이다 — 콘솔에서 "보안 > client_secret" 을 꺼두면 없이도 교환된다.
    // 켜 두고 값을 안 넣으면 교환이 실패하지만, 서버는 어느 쪽인지 알 수 없다(콘솔의 상태다).
    optionalSecret: true,
  },
  naver: {
    auth: "https://nid.naver.com/oauth2.0/authorize",
    token: "https://nid.naver.com/oauth2.0/token",
    me: "https://openapi.naver.com/v1/nid/me",
    scope: "",
    uid: (j) => j.response && j.response.id,
    // 네이버만 콜백이 **앱 도메인**으로 간다. 네이버는 서비스 URL 을 하나만 받으면서 콜백이 그
    // 도메인 안에 있기를 요구하는데(함정 41), 서비스 URL 은 사람이 보는 앱 주소여야 하기 때문이다.
    // 그래서 앱이 code 를 받아 /exchange/naver 로 넘긴다. 카카오·구글은 종전대로 /cb 로 직접 받는다.
    viaApp: true,
  },
  google: {
    auth: "https://accounts.google.com/o/oauth2/v2/auth",
    token: "https://oauth2.googleapis.com/token",
    me: "https://openidconnect.googleapis.com/v1/userinfo",
    scope: "openid",                 // sub 만 받는 최소 범위. profile·email 은 요청하지 않는다.
    uid: (j) => j.sub,
  },
};

// ⚠️ **`P[name]` 을 직접 진리값으로 쓰지 않는다.** 객체 인덱싱은 프로토타입 체인까지 본다 —
//    `P["__proto__"]`·`P["constructor"]` 는 **참**이라, 그 이름이 제공자 검사를 통과해 버린다.
//    그러면 아래에서 `p.auth` 가 undefined 인 채로 흘러 「없는 제공자」가 아니라 「설정이 덜 됨」
//    으로 답하게 되고(503), 실제로 없는 것을 있는데 고장 났다고 말하는 셈이 된다.
//    자기 속성만 본다.
// **초기 계정 개방에서 실제로 여는 제공자**(사용자 결정 · 2026-08-26). 구글 구현은 지우지 않고
// 목록 밖에 둔다 — 되살릴 때 여기 한 줄이다.
// ⚠️ **화면만 숨기면 실패다.** 버튼을 안 그려도 `/api/login/google`·가입 창구가 열려
//    있으면 주소를 아는 사람은 그대로 들어온다. 그래서 잠금을 `isProvider` **하나**에 둔다 —
//    화면이 보는 `/health` 의 `providers`(`readyProviders`)도, 라우트 셋도 전부 이 함수를 지난다.
//    막는 자리를 둘로 나누면 한쪽만 고치는 날 그 틈이 곧 열린 문이다.
export const ENABLED_PROVIDERS = ["kakao", "naver"];
const isProvider = (n) => typeof n === "string" && Object.prototype.hasOwnProperty.call(P, n)
  && ENABLED_PROVIDERS.includes(n);

// 앱 주소는 env.APP_ORIGIN 하나. 로컬 개발(localhost·LAN)은 **개발용 Worker 에서만** 연다.
//
// ⚠️ 이 함수는 CORS 와 상태 변경 요청의 출처 검사를 정한다. **로그인 복귀 주소는 여기서 안 정한다**
// (2026-12-23 · 묶음 5) — 그것은 늘 `APP_ORIGIN` 이다(`RETURN_MAPS`). 예전에는 둘을 다 정해서, 운영에서 LAN 을
// 열어 두면 `/login/kakao?return=http://192.168.1.9:8000` 로 로그인이 남의 서버로 돌아갔다.
// 로컬에서 로그인까지 보려면 개발 Worker 의 `APP_ORIGIN` 을 그 화면 주소(`http://localhost:<포트>`)로 둔다.
// 켜려면 개발 Worker 에만 `wrangler secret put DEV_ORIGINS`(=1). **wrangler.jsonc 에 적지 않는다** —
// 비어 있으면 앱 주소 하나만 허용한다(기본값이 안전한 쪽).
// **앱 주소의 단일 원본.** 값이 origin 인지 여기서 한 번만 검증하고, 복귀 주소·CORS·
// Turnstile 호스트·WAF 호스트가 전부 이 결과를 쓴다.
//
// ⚠️ 예전에는 네이버 복귀 주소만 별도 변수 `APP_URL` 에서 왔고, 그 이름은
//    `loginPossible()` 의 계약에 **없었다**(2026-08-25 · 위협 67 · 재현 T83). 그래서
//    `APP_URL` 만 빠진 배포에서 `loginPossible` 이 참인 채로 네이버에
//    `redirect_uri=undefined` 가 나갔다 — readiness 는 초록인데 로그인은 제공자 화면에서
//    깨진다. 같은 사실을 두 벌로 저장하면 언제나 한쪽이 먼저 낡는다.
//
// **origin 만 받는다**: https 이고 path·query·fragment 가 없어야 한다. 끝 슬래시도 거부다 —
// 통과시키면 `allowed()` 의 문자열 비교(`origin === env.APP_ORIGIN`)가 브라우저가 보내는
// Origin 헤더와 영영 안 맞아 CORS 가 조용히 죽는다.
// ⚠️ **로컬 개발만 `http://localhost`·`http://127.0.0.1` 을 허용한다.** 이 저장소의 브라우저
//    검증 수단(`scripts/sim-server.mjs`)이 http 로 뜨기 때문이고, 그 예외가 없으면 화면을
//    실제로 열어 보는 길이 사라진다 — 「검증할 수 없으니 검증했다고 치자」가 가장 나쁜 결과다.
//    ⛔ **LAN 주소(`192.168.*`)는 여기에 없다.** CORS 쪽 `allowed()` 는 `DEV_ORIGINS` 를 켜면
//       LAN 을 열지만, 그것은 **어느 Origin 을 받아 주나**이고 이 함수는 **우리가 어디로
//       되돌려 보내나**다 — 후자를 LAN 으로 열면 로그인 복귀 주소가 남의 기기가 될 수 있다.
const DEV_HOST = /^http:\/\/(?:localhost|127\.0\.0\.1):\d+$/;
export const appOrigin = (env) => {
  const raw = env && env.APP_ORIGIN;
  if (typeof raw !== "string" || !raw) return null;
  let u;
  try { u = new URL(raw); } catch { return null; }
  if (u.protocol !== "https:" && !DEV_HOST.test(raw)) return null;
  return u.origin === raw ? u.origin : null;
};

const allowed = (env, origin) =>
  origin === env.APP_ORIGIN ||
  (env.DEV_ORIGINS === "1" && /^http:\/\/(localhost|127\.0\.0\.1|192\.168\.\d+\.\d+):\d+$/.test(origin || ""));

// 모든 API 응답에 붙는다. `_headers` 는 **정적 자산에만** 걸려서 여기까지 오지 않는다 —
// Pages Functions 응답 헤더는 이 파일이 직접 붙여야 한다.
//   Cache-Control: 개인 단어장이 브라우저·중간 캐시에 남으면 한 기기를 두 사람이 쓸 때
//                  앞사람 응답이 뒷사람에게 뜬다(SW 는 이미 /api 를 안 캐시한다 — 그 두 번째 자물쇠).
//   Vary: Origin — CORS 헤더가 Origin 마다 달라지므로, 없으면 캐시가 다른 Origin 에 재사용한다.
const SEC = { "Cache-Control": "private, no-store", "Vary": "Origin", "X-Content-Type-Options": "nosniff" };

// 로그 한 줄에 **남이 쓴 문자열**을 그대로 싣지 않는다. 제어문자를 지우는 이유는 개행 하나로
// 로그가 여러 줄로 갈리고, 뒤 줄이 우리가 찍은 줄인 척할 수 있기 때문이다(로그 위조).
// 길이도 우리가 정한다 — 안 정하면 남의 서버가 우리 로그 한 줄의 크기를 정한다.
const logSafe = (v, max = 80) => String(v ?? "").replace(/[\u0000-\u001f\u007f]+/g, " ").slice(0, max);

const cors = (env, req) => {
  const o = req.headers.get("Origin");
  return allowed(env, o)
    ? { ...SEC, "Access-Control-Allow-Origin": o, "Access-Control-Allow-Headers": "Authorization,Content-Type,X-Shh-Build,X-Shh-Guest,X-Shh-App", "Access-Control-Allow-Methods": "GET,POST,PUT,DELETE,OPTIONS" }
    : { ...SEC };
};

// ⚠️ **인코딩을 반드시 선언한다**(2026-09-01). `application/json` 만 적으면 본문을 화면에
//    그리는 브라우저가 지역 기본 인코딩으로 디코딩해 **한국어가 깨진다** — iOS Safari 에서
//    라이브의 `/api/login/naver` 응답이 실제로 그렇게 나왔다. 값의 원본은 이 한 자리다.
//
// ── 실패 답의 기계용 이름표 (2026-12-11 · PWA-4 묶음 3 · 설계서 §6-3 · 규칙 [R-ERR-1]) ──
// 실패 답은 `{ error, code }` 다. 한국어 문장(`error`)은 웹 화면이 그대로 보여 주고, 앱은
// `code` 만 보고 판단한다 — 문장을 보고 판단하면 글자를 고치는 순간 깨진다.
// 이름표는 **문장에서 정한다**: 설계 표가 문장과 이름표를 한 줄에 짝지어 두었고, 실패 답은
// 전부 `json()` 을 지나므로 여기 한 자리에서 붙이면 빠지는 자리가 없다. 자리마다 따로 적으면
// 쉰 군데 넘게 손으로 붙여야 하고 하나만 빠져도 모른다.
// ⚠️ **같은 문장인데 뜻이 다른 자리**는 그 자리에서 `code` 를 직접 적는다 — 직접 적은 값이 이긴다
//    (예: 콜백의 정지 답은 재개 쪽지를 함께 심으므로 `suspended_resume` 이다 · 설계서 §6-3 ㅁ).
// ⚠️ 여기 없는 문장을 새로 내면 `code` 가 빠진 채 나간다 — `test-compat` 이 소스에서 실패 답을
//    전부 뽑아 이 표와 대조하므로 그 자리에서 실패한다. 이름표 값은 설계 표에 있는 것만 쓴다.
export const ERROR_CODES = Object.freeze({
  "잠시 뒤에 다시 시도해 주세요": "rate_limited",
  "계정 기능이 아직 열리지 않았어요": "account_disabled",
  "앱이 오래된 판이에요. 새로고침하거나 앱을 다시 열어 주세요": "client_outdated",
  "앱이 오래된 판이에요. 새로고침한 뒤 다시 시도해 주세요": "client_outdated",
  "이 주소에서는 계정 기능을 쓸 수 없어요": "origin_not_allowed",
  "로그인이 필요해요": "auth_required",
  "잠시 점검 중이에요": "maintenance",
  "잠시 점검 중이에요. 조금 뒤에 다시 시도해 주세요": "maintenance_retry",
  "잠시 점검 중이에요. 조금 뒤에 다시 열어주세요": "maintenance_read",
  "운영자가 이용을 멈춘 계정이에요. 개인정보처리방침에 있는 주소로 문의해 주세요": "account_blocked",
  "처리정지 중인 계정이에요": "suspended",
  "처리정지 중인 계정이에요. 다시 시작하시려면 로그인해 주세요": "suspended_resume",
  "잠시 문제가 생겼어요": "internal",
  "안 되는 요청이에요": "bad_request",
  "허용되지 않은 요청이에요": "forbidden",
  "허용되지 않은 주소예요": "origin_forbidden",
  "그런 로그인 방식이 없어요": "provider_unknown",
  "회원가입이 아직 준비되지 않았어요": "signup_disabled",
  "필수 항목을 확인해 주세요": "policy_missing",
  "약관이 새로 바뀌었어요. 앱을 새로고침해 주세요": "policy_changed_refresh",
  "약관이 새로 바뀌었어요. 다시 가입해 주세요": "policy_changed_signup",
  "사람 확인이 필요해요. 다시 시도해 주세요": "human_check_required",
  "사람 확인이 필요해요. 다시 가입해 주세요.": "human_check_required_signup",
  // 회사가 거절한 것과 답하지 않은 것을 가른다([R-HUM-1] ④ · `login_failed` / `login_retry` 와 같은 나눔).
  "사람 확인을 잠시 사용할 수 없어요. 잠시 뒤 다시 시도해 주세요": "human_check_retry",
  "로그인 상태가 바뀌었어요. 다시 로그인해 주세요": "session_stale",
  "다른 계정으로 로그인돼 있어요. 앱을 새로고침해 주세요": "account_changed",
  "형식이 올바르지 않아요": "bad_format",
  "그 별명은 쓸 수 없어요. 다른 별명을 골라 주세요": "nickname_rejected",
  "다른 기기에서 먼저 저장했어요": "version_conflict",
  "지금은 계정을 지울 수 없어요. 잠시 뒤에 다시 시도해 주세요": "delete_unavailable",
  "계정을 지우지 못했어요. 다시 시도해 주세요": "delete_failed",
  // 탈퇴가 시작된 뒤에는 어디서 멈췄든 이 답이다([R-ERR-5]) — 503 이고 `Retry-After` 를 붙이지 않는다.
  "탈퇴가 아직 끝나지 않았어요": "delete_in_progress",
  "재개 요청이 만료됐어요. 다시 로그인해 주세요": "resume_expired",
  "지금은 재개할 수 없어요. 잠시 뒤에 다시 시도해 주세요": "resume_unavailable",
  "초대 링크가 만료됐거나 잘못됐어요": "invite_invalid",
  "자기 자신은 추가할 수 없어요": "self_not_allowed",
  "친구가 너무 많아요": "friend_limit",
  "잘못된 주소예요": "bad_path",
  "그 요청은 처리할 수 없어요": "not_actionable",
  "로그인 요청이 만료됐어요. 다시 눌러 주세요.": "login_state_expired",
  "이 기기에서 시작한 로그인이 아니에요. 앱에서 다시 로그인해 주세요.": "login_device_mismatch",
  "로그인이 아직 준비되지 않았어요": "login_disabled",
  "지금은 로그인할 수 없어요": "login_unavailable",
  "취소됐어요": "login_canceled",
  // 제공자가 정상 응답으로 거절하면 `login_failed`(400), 답을 못 받았으면 `login_retry`(502) 다([R-PROV-4] ③).
  "로그인에 실패했어요": "login_failed",
  "로그인 확인이 잠시 안 돼요. 잠시 뒤 다시 해 주세요": "login_retry",
  // 네이버는 웹 화면으로 돌아와 앱에 번호표를 넘길 길이 없다(결정29-나).
  "앱에서는 아직 네이버 로그인을 할 수 없어요. 다른 방법으로 로그인해 주세요": "app_provider_unavailable",
  // 번호표가 안 통하는 이유는 전부 이 한 답이다([R-ERR-6]). 진짜 이유는 우리 기록에만 남는다.
  "로그인이 완료되지 않았어요. 다시 로그인해 주세요": "ticket_invalid",
  "아직 가입하지 않으셨어요": "signup_required",
  // ⚠️ 문장은 옛 판이다 — 새 문장으로 바꾸는 것은 묶음 4 다([R-ERR-8] · 계획 §7).
  "이미 처리된 가입 요청이에요. 다시 시작해 주세요": "signup_state_used",
  "가입에 실패했어요": "signup_failed",
  // 가입 6(본인확인 창구). 원본은 설계서 §6-3 ㄴ · `idv_disabled` 는 §12-2 ㄴ.
  "본인확인이 아직 준비되지 않았어요": "idv_disabled",
  "본인확인이 끝나지 않았어요. 다시 시도해 주세요": "idv_failed",
  "본인확인을 너무 자주 시도하셨어요. 잠시 뒤에 다시 시도해 주세요": "idv_rate_limited",
  "이미 가입돼 있어요. 로그인해 주세요": "already_member",
  "만 14세 미만은 가입하실 수 없어요": "age_not_allowed",
});
export const withCode = (body) =>
  body && typeof body.error === "string" && body.code === undefined
    ? { ...body, code: ERROR_CODES[body.error] } : body;

const json = (env, req, body, status = 200, extra) =>
  new Response(JSON.stringify(withCode(body)), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", ...cors(env, req), ...extra } });

// 리다이렉트도 우리가 만든다. `Response.redirect` 는 헤더를 못 얹는데, 이 응답의 Location 에는
// **세션 토큰이 실려 있어서** no-store 가 가장 필요한 자리다.
// **친구 쪽의 「안 되는 요청」은 한 답이다** (2026-12-11 · PWA-4 묶음 3 · 설계서 §14-0 · [R-NA-1]).
// 친구가 아님 · 받은 요청이 아님은 전에 403 · 400 · 404 세 숫자로 갈려 나갔고, **그 차이 자체가
// 누출**이었다(상대와의 관계를 숫자로 엿볼 수 있다). 바깥으로는 문장 · 이름표 · 숫자 · 칸이
// 글자까지 같은 한 답만 나가고, 진짜 이유는 우리 기록에만 갈라 남긴다(명세 140 · 140a).
// ⛔ 다른 칸을 더 싣지 않는다 — 칸의 개수가 다르면 그것이 누출이다.
const notActionable = (env, req, why) => {
  console.log("[friends] not_actionable", why);
  return json(env, req, { error: "그 요청은 처리할 수 없어요" }, 404);
};

const redir = (url) => new Response(null, { status: 302, headers: { Location: url, ...SEC } });

const creds = (env, provider) => ({
  id: env[provider.toUpperCase() + "_ID"],
  secret: env[provider.toUpperCase() + "_SECRET"],
});

// ── 서명·토큰·본문 ───────────────────────────────────────────────────────
const ENC = new TextEncoder();
const b64u = (bytes) => btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const unb64u = (s) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));

// ⚠️ **STATE_KEY 가 없으면 던진다.**
// ⚠️ **정정(2026-08-22):** 여기 있던 옛 주석은 「없으면 `ENC.encode(undefined)` 가 문자열
//    `"undefined"` 를 서명 키로 쓴다」고 적었는데 **사실이 아니다.** `TextEncoder.encode()` 의
//    인자 기본값은 빈 문자열이라 결과는 **길이 0 바이트**이고, `importKey` 가 거기서
//    `Zero-length key is not supported` 로 던진다(Node·workerd 둘 다 실측).
//    그러므로 이 줄은 **두 번째 자물쇠가 아니다** — 얻는 것은 「무엇이 없는지 이름이 적힌
//    오류」 하나다. 실제로 막는 것은 라우트 앞의 `loginPossible()`·`signupPossible()` 이고,
//    그 사실은 `scripts/test-signup.mjs` 의 T73 이 잰다.
async function sign(env, msg) {
  if (!env.STATE_KEY) throw new Error("STATE_KEY not configured");
  const k = await crypto.subtle.importKey("raw", ENC.encode(env.STATE_KEY), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return b64u(await crypto.subtle.sign("HMAC", k, ENC.encode(msg)));
}

// 비밀값 비교. **Cloudflare 공식 권고 그대로다** — 두 값을 각각 SHA-256 으로 바꾼 뒤
// 고정 길이 32바이트 요약을 **런타임의 `crypto.subtle.timingSafeEqual()`** 로 비교한다
// (Workers 문서 「Protect against timing attacks」).
//
// 왜 요약을 먼저 만드나: `timingSafeEqual` 은 **길이가 다르면 던진다**(workerd 실측:
// `TypeError: Input buffers must have the same byte length.`). 원문을 그대로 넣으면 길이가
// 다른 순간 예외가 되어 「길이가 맞았나」가 관측 가능한 신호로 새어 나온다. 요약은 언제나
// 32바이트라 그 갈래가 아예 없다 — 두 입력의 길이와 무관하게 **하는 일이 정확히 같다.**
//
// ⛔ **JS 반복문 XOR fallback 을 두지 않는다.** 2026-08-22 오전까지 이 자리는 요약을 만든 뒤
//    `charCodeAt`/`Uint8Array` 를 직접 XOR 했다. 그 이유로 적혀 있던 것은 「Node 의
//    `crypto.subtle` 에는 `timingSafeEqual` 이 없어서 테스트가 못 돈다」였는데, 그것은
//    **테스트 환경의 문제이지 운영 구현의 보안 수준을 낮출 근거가 아니다.**
//    지금은 반대로 한다 — 운영 코드는 런타임 API 하나만 부르고, Node 스위트가
//    `scripts/_workers-shim.mjs` 로 그 모양을 채운다(어댑터는 `scripts/` 에만 있고 배포되지
//    않는다 · `scripts/test-dist.mjs` 가 그것을 잰다). 그리고 **진짜 workerd 에서 도는지는
//    `scripts/test-workerd.mjs` 가 실제 프로세스를 띄워 확인한다.**
//
// ⚠️ **비동기다.** 부르는 쪽은 전부 `await` 한다 — 빠뜨리면 Promise 가 늘 truthy 라 검사가
//    통째로 무력해진다. `scripts/test-friends.mjs` 가 호출부를 전수로 잰다.
const sameSecret = async (a, b) => {
  if (typeof a !== "string" || typeof b !== "string" || !a || !b) return false;
  const [x, y] = await Promise.all([
    crypto.subtle.digest("SHA-256", ENC.encode(a)),
    crypto.subtle.digest("SHA-256", ENC.encode(b)),
  ]);
  return crypto.subtle.timingSafeEqual(x, y);
};

// ── 설정 점검 ────────────────────────────────────────────────────────────
// **값은 절대 내보내지 않는다.** 있나 없나만 본다. 이름도 그대로 쓰지 않는다 —
// 화면에 필요한 건 "어느 제공자로 로그인할 수 있나" 하나뿐이다.
// **쌍이 맞아야 제공자로 친다.** 전에는 id 만 봐서, secret 을 안 넣은 제공자의 버튼이 화면에
// 그려지고 사용자가 누르면 콜백에서 교환이 실패했다 — 배포자가 아니라 사용자가 먼저 알게 된다.
// 카카오만 예외다(위 optionalSecret 참조).
// **이 제공자로 왕복을 끝까지 돌 수 있나.** 규칙을 소유하는 함수는 이것 하나다.
//
// ⛔ 재현(2026-08-22, 고치기 전): `NAVER_ID` 만 있고 `NAVER_SECRET` 이 없는 배포에서
//    `/health` 는 제대로 `providers: []` 를 줬는데(아래 목록은 쌍을 봤다) **`/signup/start` 는
//    200 이었고 Turnstile 검증을 1회 호출한 뒤 네이버 OAuth 주소를 발급했다.**
//    `/login/naver` 도 302 로 제공자까지 보냈다. 구글도 같았다.
//    (당시 사실 — 그 가입 시작 창구는 조각 ③ 에서 지웠다. 같은 검사는 지금 사람 확인 창구 앞에 있다.)
//    시작 경로들이 `creds(env, p).id` **하나만** 보고 있었기 때문이다 — 즉 「쌍이 맞아야
//    제공자로 친다」는 규칙이 **화면에만** 있고 실제 문에는 없었다. 사용자는 제공자 화면까지
//    갔다가 토큰 교환에서 실패하고, 우리는 그 왕복만큼 외부 호출과 리미터를 태운다.
//
// ⚠️ **카카오만 secret 이 선택이다**(콘솔에서 client_secret 을 꺼둘 수 있다 · 기존 정책).
//    그 예외는 여기 한 줄로만 산다 — 여러 곳에 적으면 한 곳만 고치는 날 갈라진다.
// ⚠️ 모르는 제공자 이름은 **거짓**이다. `isProvider` 가 자기 속성만 보므로 `__proto__` 같은
//    이름이 여기서 참이 되는 길이 없다.
export const providerPossible = (env, name) => {
  if (!isProvider(name)) return false;
  const { id, secret } = creds(env, name);
  return !!id && (!!secret || !!P[name].optionalSecret);
};

const readyProviders = (env) => Object.keys(P).filter((n) => providerPossible(env, n));

// ── 로그인·가입을 **끝까지** 할 수 있나 (2026-08-22 · 부분 시크릿) ────────
//
// ⛔ 재현: `SESSION_ENVELOPE_KEY` 만 빠진 배포에서 `signupReady` 가 **참**이었고, 가입이
//    그대로 진행돼 **users · policy_events · sessions 행이 생기고 제공자 호출 2회가 나갔다.**
//    그렇게 만든 세션은 다음 요청부터 전부 503 이라 그 계정은 **쓸 수 없는 계정**이다 —
//    되돌리려면 사람이 지워야 하고, 지우려면 `DELETION_KEY` 가 또 있어야 한다.
//    「일부만 있으면 일부만 된다」가 아니라 **일부만 있으면 시작하지 않는다.**
//
// ⚠️ **조건을 세 곳에 나눠 적지 않는다.** 화면(`/health`)·가입 창구(`/signup/human` · `/signup/idv`)·
//    콜백(`/cb`·`/exchange`)이 **같은 함수 하나**를 본다. 나눠 적으면 한 곳만 고치는 날
//    「버튼은 그려지는데 누르면 실패」 또는 그 반대가 생긴다.
// ⚠️ 값은 보지 않는다 — 있나 없나만.
//
//   loginPossible   기존 사용자가 로그인해서 **쓸 수 있는 세션**을 받을 수 있나.
//                   `SESSION_ENVELOPE_KEY` 가 여기 있는 이유: 없으면 `newSession()` 이 던져
//                   왕복 끝에서 500 이 나고, 어쩌다 토큰이 만들어져도 그 쿠키는 다음 요청의
//                   envelope 검사에서 거부된다. 어느 쪽이든 **쓸 수 없는 계정**이 남는다.
//   signupPossible  거기에 더해 **가입을 기록하고 나중에 지울 수 있나.** `DELETION_KEY` 가
//                   여기 있는 이유: 지울 수 없는 계정을 새로 만들면 privacy.html 의 약속이
//                   만드는 순간 거짓이 된다.
export const loginPossible = (env) => !!(env.DB && env.LEDGER && appOrigin(env)
  && env.STATE_KEY && env.RL_KEY && env.SESSION_ENVELOPE_KEY && env.TOMBSTONE_KEY);   // 마지막 것은 로그인 코드의 지문
export const signupPossible = (env) => loginPossible(env)
  && !!(env.SIGNUP_STATE_KEY && env.DELETION_KEY
        && env.TURNSTILE_SECRET && env.TURNSTILE_SITE_KEY);

// ── 남용 방어 계약 v2 ────────────────────────────────────────────────────
// **리미터가 셀 수 있는 신원은 IP 하나뿐이고, IP 를 나누면 한도는 그대로 곱해진다.**
// 실측(T67-c): 서로 다른 IP 100개가 한 번씩 보낸 익명 요청에 429 는 0건이고 ledger 쓰기는
// 300건이다. D1 무료 한도는 하루 쓰기 10만 행이고, 바닥나면 **정상 사용자의 저장이 먼저 죽는다.**
//
// 분산 요청을 끊는 것은 **엣지의 일**이다(WAF 레이트리밋 · Turnstile). 그래서 코드가 강제하는
// 것은 하나다 — **막지 못하는 채로 열지 않는다.**
//
// ⛔ **8판은 「`env.RL` 이 truthy 면 방어 있음」이었다. 2026-08-22 에 그 판정을 철회했다** —
//    문자열도, 빈 객체도, `limit()` 이 던지는 객체도 전부 `abuseReady:true` 였고 그 상태에서
//    익명 요청이 진행돼 ledger 쓰기를 냈다(위협 52). **「있다」는 방어의 증거가 아니다.**
//    또한 WAF·Turnstile 을 실제로 붙여도 `env.RL` 은 생기지 않아, runbook 이 제시한 선택지
//    A·C 는 **코드에서 문을 열 수 없었다**(위협 55).
//
//   waf        `EDGE_GUARD="waf"` + `APP_ORIGIN` 이 커스텀 도메인. **호스트 잠금**과 짝이다
//   ratelimit  `EDGE_GUARD="ratelimit"` + **부를 수 있는** `RL.limit`
//   dev        `DEV_RATE_LIMIT` — 로컬 전용. 라우트는 열리지만 **ready 는 절대 참이 아니다**
//   none       그 밖의 전부(모르는 선언 포함) — 계정 라우트는 **어느 DB 도 만지기 전에** 503
//
// ⚠️ `DEV_RATE_LIMIT` 을 배포 가능한 설정 파일에 넣지 않는다(`scripts/test-config.mjs` 가 막는다).

// WAF 규칙을 걸 수 있는 호스트인가. `*.pages.dev` 는 **Cloudflare 소유 존**이라 우리가 규칙을
// 못 건다 — 그 호스트로 온 요청은 어떤 WAF 설정도 지나지 않는다. 그래서 그 조합에서는
// 「WAF 를 붙였다」가 성립할 수 없고, 선언을 받아 주면 안 되는 자리다.
// ⚠️ **여기만 `appOrigin()` 을 안 쓴다.** 이 규칙은 `functions/_middleware.js` 에 **한 벌 더**
//    있고(Pages 가 정적 요청에 Worker 를 안 태운다), 두 벌이 글자까지 같아야
//    `scripts/test-dist.mjs` 가 어긋남을 잡는다. 검증을 여기만 강화하면 그 대조가 깨지고,
//    양쪽에 검증기를 복제하면 이번엔 검증기가 두 벌이 된다. 이 자리는 그래도 안전하다 —
//    `APP_ORIGIN` 이 origin 이 아니면 `loginPossible()` 이 이미 거짓이라 계정 라우트가 닫힌다.
export const wafHost = (env) => {
  try {
    const h = new URL(env.APP_ORIGIN).host;
    return h.endsWith(".pages.dev") ? null : h;
  } catch { return null; }
};

// **동기 검사만 한다.** 요청 경로에서 매번 도는 자리라 외부 호출을 넣지 않는다 —
// 바인딩이 실제로 답하는지는 리미터 사전 거름이 그 자리에서 확인하고(`edgeVerdict`),
// 운영자에게는 `/ready` 가 **직접 불러 본 결과**로 답한다(`abuseProbe`).
export const guardMode = (env) => {
  const d = env.EDGE_GUARD;
  if (d === "waf") return wafHost(env) ? "waf" : "none";
  if (d === "ratelimit") return typeof env.RL?.limit === "function" ? "ratelimit" : "none";
  if (d) return "none";                     // 모르는 선언 — 기본값이 안전한 쪽
  return env.DEV_RATE_LIMIT ? "dev" : "none";
};

// 계정 라우트를 열 수 있는 모드인가. `dev` 는 **열지만 ready 가 아니다.**
const guardOpens = (m) => m !== "none";

// 바인딩이 **있다**와 **부르면 답한다**는 다른 말이다 — 이 구분이 없어서 던지는 `limit()` 이
// 8판 내내 정상으로 보였다(위협 52). 우리 DB 는 안 만진다. 엣지 호출 하나다.
const bindingUsable = async (env) => {
  try {
    const r = await env.RL.limit({ key: "probe" });
    return typeof (r && r.success) === "boolean";
  } catch { return false; }
};

// **계정 라우트가 실제로 열리나.** `waf` 는 런타임이 증명할 수 없으므로 선언 기반이고,
// 그 사실은 설계서 §12-3-2 와 runbook §13-2 의 외부 점검이 진다.
async function guardWorks(env) {
  const m = guardMode(env);
  if (m === "none") return false;
  return m === "ratelimit" ? await bindingUsable(env) : true;   // waf · dev
}

const health = async (env) => {
  // ⚠️ **ledger 바인딩이 없으면 제공자를 하나도 알려주지 않는다.** 그 상태에서는 로그인 콜백이
  //    게이트에서 503 이라(`unbound`), 버튼을 그려 봐야 누르면 실패한다. 화면이 이 목록만 보고
  //    버튼을 그리므로(js/auth.js), 여기서 비우는 것이 「안전하지 않은 부분 구성에서는 버튼이
  //    안 나온다」의 유일한 자리다. 되는 척하지 않는다.
  const ledgerBound = !!env.LEDGER;
  // ⚠️ **남용 방어가 없으면 제공자도 비운다.** 그 상태에서는 로그인 콜백이 게이트 앞에서
  //    503 이라(위 abuseGuard), 버튼을 그려 봐야 누르면 실패한다 — ledger 미바인딩과 같은 판단이다.
  const guard = guardMode(env);
  const works = await guardWorks(env);
  // ⚠️ **로그인을 끝까지 할 수 없는 배포도 버튼을 안 그린다**(부분 시크릿). 전에는 여기서
  //    세션 서명 키를 안 봐서, 눌러서 제공자까지 갔다가 **쓸 수 없는 세션**을 받아 왔다.
  const providers = (ledgerBound && works && loginPossible(env)) ? readyProviders(env) : [];
  // DB 바인딩이 없으면 로그인도 단어장도 못 한다 — ready 가 아니다.
  // ⚠️ KV 는 더 이상 안 본다. 바인딩은 **롤백용으로 남겨 두지만** 새 코드는 쓰지 않는다.
  // ⚠️ RL_KEY 도 **있어야 하는 값**이다. 없으면 리미터가 세지 않는데(rlBucket 참조),
  //    그건 화면 어디에도 안 보이는 종류의 결함이라 여기서 말하지 않으면 아무도 모른다.
  //    계정 기능을 여는 날 시크릿을 빠뜨리면 /ready 가 503 으로 먼저 알려준다.
  // ⚠️ **가입 전용 키 둘도 여기 있다**(2026-08-18). 없으면 가입 창구가 503 이라
  //    로그인은 되는데 **가입만 조용히 막히는** 상태가 된다 — 화면 어디에도 안 보이는 결함이라
  //    여기서 말하지 않으면 아무도 모른다. `DELETION_KEY` 도 같다(없으면 계정 삭제가 503).
  // ⚠️ **`SESSION_ENVELOPE_KEY` 도 필수다**(2026-08-22 · 결정 4). 없으면 세션 서명을 만들 수도
  //    확인할 수도 없어 계정 라우트가 전부 503 이다 — 화면 어디에도 안 보이는 종류의 결함이다.
  const keys = !!(env.STATE_KEY && env.RL_KEY && env.SIGNUP_STATE_KEY && env.TOMBSTONE_KEY
                  && env.DELETION_KEY && env.SESSION_ENVELOPE_KEY);
  // ⚠️ **`dev` 는 ready 가 아니다.** 로컬에서 라우트를 열어 두는 스위치일 뿐이라, 그것으로
  //    `ready:true` 를 내면 「테스트가 통과하니 배포해도 된다」가 된다.
  // ⚠️ **바인딩을 실제로 불러 본 결과가 들어 있다**(2026-08-22 · 위협 52). 화면이 이 응답만
  //    보고 버튼을 그리므로(js/auth.js), 여기서 확인하지 않으면 **눌러도 503 인 버튼**이
  //    그려진다. ⚠️ `dev` 는 라우트를 열지만 **ready 는 아니다** — 그것으로 참을 내면
  //    「테스트가 통과하니 배포해도 된다」가 된다.
  const abuseReady = works && (guard === "waf" || guard === "ratelimit");
  return { ok: true,
           ready: !!(keys && appOrigin(env) && env.DB && ledgerBound && abuseReady && providers.length),
           providers, ledgerBound, abuseReady,
           // ⚠️ `TURNSTILE_SECRET` 과 site key 도 가입의 전제다(2026-08-22 · 결정 3).
           //    비밀값은 **있나 없나**만, site key 는 **화면이 위젯을 그리는 데 필요**하므로
           //    값 그대로 나간다 — 공개 값이다(브라우저에 박히도록 설계된 값).
           // ⚠️ **가입 창구들이 보는 것과 같은 함수다.** 나눠 적으면 갈라진다.
           signupReady: signupPossible(env) && providers.length > 0,
           // 가입 4 첫 쪽지 입구가 열릴 수 있나(2026-12-16 · 조각 ③ · 결정22-다). 쪽지 상한 · 쪽지 열쇠 · 제공자 열쇠의
           //    **모양**까지 본다 — 비밀값을 잘못 넣어도 로그인은 그대로 되므로, 입구를 여는 날 여기 말고는 드러날 곳이 없다.
           //    ⛔ `ready` 에는 안 섞는다 — 입구는 지금 일부러 잠겨 있어 늘 거짓이고, 섞으면 앱 전체가 준비 안 됨이 된다.
           signupEntrance: gate4Open(env),
           // 이 배포의 빌드 식별자. 화면이 **자기 것과 대조해** 세대가 섞였는지 본다
           // (2026-08-26). 값은 `scripts/build.mjs` 가 선캐시 자산 전체의 해시로 만든다 —
           // 사람이 두 곳에 같은 값을 적는 방식이 아니다. 비밀이 아니고, 이미 서비스워커
           // 캐시 이름으로 브라우저에 그대로 들어 있다.
           build: BUILD_ID,
           turnstileSiteKey: env.TURNSTILE_SITE_KEY || null };
};

// /ready 전용. 바인딩이 **있다**와 DB 가 **답한다**는 다른 말이다 — 잘못된 database_id 로 배포하면
// 바인딩은 멀쩡히 있고 첫 질의에서만 터진다. 그 실패를 사용자의 로그인이 아니라 여기서 낸다.
// ⚠️ 오류 내용을 밖으로 내지 않는다. D1 오류 문자열에는 테이블·컬럼 이름이 섞여 나온다.
// ⚠️ 예전엔 `SELECT 1` 만 던졌다. 그건 "DB 가 살아 있나"만 답하고 **"이 코드가 쓰는 스키마가
//    거기 있나"** 는 답하지 않는다 — 원격에 이전이 안 걸린 배포는 SELECT 1 을 멀쩡히 통과하고
//    사용자의 첫 친구 요청에서 500 을 낸다. 그래서 코드가 실제로 만지는 테이블과 **컬럼까지**
//    건드려 본다(pair_key 를 조건에 넣은 이유가 그것이다: 0002·0003 이 걸렸는지 여기서 드러난다).
//    COUNT 는 작은 테이블이라 값싸고, readiness 는 자주 부르는 자리가 아니다.
// ⚠️ **`rate_limits` 는 2026-08-20 에 이 목록에서 빠졌다.** 카운터가 ledger 로 갔고 이 코드는
//    주 D1 의 같은 이름 표를 더 이상 만지지 않는다(위협 49). 안 쓰는 표를 readiness 조건으로
//    두면 「지워도 되는 표」 하나가 사이트를 503 으로 만든다. ledger 쪽은 `ledgerAnswers()` 가 본다.
const dbAnswers = async (env) => {
  if (!env.DB) return false;
  try {
    const r = await env.DB.prepare(
      `SELECT (SELECT COUNT(*) FROM users) + (SELECT COUNT(leaving_at) FROM users) + (SELECT COUNT(*) FROM sessions)
            + (SELECT COUNT(*) FROM books) + (SELECT COUNT(*) FROM invite_codes)
            + (SELECT COUNT(*) FROM friendships WHERE pair_key IS NOT NULL)
            + (SELECT COUNT(*) FROM policy_events WHERE document_version IS NOT NULL)
            + (SELECT COUNT(*) FROM consumed_signup_states WHERE kind IS NOT NULL) AS n`).first();
    return typeof r?.n === "number";
  } catch {
    return false;
  }
};

// state 는 KV 가 아니라 **서명한 문자열**이다. 담는 건 종전과 같다(어느 제공자로 시작했나 ·
// 돌아갈 주소 · 언제까지).
//
// ⚠️ **서명은 암호화가 아니다.** 우리 키로 서명하므로 남이 **만들** 수 없지만, 본문은 그냥
//    Base64URL 이라 **누구나 읽을 수 있다** — 이 문자열은 제공자 URL·브라우저 기록·접근 로그를
//    평문으로 지나간다. 그래서 여기에는 **읽혀도 되는 것만** 싣는다. 지금 싣는 네 값은 전부
//    그렇다(제공자 이름·복귀 주소·만료·표 해시). 회원가입 화면이 생기면 약관 수락·연령 진술이
//    실려야 하는데 **그건 읽혀도 되는 값이 아니다** — 그때는 서명이 아니라 암호화(AEAD)와
//    전용 키가 필요하다(docs/STAGE3_SIGNUP_SECURITY_DESIGN.md §5-4).
//
// ⚠️ **1회용 보장이 없다.** 같은 state 를 두 번 낼 수 있다.
//    예전 주석은 "code 가 1회용이라 두 번째 교환은 제공자가 거부하므로 손해가 없다"고 적었는데
//    **그 결론은 좁다.** 지금 이 코드에서 순차 재사용을 실제로 막는 것은 code 가 아니라
//    아래 `clearTxn()` 이다(`:766`·`:809` — 성공하면 표를 지우므로 다음 번 `bound()` 가 거짓).
//    남는 길은 둘이다: ① 표가 지워지기 전에 **동시에** 도착한 두 요청 ② Set-Cookie 의 삭제를
//    무시하는 비표준 클라이언트. 지금 state 에는 읽혀도 되는 값만 있고 세션은 제 계정으로만
//    생기므로 그 둘을 **감수한다.** 가입 정보가 실리는 순간 감수할 수 없게 된다 —
//    한 번의 수락이 두 계정의 증거가 되기 때문이다(같은 문서 §4-B·§5-3).
//
// nonce 는 **브라우저가 만들어 준 값**이다. 돌아올 때 그대로 돌려줘서, 이 브라우저가 실제로
// 시작한 로그인인지 앱이 확인하게 한다. 다만 **그건 앱의 사후 확인일 뿐이다** —
// 서버 쪽 결속은 아래 txn 이 한다(「로그인 왕복 표」 참조).
//
// txn 은 **서버가 만들어 그 브라우저에만 심어 둔 값의 해시**다. state 에는 해시만 싣는다:
// state 는 주소에 실려 남에게 보일 수 있으므로 원본을 실으면 표를 베낄 수 있게 된다.
// build 는 **이 왕복을 시작한 화면의 세대**다(2026-08-27 · 위협 80). 콜백은 최상위 이동이라
// 헤더도 쿼리도 우리가 붙일 수 없어서, 계약을 서명 안으로 들고 간다. 읽혀도 되는 값이다 —
// 같은 값이 `/api/health` 와 선캐시된 `js/build.js` 에 공개돼 있다.
// ⛔ **인증 값이 아니다.** 흉내낼 수 있고, 흉내내도 인증·CSRF·readiness 는 그대로 막는다.
// g 는 **기기가 만든 짝 열쇠의 요약**이다(결정15-가 · 조각 ③). 원문은 기기에만 있고, 서버는 가입 관문에서
// 원문을 처음 본다. 요약이라 읽혀도 되는 값이고, 없으면 빈 값 — 로그인은 그대로 되고 첫 쪽지만 안 나간다.
//
// **손님 종류와 지도 판 번호**(PWA-4 묶음 5 ⑤-1 · 설계서 [R-APP-7]). 돌아갈 주소는 표에 싣지 않는다 —
// `RETURN_MAPS` 의 그 판이 계산한다. 그래서 인가 때와 콜백 때의 주소가 글자까지 같다.
//   guest  web · app. 여기 적힌 값만 믿는다 — 주소의 힌트나 들어온 문으로 짐작하지 않는다
//   map    표를 만들 때 본 지도 판. 배포가 새 판을 올려도 이 표는 옛 판으로 계산한다
//   vh     앱이 이번 로그인에서 새로 만든 검증자의 요약(앱 손님만). 원문은 앱에만 있다
// ⛔ **시작한 화면의 주소도 싣지 않는다**(2026-12-23 회의 16). 개발용 Worker 는 `APP_ORIGIN` 을 자기 화면
//    주소로 둔다 — 지도가 그 값 하나로 계산하므로 개발만의 예외가 표에 생기지 않는다.
// 모르는 손님 종류 · 모르는 지도 판은 **못 읽은 표**다 — 웹으로 짐작해 채우지 않는다.
export const makeState = async (env, { provider, nonce = "", txn = "", b = BUILD_ID, g = "",
                                       guest = "web", map = returnMapNow(), vh = "" }) => {
  const body = b64u(ENC.encode(JSON.stringify(
    [provider, Date.now() + 600e3, nonce, txn, b, g, guest, map, vh])));
  return body + "." + (await sign(env, body));
};

async function takeState(env, state) {
  if (!state || !env.STATE_KEY) return null;   // 키가 없으면 **아무 state 도 유효하지 않다**
  const i = state.lastIndexOf(".");
  if (i < 0) return null;
  const body = state.slice(0, i);
  if (!(await sameSecret(await sign(env, body), state.slice(i + 1)))) return null;
  let p;
  try { p = JSON.parse(new TextDecoder().decode(unb64u(body))); } catch { return null; }
  const [provider, exp, nonce, txn, b, g, guest, map, vh] = p;
  if (!(Date.now() < exp)) return null;
  if ((guest !== "web" && guest !== "app") || !Object.hasOwn(RETURN_MAPS, map)) return null;
  // 검증자 요약 없는 앱 표는 번호표를 묶을 데가 없다 — 못 읽은 표로 끝낸다.
  if (guest === "app" && !GUEST_HASH_RE.test(vh)) return null;
  return { provider, nonce: nonce || "", txn: txn || "", b: b || "",
           g: typeof g === "string" && GUEST_HASH_RE.test(g) ? g : "", guest, map, vh: vh || "" };
}

// ── 정책 문서와 가입 기록 ────────────────────────────────────────────────
// **개수를 하드코딩하지 않는다.** 집합 하나가 원본이고 나머지는 전부 이 집합을 순회한다 —
// 숫자를 여러 곳에 적어 두면 항목이 늘어난 날 테스트가 통과하면서 하나를 빠뜨린다.
//
// ⚠️ `privacy` 가 `accepted` 가 아니라 **`presented`** 인 이유: 처리 근거를 「개인정보 보호법」
//    제15조 제1항 제4호(계약의 이행)로 두기로 했으므로 **동의를 받지 않는다.** 받지 않은 동의를
//    받았다고 기록하면 그 기록 자체가 거짓이 된다. 같은 이유로 `xborder/accepted` 도 없다
//    (국외 처리위탁·보관은 제28조의8 제1항 제3호를 근거로 삼는다).
//    ⚠️ 이것은 프로젝트가 공식 자료를 보고 내린 **운영 결정**이지 외부 법률 검토 결과가 아니다.
export const requiredPolicyKinds = [
  ["terms", "accepted"],
  ["privacy", "presented"],
  ["age14", "attested"],
];
export const REQUIRED_POLICY_EVENTS = requiredPolicyKinds.length;

// 화면이 받아 갈 번들. **경로와 해시만** 준다 — 문서 내용은 정적 파일로 따로 받는다.
const policyBundle = () => ({ pv: POLICY_BUNDLE.pv, docs: POLICY_BUNDLE.docs });

// ── `SIGNUP_STATE_KEY` 로 잠그는 것 — 지금은 재개 티켓 하나다 (AES-256-GCM) ───────────
// (조각 ③ · 2026-12-16) 옛 가입 state 는 옛 가입 시작 창구와 함께 지웠다. 같은 열쇠 · 같은 형식을
// 재개 티켓(아래)이 쓴다. 가입 쪽지는 따로 `SIGNUP_NOTE_KEY` 로 잠근다(worker/note.js).
//
// 형식:  v1.<exp>.<b64u(nonce 12B)>.<b64u(암호문‖태그)>
//   ⚠️ **exp 를 헤더에 둔 것은 일부러다.** AAD 에 exp 를 넣으려면 복호화 **전에** 그 값을 알아야
//      하는데, 5판 설계는 exp 를 암호문 안에만 두면서 AAD 에도 넣으라고 적어 모순이었다.
//      exp 는 비밀이 아니므로 밖에 두고, **안쪽에도 같은 값을 넣어 대조**한다 —
//      헤더만 고치면 복호화가 실패하고(AAD 불일치), 둘이 다르면 우리가 거부한다.
const SIGNUP_STATE_MAX = 2048;     // URL 길이 한계와 로그 폭주를 함께 막는다

// 키는 **32바이트여야 한다.** base64 로 디코딩해 길이를 확인하고, 아니면 실패-닫힘이다.
// 짧은 키를 조용히 늘려 쓰면(패딩·해시 유도) 키 강도가 설정 실수에 좌우된다.
async function signupKey(env) {
  const raw = env.SIGNUP_STATE_KEY;
  if (typeof raw !== "string" || !raw) throw new Error("SIGNUP_STATE_KEY not configured");
  let bytes;
  try { bytes = unb64u(raw); } catch { throw new Error("SIGNUP_STATE_KEY not base64"); }
  if (bytes.length !== 32) throw new Error("SIGNUP_STATE_KEY must decode to 32 bytes");
  return await crypto.subtle.importKey("raw", bytes, { name: "AES-GCM" }, false, ["encrypt", "decrypt"]);
}

// ── 가입 state 1회 소비 표식 ─────────────────────────────────────────────
// 저장하는 값은 **전용 키 HMAC** 이다. 단순 SHA-256 이면 state 를 관찰할 수 있는 사람
// (제공자 접근 로그·브라우저 기록·프록시)이 그 값을 그대로 해시해 **DB 의 어느 행인지 지목**한다.
// 키를 모르면 그 계산 자체가 불가능하다.
// 키가 없으면 **가입을 처리하지 않는다.** 평문 해시로 되돌아가지 않는다.
export async function stateTombstone(env, state) {
  if (!env.TOMBSTONE_KEY) throw new Error("TOMBSTONE_KEY not configured");
  const k = await crypto.subtle.importKey("raw", ENC.encode(env.TOMBSTONE_KEY),
    { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return b64u(await crypto.subtle.sign("HMAC", k, ENC.encode(state)));
}
// 표식 열쇠 판의 원본은 `note.js` 다(순환 import 를 피한다) — 여기서는 그대로 다시 내보낸다.
export { TOMBSTONE_KEY_VERSION };

// ── 처리정지 재개 티켓 ───────────────────────────────────────────────────
// 정지된 계정으로 OAuth 인증이 성공했을 때 **세션 대신** 발급하는 값이다.
// 이것만으로는 아무것도 못 한다 — `POST /me/resume` 한 자리에서 1회 소비돼야 세션이 선다.
//
// 왜 세션을 바로 주지 않나: 「로그인했으니 재개」로 두면 **정지가 사실상 존재하지 않는다.**
// 정지한 사람이 습관적으로 로그인 버튼을 누르는 것만으로 처리가 다시 시작되고, 본인은 그
// 사실을 모른다. 재개는 **본인이 그 화면에서 명시적으로 고르는 행위**여야 한다.
//
// 왜 URL·localStorage 가 아니라 **쿠키**인가: 주소에 실으면 브라우저 기록·리퍼러·공유 링크에
// 남고, localStorage 에 두면 같은 기기의 다른 스크립트가 읽는다. HttpOnly 쿠키는 둘 다 아니다.
// 담긴 값은 어차피 AEAD 로 봉해져 있어 제공자 회원번호가 읽히지 않지만, **티켓 자체가 비밀**이다.
//
// ⚠️ **키는 `SIGNUP_STATE_KEY` 를 쓰되 AAD 로 갈라 둔다.** 가입 state 를 재개 티켓으로,
//    재개 티켓을 가입 state 로 쓰는 것은 AAD 가 달라 복호화 단계에서 실패한다 —
//    즉 두 값은 **암호학적으로 서로 다른 종류**다. 키를 새로 만들지 않은 이유: 둘 다 10분짜리
//    1회용 OAuth 왕복 봉투라 수명·파급이 같고, 키를 돌리면 어차피 둘 다 무효가 되며 그때
//    사용자가 잃는 것은 **다시 누르는 수고**뿐이다(저장된 데이터는 관여하지 않는다).
//    ⛔ 세션 서명(`SESSION_ENVELOPE_KEY`)·표식(`TOMBSTONE_KEY`)과는 **겸용하지 않는다** —
//       그 둘은 수명도 파급도 다르다(하나를 돌리면 모든 세션이 끊기거나 표식이 어긋난다).
const RESUME_V = "v1";
const RESUME_TTL = 600e3;
const RESUME_COOKIE = "shh_rz";
const resumeAad = (env, provider, exp) =>
  ENC.encode(`${RESUME_V}|resume|${provider}|${env.APP_ORIGIN}|${exp}`);

// `gen` — 티켓을 낼 때의 세대. 그 뒤에 다시 정지되거나 탈퇴가 시작되면 세대가 달라 안 통한다([R-RES-1]).
export async function makeResumeTicket(env, uid, provider, subject, gen, now = Date.now()) {
  const exp = now + RESUME_TTL;
  const nonce = crypto.getRandomValues(new Uint8Array(12));
  const plain = ENC.encode(JSON.stringify({ uid, provider, subject, gen, exp }));
  const ct = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv: nonce, additionalData: resumeAad(env, provider, exp) },
    await signupKey(env), plain);
  return `${RESUME_V}.${exp}.${b64u(nonce)}.${b64u(ct)}`;
}

// 실패 사유를 가려서 알려주지 않는다(만료·위조·제공자 불일치가 전부 `null` 이다).
export async function takeResumeTicket(env, ticket, now = Date.now()) {
  if (typeof ticket !== "string" || ticket.length > SIGNUP_STATE_MAX) return null;
  const parts = ticket.split(".");
  if (parts.length !== 4 || parts[0] !== RESUME_V) return null;
  const exp = Number(parts[1]);
  if (!Number.isSafeInteger(exp) || !(now < exp)) return null;
  // 제공자는 **암호문 밖에서 모른다** — AAD 에 들어 있으므로 후보를 하나씩 시도한다.
  // 후보는 **지금 열려 있는 제공자**뿐이다: 목록에서 빠진 제공자로는 재개도 못 한다
  //  (그 계정으로 다시 들어오는 길이 통째로 닫혀야 「비활성」이 참이다).
  for (const name of ENABLED_PROVIDERS) {
    try {
      const plain = await crypto.subtle.decrypt(
        { name: "AES-GCM", iv: unb64u(parts[2]), additionalData: resumeAad(env, name, exp) },
        await signupKey(env), unb64u(parts[3]));
      const p = JSON.parse(new TextDecoder().decode(plain));
      // **안쪽이 진실이다.** 헤더의 exp 와 다르거나 제공자가 어긋나면 그 자체가 이상 신호다.
      if (p.exp !== exp || p.provider !== name) return null;
      if (typeof p.uid !== "string" || typeof p.subject !== "string" || !p.uid || !p.subject
          || !Number.isSafeInteger(p.gen)) return null;
      return p;
    } catch { /* 다음 후보 */ }
  }
  return null;
}

// ── 세션 ─────────────────────────────────────────────────────────────────
// 토큰은 **완전한 무작위 32바이트**다. 예전엔 `<b64u(uid)>.<무작위>` 라 앞부분이 계정을 알려줬는데,
// 그건 KV 에서 "이 계정의 세션"을 훑으려고 붙인 것이었다. D1 에는 `sessions.user_id` 가 있으니
// 토큰이 계정을 말할 이유가 사라졌다.
//
// **원본을 저장하지 않는다.** DB 가 새도 남의 세션을 쓸 수 없어야 한다 — 저장하는 건 SHA-256 뿐이고
// 원본은 브라우저의 쿠키에만 있다.
// ⚠️ **절대 유효기간이다**(사용자 결정 · 2026-08-26). 180일이었다가 90일로 줄였다 —
// 세션은 「지운 뒤에도 남는 것」 중 사람이 가장 오래 들고 있는 값이고, 그 길이를 정하는 근거가
// 기술이 아니라 방침이기 때문이다. **`privacy.html` 이 같은 숫자를 적는다** —
// `scripts/test-policies.mjs` 가 이 상수를 읽어 방침 문장과 대조하므로 한쪽만 고치면 실패한다.
export const SESSION_DAYS = 90;
const sha256 = async (s) => b64u(await crypto.subtle.digest("SHA-256", ENC.encode(s)));
const mkToken = () => b64u(crypto.getRandomValues(new Uint8Array(32)));

// ── 세션 envelope (2026-08-22 · 사용자 결정 4 · 위협 54) ──────────────────
// **DB 를 만지지 않고** 「우리가 발급한 쿠키인가」를 판정한다. 왜 필요한가: 리미터도 임차증도
// 인증보다 **앞**에 있어야 하는데(위협 47·49), 그러면 쿠키 없는 요청·매번 다른 위조 쿠키도
// 요청마다 ledger 쓰기를 낸다 — 실측 IP 100개 × 1회에 429 0건 · ledger 쓰기 300건(T67-c).
// 서명을 CPU 로 먼저 보면 그 비용이 **0** 이 된다.
//
// ⚠️ **이것은 인증이 아니다.** 서명이 맞아도 그 세션이 살아 있는지는 모른다 — 로그아웃·탈퇴·
//    세대 무효화는 전부 D1 의 일이다. 그래서 통과한 뒤에도 `whoAmI()` 가 그대로 돈다.
//    envelope 는 「우리 것이 아닌 쿠키를 값싸게 버리는 문」이지 「누구인가」를 답하지 않는다.
// ⚠️ **전용 키다.** `STATE_KEY`·`RL_KEY`·`TOMBSTONE_KEY` 를 돌려 쓰지 않는다 — 겸용하면
//    하나를 교체할 때 다른 하나가 같이 무너진다.
// ⚠️ **키를 바꾸면 모든 세션이 로그아웃된다**(서명이 전부 안 맞는다). 절차는
//    `docs/OPS_RUNBOOK.md` §5 에 적는다.
//
// 모양: `<판>.<무작위>.<만료 초>.<서명>` — 서명은 앞의 셋을 이어 붙인 문자열의 HMAC 이다.
// 판이 있는 이유: 모양을 바꿔야 하는 날 **옛 모양을 조용히 통과시키지 않기 위해서**다.
export const SESSION_ENVELOPE_VERSION = "1";

// export 하는 이유: 테스트가 **제대로 서명된** 만료 토큰·모르는 판 토큰을 만들어야 하기
// 때문이다. 서명 규칙을 테스트에 베껴 적으면 그 순간 로직이 두 벌이 되고, 두 벌은 반드시
// 갈라진다. ⚠️ 이 함수는 키를 받지 않는다 — `env` 안의 값을 쓴다.
export const envelopeSign = async (env, msg) => {
  // ⚠️ **키가 없으면 던진다.** 위 `sign()` 과 같은 이유이고, 같은 한계도 그대로다 —
  //    없으면 `importKey` 가 어차피 길이 0 으로 던지므로 이 줄이 여는 문은 없다.
  //    얻는 것은 **이름이 적힌 오류** 하나다. 실제로 막는 것은 `loginPossible()` 이다.
  if (!env.SESSION_ENVELOPE_KEY) throw new Error("SESSION_ENVELOPE_KEY not configured");
  const k = await crypto.subtle.importKey("raw", ENC.encode(env.SESSION_ENVELOPE_KEY),
    { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return b64u(await crypto.subtle.sign("HMAC", k, ENC.encode(msg)));
};

// 새 세션 토큰. 만료를 **서명 안에** 넣는다 — 넣지 않으면 만료 판정에 DB 가 필요하고,
// 그러면 값싸게 버리려던 요청이 다시 DB 를 만진다.
export async function mkSessionToken(env, expMs, version = SESSION_ENVELOPE_VERSION) {
  const body = `${version}.${mkToken()}.${Math.floor(expMs / 1000)}`;
  return `${body}.${await envelopeSign(env, body)}`;
}

// **CPU 만 쓴다.** 여기서 거짓이면 어느 DB 도 만지지 않고 401 이다.
// 거절 사유를 밖으로 말하지 않는다 — 「서명이 틀렸다」와 「만료됐다」를 구분해 주면
// 위조를 시도하는 쪽에 진행 상황을 알려주는 셈이 된다.
export async function envelopeOk(env, token, now = Date.now()) {
  if (!env.SESSION_ENVELOPE_KEY || typeof token !== "string") return false;
  const parts = token.split(".");
  if (parts.length !== 4) return false;
  const [v, rand, exp, sig] = parts;
  if (v !== SESSION_ENVELOPE_VERSION) return false;      // 지원하지 않는 판
  if (!/^[A-Za-z0-9_-]{1,86}$/.test(rand)) return false;  // 모양이 아니면 서명도 볼 것 없다
  const e = Number(exp);
  if (!Number.isInteger(e) || e * 1000 <= now) return false;
  return await sameSecret(await envelopeSign(env, `${v}.${rand}.${exp}`), sig);
}

// 쿠키. **HttpOnly** 라 자바스크립트가 못 읽는다 — XSS 가 나도 세션을 통째로 훔쳐 가지 못한다.
//   Path=/api  : 정적 자산 요청에는 안 실린다(붙일 이유가 없다)
//   SameSite=Lax: 남의 사이트에서 우리에게 보내는 POST 에는 안 실린다(CSRF 의 절반)
//   Secure     : https 에서만. 로컬(http)에서 로그인이 안 되는 건 이미 그렇다(함정 57)
const COOKIE = "shh_s";
const ATTRS = "HttpOnly; Secure; SameSite=Lax; Path=/api";
const setCookie = (token) => `${COOKIE}=${token}; ${ATTRS}; Max-Age=${SESSION_DAYS * 86400}`;
// 재개 티켓 쿠키. 세션 쿠키와 **같은 속성**(HttpOnly·Secure·SameSite=Lax)이고 수명만 짧다.
const setResumeCookie = (t) => `${RESUME_COOKIE}=${t}; ${ATTRS}; Max-Age=${RESUME_TTL / 1000}`;
const clearResumeCookie = () => `${RESUME_COOKIE}=; ${ATTRS}; Max-Age=0`;
const clearCookie = () => `${COOKIE}=; ${ATTRS}; Max-Age=0`;
const readCookie = (req, name = COOKIE) => {
  const raw = req.headers.get("Cookie") || "";
  const m = raw.match(new RegExp("(?:^|;\\s*)" + name + "=([^;]*)"));
  return m ? m[1] : "";
};

// ── 로그인 왕복 표 (OAuth transaction) ───────────────────────────────────
// **state 서명은 "우리가 만든 state 인가"만 말한다.** 누가 그 주소를 들고 왔는지는 모른다.
// 그래서 예전에는 이런 공격이 성립했다: 공격자가 자기 로그인을 시작해 아직 안 쓴
// `?code=…&state=…` 를 손에 쥐고, 그 주소를 **이미 로그인해 있는 사람**에게 보낸다.
// 서버는 서명이 맞으니 code 를 교환하고 세션을 만들어 **피해자 브라우저에 공격자 계정 쿠키를 심는다.**
// 앱은 그 뒤에야 nonce 가 다른 걸 알아채는데 이미 늦었고, 다음 동기화에서 피해자의 단어장과
// 별명이 공격자 계정으로 올라갔다.
//
// 이제 로그인을 시작할 때 **그 브라우저에만** 무작위 표를 심고, state 에는 그 해시를 서명해 둔다.
// 콜백에서 둘이 맞지 않으면 **code 교환도 세션 생성도 하기 전에** 돌려보낸다.
// 공격자는 피해자 브라우저에 쿠키를 심을 수 없으므로 그런 링크를 만들 수 없다.
//
// ponytail: 표는 쿠키 한 칸이라 **마지막으로 시작한 로그인만 유효**하다. 탭을 여럿 열어
//   두 번 시작하면 먼저 시작한 쪽이 "다시 눌러 주세요"로 실패한다 — 지금보다 엄격해지는
//   방향이라 그대로 둔다. 탭마다 살리려면 DB 테이블이 필요한데(인증 없는 자리의 쓰기),
//   그건 2026-08-11 에 일부러 없앤 것이다.
const TXN = "shh_t";
const setTxn = (t) => `${TXN}=${t}; ${ATTRS}; Max-Age=600`;
const clearTxn = () => `${TXN}=; ${ATTRS}; Max-Age=0`;
// 웹 가입 쿠키([R-SEAL-10] ②). 세션 쿠키와 같은 속성 · Domain 없음 · 쪽지 수명(10분)보다 오래 안 산다.
// 이름은 세션(`shh_s`) · 거래(`shh_t`) · 재개(`shh_rz`) 쿠키와 겹치지 않는다.
const SIGNUP_COOKIE = "shh_g";
const setSignupCookie = (note) => `${SIGNUP_COOKIE}=${note}; ${ATTRS}; Max-Age=${NOTE_TTL / 1000}`;
const clearSignupCookie = () => `${SIGNUP_COOKIE}=; ${ATTRS}; Max-Age=0`;
// 표가 없거나 다르면 거짓. state 에 표가 안 실린 옛 왕복도 거짓이다(10분이면 다 만료된다).
const bound = async (env, req, st) => !!st.txn && (await sameSecret(st.txn, await sha256(readCookie(req, TXN))));

// 새 세션 한 줄. 발급 시점의 session_version 을 같이 박아 둔다 — 그 값이 users 와 달라지는 순간
// 이 세션은 죽는다(아래 killSessions).
// export 하는 이유: scripts/test-friends.mjs 가 로그인 왕복을 흉내내지 않고 **진짜 경로로**
// 세션을 만들기 위해서다. 토큰 해시를 테스트가 직접 계산하게 두면 그 순간 로직이 두 벌이 된다.
export class SessionRace extends Error {
  constructor() { super("session issuance lost the race"); this.name = "SessionRace"; }
}

// ── 맡아 둔 제공자 열쇠와 마지막 방문 날짜([R-PROV-1] · [R-PROV-2]) ─────────────────────────
// 비유: 손님이 올 때마다 맡긴 열쇠를 새것으로 바꿔 걸고 그 옆에 오늘 날짜를 적는다. 둘은 언제나 같이 적고 같이 지운다.
// ⚠️ **다음 표를 내는 묶음에만 싣는다.** 조건이 그 표의 발급 문장과 같아서, 표가 0행이면 이것도 0행이다.
//    정지 회원의 재개 티켓은 장부 밖의 쿠키라 묶을 문장이 없다 — 이 문장이 정확히 1행일 때만 티켓을 싣는다.
// ⛔ 잠글 열쇠(`PROVIDER_TOKEN_KEY`)가 없으면 아무것도 안 적는다. 날짜만 적으면 지울 까닭이 없는 날짜가 남는다.
const visitStmt = (env, uid, gen, key, now, suspended = false) => env.DB.prepare(
  `UPDATE users SET provider_token_enc = ?, provider_token_key_version = ?, last_login_at = ?
    WHERE id = ? AND suspended_at IS ${suspended ? "NOT " : ""}NULL AND leaving_at IS NULL
      AND session_version = COALESCE(?, session_version) AND {FENCE}`)
  .bind(key, key.split(".")[0], now, uid, gen);

// `providerKey` 는 로그인 콜백만 넘긴다 — 잠근 열쇠이고, 있으면 세션과 한 묶음으로 적는다.
export async function newSession(env, userId, expectedGen = null, providerKey = null) {
  const now = Date.now();
  const expires = now + SESSION_DAYS * 86400e3;
  // ⚠️ **서명 envelope 다**(2026-08-22 · 결정 4). 저장하는 것은 여전히 **토큰 전체의 SHA-256**
  //    이라 DB 가 새도 남의 세션을 쓸 수 없다. 만료는 envelope 와 `sessions.expires_at` 둘 다에
  //    있고, **DB 쪽이 최종 판정**이다(관리자가 행을 지우면 그 순간 끝나야 하므로).
  const token = await mkSessionToken(env, expires);
  // ⚠️ **자격 확인과 INSERT 가 같은 문장이다**(2026-08-27 · 위협 82). 예전에는 세대를 따로
  //    읽고 나서 조건 없이 INSERT 했다 — 그 사이에 정지·로그아웃이 끼어들 수 있고, 그 창은
  //    **제공자 서버 왕복 2회만큼 넓다.** 재현(F12·F14·F15): 정지가 완주한 뒤에도 콜백이
  //    세션 행을 만들었고, 사용자가 스스로 재개하는 순간 그 토큰이 살아났다.
  //    `session_version` 도 **행에서 읽어 그 자리에 박는다** — 밖에서 읽은 값을 다시 쓰면
  //    검사와 저장이 또 갈라진다.
  // ⚠️ `expectedGen` 은 **부르는 쪽이 자격을 확인한 시점의 세대**다. 넘기면 그 뒤의 로그아웃이
  //    이 발급을 0행으로 만든다. `null` 은 「기준 시점이 없다」는 뜻이고(테스트가 세션을 직접
  //    만드는 자리), 그때도 계정 존재·정지·fence 는 그대로 요구한다.
  const [ins] = await env.DB.batch([env.DB.prepare(
    `INSERT INTO sessions (token_hash, user_id, session_version, expires_at)
     SELECT ?, id, session_version, ? FROM users
      WHERE id = ? AND suspended_at IS NULL AND leaving_at IS NULL
        AND session_version = COALESCE(?, session_version) AND {FENCE}`)
    .bind(await sha256(token), expires, userId, expectedGen),
    ...(providerKey ? [visitStmt(env, userId, expectedGen, providerKey, now)] : [])]);
  // ⛔ **0행은 성공이 아니다.** 여기서 통과시키면 「쓸 수 없는 세션」이 아니라 「없는 세션」을
  //    쿠키로 심게 되고, 화면은 로그인됐다고 말한다.
  if (!(ins.meta && ins.meta.changes === 1)) throw new SessionRace();
  // ⚠️ **죽은 행을 여기서 치운다.** whoAmI 는 만료를 판정에서만 걸러내고 행은 그대로 뒀다 —
  //    그래서 다시 오지 않는 사용자의 세션 행이 영원히 남았다. 방침(`SESSION_DAYS` 뒤 만료)이 거짓말은
  //    아니지만, 만료된 뒤에도 보관할 이유가 없는 것을 보관하고 있었다.
  //    정리 크론(`worker/cleanup/`)이 같은 일을 하지만, 여기도 **로그인이라는 드문 자리**라
  //    둘 다 있어도 무해하다(크론이 배포되기 전까지는 여기가 유일한 청소다).
  //    실패해도 로그인은 되어야 한다 —
  //    청소가 안 되는 것과 로그인이 안 되는 것은 무게가 다르다.
  // ⚠️ 리미터 행 청소는 여기 없다 — 카운터가 **ledger 로 갔다**(2026-08-20 · 위협 49).
  //    ledger 쪽 만료 행은 정리 크론의 C4 가 지운다.
  try {
    await env.DB.prepare(
      "DELETE FROM sessions WHERE (expires_at < ? OR revoked_at IS NOT NULL) AND {FENCE}")
      .bind(now).run();
  } catch { /* 청소 실패는 로그인을 막지 않는다 */ }
  return token;
}

// 로그인 자격 한 줄. **정지 여부와 세대를 같은 질의로 읽는다** — 따로 읽으면 그 사이의
// 정지·로그아웃이 창을 빠져나가고, 그 값을 기준으로 세션이 발급된다.
// 여기서 읽은 `gen` 이 곧 「이 로그인이 자격을 확인한 시점」이고, `newSession` 이 그 값을
// **INSERT 문장 안에서** 다시 요구한다.
const loginEligibility = (env, uid) => env.DB.prepare(
  "SELECT suspended_at AS s, leaving_at AS l, blocked_at AS b, session_version AS gen FROM users WHERE id = ? AND {FENCE}")
  .bind(uid).first();

// 이 토큰이 누구인가. 한 번의 조인으로 **살아 있는 세션인지까지** 판정한다:
// 폐기 안 됐고, 안 만료됐고, 발급 당시 세대가 지금 세대와 같아야 한다.
// ⚠️ **정지 여부를 같은 질의로 읽는다**(2026-08-26). 따로 물으면 두 질의 사이에 정지가
//    끼어들 수 있고, 그 창에서 정지된 계정의 요청 하나가 그대로 처리된다.
//    `suspended_at` 을 여기서 걸러 `null` 을 돌려주지 **않는** 이유: 그러면 정지가 401 과
//    구분되지 않아 화면이 「로그아웃됐어요」라고 말한다 — 사용자가 스스로 멈춘 것을
//    이유 없는 로그아웃으로 읽게 된다. 판정은 부르는 쪽이 한다.
async function whoAmI(env, token) {
  if (!token) return null;
  const row = await env.DB.prepare(
    `SELECT s.user_id AS uid, u.suspended_at AS susp, u.session_version AS gen
       FROM sessions s JOIN users u ON u.id = s.user_id
      WHERE s.token_hash = ? AND s.revoked_at IS NULL AND s.expires_at > ? AND u.leaving_at IS NULL
        AND s.session_version = u.session_version AND {FENCE}`)
    .bind(await sha256(token), Date.now()).first();
  // ⚠️ **세대를 같이 돌려준다.** 이 값이 곧 「이 요청이 인증된 시점」이고, 그 뒤의 모든 주 D1
  //    문장이 같은 문장 안에서 이 값을 다시 요구한다(`bindActor` · `worker/fence.js`).
  return row
    ? { uid: row.uid, gen: Number(row.gen), suspended: row.susp !== null && row.susp !== undefined }
    : null;
}

// 처리정지 중에도 **열어 두는 자리.** 로그아웃 하나뿐이다.
//
// 왜 이것뿐인가: 정지하면 같은 batch 로 세션이 전부 죽으므로 정지된 계정에는 원래 세션이
// 없다 — 여기 오는 것은 **경합으로 살아남은 세션**뿐이고, 그런 세션이 할 수 있어야 하는 일은
// 「스스로 끝나는 것」 하나다. 열람·삭제 같은 권리 행사는 **재개 뒤에** 앱 안에서 한다
// (재개는 OAuth 재인증 한 번이라 벽이 아니다). 열어 두는 자리가 늘수록 정지의 뜻이 옅어진다.
const SUSPEND_OPEN = [[/^\/session$/, "DELETE"]];
export const suspendAllows = (path, method) =>
  SUSPEND_OPEN.some(([re, m]) => m === method && re.test(path));

// 이 계정의 로그인을 **전부** 끊는다. 로그아웃과 탈퇴가 같은 자리를 쓴다.
//
// KV 시절엔 `list()` 로 세션 키를 훑어 지웠는데, KV 목록은 최종 일관성이라 **다른 기기가 60초 안에
// 만든 세션은 목록에 없어서 못 지웠다.** 세대(session_version)를 올리면 훑을 필요가 없다 —
// 아직 목록에 안 뜬 세션도, 방금 만든 세션도, 다음 요청에서 세대가 안 맞아 그 자리에서 죽는다.
// 행 삭제는 청소일 뿐이고 **판정은 세대가 한다**(그래서 삭제가 실패해도 안전하다).
async function killSessions(env, uid) {
  await env.DB.batch([
    // ⚠️ **`{FENCE_ONLY}` 다 — 세션 철거에는 행위자 술어를 걸지 않는다**(2026-08-27 · 위협 79).
    //    걸면 두 가지가 깨진다: ① 정지된 계정이 **스스로 로그아웃할 길이 없어진다**(정지 상태에서
    //    유일하게 열어 둔 자리가 이것이다) ② 같은 batch 의 뒤 문장이 앞 문장이 올린 세대 때문에
    //    거짓이 되어 세션 행이 남는다. 그리고 **걸어서 지키는 것도 없다** — 이 문장이 하는 일은
    //    접근을 **줄이는** 것뿐이라 늦게 도착해도 데이터를 읽거나 쓰거나 노출하지 않는다.
    env.DB.prepare("DELETE FROM sessions WHERE user_id = ? AND {FENCE_ONLY}").bind(uid),
    env.DB.prepare("UPDATE users SET session_version = session_version + 1 WHERE id = ? AND {FENCE_ONLY}").bind(uid),
  ]);
}

// ── 처리정지 ─────────────────────────────────────────────────────────────
// **한 batch 다.** 정지 표시와 세션 폐기가 갈라지면 반쪽 상태가 생긴다 —
// 「정지됐는데 다른 기기는 계속 쓰는」 상태와 「로그아웃만 되고 정지는 안 된」 상태 둘 다
// 사용자에게는 거짓말이다. D1 의 batch 는 한 트랜잭션이고 중간 실패는 전체 롤백이다.
//
// ⚠️ **현재 세션만 끊지 않는다.** 세대를 올리므로 이 계정의 **모든 기기**가 그 자리에서 끊긴다.
//    한 기기만 끊으면 다른 기기가 계속 처리를 일으켜 정지가 이름뿐이 된다.
// ⚠️ `COALESCE` 라 두 번 눌러도 처음 시각이 유지된다(멱등).
async function suspendAccount(env, uid, now = Date.now()) {
  await env.DB.batch([
    env.DB.prepare(
      // ⚠️ **여기서는 `{FENCE}` 다**(2026-08-27 · 독립 검토 H1). `killSessions` 와 다르다 —
      //    정지는 **살아 있고 정지되지 않은 계정만** 할 수 있으므로 행위자 술어가 걸림돌이 아니고,
      //    무엇보다 **한 batch 안에서 자리표시자를 섞으면 안 된다**: 섞으면 세션만 지워지고
      //    정지는 안 된 채 `{ok:true}` 가 나가는 상태가 생긴다(`worker/fence.js` 의 batch 주석).
      // ⚠️ **세션 삭제가 먼저다.** 뒤 문장이 세대를 올리므로, 순서를 바꾸면 자기 앞 문장 때문에
      //    술어가 거짓이 되어 세션이 남는다.
      "DELETE FROM sessions WHERE user_id = ? AND {FENCE}").bind(uid),
    env.DB.prepare(
      `UPDATE users SET suspended_at = COALESCE(suspended_at, ?), session_version = session_version + 1
        WHERE id = ? AND {FENCE}`).bind(now, uid),
  ]);
}

// 재개 — 티켓 소비 · 세션 발급 · 정지 해제가 **한 묶음**이다([R-RES-1] ⑤). 셋 다 되거나 셋 다 안 된다.
// 티켓이 진짜여도 계정이 그 사이 지워졌거나 · 다시 정지됐거나(세대가 다르다) · 나가는 중이거나 ·
// 이미 정상이면 0행이고 표식도 세션도 안 남는다.
// ⚠️ **세션이 정지 해제보다 먼저다.** 뒤집으면 이미 쓴 티켓을 다시 냈을 때 「표식이 있고 정상이다」가
//    참이라 세션이 하나 더 생긴다 — 앞에 두면 세션도 「아직 정지」를 요구해 그 갈래가 0행이다.
//    한 묶음이라 밖에서는 이 순서가 안 보인다.
async function resumeAccount(env, t, mark) {
  const expires = Date.now() + SESSION_DAYS * 86400e3;
  const token = await mkSessionToken(env, expires), hash = await sha256(token);
  const [used] = await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO consumed_signup_states (state_hash, kind, key_version, expires_at)
       SELECT ?, 'resume', ?, ? FROM users
        WHERE id = ? AND provider = ? AND provider_subject = ? AND session_version = ?
          AND suspended_at IS NOT NULL AND leaving_at IS NULL AND blocked_at IS NULL AND {FENCE}`)
      .bind(mark, TOMBSTONE_KEY_VERSION, t.exp, t.uid, t.provider, t.subject, t.gen),
    env.DB.prepare(
      `INSERT INTO sessions (token_hash, user_id, session_version, expires_at)
       SELECT ?, id, session_version, ? FROM users
        WHERE id = ? AND session_version = ? AND suspended_at IS NOT NULL AND leaving_at IS NULL
          AND EXISTS (SELECT 1 FROM consumed_signup_states WHERE state_hash = ?) AND {FENCE}`)
      .bind(hash, expires, t.uid, t.gen, mark),
    env.DB.prepare(
      `UPDATE users SET suspended_at = NULL
        WHERE id = ? AND EXISTS (SELECT 1 FROM sessions WHERE token_hash = ?) AND {FENCE}`)
      .bind(t.uid, hash),
  ]).catch((e) => {
    // 기본키 충돌 = 이미 쓴 티켓이다. 묶음째 되돌아갔으므로 0행과 같은 답이다. 다른 실패는 그대로 던진다.
    if (/UNIQUE constraint/i.test(String(e && e.message))) return [{ meta: { changes: 0 } }];
    throw e;
  });
  return used.meta.changes === 1 ? token : null;
}

// 재개가 안 된 까닭. **손님에게는 말하지 않는다**([R-RES-1] — 전부 한 뜻이다). 우리 기록에만 남긴다.
async function resumeMiss(env, t, mark) {
  const u = await env.DB.prepare(
    `SELECT provider AS p, provider_subject AS sub, suspended_at AS s, leaving_at AS l, session_version AS gen
       FROM users WHERE id = ? AND {FENCE}`).bind(t.uid).first();
  if (await liveJob(env, t.uid) || (u && u.l !== null)) return "leaving";
  if (!u) return "no_account";
  if (u.p !== t.provider || u.sub !== t.subject) return "other_subject";
  if (await env.DB.prepare("SELECT 1 AS x FROM consumed_signup_states WHERE state_hash = ? AND {FENCE}")
    .bind(mark).first()) return "used";
  return Number(u.gen) !== t.gen ? "old_generation" : "not_suspended";
}

// ── 레이트리밋 ───────────────────────────────────────────────────────────
// ⚠️ **Cloudflare 의 Rate Limiting 바인딩은 Pages Functions 에서 못 쓴다**(2026-08 문서 확인:
//    지원 바인딩 목록에 ratelimits 가 없다. Workers 전용). 그래서 지금 이 함수는 **아무것도 막지
//    않는다** — `env.RL` 이 없으면 늘 통과다. 되는 척하지 않으려고 그렇게 뒀다.
//
// KV 카운터로 만들지 않는 이유: 그 쓰기가 바로 2026-08-11 오전에 없앤 것이다. 무료 플랜 KV 는
//   하루 1,000 writes 라 **레이트리밋 자체가 서비스 거부 수단**이 된다. 고치는 게 아니라 옮기는 짓이다.
//
// 실제로 제한을 걸 수 있는 길은 둘뿐이고 **둘 다 코드가 아니다**(docs/SECURITY_RELEASE_CHECKLIST.md):
//   ① 커스텀 도메인을 붙이고 WAF 레이트리밋 규칙 — `*.pages.dev` 는 Cloudflare 소유 존이라
//      대시보드에서 규칙을 못 건다. 도메인이 붙는 순간 열린다. (캐시 퍼지도 같은 조건이다)
//   ② API 를 Pages Functions 에서 Worker 로 되돌리고 `ratelimits` 바인딩 — 그러면 앱과 API 의
//      origin 이 다시 갈라져 쿠키·CSP·네이버 조건을 전부 되돌려야 한다. 값보다 대가가 크다.
//
// ⚠️ **위 문단은 이제 절반만 맞다(2026-08-14).** ①·②는 그대로지만, "KV 카운터라 못 한다"는
//    결론이 D1 로 옮긴 뒤에도 남아 있었다. KV 무료는 하루 1,000 writes 라 리미터가 곧 서비스
//    거부 수단이었지만 **D1 은 하루 10만 writes** 다 — 같은 판단이 반대로 뒤집힌다.
//    그래서 지금은 D1 카운터가 **실제로 막는다.** WAF(①)는 여전히 더 좋은 답이다(엣지에서
//    끊어 볼류메트릭까지 막는다). 이건 그것이 없는 동안 **느린 남용**을 막는 것이다.
//
// 어디에 거는가 — **값이 있는 세 곳만.** 전부에 걸면 PUT /book(0.8초 자동저장)마다 D1 쓰기가
// 하나씩 늘고, 막아서 얻는 것은 없다(본문 한도 8KB 라 쌓일 것이 없다).
//   login   /exchange · /cb — 세션을 무한히 찍어내는 것을 막는다
//   friends POST /friends — **초대 코드 무차별 대입**을 막는다. 이게 유일한 열거 공격면이다
//   write   그 밖의 상태 변경 — 넉넉하게. 정상 사용이 먼저 걸리면 방어가 아니라 고장이다
const RL_WINDOW = 60_000;
// ⚠️ `login` 은 **세션을 만드는 자리**(`/cb`·`/exchange`)에만 건다. 예전엔 `/login`(시작)까지
//    같은 버킷으로 세어서, 한 번의 로그인이 두 자리를 지나 **한도 10 이 실제로는 완전한 로그인
//    5회**였다(실측). 문서에는 10 이라 적혀 있었고, 공유 IP(회사·학교·CGNAT)에서는 그 5회를
//    건물 하나가 나눠 썼다. `/login` 은 302 하나와 서명 하나뿐이고 세션도 DB 행도 안 만든다 —
//    거기를 세면 D1 쓰기가 두 배인데 막는 것은 없다.
// `rotate` 는 초대 링크 새로 만들기. 넉넉한 `write`(120)에만 묶여 있어서, 로그인한 계정
//    **하나**가 분당 240 D1 쓰기 = 하루 34만(무료 한도 10만)을 태울 수 있었다 — 그게 바닥나면
//    정상 사용자의 단어장 저장이 먼저 죽는다. 링크를 새로 만드는 것은 몇 달에 한 번 하는 일이다.
// `signup` 은 **전용 버킷**이다. `write` 에 얹으면 넉넉한 한도(120)를 그대로 물려받는데,
//    가입 창구(5 ~ 8)는 세션도 계정도 쉽게 안 만들지만 **사람 확인 · 본인확인 회사를 부르는 자리**라 좁아야 한다.
//    WRITE_ROUTES 에 `/signup` 을 넣지 않는 이유이기도 하다 — 넣으면 한 요청을 두 번 센다.
// `read` 는 **인증이 필요한 읽기**다(`GET /book`·`/me`·`/friends`·`/friends/:id/book`).
//    2026-08-19 까지 이 넷은 버킷이 없어서 **아무것도 세지 않았고**, 임차증은 인증보다 먼저
//    따므로 쿠키 없는 요청·위조 쿠키 요청 하나하나가 ledger 쓰기 둘을 냈다 — 요청 수에 상한이
//    없으니 쓰기에도 상한이 없었다(재현 R5 · 위협 47). 읽기를 세면 정상 사용자도 요청마다
//    D1 쓰기 하나를 내지만, 그 값은 IP·분당 **121 에서 멈춘다.** 무한한 쪽을 유한하게 바꾼다.
const RL_MAX = { login: 10, signup: 40, friends: 20, rotate: 5, read: 120, write: 120 };
// 어느 라우트가 어느 버킷을 쓰는지는 **ROUTES 표 하나**가 정한다. 없는 경로는 표에 없으므로
// 세기 전에 404 다 — 없는 자리를 두드려 우리 DB 쓰기를 유발할 수 있으면 리미터가 공격 도구가 된다.
//
// ⚠️ **등록되지 않은 버킷은 조용히 넘어가지 않는다.** 예전에는 `RL_MAX[bucket] ?? RL_MAX.write`
//    였고, 그래서 오타 하나 또는 새 버킷 하나가 **아무도 모르게 한도 120** 을 물려받았다 —
//    실제로 `auth` 버킷이 그랬고 **한 번도 먼저 막은 적이 없었다.** 좁으라고 만든 버킷이
//    넓어지는 방향이라, 틀리면 곧바로 터지는 쪽이 맞다.
// ⚠️ `in`·`[]` 이 아니라 **자기 속성**만 본다. `RL_MAX["__proto__"]`·`["constructor"]` 는
//    프로토타입 체인에서 값이 나와 검사를 통과하고, 그 값은 숫자가 아니라 비교가 늘 거짓이 된다
//    (= 무제한). 이름 하나로 리미터를 끄는 길이다.
export const rlMax = (bucket) => {
  if (typeof bucket !== "string" || !Object.hasOwn(RL_MAX, bucket))
    throw new Error("unknown rate limit bucket");
  return RL_MAX[bucket];
};

// 버킷 이름을 만든다. **평문 SHA-256 이 아니라 비밀키 HMAC 이다.**
// 왜 바꿨나: IPv4 는 경우의 수가 43억뿐이라 평문 해시는 전부 넣어 보면 풀린다 — 실측에서
// `/24` 대역만 대입해 **43회 만에** 원본 IP 가 나왔다. 그러면 이 표를 읽을 수 있는 사람은
// "누가 언제 우리 서비스에 왔나"를 복원할 수 있고, privacy.html 의 "되돌릴 수 없는 요약값"이
// 거짓말이 된다. 키를 모르면 **넣어 볼 값 자체를 만들 수 없다.**
//
// ⚠️ RL_KEY 가 없으면 **평문 해시로 되돌아가지 않는다.** 조용히 약한 쪽으로 도는 것이 가장
//    나쁘다 — 아무도 못 알아채고 방침만 거짓말이 된다. 세지 않고 `null` 을 준다.
// ⛔ **그 뒤가 2026-08-22 에 바뀌었다**(위협 52). 예전에는 못 세면 **통과**시키고 readiness 만
//    시끄러웠다 — 계정 경로가 열려 있는 한 「말만 하는 경보」는 방어가 아니다. 이제 부르는 쪽
//    (`countVerdict`)이 `broken` 으로 읽어 **503** 이다.
// ⚠️ STATE_KEY·OAuth secret 을 대신 쓰지 않는다. 용도가 다른 비밀값을 겸용하면 하나를 돌릴 때
//    다른 하나가 같이 무너진다.
const rlBucket = async (env, msg) => {
  if (!env.RL_KEY) return null;
  const k = await crypto.subtle.importKey("raw", ENC.encode(env.RL_KEY), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return b64u(await crypto.subtle.sign("HMAC", k, ENC.encode(msg)));
};

// ⚠️ **`uid` 를 받지 않는다**(2026-08-19). 이 함수는 이제 **인증보다 먼저** 돈다 —
//    인증을 먼저 하면 그 조회 자체가 임차증 안에서 일어나야 하고, 임차증을 먼저 따면
//    리미터가 막아도 ledger 쓰기는 이미 났다(재현 R5). 그래서 셀 수 있는 신원은 IP 뿐이다.
//    ⚠️ 이건 대가가 있다: 공유 IP(회사·학교·CGNAT)에서는 같은 버킷을 나눠 쓴다.
//    ponytail: uid 별로 되돌리려면 **DB 없이 검증되는 세션 쿠키**(서명 envelope)가 필요하다 —
//      그래야 인증 전에 「우리가 발급한 세션인가」를 알 수 있다. 전용 시크릿 하나가 더 늘고
//      기존 세션이 전부 끊기므로 지금 범위 밖에 둔다(docs/OPS_RUNBOOK.md §12).
// 요청 하나의 판정. **세 가지다** — 통과 · 한도 초과 · 방어 고장.
//   ok      지나간다
//   over    한도를 넘겼다 → 429
//   broken  셀 수 없다(바인딩이 던진다 · 키가 없다 · 저장소가 답을 안 한다) → **503**
// ⛔ 8판까지는 고장이 **통과**였고(`catch { return false }`), 반환값이 이상하면 **전부 429**
//    였다. 앞은 방어가 없는 것과 같고 뒤는 고장이 곧 전체 서비스 거부인데, **둘 다 `/ready` 는
//    200** 이라 운영자가 원인을 볼 수 없었다(위협 52). 이제 「한도 초과」와 「고장」을 가른다.
const OK = "ok", OVER = "over", BROKEN = "broken";

// ── ① 엣지 사전 거름 — **게이트보다도 앞이다.** 우리 DB 를 하나도 안 만진다.
// 여기서 나가는 503·429 는 **두 저장소 질의 0건**이다(T65-a 가 그것을 잰다).
// ⚠️ **이 한도는 문서의 버킷별 숫자가 아니다.** Rate Limiting 바인딩의 한도는 설정의
//    `simple.limit`·`period` 에 고정되고 `limit()` 인자는 `key` 뿐이라, 바인딩 하나로 5·10·20·120
//    을 낼 수 없다(공식 문서 · wrangler 4.123 스키마). 그래서 이것은 **볼류메트릭 사전 거름**이고
//    버킷별 한도는 아래 `countVerdict()` 가 집행한다(위협 53).
// ⚠️ 카운터는 **colo 별이고 eventually consistent** 라 「전역 N/분」을 보장하지 않는다.
async function edgeVerdict(env, req, key) {
  if (typeof env.RL?.limit !== "function") return OK;     // 이 모드에는 사전 거름이 없다
  const who = req.headers.get("CF-Connecting-IP") || "anon";
  try {
    const r = await env.RL.limit({ key: key + "|" + who });
    if (typeof (r && r.success) !== "boolean") return BROKEN;   // 우리가 아는 모양이 아니다
    return r.success ? OK : OVER;
  } catch {
    return BROKEN;
  }
}

// ── ② 버킷별 한도 — **`RL_MAX` 의 유일한 집행자다.**
// 고정 창. **세는 것과 판정이 UPSERT 한 문장 안에서 끝난다** — 읽고 나서 쓰면 동시 요청이
// 창 하나를 여러 번 통과한다(친구 상한이 겪은 것과 같은 종류의 경합이다).
// ⛔ **엣지 바인딩이 있어도 끄지 않는다**(2026-08-22 · 위협 53). 8판은 껐고, 그래서 한도 100
//    짜리 바인딩에서 `rotate`(문서상 5/분)가 **20회 연속 통과**했다 — `rlMax()` 의 숫자가
//    장식이었다. 이 카운터는 전역 일관이라 문서의 숫자가 실제로 그 숫자다.
// ⚠️ **`uid` 를 받지 않는다**(2026-08-19). 이 함수는 **인증보다 먼저** 돈다 —
//    인증을 먼저 하면 그 조회 자체가 임차증 안에서 일어나야 하고, 임차증을 먼저 따면
//    리미터가 막아도 ledger 쓰기는 이미 났다(재현 R5). 그래서 셀 수 있는 신원은 IP 뿐이다.
//    ⚠️ 이건 대가가 있다: 공유 IP(회사·학교·CGNAT)에서는 같은 버킷을 나눠 쓴다.
//    ponytail: uid 별로 되돌리려면 **DB 없이 검증되는 세션 쿠키**(서명 envelope)가 필요하다 —
//      전용 시크릿 하나가 더 늘고 기존 세션이 전부 끊긴다(docs/OPS_RUNBOOK.md §13-3 · 사용자 결정).
async function countVerdict(env, req, bucket) {
  // ⚠️ **한도부터 읽는다.** 아래 어느 갈래보다 먼저다 — 모르는 버킷을 들고 온 것은 우리 쪽
  //    버그이고, 통과시키면 그 버그가 「리미터 없음」으로 조용히 산다.
  const max = rlMax(bucket);
  // ⚠️ **카운터는 ledger D1 이다**(2026-08-20 · 위협 49 · migration `0003`). 주 D1 이었을 때는
  //    이 쓰기가 임차증 **밖**이라, 게이트 통과 뒤 UPSERT 직전에 멈춘 요청 하나 때문에
  //    `drainState()` 가 `drained:true` 라고 답한 뒤에 주 D1 쓰기가 났다(재현 T62).
  if (!env.LEDGER) return BROKEN;           // 셀 수 없으면 통과시키지 않는다
  const now = Date.now();
  // ⚠️ 키에 uid·IP **원문을 넣지 않는다.** 남용을 세려고 개인정보를 쌓는 건 목적에 비해 과하다.
  //    (로그에도 남기지 않는다 — 아래 어디에서도 console.log 하지 않는다.)
  const who = req.headers.get("CF-Connecting-IP") || "anon";
  const key = await rlBucket(env, `${bucket}|${who}|${Math.floor(now / RL_WINDOW)}`);
  // 키를 못 만들었다 = RL_KEY 가 없다. **평문 해시로 되돌아가지 않는다**(위 rlBucket).
  // ⛔ 그때 8판은 **통과**시켰다(fail-open). 셀 수 없는 상태로 계정 경로를 여는 것은
  //    「방어가 있다」가 아니다 — 이제 고장으로 본다(위협 52).
  if (!key) return BROKEN;
  try {
    // ⚠️ **막기로 정한 뒤에는 더 세지 않는다.** 전에는 한도를 넘긴 뒤에도 UPSERT 가 계속
    //    n+1 을 썼다 — 공격자는 429 를 받으면서 우리 D1 쓰기 할당량(하루 10만)을 태울 수 있었고,
    //    그게 바닥나면 **정상 사용자의 단어장 저장이 먼저 죽는다**(리미터가 증폭기가 된 셈).
    //    DO UPDATE 의 WHERE 가 거짓이면 SQLite 는 행을 건드리지 않고 RETURNING 도 비운다 —
    //    그 "빈 결과"가 곧 "이미 한도를 넘었다"는 뜻이다.
    // ⚠️ **게이트가 같은 문장 안에 있다.** 읽고 나서 쓰면 그 사이의 전환이 창을 빠져나간다 —
    //    그것이 위협 49 의 재현 순서다. 모드가 사용자 요청을 받는 상태가 아니면 INSERT 도
    //    ON CONFLICT 갱신도 0행이고, 아래에서 **막는 쪽**으로 끝난다(닫는 쪽 실패).
    //    `INSERT ... SELECT` 형태인 이유: 상수 `VALUES` 뒤에는 `WHERE` 를 붙일 수 없다.
    // ⚠️ **게이트 조건을 `DO UPDATE` 쪽에 한 번 더 적지 않는다.** 처음에는 적어 뒀는데,
    //    돌연변이로 지워도 **어느 테스트도 실패하지 않았다** — 행 원본(SELECT)이 비면 충돌
    //    자체가 일어나지 않아 `DO UPDATE` 가 아예 평가되지 않기 때문이다(도달 불가 코드).
    //    관측할 수 없는 방어를 남겨 두면 「자물쇠가 둘」이라는 거짓 안전감만 생긴다
    //    (2026-08-19 에 같은 이유로 임차증 앞의 `if (!env.LEDGER)` 를 지웠다).
    //    두 갈래가 같은 조건 하나로 막힌다는 사실은 **T62-b** 가 갱신 갈래로 직접 잰다.
    const r = await env.LEDGER.prepare(
      `INSERT INTO rate_limits (bucket, n, expires_at)
       SELECT ?1, 1, ?2 WHERE EXISTS (SELECT 1 FROM maintenance
                                       WHERE id = 1 AND mode IN ('open', 'maintenance'))
       ON CONFLICT (bucket) DO UPDATE SET n = rate_limits.n + 1
         WHERE rate_limits.n <= ?3
       RETURNING n`).bind(key, now + RL_WINDOW * 2, max).first();
    // 갱신을 건너뛰었다 = 이미 한도를 넘겼거나(쓰기도 안 났다) 그 사이 게이트가 닫혔다.
    // 둘 다 「지금은 받지 않는다」이고, 둘 다 어느 DB 에도 한 줄을 안 쓴 상태다.
    if (!r) return OVER;
    return r.n > max ? OVER : OK;
  } catch {
    // ⛔ 여기도 8판은 통과였다. ledger 가 답을 안 하는 상태는 게이트(`readMode`)도 이미
    //    닫는 쪽으로 실패하는 상태다 — 리미터만 열어 둘 이유가 없다.
    return BROKEN;
  }
}

// ── ③ 본인확인 횟수 제한(가입 6 · `PWA3-45` 가: 짧은 창 하나 + 하루 총량 하나 · 접속 위치 기준) ──
// `RL_MAX` 와 따로 둔다 — 그 표는 분당 한 숫자짜리 버킷이고, 이것은 창이 둘이며 숫자가 아직 비어 있다
// (`PWA3-45a` · APP-5). 비어 있으면 창구가 이 앞에서 `idv_disabled` 로 끝나 여기에 오지 않는다.
// 세는 방식은 위 `countVerdict` 와 같다(게이트를 든 UPSERT 한 문장 · 넘긴 뒤에는 더 세지 않는다).
// 용도 이름은 `idv` 하나이고 창의 이름(`s` · `d`)으로 갈린다.
async function idvVerdict(env, req, now = Date.now()) {
  if (!env.LEDGER) return BROKEN;
  const who = req.headers.get("CF-Connecting-IP") || "anon";
  for (const [win, ms, max] of [["s", GATE6.idvShort.windowMs, GATE6.idvShort.max], ["d", IDV_DAY_MS, GATE6.idvDaily.max]]) {
    const key = await rlBucket(env, `idv|${win}|${who}|${Math.floor(now / ms)}`);
    if (!key) return BROKEN;
    try {
      const r = await env.LEDGER.prepare(
        `INSERT INTO rate_limits (bucket, n, expires_at)
         SELECT ?1, 1, ?2 WHERE EXISTS (SELECT 1 FROM maintenance
                                         WHERE id = 1 AND mode IN ('open', 'maintenance'))
         ON CONFLICT (bucket) DO UPDATE SET n = rate_limits.n + 1
           WHERE rate_limits.n <= ?3
         RETURNING n`).bind(key, now + ms * 2, max).first();
      if (!r || r.n > max) return OVER;
    } catch {
      return BROKEN;
    }
  }
  return OK;
}

// ⛔ **응답을 직접 만들지 않는다** — 헤더를 손으로 적으면 `json()` 과 갈라진다(인코딩 선언이
//    실제로 그렇게 갈려 있었다 · 2026-09-01).
const tooMany = (env, req) =>
  json(env, req, { error: "잠시 뒤에 다시 시도해 주세요" }, 429, { "Retry-After": "60" });
// 방어가 고장 났다. **429 로 말하지 않는다** — 「좀 있다 다시」가 아니라 「지금 우리가 셀 수
// 없다」이고, 그 상태로 계정 경로를 여는 것은 방어가 없는 것과 같다. 이유는 밖으로 안 나간다.
// ⚠️ **최상위 이동에는 사람이 읽을 화면을 준다**(2026-08-28 · 위협 87). 재현: 지금 라이브와
//    같은 폐쇄 구성에서 옛 PWA 의 `GET /api/login/naver` 가 이 JSON 을 **화면에 그대로 그렸다.**
//    브라우저가 주소창으로 들어온 응답의 본문을 그리기 때문이고, 옛 세대에는 그 JSON 을 읽을
//    코드가 없다 — 사용자가 할 수 있는 일이 하나도 없다.
//    ⛔ **상태코드는 그대로 503 이다.** 바뀌는 것은 모양뿐이고, 문이 열리는 일은 없다.
const guardClosed = (env, req, path) =>
  isNavPath(path)
    ? closedPage(env)
    : json(env, req, { error: "계정 기능이 아직 열리지 않았어요", mode: "unknown" }, 503,
        { "Retry-After": "3600" });

// 신뢰 경계. 무료 플랜 Worker 는 메모리가 128MB 인데 요청 본문 한도는 100MB 라,
// 안 막으면 한 번의 요청으로 밀어붙일 수 있다.
//
// **Content-Length 만 보면 방어가 안 된다** — 공격자는 그 헤더 없이(chunked) 보내면 그만이다.
// 그래서 스트림을 읽으면서 한도를 넘는 순간 끊는다. 헤더가 있으면 읽기도 전에 자르는 지름길로만 쓴다.
const MAX_BODY = 8192;

// 스트림을 한도까지만 읽는다. 넘으면 그 자리에서 끊고 null 을 준다(자른 앞부분을 쓰지 않는다 —
// 잘린 JSON 은 어차피 못 읽고, 읽히기라도 하면 그게 더 나쁘다).
// **요청 본문과 제공자 응답이 같은 함수를 쓴다.** 둘 다 우리가 만들지 않은 바이트이고,
// 막는 이유도 같다: 한 번의 응답으로 128MB Worker 를 밀어붙일 수 있으면 안 된다.
async function readCapped(body, max) {
  const reader = body && body.getReader();
  if (!reader) return null;
  const buf = new Uint8Array(max);
  let n = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (n + value.length > max) { await reader.cancel(); return null; }
    buf.set(value, n);
    n += value.length;
  }
  return new TextDecoder().decode(buf.subarray(0, n));
}

// Content-Length 는 **지름길로만** 쓴다. 없으면(chunked) 위 스트림이 막는다.
const tooBig = (headers, max) => {
  const len = Number(headers.get("Content-Length"));
  return Number.isFinite(len) && len > max;
};

async function readBody(req) {
  if (!(req.headers.get("Content-Type") || "").includes("application/json")) return null;
  if (tooBig(req.headers, MAX_BODY)) return null;
  const text = await readCapped(req.body, MAX_BODY);
  if (text === null) return null;
  try { return JSON.parse(text); } catch { return null; }
}

// ── 돌아갈 주소의 지도 ── **주소를 계산하는 자리는 여기 하나다**(설계서 [R-APP-7]).
//   redirect  제공자가 code 를 돌려보내는 주소. 토큰 교환에도 **똑같은 문자열**을 보내야 한다 —
//             한 글자만 달라도 제공자가 거부한다. 웹 · 앱 손님이 글자까지 같다(주소에 힌트를 안 붙인다)
//   web · app 왕복이 끝난 뒤 손님을 돌려보내는 주소
// ⚠️ **주소를 바꿀 때는 있는 판을 고치지 말고 새 판을 더한다.** 옛 판은 표 수명(10분)이 지난 뒤의
//    배포에서 지운다 — 떠 있는 표가 옛 판으로 계산하고, 못 찾으면 그 로그인이 실패한다.
// ⚠️ 네이버 몫은 **`APP_ORIGIN` 에서 파생한다**(2026-08-25 · 위협 67). 별도 변수를 두면
//    그 변수가 준비도 계약 밖에 남아, 빠진 채로 `redirect_uri=undefined` 가 나간다.
//    `loginPossible()` 이 이미 `appOrigin()` 을 확인하므로 여기 도달하면 null 이 아니다.
export const RETURN_MAPS = {
  1: (env, origin, name) => ({
    redirect: P[name].viaApp ? appOrigin(env) + "/" : origin + "/api/cb/" + name,
    web: appOrigin(env) + "/",
    app: appOrigin(env) + "/api" + APP_RETURN_PATH,
  }),
};
const returnMapNow = () => Math.max(...Object.keys(RETURN_MAPS).map(Number));
const returnMap = (env, origin, name, v) => RETURN_MAPS[v](env, origin, name);

// code → 세션 토큰. /cb(카카오·구글)와 /exchange(네이버) 둘 다 이 함수를 쓴다 —
// 흐름이 갈려도 **토큰 교환과 사용자 판별은 한 곳**이어야 한쪽만 고치는 실수가 안 난다.
// 남의 서버를 부르는 자리. **응답이 JSON 이라고 믿지 않는다** — 제공자가 점검 중이면 HTML
// 오류 페이지가 오고, `.json()` 이 그대로 던져 500 이 나간다. 타임아웃도 여기 있다: 없으면
// 제공자가 늘어질 때 우리 요청이 같이 매달린다.
//
// ⚠️ **크기 상한이 없으면 `text()` 는 오는 대로 다 받는다.** 무료 Worker 는 메모리가 128MB 인데
//    이 함수는 로그인 한 번에 두 번 불린다 — 상한이 없으면 남의 서버가 우리 메모리를 정한다.
//    실제 정상 응답은 구글 토큰(id_token 포함)이 가장 크고 2~4KB, 나머지는 1KB 미만이다
//    (scope 가 openid·없음뿐이라 프로필 필드가 안 온다). 64KB 는 그 16배 이상이라
//    제공자가 필드를 늘려도 안 걸리고, 걸리는 응답은 정상 응답이 아니다.
// ⚠️ Content-Type 은 **일부러 안 본다.** 실제 판정은 JSON.parse 가 하고 그건 속일 수 없다.
//    허용 목록을 두면 제공자가 `text/plain` 으로 바꾸는 날 로그인이 통째로 죽는다 —
//    막는 것은 없고 잃는 것만 있는 검사다(scripts/test-friends.mjs 104 가 이 판단을 잠근다).
const MAX_PROVIDER_BODY = 65536;
const jsonFetch = async (url, init, onStatus) => {
  try {
    const r = await fetch(url, { ...init, signal: AbortSignal.timeout(10000) });
    onStatus?.(r.status);
    if (tooBig(r.headers, MAX_PROVIDER_BODY)) { await r.body?.cancel(); return null; }
    const text = await readCapped(r.body, MAX_PROVIDER_BODY);
    return text === null ? null : JSON.parse(text);
  } catch {
    return null;
  }
};

// ── Turnstile — 가입 5 사람 확인 창구에만 (2026-08-22 · 사용자 결정 3 · 2026-12-16 조각 ③ 에서 옮김) ────
// **단독 방어가 아니다.** 덮는 것은 `POST /signup/human` 하나이고, 로그인과 인증된 읽기·쓰기는
// 덮지 않는다(토큰이 없는 자리다). WAF(엣지)와 세션 envelope 위에 얹는 보조다.
//
// ⚠️ **바인딩이 아니라 HTTP 검증이다** — Pages Functions 에 Turnstile 바인딩은 없다(공식 문서).
//    그래서 우리 Worker 가 가입 5 를 지날 때마다 Cloudflare 를 한 번 부른다.
// ⚠️ 토큰은 **300초** 짜리이고 한 번 쓰는 것이 목적이지만, 회사는 **거의 동시에 낸 같은 토큰이 둘 다
//    통과할 수 있다**고 적는다(공식 문서 「Token reuse and network convergence」 · 2026-12-23 확인). 그래서
//    통과한 토큰의 지문을 우리가 따로 적는다(`claimHuman` · 결정30-가). 재사용 거부를 성공으로 바꾸지도 않는다.
// ⚠️ 실패 사유를 사용자에게 옮기지 않는다. 「사람 확인이 필요해요」 하나로 끝낸다 —
//    사유 문자열은 Cloudflare 가 쓴 것이고 우리 화면의 말이 아니다.
const TURNSTILE_VERIFY = "https://challenges.cloudflare.com/turnstile/v0/siteverify";
// 위젯이 실어 보내는 목적 이름. **화면과 서버가 같은 상수를 쓴다**(js/auth.js 의 render 옵션).
// 왜 보나: 다른 자리(예: 문의 폼)에 붙인 위젯의 토큰을 가입에 재사용하는 길을 닫는다.
export const TURNSTILE_ACTION = "signup";

// 이 토큰이 **우리 도메인에서** 풀린 것인가. 기준은 `APP_ORIGIN` 하나다.
// ⚠️ **요청의 Host 를 기준으로 쓰지 않는다.** Host 는 요청하는 쪽이 정하는 값이라, 그것과
//    대조하면 「자기가 말한 도메인과 자기가 가져온 토큰이 같다」를 확인하는 셈이 된다.
// ⚠️ Turnstile 이 돌려주는 `hostname` 에는 포트가 없다(공식 문서: 챌린지가 제공된 호스트명).
export const turnstileHost = (env) => {
  const o = appOrigin(env);
  return o ? new URL(o).hostname : null;
};

// 답은 셋이다([R-HUM-1] ④): `ok` · `rejected`(회사가 정상 응답으로 거절 · 용도 이름이나 주소가 다름) ·
// `retry`(답을 못 받았거나 믿을 수 없음 — 네트워크 · 시간 초과 · 200 이 아닌 상태 · 깨진 본문 · 빠진 칸). 뒤 둘은 통과가 아니다.
// 묻는 모양과 읽는 규칙은 밖으로 낸다 — 측정 도구(`scripts/measure-outside.mjs`)가 **서버와 같은 것**을 쓴다.
export const turnstileRequest = (secret, token, ip) => {
  const form = new URLSearchParams({ secret, response: token });
  if (ip) form.set("remoteip", ip);
  return [TURNSTILE_VERIFY, { method: "POST", body: form,
    headers: { "Content-Type": "application/x-www-form-urlencoded" } }];
};
export function judgeTurnstile(r, status, want) {
  // 못 받은 답을 통과로 바꾸면 그 순간 Turnstile 은 없는 것과 같다. 거절로 뭉개지도 않는다 —
  // 손님이 할 일이 다르다(잠시 기다리기 / 사람 확인 다시 풀기).
  // 200 이 아니면 본문이 성공이든 거절이든 믿지 않는다(검토 31) — 「정상 응답의 거절」만 거절이다.
  if (!r || status !== 200 || typeof r.success !== "boolean") return "retry";
  if (r.success !== true) return "rejected";
  // ⚠️ **`success` 만 보면 절반이다**(공식 문서 「Validate the action and hostname when
  //    specified」). 두 값이 **없는 응답도 거부**한다 — 「지정했을 때만 본다」를 「없으면
  //    통과」로 읽으면, 필드를 빼고 오는 응답 하나가 검사를 통째로 건너뛴다.
  if (typeof r.action !== "string" || typeof r.hostname !== "string") return "retry";
  return r.action === TURNSTILE_ACTION && r.hostname === want ? "ok" : "rejected";
}
async function askTurnstile(env, req, token) {
  if (typeof token !== "string" || !token || token.length > 2048) return "rejected";
  const want = turnstileHost(env);
  if (!want) return "retry";                       // APP_ORIGIN 이 주소가 아니면 대조할 기준이 없다
  let status = 0;
  const r = await jsonFetch(...turnstileRequest(env.TURNSTILE_SECRET, token, req.headers.get("CF-Connecting-IP")),
    (s) => { status = s; });
  return judgeTurnstile(r, status, want);
}

// 실패는 둘로 가른다([R-PROV-4] ③): `rejected` 는 제공자가 **정상 응답으로 거절**한 것(만료 · 이미 쓴
// 코드 포함)이고, `retry` 는 답을 못 받았거나 믿을 수 없는 것(네트워크 · 시간 초과 · 깨진 본문 · 제공자
// 서버 오류 · 열쇠 없는 성공 답 · 회원번호 없음)이다. 어느 쪽도 통과가 아니다.
// 묻는 모양 셋은 측정 도구도 쓴다(위 `turnstileRequest` 와 같은 까닭).
export const authorizeUrl = (env, redirect, name, state) => P[name].auth + "?" + new URLSearchParams({
  response_type: "code", client_id: creds(env, name).id, state, redirect_uri: redirect,
  ...(P[name].scope ? { scope: P[name].scope } : {}) });
export function codeRequest(env, redirect, name, code, state) {
  const { id, secret } = creds(env, name);
  const form = new URLSearchParams({
    grant_type: "authorization_code", client_id: id, code, state,
    redirect_uri: redirect,
  });
  if (secret) form.set("client_secret", secret);   // 카카오는 보안 설정을 꺼두면 없어도 된다
  return [P[name].token, { method: "POST", body: form,
    headers: { "Content-Type": "application/x-www-form-urlencoded" } }];
}
export const meRequest = (name, token) => [P[name].me, { headers: { Authorization: "Bearer " + token } }];
export const uidOf = (name, me) => me && P[name].uid(me);
async function verifyProvider(env, redirect, name, code, state) {
  let status = 0;
  const tr = await jsonFetch(...codeRequest(env, redirect, name, code, state), (s) => { status = s; });
  // 로그에는 **제공자가 준 오류 코드까지만** 남긴다. 응답 본문을 통째로 찍으면 토큰·회원번호가
  // 운영 로그로 새는데, 고치는 데 필요한 건 어느 제공자가 무슨 코드로 거절했나뿐이다.
  // ⚠️ 오류 코드도 **제공자가 쓴 문자열**이다. 길이를 우리가 정하지 않으면 남의 서버가
  //    우리 로그 한 줄의 크기를 정한다 — 고치는 데 필요한 건 앞부분뿐이다.
  const why = (o, ...keys) => logSafe(keys.map((k) => o && o[k]).find(Boolean) || "no-json");
  if (!tr || !tr.access_token) {
    console.log("[exchange] token fail", name, why(tr, "error", "error_code"));
    return { fail: tr && status < 500 && (tr.error || tr.error_code) ? "rejected" : "retry" };
  }
  const me = await jsonFetch(...meRequest(name, tr.access_token));
  const who = uidOf(name, me);
  if (!who) {
    console.log("[exchange] me fail", name, why(me, "error", "message"));
    return { fail: "retry" };
  }
  // ⚠️ **여기서 계정을 만들지 않는다.** 예전에는 이 자리가 곧 가입이었다 —
  //    로그인 버튼 한 번이 약관도 연령 확인도 없이 계정을 만들었다.
  //    이제 판별만 하고, 계정을 만들지 말지는 부르는 쪽이 정한다(§5-2).
  //    ⚠️ 이 함수는 로컬 DB 를 안 쓰지만 **되돌릴 수 없다** — 외부 호출 2회가 나갔고
  //       `code` 가 소비됐다. 그래서 검사할 수 있는 것은 전부 이 함수 **앞**에서 한다.
  // token: 처음 오신 분의 첫 쪽지에 잠가 싣는 접근 열쇠([R-SEAL-10] ①). 부르는 쪽은 그 일 말고는 쓰지 않는다.
  return { provider: name, subject: String(who), token: tr.access_token };
}

// ── 우리 안에서 쓰는 계정 번호 ───────────────────────────────────────────
// 전에는 uid 가 **`kakao:1234567`** 그대로였다. 그러면 제공자가 준 회원번호가
//   ① 친구 목록 응답에 실려 나가고 ② `/friends/kakao:1234567` 처럼 주소에 박히고
//   ③ 세션 토큰 앞부분에도 들어가 localStorage 에 남았다.
// 친구 요청을 한 번 주고받은 사람은 상대의 카카오 회원번호를 그대로 알게 된다.
// (예전 주석은 "그 번호는 앱마다 다른 값이라 다른 서비스에서 그 사람을 찾는 데는 못 쓴다"고
//  적었는데, **셋을 하나로 일반화한 것이라 근거가 없다.** 구글 공식 문서는 `sub` 를
//  "unique among all Google Accounts and never reused" 라고만 하고 **클라이언트별로 갈린다고
//  말하지 않는다**. 카카오·네이버는 공식 문서를 직접 확인하지 못했다. 그러므로 여기서는
//  "다른 서비스와 대조할 수 없다"에 기대지 않고, **애초에 밖으로 내보내지 않는 것**만 근거로 삼는다.)
//
// 이제 제공자 번호는 **`users` 행 안에서만** 산다. 밖으로 나가는 건 우리가 만든 무작위 번호다.
//
// ⚠️ **`internalUid()` 는 없앴다**(2026-08-18). 그 함수는 「조회」와 「생성」을 같이 했고,
//    그래서 로그인 경로가 지나가는 것만으로 계정이 생겼다 — 약관도 연령 확인도 없이.
//    남겨 두면 누군가 다시 부른다. 아래 둘로 갈랐다: 조회는 부작용이 없고, 생성은
//    **정책 기록과 같은 트랜잭션**에서만 일어난다.

// 조회만 한다. 없으면 null — **만들지 않는다.**
export async function findUser(env, provider, subject) {
  const r = await env.DB.prepare(
    "SELECT id FROM users WHERE provider = ? AND provider_subject = ? AND {FENCE}")
    .bind(provider, subject).first();
  return r ? r.id : null;
}

// 계정 + 필수 정책 기록 + 가입 state 소비 표식을 **한 batch** 로 만든다.
//
// D1 의 `batch` 는 하나의 트랜잭션이고 중간 실패는 전체 롤백이다. 그래서 아래 세 가지 중
// 하나라도 실패하면 **셋 다 없다** — 「계정은 생겼는데 약관 기록이 없다」는 상태가 존재할 수 없다.
//
// 문장 순서가 곧 방어다:
//   ⓪ 소비 표식이 **맨 앞**이다. PRIMARY KEY 충돌이면 batch 전체가 롤백되므로 ①②가 실행조차
//      안 된다. 이것이 「같은 가입 state 로 **다른 제공자 계정** 두 개를 만드는」 길을 닫는다 —
//      ①의 UNIQUE(provider, provider_subject) 는 subject 가 다르면 아무것도 막지 못한다.
//   ① 계정은 `DO NOTHING`. 같은 사람이 두 기기에서 동시에 눌러도 진 쪽이 예외로 죽지 않는다.
//   ② 정책 기록은 **내가 실제로 이겼을 때만**(`WHERE EXISTS`) 들어간다 — 중복 기록이 안 생긴다.
//
// ⚠️ `document_version` 과 두 시각은 **전부 서버가 만든다.** 클라이언트가 보낸 해시나 시각을
//    그대로 적는 자리는 어디에도 없다.
export async function createAccountWithPolicy(env, provider, subject, opts) {
  const { stateHash, stateExp, occurredAt, bundle = POLICY_BUNDLE, now = Date.now() } = opts;
  const id = crypto.randomUUID().replace(/-/g, "");
  const stmts = [
    env.DB.prepare(
      `INSERT INTO consumed_signup_states (state_hash, key_version, expires_at)
       SELECT ?, ?, ? WHERE {FENCE}`)
      .bind(stateHash, TOMBSTONE_KEY_VERSION, stateExp),
    env.DB.prepare(
      `INSERT INTO users (id, provider, provider_subject, session_version, created_at)
       SELECT ?, ?, ?, 0, ? WHERE {FENCE} ON CONFLICT (provider, provider_subject) DO NOTHING`)
      .bind(id, provider, subject, now),
  ];
  for (const [kind, action] of requiredPolicyKinds) {
    const doc = bundle.docs[kind];
    // 번들에 없는 종류를 기록하지 않는다. 여기서 막지 않으면 `undefined` 가 해시 자리에 들어간다.
    if (!doc) throw new Error("policy bundle missing kind: " + kind);
    stmts.push(env.DB.prepare(
      `INSERT INTO policy_events (user_id, kind, action, document_version, occurred_at, recorded_at)
       SELECT ?, ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM users WHERE id = ?) AND {FENCE}`)
      .bind(id, kind, action, doc.hash, occurredAt, now, id));
  }
  await env.DB.batch(stmts);
  // **DB 에 다시 묻는다.** 내가 넣었는지 동시에 온 다른 요청이 넣었는지 가릴 이유가 없다.
  return await findUser(env, provider, subject);
}

// ── 단어장 ───────────────────────────────────────────────────────────────
// 단어를 행으로 쪼개지 않는다. 통째로 읽고 통째로 쓰는 게 전부라 조인할 일이 없어서,
// JSON 한 칸이 맞다(쪼개면 저장할 때마다 지우고 다시 넣는 짓을 하게 된다).
async function getBook(env, uid) {
  return bookOf(await env.DB.prepare(
    "SELECT words, nickname, version, updated_at FROM books WHERE user_id = ? AND {FENCE}")
    .bind(uid).first());
}
function bookOf(r) {
  if (!r) return { words: [], name: "", updated: 0, version: 0 };
  let words = [];
  try { words = JSON.parse(r.words) || []; } catch { /* 깨진 행은 빈 단어장으로 본다 */ }
  return { words, name: r.nickname || "", updated: r.updated_at, version: r.version };
}

// ── 친구 ────────────────────────────────────────────────────────────────
// 게임의 친구 추가와 같다: 링크를 받은 사람이 요청을 보내고, **받은 사람이 수락해야** 이어진다.
// 링크만으로 바로 이어지게 하면 링크가 어디로 퍼졌는지 모르는 채 내 단어장이 남에게 보인다.
//
// **관계 하나 = 행 하나.** 이게 D1 으로 옮긴 이유의 전부다.
// KV 시절엔 두 사람의 `f:` 레코드에 각각 적었고, 첫 쓰기만 성공하면 반쪽이 남았다 —
// 그 반쪽에서 남의 단어장이 열리지 않게 막는 코드(양쪽 확인)가 따로 필요했다.
// 행이 하나면 **반쪽이라는 상태가 존재하지 않아서** 그 방어가 필요 없어진다.
//
// 상한은 그대로 50. 이유는 바뀌었다 — 이제 목록이 쿼리 하나라 느려지지 않지만,
// 초대 코드가 샜을 때 목록이 무한히 자라는 것 자체가 증상이라 상한은 남긴다.
const MAX_FRIENDS = 50;

// 두 사람의 쌍 이름. **정렬해서** 이어 붙이므로 A→B 와 B→A 가 같은 값이 된다 —
// 이 값에 UNIQUE 가 걸려 있어서 "두 사람 사이에 관계 하나"가 DB 규칙이 된다(schema.sql).
const pairKey = (a, b) => (a < b ? a + "|" + b : b + "|" + a);

// 내 목록. **쿼리 하나**로 세 갈래(수락됨·받은 요청·보낸 요청)를 다 만든다.
// 예전엔 친구 수만큼 KV 를 읽었다(brief 를 사람마다 불렀다).
// 상대 별명·단어는 books 를 LEFT JOIN 해서 같이 가져온다 — 없는 사람도 목록에 나와야 하므로 LEFT.
// ⚠️ **정지된 상대의 별명·단어는 나가지 않는다**(2026-08-26). 처리정지의 뜻이
//    「그 사람의 개인정보를 더 이상 처리하지 않는다」이므로, 친구 화면에 계속 보이면
//    방침이 그 자리에서 거짓이 된다. 관계 자체는 남긴다(지우는 것은 탈퇴다) —
//    상대에게는 「이름 없는 친구 · 0개」로 보인다.
//    ⛔ **화면에서 거르지 않는다.** 서버가 안 실어야 「보이지 않는다」가 참이다.
async function friendRows(env, uid) {
  const { results } = await env.DB.prepare(
    `SELECT f.requester_id AS req, f.addressee_id AS adr, f.status AS status,
            CASE WHEN o.suspended_at IS NULL AND o.leaving_at IS NULL THEN b.nickname ELSE NULL END AS name,
            CASE WHEN o.suspended_at IS NULL AND o.leaving_at IS NULL THEN b.words    ELSE NULL END AS words
       FROM friendships f
       JOIN users o
         ON o.id = CASE WHEN f.requester_id = ?1 THEN f.addressee_id ELSE f.requester_id END
       LEFT JOIN books b ON b.user_id = o.id
      WHERE (f.requester_id = ?1 OR f.addressee_id = ?1) AND {FENCE}`).bind(uid).all();
  return results || [];
}

// 목록 한 줄로 바꾼다. **단어 목록은 안 준다** — 목록 화면엔 안 쓰는데 통째로 실려 나간다.
// 개수(count)는 **수락된 친구에게만**. 아직 요청 단계인 사이는 서로 남이라 별명 말고 알려 줄 게 없다
// (개인정보처리방침이 "친구에게 보이는 것"으로만 적혀 있다 — 문서에 없는 걸 보내면 문서가 거짓말이 된다).
function briefRow(row, uid, withCount) {
  const other = row.req === uid ? row.adr : row.req;
  const out = { uid: other, name: row.name || "" };
  if (withCount) {
    let n = 0;
    try { n = (JSON.parse(row.words || "[]") || []).length; } catch { /* 깨진 행은 0 */ }
    out.count = n;
  }
  return out;
}

const newCode = () => crypto.randomUUID().replace(/-/g, "").slice(0, 12); // 48비트 — 찍어서 못 맞힌다
// 지금 살아 있는 코드. 사람당 하나라는 것은 **DB 가 강제한다**(0004 의 부분 유니크 인덱스).
const liveCode = (env, uid) => env.DB.prepare(
  "SELECT code FROM invite_codes WHERE user_id = ? AND revoked_at IS NULL AND {FENCE}").bind(uid).first();

// 내 초대 코드를 **보장한다**(없으면 만든다). 같은 사람에게 늘 같은 링크가 나가야
// 예전에 보낸 링크가 죽지 않는다. 회전(`POST /friends/code`)은 옛 행에 revoked_at 을 적는다.
//
// ⚠️ **이 함수는 `POST /friends/code/ensure` 에서만 부른다**(2026-08-25 · 위협 68).
//    예전에는 `GET /friends` 가 불렀고, 그래서 목록 조회 하나가 주 D1 에 INSERT 를 냈다 —
//    CSRF 검사는 GET 에 안 걸리므로 **Origin 없이도** 일어나는 쓰기였다(재현 T84).
//    「GET 은 **주 D1 의 사용자 도메인 행**을 안 바꾼다」가 이제 라우트 전수 불변식이다.
//    ⛔ **「두 DB 변경 0건」이라고 쓰지 않는다**(2026-08-25 정정) — 인증된 GET 은 ledger 에
//       **의도적으로** 쓴다(레이트리밋 카운터·요청 임차증). 재지도 않은 것을 0건이라고
//       적으면 나중에 무엇을 더해도 그 이름이 덮는다. ledger 쪽은 허용 목록·상한·정리
//       조건으로 **따로** 잰다(`test-friends` T84-g).
//    ⚠️ **예외는 OAuth 콜백 하나다** — 제공자가 GET 으로 되돌려보내므로 그 자리에서
//       계정·세션이 생긴다. 그 라우트는 Origin 이 아니라 **서명된 state + `shh_t` 왕복
//       쿠키**로 묶인다(T84-b2 가 그 결속을 잰다).
//
// ⚠️ **읽고 나서 쓰는 사이가 열려 있었다.** 두 탭이 동시에 친구 화면을 열면 둘 다 "없다"를
//    읽고 각자 만들었고, 나중 것이 앞 것을 폐기하므로 **먼저 응답을 받은 탭은 이미 죽은 코드를
//    손에 쥐었다** — 그 링크를 받은 사람은 「만료됐거나 잘못됐어요」만 본다.
//    이제 그 경합은 UNIQUE 충돌이 되고, 충돌은 곧 "누가 이미 만들었다"는 신호다.
//    진 쪽은 이긴 쪽의 코드를 그대로 쓴다 — internalUid 가 첫 로그인 경합에 쓰는 것과 같은 무늬다.
async function myCode(env, uid) {
  const had = await liveCode(env, uid);
  if (had) return had.code;
  await env.DB.prepare(
    `INSERT INTO invite_codes (code, user_id, created_at)
     SELECT ?, ?, ? WHERE {FENCE} ON CONFLICT DO NOTHING`)
    .bind(newCode(), uid, Date.now()).run();
  // **DB 에 다시 묻는다.** 내가 넣었는지 남이 넣었는지 가릴 이유가 없다 — 답은 하나뿐이다.
  return (await liveCode(env, uid)).code;
}

async function rotateCode(env, uid) {
  const now = Date.now();
  await env.DB.batch([
    // ⚠️ **지난 회전의 찌꺼기를 여기서 치운다.** 폐기 행을 지우는 자리가 어디에도 없어서
    //    회전할 때마다 영구히 쌓였다(실측: 분당 120행까지). 폐기된 코드로 할 수 있는 일은
    //    아무것도 없다 — 조회가 전부 `revoked_at IS NULL` 이라 있으나 없으나 404 다.
    env.DB.prepare(
      "DELETE FROM invite_codes WHERE user_id = ? AND revoked_at IS NOT NULL AND {FENCE}").bind(uid),
    env.DB.prepare(
      "UPDATE invite_codes SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL AND {FENCE}")
      .bind(now, uid),
    env.DB.prepare(
      `INSERT INTO invite_codes (code, user_id, created_at) SELECT ?, ?, ? WHERE {FENCE}`)
      .bind(newCode(), uid, now),
  ]);
  // ⚠️ **내가 만든 코드가 아니라 지금 살아 있는 코드를 돌려준다.** 두 기기에서 동시에 회전을
  //    누르면 나중 문장이 앞 문장의 코드를 폐기하는데, 그때 각자 자기 코드를 답하면
  //    한쪽은 죽은 코드를 localStorage 에 적고 그 링크를 남에게 보낸다.
  //    (js/friends.js 의 버튼 잠금은 한 탭 안에서만 듣는다 — 두 기기는 못 막는다.)
  return (await liveCode(env, uid)).code;
}

// ── 마스터 계정 ──────────────────────────────────────────────────────────
// 만든 사람의 계정은 무료 벽에 걸리지 않는다. **어느 기기에서 로그인해도** 그래야 하므로
// 브라우저(localStorage)가 아니라 서버가 정한다 — 폰을 바꾸면 로컬 표시는 그냥 사라진다.
//
// 목록은 `wrangler pages secret put MASTER_UIDS` 로 넣는다(쉼표 구분).
// **wrangler.jsonc 에 적지 않는다** — 그 파일은 공개 레포에 올라간다.
// 비어 있으면 아무도 마스터가 아니다(기본값이 안전한 쪽).
//
// ⚠️ 값이 **내부 uid** 로 바뀌었다(예전엔 `kakao:1234567`). 옛 값을 그대로 두면 아무도 마스터가
//    아닌 상태로 조용히 바뀐다. 내 uid 를 찾는 법:
//    `npx wrangler d1 execute shhh-db --remote --command "SELECT id, created_at FROM users"`
const isMaster = (env, uid) =>
  String(env.MASTER_UIDS || "").split(",").map((s) => s.trim()).filter(Boolean).includes(uid);

// 상대 한 사람의 최소 정보(요청을 보낸 직후 등, 목록 조회 없이 한 명만 필요할 때).
// ⚠️ `friendRows()` 와 같은 약속이다: 정지됐거나 나가는 중인 상대의 별명 · 단어 개수는 안 나간다.
//    초대 코드만 아는 사람에게 답하는 자리라, 여기가 새면 친구도 아닌 사람이 본다(2026-12-23 Codex 검토 20).
async function briefOne(env, other, withCount) {
  // 자리 확인과 읽기가 한 문장이다 — 둘로 가르면 그 사이에 정지한 사람의 별명이 나간다.
  const b = bookOf(await env.DB.prepare(
    `SELECT b.words, b.nickname, b.version, b.updated_at FROM books b JOIN users u ON u.id = b.user_id
      WHERE b.user_id = ? AND u.suspended_at IS NULL AND u.leaving_at IS NULL AND {FENCE}`).bind(other).first());
  const out = { uid: other, name: b.name };
  if (withCount) out.count = b.words.length;
  return out;
}

// ── 유지보수 게이트 ──────────────────────────────────────────────────────
// **허용 목록으로 판정한다.** 차단 목록으로 만들면 새 라우트의 기본값이 「통과」가 되어
// 다음 사고가 예약된다(scripts/build.mjs 의 allowlist 와 같은 판단).
//
// 상태가 셋인 이유는 **읽기와 쓰기를 따로 막아야 하기 때문**이다. 주 D1 을 과거로 되돌리면
// 탈퇴한 사람의 `users`·`sessions`·`books`·`friendships` 가 전부 되살아나고, 재삭제가 끝나기
// 전까지 그 사람은 **살아 있는 계정**이다. 그러면 되살아난 세션으로 로그인 상태가 부활하고
// `GET /book` 이 지웠던 단어장을 그대로 돌려준다 — **쓰기를 막는 것만으로는 하나도 못 막는다.**
//
//   maintenance     DB 를 **쓰는** 라우트 전부 차단. 읽기는 허용
//   restore_closed  **넷만 허용**: /health · /ready · /policies · (정적 정책 파일은 Worker 를 안 지난다)
//
// ⚠️ `GET /friends` 는 이제 **쓰기가 아니다**(2026-08-25 · 위협 68). 그런데도 이 목록에
//    넣지 않는다: 허용 목록은 **필요한 최소**로 둔다. 유지보수는 짧은 창이고, 그 동안
//    친구 목록을 못 보는 것은 불편이지만, 목록을 열어 두면 복원으로 되살아난 계정의
//    관계·별명이 재삭제 전에 읽히는 면이 그만큼 넓어진다(위협 36 과 같은 갈래).
const MAINT_READS = [
  [/^\/book$/, "GET"], [/^\/me$/, "GET"], [/^\/friends\/[^/]+\/book$/, "GET"],
];
// ── 클라이언트 호환성 계약 (2026-08-27 · 위협 80) ────────────────────────
// 이미 설치된 PWA 는 옛 화면 코드를 계속 돈다. 화면 쪽 `buildMatches()` 는 **옛 세대에 그 코드
// 자체가 없어서** 옛 PWA 를 막지 못한다 — 그래서 서버가 판정한다.
// 계약을 나르는 방법은 셋이고, **라우트 표가 정한다**:
//   header  앱이 fetch 로 부르는 계정 API — `X-Shh-Build`
//   query   최상위 이동이라 헤더를 못 붙인다(`/login/:provider`) — `?b=`
//   state   제공자가 돌려보내는 자리라 우리가 아무것도 못 붙인다 — **서명된 state 안**
//   null    면제. 정적 화면·상태·정책 — ⛔ **막으면 옛 PWA 가 새 코드를 받을 길이 없어진다**
// ── 옛 설치형 PWA 가 **읽을 수 있는 화면** (2026-08-27 · 위협 83) ────────
//
// 426 을 상태코드로만 돌려주면 top-level navigation 에서는 브라우저가 본문을 그대로 그린다.
// 옛 클라이언트에는 그 응답을 해석할 코드가 없다 — 사용자가 보는 것은 영문 한 줄이거나,
// 콜백에서는 **아무 설명도 없는 `#login=outdated` 조각**이다. 그 화면에서 사용자가 할 수
// 있는 일이 하나도 없다.
//
// 그래서 이 두 자리(`GET /login/:provider` · 콜백 세대 불일치)는 Worker 가 만든 **자립형
// 한국어 HTML** 을 준다.
//
// ⚠️ **자립형이란 새 JS·CSS·서비스워커·바깥 자원을 하나도 안 부른다는 뜻이다.** 옛 PWA 는
//    그것들을 못 받거나 캐시에서 옛 판을 꺼낸다 — 부르는 순간 이 화면도 옛 세대가 된다.
// ⛔ **자동 새로고침·자동 서비스워커 해제를 넣지 않는다.** 옛 캐시를 다시 읽어 고리가 된다.
//    사용자가 누르는 링크 하나만 둔다.
// ⛔ **OAuth code·state·토큰·쿠키를 화면에도 로그에도 싣지 않는다.** 이 화면이 그리는 값은
//    앱 주소와 빌드 식별자뿐이고, 둘 다 이미 공개돼 있다.
//
// ⚠️ **자리를 정하는 것은 헤더가 아니라 경로다**(2026-08-28 · 위협 87). `Accept` 나
//    `Sec-Fetch-Mode` 로 고르면 응답 형식을 클라이언트가 정하게 되고, 라우트마다 적으면
//    갈라진다. `/login/:p` 와 `/cb/:p` 는 **언제나** 브라우저가 주소창으로 들어오는 자리다.
//    (`/exchange/:p` 는 앱이 `fetch` 로 부르므로 여기 없다 — 거기는 JSON 계약이다.)
export const isNavPath = (p) => /^\/(?:login|cb)\//.test(p);

// 자립형 안내 화면 **한 벌**. 갱신 안내(426)와 폐쇄 안내(503)가 같은 틀을 쓴다 —
// 두 벌로 만들면 한쪽만 고치는 날 다른 쪽이 다시 raw JSON 이 된다.
// ⚠️ **제목도 `h1` 에서 온다**(2026-08-28 · 실브라우저에서 잡았다). 고정 문자열로 두었더니
//    「계정 기능이 아직 열리지 않았어요」 화면의 탭 제목이 **「앱을 업데이트해 주세요」**였다 —
//    사용자는 그 글자를 탭과 방문 기록에서 보고 앱을 지웠다 깔았다 하게 된다.
const noticePage = (env, { status, h1, para, steps = false, headers = {} }) => {
  // ⚠️ `appOrigin()` 은 값이 없거나 모양이 다르면 **`null`** 을 돌려준다. 그대로 쓰면
  //    화면에 `null/` 이 박혀 **누를 수는 있는데 아무 데도 안 가는 링크**가 된다 —
  //    이 화면의 유일한 쓸모가 그 링크다. 모를 때는 **같은 호스트의 루트**로 보낸다.
  const home = appOrigin(env) || "";
  const body = `<!doctype html><html lang="ko"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${h1} · shhh!</title>
<style>
:root{color-scheme:light dark}
*{box-sizing:border-box}
body{margin:0;padding:24px 20px;font:16px/1.7 -apple-system,BlinkMacSystemFont,"Apple SD Gothic Neo",
  "Noto Sans KR",sans-serif;background:#fbfaf8;color:#241f1a}
main{max-width:26rem;margin:0 auto}
h1{font-size:1.35rem;line-height:1.4;margin:0 0 12px}
p{margin:0 0 14px;word-break:keep-all;overflow-wrap:anywhere}
a.go{display:block;text-align:center;padding:14px 16px;border-radius:12px;background:#241f1a;
  color:#fbfaf8;text-decoration:none;font-weight:700;margin:20px 0 24px}
ol{margin:0 0 8px;padding-left:1.2em}
li{margin-bottom:6px}
small{display:block;margin-top:24px;color:#7a6f66;font-size:.8rem;word-break:break-all}
@media (prefers-color-scheme:dark){body{background:#17140f;color:#efe9e0}
  a.go{background:#efe9e0;color:#17140f}small{color:#9a8f85}}
</style></head><body><main>
<h1>${h1}</h1>
<p>${para}</p>
<a class="go" href="${home}/">최신 화면 열기</a>
${steps ? `<p><b>홈 화면에 설치해 두셨다면</b></p>
<ol>
<li>이 화면을 닫아 주세요.</li>
<li>설치된 앱을 완전히 종료했다가 다시 열어 주세요.</li>
<li>그래도 같으면 아래 주소를 브라우저에서 직접 열어 주세요.</li>
</ol>
<p>${home}/</p>` : ""}
<small>build ${BUILD_ID}</small>
</main></body></html>`;
  return new Response(body, {
    status,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "no-referrer",
      // 이 화면은 자기 안의 style 말고는 아무것도 안 쓴다. 그 사실을 정책으로도 적는다.
      "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; "
        + "img-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
      ...headers,
    },
  });
};

// 옛 세대라 진행할 수 없다.
const updatePage = (env, why) => noticePage(env, {
  status: 426, h1: "앱이 오래된 판이에요", steps: true,
  para: `지금 열려 있는 화면이 서버가 아는 판보다 오래됐어요. 그래서 ${why} 진행할 수 없어요. `
    + "아래 버튼으로 최신 화면을 열어 주세요.",
});
// 이 배포는 계정 기능이 아직 안 열렸다(엣지 방어·ledger·시크릿 중 무엇이 없는지는 **안 말한다**).
// ⚠️ 옛 판이 아니라 **서버가 닫혀 있는 것**이므로 갱신 절차를 적지 않는다 — 적으면 사용자가
//    앱을 지웠다 깔았다 하며 고치려 든다.
const closedPage = (env) => noticePage(env, {
  status: 503, h1: "계정 기능이 아직 열리지 않았어요",
  para: "로그인과 회원가입은 아직 준비 중이에요. 단어 찾아보기는 그대로 쓰실 수 있어요. "
    + "조금 뒤에 다시 눌러 주세요.",
  headers: { "Retry-After": "3600" },
});
// 콜백이 끝까지 못 갔다. **최상위 이동 전용**이다(앱이 부르는 자리는 JSON 계약을 그대로 쓴다).
// ⚠️ 전에는 `new Response(msg, { status })` — charset 도 링크도 없는 평문 한 줄이었다.
//    브라우저가 그 글자를 그대로 그리고, 사용자에게는 앱으로 돌아갈 길이 없었다(위협 87).
const loginFailPage = (env, msg, status) => noticePage(env, {
  status, h1: "로그인을 마치지 못했어요",
  para: `${msg || "로그인을 끝내지 못했어요."} 아래 버튼으로 앱을 다시 열고 처음부터 해 주세요.`,
});
// 유지보수·복원 중이다. 무엇을 왜 하는지는 말하지 않는다.
const maintPage = (env) => noticePage(env, {
  status: 503, h1: "잠시 점검 중이에요",
  para: "계정 기능을 잠깐 멈춰 두었어요. 조금 뒤에 다시 열어 주세요.",
  headers: { "Retry-After": "60" },
});

export const BUILD_HEADER = "x-shh-build";
// 손님 종류마다 대조할 번호(설계서 §4-11). 웹 번호는 빌드가 만들고, 앱 번호는 사람이 올린다.
const CONTRACT = Object.freeze({ web: BUILD_ID, app: API_VERSION });
// 앱 복귀 문(`/app/return`)도 어느 저장소를 안 만지는 고정 화면이라 늘 열려 있다.
const ALWAYS_OPEN = [/^\/health$/, /^\/ready$/, /^\/policies$/, new RegExp(`^${APP_RETURN_PATH}$`)];

// ⚠️ **모드별 허용을 전부 적는다.** 예전에는 마지막 줄이 `return MAINT_READS.some(...)` 이라
//    **모르는 모드의 기본값이 「읽기 허용」**이었다 — `unbound`(ledger 미바인딩)가 그 자리로
//    떨어지면 `GET /book` 이 열린다. 아는 모드만 열고 나머지는 전부 닫는다.
export function maintenanceAllows(mode, path, method) {
  if (ALWAYS_OPEN.some((re) => re.test(path))) return true;
  if (mode === "open") return true;
  if (mode === "maintenance") return MAINT_READS.some(([re, m]) => m === method && re.test(path));
  return false;   // restore_closed · unbound · 모르는 모드 — **기본값이 차단**이다
}

// 게이트가 막았을 때 밖으로 말하는 상태. `unbound` 를 그대로 말하면 인증 없는 응답이
// "이 배포는 ledger 가 안 붙었다"를 알려주는 셈이 된다 — 그건 설정 정보다.
const publicMode = (m) => (m === "open" || m === "maintenance" || m === "restore_closed" ? m : "unknown");

// ── 라우트 분류 — **DB 를 만지기 전에** 판정한다 ─────────────────────────
//
// 왜 앞으로 왔나(2026-08-19 실측): 임차증을 게이트 바로 뒤에서 **무조건** 땄기 때문에
// `POST /이런건없다` 하나가 ledger 에 INSERT + DELETE 를 남겼다. 인증도 필요 없었다 —
// 아무나 없는 주소를 두드려 우리 D1 쓰기 할당량(하루 10만)을 태울 수 있었고, 그게 바닥나면
// 정상 사용자의 저장이 먼저 죽는다. `/login/kakao` 도 같았다: 302 하나와 서명 하나뿐이라
// 주 D1 을 한 줄도 안 만지는데 임차증 쓰기 두 번이 났다.
//
// 여기서 걸러진 요청은 **주 D1·ledger 어느 쪽에도 한 줄도 쓰지 않는다.**
//
//   lease   주 D1 을 만지나(사용자 데이터) — 만지면 임차증 하나를 든다. 리미터 카운터는
//           **ledger D1** 이라 이 판정에 안 들어간다(2026-08-20 · 위협 49)
//   bucket  레이트리밋 버킷. **라우트 하나에 하나다** — 둘을 걸면 요청 하나가 두 번 세어져
//           D1 쓰기가 두 배가 된다(POST /friends 가 write + friends 로 실제 그랬다)
//   auth    살아 있는 세션이 필요한가. 필요하면 **DB 를 만지기 전에** 세션 envelope 서명을
//           확인하고, 우리 것이 아니면 그 자리에서 401 이다(2026-08-22 · 결정 4 · 위협 54).
//           ⚠️ 이건 인증이 아니라 **값싼 문**이다 — 통과해도 `whoAmI()` 가 그대로 돈다
const PROVIDER_RE = Object.keys(P).join("|");
const ROUTES = [
  [/^\/health$/, ["GET"], false, null, false, null],
  [/^\/ready$/, ["GET"], false, null, false, null],
  [/^\/policies$/, ["GET"], false, null, false, null],
  // 로그인 시작. **DB 를 아예 안 만진다** — 302 하나와 서명 하나다(그래서 세지도 않는다).
  // 모르는 제공자 이름은 여기서 안 걸린다 = 알 수 없는 라우트 = 404, 쓰기 0건.
  [new RegExp(`^/login/(?:${PROVIDER_RE})$`), ["GET"], false, null, false, "query"],
  // 가입 5 — 사람 확인 창구(조각 ③). 통과한 표의 지문을 주 D1 에 적는다(결정30-가). 세션이 없다.
  [/^\/signup\/human$/, ["POST"], true, "signup", false, "header"],
  // 가입 6 — 본인확인 창구(조각 ② · 결정16-다: 가입 5 ~ 8 이 가입 칸 하나를 분당 40 으로 같이 쓴다). 세션이 없다.
  [/^\/signup\/idv$/, ["POST"], true, "signup", false, "header"],
  [/^\/signup\/terms$/, ["POST"], false, "signup", false, "header"],
  [/^\/signup\/finish$/, ["POST"], true, "signup", false, "header"],
  [new RegExp(`^/(?:cb|exchange)/(?:${PROVIDER_RE})$`), ["GET"], true, "login", false, "state"],
  // 앱 다리. 복귀 문은 앱이 깔려 있으면 운영체제가 가로채 여기까지 오지 않는다 — 아무 저장소도 안 만진다.
  [new RegExp(`^${APP_RETURN_PATH}$`), ["GET"], false, null, false, null],
  // 번호표 → 세션. 세션이 없는 자리이고, 세션을 만드는 자리라 버킷은 로그인과 같다.
  [new RegExp(`^${APP_SESSION_PATH}$`), ["POST"], true, "login", false, "header"],
  [/^\/session$/, ["DELETE"], true, "write", true, "header"],
  [/^\/book$/, ["GET"], true, "read", true, "header"],
  [/^\/book$/, ["PUT"], true, "write", true, "header"],
  [/^\/me$/, ["GET"], true, "read", true, "header"],
  [/^\/me$/, ["PUT", "DELETE"], true, "write", true, "header"],
  // 개인정보 열람 — **자기 계정만.** 세션의 uid 만 쓰고 입력에서 uid 를 받지 않는다.
  [/^\/me\/nickname$/, ["PUT"], true, "write", true, "header"],
  [/^\/me\/export$/, ["GET"], true, "read", true, "header"],
  // 처리정지. 로그아웃(`DELETE /session`)과 **다른 라우트다** — 같은 자리에 두면 화면도
  // 문서도 둘을 같은 것으로 쓰게 된다(그게 이번에 고친 그 결함이다).
  [/^\/me\/suspend$/, ["POST"], true, "write", true, "header"],
  // 재개. **세션이 없다**(정지가 세션을 전부 끊었다) — 그래서 `auth:false` 이고, 신원은
  // 1회용 재개 티켓 쿠키가 말한다. 세션을 새로 만드는 자리라 버킷은 로그인과 같다.
  [/^\/me\/resume$/, ["POST"], true, "login", false, "header"],
  [/^\/friends$/, ["GET"], true, "read", true, "header"],
  [/^\/friends$/, ["POST"], true, "friends", true, "header"],
  // 초대 코드 **최초 생성**. 회전과 갈라 둔다 — 회전은 남에게 보낸 링크를 죽이는 파괴적
  // 행위라 실수로 불려서는 안 되고, 생성은 멱등이라 한도도 다르다(위협 68).
  [/^\/friends\/code\/ensure$/, ["POST"], true, "write", true, "header"],
  [/^\/friends\/code$/, ["POST"], true, "rotate", true, "header"],
  [/^\/friends\/[^/]+\/book$/, ["GET"], true, "read", true, "header"],
  [/^\/friends\/[^/]+$/, ["PUT", "DELETE"], true, "write", true, "header"],
];

// 표가 실제로 쓰는 버킷 전부. 테스트가 이것과 `RL_MAX` 를 대조한다 — 표에 새 버킷을 적고
// 한도 등록을 잊으면 `rlMax()` 가 던지므로, 그 실패를 사용자가 아니라 테스트가 먼저 본다.
export const routeBuckets = () => [...new Set(ROUTES.map(([, , , b]) => b).filter(Boolean))];
// 세션이 필요한 (경로, method) 쌍 전부. 테스트가 이것과 실제 401 동작을 대조한다 — 표에
// `auth:true` 를 적고 코드가 안 보면, 그 라우트만 값싼 문 밖에 남는다.
// **method 별로 펼친다**: 한 줄이 `["PUT","DELETE"]` 를 함께 담으므로, 줄 수를 세면
// 실제로 열려 있는 자리보다 적게 세게 된다.
export const authRoutes = () =>
  ROUTES.filter(([, , , , a]) => a).flatMap(([, ms]) => ms.map((m) => m));
// 표의 크기. 테스트가 「대표 경로 목록이 표를 전부 덮었나」를 이 값으로 확인한다 —
// 라우트를 더하고 목록에 안 적으면 그 라우트만 검사 밖에 남는다.
export const routeCount = () => ROUTES.length;
// 표 전체를 읽기 전용으로 내준다. 검사가 소스를 정규식으로 파싱하면 정규식 리터럴 안의
// 괄호 하나에 조용히 몇 줄을 빠뜨린다(실제로 겪었다) — 표는 표가 답한다.
export const routeTable = () =>
  ROUTES.map(([re, methods, lease, bucket, auth, compat]) =>
    ({ src: String(re), methods: [...methods], lease, bucket, auth, compat }));
// 이 (method, path) 가 어떤 방식으로 빌드 계약을 나르나. 모르는 라우트는 `undefined`.
export const compatMode = (method, path) => {
  const rt = routeFor(method, path);
  return rt ? rt.compat : undefined;
};

// 모르는 경로·허용되지 않은 method 는 `null`. 부르는 쪽은 그때 **아무것도 하기 전에** 404 다.
export function routeFor(method, path) {
  // `HEAD` 는 `GET` 과 같은 라우트다. 런타임이 본문을 떼고 보내므로 판정을 갈라 둘 이유가 없고,
  // 가르면 `curl -sI` 로 확인하라고 적어 둔 절차(worker/SETUP.md)가 404 를 받는다.
  const m = method === "HEAD" ? "GET" : method;
  for (const [re, methods, lease, bucket, auth, compat] of ROUTES) {
    if (methods.includes(m) && re.test(path)) return { lease, bucket, auth, compat };
  }
  return null;
}

// 로그에 남길 경로. **id 자리를 지운다.** `/friends/<uid>` 를 그대로 찍으면 운영 로그가
// "누가 누구와 친구인가"의 기록이 된다 — 우리가 안 받기로 한 정보를 로그가 대신 모으는 꼴이다.
// export 하는 이유는 테스트가 이 규칙을 직접 재기 위해서다.
export const pathTemplate = (p) =>
  p.replace(/^\/api/, "").replace(/^\/friends\/(?!code(?:\/|$))[^/]+/, "/friends/:id");

// 요청 하나에 한 줄(구조화 로그). 문 · 답의 묶음 · 걸린 시간뿐이고 누구인지는 싣지 않는다.
// 모르는 주소는 원문을 찍지 않는다. 답 번호는 429 말고는 묶음(4xx)만 찍는다 — 본인확인 문의 403 이
// 그대로 나가면 「만 14세 미만이라 막았다」가 기록에 드러난다(결정 ㉦).
export function requestLine(req, status, ms) {
  const path = new URL(req.url).pathname.replace(/^\/api/, "").replace(/\/$/, "");
  const known = routeFor(req.method, path);
  return JSON.stringify({ ev: "req", door: known ? `${req.method} ${pathTemplate(path)}` : "other",
    answer: status === 429 ? "429" : `${Math.floor(status / 100)}xx`, ms });
}

// 임차증을 **따지 않는** 라우트(위 표의 `lease:false`). 그 근거는 셋을 다 만족해야 한다:
//   ① 주 D1 을 읽지도 쓰지도 않는다(리미터 카운터는 2026-08-20 에 ledger 로 갔다)
//   ② 복원 중에도 답해야 한다 — 운영자가 상태를 볼 수단이 이것뿐이다
//   ③ 읽기 전용이라 복원본을 오염시킬 수 없다
//
//   /health         설정이 있나 없나만. DB 를 아예 안 본다
//   /ready          **운영자 키가 있을 때만** `COUNT(*)` 집계를 본다. 행 내용은 읽지 않는다.
//                   키가 없으면 어느 DB 도 안 만진다(2026-08-22 · 위협 56). 여기서 임차증을
//                   따면 `restore_closed` 에서 획득이 거부돼 운영자가 상태를 못 보게 된다
//   /policies       우리가 빌드에 박은 상수. DB 를 안 본다
//   /login/:제공자  302 와 서명 하나. **우리 카운터는 세지 않는다**(위 표의 bucket 이 null 인
//                   이유). 엣지 사전 거름은 `route` 키로 센다 — 층이 다르고 겹치지 않는다

// 정리 크론이 **연속 몇 번** 실패하면 경보인가. 1~2회는 D1 의 일시 오류로도 난다 —
// 그때마다 경보하면 사람이 경보를 무시하게 되고, 그게 진짜 고장을 지나치는 길이다.
// 3회면 한 시간 주기로 세 시간이라, 저절로 낫는 종류가 아니다(설계서 C11).
const CLEANUP_FAIL_ALERT = 3;

export default {
  // 전역 예외 그물. 아래 어디서 던져도 제공자 응답·스택이 사용자에게 새지 않고 500 한 줄로 끝난다.
  //
  // **요청 임차증의 수명이 여기 있다**(결정 A′, 2026-08-18). 라우트 안이 아니라 여기인 이유:
  // 라우트에는 `return` 이 수십 개고, 그중 하나라도 해제를 빠뜨리면 활성 수가 영원히 0 이 안 된다.
  // 가장 바깥 `finally` 하나면 던져서 나가든 일찍 돌아가든 반드시 지나간다.
  async fetch(req, env) {
    const url = new URL(req.url);
    // Pages Functions 아래에선 주소가 `/api/book` 으로 온다. **접두어만 여기서 벗기고**
    // 라우트 문자열은 `/book` 그대로 둔다 — scripts/test-friends.mjs 가 그 이름으로 부른다.
    const path = url.pathname.replace(/^\/api/, "").replace(/\/$/, "");
    if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: cors(env, req) });

    // ── 0-0. 이 주소가 실제로 있나 ──
    // **게이트·임차증·리미터보다 먼저다.** 셋 다 DB 를 쓰므로, 없는 주소가 그 앞을 지나가면
    // 인증 없는 요청 하나가 주 D1·ledger 에 쓰기를 만든다(2026-08-19 실측 · 아래 ROUTES 주석).
    // 여기서 돌아가는 응답은 어느 DB 도 만지지 않는다.
    const rt = routeFor(req.method, path);
    if (!rt) return new Response("shhh! api", { status: 404, headers: cors(env, req) });

    // ── 0-0-1-1. **클라이언트 호환성 계약** (2026-08-27 · 위협 80) ──
    //
    // 이미 설치된 PWA 는 옛 화면 코드를 계속 돈다. 화면 쪽 대조(`buildMatches()`)는 **옛 세대에
    // 그 코드가 없어서** 옛 PWA 를 막지 못한다 — 판정이 서버에 있어야 실효가 있다.
    //
    // ⚠️ **자리가 곧 계약이다**: 라우트 판정 **뒤**(없는 주소는 그냥 404), 그리고 **남용 방어·
    //    게이트·인증·제공자 호출·D1/ledger 접근 전부의 앞**. 그래서 옛 클라이언트는 자원을 한
    //    줄도 태우지 못한다.
    // ⚠️ **2026-08-28 에 남용 방어보다 앞으로 옮겼다**(위협 87). 뒤에 있을 때는 **지금 라이브와
    //    같은 폐쇄 구성**(`EDGE_GUARD` 없음)에서 옛 PWA 가 이 안내에 **아예 닿지 못했다** —
    //    받는 것은 raw JSON 503 이었고 최상위 이동이라 그 글자가 화면에 그대로 그려졌다.
    //    ⛔ **게이트를 우회시키는 것이 아니다.** 여기서 나가는 응답은 426 하나뿐이고, 값이
    //       **맞으면 그대로 아래 남용 방어로 떨어진다**(`test-deploy-matrix` D2 가 전수로 잰다).
    //    ⚠️ 대가: 계약이 안 맞는 요청은 엣지 사전 거름 카운터를 지나지 않는다. 그 응답은 DB 를
    //       한 줄도 안 만지는 고정 화면이라 없는 주소의 404 와 같은 비용이고, WAF 모드에서는
    //       엣지가 Worker 앞에 있어 그대로 센다.
    // ⚠️ **`state` 방식(콜백)은 예외다** — 그 값은 제공자가 돌려보내는 자리에 있어서 여기서
    //    볼 수 없고, 핸들러 안에서 본다. 그 앞에 리미터와 임차증이 이미 지나가므로 **ledger
    //    쓰기 둘은 난다.** 지키는 것은 「제공자 호출과 주 D1 쓰기 앞」이다(`test-compat` C6).
    // ⚠️ **인증이 아니다.** 값은 공개돼 있고 흉내낼 수 있다 — 막는 것은 옛 클라이언트이지
    //    공격자가 아니다. 인증·CSRF·readiness·EDGE_GUARD 는 각자 그대로 막는다.
    // ⚠️ `state` 방식(콜백)은 여기서 안 본다 — 제공자가 돌려보내는 자리라 헤더도 쿼리도
    //    우리 것이 아니다. 서명된 state 안의 값을 **제공자 호출 앞에서** 대조한다(아래 2a·2b).
    if (rt.compat === "header" || rt.compat === "query") {
      const claim = (header, query) => (rt.compat === "header" ? req.headers.get(header) : url.searchParams.get(query));
      const web = claim(BUILD_HEADER, "b"), app = claim(APP_FIELD, APP_FIELD);
      // 두 칸을 다 적어 온 요청은 **대조하지 않고** 돌려보낸다(PWA3-30a) — 어느 한쪽으로 골라 읽으면
      // 잘못 붙인 쪽이 조용히 다른 손님이 된다.
      if (web !== null && app !== null)
        return isNavPath(path) ? loginFailPage(env, "형식이 올바르지 않아요.", 400)
          : json(env, req, { error: "형식이 올바르지 않아요" }, 400);
      // 앱 칸이 있으면 앱 번호와, 아니면 웹 번호와 대조한다. 번호표 창구는 앱만 오므로 늘 앱 번호다.
      const want = app !== null || path === APP_SESSION_PATH ? "app" : "web";
      if ((want === "app" ? app : web) !== CONTRACT[want]) {
        // 426 Upgrade Required. 화면이 「앱을 새로고침해 주세요」로 바꿔 말한다.
        // ⛔ 응답에 서버 세대 말고는 아무것도 싣지 않는다.
        const msg = "앱이 오래된 판이에요. 새로고침하거나 앱을 다시 열어 주세요";
        // 최상위 이동이면 브라우저가 본문을 그대로 그린다 — 사람이 읽을 화면을 준다.
        // 나머지(계정 API)는 화면 코드가 받아 자기 말로 바꾼다.
        return isNavPath(path)
          ? updatePage(env, "로그인을")
          : json(env, req, { error: msg, updateRequired: true, build: CONTRACT[want] }, 426);
      }
    }

    // ── 0-0-1. 남용 방어가 준비됐나 ──
    // **게이트보다도 먼저다** — 게이트는 ledger 를 읽고, 그 질의부터가 우리가 막으려는 비용이다.
    // 여기서 돌아가는 응답은 **어느 DB 도 만지지 않는다**(T65-a·T67-a 가 두 저장소를 잰다).
    // 열어 두는 것은 상태를 보는 셋뿐이다 — 운영자가 무엇이 덜 됐는지 볼 수단이 그것뿐이다.
    // ⚠️ `GET /login/:provider` 도 닫는다. 열어 두면 제공자까지 갔다가 콜백에서 죽는다.
    // ⚠️ 응답에 「무엇이 없다」를 쓰지 않는다 — 인증 없이 열린 자리에 설정 정보를 흘리지 않는다.
    const open = ALWAYS_OPEN.some((re) => re.test(path));
    if (!open) {
      const mode = guardMode(env);
      if (!guardOpens(mode)) return guardClosed(env, req, path);
      // ⚠️ **호스트 잠금은 `waf` 모드의 짝이다.** WAF 규칙은 우리 존에만 걸리므로
      //    `*.pages.dev` 로 오는 요청은 규칙을 **통째로 건너뛴다** — 그 우회로를 열어 두면
      //    「WAF 를 붙였다」가 계정 API 에 대해 거짓이 된다(위협 55).
      //    정적 화면까지 막지는 못한다(그건 Pages 가 준다). 막는 것은 **계정 API** 다.
      if (mode === "waf" && url.host !== wafHost(env))
        return json(env, req, { error: "이 주소에서는 계정 기능을 쓸 수 없어요" }, 403);
      // 엣지 사전 거름. 버킷이 없는 계정 라우트(`/login/:provider`)도 **엣지에서는 센다** —
      // 우리 카운터의 이중 집계(2026-08-16 사고)와 다른 층이라 겹치지 않는다.
      const edge = await edgeVerdict(env, req, rt.bucket || "route");
      if (edge === BROKEN) return guardClosed(env, req, path);
      if (edge === OVER) return tooMany(env, req);
    }

    // ── 0-0-2. 우리가 발급한 쿠키인가 — **CPU 만 쓴다** ──
    // (2026-08-22 · 사용자 결정 4 · 위협 54) 순서가 고정이다:
    //   요청 → **envelope 검증** → 경로별 인증 요구 → 내부 제한기·임차증 → D1 세션·사용자 → 처리
    // 왜 이 자리인가: 리미터도 임차증도 인증보다 앞이어야 하고(위협 47·49), 그러면 쿠키 없는
    // 요청과 매번 다른 위조 쿠키가 요청마다 지속 저장소 쓰기를 낸다 — 실측 IP 100개 × 1회에
    // **ledger 쓰기 300건**(T67-c). 서명은 DB 없이 볼 수 있으므로 그 비용을 **0** 으로 만든다.
    // ⚠️ **이 통과는 인증이 아니다.** 아래 `whoAmI()` 가 그대로 돌아 폐기·만료·세대·계정 존재를
    //    D1 에서 최종 판정한다. 여기서 하는 말은 「이건 우리가 만든 쿠키다」 하나뿐이다.
    // ⚠️ 키가 없으면 **검증할 수 없다** — 통과시키지 않는다(계정 라우트는 어차피 열 수 없다).
    if (rt.auth) {
      if (!env.SESSION_ENVELOPE_KEY) return guardClosed(env, req, path);
      if (!(await envelopeOk(env, readCookie(req))))
        return json(env, req, { error: "로그인이 필요해요" }, 401);
    }

    // ── 0-1. 유지보수 게이트 ──
    // **리미터(`countVerdict`)보다 먼저** 온다. 뒤에 두면 게이트가 닫힌 뒤에도 카운터가 쓴다.
    // **세션 인증(`whoAmI`)보다도 먼저** 온다 — `restore_closed` 에서 인증을 한 번이라도
    // 시도하면 되살아난 `sessions` 행을 조회하게 되고, 그 결과가 타이밍·오류로 새어 나간다.
    // ⚠️ ledger 질의가 **실패하면 막는다.** 그건 「열려 있다」가 아니라 「모른다」이고,
    //    모를 때 게이트를 여는 것은 게이트가 없는 것과 같다.
    // ⚠️ 질의가 실패해도 `/health`·`/ready`·`/policies` 는 답해야 한다 — 운영자가 「무엇이
    //    고장 났나」를 볼 수단이 그것뿐이고, 셋 다 게이트와 무관하게 늘 열린 자리다.
    //    나머지는 아래 `maintenanceAllows` 가 `unknown` 을 막는다(모르면 닫는다).
    // ⚠️ **`ALWAYS_OPEN` 셋은 여기서 게이트를 읽지 않는다**(2026-08-22 · 위협 56).
    //    `maintenanceAllows()` 가 어느 모드에서도 셋을 열어 주므로 그 질의는 판정을 바꾸지
    //    않는데, 인증 없이 열린 자리라 **요청 수만큼 ledger 읽기가 늘었다.** 모드가 필요한
    //    것은 `/ready` 하나뿐이고, 거기서는 **운영자 키를 확인한 뒤에** 스스로 읽는다.
    let gate = null;
    if (!open) {
      try {
        gate = await readMode(env);
      } catch {
        gate = { mode: "unknown", epoch: 0, bound: !!env.LEDGER };
      }
    }
    if (gate && !maintenanceAllows(gate.mode, path, req.method)) {
      // 무엇을·왜 복원하는지는 말하지 않는다. 「지금 안 된다」와 「언제 다시 와라」만 말한다.
      // ⚠️ 최상위 이동이면 화면이다(위협 87) — 상태코드는 그대로 503 이다.
      return isNavPath(path) ? maintPage(env)
        : json(env, req, { error: "잠시 점검 중이에요. 조금 뒤에 다시 열어주세요", mode: publicMode(gate.mode) },
          503, { "Retry-After": "60" });
    }

    // ── 0-1-0. 레이트리밋 ──
    // **임차증보다 먼저다.** 뒤에 두면 429 를 돌려주는 요청도 임차증을 하나 따고 놓아
    // ledger 에 쓰기 둘(INSERT+DELETE)을 남긴다 — 요청 수에 상한이 없으니 쓰기에도 상한이
    // 없었다(2026-08-19 재현 R5: 위조 쿠키 200회 → ledger 400 쓰기, 인증도 필요 없었다).
    // 옛 T53 은 「요청당 정확히 둘」을 확인하고 **「유한한 상한」이라 적었다.** 요청 수가
    // 무제한이면 요청당 상수는 상한이 아니다.
    //
    // ⚠️ **인증(`whoAmI`)보다도 먼저다.** 인증을 먼저 하면 그 조회가 임차증 밖에서 일어난다.
    //    그래서 셀 수 있는 신원은 IP 하나뿐이다(위 `limited` 의 주석).
    // ⚠️ 리미터 카운터는 **ledger D1** 이다(2026-08-20 · 위협 49). 이 자리는 임차증 **밖**이라
    //    주 D1 이었을 때는 「drained:true 뒤의 주 D1 쓰기」가 났다(T62). 지금 이 갈래가 만지는
    //    것은 ledger 뿐이고, 그 UPSERT 는 게이트를 **같은 문장의 WHERE 로** 들고 있다 —
    //    전환 뒤에 깨어난 요청은 0행을 쓰고 막히는 쪽으로 끝난다.
    if (rt.bucket) {
      const v = await countVerdict(env, req, rt.bucket);
      if (v === BROKEN) return guardClosed(env, req, path);
      if (v === OVER) return tooMany(env, req);
    }

    // ── 0-1-1. 요청 임차증 ──
    // 세션 인증보다 **먼저** 딴다. 인증이 먼저 지나가면 `sessions`·`users` 조회가 추적 밖이다.
    // ⚠️ **여기에 `if (!env.LEDGER)` 를 따로 두지 않는다**(2026-08-19에 지웠다). 그 줄은
    //    「두 번째 자물쇠」라고 적혀 있었지만 **도달할 수 없는 코드**였다: 바인딩이 없으면
    //    `readMode()` 가 `unbound` 를 돌려주고, `lease:true` 인 라우트는 위 게이트가 **전부**
    //    503 이다(`ALWAYS_OPEN` 셋은 `lease:false` 다). 전체 스위트를 계측해도 도달 0회였다.
    //    관측할 수 없는 방어는 통과 항목으로 세면 안 된다 — 세는 순간 「자물쇠가 둘」이라는
    //    거짓 안전감만 남는다. 같은 보장을 **관측 가능한 형태로** T8-a1 이 전수로 잰다
    //    (`lease:true` 인 라우트 전부에 대해 `maintenanceAllows(unbound, …) === false`).
    //    바인딩이 없는 채로 여기 오면 아래 `acquireLease` 가 던지고 같은 503 이 나간다.
    let lease = null;
    if (rt.lease) {
      try {
        lease = await acquireLease(env, LEASE_MODES_REQUEST);
      } catch {
        return isNavPath(path) ? maintPage(env)
          : json(env, req, { error: "잠시 점검 중이에요", mode: "unknown" }, 503,
            { "Retry-After": "60" });
      }
      if (!lease)
        return isNavPath(path) ? maintPage(env)
          : json(env, req, { error: "잠시 점검 중이에요. 조금 뒤에 다시 열어주세요", mode: publicMode(gate.mode) },
            503, { "Retry-After": "60" });
    }

    // ⚠️ **여기부터 주 D1 은 fence 를 지난다**(2026-08-25 · 원칙 1·3). lease 를 든 요청은
    //    감싼 env 를 받고, 그 env 로 나가는 모든 문장은 `{FENCE}` 를 들고 있어야 한다.
    //    감싸지 않은 raw env 로 그 SQL 을 보내면 `{FENCE}` 가 그대로 나가 **SQL 오류로 죽는다** —
    //    조용한 우회가 아니라 시끄러운 실패다.
    //    lease 가 없는 라우트(`/health`·`/ready`·`/policies`·로그인 시작)는 사용자 데이터를
    //    만지지 않으므로 감싸지 않는다(그 넷은 ROUTES 에서 `lease:false` 다).
    const denv = lease ? withFence(env, lease) : env;
    try {
      return await route(req, denv, { url, path, gate, lease, rt });
    } catch (e) {
      // fence 불일치는 **사용자 오류가 아니다.** 그 사이에 유지보수 전환이 있었다는 뜻이라
      // 503 으로 답하고 다시 오게 한다. 이 요청이 쓴 것은 없다(문장 안의 술어가 막았다).
      if (e instanceof FenceMismatch)
        return isNavPath(path) ? maintPage(env) : json(env, req, { error: "잠시 점검 중이에요. 조금 뒤에 다시 시도해 주세요" }, 503,
          { "Retry-After": "60" });
      // 행위자가 사라졌다 — 이 요청이 인증된 뒤에 정지·로그아웃·탈퇴가 **완료됐다**는 뜻이다.
      // ⛔ 이 요청은 아무것도 쓰지 않았다(문장 안의 술어가 막았다).
      // 답은 **같은 사람이 요청을 한 번 더 보냈을 때 받는 답과 같다** — 그래야 화면이
      // 경합인지 아닌지에 따라 다른 말을 하지 않는다. 내부값은 싣지 않는다.
      if (e instanceof ActorGone)
        return e.reason === "suspended"
          ? json(env, req, { error: "처리정지 중인 계정이에요. 다시 시작하시려면 로그인해 주세요",
                             suspended: true }, 403)
          : json(env, req, { error: "로그인이 필요해요" }, 401);
      // ⚠️ **경로를 그대로 찍지 않는다.** `/friends/<uid>` 에는 계정 id 가 들어 있어서
      //    운영 로그가 곧 "누가 누구와 친구인가"의 기록이 된다. 고치는 데 필요한 건 어느 **종류**의
      //    요청이 죽었나뿐이라 id 자리를 `:id` 로 바꿔 찍는다. 예외 메시지도 200자에서 자른다
      //    (제공자 응답이 통째로 실려 오는 경우가 있다).
      console.log("[error]", pathTemplate(new URL(req.url).pathname), logSafe(e && e.message, 200));
      // Pages 는 위 줄을 **저장하지 않는다**(켜 놓고 보는 동안에만 보인다). 어느 문이 몇 번 죽었는지만 장부에 남긴다.
      // 죽은 요청 하나가 쓰기를 하나 더 낸다. 여기 오는 요청은 이미 횟수 제한을 지났으므로 늘어나는 양도 그 안이다.
      await tally(env, "error", pathTemplate(url.pathname));
      // 최상위 이동이면 기계용 본문을 그리지 않는다([R-APP-11] · PWA3-25). 표를 못 읽은 실패와 **같은 화면**이고,
      // 표를 읽은 뒤에 던졌어도 손님 종류는 「알 수 없음」 한 값으로 남긴다(시험 155a · 155f).
      if (/^\/(?:cb|exchange)\//.test(path)) console.log("[auth] exception guest=unknown");
      if (isNavPath(path)) return loginFailPage(env, AUTH_FAIL.state_invalid.m, 500);
      return json(env, req, { error: "잠시 문제가 생겼어요" }, 500);
    } finally {
      // ⚠️ **여기가 유일한 해제 자리다.** 해제에 실패해도 삼킨다 — 사용자 응답을 바꿀 이유가 없고,
      //    남은 행은 만료 뒤 `stale` 로 세어져 **복원을 계속 막는다**(그게 맞는 실패 방향이다).
      if (lease) { try { await releaseLease(env, lease); } catch { /* stale 로 남아 복원을 막는다 */ } }
    }
  },
};

// ── 로그인 완료 심사관(2026-12-09 · PWA-4 묶음 1 · 설계서 docs/PWA3_SHARED_API_DESIGN.md §4-3) ──
// 비유: 두 창구(/exchange · /cb)가 같은 심사관에게 표를 넘기고, 심사관은 **판정 이름과 값**만 돌려준다.
// 손님에게 무엇을 내줄지(JSON · 리다이렉트 · 쿠키 · 세션 발급)는 창구가 정한다.
// ⛔ **완성된 응답을 돌려주지 않는다** — 응답 모양도 부수효과(거래 쿠키)도 창구마다 갈린다.
// ⛔ **어느 창구로 왔는지를 받지 않는다** — 손님 종류는 경로가 아니라 서명된 표 안에서 와야 한다(PWA3-18a).
// ⛔ 사용자 문구·상태코드도 여기 없다 — 판정 이름을 창구가 `AUTH_FAIL` 로 바꾼다.
//
// 설계서 §4-3 목록 ↔ 결과 객체의 칸(순서도 그 표와 같다):
//   결과 이름=kind · 손님 종류=guest · 계정 번호=uid · 자격 세대=gen · 돌아갈 주소=back ·
//   앱이 준 확인용 값=nonce · 새 가입 여부=signedUp · 재개 표=resumeTicket · 다음 봉인 쪽지=nextSeal ·
//   맡아 둘 제공자 열쇠=providerKey(기존 회원만 · 잠근 글자 · 잠글 열쇠가 없는 배포면 비어 있다)
// 「앱이 준 확인용 값」= 로그인을 시작한 쪽이 실어 보낸 그 값 그대로. 웹은 화면이 되받아 대조하는 `n` 이고,
// 앱은 번호표를 묶을 검증자의 요약(`vh`)이다.
export const AUTH_RESULT_FIELDS = Object.freeze([
  "kind", "guest", "uid", "gen", "back", "nonce", "signedUp", "resumeTicket", "nextSeal", "providerKey",
]);
// ⚠️ **아직 못 만드는 값과 그것을 채울 묶음**(docs/PWA4_IMPLEMENTATION_PLAN.md §5 · 결정 1-가).
//    여기 적힌 값만 잠시 빠질 수 있고, 적히지 않은 값이 빠지면 `checkAuthResult` 가 던진다.
//    ⛔ 이 표가 비기 전에는 `checkAuthResult` 를 「§4-3 충족」이라 부르지 않는다.
export const AUTH_RESULT_PENDING = Object.freeze({});

// 손님 종류의 기본값은 「알 수 없음」이다 — 표를 못 읽은 실패를 웹으로도 앱으로도 채우지 않는다(시험 155a).
const authResult = (kind, v = {}) =>
  ({ kind, guest: "unknown", uid: null, gen: null, back: null, nonce: null, signedUp: null, resumeTicket: null, nextSeal: null, providerKey: null, ...v });

// 판정 이름 → 창구가 내줄 것. `hash` 가 있으면 웹 창구는 `back#login=<hash>` 로 돌려보내고,
// 없으면 사람이 읽는 안내 화면이다. 교환 창구(/exchange)는 언제나 JSON 이다.
// 앱 손님은 문장이 아니라 이름표를 앱 복귀 주소의 조각으로 받는다(`appReturn`).
export const AUTH_FAIL = Object.freeze({
  state_invalid:       { s: 400, m: "로그인 요청이 만료됐어요. 다시 눌러 주세요." },
  back_not_allowed:    { s: 400, m: "허용되지 않은 주소예요" },
  unbound:             { s: 400, m: "이 기기에서 시작한 로그인이 아니에요. 앱에서 다시 로그인해 주세요." },
  provider_unready:    { s: 503, m: "로그인이 아직 준비되지 않았어요", hash: "fail" },
  login_unready:       { s: 503, m: "로그인이 아직 준비되지 않았어요", hash: "fail" },
  denied:              { s: 400, m: "취소됐어요", hash: "denied" },
  provider_failed:     { s: 400, m: "로그인에 실패했어요", hash: "fail" },
  provider_retry:      { s: 502, m: "로그인 확인이 잠시 안 돼요. 잠시 뒤 다시 해 주세요", hash: "retry" },
  app_provider:        { s: 403, m: "앱에서는 아직 네이버 로그인을 할 수 없어요. 다른 방법으로 로그인해 주세요" },
  resume_unready:      { s: 503, m: "지금은 로그인할 수 없어요", hash: "fail" },
  leaving:             { s: 503, m: "탈퇴가 아직 끝나지 않았어요", hash: "leaving" },
  blocked:             { s: 403, m: "운영자가 이용을 멈춘 계정이에요. 개인정보처리방침에 있는 주소로 문의해 주세요", hash: "blocked" },
  signup_required:     { s: 404, m: "아직 가입하지 않으셨어요",
                         extra: { signupRequired: true }, hash: "signup_required" },
  signup_failed:       { s: 500, m: "가입에 실패했어요", hash: "fail" },
});
export const AUTH_KINDS = Object.freeze([...Object.keys(AUTH_FAIL), "outdated", "suspended", "ready", "signup_note"]);

// 두 창구(/cb · /exchange)가 판정 결과를 응답 · 쿠키로 바꾸는 한 자리(설계서 §4-3).
// export 하는 이유: scripts/test-auth-window.mjs 가 판정 15가지 × 두 창구의 응답을 기준값 표로
// 잰다(PWA4 묶음 5 ⑤-0). 판정은 finishAuth 가 만들고, 여기는 이름을 응답으로 옮기기만 한다.
export async function authWindowReply(env, req, url, path, name, raw) {
  const viaApp = path.startsWith("/exchange/");
  let r = checkAuthResult(raw);
  // ⛔ 교환 창구는 웹 화면이 부르는 자리다. 앱 손님의 표로 여기서 끝까지 왔어도 세션을 심지 않는다 —
  //    심으면 번호표(한 번 · 1분 · 검증자)를 통째로 건너뛴다.
  if (r.guest === "app" && viaApp && r.kind === "ready") r = { ...r, kind: "app_provider" };
  // 앱 손님이 제공자 콜백으로 돌아왔다 — 답은 앱 복귀 주소로의 이동이다. 이동이 있어야 앱이 주소를 받는다.
  // 네이버 안내는 이동이 아니라 사람이 읽는 화면 한 장이다(결정29-나). 표의 손님 종류만 본다([R-APP-7]).
  const toApp = r.guest === "app" && !viaApp && !!r.back && r.kind !== "app_provider";
  const appReturn = (slot, v) => redir(`${r.back}#${slot}=${encodeURIComponent(v)}`);
  // 거래 쿠키 규칙은 한 줄이다([R-APP-8]): **이 왕복의 것임을 확인했으면** 무엇으로 끝나든 지우고, 확인
  // 못 했으면 손대지 않는다 — 방금 다른 탭에서 시작한 왕복의 쿠키일 수 있다.
  // 끝나는 자리가 이 하나라 횟수도 여기서 센다 — 관리자 웹의 「로그인 제공자」가 읽는다. 누구인지는 안 센다.
  let outcome = r.kind;
  const done = async (res, ...cookies) => {
    for (const c of cookies) res.headers.append("Set-Cookie", c);
    // 이 왕복의 것임을 확인 못 한 요청은 누구나 지어낼 수 있다 — 세면 그 요청의 장부 쓰기가 셋을 넘는다(위협 47 · T67-e).
    if (r.kind !== "state_invalid" && r.kind !== "unbound") {
      res.headers.append("Set-Cookie", clearTxn());
      await tally(env, "login/" + name, outcome);
    }
    return res;
  };
  const failed = (kind) => console.log("[auth]", kind, name, "guest=" + r.guest);

  if (r.kind === "outdated") {
    failed(r.kind);
    if (toApp) return done(appReturn(APP_ERROR_SLOT, "client_outdated"));
    // ⚠️ 리다이렉트 갈래는 **조각이 아니라 화면**이다(2026-08-27 · 위협 83).
    //    `#login=outdated` 를 읽을 코드가 옛 세대에는 없다 — 사용자에게는 빈 화면이다.
    // ⚠️ 기준은 **경로**다(2026-08-28). `viaApp` 은 제공자 설정이라 「이 요청이 최상위
    //    이동으로 들어왔나」와 다른 질문이고, 둘을 섞으면 `/cb/naver` 같은 조합에서 갈린다.
    return done(isNavPath(path)
      ? updatePage(env, "로그인을")
      : json(env, req, { error: "앱이 오래된 판이에요. 새로고침한 뒤 다시 시도해 주세요", updateRequired: true, build: BUILD_ID }, 426));
  }

  // ⛔ **자격이 사라졌다**(정지·재개·로그아웃·탈퇴가 이 왕복 도중에 완주했다).
  //    성공으로 넘기지 않는다 — 넘기면 사용자는 「끊었다」고 믿는데 세션이 산다.
  const raced = () => {
    failed(outcome = "raced");
    return done(toApp ? appReturn(APP_ERROR_SLOT, "session_stale")
      : viaApp ? json(env, req, { error: "로그인 상태가 바뀌었어요. 다시 로그인해 주세요", raced: true }, 409)
      : redir(r.back + "#login=fail"));
  };

  if (r.kind === "suspended") {
    if (r.providerKey) {
      const v = await visitStmt(env, r.uid, r.gen, r.providerKey, Date.now(), true).run();
      if (!(v.meta && v.meta.changes === 1)) return raced();
    }
    return done(toApp ? appReturn(APP_ERROR_SLOT, "suspended_resume")
      : viaApp ? json(env, req, { error: "처리정지 중인 계정이에요", code: "suspended_resume", suspended: true }, 403)
      : redir(r.back + "#login=suspended"),
      setResumeCookie(r.resumeTicket));
  }

  // 가입 4 — 첫 쪽지를 가입 쿠키로 건넨다([R-SEAL-10] ② · 돌아가는 주소에는 싣지 않는다). 웹 손님뿐이다(결정18-가).
  if (r.kind === "signup_note")
    return done(viaApp ? json(env, req, { ok: true, signup: true }) : redir(r.back + "#login=signup"),
      setSignupCookie(r.nextSeal));

  if (r.kind !== "ready") {
    failed(r.kind);
    // ⚠️ `error` 는 **제공자가 URL 에 실어 보낸 문자열**이다 — 길이도 내용도 우리 것이 아니다.
    if (r.kind === "denied" && !viaApp)
      console.log("[cb] no code", name, logSafe(url.searchParams.get("error")));
    // 응답 모양이 갈린다. /exchange 는 화면이 fetch 하므로 JSON, /cb 는 브라우저가 직접
    // 도착하므로 사람이 읽는 글이거나 리다이렉트다. 앱 손님은 이름표를 들고 앱으로 돌아간다.
    const f = AUTH_FAIL[r.kind];
    return done(toApp ? appReturn(APP_ERROR_SLOT, ERROR_CODES[f.m])
      : viaApp ? json(env, req, { error: f.m, ...f.extra }, f.s)
      : f.hash ? redir(r.back + "#login=" + f.hash) : loginFailPage(env, f.m, f.s));
  }

  // 세션 · 번호표는 **판정이 끝난 뒤에만** 만든다.
  let token;
  try {
    token = toApp ? await issueTicket(env, r, name) : await newSession(env, r.uid, r.gen, r.providerKey);
  } catch (e) {
    if (!(e instanceof SessionRace)) throw e;
    return raced();
  }
  // 앱 손님에게는 세션 쿠키 대신 번호표를 앱 복귀 주소의 조각으로 건넨다([R-APP-6] · PWA3-22).
  if (toApp) return done(appReturn(APP_TICKET_SLOT, token));
  // 토큰을 **주소에도 본문에도 싣지 않는다.** 쿠키로 심는다 — 앱이 손에 쥐지 않으면
  // 「남에게 보낼 수 있는 로그인 링크」라는 것 자체가 만들어지지 않는다.
  return done(viaApp
    ? json(env, req, { ok: true, n: r.nonce, signedUp: r.signedUp })
    : redir(r.back + "#login=ok&via=" + name + "&n=" + encodeURIComponent(r.nonce)
            + (r.signedUp ? "&new=1" : "")),
    setCookie(token));
}

// ── 앱 번호표(설계서 §4-4 · §5-3 ㄴ · 규칙 [R-TIX-1] · [R-APP-9]) ─────────────────────────
// 비유: 극장 직원이 신분을 확인한 뒤 **번호표 한 장**만 건넨다. 한 번만 쓰이고, 1분 뒤 못 쓰고,
// 손님이 자기 반쪽(검증자 원문)을 함께 내야 통한다.
// 다섯에 묶는다: 계정은 `user_id` 칸, 검증자는 `verifier_hash` 칸, 손님 종류(앱) · 제공자 · 돌아갈 주소는
// 번호표의 요약 안이다 — 창구가 같은 요약을 다시 만들어 찾으므로 하나라도 다르면 그 행이 없다.
// ⚠️ 수명 숫자의 원본은 이 상수 하나다(시험 116e).
export const APP_TICKET_TTL = 60e3;
const ticketHash = (rc, name, back) => sha256(JSON.stringify([rc, "app", name, back]));

export async function issueTicket(env, r, name) {
  const rc = mkToken();                         // 32바이트 무작위 — 읽어 낼 것이 없다
  const now = Date.now();
  // 자격 확인과 INSERT 가 같은 문장이다 — `newSession()` 과 같은 까닭(위협 82). 세대도 행에서 읽어 박는다.
  const [ins] = await env.DB.batch([env.DB.prepare(
    `INSERT INTO app_handoff_tickets (ticket_hash, user_id, verifier_hash, session_version, expires_at)
     SELECT ?, id, ?, session_version, ? FROM users
      WHERE id = ? AND suspended_at IS NULL AND leaving_at IS NULL
        AND session_version = COALESCE(?, session_version) AND {FENCE}`)
    .bind(await ticketHash(rc, name, r.back), r.nonce, now + APP_TICKET_TTL, r.uid, r.gen),
    ...(r.providerKey ? [visitStmt(env, r.uid, r.gen, r.providerKey, now)] : [])]);
  if (!(ins.meta && ins.meta.changes === 1)) throw new SessionRace();
  return rc;
}

// 번호표를 세션으로 바꾼다. 안 통하면 null — 왜인지는 우리 기록에만 남긴다([R-ERR-6]).
// ⛔ 「쓴 표시」와 「세션」이 한 묶음이다 — 한쪽만 된 상태가 없다. 두 문장을 잇는 것은 시각이 아니라 **이
//    요청의 표식**(`mark`)이다: 시각은 두 요청이 같을 수 있다(시험 139c).
export async function redeemTicket(env, { rc, verifier, name, backs }) {
  const now = Date.now(), expires = now + SESSION_DAYS * 86400e3;
  // 주소마다 요약이 다르므로 있는 행은 많아야 하나다. 어느 것인지 먼저 찾고 **한 번만** 바꾼다 —
  // 차례로 바꿔 보면 성공한 로그인에 「없는 번호표」 기록이 함께 남는다.
  const hashes = await Promise.all(backs.map((back) => ticketHash(rc, name, back)));
  const found = await env.DB.prepare(
    `SELECT ticket_hash AS h FROM app_handoff_tickets WHERE ticket_hash IN (${hashes.map(() => "?")}) AND {FENCE}`)
    .bind(...hashes).first();
  const [hash, vh, token] = [found ? found.h : hashes[0], await sha256(verifier), await mkSessionToken(env, expires)];
  const mark = mkToken();
  const [used] = await env.DB.batch([
    env.DB.prepare(
      `UPDATE app_handoff_tickets SET consumed_at = ?, consumed_by = ?
        WHERE ticket_hash = ? AND consumed_at IS NULL AND expires_at > ? AND verifier_hash = ?
          AND EXISTS (SELECT 1 FROM users u WHERE u.id = user_id AND u.suspended_at IS NULL AND u.leaving_at IS NULL
                        AND u.session_version = app_handoff_tickets.session_version)
          AND {FENCE}`).bind(now, mark, hash, now, vh),
    env.DB.prepare(
      `INSERT INTO sessions (token_hash, user_id, session_version, expires_at)
       SELECT ?, user_id, session_version, ? FROM app_handoff_tickets
        WHERE ticket_hash = ? AND consumed_by = ? AND {FENCE}`).bind(await sha256(token), expires, hash, mark),
  ]);
  if (used.meta && used.meta.changes === 1) return token;
  const t = await env.DB.prepare(
    `SELECT t.consumed_at AS c, t.expires_at AS x, t.verifier_hash AS v, t.session_version AS g,
            u.suspended_at AS s, u.leaving_at AS l, u.session_version AS ug
       FROM app_handoff_tickets t JOIN users u ON u.id = t.user_id WHERE t.ticket_hash = ? AND {FENCE}`)
    .bind(hash).first();
  console.log("[app-session] ticket_invalid", !t ? "missing" : t.c !== null ? "used" : !(t.x > now) ? "expired"
    : t.v !== vh ? "verifier" : t.s !== null ? "suspended" : t.l !== null ? "leaving" : t.g !== t.ug ? "generation" : "unknown");
  return null;
}
// 돌아갈 주소를 계산하지 못한 판정 — 이 둘만 `back` 이 비어도 된다.
const AUTH_NO_BACK = new Set(["state_invalid", "back_not_allowed"]);

// ⛔ **값이 하나라도 빠지면 던진다**(설계서 §4-3 · PWA3-8). 창구는 결과를 쓰기 전에 반드시 이것을 지난다.
// ⚠️ **안에서 만든 평범한 객체를 검사하는 장치다** — 손잡이(트랩)를 단 프록시처럼 일부러 꾸민 객체까지
//    가려내지는 못한다(2026-12-10 Codex 검토 · 재현으로 통과 확인). 결과를 만드는 곳이 `finishAuth` 하나뿐이고
//    그 결과는 바깥 입력으로 들어오지 않는다 — 그래서 막을 대상은 「코드를 고치다 칸을 빠뜨리는 실수」다.
export function checkAuthResult(r) {
  if (r === null || typeof r !== "object" || Object.getPrototypeOf(r) !== Object.prototype)
    throw new Error("finishAuth: 결과는 평범한 객체여야 한다 — 완성된 응답을 돌려주지 않는다");
  const want = AUTH_RESULT_FIELDS.filter((k) => !Object.hasOwn(AUTH_RESULT_PENDING, k));
  // ⚠️ `Object.keys` 는 심벌 키와 숨은(열거 안 되는) 칸을 못 본다 — 자기 칸을 **전부** 센다
  //    (2026-12-09 Codex 검토). 칸은 값을 그대로 담은 보이는 칸이어야 한다(읽을 때 계산되는 칸 금지).
  const got = Reflect.ownKeys(r);
  if (got.length !== want.length || want.some((k) => !Object.hasOwn(r, k))
      || got.some((k) => { const d = Object.getOwnPropertyDescriptor(r, k); return !("value" in d) || !d.enumerable; }))
    throw new Error(`finishAuth: 돌려준 칸 [${got.map(String)}] ≠ 약속한 칸 [${want}]`);
  if (!AUTH_KINDS.includes(r.kind)) throw new Error(`finishAuth: 모르는 판정 ${r.kind}`);
  // 「알 수 없음」은 표를 못 읽은 판정에만 있고, 읽었으면 표에 적힌 그 종류여야 한다([R-APP-7]).
  if (r.kind === "state_invalid" ? r.guest !== "unknown" : r.guest !== "web" && r.guest !== "app")
    throw new Error(`finishAuth: ${r.kind} 의 손님 종류가 ${r.guest} 다`);
  const filled = (v) => typeof v === "string" && v !== "";
  if (!AUTH_NO_BACK.has(r.kind) && !filled(r.back))
    throw new Error(`finishAuth: ${r.kind} 에 돌아갈 주소가 없다`);
  // 처음 오신 분의 판정은 쪽지가 있어야 하고, 다른 판정은 쪽지를 들고 나가지 않는다(가입 쿠키는 이 판정만 끼운다).
  if ((r.kind === "signup_note") !== filled(r.nextSeal))
    throw new Error("finishAuth: 다음 봉인 쪽지는 처음 오신 분의 판정에만 있다");
  if (r.kind === "suspended" && !filled(r.resumeTicket))
    throw new Error("finishAuth: 정지 판정에 재개 표가 없다");
  // 맡아 둘 열쇠는 다음 표를 내는 두 판정에만 있고, 어느 회원의 것인지 없이는 못 온다.
  if (r.providerKey !== null && !(filled(r.providerKey) && (r.kind === "ready" || r.kind === "suspended")
      && r.uid !== null && Number.isFinite(r.gen)))
    throw new Error("finishAuth: 맡아 둘 제공자 열쇠는 계정과 세대를 아는 기존 회원의 판정에만 있다");
  if (r.kind === "ready" && (r.uid === null || r.uid === undefined
      || typeof r.nonce !== "string" || typeof r.signedUp !== "boolean"
      || !(r.gen === null || Number.isFinite(r.gen))))
    throw new Error("finishAuth: 발급 직전 판정에 계정 번호 · 확인용 값 · 새 가입 여부 · 자격 세대가 다 있어야 한다");
  return r;
}

// **두 갈래가 같은 판정을 쓴다.** 흐름이 갈려도 「누가 왔나·계정을 만들 자격이 있나」는
// 한 곳이어야 한쪽만 고치는 실수가 안 난다. 이 함수가 그 한 곳이고, 세션 발급 **직전**에서 멈춘다.
//
// ⚠️ 검사 순서가 곧 방어다. **외부 호출(code 교환) 앞에서 할 수 있는 것은 전부 앞에서 한다** —
//    한도 · state 복호화/서명 · 제공자 일치 · 브라우저 결속(shh_t) · 정책 번들 일치 · 키 설정.
//    뒤로 미루면 위조 state 하나가 제공자 호출 두 번을 유발하고, `code` 는 되돌릴 수 없다.
async function finishAuth(env, req, url, name) {
  const raw = url.searchParams.get("state");
  const st = await takeState(env, raw);
  if (!st || st.provider !== name) return authResult("state_invalid");
  // 돌아갈 주소는 표의 손님 종류 · 지도 판으로 계산한다. 우리 주소를 모르는 배포면 계산할 것이 없다.
  const guest = st.guest;
  const places = appOrigin(env) ? returnMap(env, url.origin, name, st.map) : null;
  const back = places && places[guest];
  const out = (kind, v) => authResult(kind, { guest, back, ...v });

  // **표를 본다.** 공격자가 자기 code/state 링크를 남에게 보내도 여기서 끝난다 —
  // 그 사람 브라우저에는 우리가 심은 표가 없다. code 교환·세션 생성 **이전**이라
  // 실패해도 남는 것이 없다(제공자 호출도 안 나간다).
  // ⚠️ **표를 읽은 바로 뒤다**(2026-12-23 · 묶음 5 ⑤-1). 여기를 지나야 「이 왕복의 것」이고, 그 뒤의
  //    실패만 거래 쿠키를 지운다([R-APP-8]). 앞에 다른 검사가 있으면 그 실패가 **방금 시작한 다른
  //    왕복의 쿠키**를 지울 수 있다.
  const mine = await bound(env, req, st);
  if (!places) return mine ? out("back_not_allowed") : authResult("state_invalid");
  if (!mine) return out("unbound");

  // 네이버는 웹 화면으로 돌아온다 — 그 화면은 앱에 번호표를 넘길 수 없다(결정29-나). 제공자를 부르기 전에 끝낸다.
  if (guest === "app" && P[name].viaApp) return out("app_provider");

  // ── 이 왕복을 시작한 화면이 **지금 배포와 같은 세대인가** (2026-08-27 · 위협 80) ──
  // ⚠️ **제공자 호출보다 한참 앞이다.** 뒤에 두면 옛 화면 하나가 `code` 를 태우고,
  //    그 code 는 되돌릴 수 없다. 시작과 콜백 사이에 새 배포가 나가면 여기서 걸린다 —
  //    그 화면은 이미 낡았으므로 처음부터 다시 하는 것이 맞다.
  // ⛔ **인증이 아니다.** 값은 공개돼 있다. 위의 브라우저 결속(`bound`)이 그대로 막는다.
  if (st.b !== CONTRACT[guest]) return out("outdated");

  // ⚠️ **이 제공자로 교환을 끝낼 수 있나 — 외부 호출 앞에서 본다.** secret 이 없으면
  //    토큰 교환이 반드시 실패하는데, 그 실패는 `code` 를 태운 **뒤**에 온다.
  //    시작 경로를 막아도 **옛 링크가 콜백으로 직접 올 수 있으므로** 여기서도 본다.
  if (!providerPossible(env, name)) return out("provider_unready");
  // ⚠️ **세션을 만들 수 있는 배포인가 — 외부 호출 앞에서 본다.** 없으면 왕복 끝에
  //    쓸 수 없는 세션을 심게 되고, `code` 는 이미 소비돼 되돌릴 수 없다.
  if (!loginPossible(env)) return out("login_unready");

  // 처음 오신 분에게 첫 쪽지를 낼 수 있나 — **제공자 호출 앞에서** 정한다(열쇠 모양까지 · 조각 ③).
  // 아니면 처음 오신 분은 지금처럼 「아직 가입하지 않으셨어요」로 끝난다. 로그인은 이것과 상관없다.
  // 앱 손님의 쪽지 길은 앱 단계에서 연다(결정18-가).
  const canNote = guest === "web" && !!st.g && gate4Open(env);

  const code = url.searchParams.get("code");
  if (!code) return out("denied");
  // 같은 코드를 실은 콜백이 둘이면 먼저 적은 하나만 제공자를 부른다. 진 쪽의 답은 「이미 쓴 코드」와 같다([R-PROV-4]).
  if (!(await claimLoginCode(env, { provider: name, code }))) return out("provider_failed");

  // ── 여기서부터는 되돌릴 수 없다 — 외부 호출 2회가 나가고 code 가 소비된다 ──
  const who = await verifyProvider(env, places.redirect, name, code, raw);
  if (who.fail) return out(who.fail === "rejected" ? "provider_failed" : "provider_retry");

  const existing = await findUser(env, name, who.subject);

  // ── 정지된 계정은 **세션을 받지 못한다** ──
  // ⛔ 「OAuth 인증에 성공했으니 재개」로 두면 정지가 사실상 없는 것과 같다 — 습관적으로
  //    로그인 버튼을 누르는 것만으로 처리가 다시 시작되고 본인은 모른다.
  // 대신 **제한된 상태 하나**만 전달한다: 「이 계정은 정지 중이고 재개가 필요하다」.
  // 재개 티켓은 창구가 HttpOnly 쿠키로 심고 주소에는 `#login=suspended` 만 남긴다 —
  // 제공자 회원번호도 티켓도 URL·기록·리퍼러에 남지 않는다.
  //
  // ⚠️ **짝 열쇠 요약(`g`)을 들고 와도 여기서 끝난다**(조각 ③). 가입 쪽지는 회원번호가 **없는** 분에게만
  //    나가므로, 정지된 계정은 손님 값이 있든 없든 재개 안내 하나만 받는다 — 쪽지도 표식도 안 생긴다.
  // ⚠️ 판정은 **주 D1 을 다시 읽어** 한다. 위 `findUser` 는 uid 만 답한다.
  let elig = existing ? await loginEligibility(env, existing) : null;
  // 기존 회원이면 받은 열쇠를 잠가 창구에 넘긴다 — 적는 것은 창구가 다음 표와 한 묶음으로 한다([R-PROV-1]).
  const providerKey = existing && providerKeyBytes(env) ? await sealProviderKey(env, name, who.token) : null;
  if (existing) {
    const su = elig;
    // 나가는 중이거나 살아 있는 탈퇴 일감이 있으면 아무것도 내지 않는다([R-ST-7] · [R-ST-10] ②).
    if ((su && su.l !== null) || await liveJob(env, existing)) return out("leaving");
    // 운영자가 막은 계정에는 재개 티켓을 안 낸다 — 내면 회원이 스스로 푼다(설계서 §4-13 · 2026-12-26 사용자 결정).
    if (su && su.b !== null && su.b !== undefined) return out("blocked");
    if (su && su.s !== null && su.s !== undefined) {
      let ticket;
      try { ticket = await makeResumeTicket(env, existing, name, who.subject, Number(su.gen)); }
      catch { return out("resume_unready"); }
      return out("suspended", { resumeTicket: ticket, uid: existing, gen: Number(su.gen), providerKey });
    }
  }

  const uid = existing;
  if (!existing) {
    // **로그인 경로는 계정을 만들지 않는다** — 계정은 가입 8 회원증 창구가 만든다(조각 ④).
    // 처음 오신 웹 손님에게는 제공자 열쇠를 잠가 단계 4 쪽지에 싣는다([R-SEAL-10] ① · 가입 4).
    if (!canNote) return out("signup_required");
    let nextSeal;
    try {
      nextSeal = await makeNote(env, name, {
        s: 4, a: b64u(crypto.getRandomValues(new Uint8Array(16))), g: st.g,
        pk: await sealProviderKey(env, name, who.token), u: who.subject,
      }, { noteMax: GATE6.noteMax });
    } catch {
      // 상한을 넘었거나 잠글 열쇠가 없다 — 열쇠를 빼거나 자른 쪽지를 내지 않는다([R-SEAL-10] ④).
      // 열쇠는 여기서 버려지고 본관에는 아무것도 안 남는다.
      return out("signup_failed");
    }
    return out("signup_note", { nextSeal });
  }

  // 방금 만든 계정은 자격을 아직 안 읽었다 — 여기서 한 번 읽고, 그 세대를 발급 문장이
  // 다시 요구한다(창구가 `gen` 을 그대로 `newSession` 에 넘긴다).
  if (!elig || elig.gen === undefined) elig = await loginEligibility(env, uid);
  return out("ready", {
    uid,
    gen: elig ? Number(elig.gen) : null,
    nonce: guest === "app" ? st.vh : st.nonce,
    signedUp: false,
    // 자격 행을 못 읽었으면(그 사이 계정이 사라졌다) 발급도 0행이다 — 열쇠를 들고 갈 곳이 없다.
    providerKey: elig ? providerKey : null,
  });
}

async function route(req, env, rc) {
    const { url, path, gate, lease, rt } = rc;

    // ── 0. 살아있나 · 설정이 됐나 ──
    // /health 는 **늘 200** 이다(프로세스가 도나). /ready 는 설정이 덜 됐으면 503 이다 —
    // 배포 뒤 "로그인이 503" 을 사용자가 눌러 보고서야 알게 되는 걸 막는 자리다.
    // 앱은 /health 의 providers 로 **설정 안 된 제공자의 버튼을 아예 안 그린다.**
    // ⚠️ 값도, 비밀값 이름도 내보내지 않는다. 있나 없나만.
    // 앱이 이 응답으로 **실제로 되는 버튼만** 그린다. 값도, 비밀값 이름도 나가지 않는다.
    if (path === "/health") return json(env, req, await health(env));
    if (path === "/ready") {
      // ⛔ **진단은 운영자만 본다**(2026-08-22 · 위협 56). 8판까지 이 자리는 인증 없이 열려 있고
      //    한 번 부를 때마다 주 D1 1 질의(7개 표 COUNT)와 ledger 5 질의를 냈다 — 요청 수에
      //    상한이 없으니 비용에도 없었다. 「방어가 없으면 D1 이 탈 일이 없다」는 **계정 경로에만**
      //    참이었다. 게다가 응답이 `signupReady`·`providers`·`cleanupAlert` 로 구성 상태를
      //    익명에게 알려줬다.
      //    비교는 상수 시간이고 **DB 를 만지기 전**이다. `READY_KEY` 가 없는 배포에서는 진단이
      //    불가다 — 「키가 없으면 전부 공개」로 되돌아가지 않는다.
      if (!(await sameSecret(env.READY_KEY || "", req.headers.get("X-Ready-Key") || "")))
        return json(env, req, { ok: true, ready: false, diagnostics: false }, 503,
          { "Retry-After": "60" });
      // 게이트는 **여기서** 읽는다 — 인증 없는 호출이 ledger 를 만지지 않게 하려고 바깥에서 뺐다.
      const gate = await readMode(env).catch(() => ({ mode: "unknown", epoch: 0 }));
      const h = await health(env);
      // ⚠️ **설정이 덜 됐어도 DB 는 실제로 물어본다.** 전에는 `h.ready &&` 로 건너뛰어서,
      //    OAuth 비밀값이 없는 지금 같은 상태에서 `db:false` 가 나왔다 — 그런데 그 false 는
      //    "DB 가 죽었다"가 아니라 "안 물어봤다"였다. 두 가지를 한 값으로 말하면, 진짜로 DB 가
      //    죽은 날에도 화면이 똑같아서 **아무도 알아채지 못한다.**
      //    이제 바인딩이 있으면 OAuth 설정과 무관하게 스키마까지 확인한다(dbAnswers).
      //    ⚠️ 오류 문자열·테이블 이름·SQL 은 응답에 싣지 않는다 — 참/거짓만 나간다.
      const db = await dbAnswers(env);
      // ⚠️ **ledger 도 같은 이유로 실제 질의한다.** 게이트(`readMode`)가 통과하는 것은
      //    `maintenance` 한 표뿐이라, 나머지 표가 없어도 게이트는 멀쩡히 답한다 —
      //    그 상태로 배포하면 **첫 계정 삭제에서만** 터진다. `db` 와 같은 규칙이다:
      //    바인딩이 없는 것과 스키마가 없는 것을 한 값으로 말한다(둘 다 「못 쓴다」이고,
      //    무엇이 없는지는 응답이 아니라 runbook 이 답한다 — 표 이름을 내보내지 않는다).
      const ledger = await ledgerAnswers(env);
      // configReady = 설정이 갖춰졌나(비밀값·주소·바인딩·제공자). db = DB 가 실제로 답하나.
      // 둘을 갈라 두면 배포 뒤 "무엇이 덜 됐나"를 한 번에 읽을 수 있다.
      // ⚠️ **한 값이 여러 가지를 말하면 진짜 장애를 아무도 못 알아챈다.** 그래서 이유별로 가른다:
      //    configReady 설정이 갖춰졌나 · db 주 D1 이 답하나 · ledger 삭제 표식 저장소가 붙었나
      //    · mode 유지보수 상태 · cleanupStale 정리 크론이 제 시간에 돌고 있나
      // ⚠️ **삭제 증거를 지금 키로 쓸 수 있나**(2026-08-20 · 위협 51). 표가 있나 없나와 다른
      //    질문이다 — `DELETION_KEY` 를 잘못 넣은 배포는 표가 전부 멀쩡한데 **살아 있는 계정을
      //    승격**시킬 수 있는 상태다(위협 46). 7판이 검사를 만들어 놓고 여기서 부르지 않아,
      //    그런 배포가 smoke test 를 200 으로 통과했다.
      //    ⛔ 나가는 것은 **참/거짓 하나**다. 키 이름·검사값·표식·개수·오류 문자열은 안 싣는다.
      // ⚠️ **바인딩이 「있다」가 아니라 「부르면 답한다」를 본다**(2026-08-22 · 위협 52).
      //    던지는 `limit()` 이 8판 내내 정상으로 보인 이유가 이 확인이 없었기 때문이다.
      //    `waf` 모드는 런타임이 증명할 수 없어 선언 기반이다 — 규칙이 실제로 있는지는
      //    `docs/OPS_RUNBOOK.md` §13-2 의 외부 점검이 답한다.
      const abuseReady = h.abuseReady;
      const deletionEvidence = !!env.LEDGER
        && !!(await deletionEvidenceUsable(env).then((r) => r.ok).catch(() => false));
      const cl = await cleanupState(env).catch(() => null);
      // 마지막 성공이 **주기의 2배**보다 오래됐으면 낡은 것으로 본다. 조용히 멈춘 크론은
      // 없는 크론보다 나쁘다 — 있다고 믿게 만들기 때문이다.
      const cleanupStale = !!env.LEDGER && (!cl || !cl.last_ok_at || Date.now() - cl.last_ok_at > 2 * 3600e3);
      // ⚠️ **`cleanupStale` 은 `ready` 를 내리지 않는다.** 정리가 밀린 것은 보유기간 문제이지
      //    사용자가 앱을 못 쓰는 상태가 아니다 — 크론 하나가 멈췄다고 사이트를 503 으로 내리면
      //    고치려던 것보다 큰 고장을 만든다.
      //    대신 **응답에는 반드시 실린다** — 조용히 멈춘 크론은 없는 크론보다 나쁘고,
      //    배포 후 smoke test 와 출시 체크리스트가 이 값을 직접 본다.
      // ⚠️ **`cleanupStale` 과 다른 질문이다.** stale = 정리가 제 시간에 성공했나.
      //    alert = 사람이 봐야 할 것이 쌓여 있나(확정 안 된 삭제 표식 · 연속 실패).
      //    크론이 매시 성공해도 확정되지 않은 표식은 그대로 남는다 — 그건 사람이 판정할
      //    일이라(C6: 「지우지 않는다. 세어서 알린다」) **성공이 그 사실을 덮으면 안 된다.**
      //    ⛔ 개수·실패 횟수·오류 문자열은 **싣지 않는다.** 참/거짓 하나만 나간다 —
      //       이 응답은 인증 없이 열려 있고, 그 숫자들은 운영 정보다(D1 직접 조회로 본다).
      //    ⚠️ **못 읽으면 참이다.** ledger 는 붙어 있는데 상태를 못 읽는 것을 「괜찮다」로
      //       읽지 않는다 — 그러면 표가 깨진 배포가 조용히 정상으로 보인다.
      // 보유기간이 지났는데 아직 남아 있는 해제 기록. **사용자 결정 1**: 「보유기간 후 삭제 실패는
      // 운영 경보」. 못 읽으면 경보 쪽으로 기운다(fail-closed).
      let overdue = 1;
      try { overdue = env.LEDGER ? await overdueResolutions(env) : 0; } catch { overdue = 1; }
      // 만료를 넘긴 자물쇠(장벽) · 자물쇠 없이 오래 내려간 셔터도 사람이 봐야 할 것이다. 만료된 사본 자물쇠는 정리
      // 크론이 풀지만(회의 46) 풀리기 전까지는 여기 뜬다(규칙 [R-BK-4]). `barrierAlert` 는 못 읽으면 참이다.
      const barrierStuck = env.LEDGER ? await barrierAlert(env) : false;
      // 끝내 안 되는 탈퇴 일감(연속 3회 실패 또는 3시간 · 설계서 §25-2). 못 읽으면 경보 쪽이다.
      let stuckJobs = 1;
      try { stuckJobs = env.LEDGER ? await jobAlertCount(env) : 0; } catch { stuckJobs = 1; }
      const cleanupAlert = !!env.LEDGER
        && (stuckJobs > 0 || !cl || cl.open_pending > 0 || cl.fail_streak >= CLEANUP_FAIL_ALERT || overdue > 0 || barrierStuck);
      // 두 DB 의 epoch 이 맞고 전환이 진행 중이 아닌가. 못 읽으면 **거짓**이다(fail-closed).
      const fenceSynced = await fenceInSync(env);
      const r = {
        ok: true, mode: publicMode(gate.mode), configReady: h.ready, db,
        // ⚠️ **바인딩이 없다**와 **붙었는데 스키마가 없다**를 한 값으로 말하지 않는다.
        //    둘 다 「못 쓴다」지만 고치는 방법이 다르다(바인딩 등록 vs migration).
        ledgerBound: h.ledgerBound, ledger,
        signupReady: h.signupReady, providers: h.providers, cleanupStale, cleanupAlert,
        // 남용 방어가 붙었나 · 삭제 증거를 지금 키로 쓸 수 있나. **둘 다 `ready` 를 내린다** —
        // 전자는 열면 D1 이 타고, 후자는 되돌릴 수 없는 오판을 만든다.
        abuseReady, deletionEvidence, diagnostics: true,
        // ⚠️ **두 DB 가 서로를 가리키고 있나**(2026-08-25 · 원칙 4). 주 D1 의 `write_fence.epoch`
        //    과 ledger 의 `maintenance.epoch` 이 다르거나 전환이 중간에 멈춰 있으면, 사용자
        //    데이터 문장은 전부 0행이 되어 **어차피 아무도 앱을 못 쓴다.** 그 상태를 초록으로
        //    보여 주면 배포가 통과하고 사용자의 첫 요청에서만 드러난다.
        //    ⛔ 값(어느 epoch 인지)은 내보내지 않는다 — 참/거짓만이다.
        fenceSynced,
        // ⚠️ `cleanupAlert` 도 `ready` 를 내리지 않는다 — `cleanupStale` 과 같은 판단이다.
        //    정리가 밀린 것은 보유기간 문제이지 사용자가 앱을 못 쓰는 상태가 아니다.
        ready: h.ready && abuseReady && db && ledger && deletionEvidence
               && fenceSynced && gate.mode === "open",
      };
      return json(env, req, r, r.ready ? 200 : 503);
    }

    // ── 0-2. 지금 쓰이는 정책 문서 ──
    // **경로와 해시만** 준다. 내용은 정적 파일로 따로 받는다 — 그래야 화면이 자기가 렌더할
    // 바이트를 직접 해시해 대조할 수 있다(옛 서비스워커 캐시가 남아 있어도 걸린다).
    // 로그인 없이 부를 수 있다. 사용자를 가리키는 값이 요청에도 응답에도 실리지 않는다.
    if (path === "/policies") return json(env, req, policyBundle());

    // ── 0-3. 가입 5 — 사람 확인 창구(계획서 §13 조각 ③ · 규칙 [R-ST-1] · [R-SEAL-10] ②) ──
    // 비유: 첫 번호표(단계 4 쪽지)를 든 손님만 사람 확인을 받고, 통과하면 다음 번호표(단계 5)로 바꿔 준다.
    // 순서: 가입 칸(라우트 앞에서 이미 셌다) → 쪽지 검사 → 사람 확인 → 표 지문 적기 → 단계 5 쪽지.
    // ⛔ 사람 확인 회사를 부르는 자리는 **여기 하나뿐이다**(시험 136) — 옛 가입 시작 창구는 조각 ③ 에서 지웠다.
    // ⛔ 실패 · 거절 답은 가입 쿠키를 건드리지 않는다(앞 쪽지가 그대로 남는다).
    if (path === "/signup/human") {
      const o = req.headers.get("Origin");
      if (!o || !allowed(env, o)) return json(env, req, { error: "허용되지 않은 요청이에요" }, 403);
      if (!signupPossible(env) || !noteKeyOk(env) || !(Number.isSafeInteger(GATE6.noteMax) && GATE6.noteMax > 0))
        return json(env, req, { error: "회원가입이 아직 준비되지 않았어요" }, 503);
      const body = await readBody(req);
      const provider = body && typeof body.provider === "string" ? body.provider : "";
      // 쪽지를 받은 뒤 그 제공자의 설정이 빠졌으면 바깥을 부르기 전에 닫는다(옛 가입 시작 창구의 T77-b 를 옮겼다).
      if (isProvider(provider) && !providerPossible(env, provider))
        return json(env, req, { error: "회원가입이 아직 준비되지 않았어요" }, 503);
      const now = Date.now();
      // 쪽지 검사가 사람 확인보다 앞이다 — 쪽지 없는 요청이 사람 확인 회사를 부르지 못한다.
      const note = isProvider(provider) ? await openNote(env, readCookie(req, SIGNUP_COOKIE), {
        provider, expect: 4, guest: req.headers.get("X-Shh-Guest") || "", now, noteMax: GATE6.noteMax,
      }) : null;
      if (!note) return json(env, req, { error: "이미 처리된 가입 요청이에요. 다시 시작해 주세요" }, 409);
      const v = await askTurnstile(env, req, body.turnstile);
      if (v === "retry")
        return json(env, req, { error: "사람 확인을 잠시 사용할 수 없어요. 잠시 뒤 다시 시도해 주세요" }, 502);
      // 회사가 통과시켰어도 **지문을 먼저 적은 요청만** 지나간다. 진 쪽의 답은 거절과 글자까지 같다.
      if (v !== "ok" || !(await claimHuman(env, { token: body.turnstile })))
        return json(env, req, { error: "사람 확인이 필요해요. 다시 시도해 주세요", humanCheck: true }, 400);
      const next = await makeNote(env, provider, { s: 5, a: note.a, g: note.g, pk: note.pk, u: note.u },
                                  { now, noteMax: GATE6.noteMax });
      const r = new Response(null, { status: 204, headers: { ...cors(env, req) } });
      r.headers.append("Set-Cookie", setSignupCookie(next));
      return r;
    }

    // ── 0-4. 가입 6 — 본인확인 창구(계획서 §13 조각 ② · 설계서 §14 가입 6 행 · 규칙 [R-ST-4]) ──
    // 비유: 번호표(단계 5 쪽지)를 들고 온 손님만 신분증 창구에 앉힌다. 창구는 **회사에 묻기 전에**
    // 「이 가입 시도는 썼다」 도장(표식 ⓐ)부터 찍는다 — 그래서 같은 시도로 몇 번을 와도 돈 드는
    // 확인은 한 번뿐이다. 성공하면 단계 6 쪽지를 가입 쿠키로 바꿔 끼운다([R-SEAL-10] ②).
    // ⛔ 사람 확인은 여기 없다 — 가입 5 창구 몫이고 그 창구는 ③ 에서 옛 문의 사람 확인과 함께 옮긴다.
    // ⛔ 앱이 이 창구에 쪽지를 내는 통로는 설계에 아직 없다 — 지금은 웹 가입 쿠키만 받는다.
    // ⛔ 실패 · 거절 답은 가입 쿠키를 건드리지 않는다(앞 쪽지가 그대로 남는다 · [R-SEAL-10] ②).
    if (path === "/signup/idv") {
      const o = req.headers.get("Origin");
      if (!o || !allowed(env, o)) return json(env, req, { error: "허용되지 않은 요청이에요" }, 403);
      // 잠긴 문(규칙 [R-IDV-1] · §12-2 ㄴ). **무엇보다 먼저** — 문이 열리기 전에는 실패 · 횟수 제한의
      // 답이 나오지 않는다(135a). ⛔ 다른 칸 · `Retry-After` 를 싣지 않는다(135).
      if (!gate6Open()) return json(env, req, { error: "본인확인이 아직 준비되지 않았어요" }, 503);
      if (!signupPossible(env) || !env.SIGNUP_NOTE_KEY || !env.IDV_SUBJECT_KEY || !birthdateKeyBytes(env))
        return json(env, req, { error: "회원가입이 아직 준비되지 않았어요" }, 503);
      const used = () => json(env, req, { error: "이미 처리된 가입 요청이에요. 다시 시작해 주세요" }, 409);
      const body = await readBody(req);
      const provider = body && typeof body.provider === "string" ? body.provider : "";
      // 쪽지 검사(봉인 · 제공자 · 단계 · 만료 · 손님 확인값)가 횟수 제한 · 표식보다 앞이다([R-ST-4] ⑤ · 141o).
      // 안 맞으면 표식 없이 한 답이다 — 어느 칸이 틀렸는지 말하지 않는다(§7-1 ㄱ).
      const now = Date.now();
      const note = isProvider(provider) ? await openNote(env, readCookie(req, SIGNUP_COOKIE), {
        provider, expect: 5, guest: req.headers.get("X-Shh-Guest") || "", now, noteMax: GATE6.noteMax,
      }) : null;
      if (!note) return used();
      const v = await idvVerdict(env, req, now);
      if (v === BROKEN) return guardClosed(env, req, path);
      // 이유별 횟수만 센다(`PWA3-11`). ⛔ 만 14세 미만은 **아무것도 안 남긴다** — 그 갈래에서는 부르지 않는다.
      // 너무 자주(429)도 안 센다 — 막힌 요청마다 쓰기를 더하면 막는 뜻이 준다.
      const count = (outcome) => tally(env, "idv", outcome, now);
      if (v === OVER) return json(env, req, { error: "본인확인을 너무 자주 시도하셨어요. 잠시 뒤에 다시 시도해 주세요" }, 429,
        { "Retry-After": String(Math.ceil(GATE6.idvShort.windowMs / 1000)) });
      // 표식 ⓐ — 회사를 부르기 **전**이다. 진 요청 · 이미 소진된 시도는 부르지 않는다.
      // lastExp = 이 쪽지 만료 + 쪽지 수명: 같은 가입 시도의 다른 단계 5 쪽지는 단계 4 쪽지가 살아
      // 있을 때만 나므로 그 만료가 이 값을 넘지 못한다 — 다시 딸 수 있는 쪽지가 남은 동안 행이 안 치워진다.
      const hash = await attemptHash(env, note.a);
      if (!(await claimIdv(env, { hash, noteExp: note.exp, lastExp: note.exp + NOTE_TTL, now }))) return used();
      // 여기부터 이 가입 시도는 소진됐다 — 실패 · 답 유실도 다시 부르지 않는다([R-ST-4] ③ · 141h · 141i).
      const failed = async (outcome) => {
        await count(outcome);
        return json(env, req, { error: "본인확인이 끝나지 않았어요. 다시 시도해 주세요" }, 400);
      };
      const token = body && typeof body.idv === "string" && body.idv.length <= 2048 ? body.idv : "";
      if (!token) return failed("bad_request");
      const ans = await jsonFetch(GATE6.idvVerifyUrl, {
        method: "POST", body: JSON.stringify({ token }), headers: { "Content-Type": "application/json" },
      });
      // 성공인데 필수 칸이 빠진 답은 통과가 아니다([R-HUM-1] ④ 의 선례).
      if (!ans) return failed("no_answer");
      if (ans.success !== true || typeof ans.di !== "string" || !ans.di) return failed("rejected");
      const ok14 = age14Ok(ans.birthdate, now);
      if (ok14 === null) return failed("rejected");
      const d = await idvSubjectHash(env, ans.di);
      // 겹침(`PWA3-44` 가) — 어느 문으로 가입했는지는 말하지 않는다.
      if (await env.DB.prepare("SELECT 1 FROM users WHERE idv_subject_hmac = ? AND {FENCE}").bind(d).first()) {
        if (ok14) await count("already_member");
        return json(env, req, { error: "이미 가입돼 있어요. 로그인해 주세요" }, 409);
      }
      if (!ok14) return json(env, req, { error: "만 14세 미만은 가입하실 수 없어요" }, 403);
      const next = await makeNote(env, provider, {
        s: 6, a: note.a, g: note.g, pk: note.pk, u: note.u,
        d, dv: IDV_KEY_VERSION, age14: true, bd: await sealBirthdate(env, ans.birthdate),
      }, { now, noteMax: GATE6.noteMax });
      await count("passed");
      const r = new Response(null, { status: 204, headers: { ...cors(env, req) } });
      r.headers.append("Set-Cookie", setSignupCookie(next));
      return r;
    }

    // ── 0-5. 가입 7 — 약관 · 나이 확인 창구(계획서 §13 조각 ④ · 결정25-가 · 설계 가입 단계표 7 행) ──
    // 비유: 신분증 창구(6)를 지난 번호표를 든 손님에게서 약관 서명을 받고, 서명한 판과 시각을 적은
    // 다음 번호표(단계 7)로 바꿔 준다. 나이를 세는 일은 6 에서 끝났다 — 여기서는 쪽지의 판정이 참인 것만
    // 본다(단계 6 쪽지는 판정이 참일 때만 열린다). 생년월일 암호문은 풀지 않고 그대로 옮긴다.
    // ⛔ 바깥을 부르지 않고 장부를 만지지 않는다. 실패 · 거절 답은 가입 쿠키를 건드리지 않는다([R-SEAL-10] ②).
    if (path === "/signup/terms") {
      const o = req.headers.get("Origin");
      if (!o || !allowed(env, o)) return json(env, req, { error: "허용되지 않은 요청이에요" }, 403);
      if (!signupPossible(env) || !(Number.isSafeInteger(GATE6.noteMax) && GATE6.noteMax > 0) || !noteKeyOk(env))
        return json(env, req, { error: "회원가입이 아직 준비되지 않았어요" }, 503);
      const body = await readBody(req);
      const provider = body && typeof body.provider === "string" ? body.provider : "";
      if (isProvider(provider) && !providerPossible(env, provider))
        return json(env, req, { error: "회원가입이 아직 준비되지 않았어요" }, 503);
      const now = Date.now();
      // 쪽지 검사가 입력 검사보다 앞이다 — 쪽지 없는 요청에는 약관 판 번호도 알려 주지 않는다.
      const note = isProvider(provider) ? await openNote(env, readCookie(req, SIGNUP_COOKIE), {
        provider, expect: 6, guest: req.headers.get("X-Shh-Guest") || "", now, noteMax: GATE6.noteMax,
      }) : null;
      if (!note) return json(env, req, { error: "이미 처리된 가입 요청이에요. 다시 시작해 주세요" }, 409);
      // 손님의 진술은 정확히 「예」여야 한다 — 「값이 있으면 통과」면 0 · "y" 가 지나간다.
      if (body.terms !== true || body.age14 !== true)
        return json(env, req, { error: "필수 항목을 확인해 주세요", needed: ["terms", "age14"] }, 400);
      // 손님이 본 판이 지금 판이 아니면 기록하지 않는다 — 옛 판에 서명한 것을 새 판으로 적지 않는다.
      if (body.pv !== POLICY_BUNDLE.pv)
        return json(env, req, { error: "약관이 새로 바뀌었어요. 다시 가입해 주세요" }, 409);
      const next = await makeNote(env, provider, {
        s: 7, a: note.a, g: note.g, pk: note.pk, u: note.u, d: note.d, dv: note.dv, age14: note.age14, bd: note.bd,
        pv: POLICY_BUNDLE.pv, ta: now,
      }, { now, noteMax: GATE6.noteMax });
      const r = new Response(null, { status: 204, headers: { ...cors(env, req) } });
      r.headers.append("Set-Cookie", setSignupCookie(next));
      return r;
    }

    // ── 0-6. 가입 8 — 회원증 창구(계획서 §13 조각 ④ · 결정24-가 · 26-가 · 27-가 · 설계 가입 단계표 8 행) ──
    // 비유: 마지막 창구는 봉인된 번호표만 보고 회원 장부의 여러 칸을 **한 번에** 적고 출입증을 내준다.
    // 장부에 적는 값은 전부 쪽지 안의 것이다([R-SEAL-2]) — 맡긴 열쇠와 생년월일 암호문은 풀지 않고 옮긴다
    // ([R-SEAL-10] ③). 표식 ⓑ · 계정 · 정책 기록 · 출입증(세션)이 한 묶음이라, 표식을 딴 요청만 나머지를 적는다
    // ([R-SEAL-8]). 쪽지 조건이 어긋나면 한 답으로 거절하고 가입 쿠키를 지운다([R-ST-6] · [R-SEAL-10] ②).
    if (path === "/signup/finish") {
      const o = req.headers.get("Origin");
      if (!o || !allowed(env, o)) return json(env, req, { error: "허용되지 않은 요청이에요" }, 403);
      if (!noteKeyOk(env) || !signupPossible(env) || !(Number.isSafeInteger(GATE6.noteMax) && GATE6.noteMax > 0))
        return json(env, req, { error: "회원가입이 아직 준비되지 않았어요" }, 503);
      const body = await readBody(req);
      const provider = body && typeof body.provider === "string" ? body.provider : "";
      if (isProvider(provider) && !providerPossible(env, provider))
        return json(env, req, { error: "회원가입이 아직 준비되지 않았어요" }, 503);
      const now = Date.now();
      const refused = () => {
        const r = json(env, req, { error: "이미 처리된 가입 요청이에요. 다시 시작해 주세요" }, 409);
        r.headers.append("Set-Cookie", clearSignupCookie());
        return r;
      };
      // 조건 ⓐ ⓑ ⓓ ⓔ ⓕ ⓖ 는 쪽지 열기가 본다 · ⓒ(표식 ⓑ)는 아래 묶음의 첫 문장이 본다.
      const note = isProvider(provider) ? await openNote(env, readCookie(req, SIGNUP_COOKIE), {
        provider, expect: 7, guest: req.headers.get("X-Shh-Guest") || "", now, noteMax: GATE6.noteMax,
        activeIdvVersion: IDV_KEY_VERSION,
      }) : null;
      if (!note) return refused();
      // 7 과 8 사이에 약관이 바뀌었으면 기록하지 않는다 — 정책 기록은 손님이 서명한 판이어야 한다(141t · 결정25-가).
      // 마지막 창구 조건(ⓐ~ⓖ)의 거절이 아니라서 가입 쿠키는 건드리지 않는다.
      if (note.pv !== POLICY_BUNDLE.pv)
        return json(env, req, { error: "약관이 새로 바뀌었어요. 다시 가입해 주세요" }, 409);
      const hash = await attemptHash(env, note.a);
      const nonce = b64u(crypto.getRandomValues(new Uint8Array(16)));
      const uid = crypto.randomUUID().replace(/-/g, "");
      const expires = now + SESSION_DAYS * 86400e3;
      const token = await mkSessionToken(env, expires);
      const stmts = [
        claimAccountStmt(env, { hash, nonce, noteExp: note.exp, now }),
        env.DB.prepare(
          `INSERT INTO users (id, provider, provider_subject, session_version, created_at, idv_subject_hmac,
             idv_key_version, birthdate_enc, last_login_at, provider_token_enc, provider_token_key_version)
           SELECT ?, ?, ?, 0, ?, ?, ?, ?, ?, ?, ? WHERE ${ACCOUNT_CLAIM_GUARD} AND {FENCE}`)
          .bind(uid, provider, note.u, now, note.d, note.dv, note.bd, now, note.pk, note.pk.split(".")[0], hash, nonce),
      ];
      for (const [kind, action] of requiredPolicyKinds) {
        const doc = POLICY_BUNDLE.docs[kind];
        if (!doc) throw new Error("policy bundle missing kind: " + kind);
        stmts.push(env.DB.prepare(
          `INSERT INTO policy_events (user_id, kind, action, document_version, occurred_at, recorded_at)
           SELECT ?, ?, ?, ?, ?, ? WHERE ${ACCOUNT_CLAIM_GUARD} AND {FENCE}`)
          .bind(uid, kind, action, doc.hash, note.ta, now, hash, nonce));
      }
      stmts.push(env.DB.prepare(
        `INSERT INTO sessions (token_hash, user_id, session_version, expires_at) SELECT ?, ?, 0, ?
         WHERE ${ACCOUNT_CLAIM_GUARD} AND {FENCE}`)
        .bind(await sha256(token), uid, expires, hash, nonce));
      // 겹침(같은 로그인 계정 · 같은 본인확인 요약)은 장부의 유일키가 막고 묶음 전체가 되돌아간다([R-DUP-1]).
      // 다시 찾아 있으면 「이미 가입돼 있어요」(결정26-가 · 가입 쿠키는 그대로) · 없으면 한 번만 다시 한다.
      const member = async () => !!(await env.DB.prepare(
        "SELECT 1 FROM users WHERE ((provider = ? AND provider_subject = ?) OR idv_subject_hmac = ?) AND {FENCE}")
        .bind(provider, note.u, note.d).first());
      for (let i = 0; ; i++) {
        try { await env.DB.batch(stmts); break; }
        catch (e) {
          if (await member()) return json(env, req, { error: "이미 가입돼 있어요. 로그인해 주세요" }, 409);
          if (i >= 1) throw e;
        }
      }
      // 표식 ⓑ 를 못 땄으면(이미 쓴 시도 · 표식 ⓐ 없음 · 쪽지 만료) 뒤 문장은 아무것도 안 적었다 — 조건 ⓒ 거절.
      if (!(await env.DB.prepare("SELECT 1 FROM users WHERE id = ? AND {FENCE}").bind(uid).first())) return refused();
      await tally(env, "signup/" + provider, "done", now);
      // 출입증은 지금 로그인과 같은 쿠키 하나다(결정24-가 · [R-SES-1]) — 본문에는 성공 표시만.
      const r = json(env, req, { ok: true });
      r.headers.append("Set-Cookie", setCookie(token));
      r.headers.append("Set-Cookie", clearSignupCookie());
      return r;
    }

    // ⚠️ 여기 있던 공통 `auth` 버킷을 지웠다. `/login`·`/cb`·`/exchange` 는 **각자 `login` 버킷으로**
    //    이미 세고 있어서, 이 줄은 같은 요청을 한 번 더 세는 일만 했다(요청 하나당 D1 쓰기 두 번).
    //    게다가 `auth` 는 RL_MAX 에 없어서 write 기본값 120 이 적용됐다 — login 한도 10 보다
    //    훨씬 느슨해 **한 번도 먼저 막은 적이 없다.** 막지도 못하면서 쓰기만 두 배였다.

    // ── 1. 로그인 시작 ── /login/kakao?return=<앱 주소>
    let m = path.match(/^\/login\/(\w+)$/);
    if (m && isProvider(m[1])) {
      const p = P[m[1]];
      // 설정이 덜 된 채로 **조용히 돌지 않는다.** STATE_KEY 가 없으면 state 서명이 아무나
      // 만들 수 있는 값이 되므로 로그인 자체를 열지 않는다(sign 이 던지는 것의 앞단 방어).
      // ⚠️ `STATE_KEY` 하나만 보던 자리다. 세션 서명 키가 없으면 왕복 끝에 **쓸 수 없는 세션**을
      //    받으므로, 제공자까지 보내기 전에 여기서 끝낸다(`loginPossible`).
      // ⚠️ **제공자별 검사도 여기 있다**(2026-08-22). 전에는 `id` 하나만 봐서 secret 이 없는
      //    네이버·구글도 302 로 제공자까지 보냈다 — 사용자는 거기서 로그인하고 돌아와
      //    토큰 교환에서 실패한다. 실패를 **왕복 앞**으로 당긴다.
      // ⚠️ **최상위 이동이라 화면을 준다**(2026-08-28 · 위협 87). 전에는 charset 도 링크도
      //    없는 평문 한 줄이었다 — 브라우저가 그 글자를 그대로 그리고, 사용자는 앱으로
      //    돌아갈 길이 없었다. 어느 제공자인지도 말하지 않는다(설정 정보다).
      if (!providerPossible(env, m[1]) || !loginPossible(env)) return closedPage(env);
      // ⚠️ **여기서는 세지 않는다.** 예전엔 `/cb`·`/exchange` 와 같은 `login` 버킷으로 셌는데,
      //    한 번의 로그인이 두 자리를 지나므로 **한도 10 이 실제로는 완전한 로그인 5회**였다
      //    (실측). 공유 IP(회사·학교·모바일 CGNAT)에서는 그 5회를 건물 하나가 나눠 쓴다.
      //    막으려는 것은 "세션을 무한히 찍어내는 것"인데 이 자리는 세션도, DB 행도 만들지
      //    않는다 — 302 하나와 서명 하나다. 세면 D1 쓰기만 두 배가 되고 막는 것은 없다.
      //    상한은 실제로 세션이 생기는 `/cb`·`/exchange` 가 든다.
      // state 는 CSRF 방어다. 손님 종류 · 지도 판을 **서명 안에** 넣는 이유도 같다 — 서명 없이 쿼리로
      // 실어 보내면 남이 우리 도메인을 거쳐 아무 데로나 리다이렉트시킬 수 있다.
      // 손님 종류는 위 계약 검사를 지난 칸이 말한다(앱 칸이 있으면 앱). 그 뒤로는 서명된 표가 말한다.
      const guest = url.searchParams.has(APP_FIELD) ? "app" : "web";
      // 앱은 이번 로그인에서 새로 만든 검증자의 요약을 반드시 낸다 — 없으면 주운 번호표가 그대로 통한다.
      const vh = guest === "app" ? url.searchParams.get(APP_VERIFIER_HASH_FIELD) || "" : "";
      if (guest === "app" && !GUEST_HASH_RE.test(vh)) return loginFailPage(env, "형식이 올바르지 않아요.", 400);
      // 돌아갈 주소는 서버의 지도가 정한다. 화면이 적어 낸 주소는 **우리 주소인지 대조만** 하고 쓰지 않는다 —
      // 남의 주소에 뜬 화면이 시작한 로그인을 제공자까지 보내지 않는다(위협 83 · 답은 화면이다).
      const asked = url.searchParams.get("return");
      let from = appOrigin(env);
      if (asked) try { from = new URL(asked).origin; } catch { from = null; }
      if (!from || from !== appOrigin(env)) return loginFailPage(env, "돌아갈 주소가 허용되지 않았어요.", 400);
      // 어느 제공자로 시작한 state 인지 같이 서명한다 — 남의 제공자 자리에서 재사용하지 못하게.
      // n 은 브라우저가 만든 값이다. 그대로 돌려주기만 하고 서버는 뜻을 모른다 — 판정은 앱이 한다.
      // txn 은 **서버가 만들어 이 브라우저에만 심는 표**다. state 에는 해시만 실린다(위 「로그인 왕복 표」).
      const txn = mkToken();
      const g = url.searchParams.get("g") || "";
      const map = returnMapNow();
      const state = await makeState(env, {
        provider: m[1], nonce: (url.searchParams.get("n") || "").slice(0, 64), txn: await sha256(txn),
        b: CONTRACT[guest], g: GUEST_HASH_RE.test(g) ? g : "", guest, map, vh,
      });
      const r = redir(authorizeUrl(env, returnMap(env, url.origin, m[1], map).redirect, m[1], state));
      r.headers.append("Set-Cookie", setTxn(txn));
      return r;
    }

    // ── 2a·2b. 돌아오는 자리 ──
    //   /exchange/:provider  앱이 code 를 넘겨 준다(네이버). JSON 으로 답한다
    //   /cb/:provider        제공자가 우리에게 직접 돌려보낸다(카카오·구글). 302 로 답한다
    //
    // **두 갈래가 같은 판정을 쓴다.** 아래 finishAuth() 가 그 한 곳이다 — 이 자리(창구)는
    // 판정 이름을 응답 · 쿠키로 바꾸고 세션을 발급하는 일만 한다(설계서 §4-3).
    {
      const mx = path.match(/^\/(exchange|cb)\/(\w+)$/);
      if (mx && isProvider(mx[2]))
        return authWindowReply(env, req, url, path, mx[2], await finishAuth(env, req, url, mx[2]));
    }

    // ── 2c. 앱 다리 ──
    // 복귀 문: 앱이 깔려 있으면 운영체제가 가져간다. 여기까지 왔다면 앱이 못 가져간 것이다 — 안내 한 장만 낸다.
    // ⛔ 조각(`#rc=`)은 서버에 안 온다. 이 화면은 스크립트가 없어 그 값을 읽지도 쓰지도 못한다.
    if (path === APP_RETURN_PATH) return noticePage(env, {
      status: 200, h1: "앱으로 돌아가 주세요",
      para: "이 화면은 앱이 가져가는 자리예요. 앱이 저절로 열리지 않았다면 앱을 직접 열고 로그인을 다시 해 주세요.",
    });
    // 번호표 창구. 답에 토큰을 싣지 않는다 — 세션 쿠키로 심는다(결정 ㉫).
    if (path === APP_SESSION_PATH) {
      const o = req.headers.get("Origin");
      if (!o || !allowed(env, o)) return json(env, req, { error: "허용되지 않은 요청이에요" }, 403);
      if (!loginPossible(env)) return json(env, req, { error: "로그인이 아직 준비되지 않았어요" }, 503);
      const b = await readBody(req);
      const { rc, verifier, provider } = b && typeof b === "object" ? b : {};
      if (![rc, verifier, provider].every((v) => typeof v === "string" && v && v.length <= 256) || !isProvider(provider))
        return json(env, req, { error: "형식이 올바르지 않아요" }, 400);
      // 번호표는 발급한 판의 주소에 묶여 있다 — 새 판이 배포된 직후에도 옛 판의 번호표가 통하게 남은 판을 다 본다.
      const backs = [...new Set(Object.keys(RETURN_MAPS).map((v) => returnMap(env, url.origin, provider, v).app))];
      const session = await redeemTicket(env, { rc, verifier, name: provider, backs });
      if (!session) return json(env, req, { error: "로그인이 완료되지 않았어요. 다시 로그인해 주세요" }, 401);
      const res = json(env, req, { ok: true, via: provider });
      res.headers.append("Set-Cookie", setCookie(session));
      return res;
    }

    // ⚠️ `/master?code=…` 는 **지웠다**(2026-08-08). 로그인 없이 브라우저를 마스터로 만드는
    //    코드였는데, 링크가 새면 받은 사람도 마스터가 된다 — 마스터는 **만든 사람 계정 하나**여야 한다.
    //    로그인 안 한 상태에서 벽에 걸리는 건 감수한다(앱 출시 기준에선 로그인이 기본이다).
    //    되살릴 일이 생기면 커밋 1b68a90 에 있다. 시크릿 MASTER_CODE 도 같이 지웠다.

    // ── 3. 누구인가 ──
    // 토큰은 **쿠키에서만** 온다. Authorization 헤더는 더 이상 안 받는다 — 두 길을 다 열어 두면
    // 잠금은 약한 쪽을 따르고, 앱이 토큰을 손에 쥐는 길(localStorage)이 살아남는다.
    // 토큰 자체는 아무 정보도 안 담는다(완전 무작위). 누구인지는 sessions 행이 말한다.
    const token = readCookie(req);
    const me = await whoAmI(env, token);
    const uid = me ? me.uid : null;

    // ── 3-0. **사용자 단위 fencing** (2026-08-27 · 위협 79) ──
    // 이 줄 아래의 모든 주 D1 문장은 「그 계정이 아직 있고 · 정지되지 않았고 · 세대가 인증
    // 당시와 같다」를 **같은 문장 안에서** 요구한다. 아래 처리정지 게이트는 그 위에 얹은
    // 값싼 문일 뿐이고, 경합을 막는 것은 문장 안의 술어다.
    // ⚠️ **이 줄보다 앞은 행위자가 없다** — OAuth 콜백·가입·세션 생성은 아직 「누구」가
    //    정해지지 않았거나 다른 계정을 만드는 자리다. 위치가 곧 계약이다.
    if (me) bindActor(env, me);

    // ── CSRF ──
    // 쿠키는 **브라우저가 알아서 붙인다.** 그래서 남의 사이트가 우리에게 보내는 요청에도 실린다 —
    // Bearer 헤더 시절엔 원천적으로 불가능하던 공격면이 쿠키로 옮기면서 새로 열린다.
    // SameSite=Lax 가 대부분 막지만 그건 브라우저의 선의라, 서버도 직접 본다.
    // 읽기(GET)는 안 본다: 낯선 Origin 에는 CORS 를 안 열어 줘서 응답을 읽지 못한다.
    if (req.method !== "GET" && req.method !== "OPTIONS") {
      const o = req.headers.get("Origin");
      // ⚠️ **없는 것도 막는다.** 예전엔 "Origin 이 없으면 브라우저가 아니라서 CSRF 가 성립하지
      //    않는다"고 통과시켰다. 성립하지 않는다는 것 자체는 맞지만, 그 판단은 **브라우저가
      //    반드시 Origin 을 붙인다**는 전제에 기대고 있었다. 우리 앱의 상태 변경은 전부
      //    같은 origin 의 fetch 이고 브라우저는 GET·HEAD 가 아닌 요청에 Origin 을 **항상**
      //    붙이므로, 없다는 건 우리 앱이 보낸 것이 아니라는 뜻이다. 통과시켜서 얻는 것은
      //    curl 편의뿐이고, 잃는 것은 "허용 목록을 지나지 않는 상태 변경 경로"의 존재다.
      if (!o || !allowed(env, o)) return json(env, req, { error: "허용되지 않은 요청이에요" }, 403);
    }

    // ── 처리정지 ──
    // **CSRF 뒤, 라우트 처리 앞이다.** 뒤에 두면 자리마다 잊을 수 있고, 앞에 두면 낯선
    // origin 이 「이 계정이 정지 상태인가」를 물어볼 수 있게 된다.
    //
    // 정지하면 같은 batch 로 세션이 전부 죽으므로 여기 오는 것은 **경합으로 살아남은 세션**
    // 뿐이다 — 그래도 막는다. 「원래 못 온다」는 방어가 아니다(위협 39 에서 같은 무늬를 겪었다).
    // ⚠️ 401 과 **다른 코드**로 답한다. 401 이면 화면이 표시를 지우고 「로그아웃됐어요」라고
    //    말하는데, 사용자는 스스로 멈춘 것이지 로그아웃된 것이 아니다.
    // ⚠️ 응답에 **왜·언제·무엇이** 를 싣지 않는다. 「멈춰 있고, 재개하려면 다시 로그인하라」뿐이다.
    if (me && me.suspended && !suspendAllows(path, req.method))
      return json(env, req, { error: "처리정지 중인 계정이에요. 다시 시작하시려면 로그인해 주세요",
                              suspended: true }, 403);

    // ② 상태를 바꾸는 요청. 읽기는 세지 않는다 — 남용해도 남는 게 없고, 세면 정상 사용이
    //    먼저 걸린다. 로그인한 사람은 uid 로, 아니면 IP 로 센다.
    //    **초대 코드로 요청을 보내는 자리는 따로 더 좁게 센다**(아래 POST /friends) —
    //    거기가 유일하게 남의 것을 맞혀 볼 수 있는 자리다.
    //    ⚠️ **실제로 있는 라우트에만 건다.** 전에는 인증만 통과하면 어느 경로든 셌다 —
    //       `/이런건없다` 로 POST 를 퍼부으면 404 를 받으면서 D1 쓰기를 유발할 수 있었다.
    //       리미터가 자원을 쓰는 이상, 리미터를 부를지 말지도 방어의 일부다.
    //    ⚠️ **버킷은 라우트 표가 정한다**(위 ROUTES). 예전에는 여기서 `WRITE_ROUTES` 로 한 번
    //       세고 `POST /friends`·`POST /friends/code` 가 자기 버킷으로 **또** 셌다 —
    //       요청 하나에 D1 쓰기 두 번이고, 막는 것은 좁은 쪽 하나뿐이라 넓은 쪽은 값만 태웠다.
    //    ⚠️ **계수는 여기가 아니라 요청 앞머리(0-1-0)에서 끝났다**(2026-08-19). 여기(인증 뒤)에
    //       두면 인증되지 않은 요청은 세어지지 않은 채 임차증만 소비한다 — 그게 재현 R5 다.

    // 로그아웃 — 이 계정의 로그인을 **전부** 끊는다(세대를 올린다). 쿠키도 그 자리에서 지운다.
    if (path === "/session" && req.method === "DELETE") {
      if (!uid) return json(env, req, { error: "로그인이 필요해요" }, 401);
      await killSessions(env, uid);
      const r = json(env, req, { ok: true });
      r.headers.append("Set-Cookie", clearCookie());
      return r;
    }

    if (path === "/book" || path === "/me") {
      if (!uid) return json(env, req, { error: "로그인이 필요해요" }, 401);

      // 응답에만 얹고 레코드에는 안 넣는다. 넣으면 books 행에 굳어서, 나중에 목록에서 빼도
      // 옛 레코드가 계속 마스터라고 말한다. 판단은 언제나 지금의 MASTER_UIDS 가 한다.
      //
      // master 와 pro 를 갈라 보낸다. 지금은 마스터만 pro 지만 결제가 붙으면 **산 사람도 pro** 가
      // 된다 — 그때 화면이 "마스터"와 "프로"를 구분해 말하려면 이름이 둘이어야 한다.
      const master = isMaster(env, uid), pro = master;

      if (req.method === "GET") {
        // `me` 를 같이 준다. 앱이 **계정이 바뀐 것**을 알아채는 데 쓴다(앞 계정 단어장을 새 계정에
        // 물려주지 않기 위해). 예전엔 토큰 앞부분을 뜯어 알았는데, 토큰이 무작위가 되면서
        // 그 길이 사라졌다 — 서버가 말해 주는 편이 정직하기도 하다.
        return json(env, req, { ...(await getBook(env, uid)), me: uid, pro, master });
      }
      if (req.method === "PUT") {
        const body = await readBody(req);
        // ── 이 요청은 **자기가 누구라고 믿고** 보낸 것인가 ──
        // 쿠키는 탭이 아니라 **브라우저 전체**가 공유한다. 그래서 탭 하나에서 계정을 바꾸면
        // 그 순간부터 다른 탭의 요청도 새 계정의 쿠키로 나간다. 그 탭은 그걸 모른 채 손에 든
        // 앞 계정 단어장을 저장하고, 그러면 **남의 계정에 내 단어장이 쌓인다.**
        // 쿠키만 보는 서버에는 이걸 가려낼 근거가 아예 없었다 — 쿠키는 진짜로 맞기 때문이다.
        // 그래서 앱이 "저는 이 계정으로 알고 있습니다"를 같이 말하게 하고, 세션의 주인과
        // 다르면 거절한다. 클라이언트의 탭 감지만 믿지 않는 이유는, 그 탭이 늦게 알아채거나
        // 아예 못 알아채는 경우(계정 확인 요청이 실패한 채로 편집)가 실재하기 때문이다.
        //
        // 값을 **안 보낸** 요청은 그대로 받는다. 새 화면이 아직 안 붙은 기기가 이 값을 모르는
        // 채로 저장하는데, 그것까지 막으면 업데이트 전 사용자의 저장이 통째로 죽는다.
        // 서버는 **말한 것이 틀렸을 때만** 막는다.
        // ⚠️ 응답에 계정 id 를 되싣지 않는다 — 실으면 이 자리가 "내 uid 가 뭐냐"를 알려주는
        //    신탁이 된다. 앱이 알아야 하는 것은 "바뀌었다"는 사실뿐이다.
        if (typeof (body && body.me) === "string" && body.me && body.me !== uid)
          return json(env, req, { error: "다른 계정으로 로그인돼 있어요. 앱을 새로고침해 주세요",
                                  accountChanged: true }, 409);
        // 신뢰 경계다. 배열인지, 문자열인지, 터무니없이 크지 않은지 여기서 막는다.
        const words = Array.isArray(body && body.words)
          ? body.words.filter((w) => typeof w === "string" && w.length <= 100).slice(0, 500)
          : null;
        if (!words) return json(env, req, { error: "형식이 올바르지 않아요" }, 400);
        // 별명은 이 문으로 안 받는다 — `PUT /me/nickname` 하나로만 바뀐다(`PWA3-33a` 가 · [R-NICK-1]).
        // 조용히 버리지 않고 거절한다: 보냈는데 안 바뀌는 칸은 보낸 쪽이 실패를 못 알아챈다.
        if (Object.hasOwn(body, "name")) return json(env, req, { error: "형식이 올바르지 않아요" }, 400);

        // ── 버전 확인 ──
        // 전에는 무조건 덮어썼고, 어느 쪽이 새것인지는 **기기 시계**가 정했다(앱의 syncPlan 이
        // `remote.updated > localAt` 으로 비교). 시계가 어긋난 기기는 늘 자기가 새것이라 여겨
        // 다른 기기에서 담은 단어를 조용히 지웠다 — 시각은 권한 판정에 쓸 값이 아니다.
        // 이제 버전은 **서버가 센다.** 손에 든 버전이 지금 것과 다르면 409 로 거절하고 현재
        // 레코드를 같이 준다. 앱은 그걸 받아 합쳐서 다시 올린다(어느 쪽도 조용히 안 버린다).
        const prev = await env.DB.prepare("SELECT version FROM books WHERE user_id = ? AND {FENCE}")
          .bind(uid).first();
        const now = prev ? prev.version : 0;
        // 버전을 안 보낸 요청은 **처음 저장할 때만** 받는다. 레코드가 이미 있으면 거절한다 —
        // 안 그러면 옛 앱이 버전을 빼고 보내는 것만으로 이 방어가 통째로 무효가 된다.
        const sent = typeof (body && body.version) === "number" ? body.version : null;
        if (prev && sent !== now)
          return json(env, req, { error: "다른 기기에서 먼저 저장했어요", conflict: true,
                                  ...(await getBook(env, uid)), pro, master }, 409);

        const updated = Date.now();
        // ⚠️ `WHERE version = ?` 을 조건에 넣는다. 위에서 읽고 여기서 쓰는 사이에 다른 기기가
        //    먼저 저장하면 위 검사만으로는 못 막는다 — 조건을 문장 안에 넣어야 원자적이다.
        const upd = await env.DB.prepare(
          `INSERT INTO books (user_id, words, version, updated_at)
           SELECT ?1, ?2, 1, ?3 WHERE {FENCE}
           ON CONFLICT (user_id) DO UPDATE SET words = ?2,
             version = books.version + 1, updated_at = ?3 WHERE books.version = ?4 AND {FENCE}`)
          .bind(uid, JSON.stringify(words), updated, now).run();
        if (!upd.meta || upd.meta.changes === 0)
          return json(env, req, { error: "다른 기기에서 먼저 저장했어요", conflict: true,
                                  ...(await getBook(env, uid)), pro, master }, 409);
        return json(env, req, { words, updated, version: now + 1, pro, master });
      }
      // 탈퇴. **한 문장이면 끝난다** — users 를 지우면 sessions·books·friendships·invite_codes 가
      // 외래키 CASCADE 로 같이 사라진다. KV 시절엔 6번의 개별 삭제였고 중간에 죽으면 반쯤 지워진
      // 계정이 남았다(그리고 지울 것을 하나 빠뜨리면 아무도 몰랐다).
      //
      // ⚠️ **여기서 killSessions 를 부르지 않는다.** 부르던 시절엔 작업이 둘이었고, 두 번째가
      //    실패하면 실측으로 이렇게 됐다: 500 이 나가는데 세대는 이미 올라가 **사용자는 그 자리에서
      //    로그아웃되고**, users·books·friendships·invite_codes 는 **전부 남는다.** 그래서 "지우지
      //    못했어요"를 본 사람의 별명과 단어 개수가 친구에게 계속 보였고, 다시 로그인하기 전에는
      //    재시도할 방법조차 없었다. 한 문장이면 그 중간 상태가 **존재할 수 없다.**
      //    세대를 안 올려도 안전한 이유: whoAmI 가 `JOIN users` 라 행이 사라지는 순간
      //    이 계정의 모든 세션이 그 자리에서 죽는다(세대는 로그아웃에서만 필요하다).
      //    실패하면 아무것도 안 지워지고 세션도 살아 있어, 사용자가 **그 화면에서 다시 누르면 된다.**
      //
      // 지운 행이 0 이어도 성공이다 — 다른 탭이 방금 지웠다는 뜻이고, 사용자가 원한 결과는
      // 이미 이뤄졌다(친구 끊기의 404 를 성공으로 수렴시키는 것과 같은 판단).
      //
      // ⚠️ **2026-08-18: 한 문장 앞뒤로 표식이 붙었다.** 이유는 삭제가 안전해서가 아니라
      //    **지운 뒤에 되살아날 수 있기 때문**이다 — D1 의 Time Travel 은 끌 수 없고, 운영자가
      //    과거 시점으로 복원하면 탈퇴한 계정·단어장·친구 관계가 그대로 돌아온다.
      //    그때 「누구를 다시 지워야 하는지」를 아는 근거가 이 표식뿐이다.
      //    표식은 **주 D1 이 아니라 별도 ledger** 에 남는다 — 같은 DB 에 두면 복원이 표식까지
      //    함께 과거로 보내서, 아는 방법이 사라진다.
      //
      // 순서: lease → pending → (fencing 재확인) → DELETE → 부재 확인 → confirmed → lease 해제
      //   · pending 이 실패하면 **주 D1 을 건드리지 않는다**(세션 유지 → 그 화면에서 재시도)
      //   · confirmed 만 실패하면 사용자에게는 **성공**이다(계정은 실제로 없다). 나머지는
      //     reconciliation 이 승격한다 — 사용자를 붙잡아 둘 이유가 없다.
      if (req.method === "DELETE") {
        // ledger 나 키가 없으면 **지우지 않는다.** 표식 없는 삭제가 이 설계가 막으려는 바로 그것이다.
        // 「일단 지우고 표식은 나중에」로 두면 복원 한 번에 되살아나고 아무도 알아채지 못한다.
        if (!env.LEDGER || !env.DELETION_KEY)
          return json(env, req, { error: "지금은 계정을 지울 수 없어요. 잠시 뒤에 다시 시도해 주세요" }, 503,
            { "Retry-After": "60" });
        // 이미 시작된 탈퇴가 있으면 새 절차를 시작하지 않는다([R-ERR-5]). 크론이 그 일감을 끝낸다.
        if (await liveJob(env, uid)) return json(env, req, { error: "탈퇴가 아직 끝나지 않았어요" }, 503);
        const failDelete = () =>
          json(env, req, { error: "계정을 지우지 못했어요. 다시 시도해 주세요" }, 500);
        // ⚠️ **여기서 임차증을 새로 따지 않는다**(결정 A′). 이 요청은 이미 하나를 들고 있다 —
        //    두 개를 들면 요청 하나가 활성 수 2 로 세어지고, 하나만 해제돼도 drain 이 0 이 안 된다.
        //    삭제 saga 가 필요로 하는 것은 **fencing**(`leaseAlive`)이고, 그건 어느 임차증이든 된다.
        try {
          const now = Date.now();
          const mark = await deletionMark(env, uid);
          if (!lease)
            return json(env, req, { error: "잠시 점검 중이에요. 조금 뒤에 다시 시도해 주세요" }, 503,
              { "Retry-After": "60" });
          if (!(await markPending(env, lease, mark, now))) return failDelete();
          // 주 D1 을 지우기 **직전에** 한 번 더 본다. 두 DB 사이에 공통 트랜잭션이 없어서
          // 이 확인과 아래 DELETE 사이의 틈을 코드로 없앨 수는 없다 — 그래서 표식이
          // 1차 방어이고(지워지지 않으므로) lease 는 2차다. 어느 하나만으로 안전하지 않다.
          if (!(await leaseAlive(env, lease, now)))
            return json(env, req, { error: "잠시 점검 중이에요. 조금 뒤에 다시 시도해 주세요" }, 503,
              { "Retry-After": "60" });
          // **한 문장.** users 를 지우면 sessions·books·friendships·invite_codes·policy_events 가
          // 외래키 CASCADE 로 같이 사라진다 — 중간 상태가 존재할 수 없다.
          // ⚠️ **행위자 술어를 그대로 든다** — 살아 있고 정지되지 않은, 인증 당시 세대의
          //    계정만 스스로를 지운다. 0행이면 `ActorGone` 이 오는데, 그중 `stale` 은
          //    **다른 탭이 방금 지웠다**는 뜻일 수 있어 아래 부재 확인이 판정한다.
          //    `suspended` 는 그대로 던져 바깥이 403 으로 바꾼다.
          let raced = false;
          try {
            await env.DB.prepare("DELETE FROM users WHERE id = ? AND {FENCE}").bind(uid).run();
          } catch (e) {
            if (!(e instanceof ActorGone) || e.reason !== "stale") throw e;
            raced = true;
          }
          // 지운 행이 0 이어도 성공이다(다른 탭이 먼저 지웠다). 확인하는 것은 **부재**다.
          // ⚠️ **`{FENCE_ONLY}` 다**(2026-08-27 · 위협 79). 이 문장이 확인하는 것은 **행위자
          //    자신의 부재**다 — 행위자가 살아 있기를 요구하면 성공한 삭제가 오류로 보인다.
          //    유지보수 fence 는 그대로 지난다.
          const still = await env.DB.prepare("SELECT 1 AS x FROM users WHERE id = ? AND {FENCE_ONLY}")
            .bind(uid).first();
          // 계정이 남아 있는데 행위자 술어가 막았다 = 그 사이에 **다른 기기에서 로그아웃**됐다.
          // 지우지 못한 이유가 장애가 아니므로 500 이 아니라 401 이다.
          if (still && raced) return json(env, req, { error: "로그인이 필요해요" }, 401);
          if (still) return failDelete();          // 있을 수 없는 상태. 재시도 + 조사 대상
          // 여기부터는 **계정이 실제로 없다.** 아래가 실패해도 사용자에게는 성공이다.
          try {
            await markConfirmed(env, lease, mark, Date.now());
            await sweepConfirmed(env, Date.now());
          } catch { /* 확정 기록 실패는 reconciliation 이 승격한다 */ }
        } catch (e) {
          // ⚠️ **fence·행위자 실패를 500 으로 덮지 않는다.** 둘 다 「이 요청은 더 이상 이 계정을
          //    대신할 수 없다」는 뜻이고, 바깥 한 자리가 503·403·401 로 바꾼다. 여기서 삼키면
          //    사용자는 지워지지 않은 이유를 「잠시 문제」로만 듣는다.
          if (e instanceof ActorGone || e instanceof FenceMismatch) throw e;
          return failDelete();
        }
        // 해제는 가장 바깥 `finally`(`export default.fetch`) 하나가 맡는다.
        const r = json(env, req, { ok: true });
        r.headers.append("Set-Cookie", clearCookie());
        return r;
      }
    }

    // ── 3-0. 별명 — **별명이 바뀌는 문은 여기 하나다**([R-NICK-1] · `PWA3-33` 가) ──
    // 별명은 사용자가 지어 넣는 말이지 제공자에게 받은 이름이 아니다. 빈 문자열은 「지웠다」다.
    // 단어장의 판 번호 · 저장 시각은 건드리지 않는다 — 올리면 이름만 바꾼 사람의 다른 기기가 「먼저 저장했어요」로
    // 부딪혀 지운 단어가 되살아난다. 단어장이 아직 없으면 판 번호 0 인 빈 행을 만든다(첫 저장이 0 을 보내 통한다).
    if (path === "/me/nickname" && req.method === "PUT") {
      const body = await readBody(req);
      if (typeof (body && body.me) === "string" && body.me && body.me !== uid)
        return json(env, req, { error: "다른 계정으로 로그인돼 있어요. 앱을 새로고침해 주세요",
                                accountChanged: true }, 409);
      if (typeof (body && body.name) !== "string") return json(env, req, { error: "형식이 올바르지 않아요" }, 400);
      const name = body.name.trim().slice(0, NICKNAME_MAX);
      if (nicknameBlocked(name))
        return json(env, req, { error: "그 별명은 쓸 수 없어요. 다른 별명을 골라 주세요" }, 400);
      await env.DB.prepare(
        `INSERT INTO books (user_id, words, nickname, version, updated_at)
         SELECT ?1, '[]', ?2, 0, 0 WHERE {FENCE}
         ON CONFLICT (user_id) DO UPDATE SET nickname = ?2 WHERE {FENCE}`).bind(uid, name).run();
      return json(env, req, { ok: true, name });
    }

    // ── 3-1. 개인정보 열람(내려받기) ──
    //
    // ⚠️ **입력에서 계정을 받지 않는다.** query·body·path 어디에도 uid 자리가 없고, 아래 질의는
    //    전부 위 `uid`(세션이 말한 값) 하나만 쓴다 — IDOR 가 **구조적으로** 불가능하다.
    //    「받되 세션과 대조한다」로 두면 대조를 빠뜨린 자리가 곧 구멍이다.
    // ⚠️ **남의 것을 싣지 않는다.** 친구는 상대에게 이미 보이는 범위(내부 계정 번호·별명·상태)
    //    만 넣고 **상대의 제공자 회원번호는 넣지 않는다**. 세션은 **메타데이터만**(만료·폐기·세대)
    //    이고 `token_hash` 는 넣지 않는다 — 그것이 곧 세션 자체다.
    // ⚠️ **비밀값은 어느 것도 지나가지 않는다.** 키·HMAC·리미터 키·OAuth secret 은 이 응답을
    //    만드는 질의에 등장하지 않는다.
    if (path === "/me/export" && req.method === "GET") {
      if (!uid) return json(env, req, { error: "로그인이 필요해요" }, 401);
      const u = await env.DB.prepare(
        `SELECT provider, provider_subject, created_at, session_version, suspended_at
           FROM users WHERE id = ? AND {FENCE}`).bind(uid).first();
      if (!u) return json(env, req, { error: "로그인이 필요해요" }, 401);
      const book = await getBook(env, uid);
      // ⚠️ `friendRows()` 를 쓰지 않는다 — 그 질의는 **상대의 단어장까지** 끌고 온다(화면이
      //    개수를 세는 데 쓴다). 내려받기 파일에 남의 단어를 넣지 않으려고 자리를 갈라 둔다.
      const fr = await env.DB.prepare(
        `SELECT requester_id AS req, addressee_id AS adr, status, created_at, accepted_at
           FROM friendships WHERE (requester_id = ?1 OR addressee_id = ?1) AND {FENCE}`)
        .bind(uid).all();
      const codes = await env.DB.prepare(
        "SELECT code, created_at, revoked_at FROM invite_codes WHERE user_id = ? AND {FENCE}")
        .bind(uid).all();
      const policies = await env.DB.prepare(
        `SELECT kind, action, document_version, occurred_at, recorded_at
           FROM policy_events WHERE user_id = ? AND {FENCE}`).bind(uid).all();
      const sess = await env.DB.prepare(
        `SELECT session_version, expires_at, revoked_at FROM sessions
          WHERE user_id = ? AND {FENCE}`).bind(uid).all();
      // 상대에 대해 넣는 것은 **상대에게 이미 보이는 범위**뿐이다 —
      // 내부 계정 번호(친구 목록 응답이 이미 주는 값)와 관계의 상태·시각.
      // ⛔ 상대의 제공자 회원번호·단어장은 넣지 않는다.
      const friends = (fr.results || []).map((r) => ({
        상대_계정번호: r.req === uid ? r.adr : r.req,
        상태: r.status,
        내가_보냈나: r.req === uid,
        만든_시각: r.created_at,
        맺은_시각: r.accepted_at === undefined ? null : r.accepted_at,
      }));
      const doc = {
        // 형식이 바뀌면 이 번호가 오른다. 받아 둔 파일이 뭐였는지 나중에도 알 수 있어야 한다.
        스키마: "shhh-export-1",
        내려받은_시각: Date.now(),
        안내: "이 파일에는 회원님 계정에 저장된 값만 들어 있습니다. 친구의 제공자 회원번호와 "
            + "세션 토큰은 저희도 되돌릴 수 없는 형태로만 보관하므로 들어 있지 않습니다.",
        계정: {
          내부_계정번호: uid,
          로그인_제공자: u.provider,
          제공자_회원번호: u.provider_subject,
          가입_시각: u.created_at,
          세션_세대: u.session_version,
          처리정지_시각: u.suspended_at === undefined ? null : u.suspended_at,
        },
        단어장: { 단어: book.words, 별명: book.name, 판번호: book.version, 마지막_저장: book.updated },
        친구: friends,
        초대코드: (codes.results || []).map((c) => ({
          코드: c.code, 만든_시각: c.created_at, 폐기_시각: c.revoked_at,
        })),
        가입기록: (policies.results || []).map((e) => ({
          종류: e.kind, 행위: e.action, 문서판: e.document_version,
          한_시각: e.occurred_at, 기록한_시각: e.recorded_at,
        })),
        // ⚠️ 세션은 **메타데이터만**이다. 토큰도 그 해시도 들어가지 않는다.
        세션: (sess.results || []).map((x) => ({
          발급_세대: x.session_version, 만료_시각: x.expires_at, 폐기_시각: x.revoked_at,
        })),
      };
      // **0건과 누락을 구분한다.** 위 키는 값이 없어도 `[]`·`null` 로 반드시 있고,
      // 개수를 따로 적어 「비어 있다」가 「빠졌다」로 읽히지 않게 한다.
      doc.건수 = {
        단어: doc.단어장.단어.length, 친구: friends.length,
        초대코드: doc.초대코드.length, 가입기록: doc.가입기록.length, 세션: doc.세션.length,
      };
      // ⚠️ **캐시 금지.** 이 응답은 개인정보 전문이라 공유 캐시·브라우저 캐시 어디에도
      //    남으면 안 된다(한 기기를 두 사람이 쓰는 경우가 실재한다).
      return json(env, req, doc, 200, {
        "Cache-Control": "no-store, no-cache, must-revalidate, private",
        // ⚠️ **헤더는 ASCII 만 담긴다**(ByteString). 한글 파일 이름을 그대로 쓰면 응답을 만들다
        //    죽는다 — 그래서 ASCII 이름을 기본으로 두고 RFC 5987 로 한글 이름을 덧붙인다.
        "Content-Disposition":
          `attachment; filename="shhh-my-data.json"; filename*=UTF-8''${encodeURIComponent("shhh-내-정보.json")}`,
      });
    }

    // ── 3-2. 처리정지 ──
    // 로그아웃과 **다른 일이다.** 로그아웃은 이 계정의 **모든 기기** 접속을 끊고(세대를 올린다),
    // 정지는 그 위에 **처리 자체**를 멈춘다 — 데이터는 그대로 두고 친구에게도 안 보이게 한다.
    // 되돌릴 수 있다(재개) — 그래서 삭제와도 다르다.
    if (path === "/me/suspend" && req.method === "POST") {
      if (!uid) return json(env, req, { error: "로그인이 필요해요" }, 401);
      await suspendAccount(env, uid, Date.now());
      const r = json(env, req, { ok: true, suspended: true });
      r.headers.append("Set-Cookie", clearCookie());
      return r;
    }

    // ── 3-3. 처리 재개 ──
    // **OAuth 재인증 결과와 결합된다.** 이 자리에 오는 유일한 길은 정지된 계정으로 콜백을
    // 통과해 재개 티켓 쿠키를 받은 것이고, 그 티켓은 1회용이다.
    // ⛔ **로그인 성공만으로 자동 재개하지 않는다** — 콜백은 세션을 안 만들고 티켓만 준다.
    //    사용자가 이 요청을 **명시적으로** 보내야 재개된다. 취소하면 아무 요청도 안 나가고,
    //    티켓은 10분 뒤 스스로 만료된다.
    if (path === "/me/resume" && req.method === "POST") {
      const failResume = (why) => {
        console.log("[resume] expired", why);
        // 티켓이 쓸모없어졌으면 그 자리에서 버린다 — 남겨 두면 사용자가 같은 실패를 반복한다.
        const r = json(env, req, { error: "재개 요청이 만료됐어요. 다시 로그인해 주세요" }, 401);
        r.headers.append("Set-Cookie", clearResumeCookie());
        return r;
      };
      const leaving = () => {
        const r = json(env, req, { error: "탈퇴가 아직 끝나지 않았어요" }, 503);
        r.headers.append("Set-Cookie", clearResumeCookie());
        return r;
      };
      const raw = readCookie(req, RESUME_COOKIE);
      if (!raw) return failResume("no_ticket");
      // 키가 없으면 **확인할 수 없다** — 통과시키지 않는다.
      if (!env.SIGNUP_STATE_KEY || !env.TOMBSTONE_KEY)
        return json(env, req, { error: "지금은 재개할 수 없어요. 잠시 뒤에 다시 시도해 주세요" }, 503,
          { "Retry-After": "60" });
      const now = Date.now();
      const t = await takeResumeTicket(env, raw, now);
      if (!t) return failResume(Number(raw.split(".")[1]) <= now ? "too_late" : "bad_seal");
      // 살아 있는 탈퇴 일감이 있으면 티켓을 쓰지 않는다([R-RES-1] ③). 보장은 아래 묶음의 세대 대조가 한다.
      if (await liveJob(env, t.uid)) return leaving();
      const mark = await stateTombstone(env, raw);
      const token = await resumeAccount(env, t, mark);
      if (!token) {
        const why = await resumeMiss(env, t, mark);
        return why === "leaving" ? leaving() : failResume(why);
      }
      const r = json(env, req, { ok: true, resumed: true, via: t.provider });
      r.headers.append("Set-Cookie", setCookie(token));
      r.headers.append("Set-Cookie", clearResumeCookie());
      return r;
    }

    // ── 4. 친구 ──
    if (path.startsWith("/friends")) {
      if (!uid) return json(env, req, { error: "로그인이 필요해요" }, 401);

      // 목록 + 내 초대 코드
      if (path === "/friends" && req.method === "GET") {
        const rows = await friendRows(env, uid);
        // ⚠️ **읽기만 한다.** 코드가 없으면 `null` 이고, 만드는 것은
        //    `POST /friends/code/ensure` 다(2026-08-25 · 위협 68 · T84).
        const mine = await liveCode(env, uid);
        return json(env, req, {
          code: mine ? mine.code : null,
          friends: rows.filter((r) => r.status === "accepted").map((r) => briefRow(r, uid, true)),
          in: rows.filter((r) => r.status === "pending" && r.adr === uid).map((r) => briefRow(r, uid, false)),
          out: rows.filter((r) => r.status === "pending" && r.req === uid).map((r) => briefRow(r, uid, false)),
        });
      }

      // 요청 보내기 — 초대 코드로. 상대가 이미 나에게 보냈으면 그 자리에서 맺어진다
      // (서로 링크를 주고받았는데 둘 다 수락 버튼을 기다리는 상태가 안 생기게).
      if (path === "/friends" && req.method === "POST") {
        // **여기가 유일한 열거 공격면이다.** 초대 코드를 맞히면 남에게 요청을 보낼 수 있다
        // (수락은 여전히 상대가 하지만, 무차별 대입은 그 자체로 스팸이 된다).
        // 위 "write" 보다 좁게 센다 — 정상 사용자는 링크를 눌러 한 번 보낼 뿐이다.
        // (계수는 라우트 표가 정하고 **요청 앞머리에서** 이미 끝났다 — 0-1-0.)
        const body = await readBody(req);
        const code = typeof (body && body.code) === "string" ? body.code.trim().slice(0, 64) : "";
        const owner = code && (await env.DB.prepare(
          "SELECT user_id FROM invite_codes WHERE code = ? AND revoked_at IS NULL AND {FENCE}").bind(code).first());
        const other = owner && owner.user_id;
        if (!other) return json(env, req, { error: "초대 링크가 만료됐거나 잘못됐어요" }, 404);
        if (other === uid) return json(env, req, { error: "자기 자신은 추가할 수 없어요" }, 400);

        // 지금 이 둘 사이에 무엇이 있나. **쌍 이름으로** 찾는다 — 방향을 신경 쓸 자리가 없어진다.
        const key = pairKey(uid, other);
        const rel = await env.DB.prepare(
          "SELECT requester_id AS req, status FROM friendships WHERE pair_key = ? AND {FENCE}").bind(key).first();
        if (rel && rel.status === "accepted")
          return json(env, req, { state: "ok", friend: await briefOne(env, other, true) });
        // **내가 이미 보낸 요청이면 아무것도 쓰지 않는다.** 같은 사람이 링크를 두 번 눌렀을 뿐이다.
        // (여기서 다시 INSERT 하면 방향까지 같아 기본키에 부딪히는데, 그건 아래 ON CONFLICT 가
        //  받는 충돌이 아니라서 예외로 죽는다. 반대 방향 경합만 아래가 받는다.)
        if (rel && rel.req === uid)
          return json(env, req, { state: "sent", friend: await briefOne(env, other, false) });

        // 상한. 내 쪽만 보는 게 아니라 **상대 쪽도** 본다 — 안 그러면 여러 계정이 한 사람에게
        // 요청을 몰아 그 사람 목록만 무한히 키울 수 있다. (이미 관계가 있으면 셀 이유가 없다)
        //
        // ⚠️ 이 미리보기는 **문구를 위한 것**이고 방어가 아니다. 세고 나서 넣는 사이에 다른
        //    요청이 들어오면 둘 다 통과한다(pair_key 가 겪은 것과 같은 종류의 경합이다).
        //    진짜 방어는 아래 INSERT 의 WHERE 안에 있다 — 거기서 막히면 행이 안 생기고,
        //    그걸 아래에서 "행이 없다"로 알아채 429 를 낸다.
        if (!rel) {
          const cnt = await env.DB.prepare(
            `SELECT (SELECT COUNT(*) FROM friendships WHERE requester_id = ?1 OR addressee_id = ?1) AS mine,
                    (SELECT COUNT(*) FROM friendships WHERE requester_id = ?2 OR addressee_id = ?2) AS theirs
               WHERE {FENCE}`)
            .bind(uid, other).first();
          if (cnt.mine >= MAX_FRIENDS || cnt.theirs >= MAX_FRIENDS)
            return json(env, req, { error: "친구가 너무 많아요" }, 429);
        }

        // ⚠️ **읽고 나서 쓰는 사이**에 상대가 반대 방향으로 보낼 수 있다. 그래서 판정을
        //    전부 이 한 문장 안에 넣는다: 같은 쌍이면 UNIQUE 에 부딪히고, 그 부딪힘이 곧
        //    "서로 보냈다"는 신호라 그 자리에서 accepted 가 된다.
        //    WHERE 가 막는 것 — 이미 accepted 인 행(그대로 둔다)과 **내가 보낸 pending**
        //    (같은 사람이 두 번 눌렀을 뿐이라 친구로 만들면 안 된다).
        // 상한도 **이 문장 안에서** 센다(SELECT … WHERE 형태라야 조건을 걸 수 있다).
        // 그래서 동시 요청 두 개가 마지막 한 자리를 나눠 갖는 일이 생기지 않는다.
        const now = Date.now();
        await env.DB.prepare(
          `INSERT INTO friendships (requester_id, addressee_id, pair_key, status, created_at)
           SELECT ?1, ?2, ?3, 'pending', ?4
            WHERE (SELECT COUNT(*) FROM friendships WHERE requester_id = ?1 OR addressee_id = ?1) < ?5
              AND (SELECT COUNT(*) FROM friendships WHERE requester_id = ?2 OR addressee_id = ?2) < ?5
              AND {FENCE}
           ON CONFLICT (pair_key) DO UPDATE SET status = 'accepted', accepted_at = ?4
             WHERE friendships.status = 'pending' AND friendships.requester_id = ?2 AND {FENCE}`)
          .bind(uid, other, key, now, MAX_FRIENDS).run();

        // 무엇이 됐는지는 **DB 에 다시 묻는다.** 위 문장이 넣었는지 고쳤는지 아무것도 안 했는지를
        // changes 로 갈라 보면 세 갈래가 또 생긴다 — 결과 한 줄이면 충분하다.
        const made = await env.DB.prepare(
          "SELECT status FROM friendships WHERE pair_key = ? AND {FENCE}").bind(key).first();
        // 행이 없다 = 위 WHERE 가 상한에서 막았다는 뜻이다. 여기서 잡지 않으면
        // "요청을 보냈어요"라고 말해놓고 아무것도 안 보낸 화면이 나온다.
        if (!made) return json(env, req, { error: "친구가 너무 많아요" }, 429);
        const ok = made.status === "accepted";
        return json(env, req, { state: ok ? "ok" : "sent", friend: await briefOne(env, other, ok) });
      }

      // 초대 코드 **최초 생성**(멱등). same-origin 과 세션을 지나는 명시적 쓰기다.
      // ⚠️ **회전과 갈라 둔다**(2026-08-25 · 위협 68). 이미 코드가 있으면 그대로 돌려주고
      //    **폐기하지 않는다** — 한 endpoint 에 「없으면 만들기」와 「있으면 새로 만들기」를
      //    섞으면, 화면이 코드를 얻으려고 부른 요청 하나가 남에게 보낸 링크를 죽인다.
      //    `/friends/code` 보다 **먼저** 와야 한다(아래 m2 정규식과 같은 이유는 아니지만,
      //    경로가 더 길어 순서가 곧 의미다).
      if (path === "/friends/code/ensure" && req.method === "POST") {
        return json(env, req, { code: await myCode(env, uid) });
      }

      // 초대 링크 새로 만들기. 옛 코드는 그 자리에서 죽는다 — 링크가 어디까지 퍼졌는지
      // 모르게 됐을 때 되돌릴 방법이 이것뿐이다(코드에 만료를 두지 않는 이유이기도 하다:
      // 언제 죽일지는 사람이 정한다. 자동 만료는 멀쩡한 링크까지 조용히 끊는다).
      //
      // **이미 맺어진 친구는 그대로다.** 코드는 "요청을 보낼 자격"이지 관계 자체가 아니다.
      // 아래 m2 정규식이 `/friends/code` 도 잡으므로 **이 라우트가 먼저** 와야 한다.
      //
      // ⚠️ **자기 버킷으로 좁게 센다.** 넉넉한 `write`(분당 120)만 걸려 있을 때는 로그인한
      //    계정 하나가 분당 240 D1 쓰기 = 하루 34만(무료 한도 10만)을 태울 수 있었다 —
      //    그게 바닥나면 **정상 사용자의 단어장 저장이 먼저 죽는다**(리미터가 아니라 이 라우트가
      //    증폭기였다). 링크를 새로 만드는 것은 몇 달에 한 번 하는 일이라 분당 5회면 넘친다.
      if (path === "/friends/code" && req.method === "POST") {
        return json(env, req, { code: await rotateCode(env, uid) });
      }

      const m2 = path.match(/^\/friends\/([^/]+)(\/book)?$/);
      if (m2) {
        // `%zz` 같은 반쪽 인코딩은 decodeURIComponent 가 던진다 — 잡지 않으면 500 이 나간다.
        let other;
        try { other = decodeURIComponent(m2[1]); } catch { return json(env, req, { error: "잘못된 주소예요" }, 400); }
        // 친구 단어장 보기. **수락된 친구만** — 요청만 보낸 사이에서는 안 보인다.
        //
        // 관계가 **행 하나**라 "한쪽만 친구인 상태"가 존재하지 않는다. KV 시절엔 두 사람 레코드에
        // 각각 적어서 반쪽이 남을 수 있었고, 그래서 양쪽을 다 확인하는 코드가 따로 필요했다.
        // 여기서는 조인 하나가 곧 권한 판정이다.
        if (m2[2]) {
          if (req.method !== "GET") return json(env, req, { error: "안 되는 요청이에요" }, 405);
          // ⚠️ **정지된 상대의 단어장은 열리지 않는다**(2026-08-26). 조건을 조인 안에 둔다 —
          //    읽고 나서 거르면 그 사이의 정지가 창을 빠져나가고, 무엇보다 거르는 것을
          //    한 자리라도 빠뜨리면 방침이 거짓이 된다.
          //    응답은 「친구가 아닐 때」와 **같다** — 상대가 정지했다는 사실 자체가
          //    그 사람에 관한 정보라, 친구에게도 알리지 않는다.
          const row = await env.DB.prepare(
            `SELECT b.words AS words, b.nickname AS name FROM friendships f
               JOIN users o ON o.id = ?2 AND o.suspended_at IS NULL AND o.leaving_at IS NULL
               LEFT JOIN books b ON b.user_id = ?2
              WHERE f.status = 'accepted'
                AND ((f.requester_id = ?1 AND f.addressee_id = ?2)
                  OR (f.requester_id = ?2 AND f.addressee_id = ?1))
                AND {FENCE}`).bind(uid, other).first();
          if (!row) return notActionable(env, req, "not_friend");
          let words = [];
          try { words = JSON.parse(row.words || "[]") || []; } catch { /* 깨진 행은 빈 단어장 */ }
          return json(env, req, { uid: other, name: row.name || "", words });
        }
        // 수락. 내가 **받은** 요청에만 쓴다 — 없는 요청을 수락해 친구가 되면
        // 상대는 보낸 적 없는 사람에게 단어장이 보인다.
        //
        // 조건이 전부 **UPDATE 문 안에** 있다: 상대가 requester 이고, 나에게 온 것이고, 아직 pending.
        // 하나라도 아니면 changes 가 0 이다 — 읽고 나서 쓰는 사이에 상태가 바뀌어도 안전하다.
        if (req.method === "PUT") {
          // 상한을 **UPDATE 안에서** 센다 — 밖에서 세면 요청 두 개가 동시에 마지막 자리를
          // 채워 51번째 친구가 생긴다. 세는 것은 accepted 만이다(pending 은 아직 친구가 아니다).
          const r = await env.DB.prepare(
            `UPDATE friendships SET status = 'accepted', accepted_at = ?1
              WHERE requester_id = ?2 AND addressee_id = ?3 AND status = 'pending'
                AND (SELECT COUNT(*) FROM friendships f2
                      WHERE (f2.requester_id = ?3 OR f2.addressee_id = ?3)
                        AND f2.status = 'accepted') < ?4
                AND {FENCE}`)
            .bind(Date.now(), other, uid, MAX_FRIENDS).run();
          // changes 가 0 인 이유가 둘이다: 받은 요청이 아니거나, 상한에 걸렸거나.
          // **실패한 뒤에만** 한 번 더 세어 문구를 가른다(정상 경로에는 질의를 늘리지 않는다).
          if (!r.meta || r.meta.changes === 0) {
            const cnt = await env.DB.prepare(
              `SELECT COUNT(*) AS n FROM friendships
                WHERE (requester_id = ?1 OR addressee_id = ?1) AND status = 'accepted' AND {FENCE}`)
              .bind(uid).first();
            return cnt.n >= MAX_FRIENDS
              ? json(env, req, { error: "친구가 너무 많아요" }, 429)
              : notActionable(env, req, "request_not_found");
          }
          return json(env, req, { state: "ok", friend: await briefOne(env, other, true) });
        }
        // 거절 · 요청 취소 · 친구 끊기 — 전부 "이 연결을 지운다" 하나다.
        // **행이 하나라 한 번의 DELETE 로 끝난다.** 관계가 없으면 changes 가 0 이고,
        // 그때는 아무것도 안 쓴 것이다(반복해도 안전하다).
        if (req.method === "DELETE") {
          const r = await env.DB.prepare(
            `DELETE FROM friendships
              WHERE ((requester_id = ?1 AND addressee_id = ?2) OR (requester_id = ?2 AND addressee_id = ?1))
                AND {FENCE}`)
            .bind(uid, other).run();
          if (!r.meta || r.meta.changes === 0) return notActionable(env, req, "not_friend");
          return json(env, req, { ok: true });
        }
      }
    }

    return new Response("shhh! api", { status: 404, headers: cors(env, req) });
}
