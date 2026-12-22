-- Group C completion (Phase 7 hardening, renumbered from duplicate 0024 after #363+#364 merge; no D1 had applied it): share-open dedupe.
-- Share opens were an unauthenticated unbounded write. One counted open
-- per (share, visitor hash); raw IPs are never stored (hash only, peppered
-- server-side). NULL hashes (no cf-connecting-ip) are bounded by the route
-- rate limit instead of this partial unique index.
ALTER TABLE share_opens ADD COLUMN visitor_hash TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS uq_share_opens_visitor
  ON share_opens(country_code, share_id, visitor_hash)
  WHERE visitor_hash IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_seo_snapshots_stale
  ON seo_snapshots(country_code, generated_at ASC);
