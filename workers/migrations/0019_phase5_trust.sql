-- Phase 5 group B (trust / fraud / reports / support), 2026-12-21.
--
-- Builds on 0001 reports/blocks/audit_log (not redefined). Adds:
--   * reports.severity / sla_due_at / updated_at (triage SLA),
--   * listing_appeals (owner appeals a rejected/hidden listing;
--     group C seller dashboard already counts this table by name),
--   * trust_vouches (trust circle), fraud_alerts (human-review queue),
--   * trust_identity_verifications (KYC flag rows; READ-ONLY here --
--     KYC activation is OFF, no route in this group grants a row),
--   * contact_messages (guest-ok), support_tickets(+messages),
--   * waitlist_entries (guest-ok via one-time delete token hash).
--
-- Fraud honesty: an alert is a queue row for a human. Nothing here
-- bans/suspends a user or hides a listing automatically; users.status
-- and listings.status are never written by scoring code.
--
-- Isolation: every table carries country_code plus triggers refusing
-- rows whose account/listing country differs, and guest rows must
-- name a seeded active country. Cross-country writes fail in the DB
-- even if a handler is buggy.

ALTER TABLE reports ADD COLUMN severity TEXT NOT NULL DEFAULT 'medium'
  CHECK (severity IN ('low', 'medium', 'high'));
ALTER TABLE reports ADD COLUMN sla_due_at INTEGER;
ALTER TABLE reports ADD COLUMN updated_at INTEGER;
CREATE INDEX idx_reports_reporter ON reports(reporter_id, country_code, created_at DESC);

-- ---------------------------------------------------------------------------
-- Listing appeals: one pending appeal per listing (dedupe), owner only.
-- ---------------------------------------------------------------------------
CREATE TABLE listing_appeals (
  id           TEXT PRIMARY KEY,
  country_code TEXT NOT NULL,
  listing_id   TEXT NOT NULL REFERENCES listings(id) ON DELETE CASCADE,
  user_id      TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  reason       TEXT NOT NULL CHECK (length(trim(reason)) BETWEEN 1 AND 2000),
  status       TEXT NOT NULL DEFAULT 'pending'
               CHECK (status IN ('pending', 'approved', 'rejected')),
  decided_by   TEXT REFERENCES users(id),
  decided_at   INTEGER,
  created_at   INTEGER NOT NULL,
  updated_at   INTEGER NOT NULL
);
CREATE UNIQUE INDEX uq_listing_appeals_pending
  ON listing_appeals(listing_id) WHERE status = 'pending';
CREATE INDEX idx_listing_appeals_queue
  ON listing_appeals(country_code, status, created_at);
CREATE INDEX idx_listing_appeals_user
  ON listing_appeals(user_id, country_code, status);

CREATE TRIGGER trg_listing_appeals_country_insert
BEFORE INSERT ON listing_appeals
WHEN NOT EXISTS (
       SELECT 1 FROM listings l
        WHERE l.id = NEW.listing_id AND l.country_code = NEW.country_code
          AND l.seller_id = NEW.user_id)
  OR NOT EXISTS (SELECT 1 FROM users u
                  WHERE u.id = NEW.user_id AND u.country_code = NEW.country_code)
BEGIN SELECT RAISE(ABORT, 'country_isolation: listing_appeals'); END;

CREATE TRIGGER trg_listing_appeals_country_update
BEFORE UPDATE OF listing_id, user_id, country_code ON listing_appeals
WHEN NOT EXISTS (
       SELECT 1 FROM listings l
        WHERE l.id = NEW.listing_id AND l.country_code = NEW.country_code
          AND l.seller_id = NEW.user_id)
  OR NOT EXISTS (SELECT 1 FROM users u
                  WHERE u.id = NEW.user_id AND u.country_code = NEW.country_code)
BEGIN SELECT RAISE(ABORT, 'country_isolation: listing_appeals'); END;

