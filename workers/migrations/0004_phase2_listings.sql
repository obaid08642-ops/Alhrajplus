-- Alhrajplus D1 migration 0004: Phase 2 first slices (listings CRUD,
-- Arabic FTS5 search, country-isolated browse/detail, reveal-number).
-- Applies after 0003 (Phase 1 integration, PR #325); raise/merge order
-- matters only for the number, the statements are independent of 0003.
--
-- 0001 already has: listings with composite FKs (category/city same
-- country), status incl. draft/pending_review/active/paused/sold/expired/
-- hidden/rejected/deleted, title_norm/desc_norm + listings_fts triggers.
-- This migration adds only what the first slices need:
--   1. contact visibility (legacy contact_hidden / show_phone): the phone
--      itself stays on users.phone_e164 and is never in listing payloads;
--      reveal is an authenticated, audited, rate-limited action.
--   2. sort_at: browse order key bumped by approve/renew (free 24h renew
--      re-surfaces the listing) without rewriting created_at; cursor
--      pagination keys on (sort_at, id) behind the country predicate.
--   3. moderation audit columns (reason/who/when) for pending_review ->
--      active/rejected/hidden decisions.
--   4. listing_contact_reveals: reveal audit + per-viewer rate limit,
--      country must match the listing country (trigger, DB-enforced).

ALTER TABLE listings ADD COLUMN contact_hidden INTEGER NOT NULL DEFAULT 0
  CHECK (contact_hidden IN (0, 1));
ALTER TABLE listings ADD COLUMN show_phone INTEGER NOT NULL DEFAULT 1
  CHECK (show_phone IN (0, 1));
ALTER TABLE listings ADD COLUMN sort_at INTEGER NOT NULL DEFAULT 0;
ALTER TABLE listings ADD COLUMN moderation_reason TEXT;
ALTER TABLE listings ADD COLUMN moderated_at INTEGER;
ALTER TABLE listings ADD COLUMN moderated_by TEXT REFERENCES users(id);

UPDATE listings
   SET sort_at = COALESCE(renewed_at, published_at, created_at)
 WHERE sort_at = 0;

-- Public browse/search shape: country first (isolation + partition),
-- then status, then the cursor key. Partial on active keeps it small.
CREATE INDEX idx_listings_public_sort
  ON listings(country_code, sort_at DESC, id DESC)
  WHERE status = 'active' AND deleted_at IS NULL;
CREATE INDEX idx_listings_public_category
  ON listings(country_code, category_id, sort_at DESC, id DESC)
  WHERE status = 'active' AND deleted_at IS NULL;
CREATE INDEX idx_listings_public_city
  ON listings(country_code, city_id, sort_at DESC, id DESC)
  WHERE status = 'active' AND deleted_at IS NULL;
-- Moderation queue per country, oldest first.
CREATE INDEX idx_listings_moderation_queue
  ON listings(country_code, created_at ASC, id ASC)
  WHERE status = 'pending_review' AND deleted_at IS NULL;

CREATE TABLE listing_contact_reveals (
  id           TEXT PRIMARY KEY,
  country_code TEXT NOT NULL,
  listing_id   TEXT NOT NULL REFERENCES listings(id) ON DELETE CASCADE,
  viewer_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at   INTEGER NOT NULL
);
CREATE INDEX idx_contact_reveals_viewer_time
  ON listing_contact_reveals(viewer_id, created_at DESC);
CREATE INDEX idx_contact_reveals_listing_time
  ON listing_contact_reveals(listing_id, created_at DESC);

CREATE TRIGGER trg_contact_reveals_listing_country_insert
BEFORE INSERT ON listing_contact_reveals
WHEN NOT EXISTS (
  SELECT 1 FROM listings l
   WHERE l.id = NEW.listing_id AND l.country_code = NEW.country_code
)
BEGIN
  SELECT RAISE(ABORT, 'country_isolation: contact reveal country must match listing country');
END;

CREATE TRIGGER trg_contact_reveals_listing_country_update
BEFORE UPDATE OF listing_id, country_code ON listing_contact_reveals
WHEN NOT EXISTS (
  SELECT 1 FROM listings l
   WHERE l.id = NEW.listing_id AND l.country_code = NEW.country_code
)
BEGIN
  SELECT RAISE(ABORT, 'country_isolation: contact reveal country must match listing country');
END;
