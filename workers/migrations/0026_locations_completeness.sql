-- 0026: locations completeness (renumbered from 0025 after #365 took 0025_groupc57_share_dedupe on main; staged 0024:
-- 0024_gapfix_country_password_kyc.sql already owns 0024 in this tree) + seed-hijack guards (task B, 2026-12-22).
-- Preserves legacy location fields the D1 seed used to drop (aliases,
-- merged_into redirect, former ancestors, needs_parent), gives listings
-- a real region/district chain, and makes country_code immutable on
-- reference rows so a foreign re-seed can never move a row's country.
-- Apply after 0024 (needs listings.sort_at from 0004 for the indexes). Seed SQL must ALSO carry the country guard in its
-- ON CONFLICT ... WHERE clause (see FIX-SPEC-AR.md): a trigger cannot
-- see the intended country of an upsert that omits country_code.

ALTER TABLE locations ADD COLUMN name_short_ar TEXT;
ALTER TABLE locations ADD COLUMN name_short_en TEXT;
ALTER TABLE locations ADD COLUMN kind TEXT;
ALTER TABLE locations ADD COLUMN aliases_json TEXT NOT NULL DEFAULT '[]'
  CHECK (json_valid(aliases_json));
ALTER TABLE locations ADD COLUMN merged_into_id TEXT REFERENCES locations(id);
ALTER TABLE locations ADD COLUMN former_parent_id TEXT REFERENCES locations(id);
ALTER TABLE locations ADD COLUMN former_grandparent_id TEXT REFERENCES locations(id);
ALTER TABLE locations ADD COLUMN needs_parent INTEGER NOT NULL DEFAULT 0
  CHECK (needs_parent IN (0, 1));
ALTER TABLE locations ADD COLUMN population INTEGER
  CHECK (population IS NULL OR population >= 0);
ALTER TABLE locations ADD COLUMN source TEXT;

CREATE INDEX idx_locations_country_level_parent
  ON locations(country_code, level, parent_id, sort_order);
CREATE INDEX idx_locations_merged_into
  ON locations(merged_into_id) WHERE merged_into_id IS NOT NULL;

-- Listings: full location chain. city_id stays the adm2 city (route
-- enforced); district_id is the adm3/EG-village leaf when chosen;
-- region_id is the adm1 ancestor, stamped server-side.
ALTER TABLE listings ADD COLUMN region_id TEXT REFERENCES locations(id);
ALTER TABLE listings ADD COLUMN district_id TEXT REFERENCES locations(id);
CREATE INDEX idx_listings_public_region
  ON listings(country_code, region_id, sort_at DESC, id DESC)
  WHERE status = 'active' AND deleted_at IS NULL;
CREATE INDEX idx_listings_public_district
  ON listings(country_code, district_id, sort_at DESC, id DESC)
  WHERE status = 'active' AND deleted_at IS NULL;

-- country_code is immutable on reference data.
CREATE TRIGGER trg_locations_country_immutable
BEFORE UPDATE OF country_code ON locations
WHEN NEW.country_code <> OLD.country_code
BEGIN
  SELECT RAISE(ABORT, 'country_isolation: locations country_code is immutable');
END;
CREATE TRIGGER trg_categories_country_immutable
BEFORE UPDATE OF country_code ON categories
WHEN NEW.country_code <> OLD.country_code
BEGIN
  SELECT RAISE(ABORT, 'country_isolation: categories country_code is immutable');
END;

-- merged/former targets must exist in the same country; a merged loser
-- must be inactive and its keeper active and not itself merged away.
CREATE TRIGGER trg_locations_links_country_insert
BEFORE INSERT ON locations
WHEN (NEW.merged_into_id IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM locations t WHERE t.id = NEW.merged_into_id
          AND t.country_code = NEW.country_code AND t.is_active = 1
          AND t.merged_into_id IS NULL))
  OR (NEW.former_parent_id IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM locations t WHERE t.id = NEW.former_parent_id
          AND t.country_code = NEW.country_code))
  OR (NEW.former_grandparent_id IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM locations t WHERE t.id = NEW.former_grandparent_id
          AND t.country_code = NEW.country_code))
  OR (NEW.merged_into_id IS NOT NULL AND NEW.is_active = 1)
BEGIN
  SELECT RAISE(ABORT, 'country_isolation: location link target must be same country');
END;
CREATE TRIGGER trg_locations_links_country_update
BEFORE UPDATE OF merged_into_id, former_parent_id, former_grandparent_id,
                 is_active, country_code ON locations
WHEN (NEW.merged_into_id IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM locations t WHERE t.id = NEW.merged_into_id
          AND t.country_code = NEW.country_code AND t.is_active = 1
          AND t.merged_into_id IS NULL))
  OR (NEW.former_parent_id IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM locations t WHERE t.id = NEW.former_parent_id
          AND t.country_code = NEW.country_code))
  OR (NEW.former_grandparent_id IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM locations t WHERE t.id = NEW.former_grandparent_id
          AND t.country_code = NEW.country_code))
  OR (NEW.merged_into_id IS NOT NULL AND NEW.is_active = 1)
BEGIN
  SELECT RAISE(ABORT, 'country_isolation: location link target must be same country');
END;

-- Listing region/district must belong to the listing country, at the
-- right levels, and the district chain must sit under the city.
CREATE TRIGGER trg_listings_location_chain_insert
BEFORE INSERT ON listings
WHEN (NEW.region_id IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM locations r WHERE r.id = NEW.region_id
          AND r.country_code = NEW.country_code AND r.level = 'adm1'))
  OR (NEW.district_id IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM locations d
        LEFT JOIN locations p ON p.id = d.parent_id
        WHERE d.id = NEW.district_id
          AND d.country_code = NEW.country_code
          AND d.level IN ('adm3', 'city')
          AND (d.parent_id = NEW.city_id OR p.parent_id = NEW.city_id)))
BEGIN
  SELECT RAISE(ABORT, 'country_isolation: listing region/district chain invalid');
END;
CREATE TRIGGER trg_listings_location_chain_update
BEFORE UPDATE OF region_id, district_id, city_id, country_code ON listings
WHEN (NEW.region_id IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM locations r WHERE r.id = NEW.region_id
          AND r.country_code = NEW.country_code AND r.level = 'adm1'))
  OR (NEW.district_id IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM locations d
        LEFT JOIN locations p ON p.id = d.parent_id
        WHERE d.id = NEW.district_id
          AND d.country_code = NEW.country_code
          AND d.level IN ('adm3', 'city')
          AND (d.parent_id = NEW.city_id OR p.parent_id = NEW.city_id)))
BEGIN
  SELECT RAISE(ABORT, 'country_isolation: listing region/district chain invalid');
END;
