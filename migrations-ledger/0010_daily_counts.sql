-- ledger 0010 — 날마다의 횟수 (2026-12-26 · APP-4 관리자 웹)
--
-- 원본: docs/ROADMAP.md §2 「관리자 웹」의 탭 표(본인확인 · 로그인 제공자) · 설계서 `PWA3-11`(이유별 횟수만, 누구인지는 안 남긴다).
-- ⛔ 회원 번호 · 접속 위치 · 그 요약을 담는 칸을 더하지 않는다 — 숫자를 사람과 잇는 순간 그 결정이 깨진다.
-- ⚠️ 재실행 가능해야 한다(IF NOT EXISTS).
CREATE TABLE IF NOT EXISTS daily_counts (
  day     TEXT NOT NULL,      -- 한국 날짜 YYYY-MM-DD
  scope   TEXT NOT NULL,      -- idv · login/<제공자> · signup/<제공자> · error
  outcome TEXT NOT NULL,      -- 결과 이름
  n       INTEGER NOT NULL,
  PRIMARY KEY (day, scope, outcome)
) WITHOUT ROWID;
