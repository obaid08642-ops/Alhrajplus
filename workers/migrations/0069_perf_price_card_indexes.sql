-- Perf audit 2026-12-30 (slice/imp-perf-backend): expression indexes
-- for the two price sorts + a covering index for card media.
--
-- Browse price_asc orders by COALESCE(price_minor, 9007199254740991)
-- and price_desc by COALESCE(price_minor, -1) (NULL prices last in
-- both directions). The existing idx_listings_public_price indexes
-- the bare column, so SQLite cannot use it for the COALESCE
-- expression ordering and temp-b-tree sorts every active listing in
-- the country. Measured locally (synthetic 100k active listings,
-- one country, LIMIT 25): price_asc 143ms -> 0.02ms, price_desc
-- 345ms -> 0.03ms, identical first page. Expression text must match
-- listings-routes.ts primaryExpr exactly or the planner ignores it.
-- Partial predicate mirrors PUBLIC_PREDICATE's indexable half
-- (status/deleted); expires_at stays a residual filter, as with
-- idx_listings_public_price (0027).
CREATE INDEX IF NOT EXISTS idx_listings_public_price_asc_expr
  ON listings(country_code,
    (COALESCE(price_minor, 9007199254740991)) ASC, sort_at DESC, id DESC)
  WHERE status = 'active' AND deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_listings_public_price_desc_expr
  ON listings(country_code,
    (COALESCE(price_minor, -1)) DESC, sort_at DESC, id DESC)
  WHERE status = 'active' AND deleted_at IS NULL;

-- attachFullCards media batch (now also on browse/search): country +
-- listing IN (...) + kind/status, ordered by listing/sort/created.
-- Existing media indexes key listing_id first without country/kind/
-- status together, leaving a temp b-tree for the ORDER BY tail.
-- Measured locally (synthetic 200k media rows, 24-listing page):
-- 0.41ms -> 0.24ms and the temp b-tree disappears.
CREATE INDEX IF NOT EXISTS idx_media_card_batch
  ON media_assets(country_code, listing_id, kind, status,
    sort_order ASC, created_at ASC)
  WHERE deleted_at IS NULL;
