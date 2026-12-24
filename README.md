# shhh! — 텍스트 → 한국수어 (KSL)

연인·친구가 **실제 한국수어를 배워서** 소리 없이 대화하게 만드는 앱. 목적은 수어를 알리는 것이다.

라이브: <https://withshhh.com> · 개발 규칙과 함정 기록은 [`CLAUDE.md`](CLAUDE.md)

## 스택 (실제)

**빌드 도구·프레임워크 없음.** 브라우저에 나가는 코드는 의존성 0이다.

| 계층 | 무엇 | 파일 |
|---|---|---|
| 입력 수신 (UI) | 화면 전환·이벤트·렌더 | `js/app.js` · `js/auth.js` · `js/friends.js` |
| 핵심 로직 | 문장 매칭·활용 풀기·동기화 판정 | `js/app.js`(`matchSentence`) · `js/auth.js`(`syncPlan`) |
| 데이터·외부 접근 | **계정 API 호출은 여기에만** | `js/authApi.js` |
| 서버 | OAuth 3사 + 단어장·친구 (Cloudflare Pages Functions) | `worker/index.js` ← `functions/api/[[path]].js` |
| 저장소 | Cloudflare **D1** (`worker/schema.sql` · `migrations/`) | — |

> 계층 규칙(grep 으로 확인 가능): **계정 API(`/api/*`)를 부르는 `fetch()` 는 `js/authApi.js` 에만 나온다.**
> (`js/app.js` 의 `fetch()` 는 `data/ksl-*.json` 정적 사전을 읽는 것뿐이다 — 계정도 세션도 안 탄다.)
> `worker/index.js` 는 Pages Functions 로 번들되며 **정적으로 배포되지 않는다.**

`package.json` 의 의존성(`@anthropic-ai/sdk`)은 `scripts/` 전용 개발 도구다 — 앱은 쓰지 않는다.

## 로컬 실행

```bash
cd ~/Desktop/claude/shhh\!

# ① 앱만 (로그인·친구 없이). no-store 라 옛 JS/CSS 를 안 문다
python3 scripts/serve.py 8000            # http://localhost:8000

# ② API 까지 (Pages Functions 포함). 배포와 같은 모양으로 돈다
npm run build
npx wrangler pages dev dist              # http://127.0.0.1:8788
```

⚠️ 로컬에서는 **로그인이 안 된다.** 복귀 주소가 `APP_ORIGIN` 하나로 잠겨 있기 때문이다
(열어 두면 같은 와이파이에 있는 사람이 세션 토큰을 가져갈 수 있다 — 함정 57).
로그인을 로컬에서 보려면 운영 Worker 를 여는 게 아니라 **개발용 Pages 프로젝트를 따로** 세운다.

## 테스트

```bash
npm test      # 아래 전부. 하나라도 실패하면 배포하지 않는다
npm audit
```

| 검사 | 무엇을 재나 |
|---|---|
| `test-friends` (115) | **로그인 왕복 표(브라우저 결속)**·**친구 쌍 유일성**·친구 권한·세션 무효화·제공자ID 비공개·본문 한도·state 서명·CSRF |
| `test-auth` (24) | 어느 쪽 단어장이 새것인지(`syncPlan`) — **기기 시계를 안 본다** · 계정 교체 · 로그아웃 정리 |
| `test-migrations` | `migrations/` 를 다 돌린 모양 == `worker/schema.sql` · 중복 관계 정리 |
| `test-hash` | 조작된 주소 해시가 앱 초기화를 못 멈춘다 |
| `test-sw` | SW 가 OAuth 왕복 주소·API·실패 응답을 캐시하지 않는다 |
| `test-dist` | 배포 산출물에 내부 파일이 없다 |
| `test-match`·`test-compounds`·`test-fingers`·`test-assemble`·`test-book`·`test-home`·`test-meaning`·`test-knn`·`test-screen` | 사전·매칭·수형·지화 |

