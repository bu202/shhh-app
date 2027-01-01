# 운영 절차서 (OPS_RUNBOOK)

이 문서는 **원격에 무엇을 어떤 순서로 만들고 붙이고 배포하는가**만 다룬다.
왜 그렇게 설계했는지는 `docs/STAGE3_SIGNUP_SECURITY_DESIGN.md`, 지금 어디까지 됐는지는
`CLAUDE.md` §1-1 과 `docs/HANDOFF.md` 가 말한다.

> **이 문서는 운영 기록이고 단계표를 두지 않는다.**
> **§0-2 부터는 역사 기록**이라 거기 적힌 판정은 그 시점의 것이다.

<!-- 현재상태:시작 -->
## 0. 지금 상태 (2026-09-02)

- 공식 단계 상태는 `CLAUDE.md` §1-1 의 stage-contract 만 사용한다. 이 문서는 단계 상태를 복제하지 않는다.
  여기 적힌 것은 **운영 관점의 현재 사실**이다.
- ✅ **위협 93·94 의 구현·테스트·돌연변이가 저장소에 있다**(2026-08-31 ·
  `docs/STAGE3_SIGNUP_SECURITY_DESIGN.md` §0-21-6·§0-22-13 의 상태 열). ⛔ **그것은 검증 장치의
  이야기이고 원격 운영과는 무관하다** — 아래 운영 사실은 그대로다.
- **위협 94 까지의 로컬 코드는 저장소에 있고, 그 코드가 2026-09-02 에 배포됐다**(PWA-1 원격 반영) — production
  **`3537f552`**(source **`1e13c8e`** · 2027-01-01 · 화면 결함 하나만 고침) · 직전 `a9ca2ca4`(source `cf0ea50`) · preview **`730686cc`**(같은 source · branch `cf-pages`) ·
  `READY_KEY` 등록. 옛 배포 **제어면** 15개 삭제는 2026-08-22 의 일이다. **계정 인프라는 여전히 미실행** —
  원격 `0005` 미적용 · 원격 D1 쓰기 0건 · ledger D1 미생성 · 미등록 시크릿 5개 · 정리 Worker 미배포 ·
  ~~`EDGE_GUARD` 미등록~~ · `LEDGER` 미바인딩 · OAuth 미활성 · ~~WAF 규칙 0개~~(A안 확정 · 줄 그은 둘은 아래 정정).
  ⚠️ **전제였던 커스텀 도메인은 2026-09-04 에 붙었다** — `withshhh.com` 이 Pages 프로젝트 `shhh-app` 에
  연결돼 있고 실측은 `/` 200 · `/api/ready` 503 · `/api/nope` 404 로 `*.pages.dev` 와 같다.
  **이제 WAF 규칙을 걸 수 있다**(`*.pages.dev` 에는 못 걸었다). ~~아직 하나도 안 만들었다.~~
  ⚠️ **2027-01-01 정정** — 위의 「`EDGE_GUARD` 미등록 · WAF 규칙 0개」는 당시(2026-09-04 전)의 사실이다. 직전 배포 `cf0ea50` 이 `EDGE_GUARD` 를 `waf` 로 선언했고
  운영 `/api/health` 의 `abuseReady` 는 `true` 다. 지금 계정 문을 닫고 있는 것은 `LEDGER` 가 없다는 것이다(로그인 창구까지 503 을 그날 쟀다).
  ⚠️ **계정 기능을 여는 배포가 아니다** — `LEDGER` 가 없으므로 계정 라우트는 두 DB 를 만지기 전에 503 이다(2026-09-04 전에는 `EDGE_GUARD` 가 없어서였다).
- ⛔ **제어면 삭제 · 공개 접근 차단 · 404 는 서로 다른 세 사건이다. 어느 둘도 한 완료로 합치지 않는다.**
  - **제어면 삭제**: ✅ 2026-08-22. 옛 배포 15개를 제어면 배포 목록에서 지웠다(§16).
  - ⚠️ **제어면 삭제만으로는 공개 접근이 안 닫혔다** — 그 실측은 §0-2 에 있다.
  - **공개 접근 차단**: ✅ 2026-08-23. **Pages 프리뷰 액세스**로 막았다 — 옛 15개가 **전부 302 →
    `cloudflareaccess.com`**(401 0건) · canonical `shhh-app.pages.dev` 는 **대상이 아니라 그대로**다(§16-1).
  - ⚠️ **404 가 아니다 · 삭제가 아니다 · 배포 비실행을 증명한 것이 아니다.** 배포는 Access 뒤에 여전히 존재한다.
  - ⚠️ **가역적이다** — 프리뷰 액세스를 끄면 그 자리에서 다시 401 이다. 끄지 않는다(§16-1 의 1번).
  - ⛔ **복원 금지 해제 조건 ⑦(옛 배포 차단 D1~D12)과는 별개다.** 공개 접근 차단 하나로 대체되지 않는다.
- **배포된 source 는 `1e13c8e` 다**(2027-01-01 · production `3537f552` · 실측 기록은 `docs/release/PROD_DEPLOY_PREP.md` §8). 직전은 `cf0ea50`(2026-09-04 · `a9ca2ca4` · 아래 §16-5). **위협 표는 둘이 같다.** **위협 57~94** 의
  수정이 여기 들어 있다. **현재 HEAD 해시를 여기 적지 않는다** — `git rev-parse HEAD` 가 원본이고,
  배포 지점과의 차이는 `git log --oneline 1e13c8e..HEAD` 로 본다.
  실측값의 원본은 `docs/HANDOFF.md` §2 **운영현황** 블록이다.
- **§16-4 의 배포 절차는 2026-09-02 에 다시 실행됐다**(preview → 검증 → production → 검증 · 그 전 실행은 2026-08-24). 나머지 절차
  (ledger D1 생성 · `0005` · 시크릿 · 정리 Worker)는 **한 번도 실행된 적이 없다.**
- **롤백 대상과 방법**: ⚠️ 2027-01-01 — 아래는 `cf0ea50` 이 올라가기 전의 기준이다. 지금 운영(`3537f552`)을 되돌릴 판은 `cf0ea50` 이다(`docs/release/PROD_DEPLOY_PREP.md` §6).
  당시 기준: **검증된 안전 source `e02e810` 을 새 배포로 다시 올린다**
  (`npx wrangler pages deploy dist --project-name shhh-app --branch main --commit-hash <전체 SHA> --commit-dirty=false`).
  ⛔ **옛 위험 세대(`f72f5225` 등)로 되돌리지 않는다** — 그 세대에 위협 52·56 이 살아 있다.
  ⚠️ 직전 production `19e69dee` 도 계정 라우트가 닫힌 확인된 배포라 후보이지만, 그 세대에는
  **위협 57~65** 의 수정이 없다.
- **2026-12-23 — 전환 순서를 §19 한 절에 모았다.** 처음부터 하려면 §19-1 부터 읽는다.
- **2026-12-23 — 연습용 장부 둘을 만들었다**: `shhh-db-staging` · `shhh-ledger-staging`(무료 요금제 ·
  어느 설정에도 안 붙였다). 같은 날 사용자 허락을 받아 공사 스무 파일을 올리고 §19-3 의 첫 줄과 넷째 줄을 쟀다. 운영 장부 `shhh-db` 에는
  질의를 하나도 보내지 않았다.
- **공개 OAuth·계정 기능 출시는 No-Go다.** 이 문서를 끝까지 실행해도 그대로다 —
  남은 것은 §9 에 있다.
- 이 문서의 모든 원격 작업은 **사용자 승인 대상**이다(`CLAUDE.md` §9). Claude 는 실행하지 않는다.

<!-- 현재상태:끝 -->

## 0-2. 이미 실행한 절차와 그때의 실측 (역사 기록)

⛔ **아래는 현재 상태가 아니다.** 지금 사실은 위 §0 현재상태 블록이 말한다.

## 0-0. ~~먼저 할 일~~ **완료** — 공개 배포 안전 동기화 (결정 0 · 2026-08-22)

> ✅ **2026-08-22 실행 완료.** ⚠️ **당시 기록이다** — 그 배포는 2026-08-24 안전 동기화로
> `7362d2f0`(source `e02e810`)에 대체됐고 `19e69dee` 는 **직전** production · **롤백** 후보로
> 남아 있다(§16-5). **당시** 배포 `19e69dee`(source `7477867`) · `READY_KEY` 등록 ·
> `EDGE_GUARD` 미등록. 8단계 확인 결과는 `docs/HANDOFF.md` 「2026-08-22 운영 반영 기록」.
> 아래 표는 **다음에 같은 일을 할 때의 절차**로 남긴다.

**이것은 계정 기능을 여는 배포가 아니다.** 현재 공개 배포(`withshhh.com`)를 최신 로컬의
**닫힌 상태**로 맞추는 배포다. 지금 라이브에 있는 세대는 9판의 방어를 모른다 — 공개 `/ready`
가 두 DB 를 조회하고(위협 56), `RL` 이라는 이름의 값만 있으면 계정 라우트가 열린다(위협 52).

| 순서 | 무엇 | 확인 |
|---|---|---|
| 1 | `READY_KEY` 등록(`wrangler pages secret put READY_KEY`) | `secret list` 에 이름이 뜬다(값은 안 보인다) |
| 2 | **`EDGE_GUARD` 는 넣지 않는다** | `wrangler.jsonc` 의 vars 에 없어야 한다 |
| 3 | 배포 | `--commit-dirty=true` 금지 |
| 4 | 계정 API 가 **D1 접근 전에** 503 | `curl -si .../api/book` → 503 · 본문은 「계정 기능이 아직 열리지 않았어요」 |
| 5 | 비인증 `/ready` 가 진단을 안 준다 | `curl -s .../api/ready` → `{"ok":true,"ready":false,"diagnostics":false}` · 503 |
| 6 | 운영자 키로는 진단이 나온다 | `X-Ready-Key` 를 실어 §8 의 표와 대조 |
| 7 | **계정 없는 PWA 기능**이 그대로 된다 | 사전 검색 · 연습 · 오프라인 · 정책 문서 열람 |
| 8 | `/api/health` 가 버튼을 그리지 말라고 답한다 | `providers: []` · `abuseReady:false` |

⚠️ **4~8 을 실제 공개 주소에서 다시 잰다.** 로컬 통과는 배포 확인이 아니다.
⚠️ 이 배포로 **계정 기능이 열리지 않는다.** 열리는 조건은 §13-2 의 A 안 구성이다.

- **당시 사실 — 2026-08-22 삭제 직후 · Access 적용 전**: 지운 15개의 `<해시>.shhh-app.pages.dev` 가
  **17시간 뒤에도 `/api/book` 에 401 로 답했다.** 캐시가 아니었다. 그것이 다음 조치(Access)의 이유다.


<!-- 배포전필수: LEDGER 바인딩 -->

## 1. 무엇이 필요한가 — 한 장 요약

| 종류 | 이름 | 어디에 | 없으면 |
|---|---|---|---|
| D1 | `shhh-db` (`DB`) | `wrangler.jsonc` | 전부 안 된다 |
| D1 | **`shhh-ledger` (`LEDGER`)** | `wrangler.jsonc` · 정리 Worker 설정 | **사용자 데이터 API 가 전부 503**(fail-closed) |
| 시크릿 | `STATE_KEY` | Pages | 로그인 503 |
| 시크릿 | `RL_KEY` | Pages | 레이트리밋이 세지 않는다 → `/api/ready` 503 |
| 시크릿 | **`SIGNUP_STATE_KEY`**(32바이트 base64url) | Pages | 가입 503 |
| 시크릿 | **`TOMBSTONE_KEY`** | Pages | 가입 503 · 로그인도 닫힌다(제공자를 부르기 전에 로그인 코드의 지문을 이 열쇠로 적는다 — 결정31-가) |
| 시크릿 | `SIGNUP_NOTE_KEY`(32바이트 base64url) | Pages | 새 가입 길(가입 4~8)의 봉인 쪽지 전용 암호화 키(32바이트 base64url · 결정13-다). 가입 6 본인확인 창구가 읽는다(PWA-4 조각 ②) · 그 창구는 본인확인 한도 숫자가 비어 있어 잠겨 있다 — 등록하지 않았다 · ⛔ **`TOMBSTONE_KEY` 는 교체 절차가 생기기 전까지 바꾸지 않는다**(새 가입 길의 가입 시도 번호도 그 키로 요약한다 · 계획서 §13 결정13-다 조건 2) |
| 시크릿 | `IDV_SUBJECT_KEY` | Pages | 본인확인 구분값을 요약하는 HMAC 열쇠(설계서 §5-3 ㅁ · 가입 6). 겸용하지 않는다 — 등록하지 않았다(창구가 잠겨 있다) |
| 시크릿 | `BIRTHDATE_KEY`(32바이트 base64url) | Pages | 생년월일을 잠그는 AES-GCM 열쇠(설계서 §5-3 ㅁ · 가입 6 · 정확히 32바이트) — 등록하지 않았다(창구가 잠겨 있다) |
| 시크릿 | `PROVIDER_TOKEN_KEY`(32바이트 base64url) | Pages | 처음 오신 분의 제공자 접근 열쇠를 첫 봉인 쪽지 안에 잠그는 AES-GCM 열쇠(규칙 R-SEAL-10 ① · 가입 4 · 정확히 32바이트) · 기존 회원이 로그인하면 그 회원의 접근 열쇠도 이것으로 잠가 마지막 방문 날짜와 함께 적는다(규칙 R-PROV-1). ⛔ **등록하는 순간 기존 회원의 열쇠 보관이 시작된다 — 개인정보처리방침이 그 두 가지를 먼저 말해야 한다** — 등록하지 않았다(없으면 첫 쪽지가 안 나가고 열쇠도 안 맡는다) |
| 시크릿 | **`DELETION_KEY`** | Pages | 계정 삭제 503 |
| 시크릿 | `KAKAO_ID` `KAKAO_SECRET` `NAVER_ID` `NAVER_SECRET` `GOOGLE_ID` `GOOGLE_SECRET` | Pages | 그 제공자 버튼이 안 뜬다 |
| 시크릿 | `MASTER_UIDS` | Pages | 아무도 마스터가 아니다 |
| 시크릿 | `DEV_ORIGINS` | **개발 Worker 에만** | 로컬·LAN 화면이 서버를 못 부른다(CORS). ⛔ **운영에 넣지 않는다** — 지금 배포된 옛 코드에서는 넣으면 `/api/login/kakao?return=http://192.168.…` 로 세션이 같은 와이파이의 남의 서버로 간다. 로컬 코드에서는 로그인 뒤 돌아갈 주소는 이 값과 상관없이 늘 `APP_ORIGIN` 하나다(2026-12-23 · PWA-4 묶음 5) — 로그인은 https 주소에서만 된다 — 쿠키에 `Secure` 가 붙어 있어 http 로컬 화면의 로그인은 지원하지 않는다 |
| 변수 | `APP_ORIGIN` | `wrangler.jsonc` | 복귀 주소 검증이 안 선다. **origin 만** — 네이버 복귀 주소도 여기서 파생한다(별도 `APP_URL` 폐지) |
| 변수 | **`EDGE_GUARD`** (`waf` 또는 `ratelimit`) | `wrangler.jsonc` | **계정 라우트가 전부 503** — 선언되지 않은 방어를 있다고 보지 않는다(위협 52·55). 모드별 절차는 §13-2 |
| 바인딩 | `RL`(엣지 레이트리밋) | `wrangler.jsonc` | `EDGE_GUARD="ratelimit"` 인데 없거나 `limit()` 이 함수가 아니면 **`none` 으로 떨어져 계정 라우트 503**. ⚠️ **Pages Functions 에는 못 붙인다**(§13) |
| 시크릿 | **`READY_KEY`** | Pages | `/api/ready` 의 **진단을 아무도 못 본다**(키 없는 호출은 DB 를 만지지 않고 503). 없다고 전부 공개로 돌아가지 않는다(위협 56) |
| 시크릿 | **`SESSION_ENVELOPE_KEY`** | Pages | 세션 쿠키 서명을 만들 수도 확인할 수도 없다 → **계정 라우트 전부 503**. ⚠️ **바꾸면 모든 세션이 로그아웃된다**(§5-1) |
| 시크릿 | **`TURNSTILE_SECRET`** | Pages | **공개 회원가입만** 503. 로그인·읽기·쓰기에는 안 쓴다(결정 3) |
| 변수 | **`TURNSTILE_SITE_KEY`** | `wrangler.jsonc` vars | 가입 화면이 위젯을 못 그린다 → `signupReady:false`. **공개 값이다** |
| 변수 | `DEV_RATE_LIMIT` | **로컬 전용**(`.dev.vars`·테스트) | 로컬에서 계정 라우트가 503. ⛔ **배포 설정에 넣지 않는다** — 넣으면 남용 방어 없이 열린 채 배포된다. 이 값으로는 `/api/ready` 가 200 이 되지 않는다 |

> **서로 겸용하지 않는다.** 용도가 다른 비밀값을 돌려 쓰면 하나를 교체할 때 다른 하나가 같이
> 무너진다. `STATE_KEY`(로그인 state 서명) · `SIGNUP_STATE_KEY`(가입 state 암호화) ·
> `TOMBSTONE_KEY`(소비 표식) · `DELETION_KEY`(삭제 표식) · `RL_KEY`(리미터 버킷) ·
> `SESSION_ENVELOPE_KEY`(세션 쿠키 서명) · `READY_KEY`(진단) · `TURNSTILE_SECRET`(사람 확인)은
> **여덟 개의 다른 값**이다. `scripts/test-friends.mjs` T71-e 가 겸용을 실제로 거부하는지 잰다.

### 5-1. ⚠️ `SESSION_ENVELOPE_KEY` 를 바꾸면 **전원 로그아웃**이다

세션 쿠키는 이 키로 서명돼 있고, 검증은 **D1 을 만지기 전에** 일어난다(결정 4). 키를 바꾸면
기존 쿠키의 서명이 전부 안 맞아 **모든 사용자가 즉시 로그아웃**된다 — `sessions` 행은 남아
있지만 아무도 그 행에 닿지 못한다(다음 로그인에 정리된다).

- **교체가 정당한 때**: 키가 샜다고 볼 만한 사건. 그때는 전원 로그아웃이 **목적**이다.
- **교체하면 안 되는 때**: 「정리하는 김에」. 사용자에게는 이유 없는 강제 로그아웃으로 보인다.
- 교체 절차: 새 값 등록 → 배포 → `/api/ready` 200 확인 → 공지. 되돌려도 옛 쿠키는
  이미 브라우저에서 지워졌을 수 있으므로 **롤백이 원상복구가 아니다.**

**목록을 손으로 세지 않는다.** `scripts/test-config.mjs` 가 코드에서 `env.*` 를 읽어
이 표·README·`worker/SETUP.md`·`wrangler.jsonc` 와 대조한다. 코드가 새 값을 요구하는데
문서에 없으면 `npm test` 가 실패한다.

## 2. ledger D1 만들기

```bash
npx wrangler d1 create shhh-ledger              # → database_id 가 출력된다
# migration 을 **번호 순서대로** 건다. 새로 만드는 DB 라도 순서를 지킨다 —
# `worker/ledger-schema.sql` 은 현재 기준 스키마일 뿐 운영 migration 파일이 아니다.
# ⛔ 빈 장부이므로 **전부를 한 번에** 올린다(회의 19) — 사본 도구가 뒤쪽 공사의 칸을 읽어서, 나누면 사본을 못 뜬다.
for f in migrations-ledger/0*.sql; do echo "== $f"; npx wrangler d1 execute shhh-ledger --remote --file "$f" || break; done
# 표가 다 생겼는지 — 아래 이름이 모두 보여야 한다:
#   admin_reads backups cleanup_runs daily_counts deletion_jobs deletion_keys deletions lease_resolutions maintenance rate_limits transitions write_leases
npx wrangler d1 execute shhh-ledger --remote --command "SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name"
# 초기 행이 들어갔는지 (mode=open · epoch 는 아무 값)
npx wrangler d1 execute shhh-ledger --remote --command \
  "SELECT mode, epoch FROM maintenance WHERE id = 1"
npx wrangler d1 execute shhh-ledger --remote --command \
  "SELECT COUNT(*) FROM deletions; SELECT COUNT(*) FROM write_leases; SELECT COUNT(*) FROM cleanup_runs; SELECT COUNT(*) FROM deletion_keys; SELECT COUNT(*) FROM rate_limits"
```

- ⛔ 최상위에 붙이기 전에 미리보기 배포를 먼저 갈라 둔다(§19-2) — 안 그러면 미리보기가 운영 장부를 만진다.
- `database_id` 는 **비밀값이 아니다**(KV 네임스페이스 id 와 같은 성격). 설정 파일에 적어도 된다.
- ⚠️ **id 를 추측해서 미리 적지 않는다.** 가짜 id 는 배포를 통과하고 **첫 질의에서** 터진다.
- ⚠️ 도중에 멈췄으면 처음부터 다시 돌리지 않는다 — 칸을 더하는 공사는 두 번 돌리면 실패한다. 멈춘 파일부터 이어서 올린다.
- ⚠️ 표가 다 있어야 한다(`0003` 이 `rate_limits` 를 더했다 — 남용 방지 카운터가
  2026-08-20 에 주 D1 에서 옮겨 왔다 · 위협 49). `readMode()` 가 지나가는 것은 `maintenance`
  하나뿐이라, 절반만 걸린 ledger 는 게이트를 멀쩡히 통과하고 **첫 계정 삭제에서만** 터진다.
  그 실패를 배포자가 먼저 보게 하려고 `/api/ready` 의 `ledger` 가 여섯 표를 다 건드린다.
