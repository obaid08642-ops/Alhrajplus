-- Group C completion (Phase 7 hardening, after 0022): share-open dedupe.
-- Share opens were an unauthenticated unbounded write. One counted open
-- per (share, visitor hash); raw IPs are never stored (hash only, peppered
-- server-side). NULL hashes (no cf-connecting-ip) are bounded by the route
-- rate limit instead of this partial unique index.
ALTER TABLE share_opens ADD COLUMN visitor_hash TEXT;
CREATE UNIQUE INDEX uq_share_opens_visitor
  ON share_opens(country_code, share_id, visitor_hash)
  WHERE visitor_hash IS NOT NULL;
CREATE INDEX idx_seo_snapshots_stale
  ON seo_snapshots(country_code, generated_at ASC);
