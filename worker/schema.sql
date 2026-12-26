-- shhh! — D1 스키마 (P1-1)
--
-- 왜 옮기나: KV 에는 **트랜잭션이 없다.** 지금 친구 수락은 두 사람의 레코드에 두 번 쓰기라
-- 첫 쓰기만 성공하면 반쪽이 남는다. 권한이 새는 방향은 이미 막아 뒀지만(양쪽 확인, P0-1)
-- 그건 증상을 막은 것이고 원인은 **관계를 두 곳에 적는다는 것**이다.
-- 관계를 행 하나로 두면 반쪽 상태가 아예 생길 수 없다.
--
-- 왜 Durable Object 가 아닌가: 우리가 필요한 건 "여러 행을 원자적으로" 하나뿐이고 그건 SQL 의 일이다.
-- DO 는 코디네이션(실시간·순서 보장)이 필요할 때 값이 있는데 여기엔 그런 게 없다.
--
-- ⚠️ 이 파일은 **재실행 가능해야 한다**(IF NOT EXISTS). 마이그레이션이 중간에 죽어도
--    다시 돌려서 이어갈 수 있어야 하기 때문이다.

-- 사람. 제공자 회원번호는 **여기서만** 안다(KV 의 p:/i: 매핑이 하던 일).
CREATE TABLE IF NOT EXISTS users (
  id                TEXT PRIMARY KEY,           -- 내부 무작위 번호. 밖으로 나가는 유일한 식별자
  provider          TEXT NOT NULL,              -- kakao | naver | google
  provider_subject  TEXT NOT NULL,              -- 제공자 회원번호. 절대 응답에 싣지 않는다
  session_version   INTEGER NOT NULL DEFAULT 0, -- 올리면 이 계정의 **모든** 세션이 즉시 죽는다
  created_at        INTEGER NOT NULL,
  -- 처리정지(2026-08-26 · migration 0007). NULL 이면 정상, 시각이 있으면 **정지 중**이다.
  -- ⚠️ 로그아웃과 다른 축이다 — 로그아웃은 세션을 끊고, 정지는 **계정의 처리를 멈춘다.**
  --    정지하면 세션도 함께 죽지만(같은 batch), 세션이 죽었다고 정지는 아니다.
  -- ⚠️ 이 칸을 늘리는 대신 상태 표를 만들지 않는다 — 값이 둘뿐이고 시각 하나면
  --    「언제부터」까지 답한다.
  suspended_at      INTEGER,
  -- 아래 여섯은 migration 0008(PWA-4 묶음 2 · 설계서 §5-3 ㄱ). ⛔ 원문을 두지 않는다 — 요약이나 암호화한 값만.
  idv_subject_hmac  TEXT,     -- 본인확인 구분값의 열쇠 있는 요약. ⛔ 빈 문자열을 넣지 않는다(빈 문자열끼리는 부딪힌다)
  idv_key_version   TEXT,
  birthdate_enc     TEXT,
  last_login_at     INTEGER,
  provider_token_enc TEXT,
  provider_token_key_version TEXT,
  -- 나가는 중(migration 0012 · 규칙 [R-ST-9]). 차 있으면 `suspended_at` 과 상관없이 나가는 중이고 되돌아오지 않는다.
  leaving_at        INTEGER,
  -- 운영자가 막은 때(migration 0013). 차 있으면 회원이 스스로 재개하지 못한다. `suspended_at` 도 함께 차 있다.
  blocked_at        INTEGER
);
-- 같은 제공자 계정이 두 번 가입되면 단어장이 갈라진다.
CREATE UNIQUE INDEX IF NOT EXISTS users_provider ON users(provider, provider_subject);
-- 같은 사람이 두 번 가입하는 것을 막는 자리(0008). 옛 행의 NULL 끼리는 안 부딪힌다.
CREATE UNIQUE INDEX IF NOT EXISTS users_idv ON users(idv_subject_hmac);

-- 세션. **원본 토큰을 저장하지 않는다** — DB 가 새도 남의 세션을 쓸 수 없어야 한다.
CREATE TABLE IF NOT EXISTS sessions (
  token_hash       TEXT PRIMARY KEY,            -- SHA-256(토큰). 원본은 브라우저에만
  user_id          TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  session_version  INTEGER NOT NULL,            -- 발급 당시 값. users 와 다르면 죽은 세션이다
  expires_at       INTEGER NOT NULL,
  revoked_at       INTEGER
);
CREATE INDEX IF NOT EXISTS sessions_user ON sessions(user_id);