- ⚠️ **`deletion_keys` 는 비워 둔다. 손으로 채우지 않는다.** 첫 계정 삭제가 지금 `DELETION_KEY` 의
  검사값을 스스로 적는다(TOFU). 손으로 적으면 「그때 그 키」의 증거가 아니라 **적은 사람의 주장**이
  된다. 이 표가 있어야 reconciliation 이 잘못된 키로 살아 있는 계정을 승격하지 않는다(위협 46).
- ⛔ **`DELETION_KEY` 를 바꾸면서 `DELETION_KEY_VERSION` 을 그대로 두지 않는다.** 그러면 다음
  삭제가 `DELETION_KEY mismatch` 로 503 이 된다(그게 맞는 실패 방향이다 — 조용히 도는 것보다 낫다).

**중단 기준:** 위 두 확인 질의 중 하나라도 실패하면 여기서 멈춘다. 다음 단계로 가지 않는다.

## 3. 정리 Worker 설정 만들기

```bash
cp worker/cleanup/wrangler.example.jsonc worker/cleanup/wrangler.jsonc
# 만들어진 파일에서 LEDGER 의 database_id 를 §2 의 결과로 바꾼다 (0000PLACEHOLDER… 자리)
```

- `worker/cleanup/wrangler.jsonc` 는 **`.gitignore` 에 있다.** 템플릿과 실제 설정을 파일로
  갈라 둔 이유는 하나다 — placeholder 가 배포 경로에 들어갈 수 없게 하려고.
- 배포는 §6 에서 한다. 여기서는 파일만 만든다.

## 4. Pages 에 바인딩 추가

`wrangler.jsonc` 의 `d1_databases` 에 한 줄 더한다.

```jsonc
{ "binding": "LEDGER", "database_name": "shhh-ledger", "database_id": "<§2 의 결과>" }
```

