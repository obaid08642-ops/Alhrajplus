-- Group A phases 0-2 completion (2026-12-22), on top of 0024 gap-fix (0023 reserved by PR #361).
-- 1) Auth rate-limit events: hashed keys only (never raw email/IP/phone),
--    kinds: login_fail, forgot, resend, register, verify_phone, phone_start.
CREATE TABLE IF NOT EXISTS auth_rate_events (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN
    ('login_fail','forgot','resend','register','verify_phone','phone_start')),
  key_hash TEXT NOT NULL,
  country_code TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_auth_rate_kind_key
  ON auth_rate_events(kind, key_hash, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_auth_rate_expiry
  ON auth_rate_events(created_at);
-- 2) Pending phone verification: the phone is claimed only after an
--    email/Telegram OTP (no SMS) proves control of a linked channel.
--    One live pending row per user; country must equal account country.
CREATE TABLE IF NOT EXISTS phone_verifications (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  country_code TEXT NOT NULL REFERENCES countries(code),
  phone_e164 TEXT NOT NULL,
  channel TEXT NOT NULL CHECK (channel IN ('email','telegram')),
  destination TEXT NOT NULL,
  challenge_id TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_phone_verif_user
  ON phone_verifications(user_id);
CREATE INDEX IF NOT EXISTS idx_phone_verif_expiry
  ON phone_verifications(expires_at);
-- 3) OTP/auth-token hot paths (rate counts by IP, token expiry sweep).
CREATE INDEX IF NOT EXISTS idx_otp_ip_time
  ON otp_challenges(ip_hash, created_at DESC) WHERE ip_hash IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_auth_tokens_expiry
  ON auth_tokens(expires_at) WHERE consumed_at IS NULL;
-- 4) KYC: at most one pending submission per user (queue spam guard).
CREATE UNIQUE INDEX IF NOT EXISTS uq_kyc_one_pending
  ON kyc_submissions(user_id) WHERE status = 'pending';
-- 5) Search/browse load indexes, country-first (total isolation) and
--    partial to the public predicate so they stay small at scale:
--    price range + price sorts, category/city + price, popular sort.
CREATE INDEX IF NOT EXISTS idx_listings_public_price
  ON listings(country_code, price_minor, sort_at DESC, id DESC)
  WHERE status = 'active' AND deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_listings_public_category_price
  ON listings(country_code, category_id, price_minor, sort_at DESC, id DESC)
  WHERE status = 'active' AND deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_listings_public_city_price
  ON listings(country_code, city_id, price_minor, sort_at DESC, id DESC)
  WHERE status = 'active' AND deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_listings_public_popular
  ON listings(country_code,
    (view_count + favorite_count + click_count) DESC, sort_at DESC, id DESC)
  WHERE status = 'active' AND deleted_at IS NULL;
