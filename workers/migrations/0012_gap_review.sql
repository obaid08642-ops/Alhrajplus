-- Gap-review fixes (2026-12-21 independent review). Renumbered 0009 -> 0012:
-- apply AFTER 0009/0010/0011 (Phase 2 remainder, PR #334). The staged
-- Phase 3 media migration formerly numbered 0012 must become 0013.
-- 1. MFA login challenges: single-use jti store so a challenge token
--    cannot be replayed inside its 5-minute TTL.
CREATE TABLE mfa_challenges (
  jti_hash    TEXT PRIMARY KEY CHECK (length(jti_hash) = 64),
  user_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at  INTEGER NOT NULL,
  consumed_at INTEGER,
  created_at  INTEGER NOT NULL
);
CREATE INDEX idx_mfa_challenges_expiry ON mfa_challenges(expires_at);
CREATE INDEX idx_mfa_challenges_user ON mfa_challenges(user_id, created_at DESC);

-- 2. Native identity-token replay for BOTH Google and Apple (0003 only
--    covered Apple; a stolen Google id_token was replayable until exp).
CREATE TABLE native_token_replays (
  token_hash TEXT PRIMARY KEY CHECK (length(token_hash) = 64),
  provider   TEXT NOT NULL CHECK (provider IN ('google', 'apple')),
  subject    TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX idx_native_token_replays_expiry ON native_token_replays(expires_at);

-- 3. Listing create idempotency: a client retry with the same client_id
--    returns the original listing instead of duplicating it.
ALTER TABLE listings ADD COLUMN client_id TEXT;
CREATE UNIQUE INDEX uq_listings_seller_client
  ON listings(seller_id, client_id) WHERE client_id IS NOT NULL;

-- 4. Cleanup indexes for the scheduled retention job.
CREATE INDEX idx_sessions_expiry ON sessions(expires_at);
CREATE INDEX idx_counter_events_created ON listing_counter_events(created_at);
CREATE INDEX idx_search_events_created ON search_events(created_at);