-- 단어장. version 은 서버가 센다(P2-2 에서 KV 에 이미 넣은 것과 같은 규칙).
CREATE TABLE IF NOT EXISTS books (
  user_id     TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  words       TEXT NOT NULL DEFAULT '[]',       -- JSON 배열. 단어를 행으로 쪼개지 않는다 —
                                                -- 통째로 읽고 통째로 쓰는 게 전부라 조인할 일이 없다
  nickname    TEXT NOT NULL DEFAULT '',
  version     INTEGER NOT NULL DEFAULT 0,
  updated_at  INTEGER NOT NULL
);

-- 친구. **관계 하나에 행 하나.** 이게 이 이전의 전부다.
CREATE TABLE IF NOT EXISTS friendships (
  requester_id  TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  addressee_id  TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  -- 두 uid 를 **정렬해 이어 붙인 값**. 방향이 달라도 같은 쌍이면 같은 문자열이다.
  -- 앱이 계산해 넣는다(생성 컬럼이 아닌 이유: 0002 가 ALTER 로 더한 컬럼이라 상수 기본값만 됐다).
  -- NOT NULL 은 0003 이 테이블을 새로 만들어 붙였다 — **SQLite 의 UNIQUE 인덱스는 NULL 을
  -- 서로 다르게 보므로**, 비어 들어갈 수 있으면 아래 유니크가 중복 관계를 못 막는다.
  pair_key      TEXT NOT NULL,
  status        TEXT NOT NULL CHECK (status IN ('pending', 'accepted')),
  created_at    INTEGER NOT NULL,
  accepted_at   INTEGER,
  PRIMARY KEY (requester_id, addressee_id)
);
-- 받은 요청 목록을 뽑는 쪽. 없으면 목록 조회가 전체 스캔이 된다.
CREATE INDEX IF NOT EXISTS friendships_addressee ON friendships(addressee_id, status);
-- ⚠️ **관계는 두 사람당 하나다.** 전에는 이걸 애플리케이션이 SELECT 로 확인했는데,
--    A→B 와 B→A 가 **동시에** 오면 둘 다 "관계 없음"을 읽고 각자 INSERT 해서 행이 둘 생겼다
--    (PK 가 방향까지 포함해서 안 부딪힌다). 그러면 목록에 같은 사람이 두 번 나오고,
--    남은 「취소」를 누르면 DELETE 가 양방향이라 **이미 맺은 친구가 끊겼다.**
--    이제 그 경합은 UNIQUE 충돌이 되고, 충돌 자체가 "서로 보냈다"는 신호라
--    같은 문장의 ON CONFLICT 가 그 자리에서 accepted 로 만든다(worker/index.js 의 POST /friends).
CREATE UNIQUE INDEX IF NOT EXISTS friendships_pair ON friendships(pair_key);

-- 초대 코드.
-- ⚠️ 세션 토큰과 달리 **원문을 저장한다.** 처음엔 해시만 두려다 되돌렸다 — 사용자가 폰을 바꾸면
--    앱이 자기 초대 링크를 **다시 보여줘야 하는데**, 해시만 있으면 되살릴 수가 없다.
--    (되살리려면 코드를 uid 로부터 유도해야 하고, 그러면 STATE_KEY 를 바꾸는 순간 모두의 링크가
--     한꺼번에 죽는다 — 로그인 키와 초대 링크를 묶는 건 값보다 대가가 크다.)
--    감수하는 것: DB 가 새면 남의 초대 링크를 알 수 있다. 그 코드로 할 수 있는 일은
--    **친구 요청을 보내는 것**뿐이고 수락은 여전히 상대가 해야 한다 — 읽기 권한이 아니다.
CREATE TABLE IF NOT EXISTS invite_codes (
  code        TEXT PRIMARY KEY,
  user_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at  INTEGER NOT NULL,
  revoked_at  INTEGER                           -- 회전하면 여기에 시각을 적는다(행은 남긴다)
);
-- 지금 살아 있는 코드를 사람마다 하나 찾는 쪽.
CREATE INDEX IF NOT EXISTS invite_user ON invite_codes(user_id, revoked_at);
-- ⚠️ **살아 있는 코드는 사람당 하나다**(0004). 전에는 이걸 애플리케이션이 SELECT 로 확인했는데,
--    두 탭이 동시에 친구 화면을 열면 둘 다 "없다"를 읽고 각자 만들었다 — 나중 것이 앞 것을
--    폐기하므로 **먼저 응답을 받은 탭은 이미 죽은 코드를 손에 쥐고** 그 링크를 남에게 보냈다.
--    이제 그 경합은 UNIQUE 충돌이 되고, worker 는 그것을 "누가 이미 만들었다"로 읽어
--    이긴 쪽의 코드를 그대로 돌려준다(worker/index.js 의 myCode).
--    부분 인덱스인 이유: 폐기된 행은 여러 개일 수 있고, 제약은 살아 있는 것에만 걸린다.
CREATE UNIQUE INDEX IF NOT EXISTS invite_codes_active ON invite_codes(user_id) WHERE revoked_at IS NULL;

