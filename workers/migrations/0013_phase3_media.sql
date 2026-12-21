-- Phase 3 media (R2): presigned-upload intents on media_assets (0001),
-- country-prefix enforcement in the database itself, cleanup audit log.
-- Numbered 0013: 0012 was taken by the gap-review slice (#337).
--
-- Bytes live in R2 under '<cc>/media/<scope>/<owner>/<id>-main.<ext>'
-- (+ '-thumb.' for the device-generated thumbnail/poster, #303). No
-- Cloudflare image transforms, ever. status flow:
--   uploading (intent issued, presigned PUT outstanding)
--   -> ready (completion verified landed size + content type)
--   -> failed (mismatch / expired intent swept by cleanup)
--   -> deleted (objects removed from R2, space freed, row kept for audit)

ALTER TABLE media_assets ADD COLUMN scope TEXT NOT NULL DEFAULT 'listing'
  CHECK (scope IN ('listing', 'chat', 'avatar', 'story'));
ALTER TABLE media_assets ADD COLUMN thumb_mime_type TEXT;
ALTER TABLE media_assets ADD COLUMN thumb_size_bytes INTEGER
  CHECK (thumb_size_bytes IS NULL OR thumb_size_bytes > 0);
ALTER TABLE media_assets ADD COLUMN thumb_width INTEGER
  CHECK (thumb_width IS NULL OR thumb_width > 0);
ALTER TABLE media_assets ADD COLUMN thumb_height INTEGER
  CHECK (thumb_height IS NULL OR thumb_height > 0);
ALTER TABLE media_assets ADD COLUMN etag TEXT;
ALTER TABLE media_assets ADD COLUMN thumb_etag TEXT;
ALTER TABLE media_assets ADD COLUMN idempotency_key TEXT;
ALTER TABLE media_assets ADD COLUMN intent_fingerprint TEXT;
ALTER TABLE media_assets ADD COLUMN intent_expires_at INTEGER;
ALTER TABLE media_assets ADD COLUMN completed_at INTEGER;

-- One intent per (country, owner, idempotency key): a retried intent
-- request replays the same media id instead of minting orphan keys.
CREATE UNIQUE INDEX uq_media_idempotency
  ON media_assets(country_code, owner_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;

-- Cleanup sweeps and per-country storage accounting lead with country.
CREATE INDEX idx_media_country_status_expiry
  ON media_assets(country_code, status, intent_expires_at);
CREATE INDEX idx_media_country_ready
  ON media_assets(country_code, status) WHERE deleted_at IS NULL;

-- Country isolation enforced structurally, not only in app code: the R2
-- key (and thumb key) must start with the row's own country prefix, on
-- insert and on any update that touches country or keys. A row can never
-- point at another country's object.
CREATE TRIGGER trg_media_key_country_insert
BEFORE INSERT ON media_assets
WHEN substr(NEW.r2_key, 1, 9) <> lower(NEW.country_code) || '/media/'
  OR (NEW.thumb_r2_key IS NOT NULL
      AND substr(NEW.thumb_r2_key, 1, 9) <> lower(NEW.country_code) || '/media/')
BEGIN
  SELECT RAISE(ABORT, 'media_key_country_mismatch');
END;

CREATE TRIGGER trg_media_key_country_update
BEFORE UPDATE OF country_code, r2_key, thumb_r2_key ON media_assets
WHEN substr(NEW.r2_key, 1, 9) <> lower(NEW.country_code) || '/media/'
  OR (NEW.thumb_r2_key IS NOT NULL
      AND substr(NEW.thumb_r2_key, 1, 9) <> lower(NEW.country_code) || '/media/')
BEGIN
  SELECT RAISE(ABORT, 'media_key_country_mismatch');
END;

-- Media attached to a listing must share the listing's country (composite
-- FK target listings(id, country_code) does not exist in 0001, so a
-- trigger carries the rule until Phase 2 adds the unique index).
CREATE TRIGGER trg_media_listing_country_insert
BEFORE INSERT ON media_assets
WHEN NEW.listing_id IS NOT NULL AND NOT EXISTS (
  SELECT 1 FROM listings
  WHERE id = NEW.listing_id AND country_code = NEW.country_code
)
BEGIN
  SELECT RAISE(ABORT, 'media_listing_country_mismatch');
END;

CREATE TRIGGER trg_media_listing_country_update
BEFORE UPDATE OF listing_id, country_code ON media_assets
WHEN NEW.listing_id IS NOT NULL AND NOT EXISTS (
  SELECT 1 FROM listings
  WHERE id = NEW.listing_id AND country_code = NEW.country_code
)
BEGIN
  SELECT RAISE(ABORT, 'media_listing_country_mismatch');
END;

-- Admin cleanup audit: every scan/delete run, scoped to one country.
CREATE TABLE media_cleanup_log (
  id            TEXT PRIMARY KEY,
  country_code  TEXT NOT NULL REFERENCES countries(code),
  actor_id      TEXT NOT NULL,
  action        TEXT NOT NULL CHECK (action IN ('scan', 'delete')),
  dry_run       INTEGER NOT NULL DEFAULT 1 CHECK (dry_run IN (0, 1)),
  expired_intents INTEGER NOT NULL DEFAULT 0,
  orphan_keys   INTEGER NOT NULL DEFAULT 0,
  deleted_objects INTEGER NOT NULL DEFAULT 0,
  freed_bytes   INTEGER NOT NULL DEFAULT 0,
  created_at    INTEGER NOT NULL
);
CREATE INDEX idx_media_cleanup_country
  ON media_cleanup_log(country_code, created_at DESC);
