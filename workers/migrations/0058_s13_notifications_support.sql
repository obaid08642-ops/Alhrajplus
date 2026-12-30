-- S13 notifications/support/deep-links (2026-12-30).
-- Support tickets gain assignment, SLA clocks (first response +
-- resolution, set from priority at creation), escalation tracking and
-- attachments; account-ban appeals get their own table so a banned
-- user has a real, auditable path back. All free: no payment,
-- wallet or paid-priority surface is created here. Earned referral
-- coins (0051) are untouched.
-- Number 0058 follows 0057 (S12, merged #708); S11 had no migration.

ALTER TABLE support_tickets ADD COLUMN assigned_to TEXT REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE support_tickets ADD COLUMN first_response_due_at INTEGER;
ALTER TABLE support_tickets ADD COLUMN resolution_due_at INTEGER;
ALTER TABLE support_tickets ADD COLUMN first_responded_at INTEGER;
ALTER TABLE support_tickets ADD COLUMN resolved_at INTEGER;
ALTER TABLE support_tickets ADD COLUMN escalated_at INTEGER;
ALTER TABLE support_tickets ADD COLUMN escalation_level INTEGER NOT NULL DEFAULT 0
  CHECK (escalation_level BETWEEN 0 AND 3);
ALTER TABLE support_tickets ADD COLUMN internal_note TEXT
  CHECK (internal_note IS NULL OR length(internal_note) <= 2000);

CREATE INDEX idx_support_tickets_assignee
  ON support_tickets(country_code, assigned_to, status, updated_at DESC);
CREATE INDEX idx_support_tickets_sla
  ON support_tickets(country_code, status, first_response_due_at, resolution_due_at);

-- Attachments reference an already-uploaded, ready media_assets row
-- (scope 'chat' = the existing private-media scope: owner/admin
-- read only, never guest/public; a new scope value would need a
-- media_assets table rebuild to widen its CHECK, out of S13 scope). The ticket view
-- never exposes the raw object URL; bytes are reached through the
-- ticket-scoped attachment endpoint after an ownership/admin check.
CREATE TABLE support_ticket_attachments (
  id           TEXT PRIMARY KEY,
  country_code TEXT NOT NULL,
  ticket_id    TEXT NOT NULL REFERENCES support_tickets(id) ON DELETE CASCADE,
  message_id   TEXT REFERENCES support_ticket_messages(id) ON DELETE SET NULL,
  uploader_id  TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  media_id     TEXT NOT NULL REFERENCES media_assets(id) ON DELETE CASCADE,
  file_name    TEXT NOT NULL DEFAULT '' CHECK (length(file_name) <= 180),
  created_at   INTEGER NOT NULL
);
CREATE INDEX idx_support_attachments_ticket
  ON support_ticket_attachments(country_code, ticket_id, created_at, id);
CREATE UNIQUE INDEX uq_support_attachments_media
  ON support_ticket_attachments(ticket_id, media_id);

CREATE TRIGGER trg_support_attachments_country_insert
BEFORE INSERT ON support_ticket_attachments
WHEN NOT EXISTS (SELECT 1 FROM support_tickets t
                  WHERE t.id = NEW.ticket_id AND t.country_code = NEW.country_code)
  OR NOT EXISTS (SELECT 1 FROM media_assets m
                  WHERE m.id = NEW.media_id AND m.country_code = NEW.country_code
                    AND m.owner_id = NEW.uploader_id AND m.status = 'ready'
                    AND m.scope = 'chat')
BEGIN SELECT RAISE(ABORT, 'country_isolation: support_ticket_attachments'); END;

-- Account-ban appeals: one pending appeal per user; decided appeals
-- stay as history. Approval unbans in the same handler transaction
-- path; rejection keeps the ban and records the reason shown to the
-- user. No fee, no paid expedite.
CREATE TABLE account_ban_appeals (
  id            TEXT PRIMARY KEY,
  country_code  TEXT NOT NULL,
  user_id       TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  reason        TEXT NOT NULL CHECK (length(trim(reason)) BETWEEN 10 AND 2000),
  status        TEXT NOT NULL DEFAULT 'pending'
                CHECK (status IN ('pending', 'approved', 'rejected')),
  decided_by    TEXT REFERENCES users(id) ON DELETE SET NULL,
  decision_note TEXT CHECK (decision_note IS NULL OR length(decision_note) <= 1000),
  created_at    INTEGER NOT NULL,
  decided_at    INTEGER
);
CREATE UNIQUE INDEX uq_ban_appeals_pending
  ON account_ban_appeals(user_id) WHERE status = 'pending';
CREATE INDEX idx_ban_appeals_queue
  ON account_ban_appeals(country_code, status, created_at);

CREATE TRIGGER trg_ban_appeals_country_insert
BEFORE INSERT ON account_ban_appeals
WHEN NOT EXISTS (SELECT 1 FROM users u
                  WHERE u.id = NEW.user_id AND u.country_code = NEW.country_code)
BEGIN SELECT RAISE(ABORT, 'country_isolation: account_ban_appeals'); END;
