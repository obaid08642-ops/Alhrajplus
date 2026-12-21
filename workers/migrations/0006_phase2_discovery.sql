-- Alhrajplus D1 migration 0006: Phase 2 slice B (map/nearby, seller
-- public profile/listings, shared collections, share-pack, neighbors,
-- honest AI/geo helpers, categories/locations seed structure).
-- Numbering: after slice A 0005 (favorites/comments/ratings/saved/
-- trending/counters); statements here are independent of 0005.
--
-- 1. shared_collections + members + items: country is stamped from the
--    owner account, every member/item row carries it, and triggers
--    refuse any row whose country differs from its collection or its
--    listing (DB-enforced isolation, not app-only).
-- 2. search_synonyms: per-country dialect synonym seed target
--    (term_norm -> expansion_norm, both normalizeArabic output), loaded
--    by scripts/generate_seed.py packs; EG expansions never serve SA.
-- 3. Geo + seller indexes: country first, then the surface key.

CREATE TABLE shared_collections (
  id           TEXT PRIMARY KEY,
  country_code TEXT NOT NULL REFERENCES countries(code),
  owner_id     TEXT NOT NULL REFERENCES users(id),
  title        TEXT NOT NULL CHECK (length(trim(title)) BETWEEN 2 AND 80),
  created_at   INTEGER NOT NULL,
  updated_at   INTEGER NOT NULL,
  UNIQUE (id, country_code)
);
CREATE INDEX idx_collections_country_owner
  ON shared_collections(country_code, owner_id, created_at DESC);

CREATE TABLE collection_members (
  collection_id TEXT NOT NULL,
  country_code  TEXT NOT NULL,
  user_id       TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  joined_at     INTEGER NOT NULL,
  PRIMARY KEY (collection_id, user_id),
  FOREIGN KEY (collection_id, country_code)
    REFERENCES shared_collections(id, country_code) ON DELETE CASCADE
);
CREATE INDEX idx_collection_members_user
  ON collection_members(user_id, country_code, joined_at DESC);

CREATE TABLE collection_items (
  collection_id TEXT NOT NULL,
  country_code  TEXT NOT NULL,
  listing_id    TEXT NOT NULL REFERENCES listings(id) ON DELETE CASCADE,
  added_by      TEXT NOT NULL REFERENCES users(id),
  added_at      INTEGER NOT NULL,
  PRIMARY KEY (collection_id, listing_id),
  FOREIGN KEY (collection_id, country_code)
    REFERENCES shared_collections(id, country_code) ON DELETE CASCADE
);
CREATE INDEX idx_collection_items_listing
  ON collection_items(listing_id, country_code);

CREATE TRIGGER trg_collection_items_listing_country_insert
BEFORE INSERT ON collection_items
WHEN NOT EXISTS (
  SELECT 1 FROM listings l
   WHERE l.id = NEW.listing_id AND l.country_code = NEW.country_code
)
BEGIN
  SELECT RAISE(ABORT, 'country_isolation: collection item country must match listing country');
END;

CREATE TRIGGER trg_collection_items_listing_country_update
BEFORE UPDATE OF listing_id, country_code ON collection_items
WHEN NOT EXISTS (
  SELECT 1 FROM listings l
   WHERE l.id = NEW.listing_id AND l.country_code = NEW.country_code
)
BEGIN
  SELECT RAISE(ABORT, 'country_isolation: collection item country must match listing country');
END;

CREATE TABLE search_synonyms (
  country_code   TEXT NOT NULL REFERENCES countries(code),
  term_norm      TEXT NOT NULL,
  expansion_norm TEXT NOT NULL,
  source         TEXT NOT NULL DEFAULT 'taxonomy',
  PRIMARY KEY (country_code, term_norm, expansion_norm)
);

-- Map viewport: country predicate first (isolation), then lat/lng box.
CREATE INDEX idx_listings_public_geo
  ON listings(country_code, lat, lng)
  WHERE status = 'active' AND deleted_at IS NULL
    AND lat IS NOT NULL AND lng IS NOT NULL;
-- Seller page + neighbors/related-by-city ordering.
CREATE INDEX idx_listings_public_seller
  ON listings(country_code, seller_id, sort_at DESC, id DESC)
  WHERE status = 'active' AND deleted_at IS NULL;
CREATE INDEX idx_listings_public_city_category
  ON listings(country_code, city_id, category_id, sort_at DESC, id DESC)
  WHERE status = 'active' AND deleted_at IS NULL;
