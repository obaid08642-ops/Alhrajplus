-- Chat privacy legacy parity (matrix 2026-12-25): FastAPI
-- {last_seen, online, read_receipts, typing} needs online/typing
-- persistence; defaults match legacy DEFAULT_PRIVACY (true).
ALTER TABLE users ADD COLUMN online_visible INTEGER NOT NULL DEFAULT 1
  CHECK (online_visible IN (0, 1));
ALTER TABLE users ADD COLUMN typing_visible INTEGER NOT NULL DEFAULT 1
  CHECK (typing_visible IN (0, 1));