## 빌드와 배포

**배포되는 것은 `dist/` 뿐이다.** 레포 루트가 아니다 — 예전엔 루트를 통째로 배포해
`CLAUDE.md`·`worker/index.js`·`scripts/` 가 공개됐다.

```bash
npm run build                                    # allowlist 로 dist/ 생성 (scripts/build.mjs)
npx wrangler pages deploy --project-name shhh-app --branch main
```

- 넣을 파일 목록은 `scripts/build.mjs` 의 `INCLUDE` **한 곳**. 새 정적 파일을 추가하면 여기에 적는다
  (allowlist 라 안 적으면 배포되지 않는다 — 기본값이 안전한 쪽).
- ⚠️ `--branch main` 을 빼면 프리뷰로 간다(git 브랜치가 `cf-pages` 라서).
- ⚠️ **`--commit-dirty=true` 로 운영에 배포하지 않는다.** 무엇이 올라갔는지 커밋으로 되짚을 수 없어
  롤백할 대상이 없어진다(`CLAUDE.md` 9번). 커밋한 뒤 배포한다.
- ⚠️ 스키마를 바꿨으면 **`migrations/` 에 새 번호 파일**을 만든다. `worker/schema.sql` 을 원격에
  다시 실행하는 방식으로는 컬럼 추가가 반영되지 않는다(전부 `IF NOT EXISTS` 라 조용히 건너뛴다).
- 배포 전후 절차와 검증 명령은 **[`docs/SECURITY_RELEASE_CHECKLIST.md`](docs/SECURITY_RELEASE_CHECKLIST.md)**.

## 환경 변수

값은 넣지 않는다. **비밀값은 `wrangler pages secret put` 으로만** 넣고 `wrangler.jsonc` 에 적지 않는다
(그 파일은 공개 레포에 올라간다).

