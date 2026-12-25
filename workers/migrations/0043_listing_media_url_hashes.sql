-- Listing media URL hashes (matrix 2026-12-26 watch-0057):
-- backend media_hashes.url_hash store (trust_core
-- url_fingerprint: SHA-256 of the normalized image URL).
-- Written at direct create from body.images (first 10,
-- backend _MEDIA_HASH_MAX_IMAGES) so a later draft naming
-- the same external/gone-row/thumb URL can observe an exact
-- duplicate/reuse true per-signal. No match stays
-- unobserved, never a fabricated false. Draft-publish/edit
-- population and dHash remain documented gaps. Apply
-- before/with deploy; the write/read paths fail open on a
-- pre-0043 D1. Admin/risk only: never selected publicly.
CREATE TABLE IF NOT EXISTS listing_media_url_hashes (
  country_code TEXT NOT NULL,
  url_hash TEXT NOT NULL
    CHECK (length(url_hash) = 64 AND
           url_hash NOT GLOB '*[^0-9a-f]*'),
  listing_id TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (listing_id, url_hash)
);
CREATE INDEX IF NOT EXISTS idx_listing_url_hash
  ON listing_media_url_hashes(country_code, url_hash);
