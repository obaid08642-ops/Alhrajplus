-- 0084: drop provably redundant indexes (D1 write budget).
--
-- D1 bills rows written per index entry maintained, and the schema
-- carries ~388 indexes (50 on listings alone), so every listing /
-- follow / alert insert pays for each one. The four below add no
-- read capability at all, verified against their creating
-- migrations (columns, order, direction and partial predicate):
--
-- 1. idx_listings_trending (0010) is byte-identical to
--    idx_listings_recommended_country (0007):
--    (country_code, view_count DESC, created_at DESC, id DESC)
--    WHERE status = 'active' AND deleted_at IS NULL.
--    The planner can use the twin for every trending/recommended
--    query shape; keeping both only doubles the index maintenance
--    on every view_count update (the hottest listing write).
--
-- 2-4. Strict-prefix indexes whose longer twin serves every seek
--    the short one can (same table, no partial predicate):
--    idx_follows_target (target_type, target_id, country_code)
--      < idx_follows_target_country_time (..., created_at DESC)
--    idx_price_alerts_listing (listing_id, country_code)
--      < idx_price_alerts_listing_target (..., triggered_at)
--    idx_watches_listing (listing_id, country_code)
--      < idx_watches_listing_target (..., triggered_at)
--
-- No data changes. Apply to staging first, then production, after
-- 0082/0083 and after the daily D1 budget reset (index drops are
-- cheap, but never migrate into an exhausted budget); verify with
-- `wrangler d1 migrations list` before applying. IF EXISTS keeps
-- the file idempotent on a database where an index was already
-- dropped by hand.

DROP INDEX IF EXISTS idx_listings_trending;
DROP INDEX IF EXISTS idx_follows_target;
DROP INDEX IF EXISTS idx_price_alerts_listing;
DROP INDEX IF EXISTS idx_watches_listing;
