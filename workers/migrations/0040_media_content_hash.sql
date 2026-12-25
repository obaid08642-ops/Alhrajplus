-- Media content hash (matrix 2026-12-25 watch-1957):
-- duplicate/reused-photo risk observation prerequisite.
-- SHA-256 hex of the landed image bytes, written at upload
-- complete (presigned flow: bytes never transit the Worker at
-- intent time). NULL = unobserved (pre-0040 rows, videos, or a
-- fail-open hash read); never backfilled with a guessed value.
-- Admin/risk only: never selected into media views.
ALTER TABLE media_assets ADD COLUMN content_sha256 TEXT
  CHECK (content_sha256 IS NULL OR
         (length(content_sha256) = 64 AND
          content_sha256 NOT GLOB '*[^0-9a-f]*'));
CREATE INDEX idx_media_content_hash
  ON media_assets(country_code, content_sha256)
  WHERE content_sha256 IS NOT NULL AND deleted_at IS NULL;