-- ---------------------------------------------------------------------------
-- Trust circle vouches. One row per (voucher, vouched) pair.
-- ---------------------------------------------------------------------------
CREATE TABLE trust_vouches (
  voucher_id   TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  vouched_id   TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  country_code TEXT NOT NULL,
  created_at   INTEGER NOT NULL,
  PRIMARY KEY (voucher_id, vouched_id),
  CHECK (voucher_id <> vouched_id)
);
CREATE INDEX idx_trust_vouches_vouched ON trust_vouches(country_code, vouched_id);
CREATE INDEX idx_trust_vouches_voucher ON trust_vouches(country_code, voucher_id);

CREATE TRIGGER trg_trust_vouches_country_insert
BEFORE INSERT ON trust_vouches
WHEN NOT EXISTS (SELECT 1 FROM users u
                  WHERE u.id = NEW.voucher_id AND u.country_code = NEW.country_code)
  OR NOT EXISTS (SELECT 1 FROM users u
                  WHERE u.id = NEW.vouched_id AND u.country_code = NEW.country_code)
BEGIN SELECT RAISE(ABORT, 'country_isolation: trust_vouches'); END;

CREATE TRIGGER trg_trust_vouches_country_update
BEFORE UPDATE OF voucher_id, vouched_id, country_code ON trust_vouches
WHEN NOT EXISTS (SELECT 1 FROM users u
                  WHERE u.id = NEW.voucher_id AND u.country_code = NEW.country_code)
  OR NOT EXISTS (SELECT 1 FROM users u
                  WHERE u.id = NEW.vouched_id AND u.country_code = NEW.country_code)
BEGIN SELECT RAISE(ABORT, 'country_isolation: trust_vouches'); END;

-- ---------------------------------------------------------------------------
-- Fraud alert queue: explained score snapshot for HUMAN review.
-- One open/reviewing alert per (country, user); re-evaluation updates
-- the snapshot and bumps occurrences instead of spamming the queue.
-- ---------------------------------------------------------------------------
CREATE TABLE fraud_alerts (
  id            TEXT PRIMARY KEY,
  country_code  TEXT NOT NULL,
  user_id       TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind          TEXT NOT NULL DEFAULT 'fraud_score'
                CHECK (length(kind) BETWEEN 1 AND 60),
  severity      TEXT NOT NULL DEFAULT 'medium'
                CHECK (severity IN ('low', 'medium', 'high', 'critical')),
  score         INTEGER NOT NULL CHECK (score BETWEEN 0 AND 100),
  threshold     INTEGER NOT NULL DEFAULT 60 CHECK (threshold BETWEEN 1 AND 100),
  level         TEXT NOT NULL DEFAULT 'medium' CHECK (level IN ('medium', 'high')),
  details_json  TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(details_json)),
  reasons_json  TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(reasons_json)),
  signals_json  TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(signals_json)),
  status        TEXT NOT NULL DEFAULT 'open'
                CHECK (status IN ('open', 'reviewing', 'dismissed', 'actioned')),
  occurrences   INTEGER NOT NULL DEFAULT 1 CHECK (occurrences >= 1),
  first_seen_at INTEGER NOT NULL,
  last_seen_at  INTEGER NOT NULL,
  decided_by    TEXT REFERENCES users(id),
  decided_at    INTEGER,
  created_at    INTEGER NOT NULL,
  updated_at    INTEGER NOT NULL
);
CREATE UNIQUE INDEX uq_fraud_alerts_open
  ON fraud_alerts(country_code, user_id) WHERE status IN ('open', 'reviewing');
CREATE INDEX idx_fraud_alerts_queue
  ON fraud_alerts(country_code, status, score DESC, last_seen_at DESC);

CREATE TRIGGER trg_fraud_alerts_country_insert
BEFORE INSERT ON fraud_alerts
WHEN NOT EXISTS (SELECT 1 FROM users u
                  WHERE u.id = NEW.user_id AND u.country_code = NEW.country_code)
