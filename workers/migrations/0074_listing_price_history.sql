-- Listing price history / price insights (2026-12-31): competitor
-- parity (per-listing asking-price timeline). No listing-level price
-- history existed before this migration (sold_price_history in the
-- legacy backend is a category aggregate, not a per-listing record).
--
-- Recording is trigger-owned so EVERY write path is captured (owner
-- edit, bulk import edit, scheduled price-drop sweep, direct SQL):
--   * INSERT with a non-null price      -> one 'initial' point,
--     stamped at the listing's created_at (the price it was created
--     with, as of creation).
--   * UPDATE OF price_minor to a different non-null value -> one
--     'change' point stamped at recording time. Same-value rewrites
--     (every full-row edit resends price_minor), value->NULL and
--     unrelated column updates record nothing; NULL->value records.
--   * Backfill: listings already active+priced at migration time get
--     ONE 'backfill' point with their current price stamped at
--     migration time. It is a declared starting point, NOT a claim
--     about the original asking price or when it was set; the
--     'backfill' source stays on the point so clients can label it.
--     Draft/sold/expired/deleted/null-priced listings get no
--     backfill point (no public price existed to declare).
--
-- Money stays INTEGER minor units + ISO currency snapshot (0001
-- convention); timestamps are ms epoch like listings.created_at.
-- The migration is re-runnable: IF NOT EXISTS table/index, triggers
-- are dropped and recreated, and the backfill skips any listing that
-- already has a history point, so a second run adds nothing (unlike
-- 0062, nothing here rescales).
-- Apply before deploying code that reads it; the endpoint answers
-- 503 price_history_not_migrated on a pre-0074 D1 instead of
-- fabricating an empty history.
CREATE TABLE IF NOT EXISTS listing_price_history (
  id            INTEGER PRIMARY KEY,
  listing_id    TEXT NOT NULL REFERENCES listings(id) ON DELETE CASCADE,
  country_code  TEXT NOT NULL,
  price_minor   INTEGER NOT NULL CHECK (price_minor >= 0),
  currency_code TEXT NOT NULL CHECK (length(currency_code) = 3),
  source        TEXT NOT NULL
                CHECK (source IN ('initial', 'change', 'backfill')),
  recorded_at   INTEGER NOT NULL CHECK (recorded_at > 0)
);
CREATE INDEX IF NOT EXISTS idx_listing_price_history_listing
  ON listing_price_history(country_code, listing_id, recorded_at, id);

-- Country isolation, same law as fraud_link_reviews (0073): a point
-- can only exist for a listing of the same country. Trigger-written
-- points satisfy this by construction; the guard stops any direct
-- cross-country insert/update.
DROP TRIGGER IF EXISTS trg_listing_price_history_country_insert;
CREATE TRIGGER trg_listing_price_history_country_insert
BEFORE INSERT ON listing_price_history
WHEN NOT EXISTS (SELECT 1 FROM listings l
                  WHERE l.id = NEW.listing_id
                    AND l.country_code = NEW.country_code)
BEGIN SELECT RAISE(ABORT, 'country_isolation: listing_price_history'); END;

DROP TRIGGER IF EXISTS trg_listing_price_history_country_update;
CREATE TRIGGER trg_listing_price_history_country_update
BEFORE UPDATE OF listing_id, country_code ON listing_price_history
WHEN NOT EXISTS (SELECT 1 FROM listings l
                  WHERE l.id = NEW.listing_id
                    AND l.country_code = NEW.country_code)
BEGIN SELECT RAISE(ABORT, 'country_isolation: listing_price_history'); END;

-- Declared starting point for already-active priced listings.
INSERT INTO listing_price_history
  (listing_id, country_code, price_minor, currency_code, source,
   recorded_at)
SELECT l.id, l.country_code, l.price_minor, l.currency_code,
       'backfill',
       CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER)
  FROM listings l
 WHERE l.status = 'active'
   AND l.price_minor IS NOT NULL
   AND l.deleted_at IS NULL
   AND NOT EXISTS (SELECT 1 FROM listing_price_history h
                    WHERE h.listing_id = l.id);

DROP TRIGGER IF EXISTS trg_listings_price_history_insert;
CREATE TRIGGER trg_listings_price_history_insert
AFTER INSERT ON listings
WHEN NEW.price_minor IS NOT NULL
BEGIN
  INSERT INTO listing_price_history
    (listing_id, country_code, price_minor, currency_code, source,
     recorded_at)
  VALUES (NEW.id, NEW.country_code, NEW.price_minor,
          NEW.currency_code, 'initial',
          CASE WHEN NEW.created_at > 0 THEN NEW.created_at
               ELSE CAST((julianday('now') - 2440587.5) * 86400000
                         AS INTEGER) END);
END;

DROP TRIGGER IF EXISTS trg_listings_price_history_update;
CREATE TRIGGER trg_listings_price_history_update
AFTER UPDATE OF price_minor ON listings
WHEN NEW.price_minor IS NOT NULL
 AND NEW.price_minor IS NOT OLD.price_minor
BEGIN
  INSERT INTO listing_price_history
    (listing_id, country_code, price_minor, currency_code, source,
     recorded_at)
  VALUES (NEW.id, NEW.country_code, NEW.price_minor,
          NEW.currency_code, 'change',
          CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER));
END;