| 이름 | 어디에 | 없으면 |
|---|---|---|
| `STATE_KEY` | 시크릿 | 로그인 전체가 503 (실패-닫힘) |
| `RL_KEY` | 시크릿 | 레이트리밋이 **세지 않는다** → `/api/ready` 503 |
| `SIGNUP_STATE_KEY` (32바이트 base64url) | 시크릿 | 회원가입 503 |
| `TOMBSTONE_KEY` | 시크릿 | 회원가입 503 · 로그인도 닫힌다 |
| `SIGNUP_NOTE_KEY` (32바이트 base64url) | 시크릿 | 새 가입 길(가입 4~8)의 봉인 쪽지 전용 암호화 키(32바이트 base64url · 결정13-다). 가입 6 본인확인 창구가 읽는다(PWA-4 조각 ②) · 그 창구는 본인확인 한도 숫자가 비어 있어 잠겨 있다 — 등록하지 않았다 |
| `IDV_SUBJECT_KEY` | 시크릿 | 본인확인 구분값을 요약하는 HMAC 열쇠(설계서 §5-3 ㅁ · 가입 6). 겸용하지 않는다 — 등록하지 않았다(창구가 잠겨 있다) |
| `BIRTHDATE_KEY` (32바이트 base64url) | 시크릿 | 생년월일을 잠그는 AES-GCM 열쇠(설계서 §5-3 ㅁ · 가입 6 · 정확히 32바이트) — 등록하지 않았다(창구가 잠겨 있다) |
| `PROVIDER_TOKEN_KEY` (32바이트 base64url) | 시크릿 | 처음 오신 분의 제공자 접근 열쇠를 첫 봉인 쪽지 안에 잠그는 AES-GCM 열쇠(규칙 R-SEAL-10 ① · 가입 4 · 정확히 32바이트) · 기존 회원이 로그인하면 그 회원의 접근 열쇠도 이것으로 잠가 마지막 방문 날짜와 함께 적는다(규칙 R-PROV-1). ⛔ **등록하는 순간 기존 회원의 열쇠 보관이 시작된다 — 개인정보처리방침이 그 두 가지를 먼저 말해야 한다** — 등록하지 않았다(없거나 모양이 틀리면 열쇠를 안 맡고 처음 오신 분은 지금처럼 「아직 가입하지 않으셨어요」) |
| `DELETION_KEY` | 시크릿 | 계정 삭제 503 |
| **`READY_KEY`** | 시크릿 | `/api/ready` 의 **진단을 아무도 못 본다**. 키 없는 호출은 두 DB 를 만지지 않고 503 이다(설계서 위협 56) |
| **`SESSION_ENVELOPE_KEY`** | 시크릿 | 세션 쿠키 서명을 만들 수도 확인할 수도 없다 → **계정 라우트 전부 503**. 바꾸면 **모든 세션이 로그아웃**된다(설계서 결정 4) |
| **`TURNSTILE_SECRET`** | 시크릿 | 공개 회원가입 503(사람 확인을 못 한다). 로그인·읽기·쓰기에는 안 쓴다(설계서 결정 3) |
| **`TURNSTILE_SITE_KEY`** | `wrangler.jsonc` vars | 가입 화면이 위젯을 못 그린다 → 가입 준비 안 됨. **공개 값이다**(브라우저에 박히도록 설계된 값) |
| `KAKAO_ID` `KAKAO_SECRET` `NAVER_ID` `NAVER_SECRET` `GOOGLE_ID` `GOOGLE_SECRET` | 시크릿 | 그 제공자 버튼이 안 뜬다 |
| `MASTER_UIDS` | 시크릿 | 아무도 마스터가 아니다 |
| `DEV_ORIGINS` | 시크릿(**개발 Worker 에만**) | 로컬·LAN 화면이 서버를 못 부른다(운영에는 넣지 않는다). 로그인은 https 주소에서만 된다 — 쿠키에 `Secure` 가 붙어 있어 http 로컬 화면의 로그인은 지원하지 않는다 |
| `DEV_RATE_LIMIT` | **로컬 전용**(`.dev.vars`·테스트) | 계정 라우트가 **DB 를 만지기 전에 503** — 아래 「남용 방어」 참조 |
| **`EDGE_GUARD`** (`waf` 또는 `ratelimit`) | `wrangler.jsonc` vars | 계정 라우트가 열리지 않는다. **선언되지 않은 방어를 있다고 보지 않는다**(위협 52·55). **지금 이 프로젝트에는 없다** |
| `RL` (엣지 레이트리밋 바인딩) | `wrangler.jsonc` | `EDGE_GUARD="ratelimit"` 인데 없거나 `limit()` 이 함수가 아니면 계정 라우트가 열리지 않는다. **Pages Functions 에는 못 붙인다** |
| **`D1_PLAN`** (`free` 또는 `paid`) | `wrangler.jsonc` vars | 삭제 표식이 **가장 긴 복원 창(30일)** 기준으로 더 오래 남는다. 모르는 값·빈 값도 같다 — **안전한 방향이지만 요금제를 올릴 때 반드시 함께 고친다**(`docs/OPS_RUNBOOK.md` §18-1) |
| `APP_ORIGIN` | `wrangler.jsonc` | 복귀 주소 검증이 안 선다. **origin 만** — path·끝 슬래시가 있으면 `appOrigin()` 이 거부해 계정 라우트가 503 이다 |
| **`DB`** (D1 `shhh-db`) | `wrangler.jsonc` | 전부 안 된다 |
| **`LEDGER`** (D1 `shhh-ledger`) | `wrangler.jsonc` | **사용자 데이터 API 가 전부 503** — 표식 없는 삭제·추적 없는 쓰기를 만들지 않는다 |

