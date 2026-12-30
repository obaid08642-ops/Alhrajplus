-- Alhrajplus D1 migration 0064: S19 Reels + discovery map.
--
-- 1) Reel view counting with same-day dedupe. A view is recorded once
--    per (listing, viewer_key_hash, UTC day); viewer_key_hash is a
--    salted SHA-256 of the account id (signed-in) or of a client-held
--    anonymous device id, never a raw IP/device identifier. The
--    denormalized listings.reel_view_count is incremented only when a
--    new reel_views row lands, so the feed can show the count without
--    a per-row aggregate. Apply BEFORE deploying S19 code: the feed
--    and view endpoint read/write these columns.
ALTER TABLE listings ADD COLUMN reel_view_count INTEGER NOT NULL DEFAULT 0
  CHECK (reel_view_count >= 0);

CREATE TABLE reel_views (
  id              TEXT PRIMARY KEY,
  listing_id      TEXT NOT NULL REFERENCES listings(id),
  media_id        TEXT,
  country_code    TEXT NOT NULL,
  viewer_id       TEXT,
  viewer_key_hash TEXT NOT NULL CHECK (length(viewer_key_hash) = 64),
  view_day        TEXT NOT NULL CHECK (length(view_day) = 10),
  viewed_at       INTEGER NOT NULL,
  UNIQUE (listing_id, viewer_key_hash, view_day)
);
CREATE INDEX idx_reel_views_listing
  ON reel_views(listing_id, viewed_at DESC);
CREATE INDEX idx_reel_views_country_day
  ON reel_views(country_code, view_day);

-- 2) Discovery-map support: viewport (bounds) and near-me (radius)
--    queries filter active listings by coordinates inside one
--    country; category/city filters ride the same predicate. The
--    partial index keeps only mappable rows.
CREATE INDEX idx_listings_map_country_coords
  ON listings(country_code, lat, lng)
  WHERE lat IS NOT NULL AND lng IS NOT NULL AND deleted_at IS NULL;
CREATE INDEX idx_listings_map_country_category
  ON listings(country_code, category_id, sort_at DESC)
  WHERE lat IS NOT NULL AND lng IS NOT NULL AND deleted_at IS NULL;
