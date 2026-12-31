-- 0074: referral-coin clawback + single-use OAuth state nonce
-- (2026-12-31 post-#724 backend partials).
--
-- 1) Clawback ledger reasons. Coins stay earned-only (referral
--    credit, spent on own-listing upgrades; no purchase/wallet/
--    transfer/cash-out anywhere). When a credited invitee is later
--    BANNED or DELETED by a human decision (never an automatic
--    ban), the referrer's credit is clawed back with reason
--    'referral_clawback'; if a human later unbans the invitee, the
--    reversal reason restores it. SQLite cannot alter a CHECK, so
--    coins_ledger is rebuilt preserving every column (incl. the
--    0051 expires_at/meta_json), every row, its indexes and the
--    0002 country-isolation triggers. No table references
--    coins_ledger.
CREATE TABLE coins_ledger_new (
  id              TEXT PRIMARY KEY,
  user_id         TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  country_code    TEXT NOT NULL,
  delta           INTEGER NOT NULL CHECK (delta <> 0),
  balance_after   INTEGER NOT NULL CHECK (balance_after >= 0),
  reason          TEXT NOT NULL
                  CHECK (reason IN ('welcome_bonus', 'daily_login', 'publish_listing',
                                    'renew_listing', 'mission', 'referral', 'community_pool',
                                    'boost_spend', 'feature_spend', 'admin_grant',
                                    'admin_adjust', 'expiry', 'migration_opening',
                                    'meetup_stake_hold', 'meetup_stake_refund',
                                    'referral_clawback',
                                    'referral_clawback_reversal')),
  ref_type        TEXT,
  ref_id          TEXT,
  idempotency_key TEXT NOT NULL UNIQUE,
  created_at      INTEGER NOT NULL,
  expires_at      INTEGER,
  meta_json       TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(meta_json))
);
INSERT INTO coins_ledger_new
  (id, user_id, country_code, delta, balance_after, reason, ref_type,
   ref_id, idempotency_key, created_at, expires_at, meta_json)
  SELECT id, user_id, country_code, delta, balance_after, reason, ref_type,
         ref_id, idempotency_key, created_at, expires_at, meta_json
    FROM coins_ledger;
DROP TABLE coins_ledger;
ALTER TABLE coins_ledger_new RENAME TO coins_ledger;
CREATE INDEX idx_coins_user ON coins_ledger(user_id, created_at DESC);
CREATE INDEX idx_coins_country ON coins_ledger(country_code, reason, created_at DESC);
CREATE INDEX idx_coins_spendable
  ON coins_ledger(user_id, country_code, reason, created_at);
CREATE INDEX idx_coins_expiry
  ON coins_ledger(country_code, expires_at)
  WHERE expires_at IS NOT NULL AND delta > 0;
CREATE TRIGGER trg_coins_ledger_country_exists_insert
BEFORE INSERT ON coins_ledger
WHEN NOT EXISTS (SELECT 1 FROM countries c WHERE c.code = NEW.country_code)
BEGIN
  SELECT RAISE(ABORT, 'country_isolation: coins_ledger country_code must be a seeded country');
END;
CREATE TRIGGER trg_coins_ledger_country_exists_update
BEFORE UPDATE OF country_code ON coins_ledger
WHEN NOT EXISTS (SELECT 1 FROM countries c WHERE c.code = NEW.country_code)
BEGIN
  SELECT RAISE(ABORT, 'country_isolation: coins_ledger country_code must be a seeded country');
END;

-- Clawback bookkeeping on the referral event itself: when/why the
-- credit was taken back, so the sweep is idempotent and a human
-- unban can reverse exactly the ban-caused clawbacks (a deleted
-- invitee never reverses). Status stays 'qualified' -- history is
-- not rewritten, the ledger carries the money movement.
ALTER TABLE referral_events ADD COLUMN clawed_back_at INTEGER;
ALTER TABLE referral_events ADD COLUMN clawback_reason TEXT
  CHECK (clawback_reason IS NULL OR
         clawback_reason IN ('invitee_banned', 'invitee_deleted'));
CREATE INDEX idx_referral_events_clawback
  ON referral_events(country_code, status, clawed_back_at)
  WHERE status = 'qualified';

-- 2) Single-use OAuth state nonce store. The signed state token
--    (social-auth.mjs) was replayable inside its 10-minute TTL
--    (documented accept, pending a nonce store). The callback now
--    claims SHA-256(provider || ':' || nonce) here before the code
--    exchange; a second claim is a replay and fails closed. Only
--    the hash is stored, never the nonce/state. Rows are
--    retention-swept after expiry (index.ts cleanup), like
--    native_token_replays / telegram_login_nonces.
CREATE TABLE oauth_state_nonces (
  nonce_hash TEXT PRIMARY KEY CHECK (length(nonce_hash) = 64),
  provider   TEXT NOT NULL
             CHECK (provider IN ('google', 'apple', 'snapchat', 'x')),
  expires_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX idx_oauth_state_nonces_expiry
  ON oauth_state_nonces(expires_at);
