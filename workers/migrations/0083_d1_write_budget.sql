-- 0083: D1 write/read budget (2027-01-01 free-tier exhaustion:
-- 5M rows read/day + 100k rows written/day).
--
-- 1. listing_impression_daily: browse impressions were one INSERT
--    per served listing per viewer (24-60 rows written per browse
--    page). The Worker now buffers deduped (viewer, listing, UTC
--    day) sightings in-isolate and flushes ONE upsert per
--    (listing, day) here; analytics readers sum this counter with
--    the legacy listing_impressions rows. Dedupe is per-isolate
--    (a viewer served by two isolates counts twice) -- documented
--    in listings-routes flushImpressionBuffer.
CREATE TABLE IF NOT EXISTS listing_impression_daily (
  country_code TEXT NOT NULL,
  listing_id TEXT NOT NULL,
  seller_id TEXT NOT NULL,
  day TEXT NOT NULL,
  impressions INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (country_code, listing_id, day)
);
CREATE INDEX IF NOT EXISTS idx_impression_daily_seller_day
  ON listing_impression_daily(country_code, seller_id, day);
CREATE INDEX IF NOT EXISTS idx_impression_daily_day
  ON listing_impression_daily(day);

-- 2. Multi-location place resolution point queries
--    (GET /api/search/multi-location): candidates by id/slug/
--    name_ar/lower(name_en) inside one country. Without these the
--    OR probe scans the country's location index entries
--    (10,892 locations across 7 countries; EG alone ~7,186).
CREATE INDEX IF NOT EXISTS idx_locations_country_slug
  ON locations(country_code, slug);
CREATE INDEX IF NOT EXISTS idx_locations_country_name_ar
  ON locations(country_code, name_ar);
CREATE INDEX IF NOT EXISTS idx_locations_country_name_en_lower
  ON locations(country_code, lower(name_en));

-- 3. Hourly retention cleanup (index.ts runRetentionCleanup): each
--    statement deletes WHERE <time column> < ? LIMIT n in a loop.
--    These 8 tables had no index leading with that column (only
--    country/user-leading composites), so every hourly pass scanned
--    the whole table even when nothing was due. Columns verified
--    against the cleanup SQL and their creating migrations.
CREATE INDEX IF NOT EXISTS idx_push_sub_revoked
  ON push_subscriptions(revoked_at) WHERE revoked_at IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_notif_deliv_created
  ON notification_deliveries(created_at);
CREATE INDEX IF NOT EXISTS idx_analytics_events_created
  ON analytics_events(created_at);
CREATE INDEX IF NOT EXISTS idx_visitor_events_created
  ON phase5_visitor_events(created_at);
CREATE INDEX IF NOT EXISTS idx_ad_events_created
  ON ad_events(created_at);
CREATE INDEX IF NOT EXISTS idx_referral_opens_created
  ON referral_opens(created_at);
CREATE INDEX IF NOT EXISTS idx_indexnow_status_submitted
  ON indexnow_submissions(status, submitted_at, created_at);
CREATE INDEX IF NOT EXISTS idx_listing_impressions_created
  ON listing_impressions(created_at);

-- Apply to staging first, then production, like every migration;
-- verify with `wrangler d1 migrations list` before applying (the
-- applied set is a live fact, never assumed from this file).
-- Index creation scans each table once: do not apply while the
-- daily D1 budget is already exhausted.