BEGIN SELECT RAISE(ABORT, 'country_isolation: fraud_alerts'); END;

CREATE TRIGGER trg_fraud_alerts_country_update
BEFORE UPDATE OF user_id, country_code ON fraud_alerts
WHEN NOT EXISTS (SELECT 1 FROM users u
                  WHERE u.id = NEW.user_id AND u.country_code = NEW.country_code)
BEGIN SELECT RAISE(ABORT, 'country_isolation: fraud_alerts'); END;

-- ---------------------------------------------------------------------------
-- KYC / identity verification flag rows. Activation is OFF: this group
-- only READS a verified row to show a badge; no route grants one.
-- Rows may only be written by a future owner-approved KYC flow/admin.
-- ---------------------------------------------------------------------------
CREATE TABLE trust_identity_verifications (
  id           TEXT PRIMARY KEY,
  country_code TEXT NOT NULL,
  user_id      TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind         TEXT NOT NULL CHECK (kind IN ('identity', 'licence')),
  status       TEXT NOT NULL DEFAULT 'pending'
               CHECK (status IN ('pending', 'verified', 'rejected', 'expired')),
  verified_at  INTEGER,
  expires_at   INTEGER,
  created_at   INTEGER NOT NULL,
  updated_at   INTEGER NOT NULL,
  UNIQUE (user_id, kind),
  CHECK (status <> 'verified' OR verified_at IS NOT NULL)
);
CREATE INDEX idx_trust_identity_user
  ON trust_identity_verifications(country_code, user_id, status);

CREATE TRIGGER trg_trust_identity_country_insert
BEFORE INSERT ON trust_identity_verifications
WHEN NOT EXISTS (SELECT 1 FROM users u
                  WHERE u.id = NEW.user_id AND u.country_code = NEW.country_code)
BEGIN SELECT RAISE(ABORT, 'country_isolation: trust_identity_verifications'); END;

CREATE TRIGGER trg_trust_identity_country_update
BEFORE UPDATE OF user_id, country_code ON trust_identity_verifications
WHEN NOT EXISTS (SELECT 1 FROM users u
                  WHERE u.id = NEW.user_id AND u.country_code = NEW.country_code)
BEGIN SELECT RAISE(ABORT, 'country_isolation: trust_identity_verifications'); END;

-- ---------------------------------------------------------------------------
-- Contact form (guest ok, rate-bounded by ip/email hash in app layer).
-- Only hashes of ip/email are kept for rate limiting; the email itself
-- is the reply address the sender supplied for this message.
-- ---------------------------------------------------------------------------
CREATE TABLE contact_messages (
  id           TEXT PRIMARY KEY,
  country_code TEXT NOT NULL,
  user_id      TEXT REFERENCES users(id) ON DELETE SET NULL,
  name         TEXT NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 100),
  email        TEXT NOT NULL CHECK (length(email) BETWEEN 3 AND 254),
  email_hash   TEXT NOT NULL,
  subject      TEXT NOT NULL DEFAULT '' CHECK (length(subject) <= 200),
  category     TEXT NOT NULL DEFAULT 'general'
               CHECK (category IN ('general', 'support', 'report', 'business', 'other')),
  message      TEXT NOT NULL CHECK (length(trim(message)) BETWEEN 1 AND 4000),
  status       TEXT NOT NULL DEFAULT 'open'
               CHECK (status IN ('open', 'answered', 'closed')),
  ip_hash      TEXT,
  created_at   INTEGER NOT NULL,
  updated_at   INTEGER NOT NULL
);
CREATE INDEX idx_contact_queue ON contact_messages(country_code, status, created_at);
CREATE INDEX idx_contact_rate_ip ON contact_messages(ip_hash, created_at DESC);
CREATE INDEX idx_contact_rate_email ON contact_messages(email_hash, created_at DESC);

