-- 0056 (S10/U-120): auth_tokens purposes for account identity
-- management -- email-change confirmation (mailed to the new
-- address), emailed deletion confirmation for social-only accounts,
-- and the 48h deletion-cancel token. Only SHA-256 hashes are stored,
-- exactly like verify_email/reset_password. SQLite cannot widen a
-- CHECK in place, so the table is rebuilt preserving every row.
CREATE TABLE auth_tokens_s10 (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  purpose TEXT NOT NULL CHECK (purpose IN (
    'verify_email', 'reset_password', 'email_change',
    'delete_confirm', 'cancel_deletion')),
  token_hash TEXT NOT NULL UNIQUE,
  expires_at INTEGER NOT NULL,
  consumed_at INTEGER,
  created_at INTEGER NOT NULL
);
INSERT INTO auth_tokens_s10
  (id, user_id, purpose, token_hash, expires_at, consumed_at, created_at)
  SELECT id, user_id, purpose, token_hash, expires_at, consumed_at,
         created_at FROM auth_tokens;
DROP TABLE auth_tokens;
ALTER TABLE auth_tokens_s10 RENAME TO auth_tokens;
CREATE INDEX IF NOT EXISTS idx_auth_tokens_user
  ON auth_tokens(user_id, purpose, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_auth_tokens_expiry
  ON auth_tokens(expires_at) WHERE consumed_at IS NULL;
