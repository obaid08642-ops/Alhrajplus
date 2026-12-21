-- Group C completion (Phase 5 gaps): per-country coin balance index.
-- Balance is per (user, country) since the group-C fix; this index serves
-- balanceOf / spend gate / monthly-cap aggregates without scanning the
-- user's other-country rows. Sitemap/snapshot listing pages order active
-- listings by (country, status, sort_at, id); cover it to avoid sorts.
CREATE INDEX idx_coins_user_country
  ON coins_ledger(user_id, country_code, created_at DESC, id DESC);
CREATE INDEX idx_listings_sitemap
  ON listings(country_code, status, sort_at DESC, id DESC)
  WHERE deleted_at IS NULL;
