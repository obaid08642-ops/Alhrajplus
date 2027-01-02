-- 0085: D1 read/write budget, second pass (2027-01-02 quota audit;
-- free plan: 5M rows read/day + 100k rows written/day, account-wide).
-- File only until the owner applies it (staging first, then
-- production, after the daily budget reset; verify with
-- `wrangler d1 migrations list` before applying). Every statement is
-- idempotent (IF EXISTS / IF NOT EXISTS).
--
-- 1. listings_fts_kw is write-only: migration 0034 mirrored
--    listings.search_blob into its own FTS5 table "so search joins
--    listings_fts_kw", but no reader ever landed -- grep over
--    workers/src (2027-01-02) finds zero references to
--    listings_fts_kw outside the three 0034 triggers, and search
--    joins listings_fts (title/desc/meta, rebuilt by 0059) only.
--    Every listing insert and every search_blob update therefore
--    pays an FTS5 write (content + index shadow rows) for a table
--    nothing queries. The search_blob column itself stays (the
--    duplicate-detection reader in listings-routes uses it).
--    Dropping the triggers first, then the virtual table.
DROP TRIGGER IF EXISTS trg_listings_ftskw_insert;
DROP TRIGGER IF EXISTS trg_listings_ftskw_update;
DROP TRIGGER IF EXISTS trg_listings_ftskw_delete;
DROP TABLE IF EXISTS listings_fts_kw;
--
-- 2. Provably redundant indexes (each maintained index entry is a
--    billed row written on every insert of its table):
--    a. idx_messages_country (country_code, created_at DESC) is
--       served by idx_messages_country_created (country_code,
--       created_at ASC, id ASC): every country/created query in
--       src is a range COUNT (admin metrics), which ranges the
--       same entries either direction; no query orders messages
--       by country+created_at (chat orders by conversation+seq).
--    b. idx_notifications_kind_created (kind, created_at DESC):
--       no kind-first query exists -- kind lookups are always
--       country+kind (idx_notifications_country) or user+kind
--       (idx_notifications_user / _inbox prefix). Notifications
--       are among the hottest inserts (one per chat message).
--    c. idx_listings_map_country_coords (country_code, lat, lng)
--       WHERE lat/lng NOT NULL AND deleted_at IS NULL: the only
--       listings geo query (discovery map) always carries the
--       public predicate (status='active' AND deleted_at IS NULL
--       AND lat/lng NOT NULL), which idx_listings_public_geo --
--       same columns, stricter partial predicate -- serves with
--       a smaller index. No non-active geo query exists in src.
DROP INDEX IF EXISTS idx_messages_country;
DROP INDEX IF EXISTS idx_notifications_kind_created;
DROP INDEX IF EXISTS idx_listings_map_country_coords;
--
-- 3. Partial indexes for the hourly boost-marker clear. The old
--    predicate (showcase_until IS NOT NULL OR boosted_until ...
--    OR boost_rank ...) full-scanned listings every hour in both
--    cleanupDb and the phase5 cron (EXPLAIN QUERY PLAN: SCAN
--    listings). The rewritten sweep probes three partial indexes
--    whose row sets are only the currently-boosted listings:
--    showcase/boosted below, plus the existing
--    idx_listings_boost_rank_expiry (boosted_until WHERE
--    boost_rank = 1). Write cost lands only on boosted rows.
CREATE INDEX IF NOT EXISTS idx_listings_showcase_until
  ON listings(showcase_until) WHERE showcase_until IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_listings_boosted_until
  ON listings(boosted_until) WHERE boosted_until IS NOT NULL;
--
-- 4. Hourly retention cleanup probes (cleanupDb): four statements
--    still full-scanned their table every hour even when nothing
--    was due (EXPLAIN QUERY PLAN 2027-01-02: otp_challenges,
--    sessions, auth_tokens, telegram_login_nonces -- the other
--    25 cleanup statements already range an index, see 0083).
--    sessions is the expensive one: it grows with every login, so
--    the hourly scan read every live session row. Partial
--    predicates keep revoked/consumed entries out of the insert
--    path (those columns are NULL at insert).
CREATE INDEX IF NOT EXISTS idx_otp_challenges_expires
  ON otp_challenges(expires_at);
CREATE INDEX IF NOT EXISTS idx_sessions_expires
  ON sessions(expires_at);
CREATE INDEX IF NOT EXISTS idx_sessions_revoked
  ON sessions(revoked_at) WHERE revoked_at IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_auth_tokens_expires
  ON auth_tokens(expires_at);
CREATE INDEX IF NOT EXISTS idx_auth_tokens_consumed
  ON auth_tokens(consumed_at) WHERE consumed_at IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_telegram_nonces_expires
  ON telegram_login_nonces(expires_at);
