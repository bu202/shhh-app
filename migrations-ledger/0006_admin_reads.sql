-- ledger 0006 — 관리자 열람 대장 (2026-12-10 · PWA-4 묶음 2)
--
-- 원본: docs/PWA3_SHARED_API_DESIGN.md §5-3 ㄹ · 칸의 원본은 같은 문서 §4-13 표다.
-- ⛔ 회원 표 밖(이 삭제 표식 장부)에 둔다 — 회원을 지우면 함께 사라지는 자리에 두면 지워진 뒤에
--    「누가 봤었나」를 물을 수 없다. 그래서 무엇도 참조하지 않는다.
-- ⛔ subject_ref 는 열람 때부터 되돌릴 수 없는 값이다 — 탈퇴는 이 칸을 안 바꾼다.
-- access_from 은 접속 주소 원문이다(2026-12-26 사용자 결정). 적는 코드는 worker/admin/record.js 하나다.
-- ⚠️ 재실행 가능해야 한다(IF NOT EXISTS).
CREATE TABLE IF NOT EXISTS admin_reads (
  id          TEXT PRIMARY KEY,
  admin_name  TEXT NOT NULL,
  subject_ref TEXT NOT NULL,
  access_from TEXT NOT NULL,
  action      TEXT NOT NULL,
  key_check   TEXT NOT NULL,
  reason      TEXT NOT NULL,
  read_at     INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS admin_reads_at ON admin_reads(read_at);
