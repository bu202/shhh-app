-- 0013 — 운영자가 막은 회원 (2026-12-26 · APP-4 관리자 웹)
--
-- 원본: docs/PWA3_SHARED_API_DESIGN.md §4-13 「관리자 조치 셋의 규칙」 · 2026-12-26 사용자 결정(운영자만 푸는 자물쇠를 따로 둔다).
-- 막을 때 `suspended_at` 도 함께 채운다 — 정지를 보는 자리가 모두 그대로 막는다. 이 칸은 **푸는 길**만 가른다.
-- ⚠️ 한 번만 적용한다 — `PRAGMA table_info(users)` 에 `blocked_at` 이 있으면 이미 됐다.
ALTER TABLE users ADD COLUMN blocked_at INTEGER;
