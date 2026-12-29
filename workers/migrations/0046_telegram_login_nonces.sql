-- Telegram one-tap sign-in nonces (Lane A audit 2026-12-29).
-- Site mints a nonce (only SHA-256 stored), user opens the bot deep
-- link and presses Start once, webhook approves with the chat id,
-- client polls status and the nonce is consumed exactly once.
-- No code is typed anywhere (owner seamless rule).
CREATE TABLE IF NOT EXISTS telegram_login_nonces (
  id TEXT PRIMARY KEY,
  nonce_hash TEXT NOT NULL UNIQUE,
  country_code TEXT NOT NULL REFERENCES countries(code),
  chat_id TEXT,
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'approved', 'consumed')),
  ip_hash TEXT,
  expires_at INTEGER NOT NULL,
  approved_at INTEGER,
  consumed_at INTEGER,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_telegram_nonce_expiry
  ON telegram_login_nonces(expires_at) WHERE status != 'consumed';
CREATE INDEX IF NOT EXISTS idx_telegram_nonce_ip
  ON telegram_login_nonces(ip_hash, created_at DESC) WHERE ip_hash IS NOT NULL;
