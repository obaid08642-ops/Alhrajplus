-- S20 seller dashboard / leads / analytics / import / pro store (free).
-- No payments: nothing here is purchasable; earned referral coins only
-- (0051) remain untouched. Country isolation on every table.

-- Real impressions: one row per (listing, viewer, UTC day) served in
-- browse results. viewer_key is a hash (account id or ip+ua), never raw.
CREATE TABLE IF NOT EXISTS listing_impressions (
  id           TEXT PRIMARY KEY,
  country_code TEXT NOT NULL REFERENCES countries(code),
  listing_id   TEXT NOT NULL REFERENCES listings(id) ON DELETE CASCADE,
  seller_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  viewer_key   TEXT NOT NULL CHECK (length(viewer_key) BETWEEN 16 AND 128),
  day          TEXT NOT NULL CHECK (length(day) = 10),
  created_at   INTEGER NOT NULL,
  UNIQUE (country_code, listing_id, viewer_key, day)
);
CREATE INDEX IF NOT EXISTS idx_listing_impressions_seller_time
  ON listing_impressions(country_code, seller_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_listing_impressions_listing_time
  ON listing_impressions(country_code, listing_id, created_at DESC);
CREATE TRIGGER IF NOT EXISTS trg_listing_impressions_country_insert
BEFORE INSERT ON listing_impressions
WHEN NOT EXISTS (
  SELECT 1 FROM listings l
   WHERE l.id = NEW.listing_id AND l.country_code = NEW.country_code
     AND l.seller_id = NEW.seller_id
)
BEGIN
  SELECT RAISE(ABORT, 'country_isolation: impression listing/seller mismatch');
END;

-- Unified-lead follow-up state (leads themselves are derived live from
-- chats/offers/questions/comments/contact-reveals/trade-ins; only the
-- seller's own triage state is stored, keyed by the derived lead_key).
CREATE TABLE IF NOT EXISTS seller_lead_states (
  country_code TEXT NOT NULL REFERENCES countries(code),
  seller_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  lead_key     TEXT NOT NULL CHECK (length(lead_key) BETWEEN 3 AND 200),
  listing_id   TEXT REFERENCES listings(id) ON DELETE CASCADE,
  status       TEXT NOT NULL DEFAULT 'new'
               CHECK (status IN ('new','contacted','qualified','closed','spam')),
  note         TEXT CHECK (note IS NULL OR length(note) <= 500),
  updated_at   INTEGER NOT NULL,
  PRIMARY KEY (country_code, seller_id, lead_key)
);
CREATE INDEX IF NOT EXISTS idx_seller_lead_states_seller
  ON seller_lead_states(country_code, seller_id, status, updated_at DESC);

-- Free store team: owner / manager / editor / responder.
CREATE TABLE IF NOT EXISTS seller_team_members (
  id           TEXT PRIMARY KEY,
  country_code TEXT NOT NULL REFERENCES countries(code),
  owner_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  member_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role         TEXT NOT NULL CHECK (role IN ('manager','editor','responder')),
  status       TEXT NOT NULL DEFAULT 'invited'
               CHECK (status IN ('invited','active','revoked')),
  invited_by   TEXT NOT NULL REFERENCES users(id),
  created_at   INTEGER NOT NULL,
  updated_at   INTEGER NOT NULL,
  UNIQUE (country_code, owner_id, member_id),
  CHECK (owner_id <> member_id)
);
CREATE INDEX IF NOT EXISTS idx_seller_team_owner
  ON seller_team_members(country_code, owner_id, status);
CREATE INDEX IF NOT EXISTS idx_seller_team_member
  ON seller_team_members(country_code, member_id, status);
CREATE TRIGGER IF NOT EXISTS trg_seller_team_country_insert
BEFORE INSERT ON seller_team_members
WHEN NOT EXISTS (
  SELECT 1 FROM users u WHERE u.id = NEW.owner_id
    AND u.country_code = NEW.country_code
) OR NOT EXISTS (
  SELECT 1 FROM users u WHERE u.id = NEW.member_id
    AND u.country_code = NEW.country_code
)
BEGIN
  SELECT RAISE(ABORT, 'country_isolation: team member country mismatch');
END;

CREATE TABLE IF NOT EXISTS seller_team_audit (
  id           TEXT PRIMARY KEY,
  country_code TEXT NOT NULL REFERENCES countries(code),
  owner_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  actor_id     TEXT NOT NULL REFERENCES users(id),
  member_id    TEXT,
  action       TEXT NOT NULL CHECK (length(action) BETWEEN 3 AND 64),
  detail_json  TEXT NOT NULL DEFAULT '{}' CHECK (length(detail_json) <= 2000),
  created_at   INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_seller_team_audit_owner
  ON seller_team_audit(country_code, owner_id, created_at DESC);

-- Import runs: preview/commit report (per-row errors) is persisted so
-- web/mobile can re-download the exact report after the fact.
CREATE TABLE IF NOT EXISTS seller_import_runs (
  id           TEXT PRIMARY KEY,
  country_code TEXT NOT NULL REFERENCES countries(code),
  seller_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  mode         TEXT NOT NULL CHECK (mode IN ('preview','commit')),
  total        INTEGER NOT NULL DEFAULT 0 CHECK (total >= 0),
  valid        INTEGER NOT NULL DEFAULT 0 CHECK (valid >= 0),
  invalid      INTEGER NOT NULL DEFAULT 0 CHECK (invalid >= 0),
  created_n    INTEGER NOT NULL DEFAULT 0 CHECK (created_n >= 0),
  updated_n    INTEGER NOT NULL DEFAULT 0 CHECK (updated_n >= 0),
  deleted_n    INTEGER NOT NULL DEFAULT 0 CHECK (deleted_n >= 0),
  rejected_n   INTEGER NOT NULL DEFAULT 0 CHECK (rejected_n >= 0),
  report_json  TEXT NOT NULL DEFAULT '[]' CHECK (length(report_json) <= 500000),
  created_at   INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_seller_import_runs_seller
  ON seller_import_runs(country_code, seller_id, created_at DESC);

-- Old store slugs keep resolving (redirect to the current slug) after
-- a rename; a slug once used in a country is never handed to another
-- seller in that country (checked at save time in groupa).
CREATE TABLE IF NOT EXISTS store_slug_history (
  country_code TEXT NOT NULL REFERENCES countries(code),
  slug         TEXT NOT NULL CHECK (length(slug) BETWEEN 2 AND 120),
  user_id      TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at   INTEGER NOT NULL,
  PRIMARY KEY (country_code, slug)
);
CREATE INDEX IF NOT EXISTS idx_store_slug_history_user
  ON store_slug_history(country_code, user_id);
