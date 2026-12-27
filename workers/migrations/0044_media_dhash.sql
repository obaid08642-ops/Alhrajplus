-- Media perceptual dHash (2026-12-27): near-duplicate half of
-- backend trust_core duplicate-photo law (resized/recompressed
-- copies of another seller's photo). Workers cannot decode
-- JPEG/PNG/WebP natively, so the 64-bit dHash (9x8 grayscale,
-- 16 lowercase hex) is computed on-device where the photo is
-- already decoded for compression (web canvas) and sent with
-- upload-complete; the server validates shape + degeneracy
-- (near-uniform hashes carry no identity, backend _degenerate)
-- before storing. NULL = unobserved (old clients, mobile until
-- it gains pixel access, invalid/absent value): fail-open,
-- never fabricated, never blocks an upload. LSH bands (8 x
-- 8 bits, backend hash_bands) make near-duplicate candidate
-- lookup indexed; exact Hamming distance (<= 6) decides in
-- code. Apply before/with deploy; read/write paths fail open
-- on a pre-0044 D1. Admin/risk only: never selected publicly.
ALTER TABLE media_assets ADD COLUMN dhash TEXT
  CHECK (dhash IS NULL OR
         (length(dhash) = 16 AND
          dhash NOT GLOB '*[^0-9a-f]*'));
CREATE TABLE IF NOT EXISTS media_dhash_bands (
  country_code TEXT NOT NULL,
  band TEXT NOT NULL
    CHECK (length(band) = 4 AND substr(band, 2, 1) = ':'),
  media_id TEXT NOT NULL,
  PRIMARY KEY (media_id, band)
);
CREATE INDEX IF NOT EXISTS idx_media_dhash_band
  ON media_dhash_bands(country_code, band);
