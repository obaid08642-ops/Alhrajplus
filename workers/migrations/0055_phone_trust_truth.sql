-- S09 phone/trust truth. Numbering: 0051 referral coins (merged),
-- 0052/0053 admin MFA/RBAC (S07, unmerged), 0054 reports (S08,
-- unmerged) are reserved by those slices; this slice takes 0055 so
-- merge order S06 -> S07 -> S08 -> S09 never collides.
--
-- 1) Phone proof: a verification counts only when the number itself
--    was proven. Every pre-S09 phone_verified_at came from a code
--    sent to email/Telegram, which proves that channel and not the
--    phone number, so all of them are invalidated here. The number
--    stays as an unverified contact until re-proven by
--    telegram_contact share or an OTP delivered to the number.
ALTER TABLE users ADD COLUMN phone_proof_method TEXT
  CHECK (phone_proof_method IS NULL OR phone_proof_method IN
    ('telegram_contact', 'sms_otp'));
ALTER TABLE users ADD COLUMN phone_proof_at INTEGER;
UPDATE users SET phone_verified_at = NULL
  WHERE phone_verified_at IS NOT NULL AND phone_proof_method IS NULL;

-- Pending phone proofs: telegram_contact (share via bot) or sms_otp
-- (code hash for a code delivered to the number itself).
DROP TABLE IF EXISTS phone_verifications;
CREATE TABLE phone_verifications (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  country_code TEXT NOT NULL REFERENCES countries(code),
  phone_e164 TEXT NOT NULL,
  channel TEXT NOT NULL CHECK (channel IN ('telegram_contact', 'sms_otp')),
  destination TEXT NOT NULL,
  code_hash TEXT,
  attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  expires_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE UNIQUE INDEX uq_phone_verif_user ON phone_verifications(user_id);
CREATE INDEX idx_phone_verif_expiry ON phone_verifications(expires_at);

-- 2) Identity/licence grants: evidence reference, second reviewer
--    and expiry are mandatory. Existing grants have none of these,
--    so they stop surfacing as verified (badge off, timestamps
--    cleared); the rows stay for audit.
ALTER TABLE verification_reviews ADD COLUMN evidence_ref TEXT;
ALTER TABLE verification_reviews ADD COLUMN second_reviewer_id TEXT
  REFERENCES users(id);
ALTER TABLE verification_reviews ADD COLUMN expires_at INTEGER;
UPDATE verification_reviews SET badge_visible = 0 WHERE badge_visible = 1;

ALTER TABLE trust_identity_verifications ADD COLUMN evidence_ref TEXT;
ALTER TABLE trust_identity_verifications ADD COLUMN reviewer_id TEXT
  REFERENCES users(id);
ALTER TABLE trust_identity_verifications ADD COLUMN second_reviewer_id TEXT
  REFERENCES users(id);
UPDATE trust_identity_verifications SET status = 'expired', updated_at = updated_at
  WHERE status = 'verified' AND evidence_ref IS NULL;

UPDATE users SET identity_verified_at = NULL
  WHERE identity_verified_at IS NOT NULL;
UPDATE users SET licence_verified_at = NULL
  WHERE licence_verified_at IS NOT NULL;
UPDATE licence_declarations
  SET verified_at = NULL, verified_by = NULL, review_status = NULL
  WHERE verified_at IS NOT NULL;

-- KYC document submissions: badge off and keys dropped. Official
-- identity collection is legally blocked; no new submissions are
-- accepted by the API. Rows remain as an audit trail without keys.
UPDATE kyc_submissions
  SET status = 'purged', front_key = NULL, back_key = NULL,
      selfie_key = NULL, badge_expires_at = NULL
  WHERE status IN ('pending', 'approved');

-- 3) Interactive safe-meeting checklist, saved per user (optionally
--    per listing), shareable details recorded by the user only.
CREATE TABLE safe_meeting_checklists (
  id TEXT PRIMARY KEY,
  country_code TEXT NOT NULL REFERENCES countries(code),
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  listing_id TEXT REFERENCES listings(id) ON DELETE CASCADE,
  items_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(items_json)),
  meeting_place TEXT CHECK (meeting_place IS NULL OR length(meeting_place) <= 200),
  meeting_at INTEGER,
  shared_with_name TEXT CHECK (shared_with_name IS NULL OR length(shared_with_name) <= 100),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE (user_id, listing_id)
);
CREATE INDEX idx_safe_meeting_user
  ON safe_meeting_checklists(country_code, user_id, updated_at DESC);
