-- 0009 — 앱 번호표 표 · 표 다시 짜기의 공사 세대 표 (2026-12-10 · PWA-4 묶음 2)
--
-- 원본: docs/PWA3_SHARED_API_DESIGN.md §5-3 ㄴ(번호표) · §9-2 ㄹ(공사 세대).
-- ⚠️ 재실행 가능해야 한다(IF NOT EXISTS · INSERT OR IGNORE).

-- 번호표 — 원문은 앱에만 있고 여기는 요약만 둔다(세션 표가 원본 토큰을 안 두는 것과 같은 이유).
-- 회원과 함께 지워지고(CASCADE), 발급 당시 세대를 실어 로그아웃 뒤의 번호표는 그 자리에서 죽는다.
-- 쓴 번호표는 지우지 않고 표시만 남긴다 — 지우면 「없던 번호표」와 「이미 쓴 번호표」가 구분되지 않는다.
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

-- 공사 세대 — 한 줄 · 늘기만 한다. 손님 쓰기 울타리(write_fence)와 뜻을 섞지 않는다.
-- 공사 장벽을 잡은 실행이 이 값을 그 장벽 세대로 맞추고, 표 다시 짜기 묶음의 첫 문장이 본다.
-- ⚠️ 처음 값 0 은 어떤 장벽 세대와도 안 맞는다(장벽 세대는 잡을 때마다 1 이상으로 오른다) —
--    맞추기 전에는 표 다시 짜기가 통과하지 못한다. schema.sql 도 0 이다(write_fence 와 달리 갈라질 이유가 없다).
-- 「늘기만」은 장부 자신이 지킨다 — 고정된 CHECK 로는 「전 값보다 작다」를 못 잰다.
--   · 줄이는 고치기 · 줄 지우기는 거절한다.
--   · 줄이 있는데 넣으면 조용히 버린다 — INSERT OR REPLACE 는 지우기 트리거를 안 부르고 줄을 갈아 끼워
--     세대를 되돌릴 수 있어서다. 이 파일을 다시 돌릴 때의 INSERT OR IGNORE 도 같은 길로 빠진다.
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