CREATE TRIGGER trg_contact_country_insert
BEFORE INSERT ON contact_messages
WHEN NOT EXISTS (SELECT 1 FROM countries c
                  WHERE c.code = NEW.country_code AND c.is_active = 1)
  OR (NEW.user_id IS NOT NULL AND NOT EXISTS
      (SELECT 1 FROM users u WHERE u.id = NEW.user_id AND u.country_code = NEW.country_code))
BEGIN SELECT RAISE(ABORT, 'country_isolation: contact_messages'); END;

CREATE TRIGGER trg_contact_country_update
BEFORE UPDATE OF user_id, country_code ON contact_messages
WHEN NOT EXISTS (SELECT 1 FROM countries c
                  WHERE c.code = NEW.country_code AND c.is_active = 1)
  OR (NEW.user_id IS NOT NULL AND NOT EXISTS
      (SELECT 1 FROM users u WHERE u.id = NEW.user_id AND u.country_code = NEW.country_code))
BEGIN SELECT RAISE(ABORT, 'country_isolation: contact_messages'); END;

-- ---------------------------------------------------------------------------
-- Support tickets (auth only; owner-scoped reads/replies).
-- ---------------------------------------------------------------------------
CREATE TABLE support_tickets (
  id           TEXT PRIMARY KEY,
  country_code TEXT NOT NULL,
  user_id      TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  listing_id   TEXT REFERENCES listings(id) ON DELETE SET NULL,
  subject      TEXT NOT NULL CHECK (length(trim(subject)) BETWEEN 1 AND 200),
  category     TEXT NOT NULL DEFAULT 'general'
               CHECK (category IN ('general', 'account', 'listing', 'chat',
                                   'safety', 'technical', 'other')),
  priority     TEXT NOT NULL DEFAULT 'normal'
               CHECK (priority IN ('low', 'normal', 'high')),
  status       TEXT NOT NULL DEFAULT 'open'
               CHECK (status IN ('open', 'waiting_user', 'waiting_support', 'closed')),
  client_id    TEXT,
  created_at   INTEGER NOT NULL,
  updated_at   INTEGER NOT NULL
);
CREATE UNIQUE INDEX uq_support_tickets_client
  ON support_tickets(user_id, country_code, client_id) WHERE client_id IS NOT NULL;
CREATE INDEX idx_support_tickets_owner
  ON support_tickets(country_code, user_id, updated_at DESC);
CREATE INDEX idx_support_tickets_queue
  ON support_tickets(country_code, status, priority, created_at);

CREATE TRIGGER trg_support_tickets_country_insert
BEFORE INSERT ON support_tickets
WHEN NOT EXISTS (SELECT 1 FROM users u
                  WHERE u.id = NEW.user_id AND u.country_code = NEW.country_code)
  OR (NEW.listing_id IS NOT NULL AND NOT EXISTS
      (SELECT 1 FROM listings l
        WHERE l.id = NEW.listing_id AND l.country_code = NEW.country_code))
BEGIN SELECT RAISE(ABORT, 'country_isolation: support_tickets'); END;

CREATE TRIGGER trg_support_tickets_country_update
BEFORE UPDATE OF user_id, listing_id, country_code ON support_tickets
WHEN NOT EXISTS (SELECT 1 FROM users u
                  WHERE u.id = NEW.user_id AND u.country_code = NEW.country_code)
  OR (NEW.listing_id IS NOT NULL AND NOT EXISTS
      (SELECT 1 FROM listings l
        WHERE l.id = NEW.listing_id AND l.country_code = NEW.country_code))
BEGIN SELECT RAISE(ABORT, 'country_isolation: support_tickets'); END;

CREATE TABLE support_ticket_messages (
  id           TEXT PRIMARY KEY,
  country_code TEXT NOT NULL,
  ticket_id    TEXT NOT NULL REFERENCES support_tickets(id) ON DELETE CASCADE,
  author_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  author_role  TEXT NOT NULL DEFAULT 'user'
               CHECK (author_role IN ('user', 'support')),
  message      TEXT NOT NULL CHECK (length(trim(message)) BETWEEN 1 AND 4000),
  created_at   INTEGER NOT NULL
);
CREATE INDEX idx_support_messages_ticket
  ON support_ticket_messages(country_code, ticket_id, created_at, id);

