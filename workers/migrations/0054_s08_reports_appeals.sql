-- S08-B (2026-12-30): unified report/appeal contract storage.
-- * reports.outcome_code / internal_note: the admin panel transition
--   outcome + internal note (never shown to the reporter).
-- * admin_appeals.decision_code: panel deny reason_code, kept apart
--   from the free-text decision_reason note.
-- * listings.rejection_reason_code / rejection_reason_note: the two
--   seller-facing fields the reject panel sends, stored separately
--   (moderation_reason keeps a combined human-readable copy).
-- * chat_block_events decision stamps + chat_block_allowlist: an
--   approved chat-block appeal allows re-sending the EXACT same text
--   (same SHA-256 hash) a bounded number of times; any different
--   text is still blocked by the guard. No raw text is stored.
ALTER TABLE reports ADD COLUMN outcome_code TEXT
  CHECK (outcome_code IS NULL OR length(outcome_code) <= 64);
ALTER TABLE reports ADD COLUMN internal_note TEXT
  CHECK (internal_note IS NULL OR length(internal_note) <= 500);
ALTER TABLE admin_appeals ADD COLUMN decision_code TEXT
  CHECK (decision_code IS NULL OR length(decision_code) <= 64);
ALTER TABLE listings ADD COLUMN rejection_reason_code TEXT
  CHECK (rejection_reason_code IS NULL OR length(rejection_reason_code) <= 64);
ALTER TABLE listings ADD COLUMN rejection_reason_note TEXT
  CHECK (rejection_reason_note IS NULL OR length(rejection_reason_note) <= 500);
ALTER TABLE chat_block_events ADD COLUMN appeal_decided_by TEXT
  REFERENCES users(id);
ALTER TABLE chat_block_events ADD COLUMN appeal_decided_at INTEGER;
ALTER TABLE chat_block_events ADD COLUMN appeal_decision_reason TEXT
  CHECK (appeal_decision_reason IS NULL OR length(appeal_decision_reason) <= 500);

CREATE TABLE chat_block_allowlist (
  id             TEXT PRIMARY KEY,
  country_code   TEXT NOT NULL,
  user_id        TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  block_event_id TEXT NOT NULL UNIQUE REFERENCES chat_block_events(id),
  text_hash      TEXT NOT NULL CHECK (length(text_hash) = 64),
  max_uses       INTEGER NOT NULL DEFAULT 1 CHECK (max_uses BETWEEN 1 AND 10),
  uses           INTEGER NOT NULL DEFAULT 0 CHECK (uses >= 0),
  created_at     INTEGER NOT NULL,
  expires_at     INTEGER NOT NULL
);
CREATE INDEX idx_chat_block_allowlist_lookup
  ON chat_block_allowlist(country_code, user_id, text_hash, expires_at);
