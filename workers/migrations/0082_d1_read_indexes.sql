-- 0082: covering indexes for the two taxonomy_options read shapes
-- that exhausted the D1 free-tier daily row-read budget
-- (5M rows/day, error 7500) on 2027-01-01.
--
-- Measured on the 0080 seed (20,148 option rows; 19,911 universal
-- '*', 237 country overrides) with EXPLAIN QUERY PLAN:
--
-- 1. loadDbOptionMap (GET /api/meta/categories, full view):
--      WHERE country_code IN (?, '*')
--        AND kind IN ('select','multi','year','manual')
--    Neither 0080 index carries `kind`, so the planner ranges over
--    idx_taxonomy_options_category by country_code alone: it scans
--    all ~20,004 index entries for ('*', country) and table-looks-up
--    rows to test `kind`, returning only 2,266. One uncached
--    meta/categories call therefore cost ~20k rows read; ~250 such
--    origin hits exhaust the whole free day. The index below ranges
--    by (country_code, kind) and covers every selected column, so
--    the same call reads ~2,266 index rows and no table rows.
--
-- 2. catalogFromDb (GET /api/meta/catalog/*, car/phone model, trim
--    and variant pickers): with the parent_value predicate now in
--    SQL, idx_taxonomy_options_lookup still ranges by
--    (country_code, set_key) and scans the whole set
--    (cars.model 1,654 / cars.trim 3,006 / phones.storage 5,526 /
--    phones.color 5,829 entries) filtering parent_value, which sits
--    behind subcategory_key in that index. The index below ranges
--    by (country_code, set_key, parent_value) and covers every
--    selected column, so a picker click reads only its own rows
--    (e.g. Toyota models 135, one phone's storage+color ~10).
--
-- Both indexes are read-only accelerators: no data changes, safe to
-- apply before or after the code slice, idempotent via IF NOT
-- EXISTS. Taxonomy writes are seed/admin edits (rare), so the extra
-- index maintenance is negligible against the read saving. Apply
-- to staging first, then production, like every migration; verify
-- with `wrangler d1 migrations list` before applying (the applied
-- set is a live fact, never assumed from this file). Note: index
-- creation itself scans taxonomy_options once per database
-- (~20k rows read), so do not apply it while the daily budget is
-- already exhausted -- wait for the UTC-midnight reset.

CREATE INDEX IF NOT EXISTS idx_taxonomy_options_kind_cover
  ON taxonomy_options(country_code, kind, set_key, subcategory_key,
    parent_value, sort_order, value_key, label_ar, label_en,
    labels_json, is_active);

CREATE INDEX IF NOT EXISTS idx_taxonomy_options_catalog_cover
  ON taxonomy_options(country_code, set_key, parent_value,
    subcategory_key, sort_order, value_key, label_ar, label_en,
    labels_json, is_active);

-- Minute-cron sweep indexes (same audit): the '* * * * *' tick runs
-- these four due-row probes 1,440 times a day. None had a leading
-- status/state index, so each probe scans its whole table every
-- minute -- harmless while the tables are near-empty, fatal once
-- notification_deliveries (180-day retention) or calls grow: a
-- 100k-row table would burn ~144M rows/day on one probe. With
-- these indexes each probe ranges only over due rows.
--   sweepMissedCalls:      calls WHERE state='ringing'
--                            AND created_at <= ? ORDER BY created_at
--   sweepEndedAuctions:    auctions WHERE status='live'
--                            AND ends_at <= ? ORDER BY ends_at
--                            (existing index leads with country_code)
--   flushDeferredPushes:   notification_deliveries
--                            WHERE channel='push'
--                            AND status='deferred_quiet'
--                            ORDER BY created_at
--   processBroadcastJobs:  notification_broadcast_jobs
--                            WHERE status='pending' OR (status='running'
--                            AND claimed_at < ?) ORDER BY created_at, id
--                            (queue variant also filters country_code)
CREATE INDEX IF NOT EXISTS idx_calls_state_created
  ON calls(state, created_at);
CREATE INDEX IF NOT EXISTS idx_auctions_status_ends
  ON auctions(status, ends_at);
CREATE INDEX IF NOT EXISTS idx_notif_deliv_channel_status_created
  ON notification_deliveries(channel, status, created_at);
CREATE INDEX IF NOT EXISTS idx_broadcast_jobs_status_created
  ON notification_broadcast_jobs(status, created_at, id);
CREATE INDEX IF NOT EXISTS idx_broadcast_jobs_country_status_created
  ON notification_broadcast_jobs(country_code, status, created_at, id);