-- 레이트리밋 카운터(0003). 고정 창이고 창 하나에 행 하나다.
-- ⚠️ **원문 IP·uid 를 넣지 않는다.** 키는 **HMAC(RL_KEY, 용도|주체|창번호)** 다 — 남용을 세는
--    대가로 개인정보를 쌓지 않는다. 만료 행은 **정리 크론**(`worker/cleanup/`)이 지운다 —
--    2026-08-18 이전에는 「다음 로그인」에만 붙어 있어서 아무도 안 오면 영원히 남았다(위협 38).
--    ⚠️ 평문 SHA-256 이 아닌 이유: IPv4 는 경우의 수가 43억뿐이라 **전부 넣어 보면 풀린다**
--    (실측: /24 대역만 대입해 43회에 원본 IP 복원). 키를 모르면 넣어 볼 값 자체를 못 만든다.
--    0003 의 이 자리 주석은 **그때 사실**이라 SHA-256 이라 적혀 있다 — 적용된 이력은 고치지 않는다.
-- ⛔ **2026-08-20 부터 이 표는 쓰이지 않는다.** 남용 방지 카운터는 ledger D1 로 옮겼다
--    (`worker/ledger-schema.sql` · `migrations-ledger/0003` · 설계서 위협 49). 리미터는 임차증보다
--    **먼저** 돌아야 하는데, 그러면 그 쓰기가 임차증 밖이라 「주 D1 은 임차증 안에서만 만진다」에
--    예외가 생긴다 — 그 예외가 `drained:true` 뒤의 주 D1 쓰기를 만들었다.
--    표를 지우는 migration 은 **쓰지 않았다**: 파괴적 원격 작업은 별도 승인 대상이고,
--    안 쓰는 표는 해가 없다. 되돌릴 때도 코드만 되돌리면 된다.
CREATE TABLE IF NOT EXISTS rate_limits (
  bucket      TEXT PRIMARY KEY,
  n           INTEGER NOT NULL,
  expires_at  INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS rate_limits_expires ON rate_limits(expires_at);

-- ⚠️ entitlements 는 **만들지 않는다.** 지금 파는 물건이 없고(BETA_NO_WALL), 마스터는
--    MASTER_UIDS 시크릿이 정한다. 결제를 붙이는 날 그때의 요구에 맞춰 만든다 —
--    지금 만들면 쓰지도 않는 테이블을 마이그레이션이 계속 끌고 다닌다.

-- ── 4단계에서 더한 것 (0005) ─────────────────────────────────────────────

-- 가입할 때 무엇을 보여주고 무엇을 확인받았나. **행 하나 = 확인 하나.**
-- ⚠️ `privacy` 의 action 이 `accepted` 가 아니라 **`presented`** 다 — 처리 근거를
--    「개인정보 보호법」 제15조 제1항 제4호(계약의 이행)로 두기로 했으므로 동의를 받지 않는다.
--    받지 않은 동의를 받았다고 기록하면 그 기록 자체가 거짓이 된다.
-- ⚠️ CASCADE 다(프로젝트 결정 2026-08-18). 계정을 지우면 이 기록도 사라진다.
CREATE TABLE IF NOT EXISTS policy_events (
  id               INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id          TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind             TEXT NOT NULL,
  action           TEXT NOT NULL,
  document_version TEXT NOT NULL,   -- 그때 보여준 불변 파일 내용의 SHA-256. 서버 상수에서 꺼낸다
  occurred_at      INTEGER NOT NULL, -- [가입하기] 를 누른 순간 **서버가** 찍은 값
  recorded_at      INTEGER NOT NULL, -- 이 행이 실제로 들어간 순간
  CHECK (
    (kind = 'terms'   AND action = 'accepted') OR
    (kind = 'privacy' AND action = 'presented') OR
    (kind = 'age14'   AND action = 'attested')
  )
);
CREATE INDEX IF NOT EXISTS policy_events_user ON policy_events(user_id);
-- ⚠️ **UNIQUE 를 걸지 않는다.** (pv, occurred_at) 류의 전역 유니크를 걸면 같은 밀리초에 가입한
--    두 번째 사람이 막히고, 사용자당 kind 하나 유니크를 걸면 약관 재확인을 받는 날 막힌다.

-- 가입 state 1회 소비 표식. 저장하는 것은 `HMAC(TOMBSTONE_KEY, state 전체)` 하나뿐이다.
-- raw state·provider·subject·uid·IP 를 넣지 않는다. 단순 SHA-256 도 쓰지 않는다 —
-- 해시 함수는 공개라 state 를 관찰한 사람이 어느 행인지 그대로 지목할 수 있다.
-- ⚠️ 이 모양은 **공사 도구가 다시 짠 뒤**의 것이다(`scripts/rebuild.mjs` · 설계서 §9-2 ㄱ). 보통 공사
--    폴더에는 이 공사가 없다 — 자물쇠와 세대 확인 없이 돌면 안 되기 때문이다(계획서 §11 결정6-가).
CREATE TABLE IF NOT EXISTS consumed_signup_states (
  state_hash              TEXT PRIMARY KEY,
  kind                    TEXT NOT NULL DEFAULT 'legacy' CHECK (kind IN ('legacy', 'signup', 'resume', 'human')),
  key_version             INTEGER NOT NULL,
  idv_claimed_at          INTEGER,
  account_claimed_at      INTEGER,
  account_claim_nonce     TEXT,
  last_message_expires_at INTEGER,
  expires_at              INTEGER NOT NULL,
  CHECK ((account_claimed_at IS NULL) = (account_claim_nonce IS NULL)),
  CHECK (account_claimed_at IS NULL OR idv_claimed_at IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS consumed_signup_states_exp ON consumed_signup_states(expires_at);
-- 공사 도구의 일지 — 공사 이름 · 그 공사의 자물쇠 세대 · 시각(계획서 §11 결정6-가).
CREATE TABLE IF NOT EXISTS rebuild_history (
  name               TEXT PRIMARY KEY,
  barrier_generation INTEGER NOT NULL,
  applied_at         INTEGER NOT NULL
);

-- ── 주 D1 쓰기·읽기 fence (2026-08-25 · 원칙 1~9) ────────────────────────
-- **행 하나.** ledger 의 `maintenance.epoch` 을 이 DB 안으로 복제한 값이다.
--
-- 왜 필요한가: lease 는 「지금 몇 개가 도나」를 세는 장치일 뿐 **주 D1 의 쓰기를 막지 못했다.**
-- `FENCE`(ledger.js)는 ledger 쓰기에만 붙고, 주 D1 접근 중 lease 유효성을 다시 보는 자리는
-- 삭제 saga 하나뿐이었다. 그래서 유지보수로 전환한 뒤에도 아직 살아 있는 요청은 주 D1 에
-- 계속 쓸 수 있었고, 「그 요청은 이미 끝났다」의 근거가 **경과 시간밖에** 없었다.
--
-- ⚠️ **경과 시간은 근거가 못 된다**(2026-08-25 사용자 정정). Workers 의 CPU 제한과 HTTP 요청의
--    wall-clock 수명은 다른 것이고, 클라이언트 연결이 유지되는 동안 요청은 하드 제한 없이
--    살아 있을 수 있다. 그래서 방어는 **구조**여야 한다.
--
-- 어떻게 막나: 사용자 데이터를 만지는 모든 문장이 `AND EXISTS (SELECT 1 FROM write_fence
-- WHERE id = 1 AND epoch = ?)` 를 **같은 문장 안에** 들고 간다. 검사와 쓰기가 같은 DB 의 같은
-- 문장이라 그 사이에 창이 없다. 옛 epoch 을 든 요청은 0행을 쓴다.
--
-- ⚠️ **이 행을 바꾸는 자리는 `worker/ops.js` 의 `setFenceEpoch()` 하나뿐이다.** 일반 코드가
--    부를 수 있으면 그 자리가 곧 우회로다 — 아키텍처 검사가 예외를 그 함수 하나로 한정한다.
CREATE TABLE IF NOT EXISTS write_fence (
  id    INTEGER PRIMARY KEY CHECK (id = 1),
  epoch INTEGER NOT NULL
);
-- ⚠️ **초기값 1 은 `migrations/0006` 의 0 과 일부러 다르다.** 둘은 다른 상황을 만든다:
--    · 이 파일은 **갓 만든 데이터베이스**의 기준선이다. 같이 만들어지는 ledger 의
--      `maintenance.epoch` 도 1 이므로, 새 배포는 **구성상 이미 동기화**돼 있다.
--    · `migrations/0006` 은 **이미 돌고 있던 데이터베이스**에 얹힌다. 그쪽 ledger 의 epoch 은
--      그동안 전환한 횟수만큼 올라가 있어 1 이라는 보장이 없다 — 그래서 0 으로 넣어
--      **일부러 어긋나게** 두고, 운영자가 전환 프로토콜을 한 번 돌려 맞출 때까지 fail-closed 다.
--    두 값이 같아야 한다고 착각해 한쪽을 고치면, 고친 방향에 따라 새 배포가 통째로 막히거나
--    (0 으로 맞추면) 기존 배포가 검증 없이 열린다(1 로 맞추면). 다른 것이 맞다.
INSERT OR IGNORE INTO write_fence (id, epoch) VALUES (1, 1);

-- ── migration 0009 · 0011 (PWA-4 묶음 2) — 설명은 각 migration 파일에 있다 ──
CREATE TABLE IF NOT EXISTS app_handoff_tickets (
  ticket_hash     TEXT PRIMARY KEY,
  user_id         TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  verifier_hash   TEXT NOT NULL,
  session_version INTEGER NOT NULL,
  expires_at      INTEGER NOT NULL,
  consumed_at     INTEGER,
  consumed_by     TEXT          -- 찍은 **그 요청**의 표식. ⛔ 시각이 아니다(설계서 검토 73)
);
CREATE INDEX IF NOT EXISTS app_handoff_expires ON app_handoff_tickets(expires_at);

CREATE TABLE IF NOT EXISTS migration_fence (
  id         INTEGER PRIMARY KEY CHECK (id = 1),
  generation INTEGER NOT NULL
);
INSERT OR IGNORE INTO migration_fence (id, generation) VALUES (1, 0);
CREATE TRIGGER IF NOT EXISTS migration_fence_no_decrease BEFORE UPDATE OF generation ON migration_fence
  WHEN NEW.generation < OLD.generation
  BEGIN SELECT RAISE(ABORT, 'migration_fence.generation only increases'); END;
CREATE TRIGGER IF NOT EXISTS migration_fence_no_delete BEFORE DELETE ON migration_fence
  BEGIN SELECT RAISE(ABORT, 'migration_fence.generation only increases'); END;
CREATE TRIGGER IF NOT EXISTS migration_fence_no_reinsert BEFORE INSERT ON migration_fence
  WHEN EXISTS (SELECT 1 FROM migration_fence)
  BEGIN SELECT RAISE(IGNORE); END;

CREATE TABLE IF NOT EXISTS idv_reverify_attempts (
  user_id         TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  session_version INTEGER NOT NULL,
  purpose         TEXT NOT NULL,
  attempt_hash    TEXT NOT NULL UNIQUE,   -- 시도 번호의 요약. 옛 번호로 늦게 온 요청은 여기서 안 맞아 0행이다
  issued_at       INTEGER NOT NULL,
  expires_at      INTEGER NOT NULL,
  claimed_at      INTEGER,                -- 바깥을 부르기 전에 선점한 시각. 값이 있으면 소진된 것이다
  state           TEXT NOT NULL,
  PRIMARY KEY (user_id, session_version, purpose)
);
CREATE INDEX IF NOT EXISTS idv_reverify_expires ON idv_reverify_attempts(expires_at);
