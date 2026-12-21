-- Phase 4 remainder group C (AI assistant / follower-offer /
-- offer-to-interested / bundle-preset / inspection-template /
-- deal-confirmation + deal-receipt listing posts), 2026-12-21.
--
-- The shared tables for this group already land in sibling
-- migrations and are NOT redefined here: seller_offers +
-- follower_offers + deal_confirmations + deal_receipts in 0014
-- (seller_offers rebuilt in 0015 with 'cancelled' +
-- client_request_id dedupe), bundle_presets in 0015, each with
-- country-isolation triggers. Inspection templates are static code.
-- The only new table group C needs is AI assistant history.
--
-- AI honesty: rows exist only for a future configured provider; the
-- route currently answers honest 501 configured:false and writes
-- nothing (no invented output, ever). History read/delete are
-- owner-scoped (account rows only for that account, anon rows only
-- via the unguessable session id) and country-scoped.
--
-- Isolation: country_code + seeded-active-country trigger +
-- parent-country trigger (a bound user must belong to the row's
-- country). A cross-country row cannot be written even by a buggy
-- handler.

CREATE TABLE ai_assistant_messages (
  id           TEXT PRIMARY KEY,
  country_code TEXT NOT NULL,
  session_id   TEXT NOT NULL CHECK (length(session_id) BETWEEN 1 AND 120),
  user_id      TEXT REFERENCES users(id) ON DELETE CASCADE, -- NULL = anon session
  role         TEXT NOT NULL CHECK (role IN ('user', 'assistant')),
  text         TEXT NOT NULL CHECK (length(text) BETWEEN 1 AND 8000),
  seq          INTEGER NOT NULL DEFAULT 0,
  created_at   INTEGER NOT NULL,
  expires_at   INTEGER
);
CREATE INDEX idx_ai_assistant_session
  ON ai_assistant_messages(country_code, session_id, created_at, seq);

CREATE TRIGGER trg_ai_assistant_country_insert
BEFORE INSERT ON ai_assistant_messages
WHEN NOT EXISTS (SELECT 1 FROM countries c WHERE c.code = NEW.country_code AND c.is_active = 1)
  OR (NEW.user_id IS NOT NULL AND NOT EXISTS
      (SELECT 1 FROM users u WHERE u.id = NEW.user_id AND u.country_code = NEW.country_code))
BEGIN SELECT RAISE(ABORT, 'country_isolation: ai_assistant_messages'); END;

CREATE TRIGGER trg_ai_assistant_country_update
BEFORE UPDATE OF user_id, country_code ON ai_assistant_messages
WHEN NOT EXISTS (SELECT 1 FROM countries c WHERE c.code = NEW.country_code AND c.is_active = 1)
  OR (NEW.user_id IS NOT NULL AND NOT EXISTS
      (SELECT 1 FROM users u WHERE u.id = NEW.user_id AND u.country_code = NEW.country_code))
BEGIN SELECT RAISE(ABORT, 'country_isolation: ai_assistant_messages'); END;
