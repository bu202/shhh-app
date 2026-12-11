-- 0011 — 다시 확인 시도 표 (2026-12-10 · PWA-4 묶음 2)
--
-- 원본: docs/PWA3_SHARED_API_DESIGN.md §9-2 ㄴ. 주 장부에 둔다 — 회원 표와 다른 장부에 두면
-- 회원 삭제와 세대 대조가 반쪽으로 갈린다.
-- ⚠️ 번호가 0010 을 건너뛴다 — 0010(가입 표식 표 다시 짜기)은 그 공사를 돌릴 실행 도구와 함께
--    뒤 묶음에서 만든다(docs/PWA4_IMPLEMENTATION_PLAN.md §6). 장부는 번호 순서대로 올릴 뿐이고
--    이 표는 users 만 참조하므로 0010 과 기대는 칸이 없다.
-- ⚠️ 상태(state)의 실제 이름 목록은 그 값을 쓰는 코드가 생길 때 정한다 — 여기서 허용 목록(CHECK)을
--    걸면 이름 하나 바꿀 때마다 표를 다시 짜야 한다(삭제 표식 장부 백업 표가 지금 그 처지다).
-- ⚠️ 재실행 가능해야 한다(IF NOT EXISTS).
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
