-- 0034 (renumbered from lane-B 0031: main already has 0031_boost_rank_scale, queue adds 0032/0033): keyword search_blob (ar+en opening keywords from title/desc/
-- attrs/category/city via workers/src/seo-keywords.mjs extractKeywords).
-- App layer writes listings.search_blob on publish/update (SQLite
-- cannot do Arabic folding or the bilingual dictionary); triggers
-- mirror it into its own FTS5 table so title/desc ranking weights in
-- listings_fts are untouched. Search joins listings_fts_kw the same
-- country-scoped way as listings_fts. Backfill: recompute per listing
-- in the app layer (batched, per country) — SQL cannot backfill this.
ALTER TABLE listings ADD COLUMN search_blob TEXT NOT NULL DEFAULT '';

CREATE VIRTUAL TABLE listings_fts_kw USING fts5(
  listing_id UNINDEXED,
  country_code UNINDEXED,
  search_blob,
  tokenize = 'unicode61 remove_diacritics 2'
);

CREATE TRIGGER trg_listings_ftskw_insert AFTER INSERT ON listings BEGIN
  INSERT INTO listings_fts_kw(listing_id, country_code, search_blob)
  VALUES (NEW.id, NEW.country_code, NEW.search_blob);
END;

CREATE TRIGGER trg_listings_ftskw_update
AFTER UPDATE OF search_blob, country_code ON listings BEGIN
  UPDATE listings_fts_kw
     SET country_code = NEW.country_code, search_blob = NEW.search_blob
   WHERE listing_id = NEW.id;
END;

CREATE TRIGGER trg_listings_ftskw_delete AFTER DELETE ON listings BEGIN
  DELETE FROM listings_fts_kw WHERE listing_id = OLD.id;
END;
