-- Phase 1 integration: one-time Apple native identity-token replay claim.
-- Hash only (SHA-256 of normalized token); rows expire with the token.
CREATE TABLE apple_native_replays (
  token_hash TEXT PRIMARY KEY CHECK (length(token_hash) = 64),
  subject    TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX idx_apple_native_replays_expiry ON apple_native_replays(expires_at);
