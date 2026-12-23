-- 0012 — 나가는 중 (2026-12-23 · PWA-4 묶음 6)
--
-- 원본: docs/PWA3_SHARED_API_DESIGN.md 규칙 [R-ST-9] · [R-DEL-5] · §12-2 ㄱ 「시작 순서」 2.
-- 자리는 셋이다: 둘 다 비었으면 정상 · `suspended_at` 만 차면 정지 · `leaving_at` 이 차면 나가는 중.
-- ⚠️ 자리 이름을 담는 칸을 새로 두지 않는다 — 이미 있는 `suspended_at` 과 값이 어긋날 수 있다.
--    나가는 중으로 옮기는 문장이 `suspended_at` 을 함께 비운다.
-- ⛔ `leaving_at` 을 비우는 문장은 없다(나가는 중 → 정상의 화살표가 없다 · 시험 142a 가 소스에서 센다).
-- ⚠️ 한 번만 적용한다 — `PRAGMA table_info(users)` 에 `leaving_at` 이 있으면 이미 됐다.
ALTER TABLE users ADD COLUMN leaving_at INTEGER;
