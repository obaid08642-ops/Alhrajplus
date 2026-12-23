-- Gap routes (2026-12-22 re-audit): the 23 client-called FastAPI routes
-- with no Workers handler (PUT /users/me, price-alerts, watches,
-- locations/admin, licence-declaration, trust/verification,
-- risk-preview, seriousness, notifications/settings) plus the two
-- admin ops siblings (locations import, cache stats).
-- Country is the partition key on every new table. Prices are minor
-- units like the rest of Workers; handlers convert to/from the legacy
-- major-unit floats at the boundary. No money/payment columns: price
-- alerts and watches only record a notification target.

CREATE TABLE price_alerts (
  id                  TEXT PRIMARY KEY,
  user_id             TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  listing_id          TEXT NOT NULL REFERENCES listings(id) ON DELETE CASCADE,
  country_code        TEXT NOT NULL REFERENCES countries(code),
  target_price_minor  INTEGER NOT NULL CHECK (target_price_minor > 0),
  current_price_minor INTEGER CHECK (current_price_minor IS NULL OR current_price_minor >= 0),
  title               TEXT NOT NULL DEFAULT '' CHECK (length(title) <= 200),
  currency_code       TEXT CHECK (currency_code IS NULL OR length(currency_code) = 3),
  created_at          INTEGER NOT NULL,
  updated_at          INTEGER NOT NULL,
  UNIQUE (user_id, listing_id, country_code)
);
CREATE INDEX idx_price_alerts_user ON price_alerts(user_id, country_code, created_at DESC);
CREATE INDEX idx_price_alerts_listing ON price_alerts(listing_id, country_code);

CREATE TABLE watches (
  id                TEXT PRIMARY KEY,
  user_id           TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  listing_id        TEXT NOT NULL REFERENCES listings(id) ON DELETE CASCADE,
  country_code      TEXT NOT NULL REFERENCES countries(code),
  target_price_minor INTEGER CHECK (target_price_minor IS NULL OR target_price_minor > 0),
  last_price_minor  INTEGER CHECK (last_price_minor IS NULL OR last_price_minor >= 0),
  active            INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
  created_at        INTEGER NOT NULL,
  updated_at        INTEGER NOT NULL,
  UNIQUE (user_id, listing_id, country_code)
);
CREATE INDEX idx_watches_user ON watches(user_id, country_code, created_at DESC);
CREATE INDEX idx_watches_listing ON watches(listing_id, country_code);

-- Licence declaration: masked + one-way hash only, exactly like
-- FastAPI (the full number is never stored). A new declaration resets
-- verified_at/verified_by/review_status in the handler.
CREATE TABLE licence_declarations (
  user_id            TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  country_code       TEXT NOT NULL REFERENCES countries(code),
  licence_type       TEXT NOT NULL CHECK (licence_type IN ('commercial', 'real_estate', 'dealer', 'other')),
  number_masked      TEXT NOT NULL CHECK (length(number_masked) BETWEEN 3 AND 16),
  number_hash        TEXT NOT NULL CHECK (length(number_hash) = 64),
  declared_expires_at INTEGER,
  declared_at        INTEGER NOT NULL,
  verified_at        INTEGER,
  verified_by        TEXT REFERENCES users(id),
  review_status      TEXT CHECK (review_status IS NULL OR review_status IN ('pending', 'approved', 'rejected')),
  updated_at         INTEGER NOT NULL
);
CREATE INDEX idx_licence_decl_country ON licence_declarations(country_code, review_status, declared_at DESC);

-- Seriousness appeals: one OPEN appeal per (user, country, event).
-- Decided appeals stay on record; an accepted one excludes the event
-- from the explained score (handler-enforced, weights public).
CREATE TABLE seriousness_appeals (
  id            TEXT PRIMARY KEY,
  user_id       TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  country_code  TEXT NOT NULL REFERENCES countries(code),
  event_key     TEXT NOT NULL CHECK (length(event_key) BETWEEN 3 AND 160),
  reason        TEXT NOT NULL CHECK (length(reason) BETWEEN 1 AND 1000),
  status        TEXT NOT NULL DEFAULT 'pending'
                CHECK (status IN ('pending', 'accepted', 'rejected')),
  decision_note TEXT CHECK (decision_note IS NULL OR length(decision_note) <= 500),
  decided_by    TEXT REFERENCES users(id),
  decided_at    INTEGER,
  created_at    INTEGER NOT NULL,
  updated_at    INTEGER NOT NULL
);
CREATE UNIQUE INDEX uq_seriousness_appeal_open
  ON seriousness_appeals(user_id, country_code, event_key) WHERE status = 'pending';
CREATE INDEX idx_seriousness_appeals_user
  ON seriousness_appeals(user_id, country_code, created_at DESC);

-- Locations admin CRUD: aliases/population/kind/needs_parent/
-- former_parent_id already landed in 0026; only the admin-edit flag
-- and the materialized ancestor path are new here.
ALTER TABLE locations ADD COLUMN admin_edited INTEGER NOT NULL DEFAULT 0
  CHECK (admin_edited IN (0, 1));
ALTER TABLE locations ADD COLUMN path_ids_json TEXT NOT NULL DEFAULT '[]'
  CHECK (json_valid(path_ids_json));