- ⚠️ **대시보드에서 붙이는 길은 없다.** Pages 프로젝트에 Wrangler 설정 파일이 있으면
  공식 문서상 그 파일이 원본이 되고 대시보드에서 같은 항목을 편집할 수 없다
  ("This file becomes the source of truth when used, meaning that you can not edit the same
  fields in the dashboard" — Pages / Wrangler configuration).
- 커밋한다. `--commit-dirty=true` 로 배포하지 않으므로 커밋이 먼저다.

### 4-1. `vars` — 요금제 선언 `D1_PLAN` (2026-08-26)

같은 파일의 `vars` 에 **지금 쓰는 D1 요금제**를 적는다. 값은 `"free"` 또는 `"paid"` 다.

```jsonc
"D1_PLAN": "free"
```

왜 필요한가: 삭제 표식은 「복원으로 되살아난 계정을 다시 지우기 위한 값」이라 **되돌릴 수
있는 창보다 오래** 살아 있어야 한다. 그 창은 D1 Time Travel 이 정하고(Free 7일 · Paid 30일),
코드는 요금제를 알 방법이 없다.

- ⚠️ **모르는 값·빈 값은 가장 긴 창(30일)** 으로 떨어진다 — 표식이 더 오래 남을 뿐이라
  **안전한 방향**이다. 빠뜨렸다고 사이트가 멈추지 않는다.
- ⛔ **위험한 방향은 그 반대다** — 유료로 옮겼는데 여기가 `free` 인 채로 남는 것.
  코드는 그것을 못 막으므로 요금제 전환은 **운영 게이트**다(§18-1).

## 5. 시크릿 등록

```bash
# 값은 명령 출력·로그·커밋 어디에도 남기지 않는다. 히스토리에도 남기지 않는다:
#   ⚠️ zsh 에서는 명령 앞에 **공백 한 칸**을 두면 히스토리에 안 남는다(setopt HIST_IGNORE_SPACE).
#   ⚠️ `echo "값" | wrangler …` 를 쓰지 않는다 — 히스토리와 프로세스 목록에 값이 남는다.
#   아래처럼 파일도 거치지 않고 표준입력으로 넣는다(입력이 화면에 안 보인다).
 npx wrangler pages secret put SIGNUP_STATE_KEY --project-name shhh-app
 npx wrangler pages secret put TOMBSTONE_KEY    --project-name shhh-app
 npx wrangler pages secret put DELETION_KEY     --project-name shhh-app

# 등록된 이름 목록(값은 안 보인다)
npx wrangler pages secret list --project-name shhh-app
```

- `SIGNUP_STATE_KEY` 는 **base64 로 디코딩했을 때 정확히 32바이트**여야 한다. 아니면 가입이
  fail-closed 다(짧은 키를 조용히 늘려 쓰지 않는다). 만드는 법:
  `openssl rand -base64 32` — **출력은 이 문서에도, 커밋에도, 채팅에도 붙여넣지 않는다.**
- `TOMBSTONE_KEY` · `DELETION_KEY` 는 길이 제약이 없다. `openssl rand -base64 32` 로 충분하다.
- ⚠️ **preview 환경에는 아직 `RL_KEY` 가 없다.** preview 로도 계정 기능을 여는 날 같이 넣는다.

**중단 기준:** `secret list` 에 §1 표의 이름이 전부 보이지 않으면 배포하지 않는다.

## 6. 주 D1 에 `0005` 적용

```bash
# 1) 백업 먼저. 복원 시험까지 끝내고 진행한다(docs/HANDOFF.md §4-3).
npx wrangler d1 export shhh-db --remote --output backup-$(date +%Y%m%d).sql
# 2) 적용 전 실측 — 새 표가 아직 없어야 한다
npx wrangler d1 execute shhh-db --remote --command \
  "SELECT name FROM sqlite_master WHERE type='table' AND name IN ('policy_events','consumed_signup_states')"
# 3) 적용
npx wrangler d1 execute shhh-db --remote --file migrations/0005_policy_events_and_signup_states.sql
# 4) 적용 후 실측 — 두 표가 생겼고 users 는 그대로다
npx wrangler d1 execute shhh-db --remote --command \
  "SELECT COUNT(*) AS users FROM users; SELECT COUNT(*) AS pe FROM policy_events; \
   SELECT COUNT(*) AS css FROM consumed_signup_states"
```

**중단 기준:** ③이 실패하면 ④를 하지 않고 멈춘다. `users` 수가 변했으면 즉시 멈추고 조사한다.

## 6-1. 주 D1 에 `0006` 적용 — 쓰기 fence (2026-08-25)

`0006` 은 주 D1 에 `write_fence` 한 행을 만든다. 이것이 ledger 의 `maintenance.epoch` 을
주 D1 안으로 복제한 값이고, 사용자 데이터를 만지는 **모든 문장**이 이 값을 술어로 들고 나간다.

⚠️ **적용 직후에는 일부러 어긋나 있다.** `0006` 은 `epoch = 0` 을 넣는데 ledger 쪽은
그동안 전환한 만큼 올라가 있다. 그 어긋남이 곧 fail-closed 이고, **§6-2 의 동기화를 돌리기
전까지 계정 라우트는 전부 503 이며 `/api/ready` 가 `fenceSynced:false` 다.** 그것이 정상이다.

```bash
# 1) 적용 전 — 표가 아직 없어야 한다
npx wrangler d1 execute shhh-db --remote --command \
  "SELECT name FROM sqlite_master WHERE type='table' AND name='write_fence'"
# 2) 적용
npx wrangler d1 execute shhh-db --remote --file migrations/0006_write_fence.sql
# 3) 적용 후 — 행 하나 · epoch 0
npx wrangler d1 execute shhh-db --remote --command "SELECT * FROM write_fence"
```

## 6-2. ledger 에 `0004` 적용 + 두 DB 동기화 (2026-08-25)

✅ `0004` 는 §2 에서 이미 함께 올라간다 — 여기서는 무엇이 생기는지와 맞추는 까닭만 읽는다. 맞추는 명령은 §19-6 이다.

`0004` 는 `maintenance.pending_transition` 컬럼과 `transitions`·`lease_resolutions` 두 표를
더한다. ⚠️ **`ALTER TABLE ADD COLUMN` 은 `IF NOT EXISTS` 를 못 쓴다** — 두 번 돌리면 실패한다.
이미 적용됐는지는 컬럼 목록으로 확인한다.

```bash
# 1) 이미 적용됐나
npx wrangler d1 execute shhh-ledger --remote --command "PRAGMA table_info(maintenance)"
#    → pending_transition 이 보이면 건너뛴다
# 2) 적용
npx wrangler d1 execute shhh-ledger --remote --file migrations-ledger/0004_transition_and_lease_resolution.sql
# 3) 확인
npx wrangler d1 execute shhh-ledger --remote --command \
  "SELECT name FROM sqlite_master WHERE type='table' AND name IN ('transitions','lease_resolutions')"
```

**그 다음 두 DB 를 맞춘다.** 맞추는 것은 SQL 이 아니라 **전환 프로토콜**이다 — 신규 lease 를
막고, 주 D1 fence 를 올리고, ledger 를 확정하는 세 단계다(`worker/ops.js` 의 `setMode` · 원격에서 부르는 길은 `scripts/ops.mjs` · §19-6).
⚠️ **손으로 `UPDATE write_fence` 를 치지 않는다.** 그러면 신규 lease 차단 단계를 건너뛰어,
그 창에 들어온 요청이 옛 epoch 을 들고 나가 곧바로 막힌다(사용자에게는 이유 없는 503 이다).

**중단 기준:** ③ 의 두 표가 안 보이면 배포하지 않는다. 동기화 뒤 `/api/ready` 의
`fenceSynced` 가 `true` 가 아니면 **계정 라우트를 열지 않는다** — 그 상태에서는 어차피
모든 사용자 데이터 문장이 0행이다.

## 6-4. 주 D1 에 `0007` 적용 — 계정 처리정지 (2026-08-26)

`0007` 은 `users` 에 `suspended_at` 한 칸을 더한다. 방침의 「처리정지」가 가리키는 **실제 상태**다.

⚠️ **`ALTER TABLE ADD COLUMN` 은 `IF NOT EXISTS` 를 못 쓴다** — 두 번 돌리면 실패한다.

```bash
# 1) 이미 적용됐나
npx wrangler d1 execute shhh-db --remote --command "PRAGMA table_info(users)"
#    → suspended_at 이 보이면 건너뛴다
# 2) 적용
npx wrangler d1 execute shhh-db --remote --file migrations/0007_account_suspension.sql
# 3) 확인 — 정지된 계정 0건이어야 한다(새 칸이므로 전부 NULL)
npx wrangler d1 execute shhh-db --remote --command \
  "SELECT COUNT(*) AS suspended FROM users WHERE suspended_at IS NOT NULL"
```

**중단 기준:** ③ 이 0 이 아니면 배포하지 않는다 — 새 칸에 값이 있을 수 없다.

## 6-5. ledger 에 `0005` 적용 — 백업 inventory (2026-08-26)

✅ `0005` 도 §2 에서 이미 함께 올라간다. 아래는 까닭과 확인 명령이다.

`0005` 는 `backups` 표를 만든다. **이 표가 없으면 정리 크론이 삭제 표식 정리에서 실패한다** —
그건 결함이 아니라 의도된 fail-closed 다(「백업이 있는지 모른다」를 「없다」로 읽지 않는다).

⛔ **그러므로 이 migration 은 정리 Worker 배포보다 **먼저** 적용한다.**

```bash
# 1) 적용
npx wrangler d1 execute shhh-ledger --remote --file migrations-ledger/0005_backup_inventory.sql
# 2) 확인 — 표가 있고 0행이다
npx wrangler d1 execute shhh-ledger --remote --command \
  "SELECT COUNT(*) AS n FROM backups"
```

**중단 기준:** ②가 실패하면 정리 Worker 를 배포하지 않는다.

⚠️ **2026-08-28 에 `0001` 과 `0005` 를 고쳤다**(후속 migration 이 아니다). `cleanup_runs` 에
`recon_cursor` 칸이, `backups` 의 CHECK 에 `'uploading'` 이 들어갔다. 그렇게 한 근거는
같은 날 `npx wrangler d1 list` 실측이다 — **계정에 있는 D1 은 `shhh-db` 하나뿐이고 ledger D1 은
만들어진 적이 없다.** 적용된 적 없는 migration 위에 `ALTER` 를 쌓으면 순서가 곧 조건이 되고,
SQLite 는 `CHECK` 를 `ALTER` 로 바꾸지도 못한다.

⛔ **이 전제가 깨졌다면**(누군가 그 사이에 ledger D1 을 만들었다면) 이 파일들을 그대로 적용하지
않는다. 먼저 `npx wrangler d1 list` 로 다시 확인하고, 이미 있으면 `backups` 재생성 migration 과
`ALTER TABLE cleanup_runs ADD COLUMN recon_cursor TEXT NOT NULL DEFAULT ''` 를 **후속 번호**로
써야 한다.

## 6-6. 백업용 R2 버킷과 `BACKUPS` 바인딩 (2026-08-27)

⚠️ **옛 ledger `0006`(백업 칸 더하기)은 없어졌다** — 지금의 `0006` 은 다른 공사다(관리자 열람 대장). `object_bytes`·`object_hash` 를 비롯한 백업 inventory 의
칸이 전부 **`0005` 하나** 안으로 들어갔다 — ledger D1 이 아직 만들어지지도 않았으므로
적용된 적 없는 `ALTER` 를 따로 들고 있을 이유가 없다. 적용은 §6-5 의 `0005` 하나로 끝난다.

정리 Worker 가 백업 inventory 를 **자동으로** 맞추려면 R2 에 「그 객체가 아직 있나」를 물어야
하고, Worker 안에서는 REST API 가 아니라 **바인딩**으로 묻는다(공식 Workers best practices —
`https://developers.cloudflare.com/workers/best-practices/workers-best-practices/`).

⛔ **막는 백업 행이 있는데 `BACKUPS` 바인딩이 없으면 정리 회차가 실패한다.** 조용히 넘어가지
않는다 — 그 배포는 inventory 를 영원히 못 닫고, 그러면 삭제 표식의 보유기간이 사실상 무한이 된다.
(막는 행이 하나도 없으면 바인딩 없이도 정상이다. 아직 백업을 안 쓰는 배포가 그 상태다.)

```bash
# 1) 버킷 생성 — 이름은 backup 도구의 BACKUP_R2_BUCKET 과 같아야 한다
npx wrangler r2 bucket create shhh-backups
# 2) 7일 만료 lifecycle 규칙을 대시보드에서 건다 (prefix: shhh/)
#    ⚠️ 「7일에 삭제」가 아니다 — 표시 뒤 실제 삭제까지 통상 하루가 더 걸린다
# 3) 정리 Worker 설정의 r2_buckets 에 BACKUPS 를 적는다 (템플릿에 이미 있다)
#    worker/cleanup/wrangler.jsonc
# 4) 배포 후 확인 — 다음 회차의 cleanup_runs 에 실패가 없어야 한다
npx wrangler d1 execute shhh-ledger --remote --command \
  "SELECT last_ok_at, fail_streak, last_error FROM cleanup_runs WHERE id = 1"
```

**중단 기준:** ①이 실패하면 정리 Worker 를 배포하지 않는다 — 배포하면 매 회차가 실패한다.

**켜기 전에 아는 것**(2026-12-24 · 공식 문서만 읽었고 결제 화면은 열어 보지 않았다):

- 켜려면 대시보드에서 R2 구독 결제 절차를 끝내야 하고(`https://developers.cloudflare.com/r2/get-started/`), 구독을 사려면 기본 결제 수단이
  있어야 한다(`https://developers.cloudflare.com/billing/get-started/create-billing-profile/`). **사용자가 직접 한다.**
- **기본 저장 등급(Standard)만** 매달 저장 10GB · 쓰기류 100만 번 · 읽기류 1,000만 번까지 0달러다(다른 등급은 처음부터 돈이 든다). 넘으면 저장은 GB 당 한 달 0.0185달러다
  (`https://developers.cloudflare.com/r2/pricing/` — 2027-01-01 전에 켠 구독은 2027-03-15 까지 0.015달러).
- ⛔ **한도에 닿아도 저절로 멈추지 않는다** — 예산 알림은 메일만 보내고 사용을 막지 않는다
  (`https://developers.cloudflare.com/billing/manage/budget-alerts/`).

### 6-6-1. 자동 reconciliation 이 안 도는지 어떻게 아나

크론이 한 회차에 보는 것은 **막는 행 25개까지**이고, 각 행마다 `head()` 한 번이다.
아래 셋 중 하나라도 있으면 그 회차는 **실패**로 끝나고 `fail_streak` 가 오른다.
연속 3회에 닿으면 `/api/ready` 의 `cleanupAlert` 가 참이 된다.

| 무엇 | 뜻 | 사람이 할 일 |
|---|---|---|
| `unknown` | R2 가 답을 못 했다 — **부재가 아니다** | R2 상태·바인딩·자격증명을 본다. 그동안 행은 계속 막는다(맞는 방향) |
| `overdue` | 만료 예정 + 2일이 지났는데 **아직 있다** | lifecycle 규칙이 실제로 걸렸는지 본다. ⛔ 시각을 근거로 행을 닫지 않는다 |
| `failed` | 전이표가 막았거나 그 사이에 누가 옮겼다 | 그 `backup_id` 의 `status` 를 직접 본다 |

⛔ **`node scripts/backup.mjs reconcile` 은 보조 수단이다.** 자동화의 대체물이 아니다 —
사람이 잊으면 그대로이고, 잊었다는 사실조차 아무 데도 안 남는다.

## 6-2-1. 확정되지 않은 삭제 표식이 남았을 때 (2026-08-27 · 독립 검토 #5)

**증상:** `/api/ready` 의 `cleanupAlert` 가 참으로 걸려 있고, ledger 의 `deletions` 에
`confirmed_at IS NULL` 인 행이 있는데 **그 계정은 주 D1 에 멀쩡히 살아 있다.**

**왜 생기나:** `DELETE /api/me` 는 표식(`pending`)을 **먼저** 남기고 주 D1 을 지운다. 그 사이에
다른 기기가 로그아웃하면 행위자 세대가 어긋나 삭제 문장이 0행이 되고, 요청은 **401** 로 끝난다 —
계정은 그대로이고 표식만 남는다. 사용자는 다시 로그인해서 한 번 더 누르면 되지만, **표식은
자동으로 사라지지 않는다.**

⛔ **자동으로 지우지 않는 것이 의도다.** 표식과 계정은 **다른 DB** 에 있어 한 문장으로 확인할 수
없다 — 「계정이 있으니 표식을 지운다」를 코드로 하면, 그 확인과 삭제 사이에 진짜 탈퇴가 끼어들
때 **되살아난 계정을 다시 지울 근거가 사라진다.** 잃는 방향이 반대다.

**대응:** `reconcile()` 이 이런 행을 **`keep`** 으로 분류한다(승격도 삭제도 하지 않는다).
지워야 한다면 `removeStalePending` 의 **5개 조건**(계정 존재 재확인 포함)을 사람이 밟는다 —
`docs/STAGE3_SIGNUP_SECURITY_DESIGN.md` §10-5-1 S6·Q7b.

⚠️ **경보가 켜져 있다는 것 자체가 맞는 동작이다.** 조용히 지우는 것보다 사람이 보는 쪽이 낫다.

## 6-3. stale write lease 사고 대응 (2026-08-25)

**증상:** `/api/ready` 가 정상인데 `drainState()` 의 `stale` 이 0 이 아니고, 그래서
`markDrained()` 와 reconciliation 이 계속 거부된다. 원인은 요청이나 크론이 해제 전에 끝난 것이다.

⛔ **`DELETE FROM write_leases` 를 손으로 치지 않는다.** 그 행이 「아직 안 끝났다」의 유일한
증거이고, 지우면 복원 금지가 저절로 풀린다.

⛔ **「시간이 지났으니 죽었을 것」을 근거로 삼지 않는다.** Workers 의 CPU 제한과 HTTP 요청의
wall-clock 수명은 다른 것이고, 클라이언트 연결이 유지되는 동안 요청은 하드 제한 없이 살아
있을 수 있다. 안전 근거는 **구조적 fencing** 이다 — 옛 epoch 의 요청은 두 DB 어디에도
한 줄도 쓸 수 없다.

절차는 `resolveStaleLeases()` 하나이고, 아홉 조건을 **코드가** 확인한다(강제 진행 플래그가 없다).

1. `setMode(env, "maintenance")` — 또는 복원 준비 중이면 `restore_closed`
2. 전환이 끝났는지 확인: `/api/ready` 의 `fenceSynced === true`
3. `resolveStaleLeases(env, { operatorRef: "ops-YYYY-MM-DD", reasonCode: "<열거값>" })`
   - `reasonCode` 는 `worker_terminated` · `release_failed` · `ledger_unavailable` ·
     `unknown_after_incident` 넷 중 하나다. **자유 입력이 아니다.**
   - `operatorRef` 는 **비식별 라벨**이다. 이메일·이름을 적지 않는다.
4. 결과가 `ok:false` 면 `why` 를 읽고 **그 조건을 먼저 해결한다.** 우회로가 없다.
5. 해제 뒤 `drainState()` 의 `drained` 가 참이 되는지 확인한다.

**남는 기록:** `lease_resolutions` 에 lease_id·epoch·시각·사유코드·운영자 라벨만 `CONFIRMED_RETENTION` 동안 보관된다.
⚠️ **숫자를 여기 적지 않는다** — 2026-08-26 에 37일에서 15일로 재계산됐고(Free 요금제), 원본은 `worker/ledger.js` 의 상수 하나다.
IP·UID·요청 경로·자유 입력 사유는 저장하지 않는다(사용자 결정 1 · 2026-08-25).
기한이 지나도 남아 있으면 `/api/ready` 의 `cleanupAlert` 가 참이 된다.

## 6-3-1. 별명 신고를 받았을 때 (2026-12-23 · 규칙 R-NICK-1)

**비유**: 누가 이름표에 나쁜 말을 적었다고 알려 왔다. 직원이 눈으로 보고, 맞으면 이름표만 비운다. 사람을 내보내지 않는다.

금칙어 목록은 언제나 늦어서 걸러지지 않는 말이 남는다. 친구 화면이 `privacy@withshhh.com` 으로 알려 달라고 적는다.

1. **눈으로 본다.** 신고 메일의 별명이 정말 불쾌한 말인지 사람이 판단한다. 아니면 여기서 끝낸다.
2. **누구인지 찾는다** — 0줄이면 이미 고친 것이니 여기서 끝낸다. 별명은 겹칠 수 있다. 두 줄 이상이면 신고하신 분께 **친구 화면에 보이는 별명 글자**를 다시 여쭌다.
   ⛔ 신고당한 분의 계정 번호나 다른 정보를 신고하신 분께 알려 드리지 않는다.
   ```bash
   read -r NICK                                                          # 별명을 붙여 넣고 엔터
   HEX=$(printf %s "$NICK" | xxd -p | tr -d '\n' | tr a-f A-F)            # 글자를 숫자로 — 따옴표가 든 별명도 안전하다
   npx wrangler d1 execute shhh-db --remote --command "SELECT user_id, nickname FROM books WHERE hex(nickname) = '$HEX'"
   npx wrangler d1 execute shhh-ledger --remote --command "SELECT epoch FROM maintenance WHERE id = 1 AND mode = 'open' AND pending_transition IS NULL"
   ```
   둘째 명령이 **0줄이면 저장을 멈춘 동안이다 — 여기서 멈추고 다시 열린 뒤에 한다.** 주 장부의 `write_fence` 를 읽지 않는다:
   멈춘 동안에도 숫자는 나오므로, 그 숫자로는 아래 명령이 그대로 통한다.
3. **별명만 비운다.** 단어장 · 친구 · 계정은 그대로다. 조건에 그 별명을 다시 적는 까닭은, 그사이 본인이 고쳤으면 0행이 되게 하려는 것이다.
   2 에서 읽은 뒤 멈춤이 시작돼도 0행이 되게, 앱의 쓰기와 같은 조건(2 에서 읽은 `epoch`)을 붙인다 — 멈추는 전환은
   언제나 주 장부의 숫자를 먼저 올린다(`worker/ops.js` 의 `setMode`). ⛔ 별명 글자를 명령에 그대로 넣지 않는다.
   ```bash
   npx wrangler d1 execute shhh-db --remote --command "UPDATE books SET nickname = '' WHERE user_id = '<위에서 찾은 번호>' AND hex(nickname) = '$HEX' AND EXISTS (SELECT 1 FROM write_fence WHERE id = 1 AND epoch = <2 에서 읽은 값>)"
   ```
4. 그 화면을 보던 친구에게는 「이름 없는 친구」로 보인다. 신고 메일은 처리한 뒤 지운다.

⚠️ 같은 분이 되풀이하면 지금은 다시 비우는 것까지다. 계정을 막는 규칙은 정한 적이 없다 — 필요해지면 선택지를 만들어 여쭌다.
관리자 화면이 생기면(`APP-4`) 이 절차를 그 화면으로 옮긴다.

## 7. 배포 — 순서가 곧 방어다

⛔ **전체 순서의 원본은 §19-1 이다**(2026-12-23). 이 절은 그 표의 차례 10 에서 치는 명령을 담는다.

**순서를 바꾸지 않는다.** 앞의 것이 없으면 뒤의 것이 사용자에게 오류로 보인다.

⚠️ **배포가 끝나면 `scripts/deployed.mjs` 의 `DEPLOYED_SOURCE` 를 그 source 커밋으로 바꾼다.**
그 한 줄이 「무엇이 배포됐나」의 원본이고, 나머지 숫자는 전부 git 에서 파생된다. 갱신을 잊으면
`scripts/test-docs.mjs` 가 배포 주장을 **옛 커밋**과 대조하므로 시끄럽게 실패한다 —
조용히 낡지는 않는다.

1. §2 ledger D1 생성 + migration
2. §5 시크릿 등록
3. 주 D1 공사 전부 — §19-5 · §19-7 · §19-8(⛔ 당시 사실: 이 줄은 「§6 주 D1 `0005` 적용」뿐이었다)
4. §4 바인딩 커밋
5. **앱 배포** — `npm test` 통과 후, 커밋한 상태에서:
   ```bash
   npm run build
   npx wrangler pages deploy --project-name shhh-app --branch main
   ```
   - `--branch main` 을 빼면 프리뷰로 간다(git 브랜치가 `cf-pages` 다).
   - **`--commit-dirty=true` 를 쓰지 않는다.** 무엇이 올라갔는지 커밋으로 되짚을 수 없으면
     롤백할 대상이 없어진다.
6. **정리 Worker 배포** — `npx wrangler deploy --config worker/cleanup/wrangler.jsonc`
7. §8 검증

> **개인정보 문서와 코드는 같은 배포에 실린다.** `privacy.html`·`policies/` 는 `dist/` 안에
> 있으므로 앱 배포 하나로 원자적으로 바뀐다. **문서만 먼저 바꾸거나 코드만 먼저 바꾸지 않는다** —
> 화면이 말하는 것과 서버가 하는 것이 어긋나는 창이 생긴다.

**중간 실패 시:** 5에서 실패하면 6을 하지 않는다(크론이 없는 것보다 앱이 반쯤 바뀐 것이 나쁘다).
6에서 실패하면 앱은 그대로 두고 크론만 다시 배포한다 — 정리가 밀리는 것은 `/api/ready` 의
`cleanupStale` 로 보이고 사용자를 막지 않는다. 롤백 절차는 `docs/HANDOFF.md` §4-3.

## 8. 배포 후 확인 — `/api/ready` 의 기대값

```bash
# ⚠️ 진단은 운영자 키를 요구한다(위협 56). 키 없는 호출은 DB 를 만지지 않고 503 이다.
#    값을 명령줄에 그대로 적지 않는다 — 셸 기록에 남는다.
read -rs READY_KEY            # 붙여넣고 Enter (화면에 안 보인다)
curl -s -H "X-Ready-Key: $READY_KEY" https://withshhh.com/api/ready | python3 -m json.tool
unset READY_KEY
```

| 키 없이 부르면 | `{"ok":true,"ready":false,"diagnostics":false}` · **503** · 두 DB 질의 0건 |
|---|---|

| 필드 | 기대값 | 아니면 |
|---|---|---|
| `ready` | `true` (HTTP 200) | 아래를 하나씩 본다 |
| `mode` | `"open"` | 유지보수가 켜져 있다 |
| `configReady` | `true` | 시크릿·바인딩·제공자 중 빠진 것이 있다(§1·§5) |
| `db` | `true` | 주 D1 이 답하지 않거나 migration 이 덜 걸렸다(§6) |
| `ledgerBound` | `true` | **바인딩이 없다**(§4) |
| `ledger` | `true` | 바인딩은 있는데 **표가 없다**(§2 의 migration) |
| `signupReady` | `true` | 가입 전용 키가 없다(§5) |
| `cleanupStale` | `false` | 정리 크론이 두 시간 넘게 성공하지 못했다(§6 배포 확인) |
| `cleanupAlert` | `false` | 확정 안 된 삭제 표식이 있거나 크론이 3회 연속 실패했다 · 잠금이 만료를 넘겼다 · 잠금 없이 셔터가 10분 넘게 내려가 있거나 전환이 중간에 멈춰 있다 — **사람이 본다**(셔터 쪽은 §9 끝) |
| `providers` | 등록한 제공자 이름들 | 비어 있으면 id/secret 쌍이 안 맞거나 ledger 가 없거나 **남용 방어가 없다** |
| `abuseReady` | `true` | **엣지 남용 방어가 선언되지 않았거나 검증에 실패했다.** 이 값이 거짓이면 계정 라우트가 전부 503 이다 — 지금 이 프로젝트가 그 상태다(§13 · 위협 52·55). ⚠️ `waf` 모드에서 이 값이 참인 것은 **앱 쪽 조건이 갖춰졌다**는 뜻이지 WAF 규칙이 실제로 있다는 뜻이 아니다 — 그건 §13-2 의 외부 점검이 답한다 |
| `deletionEvidence` | `true` | **지금 `DELETION_KEY` 가 표식을 만든 키와 다르거나**, 모르는 키 버전이 섞여 있다. ⛔ 그 상태로 reconciliation 을 돌리면 **살아 있는 계정이 「지워진 사람」으로 승격**된다(위협 46·51). 키를 되돌리기 전에는 아무것도 하지 않는다 |

- ⚠️ **배포 직후 약 1분은 옛 응답이 올 수 있다**(별칭 전파 실측). 이상하면 한 번 더 재고 나서
  원인을 말한다.
- 값·비밀값 이름·표 이름·SQL 은 이 응답에 **절대 실리지 않는다.** 무엇이 없는지는 이 표가 답한다.

추가 smoke test(Origin 없는 상태 변경이 403 인지 등)는 `docs/HANDOFF.md` §4-4.

## 9. 크론이 실제로 도는지

```bash
npx wrangler d1 execute shhh-ledger --remote --command \
  "SELECT last_ok_at, last_try_at, fail_streak, open_pending FROM cleanup_runs WHERE id = 1"
```

- 배포 후 **한 시간 안에** `last_ok_at` 이 채워져야 한다(크론은 `0 * * * *`).
- `fail_streak >= 3` 이면 `/api/ready` 의 `cleanupAlert` 가 `true` 가 된다. 실패 사유는
  `cleanup_runs.last_error` 와 Workers observability 로그에 있다 — **HTTP 로 열지 않는다**
  (정리 Worker 에는 `fetch` 핸들러가 없고 `workers_dev:false` 다).
- **죽은 사본 도구의 잠금은 크론이 푼다**(2026-12-24 · 회의 46). 만료(10분)를 넘긴 **사본** 잠금만이고, 두 장부의
  번호가 같을 때만이다. 크론은 한 시간마다 도므로 도구가 죽고 나서 셔터가 올라가기까지 **길면 약 70분**이다. 더 빨리
  열려면 §18-2 의 명령을 사람이 친다.
- **셔터 때문에 `cleanupAlert` 가 참이면** `node scripts/ops.mjs status` 로 본다. 이것은 밀어 주는 알림이 아니라
  `/api/ready` 를 볼 때 보이는 표시다. 크론이 일부러 안 푸는 것이 셋이다:
  - 공사 잠금(`barrier:"migration"`) — §19-6 대로 사람이 넘겨받는다.
  - 잠금 없이 내려간 셔터 · 멈춘 전환 — 사람이 일부러 내린 것과 끊긴 것을 못 가른다. 까닭을 확인한 뒤 `ops.mjs open`.
  - 두 장부의 번호가 다르다 — ⛔ 열지 말고 멈추고 알린다. 한쪽 장부가 과거로 돌아갔을 수 있다(§10).
- `open_pending > 0` 은 **확정되지 않은 삭제 표식**이다. 시간이 지나도 저절로 해결되지 않는다:
  계정이 살아 있으면 삭제가 실패한 것이고, 계정이 없으면 확정 기록만 실패한 것이다.
  판정은 사람이 하고, 승격은 `reconcile()`(유지보수 모드에서만) 이 한다. **지우지 않는다.**

## 10. 복원 — 지금은 금지다

- **주 D1 의 Time Travel `restore` 와 백업 복원은 운영상 금지다.** 해제 조건 9개는
  설계서 §10-8-0 이고, 2026-08-19 기준 셋이 미충족이다(⑤ 지금 이 순간 임차증 0건 ·
  ⑦ 옛 배포 차단 증명 · ⑨ T8).
- ⚠️ **앱 코드는 복원을 막지 못한다.** `worker/ops.js` 의 `restorePreflight()`·`restoreGate()` 는
  **사전점검**이다 — `wrangler d1 time-travel restore` 는 계정 권한으로 실행되고 이 코드를
  지나지 않는다. 그래서 그 함수들은 언제나 `restoreAllowed: false` 를 돌려준다.
  실제 통제는 코드 밖에 있다: 계정 권한, 승인 절차, 그리고 옛 배포를 없애는 일(§10-8-1).
- 복원이 꼭 필요하면 임의로 실행하지 않고 **사고 대응으로 승격**해 별도 승인을 받는다.
- `restore_closed` 를 다시 열 때는 `reopenReport(env)` 가 통과해야 한다. 그 판정은 **아무 인자도
  받지 않는다**(2026-08-19) — 대상 목록도, 표식을 만드는 함수도. 주 D1 과 ledger 를 직접 읽어
  스스로 만들고, 키 재료는 `DELETION_MARKERS` 레지스트리가 소유한다. `setMode(env, "open")` 도
  보고서를 받지 않고 그 자리에서 다시 판정한다.
- ⚠️ **`restore_closed` 에서 `maintenance` 로 곧장 갈 수 없다.** `maintenance` 도 `GET /book`·
  `GET /me`·`GET /friends/:id/book` 을 허용하는 상태라, 그리로 가면 자물쇠를 지나지 않는다
  (2026-08-19 재현 · 위협 43). 순서는 **`restore_closed` → (검증) → `open` → `maintenance`** 다.
- ⚠️ 전환은 **CAS** 다. 판정에 쓴 `mode`·`epoch` 이 그 사이에 바뀌면 「유지보수 전환이 경합했다」로
  실패한다. 그때는 **다시 판정한다** — 억지로 다시 부르지 않는다.

## 11. 옛 Pages 배포 정리

> ✅ **2026-08-22 에 15개를 지웠다.** 실행 절차와 함정은 **§16** 이고, 아래는 왜 지워야 하는지의
> 근거다. ⚠️ **지운 뒤에도 그 주소들이 한동안 계속 답한다** — §16-3 을 보라.

- Cloudflare Pages 는 배포마다 **영구 주소**를 주고, 바인딩은 프로젝트 단위라 **옛 배포에도
  같은 D1 이 붙어 있다.** 게이트·임차증은 그 코드가 실행될 때만 작동하므로, 게이트를 모르는
  옛 세대는 유지보수 중에도 읽고 쓴다(T8-b 가 이 사실을 고정해 둔다).
- 그래서 복원 금지 해제 조건 ⑦ 은 **코드로 못 채운다.** 옛 배포를 지우거나(`wrangler pages
  deployment delete`) Cloudflare Access 로 닿지 못하게 해야 한다 — 절차와 증명 항목은
  설계서 §10-8-1 의 D1~D12.
- ⚠️ 이것은 **파괴적 원격 작업**이다. 별도 승인 대상이고 이 문서만으로 실행하지 않는다.

## 12. 남은 것 — 이 문서를 다 해도 안 되는 것

| 무엇 | 왜 |
|---|---|
| **공개 OAuth·계정 출시** | No-Go. 아래가 전부 끝나야 재판정한다 |
| 옛 배포 차단(§11) | 복원 금지 해제 조건 ⑦ |
| ~~옛 엣지 캐시의 내부 파일 7개~~ | ✅ **2026-08-19 실측으로 닫혔다** — canonical 7개가 전부 SPA 폴백(`docs/HANDOFF.md` §4-5) |
| **분산 요청(여러 IP)의 쓰기 증폭** | 앱 리미터는 **IP·분당**까지만 좁힌다. 여러 IP 로 나눠 오면 앱 코드로 못 막는다 — **WAF · Rate Limiting · Turnstile** 은 존이 우리 것이어야 걸 수 있어 **도메인이 붙는 날** 함께 열린다(위협 47·50). ⚠️ **2026-08-20 부터 이것이 계정 기능의 전제 조건이다** — 붙기 전에는 계정 라우트가 503 이다(§13) |
| 세션 쿠키를 DB 없이 검증하기 | 지금 리미터는 인증 **앞**이라 신원이 IP 뿐이고, 그래서 공유 IP(CGNAT)가 버킷을 나눠 쓴다. uid 별로 되돌리려면 **서명된 세션 envelope**(전용 시크릿 하나 추가 · 기존 세션 전부 무효)가 필요하다. 지금은 사용자 0명이라 값싸지만, **바꾸는 순간 시크릿이 하나 더 는다** — 별도 결정 |
| ~~`rate_limits` 를 ledger D1 로 옮기기~~ | ✅ **2026-08-20 에 옮겼다**(위협 49 · migration `migrations-ledger/0003`). 「주 D1 은 임차증 안에서만 만진다」에 예외가 없어졌다. ⚠️ 주 D1 의 옛 표는 **그대로 둔다** — 파괴적 migration 은 별도 승인이고 안 쓰는 표는 해가 없다 |
| **엣지 남용 방어 자체** | 지금은 붙일 수단이 없다 — Pages Functions 지원 바인딩에 ratelimits 가 없고 `*.pages.dev` 에는 WAF 규칙을 못 건다. 그래서 **계정 라우트가 fail-closed 다**(위협 50). 선택지·비용은 §13 |
| ~~외부 법률 검토 L1~L16~~ | **해당 없음 — 사용자 결정으로 필수 범위에서 제외**(2026-08-26 · 2단계 결정서 §22). L1~L16 은 `docs/PRIVACY_LEGAL_REVIEW_PACKET.md` §12 에서 세 상태로 분류돼 살아 있고, 잔여 위험은 같은 문서 §16 이다. ⚠️ **Claude 는 법적 적합성을 판정하지 않는다** |
| 네이버·카카오 재승인 | 절차는 `docs/OAUTH_REAPPROVAL_RUNBOOK.md`. **배포와 `/api/ready` 확인이 끝난 뒤에** 낸다 — 검수자가 여는 화면이 최신이어야 한다 |
| 설치형 PWA 실검증 | iOS Safari · Android Chrome 에서 **설치한 뒤** 오프라인·업데이트를 직접 본다. Node 목이 통과했다고 오프라인이 되는 것이 아니다 |
| 바깥 origin 수형 그림의 오프라인 | `<img>` 로 받는 응답은 opaque(성공·실패 구분 불가)라 캐시하지 않는다. 하려면 그림을 우리 origin 으로 옮기거나 CORS 를 요청해야 한다(`service-worker.js` 의 `cacheable`) |
| legacy KV 폐기 | 방향만 승인됐다. 6단계 순서는 `docs/STAGE2_ACCOUNT_PRIVACY_DECISIONS.md` §11 |

## 13. 남용 방어 — A 로 확정, 아직 구성 전 (2026-08-22 개정)

**코드가 강제하는 것:** `EDGE_GUARD` 가 선언되지 않았거나 선언된 모드의 실재가 검증되지 않으면
`/api/health`·`/api/ready`·`/api/policies` 만 답하고, 나머지 요청은 **주 D1·ledger 어느 쪽도
만지기 전에** 503 이다. `/api/health` 는 `providers: []`·`abuseReady:false` 로 답해 버튼도
그리지 않는다.

> ⛔ **2026-08-22 정정.** 8판까지는 **`RL` 이라는 이름의 값이 있기만 하면** 방어로 인정됐다 —
> 문자열도, 빈 객체도, `limit()` 이 예외를 던지는 객체도 `abuseReady:true` 였고 그 상태에서
> `/api/ready` 는 200 이었다(위협 52). 그리고 **WAF·Turnstile 을 실제로 붙여도 `env.RL` 은
> 생기지 않아** 아래 A·C 는 코드에서 문을 열지 못했다(위협 55). 지금 계약은 설계서 §12-3 이다.

**왜 열지 않나:** 리미터가 셀 수 있는 신원은 **IP** 하나뿐이고(인증보다 앞에서 돌아야 하므로),
IP·분당 한도는 **IP 를 나누면 그대로 곱해진다.** 실측: 서로 다른 IP 100개가 한 번씩 보낸 익명
요청에 429 는 **0건**이고 ledger 쓰기는 **200건**이었다. D1 무료 한도는 하루 쓰기 10만 행이고,
바닥나면 **정상 사용자의 저장이 먼저 죽는다.**

**확인된 사실(공식 문서 · 2026-08):**

- Pages Functions 의 지원 바인딩 목록에 **ratelimits 가 없다**(Workers 전용). Turnstile 도
  바인딩이 아니라 **HTTP 검증**(`challenges.cloudflare.com/turnstile/v0/siteverify`)이다.
- Workers 의 Rate Limiting 바인딩은 한도를 **설정의 `simple.limit`·`period`** 에 고정한다 —
  `limit()` 인자는 `key` 뿐이라 **바인딩 하나로 여러 한도를 낼 수 없다**. `period` 는 10 또는 60.
  카운터는 **Cloudflare 위치(colo)별이고 eventually consistent** 라 전역 합계가 아니다.
- WAF 레이트리밋 규칙은 **우리 존**에 건다. `*.pages.dev` 는 Cloudflare 소유라 못 건다.
  **무료 등급은 규칙 1개 · 카운팅 IP · 주기 10초 · 규칙 식에 쓸 수 있는 필드는 Path·Verified Bot ·
  차단 유지 10초**다(Pro: 규칙 2개 · 주기 1분까지 · Host/URI/Query · 차단 1시간까지).
- D1 Free plan: 하루 **읽기 500만 행 · 쓰기 10만 행**. 인덱스 갱신도 쓰기로 센다.

### 13-1. 사용자 결정 — **A 로 확정 (2026-08-22)**

**결정 1: 커스텀 도메인 + Cloudflare WAF.** B(Workers 전환)는 보류하고(결정 2), Turnstile 은
**공개 회원가입에만** 얹는 보조로 쓴다(결정 3). 아래 표는 그 결정의 근거로 남긴다 —
표의 「막는다/못 막는다」는 설계서 §12-3-3 의 수치와 같다.

| 안 | 무엇을 한다 | 막는 것 | **못 막는 것** | 비용 | 사용자 불편 | 코드 변경 | OAuth 재승인 |
|---|---|---|---|---|---|---|---|
| **A. 커스텀 도메인 + WAF** | 도메인을 사서 Cloudflare 존에 붙이고 Pages 에 연결한 뒤 WAF 규칙 1개(무료: IP·10초·경로)를 건다. `EDGE_GUARD="waf"` 를 선언하고 `APP_ORIGIN` 을 새 도메인으로 바꾼다 | **같은 IP 의 빠른 반복**을 엣지에서 끊는다(우리 D1 에 닿기 전). 캐시 퍼지도 그날 함께 열린다 | **여러 IP 의 저속 분산.** 무료 등급은 규칙 하나·10초 창이라 「IP 1,000개가 한 번씩」은 그대로 통과한다 | 도메인 연 단위 비용(약 1~2만 원) + Cloudflare 무료 | 없음 | **작다**(선언 + `APP_ORIGIN`) | **필요**(네이버·카카오 콜백 주소 전부 재등록 · 재검수) |
| **B. API 를 Workers 로 되돌리고 `ratelimits` 바인딩** | Pages Functions 대신 Worker 로 API 를 뺀다. 바인딩을 만들고 `EDGE_GUARD="ratelimit"` 을 선언한다 | **같은 IP 의 반복**을 엣지에서 끊는다(colo 별) | 여러 IP 의 분산 · **colo 를 옮겨 다니는 요청**(카운터가 위치별) | 무료 | 없음 | **크다** — 앱과 API 의 origin 이 갈라져 쿠키·CSP·CORS·네이버 조건을 되감아야 한다(2026-08 에 합친 작업을 되돌리는 것) | 갈라진 origin 에 따라 **필요할 수 있다** |
| **C. Turnstile 을 가입·로그인 앞에 둔다** | 위젯을 붙이고 서버가 토큰을 검증한다. **단독 모드가 아니다** — A 나 B 위에 얹는다 | **자동화된 대량 가입·로그인**을 크게 줄인다 | **인증된 읽기·쓰기 전체**(토큰은 가입·로그인에만 있다) · 사람이 직접 하는 남용 | 무료 | **는다**(가입·로그인마다 위젯) | 중간(위젯 + 검증 호출 + 실패 UI) | 불필요 |
| **D. 아무것도 안 한다(현 상태)** | 계정 라우트를 닫아 둔다 | **전부** — 계정 API 가 두 DB 를 만지기 전에 503 | 없음(공개 `/ready` 도 9판에서 닫혔다) | 0 | **계정 기능을 못 쓴다** | 없음 | 불필요 |

**비개발자용 예시**: A 를 고르면 「한 사람이 1초에 100번 두드리는 것」은 우리 서버에 닿기도 전에
막힙니다. 하지만 「서로 다른 1,000곳에서 한 번씩」은 그대로 들어옵니다 — 그건 무료 등급의
WAF 로도, 우리 코드로도 못 막습니다. D 를 고르면 그 1,000번도 전부 503 이지만, **로그인 자체가
없습니다.**

### 13-2. 고른 모드를 실제로 켜는 절차

**⚠️ 모드마다 켜는 방법이 다르다. 8판에서는 이 절이 없어서 A·C 를 골라도 문이 안 열렸다.**

**A(waf)**
1. 도메인을 Cloudflare 존에 붙이고 Pages 프로젝트에 커스텀 도메인을 연결한다.
2. `wrangler.jsonc` 의 `APP_ORIGIN` 을 새 도메인으로 바꾼다(**origin 하나뿐**이다 — 네이버 복귀 주소는 여기서 파생한다).
   ⚠️ **`*.pages.dev` 인 채로 `EDGE_GUARD="waf"` 를 선언하면 코드가 `none` 으로 떨어뜨린다** —
   그 조합에서는 WAF 규칙을 걸 수 없기 때문이다.
3. `"vars": { "EDGE_GUARD": "waf" }` 를 추가한다.
4. WAF 레이트리밋 규칙을 만든다(무료 등급: 경로 `/api/*` · IP · 10초).
5. 배포 후 **외부 점검**(코드가 대신 못 한다):
   - 새 도메인으로 `/api/health` → `abuseReady:true`
   - `https://shhh-app.pages.dev/api/book` → **403**(호스트 잠금)
   - 규칙 한도를 넘겨 보고 Cloudflare 대시보드의 **Security Events** 에 차단이 남는지 본다
   - 이 세 줄의 결과를 `docs/SECURITY_RELEASE_CHECKLIST.md` 에 **날짜와 함께 적는다**
6. OAuth 콜백 재등록 → `docs/OAUTH_REAPPROVAL_RUNBOOK.md`.

**B(ratelimit)**
1. Worker 전환(범위가 크다 — 별도 계획).
2. 설정에 `ratelimits` 를 넣는다. `simple.limit` 은 **`RL_MAX` 의 최댓값 이상**이어야 한다 —
   그보다 좁으면 엣지가 먼저 잘라 문서의 버킷별 숫자가 거짓이 된다(`scripts/test-config.mjs` 가 잰다).
3. `EDGE_GUARD="ratelimit"` 선언 → `/api/ready` 의 `abuseReady` 가 참이 되는지 확인.
   ⚠️ 바인딩이 있어도 `limit()` 이 함수가 아니거나 던지면 **계정 라우트는 503** 이다.

**C(turnstile · 보조)**
- A 나 B 를 먼저 켠 뒤에 얹는다. **단독으로는 `none`** 이다.
- 덮는 범위는 `POST /api/signup/human`(가입 5 사람 확인 창구 — 옛 `POST /api/signup/start` 는 2026-12-16 조각 ③ 에서 지웠다)과 로그인 콜백뿐이다. 그 밖의 읽기·쓰기는 못 덮는다.

**D**: 아무것도 하지 않는다. 지금 상태다.

### 13-3. ⛔ 사용자 결정 ② — 서명 세션 envelope 을 지금 도입할 것인가

| | 도입한다 | 안 한다(현행) |
|---|---|---|
| 쿠키 없음·위조 쿠키 요청의 비용 | **ledger 쓰기 0건** (서명을 DB 없이 확인하고 401) | 요청당 **3건**(카운터 1 + 임차증 2) |
| 하루 10만 쓰기를 태우는 데 필요한 익명 요청 | 사실상 불가(인증된 요청만 센다) | **약 3.3만 건** |
| 대가 | **기존 세션이 전부 끊긴다**(재로그인) · 전용 시크릿 1개 추가 · 세션 구조 변경 | 없음 |
| 지금의 실제 대가 | **계정이 0개라 끊길 세션이 없다** | — |
| 승인 근거 | 인증·세션 구조 변경이라 `CLAUDE.md` §4 의 사용자 결정 대상 | — |

⚠️ **이것은 분산 공격을 「막는」 것이 아니다.** 인증 없는 요청의 **단가를 0 으로** 만드는 것이고,
유효한 세션을 가진 분산 요청은 그대로 남는다(계정을 실제로 만들어야 한다).

### 13-4. 지금 상태

**A 로 확정됐고 아직 구성 전이다.** `wrangler.jsonc` 에 `EDGE_GUARD` 가 없고, 그 사실이
계정 라우트를 닫아 두는 유일한 장치다 — **지금 상태는 D 와 같다.**

⚠️ **WAF 무료 등급이 막는 것은 「같은 IP 의 빠른 반복」뿐이다.** 규칙 1개 · IP · 10초 창 ·
차단 10초. 「IP 1,000개가 한 번씩」은 그대로 통과한다 — 그것을 **D1 사용량의 절대 상한으로
쓰지 않는다**(결정 1의 마지막 문장 · 설계서 §12-3-7). A~C 중 하나가 실제로 붙고
`/api/ready` 의 `abuseReady` 가 `true` 가 되기 전에는 계정 기능을 열 수 없다.

## 14. 알고 감수하는 비용

- **통과한 요청 하나 = ledger 쓰기 둘**(임차증 INSERT + DELETE). 결정 A′ 의 대가다.
  없는 주소·로그인 시작은 0 이고(라우트 분류가 앞이다), **429 로 막힌 요청도 0 이다**
  — 2026-08-19 에 리미터를 임차증 **앞**으로 옮겼다(위협 47).
  ⛔ **그전에는 「차단된 요청도 임차증을 든다 · 요청당 둘이 상한이다」라고 적혀 있었다.
  요청 수가 무제한이면 요청당 상수는 상한이 아니다.**
- 지금 상한은 **IP·분당**이다: 주 D1 은 버킷 한도+1 회, ledger 는 통과한 요청당 둘.
  가장 넉넉한 버킷이 120 이므로 한 IP 가 한 라우트에서 낼 수 있는 쓰기는 분당 수백 수준이다.
  D1 무료 한도(하루 10만 쓰기)를 이 값으로 나눠 보고, 트래픽이 그 근처에 가거나
  **여러 IP 로 나눠 오는 요청**이 보이면 **WAF 를 먼저 붙인다**(엣지에서 끊는 것이 언제나 더 좋은 답이다).
- **인증이 필요한 읽기도 이제 D1 쓰기 하나를 낸다**(`read` 버킷). 무한한 쪽을 유한하게 바꾼
  대가이고, 정상 사용에서는 앱을 한 번 열 때 서너 건이다.
- `LEASE_TTL` 120초는 실측이 아니라 여유값이다. 실제 p95 를 재서 좁힌다(설계서 §10-9-5 Q6).
- 정리 크론의 `LIMIT 200` 도 실측값이 아니다. `cleanup_runs.last_counts` 가 매번 200 에
  붙어 있으면 밀리고 있다는 뜻이므로 올린다.

## 15. 배포 후 D1 실측 — 수치를 추정에서 사실로 (결정 5 · 2026-08-22)

⚠️ **지금 문서의 「요청당 3건」은 추정치다.** 테스트가 세는 것은 SQLite 의 논리적 행 변경 수이고,
D1 이 청구하는 `rows_written` 은 **기본키·보조 인덱스 갱신까지** 셀 수 있어 더 클 수 있다.
그래서 「약 3.3만 요청이면 하루 한도가 바닥난다」를 **확정 수치로 쓰지 않는다.**

배포 뒤 다음을 실측해 확정한다.

1. **요청 유형별 실제 읽기·쓰기 행.** D1 응답의 `meta.rows_read`·`meta.rows_written` 을 본다.
   - Pages 는 기록을 저장하지 않으므로 **켜 놓고 보는 동안의** 표본만 `wrangler pages deployment tail` 로 표본을 뜬다.
   - ⛔ **그 값을 공개 응답에 싣지 않는다.** 운영 정보다.
2. **익명 요청의 실제 비용** — 결정 4 이후 0 이어야 한다. 0 이 아니면 값싼 문에 구멍이 있다.
3. **일일 무료 한도 소진 예상치** — 위 둘로 다시 계산한다.
4. **경보 기준과 계정 기능 자동 폐쇄 기준.** 한도의 몇 %에서 알리고, 몇 %에서 `EDGE_GUARD`
   를 내려 계정 라우트를 닫을 것인가. **닫는 것은 코드가 이미 할 수 있다** — 설정 하나다.

확정되면 설계서 §12-3-6 의 표와 이 절을 같이 고친다. 그 전까지 두 곳 모두 **추정치**라고 적는다.


---

## 16. 옛 Pages 배포 폐쇄 (2026-08-22 실행 · 절차와 함정)

### 16-1. 왜 프로덕션만 닫는 것으로 부족한가

Pages 는 배포마다 **영구 주소**(`<해시>.<프로젝트>.pages.dev`)를 주고, 바인딩은 **프로젝트
단위**라 옛 배포에도 같은 D1 이 붙어 있다. 그래서 프로덕션을 닫힌 세대로 바꿔도
**주소를 아는 사람은 옛 세대로 그대로 들어간다.**

2026-08-22 실측: 옛 배포 15개 전부 `GET /api/book` → **401**. 이것은 **계정 라우트가 열려 있다**는
뜻이다(닫힌 세대라면 503 이다).

⚠️ **정정: 401 만으로 「DB 를 조회했다」고 단정하지 않는다.** 네 세대의 소스를 직접 봤다 —
D1 세대(`468d858`·`586cc86`·`cba3d3a`·`cd767ee` 계열 4개)의 `whoAmI()` 는 `if (!token) return null`
로 시작하고, KV 세대(`e2d89c5`·`436f42b`·`f4752f0` 계열 11개)도 Bearer 토큰이 없으면 KV 를 안 만진다.
즉 **쿠키 없는 401 은 저장소를 하나도 안 건드린다.** 실제 위험은 **비어 있지 않은 위조 자격증명**이다:
D1 세대는 요청마다 `sessions ⋈ users` 질의 1회, KV 세대는 KV `get` 1회를 내고 **요청 수에 상한이 없다.**

### 16-2. 순서 — 브랜치 최신 배포는 **먼저 밀어내야** 지워진다

Pages 는 **브랜치별 최신 deployment 를 삭제하지 못한다**(별칭이 그것을 가리킨다).
그래서 지우기 전에 그 자리를 **안전한 세대로 채운다.**

1. 현재 HEAD 의 **깨끗한 사본**을 만든다 — `git worktree add --detach <경로> HEAD`.
   미추적 파일이 따라오지 않으므로 「dirty 작업 트리에서 배포」를 피할 수 있다.
2. 그 사본에서 `npm test` → `npm run build` → `dist/` 에 내부 파일 0건 확인.
3. 프로덕션 source 와 **실행 파일 차이**를 본다(`git diff --stat <프로덕션 source> HEAD`).
   문서만 다르면 동작이 같다는 뜻이다.
4. 브랜치에 preview 를 올린다:
   `npx wrangler pages deploy --project-name shhh-app --branch <브랜치> --commit-hash <전체 SHA> --commit-dirty=false`
5. **새 preview 의 고유 주소와 별칭 양쪽**에서 확인한다 — 계정 API 503 · 공개 `/ready` 진단
   비공개 · `/api/health` `providers: []` · 없는 주소 404 · 내부 파일 SPA 폴백 · 정적 자산 200.
   **한 항목이라도 실패하면 아무것도 지우지 않는다.**
6. 목록을 다시 받아 **지울 대상을 그 자리에서 고정**한다. 보존은 둘 — 검증된 프로덕션과
   방금 만든 preview.

### 16-3. ⛔ 함정 둘

**① `wrangler pages deployment delete` 는 비대화형에서 아무것도 안 지운다.**
확인 프롬프트의 비대화형 기본값이 **「아니오」**이고, 그런데도 **종료 코드는 0** 이다
(출력에 「Using fallback value in non-interactive context: no」가 섞인다).
`--force` 는 **활성 별칭**에만 쓰는 플래그라 이 프롬프트를 건너뛰지 않는다.
pty 를 붙여 `y` 를 먹이는 방법도 실패한다(입력이 닫히면 취소로 읽힌다).

실제로 지운 방법 — Cloudflare REST API:

```bash
TOKEN=$(grep -m1 '^oauth_token' ~/.wrangler/config/default.toml | sed 's/.*= *"//; s/"$//')
ACC=<account id>
curl -s -X DELETE -H "Authorization: Bearer $TOKEN" \
  "https://api.cloudflare.com/client/v4/accounts/$ACC/pages/projects/shhh-app/deployments/<id>?force=true"
```

⚠️ **토큰을 출력·로그·커밋에 남기지 않는다.** 위처럼 변수로만 읽는다.
⚠️ 목록 API 는 `per_page` 상한이 있다(50 을 주면 `8000024`). **25** 를 쓴다.

**② 「지웠다」는 「닫혔다」가 아니다.**
삭제는 컨트롤 플레인에서 즉시 성공한다(목록에서 사라지고 개별 조회는 `8000009 … does not
exist`). 그런데 2026-08-22 실측에서 **삭제 뒤 45분 이상** `<해시>.pages.dev` 가 계속 답했다.
캐시가 아니다 — `cf-cache-status` 가 없고 `cache-control: private, no-store` 다.
대조군: **존재한 적 없는** 해시는 Cloudflare 404 페이지를 준다.

그러므로 판정 근거는 목록이 아니라 **실제 응답**이다:

```bash
curl -s -o /dev/null -w '%{http_code}\n' https://<해시>.shhh-app.pages.dev/api/book
```

**404 가 되기 전까지 그 세대는 인터넷에 남아 있다고 본다.** 옛 엣지 캐시 7개를 닫을 때와
같은 규칙이다 — 만료 예상 시각이 아니라 측정이 근거다.

### 16-4. 롤백을 「옛 배포로 되돌리기」로 두지 않는다

옛 배포를 지운 이유가 **그 세대에 위협 52·56 이 살아 있기 때문**이다. 되돌려야 하면
**검증된 안전 source 를 새 배포로 다시 올린다**(§16-2 의 1~5 를 프로덕션 브랜치로).
지워진 배포로 되돌리는 길은 이제 없고, 없는 것이 맞다.

### 16-5. **실행 기록 — 2026-08-24 안전 동기화** (실측)

⚠️ **계정 기능을 여는 배포가 아니다.** 목적은 **위협 57~65** 의 수정을 라이브에 올리는 것 하나이고,
`EDGE_GUARD`·`LEDGER`·`0005`·시크릿·OAuth·Turnstile·WAF·도메인·Access 정책은 **하나도 건드리지 않았다.**

| 항목 | 값 |
|---|---|
| Preview 배포 ID | `cae28bf6-e0fc-490a-915f-c991255ee69a` (`cf-pages` · source **`e02e810`**) |
| Production 배포 ID | **`7362d2f0-a172-404c-8d33-b9d61ffabfef`** (`main` · source **`e02e810`**) |
| 배포·검증 시각 | 2026-08-24 12:2x~12:35 KST |
| 직전 production | `19e69dee`(source `7477867`) — 계정 라우트가 닫힌 확인된 배포 |
| 방법 | `git worktree add --detach` 로 만든 깨끗한 사본에서 빌드·배포(§16-2 의 1~4). `--commit-dirty=false` · `--commit-hash` 로 source 고정 |

**Preview 실측**(Access 인증 세션에서): 비인증 접근 `/`·`/api/*`·내부 파일 **7/7 전부 302 →
`cloudflareaccess.com`** · 인증 후 PWA 정상 · `GET`·`PUT /api/book` **503** · `/api/login/kakao`·
`/api/login/naver`·`POST /api/signup/start` **503** · 키 없는 `/api/ready` **503 `diagnostics:false`** ·
`/api/health` `ready:false`·`providers:[]`·`ledgerBound:false`·`abuseReady:false`·`signupReady:false` ·
`/api/policies` **200** · `/api/nope` **404** · 내부 파일 **SPA 폴백** · 리소스 16개 중 **실패 0** ·
앱이 부른 API 는 `/api/health` **하나** · 콘솔 오류 **0**.

**Production 실측**(공개 canonical):

| 확인 | 결과 |
|---|---|
| `/` | 200 · Access 대상 아님 |
| `GET`·`PUT /api/book` · `/api/login/{kakao,naver}` · `POST /api/signup/start` | **전부 503**(두 DB 접근 전) |
| 키 없는 · 틀린 키 `/api/ready` | **503 `{"ok":true,"ready":false,"diagnostics":false}`** — 진단 비공개 |
| `/api/health` | `ready:false`·`providers:[]`·`ledgerBound:false`·`abuseReady:false`·`signupReady:false`·`turnstileSiteKey:null` |
| `/api/policies` | 200 (pv `6c02f2903c0c`) |
| 없는 주소 `/api/nope` | **404** |
| 내부 파일 7종 | **전부 SPA 폴백** — sha256 `7d809fa2268d…` · 9,994B, 로컬 `dist/index.html` 과 바이트 동일 |
| `service-worker.js` · `js/app.js`·`auth.js`·`authApi.js`·`friends.js` | 배포본과 **바이트 동일** |
| CSP | `frame-ancestors 'none'` 포함 · `challenges.cloudflare.com` 은 `script-src`·`frame-src` 에만 |
| 브라우저 | PWA 정상 · SW 활성(캐시 `shhh-v11-49af6377e5a1` 하나) · 리소스 19개 중 **실패 0** · 콘솔 오류 **0** · 계정 단정 0건 |
| 옛 15개 주소 | **15/15 Access 302** · 200·401 **0건** |
| 새 배포 해시 `7362d2f0.…` | 302 Access (canonical 만 공개) |
| 주 D1 users·sessions·books·friendships·invite_codes·rate_limits | 배포 **전후 전부 0** · `changes:0` · `rows_written:0` · `changed_db:false` |
| 원격 migration | `0005` **여전히 미적용** |
| production 시크릿 | `READY_KEY`·`RL_KEY`·`STATE_KEY` **3개 그대로** |

**롤백 대상과 방법**: 검증된 안전 source **`7477867`** 을 **새 배포로 다시 올린다**(§16-4).
⛔ 옛 위험 세대로 되돌리지 않는다.

---

### 16-5-1. 복원 금지 해제 조건 ⑦ 과의 관계

⑦ 은 **「옛 배포 차단 증명」**(설계서 §10-8-1 D1~D12)이고, 이번 삭제는 그 일부다.
⚠️ **삭제만으로 ⑦ 이 채워지지 않는다** — D1~D12 는 「지웠다」가 아니라 「닿을 수 없음을
증명했다」를 요구하고, §16-3 ②가 바로 그 차이다. ⑦ 은 **여전히 미충족**이다.

---

## 16-1. Pages Preview Access — **켜 둔 상태를 유지한다** (2026-08-23)

제어면에서 옛 배포 15개를 지웠는데도 공개 URL 이 401 로 계속 답했다(§16). 무료 플랜에는
Pages 기술 지원 티켓 경로가 없어서(공식 문서: 청구·계정·등록기관만) **Pages 프리뷰 액세스**로
공개 접근을 막았다. 지금 그 상태다.

| 항목 | 값 |
|---|---|
| 켜는 자리 | Pages 프로젝트 > 설정 > 일반 > **프리뷰 액세스 → 「프리뷰 제한」** |
| Access 대상 | **`*.<프로젝트>.pages.dev`** — 와일드카드 서브도메인 |
| canonical | **대상이 아니다.** 설정 화면이 「프로덕션 pages.dev 및 맞춤 도메인은 Zero Trust에서 별도로 관리됩니다」라고 적는다 |
| 정책 | **Allow** + **운영자 이메일 1개**(Include/Emails). ⛔ Everyone·Bypass 금지 |

### 지켜야 할 것

1. ⛔ **Cloudflare 가 옛 배포를 실제로 404·비실행 상태로 만든 것이 확인되기 전까지 프리뷰
   액세스를 끄지 않는다.** 끄면 옛 15개가 그 자리에서 다시 401 로 돌아온다(가역적 통제다).
2. **Access 를 바꾸려면 적용 전후로 두 가지를 다시 잰다** — canonical 이 영향을 받는가,
   옛 해시가 차단되는가. 한쪽만 재고 「됐다」고 하지 않는다.
3. ⛔ **Access 차단은 제어면 삭제와도, 404 와도, 복원 금지 해제 조건 ⑦ 충족과도 다르다.**
   셋은 서로 다른 사건이고 어느 둘도 한 완료로 합치지 않는다(`scripts/test-docs.mjs` 가 잰다).
4. **판정 기준은 302 → `cloudflareaccess.com/cdn-cgi/access/login` · 403 Access 응답 ·
   브라우저의 Access 로그인 화면 셋뿐이다. 401 은 실패다.**
5. ⛔ **전체 Location 쿼리(`kid`·`meta`·서명)를 증거 파일·로그·공개 글에 남기지 않는다.**
   기록할 때 `?` 뒤를 잘라낸다 — 그 안에 서명된 JWT 와 audience 가 들어 있다.
6. **Access 가 해제되거나 옛 해시가 401 로 돌아와도 계정 기능은 계속 fail-closed 로 둔다.**
   `EDGE_GUARD` 미등록과 `LEDGER` 미바인딩이 그 자물쇠이고, Access 는 그 자물쇠를 대신하지 않는다.

### 재측정 명령

```bash
# 옛 해시 전수. 기대값은 302(Access). 401 이면 차단이 풀린 것이다.
for d in <옛 해시 15개>; do
  printf '%s ' $d
  curl -s -o /dev/null -w '%{http_code}\n' https://$d.<프로젝트>.pages.dev/api/book
done
# canonical 은 영향을 받으면 안 된다 — / 는 200, /api/book 은 503.
curl -s -o /dev/null -w '%{http_code}\n' https://<프로젝트>.pages.dev/
```

⚠️ **Zero Trust 대시보드의 앱 목록은 「활성 요금제」 온보딩을 요구할 수 있다**(2026-08-23 실측).
정책은 그 상태에서도 동작한다. 앱 상세는 **Pages 설정 > 프리뷰 액세스 > 관리** 로 들어간다.

## 17. 향후 결정 4~8 — **기록만 한다. 이 문서로 실행하지 않는다** (2026-08-22)

사용자가 순서와 전제를 정해 둔 항목이다. 여기 적는 이유는 하나 — **다음 사람이 순서를
건너뛰지 않게** 하기 위해서다. 각 항목은 실행 시점에 **별도 승인**을 다시 받는다.

| # | 무엇 | 언제 | 지금 할 일 |
|---|---|---|---|
| **4** | **커스텀 도메인 + WAF**(엣지 방어 A) | ◐ **절반 — 2026-09-04** | 도메인 연결과 `APP_ORIGIN` 교체는 **끝났다**(`withshhh.com`). 남은 것은 **WAF 규칙 생성 · `EDGE_GUARD="waf"` 등록 · 배포 · Security Events 확인** 이고 구성 절차는 §13-2 다. ⚠️ **당시 사실(2026-09-03)**: 도메인이 없어 `EDGE_GUARD` 를 켤 수 없었다 — `*.pages.dev` 에는 WAF 규칙을 못 걸고 코드가 그 조합을 `none` 으로 떨어뜨린다 |
| **5** | **법률 사례 조사와 적용** | 4 다음 | 없음. **이번 작업에서 법률 조사를 실행하지 않았다.** 전제는 개인 운영 · 사업자등록 없음 · 무료 · 후원 없음 · 결제·광고 비활성 · 폐쇄 베타는 초대한 지인만. ⚠️ 다른 앱의 방침은 **비교 근거이지 법적 정답이 아니다** |
| **6** | **원격 계정 인프라** | 4·5 완료 후 | 없음. ledger D1 생성 · 검토된 migration · `LEDGER` 바인딩 · 비-OAuth 시크릿 · 정리 Worker 배포. 절차는 §2~§9. ⛔ **legacy KV 삭제는 여기서 제외한다** — 별도 6단계와 파괴적 작업 최종 승인이 따로 있다(설계서 §11) |
| **7** | **OAuth·공개 검증** | 6 다음 | 없음. 네이버·카카오 우선 · Google 후속 · 공개 주소 보안 검증 · **D1 실제 비용 측정**(§15) |
| **8** | **실제 기기 PWA** | 추후 | 없음. iPhone·Android. ⚠️ **실기기 증거 없이 완료로 표시하지 않는다** |

⚠️ **현재 판정은 그대로다: 공개 출시 No-Go · 폐쇄 베타 No-Go.**
폐쇄 베타의 전제 9가지는 설계서 §21-0 이고, 그중 어느 것도 아직 채워지지 않았다.

---

## 18. 2026-08-26 결정이 만든 원격 게이트 — 계정 개방 전 필수

이 절은 **원격에서만 할 수 있고 아직 안 한 것**만 모은다. 결정과 로컬 구현은
`docs/STAGE2_ACCOUNT_PRIVACY_DECISIONS.md` §24 가 원본이다.
⛔ **이 문서로 실행하지 않는다.** 각 항목은 실행 시점에 **별도 승인**을 다시 받는다.

| # | 게이트 | 지금 | 무엇을 해야 닫히나 |
|---|---|---|---|
| **G1** | **개인정보 문의 전용 도메인 이메일** | ✅ **닫혔다(2026-09-04).** 생성·수신 테스트·방침 개정(11차)·stamp·**배포**까지 끝났고, 라이브가 `pv=df65c0718914` 를 답하며 옛 Gmail 주소는 0건이다. ⛔ **보내는 설정은 여전히 없다** | ~~도메인 확보~~ ✅ → ~~`privacy@<도메인>` 생성~~ ✅ → ~~**실제로 보내서 받아 보기**(수신 테스트)~~ ✅ 2026-09-04 → ~~`privacy.html`·`policies-src/*` 개정~~ ✅ → ~~`node scripts/policies.mjs stamp`~~ ✅ 2026-09-04 `pv=df65c0718914` → ~~새 `pv` 배포~~ ✅ `a9ca2ca4` |
| **G2** | **Turnstile 원격 구성** | ❌ ①(로컬 준비)만 | widget 생성 → `TURNSTILE_SITE_KEY`(vars)·`TURNSTILE_SECRET`(secret) 등록 → **운영 호스트·action 검증** → 실브라우저 확인 |
| **G3** | **백업 절차**(B1~B9) | ⚠️ **스크립트는 있다**(`scripts/backup.mjs` · 2026-08-26) · **R2 버킷·키 파일은 없다** → 지금은 `config` 로 fail-closed | R2 비공개 버킷 생성 → lifecycle **7일 만료** → 암호화 키 파일을 **버킷 밖**에 두기 → `BACKUP_*` 4개 설정 → `node scripts/backup.mjs backup --dry-run` 통과 → 실제 1회 → **B1~B9 전부 참** |
| **G6** | **원격 migration `0007`·ledger `0005`** | ❌ 미적용 | §6-4 · §6-5 · 순서의 원본은 §19-1. ⛔ **정리 Worker 배포보다 먼저** — 없으면 표식 정리가 fail-closed 로 실패한다. ⚠️ 옛 ledger `0006` 은 2026-08-27 에 `0005` 안으로 **합쳐졌다**(적용된 적이 없는 migration 이라 `ALTER` 로 따로 들 이유가 없다) |
| **G6-1** | **R2 버킷 `shhh-backups` 와 정리 Worker 의 `BACKUPS` 바인딩** | ❌ 없음 | **§6-6**. 백업 inventory 를 자동으로 맞추는 데 쓴다. ⛔ **막는 백업 행이 생기기 전에** 붙인다 — 막는 행이 있는데 바인딩이 없으면 정리 회차가 매번 실패한다 |
| **G4** | **D1 요금제 대시보드 확인** | ⚠️ 사용자 선언(Free)만 | 대시보드에서 실제 등급 확인. ⛔ 경과일·bookmark 로 **추론하지 않는다** |
| **G5** | **최신 정책 번들 원격 반영** | ❌ 라이브는 옛 `pv` | 배포 후 `GET /api/policies` 의 `pv` 가 `worker/policies.js` 와 같은지 실측 |

### 18-1. 요금제 전환 게이트 — **먼저 다시 계산하고 옮긴다**

⛔ **Workers Free → Paid 로 옮기기 전에** 아래를 순서대로 한다. 옮긴 뒤에 하면
그 사이에 지워진 계정의 복원 창이 방침보다 길어진다.

1. `worker/ledger.js` 의 `CONFIRMED_RETENTION` 을 **Paid 기준으로 재계산**한다 —
   Time Travel 이 **7일 → 30일**이 되므로 `max(30, 7) + 7 + 1 = 38일`.
2. `privacy.html` 의 「최대 7일」·「약 15일」·「30일로 늘어난다」 문단을 함께 고친다.
3. `node scripts/policies.mjs stamp` 로 **새 불변 판**을 만든다(옛 판은 지우지 않는다).
4. `npm test` — `scripts/test-policies.mjs` 검사 13-a·13-b 가 **코드 상수에서 파생**하므로
   한쪽만 고치면 여기서 실패한다.
5. 그 다음에 요금제를 바꾼다.

⚠️ **비용을 써도 「어느 나라에 저장되나」는 자동으로 해결되지 않는다.** Time Travel 창이
길어질 뿐이고, jurisdiction 은 여전히 `eu`·`fedramp` 둘뿐이며 기존 D1 에는 나중에 못 붙인다.

### 18-2. 백업 실행 절차 — **스크립트는 있다. 원격 구성이 없다** (2026-08-26 갱신)

`scripts/backup.mjs` 가 아래 순서를 그대로 구현한다. ⛔ **원격 구성(R2 버킷·키 파일)이
없으면 첫 단계에서 `config` 로 끝난다** — 「설정이 없으니 건너뛴다」가 아니라 **실패**다.

```
migration 승인 요청
  → 점검 모드가 `open` 이고 두 장부의 번호가 맞나   ← `node scripts/ops.mjs status` (§19-6)
  → node scripts/backup.mjs backup
      → 자물쇠를 잡는다              (스스로 점검으로 돌리고 비운다 · 이미 점검 중이면 `not_open` 으로 끝난다)
      → 정지(quiescence) 확인       (모드·전환·drain 증거·임차증 0·fence==epoch)
                                    ⛔ **하나라도 못 읽으면 여기서 끝난다. inventory 에 행도 안 남는다**
      → inventory 에 pending 기록  (실패하면 중단 — export 도 시작하지 않는다)
      → 주 D1 export              (실패 → **aborted**: 업로드를 안 냈으므로 부재를 안다)
      → ledger D1 export          (실패 → aborted)
      → 크기·필수 표 존재·해시 검증  (실패 → aborted)
      → 암호화                     (실패 → aborted)
      → **업로드 권리 CAS**         pending → uploading
                                    ⛔ **0행이면 그 사이에 reconciliation 이 이 백업을 닫았다** —
                                       업로드를 아예 시작하지 않고 `claim` 으로 끝난다.
                                       그 행은 남의 것이므로 `abort`·`fail` 로 덮어쓰지 않는다
      → R2 비공개 버킷 업로드       (실패 → **failed**: 객체가 생겼는지 모른다 → 계속 막는다)
      → inventory uploaded (+ 암호문 크기·해시)
      → --file 로 되읽어 크기·해시 대조 (실패 → failed)
      → inventory ready
  → node scripts/backup.mjs verify --id <방금 뜬 번호>   ← 0이 아니면 **migration 을 실행하지 않는다**
  → [사람의 migration 승인]        ← 백업 성공이 이 승인을 대신하지 않는다
  → 주 장부 공사를 파일 하나씩(§19-7)   ← 사람이 따로 친다. ⛔ `d1 migrations apply` 는 쓰지 않는다(§19-1)
```

⚠️ **`gate` 명령은 이 차례에서 쓰지 않는다**(2026-12-24 에 연습하다 찾았다 · 계획서 근거 M97). 그 명령은 셔터가 내려가 있고 점검 번호가 사본과
같기를 요구하는데, 사본 도구는 끝나면 셔터를 올리고 다시 내리면 번호가 오른다 — 그래서 이 도구로 뜬 사본은 늘 거절된다. 사용자 결정 5-가(2026-12-14 · 계획서
§11)는 번호 같음을 더 보지 않기로 했고, 표 다시 짜기 도구가 사본을 스스로 확인한다. ⛔ `gate` 가 보던 나이(2시간)는
버리지 않는다 — §19-7 의 첫 명령이 「준비됨 · 풀어 봤음 · 나이 · 그 뒤에 다른 자물쇠가 없었음」을 장부에서 읽는다.

#### 사본 도구가 끝난 뒤 잠금이 남았으면 (2026-12-24 · 회의 43)

**비유**: 셔터를 내리고 장부를 베끼던 직원이 쓰러졌다. 10분이 지나면 다른 사람이 셔터 열쇠를 넘겨받아 올리고, 베끼던 종이는 버린다.

도구의 답이 `ok:true` · `released:true` 면 할 일이 없다. 그 밖에는 — 창이 닫혔거나 컴퓨터가 꺼졌을 때도 — 먼저 `node scripts/ops.mjs status` 로 셔터를 본다. 셔터가 내려가 있으면
**사본 도구가 아직 도는 창이 없는지 사람이 확인하고**, 도구를 켠 때부터 10분이 지난 뒤 친다. 사본 도구를 칠 때와 같은 설정 넷이 있어야 한다:

```bash
node scripts/backup.mjs takeover --confirm
```

| 답 | 쉬운 말 | 할 일 |
|---|---|---|
| `ok:true` · `step:"released"` | 셔터가 올라갔고, 그 회차 사본은 버렸다 | `node scripts/ops.mjs status` 로 열린 것을 보고, `node scripts/backup.mjs reconcile` 로 버린 사본의 파일을 지운 뒤 새로 뜬다 |
| `not_expired` | 아직 10분이 안 지났다 | 기다렸다 다시 친다 |
| `no_barrier` | 잠금은 없다. 셔터는 안 봤다 | `node scripts/ops.mjs status` — 셔터가 내려가 있으면 `node scripts/ops.mjs open --approved` |
| `step:"reopen"` | 잠금은 풀었는데 셔터를 올리다 끊겼다. 그 회차 사본은 버렸다 | `node scripts/ops.mjs open --approved` |
| `not_backup` | 표 공사가 건 잠금이다. 아무것도 안 바꿨다 | §19-8 의 확인 명령 |
| `takeover_lost` | 그 사이 다른 사람이 넘겨받았거나 도구가 스스로 풀었다 | `node scripts/ops.mjs status` 로 다시 본다 |
| `ledger_error`(`step` 이 `reopen` 이 아님) | 답을 못 받았다. 넘겨받았는지 모른다 | 같은 명령을 다시 친다. 넘겨받기가 안 됐으면 이번에 되고, 이미 됐으면 `not_expired`(새 10분이 도는 중이라 그만큼 기다린다)나 `no_barrier` 로 답한다 — 그 줄을 따른다 |
| `step:"operator"` · `config` | `--confirm` 이 없다. 아무것도 안 보냈다 | `--confirm` 을 붙여 다시 친다 |
| `step:"config"` · `config` | 설정이 빠졌거나 연습용과 운영용 이름이 섞였다. 아무것도 안 보냈다 | `missing` 에 적힌 것을 바로잡고 다시 친다 |

- `ops.mjs open` 이 `contended` 면 잠금이 아직 있거나 전환이 중간에 멈춘 것이다. `status` 가 `orphan:true` 면 §19-6 의 고아 전환 절차를 따른다.
- ⛔ **베끼던 종이가 컴퓨터에 남는다.** 도구가 강제로 꺼지면 암호로 감싸기 전의 장부 사본(단어장과 별명이 들어 있다)이 임시 폴더에 남는다(2026-12-24 연습에서 봤다).
  `Ctrl+C` 로 끊었을 때도 남는 것으로 본다 — 이 도구로는 안 해 봤고, 지우는 방식이 같은 작은 스크립트에서 남았다.
  도구가 스스로 끝났으면 — 실패해도 — 지우고 끝난다. 사본 도구가 도는 창이 없는 것을 확인한 뒤, 첫 줄로 남은 폴더와 마지막으로 바뀐 때를 본다. 그 회차의 것이 맞는 폴더만 둘째 줄에 **하나씩** 적어 지우고, 다시 첫 줄로 없어졌는지 본다:

```bash
find "${TMPDIR:-/tmp}" -maxdepth 1 -type d -name 'shhh-backup-*' -exec ls -ld {} +
rm -r '<첫 줄이 보여 준 폴더 하나의 전체 경로>'
```

- ⚠️ 10분이 넘게 걸리는 사본은 **살아 있어도 빼앗길 수 있다.** 빼앗긴 도구는 `barrier_lost` 로 멈추고 그 사본은 버려진다 — 자료는 안 다치고 사본만 다시 뜬다.
  죽지 않았는데 `barrier_lost` 가 나오면 걸린 시간을 다시 재고 값을 올린다(§19-3).
- 정리 크론이 배포돼 돌고 있으면 이 명령을 안 쳐도 크론이 푼다(길면 약 70분 · §9). ⚠️ **크론을 배포하기 전에는 사람이 풀어야 풀린다** — 첫 운영 사본은 크론 배포보다 먼저다(§19-1). 만료 시각은 도구를 켠 컴퓨터의 시계로 적고 크론은 Cloudflare 의 시계로 본다: 컴퓨터 시계가 늦으면 도는 사본 한 번을 잃고, 빠르면 그만큼 늦게 풀린다.

### 18-2-1. `reconcile` — inventory 와 R2 의 실제를 맞춘다 (2026-08-27)

**주기적으로, 그리고 백업 실패 뒤에 한 번 돌린다.** 없으면 백업 행은 어느 것도 스스로 닫히지
않고, 「모른다」로 남은 행이 **삭제 표식 정리를 영원히 막는다.**

```bash
node scripts/backup.mjs reconcile      # 0 이 아니면 사람이 봐야 할 것이 있다
```

| 답 | 무엇을 한다 |
|---|---|
| 객체가 **있다** · 크기·해시 일치 | `deletion_checked_at` 만 적는다 |
| 객체가 **있다** · 값이 다르거나 우리가 아는 값이 없다 | `failed`(계속 막는다) · **0이 아닌 코드** |
| 객체가 **없다**(부재 확인) · 상태가 `uploading` | ⛔ **닫지 않는다**(2026-08-28 · 위협 88) — 그 순간 다른 프로세스의 `put` 이 도는 중일 수 있다. 계속 막고 **0이 아닌 코드**. 6시간 넘게 그대로면 `stuck` 으로 알린다 |
| 객체가 **없다**(부재 확인) · 그 밖 | `pending` → `aborted`, 그 밖 → `deleted` + `deleted_at`. **관측한 상태를 조건에 건 CAS** 라, 그 사이에 생산자가 옮겼으면 0행이고 `raced` 로 센다 |
| **조회가 실패했다** | ⛔ **아무것도 적지 않는다**(확인 시각조차) · **0이 아닌 코드** |
| 만료 예정 + 여유가 지났는데 아직 있다 | ⛔ 지우지 않는다. **경보**만 낸다 — lifecycle 규칙을 사람이 본다 |

⛔ **만료 예상 시각을 「지워졌다」의 근거로 쓰지 않는다.** R2 는 만료 표시 뒤 실제 삭제까지
통상 하루가 더 걸릴 수 있고, 규칙이 애초에 안 걸려 있었을 수도 있다.
⛔ **이 명령은 복원하지 않는다.** 내는 R2 명령은 `get` · 보관함이 있는지 묻기 · 버림으로 적힌 사본의 `delete` 뿐이다(`test-backup` B18).
⚠️ 보관함 이름을 잘못 적으면 `r2 object get` 도 「그 키가 없다」고 답한다(2026-12-24 실측 · 계획서 근거 M95). 그래서 도구는 보관함이 있는지
따로 묻고, 없으면 「모른다」로 끝낸다. 다른 계정으로 로그인했으면 장부부터 못 읽어 `unreadable` 로 끝나고 한 행도 안 닫힌다.
연습용(`-staging`)과 운영용 이름을 섞으면 `config` 로 시작하지 않는다. ⛔ 끝이 같은 **다른 운영 보관함**을 적은 것은 못 가른다 — 이름을 소리 내어 대조한다.

#### `uploading` 이 남아 있을 때 — **사람이 판단한다** (2026-08-28 · 위협 88)

`uploading` 은 「업로드 권리를 딴 생산자가 있다」는 뜻이다. 자동으로 닫는 경로가 **없다** —
시간이 지났다는 것은 생산자가 죽었다는 증거가 아니기 때문이다. 그래서 방치된 행은
`cleanupAlert` 로 올라오고, 다음을 **사람이** 확인한다.

1. **정말 도는 백업이 없나** — `node scripts/backup.mjs backup` 을 돌린 창이 살아 있나.
2. **객체가 있나** — `npx wrangler r2 object get <버킷>/shhh/<backup_id>.enc --file /tmp/x --remote`
   (⛔ 크기가 크면 받지 말고 `head` 성격의 확인만 한다).
3. 판단:
   - 객체가 **있다** → 그 백업은 신뢰할 수 없다(크기·해시를 기록하지 못했다).
     `failed` 로 두고 **새 backup_id 로 다시 만든다.** 옛 객체는 lifecycle 이 지운다.
   - 객체가 **없고** 생산자도 없다 → `uploading` → `failed` 로 옮긴다. `aborted` 로 옮기지 않는다
     (「올린 적 없다」를 우리가 증명할 수 없다). 그 뒤 `reconcile` 이 부재를 확인하면 `deleted` 다.

```bash
# 3의 둘째 갈래. **backup_id 를 손으로 확인한 뒤에만** 친다.
npx wrangler d1 execute shhh-ledger --remote --command \
  "UPDATE backups SET status = 'failed', last_error_code = 'stuck_upload' \
     WHERE backup_id = '<backup_id>' AND status = 'uploading'"
```

⛔ **`aborted` 로 직접 옮기는 명령을 절차에 두지 않는다.** `aborted` 만이 삭제 표식 정리를
막지 않는 상태이고, 그 주장은 「업로드 명령이 나간 적이 없다」를 아는 자리에서만 할 수 있다.

**설정 네 가지**(전부 있어야 한다. 하나라도 없으면 fail-closed):

| 이름 | 값 | ⚠️ |
|---|---|---|
| `BACKUP_MAIN_DB` | `shhh-db` | |
| `BACKUP_LEDGER_DB` | `shhh-ledger` | |
| `BACKUP_R2_BUCKET` | 비공개 R2 버킷 이름 | **공개 접근 끄기** · lifecycle 7일 만료 |
| `BACKUP_KEY_FILE` | 32바이트 키(base64) **파일 경로** | ⛔ **저장소 안에 두지 않는다** · ⛔ **백업 버킷 안에 두지 않는다** — 같은 곳에 두면 버킷 하나가 새는 순간 암호화가 아무 일도 안 한 것이 된다 |

**실행 환경**: **Node 22.13.0 이상**(2026-08-28 · 위협 90). 복원 가능성 증명이 `node:sqlite` 를
쓰고, 그 아래 판에서는 플래그 없이 열리지 않는다. 저장소에 `.nvmrc` 가 있으므로 `nvm use` 하면
된다. ⛔ **지원하지 않는 판에서는 어느 하위 명령도 시작하지 않고 종료 코드 3 으로 끝난다** —
부분적으로 도는 것(export 는 되고 검증만 안 되는 것)이 가장 나쁘다. 값의 원본은
`scripts/backup.mjs` 의 `MIN_NODE` 이고 `package.json` 의 `engines.node`·`.nvmrc` 가 거기서 온다.

- ⛔ **키를 값으로 넘기지 않는다**(`BACKUP_KEY=...`). 프로세스 목록과 셸 기록에 남는다.
- **dry-run 은 원격에 한 글자도 쓰지 않는다**: `node scripts/backup.mjs backup --dry-run`. 자물쇠를 안 잡으므로 이것만은 **미리 내리고 비운 뒤에** 돈다(§19-6).
- ⛔ **`restore` 하위 명령이 없다. 앞으로도 만들지 않는다**(자동 복원 금지).

- 자동 백업은 허용, **자동 복원은 금지**(경로 자체를 만들지 않는다 — `scripts/test-backup.mjs` B8 이
  스크립트 소스에 복원 명령이 생기면 실패시킨다).
- ⚠️ **「자동」은 「매일」이 아니다.** 정기 백업은 하지 않는다 — migration 직전에만 만든다.
- 백업 파일·암호키를 **Git 에 두지 않는다.** 키를 백업과 **같은 위치**에 두지 않는다.
- lifecycle 만료·삭제 **실패는 경보**로 낸다.
- ⛔ **「정확히 7일에 완전 삭제」라고 쓰지 않는다** — 만료 후 실제 삭제까지 통상 24시간이
  더 걸릴 수 있다(공식 문서).

### 18-3. 정보주체 요청 운영대장 — **저장소 밖에 둔다**

⛔ **문의 원문·실명·전화번호를 이 저장소에 옮겨 적지 않는다.**
운영대장은 Git 밖의 **암호화된 파일**이고, 담는 것은 여섯 칸뿐이다 —
`request_id` · `request_type` · `received_at` · `due_at` · `completed_at` · `result_code`.

| 보관 대상 | 기간 | 성질 |
|---|---|---|
| 문의 메일 원문 | 처리 완료 후 **90일** | **운영 정책**(법정 의무가 아니다) |
| 최소 처리 이력 | 완료 후 **1년** | 같음 |

⚠️ **실제 대장 파일이나 개인정보 예시 파일을 저장소에 만들지 않는다.**
`scripts/test-docs.mjs` 검사 35 가 그런 파일이 추적되기 시작하면 실패한다.

## 19. 전환 순서 — 처음부터 끝까지 한 번에 읽는 절 (2026-12-23 · 회의 19)

**비유**: 가게를 새 건물로 옮기는 날의 순서표다. 빈 연습용 가게에서 한 번 다 해 보고, 진짜 가게는 그 뒤에 옮긴다.
옮기는 동안 셔터는 내려 두고, 앞의 칸에 확인 표시가 없으면 다음 칸으로 가지 않는다.

⛔ **운영 장부에서 실행한 것은 하나도 없다**(연습용 장부에서 한 것은 §19-3 의 연습 기록). 아래 「승인」 칸이 적힌 줄은 그때마다 사용자 승인을 따로 받는다 —
한 번의 승인을 다음 줄로 넓히지 않는다. 계정을 여는 것은 이 절을 다 해도 여전히 No-Go 다(§12 · §18).

### 19-1. 순서표

| 차례 | 쉬운 말 | 실제로 하는 일 | 승인 | 여기서 멈추는 때 |
|---|---|---|---|---|
| 1 | 연습용 가게를 차린다 | 시험 장부 둘을 만들고 미리보기 배포가 그것만 보게 한다(§19-2) | 필요 | 미리보기가 운영 장부의 번호를 하나라도 갖고 있다 |
| 2 | 연습용 가게에서 아래 4 ~ 10 을 끝까지 해 본다 | 같은 명령을 시험 장부 이름으로 | 1 에 포함 | 하나라도 이 절과 다르게 움직인다 — 이 절을 먼저 고친다 |
| 3 | 연습하면서 비어 있는 시간 값을 잰다 | §19-3 의 표 | 1 에 포함 | 틀린 번호의 공사가 통째로 되돌려지지 않는다 → 9 를 하지 않는다 |
| 4 | 안내문을 새로 쓴다 | 방침 새 판(§19-4) | 필요 | 새 판이 없으면 11 을 하지 않고, 5 에서 `PROVIDER_TOKEN_KEY` 를 뺀다 |
| 5 | 열쇠를 넣는다 | §5 — 이름은 §1 표가 원본이다 | **사용자가 직접** | `secret list` 에 빠진 이름이 있다 |
| 5-1 | 사본을 넣어 둘 금고를 마련한다 | R2 버킷과 7일 만료 규칙(§6-6) · 사본 열쇠 파일. ⚠️ 무료 한도 안이어도 결제 수단이 있어야 한다 — 공식 문서로 확인했다(2026-12-24 · §6-6 끝) | **사용자가 직접** | 금고가 없으면 8 의 사본 도구가 시작하지 않는다 |
| 6 | 빈 별관을 짓는다 | 삭제 표식 장부를 만들고 공사 전부를 올린다(§2) | 필요 | 표가 하나라도 모자란다 |
| 7 | 본관의 밀린 공사를 한다 | 손 사본 → 주 장부 `0005` ~ `0007`(§19-5) | 필요 | 사본이 안 풀리거나 행 수가 다르다 |
| 8 | 두 장부의 번호를 맞추고 사본을 뜬다 | 스위치 두 번(§19-6) → 사본 도구(§18-2) | 필요 | `synced` 가 참이 아니다 · 사본 검증이 실패한다 |
| 9 | 본관에 새 칸을 더한다 | 주 장부 `0008` · `0009` · `0011` · `0012` · `0013`(§19-7) → 조건이 되면 `0010`(§19-8) | 필요 | 한 줄이라도 실패하면 거기서 멈추고 알린다 |
| 10 | 바꿔 달 새 코드를 올린다 | 바인딩 커밋(§4) → 앱 배포(§7 의 5) → 정리 크론 배포(§7 의 6) | 필요 | `/api/ready` 가 §8 의 기대값이 아니다 |
| 11 | 문을 연다 | 이 문서의 범위 밖이다 — 출시 게이트가 정한다 | 필요 | 정리 크론이 배포돼 실제로 돌고 있지 않다(§9 — 죽은 사본 도구의 잠금을 크론이 푼다) · `/api/ready` 의 `cleanupAlert` 가 참이다(잠금 없이 오래 내려간 셔터도 여기에 뜬다 · 코드는 2026-12-24 에 넣었고 배포 전이다 · 회의 43 · 46) |

⛔ **장부 공사가 언제나 코드보다 먼저다.** 새 코드는 로그인할 때마다 `0012` 와 `0013` 의 칸을 읽는다 — 코드가 먼저 나가면 로그인이 전부 실패한다.
거꾸로 새 칸이 먼저 생기는 것은 괜찮다: 지금 배포된 코드(`1e13c8e` · 서버는 `cf0ea50` 과 같다)는 새 칸을 읽지 않고, 다시 짠 표에도 세 칸짜리 옛 문장이
그대로 들어간다(`scripts/test-ops-race.mjs` 공사-ㄴ 이 잰다).

⛔ **`wrangler d1 migrations apply` 를 쓰지 않는다.** 그 명령은 폴더에 남은 공사를 **한꺼번에** 올려서 7 과 9 의 경계(사본과 승인)를
넘어 버린다. 언제나 파일 하나씩 `--file` 로 올리고 그 자리에서 확인한다.

### 19-2. 연습용 가게 — 미리보기 배포가 운영 장부를 보지 않게

⛔ **지금 설정으로는 미리보기 배포도 운영 주 장부를 본다** — `wrangler.jsonc` 에 `env.preview` 가 없다. 지금은 삭제 표식 장부가 없어
계정 문이 닫혀 있을 뿐이다. 최상위에 `LEDGER` 를 붙이는 순간 미리보기가 운영 장부 **둘 다** 만지게 된다.

1. `npx wrangler d1 create shhh-db-staging` · `npx wrangler d1 create shhh-ledger-staging`
   ✅ 2026-12-23 에 했다 — 다시 만들지 않는다. 별관 공사 아홉 파일과 본관 공사 열한 파일도 하나씩 올렸고, 표 · 인덱스 · 트리거의 이름이
   공사 파일에서 나와야 할 것과 전부 같다(본관 27 · 별관 25). 본관의 가입 표식 표에는 지어낸 행 50개가 남아 있다.
   ⚠️ **이 장부 둘은 차례 7 → 8 → 9 의 순서를 연습한 것이 아니다.** 사이에 떠야 할 사본 없이 공사를 한 번에 다 올렸고, `0008` · `0012` 는 두 번 못 올린다.
   쟀다고 할 수 있는 것은 「파일마다 올라간다」와 §19-3 의 기록뿐이다. 2026-12-24 에 이 둘로 사본과 표 다시 짜기의 시간을 쟀고(§19-3),
   표 다시 짜기는 끝나서 이 본관으로는 다시 못 잰다. 지어낸 행이 4,950줄 더 있다.
   ✅ **차례 7 → 8 → 9 의 순서는 2026-12-24 에 새 한 쌍 `shhh-db-order-staging` · `shhh-ledger-order-staging` 에서 연습했다**(기록은 §19-3 끝). 이 한 쌍도 끝까지 갔으므로 다시 연습하려면 또 새로 만든다(따로 승인).
   ✅ **차례 10(새 코드 올리기)도 2026-12-24 에 이 한 쌍에서 연습했다**(기록은 §19-3 끝). ⚠️ 되돌리기(§19-9)는 연습하지 않았다 — ⛔ 옛 판(`cf0ea50`)의 설정에는 `env.preview` 가 없어서, 그 판을 연습용 주소에 올리면 **운영 본관을 보게 된다.** 연습용 주소에 옛 판을 올리지 않는다.
2. `wrangler.jsonc` 의 `env.preview` 에 그 둘을 `DB` · `LEDGER` 로 적는다. **최상위에 `LEDGER` 를 적는 커밋보다 먼저이거나 같은 커밋이다** —
   `scripts/test-config.mjs` 가 순서를 강제한다(최상위에 `LEDGER` 가 있는데 미리보기 장부가 없거나 번호가 같으면 실패).
   ⚠️ 이런 설정은 위에서 물려받지 않는다 — `vars` 와 나머지 바인딩도 미리보기 쪽에 다시 적어야 한다.
   ✅ 설정은 2026-12-24 에 적었다 — 순서 연습을 마친 한 쌍(`shhh-db-order-staging` · `shhh-ledger-order-staging`)이다. 크론의 연습용 설정은 `worker/cleanup/wrangler.staging.jsonc` 이고 같은 한 쌍을 본다.
3. 미리보기 비밀값은 **운영과 다른 값**으로 새로 만든다 — **사용자가 직접** `node scripts/staging-secrets.mjs` 를 한 번 친다. 무작위 값 일곱을 만들어
   화면에 안 보이고 미리보기에만 등록한다(이미 있으면 덮어쓰지 않는다 · 도중에 끊겼으면 다시 친다). ⚠️ `wrangler pages secret` 은 `--env preview` 를 빼면 **운영에** 등록한다 — 손으로 칠 때 조심한다.
   로그인 회사의 값은 이 도구가 다루지 않는다 — 아래 6번 항목의 ⑥ 에서 사용자가 따로 넣는다.
4. ⚠️ `*.pages.dev` 주소에서는 계정 문이 안 열린다 — 엣지 방어를 걸 수 없는 주소라 코드가 닫는다(§13). 가입을 끝까지 걸어 보려면
   우리 도메인 아래 시험용 주소가 있어야 하고, 제공자 콘솔에 그 주소를 등록하는 일은 **사용자가 직접** 한다.
   **연습용 가게의 기대값** — `ready` 는 언제나 `false` 다. 아래와 **한 칸이라도 다르면** 통과가 아니다(2026-12-24 에 같은 설정과 빈 장부로 이 컴퓨터에서 재 본 값이다 — ✅ 같은 날 원격에서도 모든 칸이 같았다):

   | 칸 | 기대값 | 까닭 |
   |---|---|---|
   | `mode` · `db` · `ledgerBound` · `ledger` · `fenceSynced` · `deletionEvidence` | `"open"` · 나머지 `true` | 장부 둘이 붙었고 번호가 맞다 |
   | `ok` · `diagnostics` | `true` · `true` | 서버가 답했고 운영자 열쇠가 맞다. `diagnostics` 가 `false` 면 열쇠가 틀린 것이라 나머지 칸이 안 나온다 |
   | `abuseReady` · `configReady` · `signupReady` · `providers` | `false` · `false` · `false` · `[]` | 엣지 방어와 로그인 회사를 일부러 안 붙였다 |
   | `cleanupStale` · `cleanupAlert` | 크론이 한 번 돈 뒤 둘 다 `false` | 정리 크론이 실제로 돈다 |
   | 계정 창구(`/api/book` 등) | 503 · `account_disabled` | 문이 닫혀 있다. ⚠️ 앱의 판 번호(`X-Shh-Build`)를 안 실으면 그보다 앞에서 426 이다 |

   보는 명령: `curl -s -H @"$HOME/shhh-backup/staging-ready.header" https://staging.shhh-app.pages.dev/api/ready`
5. 시험 장부에 **진짜 손님의 자료를 옮기지 않는다.** 크기를 재려면 지어낸 행을 넣는다.
   ⚠️ 무료 요금제의 하루 쓰기 한도(10만 줄)는 **계정 전체가 같이 쓴다** — 지어낸 행은 한 회차에 합쳐 5,000줄까지만 넣고, 넣기 전에
   `npx wrangler d1 info shhh-db` 로 그날 운영이 쓴 양을 본다. 한도는 **인덱스까지 센다**: 4,950줄이 14,850 으로 잡혔고, 표 다시 짜기까지
   하면 그날 이 장부의 합이 24,632 였다(2026-12-24).
6. **앱이 들어가는 연습용 주소 `staging.withshhh.com` 열기**(2026-12-27 사용자 결정). ✅ ① ~ ⑤ 는 2026-12-30 에 승인받고 했다(아래 기록) — ⛔ ⑥ 부터는 안 했다. 새 코드를 다시 올릴 때도 ③-1 을 먼저 보고 따로 승인을 받는다.
   위 4 의 기대값 표는 문을 열기 **전**(`staging.shhh-app.pages.dev`)의 것이다.

   | 차례 | 쉬운 말 | 실제로 하는 일 | 여기서 멈추는 때 |
   |---|---|---|---|
   | ① | 계정 문이 닫힌 옛 연습본에 새 간판을 단다 | Cloudflare 의 Pages 프로젝트 `shhh-app` → Custom domains 에 `staging.withshhh.com` 을 더하고, DNS 에서 그 이름의 CNAME 대상을 `staging.shhh-app.pages.dev` 로 바꾼다(프록시 켜짐). 이 칸에서는 새 코드를 올리지 않는다 | 바꾸기 전에는 운영 판을 가리킬 수 있다 — 운영 코드는 다른 이름으로 온 화면 요청을 `withshhh.com` 으로 돌려보낸다 |
   | ② | 간판이 연습용 가게를 가리키나 본다 | `curl -s https://staging.withshhh.com/api/health` 의 `build` 가 운영(`https://withshhh.com/api/health`)과 다르고 `ledgerBound` 가 `true` · `abuseReady` 가 `false`(계정 문이 닫혀 있다) | 답이 200 이 아니거나, 운영과 같은 `build` 이거나, `abuseReady` 가 `true` 다 |
   | ③ | 너무 자주 두드리면 막히나 잰다 | 같은 `/api/health` 에 80번 몰아 보낸 뒤 한 번 더 → 429, 12초 뒤 → 200. 이 429 는 우리 코드가 아니라 그 앞의 Cloudflare 가 낸다 — 그래서 `EDGE_GUARD` 를 선언하지 않은 옛 연습본으로도 잰다(2026-09-04 에 운영도 선언 전에 이렇게 쟀다). 우리 코드는 이 창구를 세지 않는다 | **429 가 안 나온다 → 주소를 바로 닫는다**(Custom domains 에서 지우고 CNAME 도 지운다) |
   | ③-1 | 새 코드가 읽을 칸이 연습용 장부에 다 있나 본다 | 지금 떠 있는 판과 올릴 판 사이에 늘어난 공사 파일을 센다: `git diff --name-status <떠 있는 판> <올릴 판> -- migrations migrations-ledger`. 새로 생긴 파일(`A`)만 올린다 — 고쳐진 파일(`M`)은 무엇이 바뀌었는지 보고, 설명 글만 바뀌었으면 다시 올리지 않고 명령이 바뀌었으면 멈춘다. 올릴 것이 있으면 **따로 승인**받아 연습용 장부 둘의 사본을 뜨고(§19-6 의 설정 넷), **첫 파일을 올리기 직전에** 다시 풀어 보고 `go` 가 정확히 1 인지 본다(§19-7). 그다음 본관 → 별관 차례로 파일 하나씩 올리고 확인하며, 다 끝나야 ④ 로 간다. 별관은 이미 지어진 장부라 새 별관 공사도 여기서 올린다. ⚠️ 폴더에 없는 본관 `0010`(§19-8)은 이 명령에 안 잡힌다 — 이 한 쌍에는 2026-12-24 에 이미 했다 | 사본이 안 풀린다 · `go` 가 1 이 아니다 · 칸이나 표의 모양이 공사 파일과 다르다 |
   | ④ | 새 코드를 올린다 | 깨끗한 git worktree 에서 빌드한 뒤 `npx wrangler pages deploy dist --project-name shhh-app --branch staging` | `--branch staging` 이 빠졌다 — 빠지면 다른 곳에 올라간다 |
   | ⑤ | 상태를 본다 | 아래 기대값 | 한 칸이라도 다르다 |
   | ⑥ | 로그인 회사에 주소를 알린다 | 카카오 `https://staging.withshhh.com/api/cb/kakao` · 네이버 `https://staging.withshhh.com/`. 회사 값 넷(`KAKAO_ID` · `KAKAO_SECRET` · `NAVER_ID` · `NAVER_SECRET`)은 **사용자가 직접** `--env preview` 로 넣는다 | — |
   | ⑥-1 | 명부에 내 이름표 한 장을 끼운다 | **사용자가 직접** 자기 터미널에서 `node scripts/staging-self.mjs kakao`(2026-12-31 사용자 결정 「가」). ⑥ 에 넣은 것과 **같은 카카오 앱**의 키를 쓴다 — 회원번호는 앱마다 다르다. 네이버는 카카오를 다 잰 뒤 따로 한다. ⚠️ **연습용 수동 삽입이다** — 정책 기록이 없고, 가입 흐름을 시험한 것이 아니다 | 도구가 ❌ 나 「멈춘 까닭」을 말한다. 번호를 손으로 넣어 돌아가지 않는다 |
   | ⑥-2 | 진짜 로그인을 잰다 | `https://staging.withshhh.com` 에서 카카오로 로그인한다. 도우미는 명부만 적고 로그인 상태(세션)는 만들지 않는다 — 명부에 있는 회원번호로 로그인해야 서버가 세션을 만들고, ⑦ 의 「계정 삭제」도 그 로그인 안에서만 된다 | 로그인이 끝내 안 되면 앱으로 지울 수 없다. 그 줄을 장부에서 직접 지우는 일은 **따로 승인**받는다(삭제 표식이 안 남으므로 그 뒤 7일 동안 본관을 되돌리지 않는다) |
   | ⑦ | 다 재면 닫는다 | 이 순서로: 본인 계정을 **앱의 「계정 삭제」로** 지운다(손으로 지우면 삭제 표식이 안 남는다) → 로그인 회사의 「연결된 서비스」에서 연결도 끊는다(우리 삭제는 회사 쪽 연결을 안 끊는다 · **사용자가 직접**) → 회사 값 넷을 `--env preview` 에서 지우고 두 회사 콘솔에서 연습용 복귀 주소를 지운다(**사용자가 직접**) → Custom domains 와 DNS 에서 이름을 지운다. 설정 파일은 그대로 둔다 — 다시 열 때 쓰고, 그동안 옛 주소로는 계정 창구를 못 쓴다 | Custom domains 목록에 이름이 남아 있거나 `dig +short staging.withshhh.com` 이 빈 줄이 아니다 |

   **⑤ 의 기대값**(로그인 회사 값을 넣기 전 · `scripts/test-deploy-matrix.mjs` D6-2 가 진짜 설정으로 잰다): `abuseReady` · `ledgerBound` 는 `true`, `ready` · `signupReady` · `signupEntrance` 는 `false`,
   `providers` 는 `[]`. 계정 창구는 로그인하지 않았으니 401, 옛 주소 `staging.shhh-app.pages.dev` 는 출입문(Access)을 지난 뒤 화면과 읽기 요청을 새 주소로 돌려보내고(302), 쓰기 요청은 403 으로 막는다.
   ⚠️ 이 주소 앞에는 출입문(Access)이 없다 — 주소를 아는 누구나 화면을 연다. 그래서 새 가입은 잠근 채로 두고, 다 재면 닫는다.
   ⚠️ 검색에서 빼는 머리말(`X-Robots-Tag: noindex`)은 새 주소에 저절로 안 붙는다(2026-12-30 실측). 저장소의 `_headers` 에 그 주소만 넣었고 ④ 를 해야 실제로 붙는다 — ⑤ 에서 `curl -sI` 로 본다.

   **지운 뒤에도 남는 자료**(2026-12-31 사용자 결정: 처음부터 적게 남긴다 · Codex 회의 2회차 합의):

   | 어디에 | 무엇이 | 얼마나 |
   |---|---|---|
   | 연습용 본관의 되돌리기 기능 | 회원번호 · 내부 번호 · 만든 때 · 마지막 로그인 날짜 · 잠근 제공자 열쇠 · 세션 요약값 · 별명 · 담은 단어 · 친구와 초대 코드 | 최대 7일 |
   | 연습용 별관 | 삭제 표식(되돌릴 수 없는 값) · 횟수 자료 | 표식은 최소 약 15일 |
   | 금고(R2)의 사본 | 본인 줄이 있는 동안 사본을 뜨면 그 안에 | 만들어진 뒤 7일 · 안 뜨면 없다 |
   | Cloudflare 접속 기록 | 우리가 지울 수 없다 | 기간을 확인하지 못했다 |

   그래서 ⑥-1 부터 ⑦ 뒤 7일까지: 별명과 담는 단어는 **지어낸 것만** 쓴다 · 본인 줄이 있는 동안 연습용 장부의 사본을 뜨지 않는다 · ⑦ 뒤 7일 동안 두 장부를 되돌리지 않는다(되돌리면 지운 줄이 살아난다).

   **① ~ ③ 의 기록 — 2026-12-30**(연습본 `302d548` 그대로 · 새 코드 0건): Custom domains 에 더하고 CNAME 을 `staging.shhh-app.pages.dev` 로 바꿨다(프록시 켜짐 · 두 주소 모두 「활성」).
   처음 네 번은 522 였다가 다섯 번째에 `build` `v11-c058c60c44e6` · `ledgerBound:true` · `abuseReady:false` 로 답했다. 계정 창구는 503 `account_disabled`.
   `/api/health` 80번을 2초에 몰았더니 200 이 55번 · 429 가 25번, 바로 다음 한 번도 429(`error code: 1015` — Cloudflare 가 막은 것), 12초 뒤 200. 그 직후 화면이 522 를 한 번 냈고, 이어서 화면과 `/api/health` 를 20번씩 부른 것은 전부 200 이었다. 운영 주소는 그대로 200 이다.

   **③-1 ~ ⑤ 의 기록 — 2026-12-30**(`302d548` → `c85e8ac` · 배포 `136420e9` · 사용자 승인 「네, 진행해 주세요」): 순서표에 ③-1 이 없어서 하마터면 공사 없이 올릴 뻔했다 — 그대로 ⑥ 까지 갔으면 기존 회원의 로그인이 실패했을 것이다.
   사본 `5dd1c0a3…` 은 `ready` · `verified` · `go` 1. 본관 `0013` 뒤 회원 3줄 그대로 · `blocked_at` 0줄, 별관 `0010` 뒤 `daily_counts` 의 칸 넷과 기본키 셋이 공사 파일과 같다. 셔터 번호는 13 → 15 로 두 장부가 함께 올랐고 `open` · `synced:true`.
   올린 뒤 ⑤ 의 칸이 전부 같았다. `cleanupStale` 은 `true`(크론을 지워 둔 까닭 · 위 4) · `cleanupAlert` 는 `false`. 첫 화면과 `/js/app.js` 에 `X-Robots-Tag: noindex` 가 붙었고 운영 첫 화면에는 없다(다른 파일은 안 봤다). 80번에 200 이 50 · 429 가 30, 바로 다음 한 번도 429(`error code: 1015`), 12초 뒤 200.
   옛 주소와 배포 고유 주소(`136420e9.shhh-app.pages.dev`)는 둘 다 출입문(Access) 로그인으로 간다(302) — 그 안쪽의 돌려보내기와 쓰기 막기는 이번에 원격에서 안 쟀다. 운영은 앞뒤로 `v11-102692236214` 그대로다. 배포 직후 답 하나가 옛 판에서 왔고 12초 뒤부터는 전부 새 판이었다.
   문제가 나면 옛 연습본 `302d548` 로 코드만 되돌린다 — 새 칸과 표를 읽지 않고 계정 문이 닫힌다(코드로 확인 · 실제로 되돌려 보지는 않았다). 공사는 되돌리지 않는다.

   **④ · ⑤ 의 기록 — 2026-12-31**(`c85e8ac` → `62202af` · 배포 `a37ecce5` · 사용자 승인 「연습 주소에 올려 주세요」): 두 판 사이에 늘어난 공사 파일이 없어 ③-1 은 할 것이 없었다. 처음 답 하나가 옛 판이었고 5초 뒤부터 `v11-55706fc53432` 다. ⑤ 의 칸은 전부 같고, 첫 화면과 `/js/app.js` 에 `noindex` 가 붙었고, 화면 파일 여섯은 올린 것과 바이트까지 같다. 내부 문서 주소 다섯은 첫 화면으로 답한다(문서가 새지 않는다). 운영은 `v11-102692236214` 그대로다. 속도 제한은 이번에 다시 안 쟀다.
   문제가 나면 `136420e9`(`c85e8ac`)로 되돌린다.

   **④ · ⑤ 의 기록 — 2027-01-01**(`62202af` → `8bc229f` · 배포 `a430aa04` · 사용자 승인 「올린다. 승인함.」): 사이에 늘어난 공사 파일이 없다. 한 날에 세 번 올렸다 — `97486c1`(`a81c029a`) → `e496d22`(`fef49606`) → `8bc229f`(`a430aa04` · `v11-3e290bd07141`).
   첫 번째 판에서 처음 온 사람의 화면이 약 2.7초 뒤 저절로 다시 열려 누르던 것이 사라지는 결함을 찾아 고쳤다. ⑤ 의 칸은 전부 같다. 운영은 `v11-102692236214` 그대로다 — ⚠️ 운영 주소에서도 같은 날 처음 온 화면이 3.4초 뒤 다시 열리는 것을 쟀다(운영은 아직 안 고쳤다).
   **되돌리는 법**: `git worktree add --detach <새 폴더> 62202af`(배포 `a37ecce5` 의 코드) → 그 폴더에서 `npm ci` · `npm run build` → `npx wrangler pages deploy dist --project-name shhh-app --branch staging --commit-hash $(git rev-parse HEAD) --commit-dirty=false` → `/api/health` 의 `build` 가 `v11-55706fc53432` 인지 보고 ⑤ 의 칸을 다시 본다(장부는 손댈 것이 없다). ⚠️ `wrangler` 는 Node 22.12 이상이라야 돈다.
   ⚠️ 오프라인은 개발자 도구의 「끊기」로 재지 않는다 — 화면만 끊기고 서비스워커는 인터넷을 쓴다. 한 번 들른 뒤 브라우저를 끄고 `--host-resolver-rules="MAP * ~NOTFOUND"` 로 다시 켜서 잰다.

   ⚠️ 연습용 설정으로 올린 배포는 전부 이 주소로 화면을 돌려보낸다(`functions/_middleware.js`) — `cf-pages` 가지의 미리보기도 그렇다.

### 19-3. 연습하면서 재는 값

✅ 아래 표의 앞 세 값은 재서 2026-12-24 에 코드에 채웠다(회의 41 · 43 · 사용자 결정 — 이 절 끝의 「정한 값」). ⛔ **채워졌다고 운영에서 돌려도 된다는 뜻이 아니다** — 차례 9 의 승인은 그때 따로 받는다.
⛔ 당시 사실: 셋째는 실행할 때마다 담당자가 `BACKUP_BARRIER_TTL_MS` 로 줬다(결정4-가) — 이제 그 설정은 읽지 않는다. 어림잡아 바꾸지 않는다.

⛔ **다시 재서 바꿀 때**: 연습 회차에서는 새로 잰 값을 기록만 하고(회의 30), 코드의 값은 Codex 와 다시 보고 따로 승인받은 커밋에서만 바꾼다.
표 다시 짜기의 시간은 **도구 전체**(`scripts/rebuild.mjs`)를 돌려 잰 것만 값이다 — 그 안의 문장 묶음만 따로 돌린 시간은 자물쇠 · 사본 확인이
빠져서 대신할 수 없다. 그 도구와 사본 도구는 금고가 있어야 시작하므로 **차례 5-1(금고)이 이 표의 둘째 · 셋째 줄보다 먼저다.**
✅ 2026-12-24 에 사용자가 금고 기능(R2)을 켰고, 연습용 보관함 `shhh-backups-staging` 을 만들었다(Standard · 공개 주소 꺼짐 · 붙인 주소 0개 ·
`shhh/` 아래 7일 뒤 만료). 운영용 보관함과 운영용 열쇠는 아직 없다.

| 쉬운 말 | 무엇을 재나 | 어디에 적나 | 비어 있으면 |
|---|---|---|---|
| 한 봉투에 담아 보낸 명령이 하나라도 틀리면 전부 없던 일이 되나 | 아래 명령 | `scripts/rebuild.mjs` 의 `REMOTE_ROLLBACK_PROVEN` | 표 다시 짜기를 못 한다 |
| 표를 다시 짜는 데 걸리는 시간 | 지어낸 행으로 `0010` 을 돌린 시간 — 잰 줄 수(지금 3,050)보다 큰 표에는 쓰지 못한다 | 같은 파일의 `REBUILD_BARRIER_TTL_MS` | 표 다시 짜기를 못 한다 |
| 사본을 뜨는 동안 셔터를 내려 두는 시간 | 잠금 → 비움 → 사본 둘 → 풀어 보기 둘 → 풀기의 일곱 토막 | `worker/ops.js` 의 `BACKUP_TAKEOVER_MS` | 죽은 사본 도구의 잠금을 못 푼다 |
| 바뀐 줄 수를 원격이 답해 주나 | `node scripts/ops.mjs close --approved` 의 답이 `ok` 이고 `synced` 가 참인가 | 적을 곳 없음 | 스위치가 `contended` 로 끝난다 — 8 로 가지 않는다 |

```bash
# 시험 장부에서만. 셋째 문장이 일부러 틀린다 — 통째로 되돌려지면 r8 표가 남지 않는다.
npx wrangler d1 execute shhh-db-staging --remote --command "CREATE TABLE r8 (x INTEGER); INSERT INTO r8 VALUES (1); SELECT json('not json');"
npx wrangler d1 execute shhh-db-staging --remote --command "SELECT COUNT(*) AS left_behind FROM sqlite_master WHERE name = 'r8'"
#    → 0 이면 증명됐다. 1 이면 증명 실패다: 표를 다시 짜지 않고, 사본 도구도 원격에서 돌리지 않는다(잠금과 이름 적기가 한 봉투다)
```

**연습 기록 — 2026-12-23 · 24**(연습용 장부 둘에서만):

| 쉬운 말 | 결과 |
|---|---|
| 하나라도 틀리면 전부 없던 일이 되나 | ✅ 잰 묶음은 모두 그랬다 — 24일에 사본 도구의 자물쇠 묶음 둘(「잡기 + 이름 적기」 · 「실패 적기 + 풀기」)도 끝에 틀린 문장을 붙이자 통째로 없던 일이 됐고, 틀린 문장을 빼면 들어갔다. 연결이 끊긴 때는 안 쟀다. 23일: 두 장부 모두 위 명령에서 0. 틀린 문장을 뺀 대조는 1 이라 세는 방법도 맞다. 진짜 공사 묶음은 번호가 틀릴 때도, 맨 끝 문장까지 간 뒤에 틀릴 때도 표와 지어낸 행 50개가 그대로였다 |
| 표를 다시 짜는 시간 | ✅ 24일 · 한 번 쟀다. 표식 3,050줄에서 도구 전체 **60초** · 손님을 막은 시간 약 35초 · 공사 자물쇠를 쥔 시간 약 14초 · 표를 바꾸는 명령 하나는 1.3초. 앞뒤로 줄 수와 만료 시각의 합이 같았다 |
| 사본을 뜨는 동안 셔터를 내려 두는 시간 | ✅ 24일 · 두 번 쟀다. 도구 전체 **66초**(23KB) · **67초**(1MB) · 손님을 막은 시간 약 1분 · 사본 자물쇠를 쥔 시간 약 37초. 풀어 보기는 셔터를 올린 뒤 따로 하고 4초 걸렸다 |
| 바뀐 줄 수를 원격이 답해 주나 | ✅ 닫기 · 비웠는지 보기 · 열기가 모두 `ok` · `synced` 참. 번호는 본관 0 · 별관 1 에서 시작해 2 → 3 으로 함께 올랐다. 한 번에 22초 · 12초 · 21초 걸렸다(손님이 없는 장부) |

67초의 토막: 셔터 내리고 잠그기 18초 → 비움 확인 9초 → 사본 둘 10초(4.4 + 4.7 + 사이 확인) → 다시 확인 · 올리기 · 되읽기 14초 → 풀고 셔터 올리기 16초.
⚠️ **거의 전부가 명령을 하나씩 보내고 기다린 시간이다**(명령마다 1.3초쯤 · 40번 남짓). 그래서 사본이 46배 커져도 1초만 늘었다. 손님이 드나들 때 · 인터넷이
느릴 때 · 훨씬 큰 장부는 안 쟀다. 운영 장부의 크기도 모르므로 「운영 크기로 쟀다」고 적지 않는다.

**순서 연습 — 2026-12-24**(새 연습용 장부 한 쌍 · 지어낸 손님 셋 · 가입 표식 5줄 · 차례 7 → 8 → 9 를 이 문서의 명령으로):

| 쉬운 말 | 결과 |
|---|---|
| 별관을 짓고 본관의 밀린 공사를 한다 | ✅ 손 사본을 풀어 센 줄 수와 원격의 줄 수가 다섯 표 모두 같았고, `0005` ~ `0007` 이 확인 명령대로 올라갔다 |
| 번호를 맞추고 사본을 뜬다 | ✅ 스위치는 본관 0 · 별관 1 에서 2 → 3. 사본 66초 · 풀어 보기 4초 `verified` |
| 사본 도구를 도중에 강제로 끈다 | ✅ 셔터가 내려간 채 남았다. 10분 전에는 푸는 명령이 `not_expired`, 표 공사 쪽 넘겨받기는 `not_migration` 으로 거절했다. 켠 때부터 591초에는 거절 · 다음에 친 635초에는 풀렸고 셔터가 올라갔다. 그 회차 사본은 `discarded` |
| 본관에 새 칸을 더한다 | ✅ 「가도 되나」 질문이 1 인 것을 보고 `0008` · `0009` · `0011` · `0012` 를 하나씩 올렸다 |
| 옛 번호의 공사 명령을 보낸다(회의 41) | ✅ 첫 문장에서 거절됐고 표와 행이 그대로였다. 원격이 돌려준 글자는 `malformed JSON` 이다 — 조건이 틀리면 이 도구가 일부러 내는 오류다 |
| 표를 다시 짠다 | ✅ 5줄에서 도구 전체 60초 · `rebuilt:true` · `released:true` · 다섯 줄이 모두 「옛 것」으로 남았다. 다시 치면 `already` |
| 다 끝난 모양 | ✅ 표 · 인덱스 · 트리거의 이름이 공사 파일에서 나와야 할 것과 같다(본관 28 · 별관 25). 손님 자료의 줄 수도 처음과 같다 |

이 문서와 어긋난 곳은 둘이었고 고쳤다: §19-6 이 사본 도구의 설정 넷 가운데 둘만 적었다 · 강제로 끈 사본 도구가 임시 폴더에 풀어쓴 장부를 남기는데 §18-2 에 지우라는 말이 없었다.
⚠️ 손님이 없는 작은 장부에서 한 번 한 것이다. 드나드는 손님이 있을 때 · 운영 크기는 연습하지 않았다.

**차례 10 연습 — 2026-12-24**(커밋 `302d548` · 위의 연습용 장부 한 쌍 · 연습용 주소 `staging.shhh-app.pages.dev`):

| 쉬운 말 | 결과 |
|---|---|
| 새 코드를 올린다 | ✅ 진단 표(`/api/ready`)의 칸이 §19-2 의 기대값과 전부 같았다. 계정 창구는 503 `account_disabled` · 판 번호를 안 실으면 426 |
| 사람 확인 상자가 뜬다 | ✅ 서비스 워커가 맡은 화면에서 스크립트가 들어오고 상자가 떠서 표가 나왔다(회사가 공개한 시험용 열쇠로 · 보안 규칙 위반 0). 같은 배포본에 옛 서비스 워커를 넣어 이 컴퓨터에서 띄우면 스크립트가 막힌다 |
| 정리 크론이 정각에 돈다 | ✅ 23:00 에 한 번 · 만료된 표식 한 줄을 지웠다 · `cleanupStale` 과 `cleanupAlert` 가 `false` |
| 죽은 사본 도구의 잠금이 저절로 풀린다 | ✅ 22:28 에 사본 도구를 강제로 껐고(셔터가 내려간 채 · 번호 12), 23:00 크론이 풀고 셔터를 올렸다(번호 13 으로 두 장부가 함께). 그 회차 사본은 `discarded` |

⚠️ 연습용 주소 앞에는 출입문(Cloudflare Access)이 있어 위의 `curl` 만으로는 못 본다 — 운영자가 브라우저로 로그인한 뒤 그 화면에서 본다.
정리 크론 `shhh-cleanup-staging` 은 확인 뒤 지웠다. 그래서 이 주소의 `cleanupStale` 은 몇 시간 뒤 다시 `true` 가 된다 — 고장이 아니다.

23 · 24일에 시간을 잴 때는 두 값이 비어 있어서 저장소 밖 연습 스크립트가 `-staging` 장부 이름을 박아 두고 두 값을 인자로 넣어 돌렸다(`runRebuild` 의 `limits`).

**정한 값 — 2026-12-24**(`scripts/rebuild.mjs` · 회의 41 — 마지막 줄만 `worker/ops.js` · 회의 43):

| 쉬운 말 | 값 | 무엇을 뜻하고 무엇을 뜻하지 않나 |
|---|---|---|
| 공사 잠금의 제한 시간 | `REBUILD_BARRIER_TTL_MS` = 10분 | 잰 60초의 열 배로 **고른** 값이다. 도구를 켠 때부터 센다. ⚠️ 지나도 공사는 안 멈춘다 — 경보가 울리고 그때부터 사람이 넘겨받을 수 있다 |
| 되돌림 확인됨 | `REMOTE_ROLLBACK_PROVEN` = `true` | 번호가 틀린 공사는 통째로 없던 일이 된다는 것만 뜻한다. 연습용 장부에서 쟀다. `wrangler` 판을 올리면 위 명령(`r8`)을 연습용 장부에서 다시 돌려 본다 |
| 다시 짤 수 있는 표의 크기 | `REBUILD_MAX_ROWS` = 3,050줄 | 시간을 잰 표의 크기다. 넘으면 도구가 `too_many_rows` 로 멈추고 셔터를 다시 올린다. ⛔ 숫자만 올리지 않는다 — 더 큰 연습 표로 다시 재고 올린다 |
| 사본 잠금의 제한 시간 | `BACKUP_TAKEOVER_MS` = 10분 | 잰 67초의 약 아홉 배로 **고른** 값이다. 도구를 켠 때부터 센다. 지나면 경보가 울리고 넘겨받을 수 있다(§18-2). ⚠️ 넘기면 살아 있는 사본도 빼앗길 수 있다 |

### 19-4. 방침 새 판에 들어갈 것

새 판은 `node scripts/policies.mjs stamp` 로 만들고, 코드와 **같은 배포**에 싣거나 먼저 싣는다. 문장은 사용자가 확인한다.

- [ ] 별명 — 지금 방침은 「직접 지으신 아무 말」이라 적는데, 이제 금칙어에 걸리는 별명은 저장되지 않는다(두 자리).
- [ ] 제공자의 접근 열쇠를 잠가서 보관한다는 것 · 마지막 방문 날짜 · 왜(탈퇴할 때 제공자 연결을 끊으려고) · 언제 지우는지.
      ⛔ `PROVIDER_TOKEN_KEY` 를 등록하는 순간 기존 회원의 것부터 저장되므로 **이 줄이 등록보다 먼저다.**
      ⛔ **탈퇴할 때 연결을 끊는 코드가 아직 없다**(2026-12-31 확인). 그 코드가 생기기 전에는 등록하지 않는다 — 쓸 데 없는 열쇠를 모으게 된다.
- [ ] 본인확인 — 어느 회사에 무엇을 맡기고, 우리가 무엇을 요약 · 잠금으로만 남기는지. 회사를 고른 뒤에 쓴다(`APP-5`).
- [ ] 사람 확인 표의 지문 — 통과한 표를 두 번 못 쓰게 요약값 하나를 10분 만료로 적는다(누구 것인지 적지 않는다 · 만료 뒤 정기 정리가 지운다).
- [ ] 로그인 코드의 지문 — 같은 로그인 코드를 두 번 못 쓰게 요약값 하나를 20분 만료로 적는다(누구 것인지 적지 않는다 · 만료 뒤 정기 정리가 지운다). ⛔ 새 칸이 없어 장부 공사 없이 **코드가 나가는 순간부터** 적힌다 — 방침이 같은 배포이거나 먼저다.
- [ ] 이 탭에만 두는 손님 짝 열쇠 — 가입 화면이 그 값을 만들기 시작하는 회차에(결정23-나 · `APP-5`).

### 19-5. 본관의 밀린 공사(차례 7)

사본 도구는 **아직 못 쓴다** — 그 도구가 보는 울타리 표(`0006`)가 이 공사로 생긴다. 그래서 손으로 뜬다.

```bash
mkdir -p ~/shhh-backup && chmod 700 ~/shhh-backup        # ⛔ 저장소 밖이다. 단어장과 별명이 들어 있다
npx wrangler d1 export shhh-db --remote --output ~/shhh-backup/main.sql
# 풀어 본다 — 원격을 안 만지고 이 컴퓨터의 빈 장부에 싣는다
node -e 'const {DatabaseSync}=require("node:sqlite");const d=new DatabaseSync(":memory:");d.exec(require("node:fs").readFileSync(process.argv[1],"utf8"));for(const t of ["users","sessions","books","friendships","invite_codes"])console.log(t,d.prepare("SELECT COUNT(*) AS n FROM "+t).get().n)' ~/shhh-backup/main.sql
npx wrangler d1 execute shhh-db --remote --command "SELECT (SELECT COUNT(*) FROM users) AS users, (SELECT COUNT(*) FROM sessions) AS sessions, (SELECT COUNT(*) FROM books) AS books, (SELECT COUNT(*) FROM friendships) AS friendships, (SELECT COUNT(*) FROM invite_codes) AS invite_codes"
```

두 줄의 숫자가 **전부 같아야** 다음으로 간다. 그 뒤 하나씩 올리고, 각 절의 확인을 지나야 다음 파일로 간다:
`migrations/0005_policy_events_and_signup_states.sql`(§6) → `migrations/0006_write_fence.sql`(§6-1) → `migrations/0007_account_suspension.sql`(§6-4).
사본 파일은 차례 10 의 확인이 끝나면 지운다.

### 19-6. 셔터 스위치 — 두 장부의 번호 맞추기(차례 8)

```bash
export BACKUP_MAIN_DB=shhh-db BACKUP_LEDGER_DB=shhh-ledger   # 연습 때는 끝에 -staging 을 붙인다. 기본값은 일부러 없다
export BACKUP_R2_BUCKET='<보관함 이름>' BACKUP_KEY_FILE='<열쇠 파일의 전체 경로>'   # 진짜 값으로 바꿔 적는다. 사본 도구와 표 다시 짜기(§19-8)는 넷이 다 있어야 돈다(§18-2)
node scripts/ops.mjs status                 # 읽기만. 처음에는 synced:false 가 정상이다
node scripts/ops.mjs close --approved       # 셔터를 내린다 — 두 장부의 번호가 같아진다
node scripts/ops.mjs drain --approved       # 안에 남은 손님이 0 인지 보고 증거를 적는다
node scripts/backup.mjs backup --dry-run    # 사본의 연습 — 멈춘 상태에서만 돈다. 원격에는 아무것도 안 남긴다
node scripts/ops.mjs open --approved        # 다시 올린다. status 의 synced:true 를 확인한다
node scripts/backup.mjs backup              # 진짜 사본 → verify --id <번호> (§18-2 · `gate` 는 쓰지 않는다)
```

- ⛔ **설정 넷을 다 넣은 창에서 시작한다.** 앞의 둘만 넣으면 스위치는 돌고 사본 도구만 `config` 로 멈춘다 — 셔터를 이미 내린 뒤라 손님이 막힌 채로 원인을 찾게 된다
  (⛔ 당시 사실: 2026-12-24 의 순서 연습 전까지 이 절은 앞의 둘만 적었다).
- ⛔ **진짜 사본은 셔터를 다시 올린 뒤에 뜬다.** 사본 도구는 스스로 셔터를 내리고 · 비우고 · 끝나면 다시 올린다. 미리 내려 두면
  `not_open` 으로 시작하지 않는다(⛔ 당시 사실: 이 절의 첫 판과 §18-2 는 내려 둔 채로 뜨라고 적었다 · 검토 24 를 확인하다 찾았다).
- **비우지 않고 올려도 옛 요청이 새지 않는다** — 셔터를 내리고 올릴 때마다 번호가 오르고, 옛 번호를 든 요청의 문장은 주 장부에 한 줄도
  닿지 않는다(`scripts/test-fence.mjs` 7). 그래서 `open` 은 비움을 요구하지 않는다: 요구하면 죽은 요청의 임차증 하나가 남았을 때
  그것을 지우는 명령이 아직 없어(아래) 가게를 다시 열 수 없다.

- ⛔ `--approved` 는 실수로 누르지 않게 하는 덮개일 뿐이다. 사용자의 승인은 치기 전에 따로 받는다.
- **도중에 끊기면 같은 명령을 다시 친다** — 끊긴 전환을 마저 끝낸 뒤 원하는 상태로 간다.
- ⛔ 남은 임차증을 지우는 명령은 이 도구에 없다. §6-3 의 절차는 19-3 의 첫 줄이 증명된 뒤에 도구를 넓혀서 한다.
- **`status` 가 `orphan:true` 라고 하면** — 전환 표시만 적고 기록을 적기 전에 끊긴 것이다. 그 동안 계정 문은 전부 닫혀 있다(안전한 쪽).
  정상 전환도 그 사이를 잠깐 지나므로 한 번 보고 풀지 않는다. 스위치 · 사본 · 표 다시 짜기를 돌린 창이 모두 끝났는지 **사람이 확인하고**,
  5분 뒤 `status` 를 다시 쳐서 `pending` 글자가 **똑같을 때만** 그 글자를 그대로 넣어 푼다:

```bash
npx wrangler d1 execute shhh-ledger --remote --command "UPDATE maintenance SET pending_transition = NULL WHERE id = 1 AND pending_transition = '<pending 글자>' AND NOT EXISTS (SELECT 1 FROM transitions WHERE transition_id = '<pending 글자>')"
```

  그래도 살아 있던 전환의 표시를 풀었다면 두 장부의 번호가 어긋난 채 **계정 문이 닫혀 있다**(`synced:false`). 자료는 새지 않는다 —
  하려던 명령(`close` 나 `open`)을 한 번 더 치면 다시 맞는다(`scripts/test-ops-race.mjs` 스위치-ㅂ 이 잰다).

### 19-7. 본관에 새 칸 더하기(차례 9)

⛔ 들어가는 조건 셋(규칙 [R-MIG-1]): ① 차례 7 이 끝났다 ② **따로** 받은 승인 ③ 차례 8 의 사본 둘이 풀어 보기까지 성공했다.

③ 은 기억으로 답하지 않고 **첫 파일을 올리기 직전에** 다시 풀어 보고 장부에 묻는다. 첫 명령이 `verified` 이고 둘째 명령의 `go` 가 **정확히 1** 일 때만 간다.
0 · 빈 값 · 아무 줄도 안 나옴(번호가 틀렸다)은 전부 멈춤이고, 사본을 새로 뜬다. `go` 는 「준비됨 · 뜬 지 2시간 이하 · 뜬 뒤에 풀어 봤음 · 그 뒤 다른 자물쇠가 없었음」이 모두 참일 때만 1 이다:

```bash
node scripts/backup.mjs verify --id <방금 뜬 번호>
npx wrangler d1 execute shhh-ledger --remote --command "SELECT b.status = 'ready' AND unixepoch() * 1000 - b.snapshot_at BETWEEN 0 AND 7200000 AND b.verified_at >= b.snapshot_at AND b.barrier_generation = m.barrier_generation AS go, b.status, b.snapshot_at, b.verified_at, b.barrier_generation AS backup_lock, m.barrier_generation AS last_lock FROM backups b, maintenance m WHERE b.backup_id = '<방금 뜬 번호>' AND m.id = 1"
```

```bash
npx wrangler d1 execute shhh-db --remote --file migrations/0008_idv_and_provider_token.sql
npx wrangler d1 execute shhh-db --remote --command "PRAGMA table_info(users)"               # → birthdate_enc · provider_token_enc 등 여섯 칸
npx wrangler d1 execute shhh-db --remote --file migrations/0009_handoff_tickets_and_migration_fence.sql
npx wrangler d1 execute shhh-db --remote --command "SELECT generation FROM migration_fence"  # → 0 한 줄
npx wrangler d1 execute shhh-db --remote --file migrations/0011_idv_reverify_attempts.sql
npx wrangler d1 execute shhh-db --remote --command "SELECT COUNT(*) AS n FROM idv_reverify_attempts"   # → 0
npx wrangler d1 execute shhh-db --remote --file migrations/0012_account_leaving.sql
npx wrangler d1 execute shhh-db --remote --command "SELECT COUNT(leaving_at) AS n FROM users"          # → 0
npx wrangler d1 execute shhh-db --remote --file migrations/0013_operator_block.sql
npx wrangler d1 execute shhh-db --remote --command "SELECT COUNT(blocked_at) AS n FROM users"          # → 0
```

⚠️ `0008` · `0012` · `0013` 은 두 번 돌리면 실패한다. 답을 못 받았으면 다시 치기 전에 확인 명령으로 칸이 있는지 본다.
`0008` 이 칸은 더했는데 유일 인덱스에서 멈췄으면, 겹치는 값부터 센다 — `SELECT idv_subject_hmac, COUNT(*) FROM users WHERE idv_subject_hmac IS NOT NULL GROUP BY 1 HAVING COUNT(*) > 1`.

### 19-8. 가입 표식 표 다시 짜기 `0010`

이 공사는 폴더에 없다 — 잠금 없이 돌지 못하게 `scripts/rebuild.mjs` 안에 있다. 19-3 의 앞 두 값이 비어 있으면 시작하지 않는다.

```bash
node scripts/rebuild.mjs --backup <차례 8 의 사본 번호> --approved
```

⚠️ 이 공사가 끝나기 전에는 새 코드를 배포하지 않는다 — 새 코드의 계정 되살리기와 새 가입이 그 표의 새 칸을 쓴다.
잠금이 남았으면 `node scripts/rebuild.mjs takeover --confirm` 으로 사람이 넘겨받는다(도구를 켠 때부터 10분이 지나야 된다).

끝난 뒤 답을 본다. `released:true` 인 성공 말고는 전부 확인 명령부터 친다 — ⚠️ 「이미 됐다」도 그렇다(공사는 됐는데 풀기 전에 도구가 죽었으면 셔터가 남아 있다). 읽기만 하므로 몇 번 쳐도 되고, 도구가 스스로 쓰는 판정을 그대로 보여 준다:

```bash
node scripts/rebuild.mjs status
```

| 확인 명령의 답 | 쉬운 말 | 할 일 |
|---|---|---|
| `barrier:"migration"` | 공사 셔터가 내려가 있다 | 공사 도구가 아직 돌고 있으면 기다린다. 도구가 끝났는데도 그대로면 위의 넘겨받기를 하고 다시 확인한다 |
| `barrier:"backup"` | 사본을 뜨느라 잠겨 있다. 이 공사의 잠금이 아니다 | 이 절차의 넘겨받기를 쓰지 않는다. 사본 도구가 돌고 있으면 끝난 뒤 다시 확인한다. 도구가 이미 끝났거나 죽었는데 그대로면 사본 쪽 넘겨받기를 한다(§18-2 「사본 도구가 끝난 뒤 잠금이 남았으면」) |
| `barrier:null` · `state:"done"` | 공사가 됐고 공사 셔터는 없다 | 다음 차례로 간다 |
| `barrier:null` · `state:"todo"` | 아직 안 됐고 공사 셔터는 없다 | 아래 표에서 이유를 보고, 따로 승인받아 다시 돌린다 |
| `barrier:null` · `state:"mismatch"` | 공사 기록과 표 모양이 어긋났다 | ⛔ 손대지 말고 멈추고 알린다 |
| `moving` | 읽는 사이 누가 셔터를 내리거나 올렸다 | 잠시 뒤 다시 확인한다 |
| `config` | 도구 설정이 빠졌다. 아무것도 안 읽었다 | `missing` 에 적힌 설정을 채우고 다시 확인한다 |
| `ledger_error` | 못 읽었다. 됐는지 안 됐는지 모른다 | 다시 확인만 한다. 계속 그러면 멈추고 알린다 |

공사 도구의 답이 말하는 이유:

| 답 | 쉬운 말 | 할 일 |
|---|---|---|
| `null` · `rebuilt:true` | 됐다 | `released:true` 면 다음 차례로 간다. 아니면 확인 명령 |
| `null` · `step:"already"` | 예전에 이미 됐다. 이번에는 아무것도 안 했다. 셔터는 안 봤다 | 확인 명령 |
| `rebuild_failed` · `released:true` | 안 됐고 셔터는 다시 올라갔다. 늦게 닿는 공사 명령도 막아 두었다 | 왜 실패했는지 보고, 확인 명령 뒤 따로 승인받아 다시 돌린다 |
| `too_many_rows` | 표가 재 본 것보다 크다. 공사는 안 했다 | 더 큰 연습 표로 다시 잰다(§19-3) |
| `step:"seal"` · `unknown` · `released:false` | 공사 명령의 답을 못 받았고 늦게 닿을 명령을 막았는지 확인하지 못했다. 그래서 셔터를 일부러 내려 두었다 | 10분이 지난 뒤 위의 넘겨받기를 하고 확인 명령을 친다. ⛔ 됐는지 보려고 공사 명령을 다시 치지 않는다 — 안 됐으면 공사를 **한다** |
| `step:"rebuild"` 의 `unknown` · `unexpected` | 공사 명령은 보냈는데 됐는지 못 읽었거나 뜻밖의 오류가 났다 | 확인 명령 |
| `state_mismatch` | 이 도구가 본 순간 공사 기록과 표 모양이 이 실행의 결과와 안 맞았다. 표가 정말 어긋났거나, 사람이 넘겨받은 뒤 **다른 회차가 이미 끝낸** 것이다 | 확인 명령 — `done` 이면 다른 회차가 끝낸 것이다 |
| `barrier_lost` · `fence_ahead` | 다른 실행이 먼저 잠갔거나, 도는 사이 사람이 넘겨받았다. 이 실행은 표를 바꾸지 않았다 | 잠갔거나 넘겨받은 사람에게 묻고 확인 명령. ⛔ 그 사람의 잠금을 넘겨받지 않는다 |
| 그 밖(`config` · `order` · `backup_…` · `not_drained` · `ledger_error` 등) | 공사 명령을 보내기 전에 멈췄다. 표는 그대로다 | 확인 명령 뒤 `step` 이 가리키는 조건을 바로잡고, 따로 승인받아 다시 돌린다 |

**연습용 장부에서 순서를 연습할 때 하나 더**(회의 41): 공사를 하기 전에 본관 공사 번호(`migration_fence`)를 **하나만** 올려 두고 옛 번호의 공사 묶음(`rebuildSql()`)을 한 번 보내, 첫 문장에서 거절되고 표가 그대로인지 본다. ✅ 2026-12-24 에 했다(§19-3).
운영 장부에서는 하지 않는다.

### 19-9. 되돌리기

| 어디까지 갔나 | 쉬운 말 | 하는 일 |
|---|---|---|
| 차례 6 ~ 9 도중 | 공사는 되돌리지 않고 앞으로만 고친다 | 멈추고 알린다. 새 칸은 비어 있어서 옛 코드에 아무 영향이 없다 |
| 차례 10 뒤 화면이 이상하다 | 확인된 옛 판을 새 배포로 다시 올린다 | §0 의 「롤백 대상과 방법」. 옛 판은 새 칸과 다시 짠 표 위에서도 돈다 |
| 차례 10 뒤 자료가 이상하다 | 셔터부터 내린다 | `node scripts/ops.mjs close --approved` → 원인을 찾는다. ⛔ 사본으로 되돌리는 것은 여전히 금지다(§10) |

⚠️ **옛 판으로 되돌려도 `LEDGER` 바인딩이 함께 빠진다** — 옛 판의 설정에는 그것이 없어서 계정 문이 전부 닫힌다. 안전한 쪽이지만
회원은 그동안 로그인할 수 없다. 여는 채로 되돌리고 싶으면 새 판에서 고친 것을 앞으로 배포한다.

## 20. 관리자 웹 열기 — 한 번만 한다 (2026-12-26 · APP-4)

비유: 관리실을 여는 날이다. 문을 먼저 달고 나서 안에 물건을 들인다. ⛔ 전부 별도 승인 대상이고 아직 하나도 안 했다.
앞서 되어 있어야 할 것: 본관 공사 `0013` 과 별관 공사 전부(§2 · §19).

1. 주소를 정한다(회원용 주소와 다른 이름).
2. Cloudflare Access 에 규칙을 **둘** 세운다. 들어올 수 있는 사람은 운영자 이메일만, 로그인 방법에 다단계 확인을 켠다.
   - 주소 전체 → 그 규칙의 표시(Application Audience)가 `ACCESS_AUD`
   - 같은 주소의 `/act/*` → 표시가 `ACCESS_STEPUP_AUD`. 이 규칙의 증명서 수명은 「즉시 만료」로 둔다. 코드는 10분이 지난 증명서를 안 받는다.
   - 계정 전체의 출입증(global session) → **15분**(고를 수 있는 가장 짧은 값 · 기본은 24시간). 같은 계정의 다른 문지기 규칙에도 함께 걸린다.
   ⚠️ 코드가 재는 것은 증명서가 **언제 나왔나**이다. 문지기가 로그인 없이 새 증명서를 내주게 두면 다시 확인이 이름뿐이 된다. 전체 출입증이 살아 있는 동안 문지기는 로그인 없이 새 증명서를 준다(Cloudflare 문서 「Session management」 · 2026-12-27 확인). 그래서 로그인한 뒤 **16분**을 기다렸다가 「열기」를 눌러 진짜로 다시 묻는지 본다.
   ⛔ **이 두 값은 고른 값이지 잰 값이 아니다. 연습용 관리실에서 막기 · 풀기 · 생년월일 열기가 끝까지 되는 것을 보기 전에는 운영 관리실에 쓰지 않는다.** 「즉시 만료」면 누를 때마다 문지기를 다시 거쳐 보낸 내용이 사라질 수 있다 — 아직 안 쟀다. 조치가 끝내 안 되면 멈추고, 그 수명을 얼마로 할지 다시 정한다(길게 두면 최악 약 25분이 된다).
3. 본보기를 복사해 빈칸(`PLACEHOLDER`)을 채운다. 만든 파일은 저장소에 올라가지 않는다.
4. 비밀값 셋을 넣는다: `ADMIN_READ_KEY`(새로 만든 32바이트) · `BIRTHDATE_KEY` · `DELETION_KEY`(둘은 앱과 같은 값).
5. 배포하고 아래를 확인한다.

```bash
cp worker/admin/wrangler.example.jsonc worker/admin/wrangler.jsonc
```

```bash
npx wrangler deploy --config worker/admin/wrangler.jsonc
```

| 확인할 것 | 되어야 할 모습 |
|---|---|
| 로그인하지 않은 창에서 주소를 연다 | 문지기의 로그인 화면이 나온다 |
| 운영자로 들어간다 | 점검 상태가 보이고, 열람 기록에 그 줄이 있다 |
| 회원 화면에서 「열기」 | 문지기가 다시 묻고, 돌아와 한 번 더 눌러야 열린다 |
| `workers.dev` 주소 | 없다 |

**멈출 때**: 로그인 없이 우리 화면이 보이거나, 「열기」가 다시 묻지 않으면 바로 배포를 지운다. 회원 장부는 바뀐 것이 없다.
