-- 0031: boost_rank scale foundation (2026-12-23).
-- Browse/search ordered by a CASE over boosted_until vs now(): a
-- time-dependent expression no index can serve, so every public page
-- sorted the whole country slice in D1 (temp B-tree) before LIMIT.
-- boost_rank materialises that bit (1 = currently boosted) so the
-- ordering tuple (boost_rank DESC, sort_at DESC, id DESC) is a plain
-- index scan. Writers keep setting boosted_until exactly as today;
-- triggers below derive boost_rank on every insert/update of it, so
-- no writer can forget the rank. Expiry is time passing, not a write:
-- the minute cron sweep in workers/src/index.ts clears boost_rank
-- for elapsed boosts (bounded batches), so a boost may keep its rank
-- for at most one sweep interval past boosted_until -- featuring
-- overrun of <=1 minute when cron is configured, never a correctness
-- or country-isolation issue. Apply this migration BEFORE deploying
-- code that reads boost_rank.
ALTER TABLE listings ADD COLUMN boost_rank INTEGER NOT NULL DEFAULT 0
  CHECK (boost_rank IN (0, 1));
UPDATE listings
   SET boost_rank = CASE
         WHEN boosted_until IS NOT NULL
          AND boosted_until > CAST(strftime('%s', 'now') AS INTEGER) * 1000
         THEN 1 ELSE 0 END
 WHERE boost_rank <> CASE
         WHEN boosted_until IS NOT NULL
          AND boosted_until > CAST(strftime('%s', 'now') AS INTEGER) * 1000
         THEN 1 ELSE 0 END;
CREATE TRIGGER trg_listings_boost_rank_insert
AFTER INSERT ON listings
WHEN NEW.boost_rank <> CASE
       WHEN NEW.boosted_until IS NOT NULL
        AND NEW.boosted_until > CAST(strftime('%s', 'now') AS INTEGER) * 1000
       THEN 1 ELSE 0 END
BEGIN
  UPDATE listings SET boost_rank = CASE
       WHEN NEW.boosted_until IS NOT NULL
        AND NEW.boosted_until > CAST(strftime('%s', 'now') AS INTEGER) * 1000
       THEN 1 ELSE 0 END
   WHERE id = NEW.id;
END;
-- UPDATE OF boosted_until only: the trigger's own boost_rank update
-- cannot refire it, and unrelated listing writes pay nothing.
CREATE TRIGGER trg_listings_boost_rank_update
AFTER UPDATE OF boosted_until ON listings
WHEN NEW.boost_rank <> CASE
       WHEN NEW.boosted_until IS NOT NULL
        AND NEW.boosted_until > CAST(strftime('%s', 'now') AS INTEGER) * 1000
       THEN 1 ELSE 0 END
BEGIN
  UPDATE listings SET boost_rank = CASE
       WHEN NEW.boosted_until IS NOT NULL
        AND NEW.boosted_until > CAST(strftime('%s', 'now') AS INTEGER) * 1000
       THEN 1 ELSE 0 END
   WHERE id = NEW.id;
END;
-- Browse tuple indexes: country first (isolation), then the exact
-- ordering keys, partial on the public predicate's status/deleted
-- terms so the index stays small. Category/city variants serve the
-- filtered feeds the same way.
CREATE INDEX IF NOT EXISTS idx_listings_public_boost_sort
  ON listings(country_code, boost_rank DESC, sort_at DESC, id DESC)
  WHERE status = 'active' AND deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_listings_public_boost_category
  ON listings(country_code, category_id, boost_rank DESC, sort_at DESC, id DESC)
  WHERE status = 'active' AND deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_listings_public_boost_city
  ON listings(country_code, city_id, boost_rank DESC, sort_at DESC, id DESC)
  WHERE status = 'active' AND deleted_at IS NULL;
-- Cron sweep lookup: elapsed boosts still carrying rank.
CREATE INDEX IF NOT EXISTS idx_listings_boost_rank_expiry
  ON listings(boosted_until)
  WHERE boost_rank = 1;