- **서로 겸용하지 않는다.** 용도가 다른 비밀값을 돌려 쓰면 하나를 교체할 때 다른 하나가 같이 무너진다.
- **남용 방어가 없으면 계정 라우트를 열지 않는다**(2026-08-22 · 설계서 위협 52~56). ⛔ **「있다」는
  방어의 증거가 아니다** — 8판까지는 `RL` 이라는 이름의 아무 값이나 통과했고 문자열 하나로
  `/api/ready` 가 200 이었다. 지금은 `EDGE_GUARD` 선언과 **부를 수 있는 바인딩**을 함께 본다.
  리미터가 셀 수
  있는 신원은 IP 하나뿐이고, IP 를 나누면 한도는 그대로 곱해진다 — 실측으로 익명 IP **하나**가
  하루면 D1 무료 쓰기 한도를 넘긴다. 분산 요청을 끊는 것은 엣지(WAF·Turnstile)의 일인데
  Pages Functions 에는 그 바인딩이 없다. 그래서 `RL` 바인딩이 없으면 `/api/health`·`/api/ready`·
  `/api/policies` 만 답하고 나머지는 **어느 DB 도 만지기 전에** 503 이다.
  `DEV_RATE_LIMIT` 은 로컬에서 그 문을 여는 스위치이고, **그 값으로는 `ready` 가 참이 되지 않는다.**
  ⛔ 배포되는 설정 파일에 넣지 않는다(`scripts/test-config.mjs` 가 막는다).
- ⚠️ **`LEDGER` 는 아직 안 붙였다**(ledger D1 미생성). 그래서 지금 배포하면 계정 기능이 열리지
  않는다 — 그게 의도된 상태다. 만드는 절차는 [`docs/OPS_RUNBOOK.md`](docs/OPS_RUNBOOK.md).
- 이 표는 손으로 세지 않는다. `scripts/test-config.mjs` 가 **코드에서 `env.*` 를 읽어**
  이 표·`worker/SETUP.md`·`wrangler.jsonc`·runbook 과 대조한다.

설정이 됐는지는 `curl -s https://withshhh.com/api/health` 로 본다 — **값은 안 보이고 있나 없나만** 나온다.
등록 절차는 [`worker/SETUP.md`](worker/SETUP.md), 원격 작업 순서는 [`docs/OPS_RUNBOOK.md`](docs/OPS_RUNBOOK.md).

## 데이터

한국수어 데이터는 **문화공공데이터광장(kcisa)** 일상생활 수어 API. 동영상이 아니라
**수형 이미지(`signImages`) + 텍스트 설명(`signDescription`)** 이다.

```bash
node scripts/fetch-ksl.mjs '<서비스키>'   # → data/ksl-dict.json (키는 로컬에서만)
node scripts/fetch-ksl.mjs --mock         # 매핑 로직 자가검증(키·네트워크 불필요)
```

매핑 수정은 `normalizeEntry()` **한 곳**. 키 발급은 [`docs/API_KEY_GUIDE.md`](docs/API_KEY_GUIDE.md).

### 지화(한글 지문자)

사전에 없는 단어는 한글을 자모로 분해해 지화 이미지로 표현한다.
[Wikimedia Commons — Korean manual alphabet](https://commons.wikimedia.org/wiki/Category:Korean_manual_alphabet)
(Kwamikagami), **CC BY-SA 3.0** — 크레딧 표기 의무가 있고 푸터에 있다. `assets/fingerspelling/*.jpg` 32장.
된소리(ㄲ=ㄱㄱ 등)는 근사 표기라 현행 표준과 미세차이가 있을 수 있다.

## ⛔ 이 저장소의 절대 규칙

**실제 수어만 보여준다.** 뜻을 지어내지 않고, 그림은 반드시 그 표제어의 것이며,
사람이 확인하지 않은 것은 화면이 「확인 안 됨」이라고 말한다.
카피에도 그대로 적용된다 — **"정확한 수어"·"검증된"은 쓰지 않는다**(합성 2,485 중 사람이 확인한 건 12건).
자세한 것은 [`CLAUDE.md`](CLAUDE.md) 의 「⛔ 절대 규칙」.