CREATE TRIGGER trg_support_messages_country_insert
BEFORE INSERT ON support_ticket_messages
WHEN NOT EXISTS (SELECT 1 FROM support_tickets t
                  WHERE t.id = NEW.ticket_id AND t.country_code = NEW.country_code)
  OR NOT EXISTS (SELECT 1 FROM users u
                  WHERE u.id = NEW.author_id AND u.country_code = NEW.country_code)
BEGIN SELECT RAISE(ABORT, 'country_isolation: support_ticket_messages'); END;

CREATE TRIGGER trg_support_messages_country_update
BEFORE UPDATE OF ticket_id, author_id, country_code ON support_ticket_messages
WHEN NOT EXISTS (SELECT 1 FROM support_tickets t
                  WHERE t.id = NEW.ticket_id AND t.country_code = NEW.country_code)
  OR NOT EXISTS (SELECT 1 FROM users u
                  WHERE u.id = NEW.author_id AND u.country_code = NEW.country_code)
BEGIN SELECT RAISE(ABORT, 'country_isolation: support_ticket_messages'); END;

-- ---------------------------------------------------------------------------
-- Waitlist (guest ok). Guest rows carry only an email hash + a delete
-- token hash (raw token shown once at create); demand reads are
-- banded aggregates per country, never exact small counts.
-- ---------------------------------------------------------------------------
CREATE TABLE waitlist_entries (
  id              TEXT PRIMARY KEY,
  country_code    TEXT NOT NULL,
  user_id         TEXT REFERENCES users(id) ON DELETE CASCADE,
  email_hash      TEXT,
  delete_token_hash TEXT,
  category        TEXT NOT NULL CHECK (length(trim(category)) BETWEEN 1 AND 80),
  city            TEXT NOT NULL DEFAULT '' CHECK (length(city) <= 120),
  keywords_json   TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(keywords_json)),
  keywords_key    TEXT NOT NULL DEFAULT '',
  max_price_minor INTEGER CHECK (max_price_minor IS NULL OR max_price_minor >= 0),
  status          TEXT NOT NULL DEFAULT 'open'
                  CHECK (status IN ('open', 'notified', 'closed')),
  ip_hash         TEXT,
  created_at      INTEGER NOT NULL,
  updated_at      INTEGER NOT NULL
);
CREATE INDEX idx_waitlist_owner ON waitlist_entries(country_code, user_id, created_at DESC);
CREATE INDEX idx_waitlist_demand
  ON waitlist_entries(country_code, category, city, status, created_at);
CREATE INDEX idx_waitlist_rate_ip ON waitlist_entries(ip_hash, created_at DESC);

CREATE TRIGGER trg_waitlist_country_insert
BEFORE INSERT ON waitlist_entries
WHEN NOT EXISTS (SELECT 1 FROM countries c
                  WHERE c.code = NEW.country_code AND c.is_active = 1)
  OR (NEW.user_id IS NOT NULL AND NOT EXISTS
      (SELECT 1 FROM users u WHERE u.id = NEW.user_id AND u.country_code = NEW.country_code))
BEGIN SELECT RAISE(ABORT, 'country_isolation: waitlist_entries'); END;

CREATE TRIGGER trg_waitlist_country_update
BEFORE UPDATE OF user_id, country_code ON waitlist_entries
WHEN NOT EXISTS (SELECT 1 FROM countries c
                  WHERE c.code = NEW.country_code AND c.is_active = 1)
  OR (NEW.user_id IS NOT NULL AND NOT EXISTS
      (SELECT 1 FROM users u WHERE u.id = NEW.user_id AND u.country_code = NEW.country_code))
BEGIN SELECT RAISE(ABORT, 'country_isolation: waitlist_entries'); END;
