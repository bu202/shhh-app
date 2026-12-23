-- ledger 0009 — 탈퇴 일감 (2026-12-23 · PWA-4 묶음 6)
--
-- 원본: docs/PWA3_SHARED_API_DESIGN.md 규칙 [R-DEL-2] · [R-DEL-3] · [R-DEL-4] · §12-2 ㄱ · §25-2.
-- 비유: 문을 닫는 **작업표**다. 어디까지 했는지를 적어 두어야 도중에 끊긴 탈퇴를 이어 끝낸다.
-- ⚠️ 이 장부는 회원 번호의 원문을 두지 않는데 이 표만 예외다 — 이어 하려면 회원 행을 찾아야 한다.
--    그래서 **살아 있는 동안에만** 두고, 완료하는 같은 문장에서 비운다(아래 CHECK 가 강제한다).
-- ⚠️ 재실행 가능해야 한다(IF NOT EXISTS).
CREATE TABLE IF NOT EXISTS deletion_jobs (
  job_id        TEXT PRIMARY KEY,
  user_id       TEXT,
  state         TEXT NOT NULL CHECK (state IN ('waiting', 'half', 'done')),
  -- 바깥 끊기의 결과. 비어 있음 = 한 번도 안 불렀다 · calling = 부르는 중(닿았는지 모른다).
  unlink_result TEXT CHECK (unlink_result IN ('calling', 'unlinked', 'not_unlinked', 'unknown', 'not_called')),
  owner         TEXT NOT NULL,
  owner_until   INTEGER NOT NULL,
  generation    INTEGER NOT NULL DEFAULT 0,
  -- **이 일감의** 연속 실패 수. 정리 회차 전체의 `cleanup_runs.fail_streak` 과 다른 계기판이다.
  fail_streak   INTEGER NOT NULL DEFAULT 0,
  created_at    INTEGER NOT NULL,
  updated_at    INTEGER NOT NULL,
  done_at       INTEGER,
  CHECK ((state = 'done') = (user_id IS NULL)),
  CHECK ((state = 'done') = (done_at IS NOT NULL)),
  -- 결과가 비었거나 부르는 중인 채로 반쯤이 되지 않는다.
  CHECK (state <> 'half' OR (unlink_result IS NOT NULL AND unlink_result <> 'calling'))
);
-- 한 계정에 살아 있는 일감은 하나뿐이다.
CREATE UNIQUE INDEX IF NOT EXISTS deletion_jobs_live ON deletion_jobs(user_id) WHERE state <> 'done';
CREATE INDEX IF NOT EXISTS deletion_jobs_owner ON deletion_jobs(state, owner_until);
