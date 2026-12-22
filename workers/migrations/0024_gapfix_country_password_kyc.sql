-- Gap-fix batch (2026-12-22): country seed, auth tokens, KYC submissions.
-- Root cause: fresh D1 had empty countries, so OTP/social signup failed
-- country_not_configured. Seed is idempotent and never overwrites owner edits.
INSERT OR IGNORE INTO countries (code,name_ar,name_en,currency_code,phone_code,is_active,sort_order,created_at,updated_at) VALUES
 ('SA','السعودية','Saudi Arabia','SAR','+966',1,0,0,0),
 ('AE','الإمارات','United Arab Emirates','AED','+971',1,1,0,0),
 ('KW','الكويت','Kuwait','KWD','+965',1,2,0,0),
 ('QA','قطر','Qatar','QAR','+974',1,3,0,0),
 ('BH','البحرين','Bahrain','BHD','+973',1,4,0,0),
 ('OM','عمان','Oman','OMR','+968',1,5,0,0),
 ('EG','مصر','Egypt','EGP','+20',1,6,0,0);
-- One-time email tokens (verify / password reset). Only SHA-256 hash stored.
CREATE TABLE IF NOT EXISTS auth_tokens (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  purpose TEXT NOT NULL CHECK (purpose IN ('verify_email','reset_password')),
  token_hash TEXT NOT NULL UNIQUE,
  expires_at INTEGER NOT NULL,
  consumed_at INTEGER,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_auth_tokens_user ON auth_tokens(user_id,purpose,created_at DESC);
-- KYC submissions: badge stays OFF unless KYC_ENABLED='true' (owner/legal).
-- Document bytes are never stored here; only R2 keys + metadata.
CREATE TABLE IF NOT EXISTS kyc_submissions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  country_code TEXT NOT NULL REFERENCES countries(code),
  document_type TEXT NOT NULL,
  front_key TEXT, back_key TEXT, selfie_key TEXT,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected','withdrawn','purged')),
  consent_version TEXT NOT NULL DEFAULT 'v1',
  reviewer_id TEXT, decision_reason TEXT,
  badge_expires_at INTEGER, decided_at INTEGER, purged_at INTEGER,
  created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_kyc_user ON kyc_submissions(user_id,created_at DESC);
CREATE INDEX IF NOT EXISTS idx_kyc_queue ON kyc_submissions(country_code,status,created_at);
