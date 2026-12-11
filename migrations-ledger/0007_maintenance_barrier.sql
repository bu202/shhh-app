-- ledger 0007 — 유지보수 표의 장벽 칸 (2026-12-10 · PWA-4 묶음 2)
--
-- 원본: docs/PWA3_SHARED_API_DESIGN.md §9-2 ㄹ.
--   · 장벽의 종류 · 주인 · 만료 시각 — 셋이 모두 비거나 모두 차 있다.
--   · 장벽 세대 — 늘기만 하고 장벽을 푼 뒤에도 남는다.
-- ⚠️ 장벽 종류(barrier_kind)의 실제 이름 목록은 그 값을 쓰는 코드가 생길 때 정한다 — 허용 목록을 여기
--    걸면 이름 하나 바꿀 때마다 유지보수 표를 다시 짜야 한다.
-- ⚠️ 세 칸을 함께 보는 검사는 마지막 칸을 더할 때 붙인다 — 칸을 더하는 문장의 검사도 장부가 지킨다
--    (docs/PWA4_IMPLEMENTATION_PLAN.md 근거 M9).
-- ⚠️ 「늘기만」은 셋으로 지킨다 — 줄이는 고치기를 거절하고 · 줄 지우기를 거절하고 · 줄이 있는데 넣으면
--    조용히 버린다(INSERT OR REPLACE 로 갈아 끼워 되돌리는 길을 막는다). 줄을 지웠다 다시 넣으면 세대가 0 으로
--    돌아가므로 지우기도 막는다(2026-12-10 Codex 검토 · 재현으로 확인). 줄이 없는 상태는 코드가 「모름 → 닫힘」으로
--    읽지만, 그것은 접근을 막을 뿐 세대를 지키지 않는다.
-- ⚠️ 재실행 불가: ALTER TABLE ADD COLUMN 은 IF NOT EXISTS 를 못 쓴다 — 적용 여부는
--    PRAGMA table_info(maintenance) 로 확인한다.
ALTER TABLE maintenance ADD COLUMN barrier_kind TEXT;
ALTER TABLE maintenance ADD COLUMN barrier_owner TEXT;
ALTER TABLE maintenance ADD COLUMN barrier_expires_at INTEGER
  CHECK ((barrier_kind IS NULL) = (barrier_owner IS NULL) AND (barrier_kind IS NULL) = (barrier_expires_at IS NULL));
ALTER TABLE maintenance ADD COLUMN barrier_generation INTEGER NOT NULL DEFAULT 0;
CREATE TRIGGER IF NOT EXISTS maintenance_barrier_generation_no_decrease
  BEFORE UPDATE OF barrier_generation ON maintenance
  WHEN NEW.barrier_generation < OLD.barrier_generation
  BEGIN SELECT RAISE(ABORT, 'maintenance.barrier_generation only increases'); END;
CREATE TRIGGER IF NOT EXISTS maintenance_no_delete BEFORE DELETE ON maintenance
  BEGIN SELECT RAISE(ABORT, 'maintenance.barrier_generation only increases'); END;
CREATE TRIGGER IF NOT EXISTS maintenance_no_reinsert BEFORE INSERT ON maintenance
  WHEN EXISTS (SELECT 1 FROM maintenance)
  BEGIN SELECT RAISE(IGNORE); END;
