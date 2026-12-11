-- 0008 — 회원 표의 새 칸: 본인확인 요약 · 생년월일 · 마지막 방문 · 맡아 둔 제공자 열쇠 (2026-12-10 · PWA-4 묶음 2)
--
-- 원본은 docs/PWA3_SHARED_API_DESIGN.md §5-3 ㄱ 이다. 칸마다 「왜 이 모양인가」는 거기 있다.
-- 이 공사는 칸만 그린다 — 값을 넣는 코드는 뒤 묶음이다.
--
-- ⛔ 원문을 저장하지 않는다 — 본인확인 구분값은 열쇠 있는 요약, 생년월일과 제공자 열쇠는 암호화한 값만.
-- ⚠️ 옛 행은 전부 비어 있다(NULL). SQLite 의 유일 인덱스는 NULL 끼리는 안 부딪히므로 옛 행이 막지 않는다.
--    ⛔ 빈 문자열끼리는 부딪힌다 — 그래서 코드는 빈 문자열을 넣지 않는다(test-migrations 12-a).
-- ⚠️ 유일 인덱스는 겹치는 값이 하나라도 있으면 실패한다 — 중간에 끊긴 뒤 다시 돌 때는 겹침을 먼저 센다
--    (설계서 §9-0a 의 ⓑ·ⓒ). 처음 돌 때는 칸이 새로 생겨 겹칠 값이 없다.
-- ⚠️ 재실행 불가: ALTER TABLE ADD COLUMN 은 IF NOT EXISTS 를 못 쓴다(0007 과 같다) — 적용 여부는
--    PRAGMA table_info(users) 로 확인한다.
-- ⚠️ users 의 칸이라 CASCADE 규칙이 늘지 않는다 — 계정을 지우면 이 값도 행과 함께 사라진다.
ALTER TABLE users ADD COLUMN idv_subject_hmac TEXT;
ALTER TABLE users ADD COLUMN idv_key_version TEXT;
ALTER TABLE users ADD COLUMN birthdate_enc TEXT;
ALTER TABLE users ADD COLUMN last_login_at INTEGER;
ALTER TABLE users ADD COLUMN provider_token_enc TEXT;
ALTER TABLE users ADD COLUMN provider_token_key_version TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS users_idv ON users(idv_subject_hmac);
