-- Alhrajplus D1 migration 0002 (Phase 1): MFA TOTP enrollment + recovery codes.
-- Logic: workers/src/mfa.mjs (pure; routes/wiring land in a later slice).
-- Conventions match 0001: TEXT ids, INTEGER epoch-millisecond timestamps.
--
-- SECRET STORAGE -- READ BEFORE APPLYING / GOING LIVE:
--   * user_mfa.secret_encrypted holds ONLY AES-256-GCM ciphertext in the
--     form "v1.<iv b64url>.<ciphertext b64url>", encrypted under the owner-
--     provisioned MFA_ENCRYPTION_KEY Worker secret (base64, exactly 32
--     bytes; generate with: openssl rand -base64 32). A TOTP secret is a
--     shared secret and cannot be hashed, so envelope encryption at rest
--     is mandatory. The plaintext base32 secret must NEVER be written to
--     this table, to logs, or to any other store.
--   * Enrollment refuses with 503 when MFA_ENCRYPTION_KEY is missing or
--     malformed; there is no plaintext fallback. Provision the key BEFORE
--     offering MFA. Losing/rotating the key without re-encrypting rows
--     makes enrolled secrets undecryptable (recovery codes / re-enrollment
--     are the fallback); key rotation is not implemented in this slice.
--   * mfa_recovery_codes.code_hash holds only a salted SHA-256 hash
--     ("v1:<salt b64url>:<hash b64url>", bound to the user id). Plaintext
--     recovery codes are shown to the user exactly once.
--
-- ROW LIFECYCLE:
--   * enabled_at IS NULL  -> pending enrollment (secret issued, unconfirmed,
--     expires after 10 minutes by created_at in app logic; never satisfies
--     a login challenge). Confirming sets enabled_at and last_counter.
--   * Disabling MFA deletes the user_mfa row and all recovery rows.
--   * One enrollment per user (user_id is the PK).
--
-- ATOMICITY THE WIRING SLICE MUST HONOR (app logic alone cannot prevent
-- races between parallel requests):
--   * Accept a TOTP code only with a conditional advance, e.g.
--       UPDATE user_mfa SET last_counter = ?, failed_attempts = 0,
--              locked_until = NULL, updated_at = ?
--       WHERE user_id = ? AND (last_counter IS NULL OR last_counter < ?);
--     and require exactly 1 row changed, else treat as replay.
--   * Consume a recovery code only with
--       UPDATE mfa_recovery_codes SET used_at = ?
--       WHERE id = ? AND user_id = ? AND used_at IS NULL;
--     and require exactly 1 row changed (single-use under concurrency).
--   * Regenerating recovery codes deletes the old rows and inserts the new
--     set in ONE D1 batch/transaction, or old codes remain valid.
--   * Failed-attempt increments / lockout writes should be single UPDATEs
--     computed from the stored row, not read-modify-write of stale state.
--   * The login step-up challenge token (mfa.mjs) is stateless HMAC with a
--     5-minute TTL; single-use of its jti is NOT stored here. The wiring
--     slice must consume jti server-side or explicitly accept TTL+lockout
--     as the bound before minting a session.

CREATE TABLE user_mfa (
  user_id          TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  -- AES-256-GCM ciphertext only (see header). Never plaintext, never a hash.
  secret_encrypted TEXT NOT NULL CHECK (length(secret_encrypted) > 0),
  enabled_at       INTEGER,  -- NULL = pending confirmation; epoch ms when active
  last_counter     INTEGER CHECK (last_counter IS NULL OR last_counter >= 0),
                     -- highest accepted TOTP counter; replay protection
  failed_attempts  INTEGER NOT NULL DEFAULT 0 CHECK (failed_attempts >= 0),
  locked_until     INTEGER,  -- epoch ms; attempts refused while > now
  created_at       INTEGER NOT NULL,
  updated_at       INTEGER NOT NULL
);

CREATE TABLE mfa_recovery_codes (
  id         TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  code_hash  TEXT NOT NULL CHECK (length(code_hash) > 0),  -- salted SHA-256 only
  used_at    INTEGER,  -- NULL = unused; set once, conditionally (see header)
  created_at INTEGER NOT NULL
);
CREATE INDEX idx_mfa_recovery_codes_user ON mfa_recovery_codes(user_id, used_at);
CREATE UNIQUE INDEX uq_mfa_recovery_codes_hash ON mfa_recovery_codes(code_hash);
