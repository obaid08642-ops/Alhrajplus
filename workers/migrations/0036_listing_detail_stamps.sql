-- Listing-detail legacy stamps (matrix 2026-12-25): backend
-- renew_count (create 0, $inc on renew) and price_updated_at
-- (create stamp, re-stamped on a real price change) had no D1
-- columns, so the detail payload could not carry them honestly.
-- Existing rows: renew_count 0 means "no renewals recorded since
-- this column landed" (past renewals were never counted);
-- price_updated_at stays NULL until the next price change --
-- created_at is NOT backfilled, that would invent a price-change
-- time the row never recorded.
ALTER TABLE listings ADD COLUMN renew_count INTEGER NOT NULL DEFAULT 0
  CHECK (renew_count >= 0);
ALTER TABLE listings ADD COLUMN price_updated_at INTEGER;
