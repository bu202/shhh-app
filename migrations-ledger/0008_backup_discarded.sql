-- ledger 0008 — 백업 표에 상태 「버림」과 칸 둘을 더한다 (2026-12-13 · PWA-4 묶음 4-0)
--
-- 원본: docs/PWA3_SHARED_API_DESIGN.md §9-2 ㄹ.
--   · `barrier_generation` — 그 백업을 뜬 장벽의 세대. 장벽을 잡는 묶음이 미리 적는다(선등록 · 다음 묶음).
--   · `discarded_at` — 인계가 그 세대를 버린 시각.
--   · 상태 `discarded` — **인계만 들어갈 수 있고 정상 출구가 없다.** 되살리기는 버리지 않은 세대만 허용하므로
--     표식 청소를 막는 계산에서 빠진다(worker/ledger.js 의 `BACKUP_BLOCKS_SQL`).
-- ⚠️ 왜 표를 다시 짜나: 장부는 상태 허용 목록(CHECK)을 칸 더하기로 못 바꾼다. 설계 문장은 「칸 둘만 더한다」
--    지만 함께 요구하는 상태 이름이 옛 목록에 없다(docs/PWA4_IMPLEMENTATION_PLAN.md 근거 M8).
-- ⚠️ 버림 행에는 지운 시각(`deleted_at`)을 채우지 않는다 — 두 재대조는 그 칸이 빈 행만 다시 보고, 버림 행은
--    객체를 지운 뒤에도 **영구히 다시 본다**(늦게 올라온 객체가 있을 수 있다). 그래서 검사로 막는다.
-- ⚠️ 버림에서 나가는 고치기와 버림 행 지우기는 트리거로 거절한다 — 상태표(worker/ledger.js `BACKUP_NEXT`)가
--    코드의 원본이지만, 손으로 치는 명령은 그 표를 지나지 않는다.
-- ⚠️ 어느 상태에서 버림으로 **들어오는지**는 여기서 정하지 않는다 — 인계를 만드는 다음 묶음이 정한다.
-- ⛔ 재실행 불가: 두 번째 실행은 옛 칸만 옮겨 새 칸 값을 잃는다. 적용 여부는
--    `PRAGMA table_info(backups)` 에 `discarded_at` 이 있는지로 확인한다.
CREATE TABLE backups_new (
  backup_id        TEXT PRIMARY KEY,
  snapshot_at      INTEGER NOT NULL,
  created_at       INTEGER NOT NULL,
  main_db_hash     TEXT,
  ledger_db_hash   TEXT,
  object_key       TEXT,
  object_bytes     INTEGER,
  object_hash      TEXT,
  maintenance_epoch INTEGER,
  key_fingerprint  TEXT,
  verified_at      INTEGER,
  verify_version   TEXT,
  expires_expected_at INTEGER,
  deletion_checked_at INTEGER,
  deleted_at       INTEGER,
  barrier_generation INTEGER,
  discarded_at     INTEGER,
  status           TEXT NOT NULL
                   CHECK (status IN ('pending','uploading','uploaded','ready','deleted','aborted','failed','discarded')),
  last_error_code  TEXT,
  CHECK (status <> 'ready' OR (main_db_hash IS NOT NULL AND ledger_db_hash IS NOT NULL
                               AND object_key IS NOT NULL AND object_bytes IS NOT NULL
                               AND object_hash IS NOT NULL AND maintenance_epoch IS NOT NULL
                               AND key_fingerprint IS NOT NULL)),
  CHECK ((verified_at IS NULL) = (verify_version IS NULL)),
  CHECK (status <> 'deleted' OR deleted_at IS NOT NULL),
  CHECK (status <> 'discarded' OR (discarded_at IS NOT NULL AND deleted_at IS NULL))
);
INSERT INTO backups_new (backup_id, snapshot_at, created_at, main_db_hash, ledger_db_hash, object_key,
                         object_bytes, object_hash, maintenance_epoch, key_fingerprint, verified_at,
                         verify_version, expires_expected_at, deletion_checked_at, deleted_at,
                         status, last_error_code)
  SELECT backup_id, snapshot_at, created_at, main_db_hash, ledger_db_hash, object_key,
         object_bytes, object_hash, maintenance_epoch, key_fingerprint, verified_at,
         verify_version, expires_expected_at, deletion_checked_at, deleted_at,
         status, last_error_code
    FROM backups;
DROP TABLE backups;
ALTER TABLE backups_new RENAME TO backups;
CREATE INDEX IF NOT EXISTS backups_blocking ON backups(deleted_at, snapshot_at);
CREATE TRIGGER IF NOT EXISTS backups_discarded_terminal BEFORE UPDATE OF status ON backups
  WHEN OLD.status = 'discarded' AND NEW.status <> 'discarded'
  BEGIN SELECT RAISE(ABORT, 'backups.discarded is terminal'); END;
CREATE TRIGGER IF NOT EXISTS backups_discarded_no_delete BEFORE DELETE ON backups
  WHEN OLD.status = 'discarded'
  BEGIN SELECT RAISE(ABORT, 'backups.discarded rows are kept'); END;
