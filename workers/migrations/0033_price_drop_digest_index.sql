-- Price-drop digest sweep index (workers parity with backend
-- price_drop_digest.py, PR #532). The hourly sweep reads the last
-- 24 hours of price_drop / price_alert notification rows
-- (kind IN (...) AND created_at >= ?, newest first, LIMIT 20000).
-- Existing indexes do not serve that predicate:
-- idx_notifications_cap is (user_id, category, created_at DESC)
-- from 0021. Without this index the sweep full-scans notifications
-- on every tick, which does not survive paid-plan scale.
-- Apply before/with the workers code that calls runPriceDropDigest;
-- the sweep itself fails soft (returns 0) on a partial deploy.
CREATE INDEX IF NOT EXISTS idx_notifications_kind_created
  ON notifications(kind, created_at DESC);
