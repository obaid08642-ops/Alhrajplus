-- Retention completeness round 3 (2026-12-29): created_at indexes for
-- the append-only ledgers/caches the hourly cron now ages out in
-- cleanupDb (workers/src/index.ts), so each bounded DELETE batch is an
-- index range scan instead of a full table scan at market scale.
-- Same pattern as idx_search_events_created. Index-only migration:
-- no table rebuild, no data change, safe on every country DB.
CREATE INDEX IF NOT EXISTS idx_contact_reveals_created
  ON listing_contact_reveals(created_at);
CREATE INDEX IF NOT EXISTS idx_share_opens_opened
  ON share_opens(opened_at);
CREATE INDEX IF NOT EXISTS idx_seller_events_created
  ON seller_events(created_at);
CREATE INDEX IF NOT EXISTS idx_ai_usage_created
  ON ai_usage_events(created_at);
CREATE INDEX IF NOT EXISTS idx_translation_cache_created
  ON translation_cache(created_at);
CREATE INDEX IF NOT EXISTS idx_haggle_events_created
  ON haggle_events(created_at);
CREATE INDEX IF NOT EXISTS idx_possession_challenges_created
  ON possession_challenges(created_at);
