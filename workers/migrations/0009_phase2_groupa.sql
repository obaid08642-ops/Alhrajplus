-- Alhrajplus D1 migration 0009: Phase 2 remainder group A
-- (users/me cars 9, listing-drafts 6, possession-renewals /
-- price-drop-schedules / search-event / storefront 4, vacation 3).
--
-- 1. user_cars + user_car_records: «ملف سيارتي» owner-only car file.
--    Plate/VIN are private owner fields, never in list/summary views
--    and never copied into a sell draft (app layer). Records are a
--    child table (not a JSON array) so add/delete stay atomic and the
--    500-record cap is a COUNT inside the insert statement.
--    client_id makes a retried create idempotent per (user, country).
-- 2. listing_drafts: resumable autosave drafts. Payload is one JSON
--    document of whitelisted fields (app layer strips server-owned
--    keys, VIN/IMEI never persist). client_draft_id retry and the
--    single edit draft per (user, listing) are unique-index backed;
--    publish is a lease (status publishing + publishing_started_at)
--    and success tombstones the row with published_listing_id +
--    publish_key so a retry returns the same listing.
-- 3. price_drop_schedules: UNIFIED contract (integration 2026-12-21).
--    Group A reads it (GET /users/me/price-drop-schedules), group B
--    writes it (PUT/GET/DELETE /listings/{id}/price-drop-schedule
--    + pause/resume). The writer's legacy contract wins: pct integer
--    1..30, interval 1..30 days, floor price REQUIRED and > 0, at most
--    one LIVE (active/paused) schedule per listing (partial unique
--    index in 0010; cancelled/completed history rows may coexist, so
--    listing_id is NOT unique here). 0010 must not recreate this table.
-- 4. listings.possession_badge_expires_at / possession_verified_at:
--    read by GET /users/me/possession-renewals; the possession
--    challenge slice stamps them. NULL badge = renewal due (legacy).
-- 5. user_vacation_modes + listings.vacation_paused: vacation pauses
--    exactly the listings it flagged, resume touches only those.
-- 6. user_last_search: ONE last-search row per (user, country) for
--    re-engagement (legacy upsert); distinct from the anonymized
--    trending search_events table (0005).
-- 7. user_storefronts: seller storefront card, slug unique PER
--    COUNTRY (isolation: the same slug may exist in another market).
--
-- Every table carries country_code and a trigger refusing any row
-- whose country differs from its account (and listing/car where
-- linked): DB-enforced isolation, not app-only.

CREATE TABLE user_cars (
  id                       TEXT PRIMARY KEY,
  country_code             TEXT NOT NULL REFERENCES countries(code),
  user_id                  TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  client_id                TEXT,
  brand                    TEXT NOT NULL CHECK (length(trim(brand)) BETWEEN 1 AND 80),
  model                    TEXT NOT NULL CHECK (length(trim(model)) BETWEEN 1 AND 80),
  trim                     TEXT,
  year                     INTEGER NOT NULL CHECK (year BETWEEN 1920 AND 2027),
  color                    TEXT,
  nickname                 TEXT,
  photo_url                TEXT,
  plate                    TEXT,
  vin                      TEXT,
  mileage_km               INTEGER CHECK (mileage_km IS NULL OR mileage_km BETWEEN 0 AND 5000000),
  transmission             TEXT CHECK (transmission IS NULL OR transmission IN ('automatic', 'manual')),
  fuel_type                TEXT CHECK (fuel_type IS NULL OR fuel_type IN ('petrol', 'diesel', 'hybrid', 'electric', 'phev')),
  documents_json           TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(documents_json)),
  next_service_date        TEXT,
  next_service_mileage_km  INTEGER CHECK (next_service_mileage_km IS NULL OR next_service_mileage_km BETWEEN 0 AND 5000000),
  share_enabled            INTEGER NOT NULL DEFAULT 0 CHECK (share_enabled IN (0, 1)),
  -- SHA-256 hex of the share token only (group C report contract);
  -- the raw token is shown to the owner once at mint/rotate time and
  -- is never stored. No plaintext share_token column exists.
  share_token_hash         TEXT,
  deleted_at               INTEGER,
  listing_id               TEXT REFERENCES listings(id),
  created_at               INTEGER NOT NULL,
  updated_at               INTEGER NOT NULL,
  UNIQUE (id, country_code)
);
CREATE UNIQUE INDEX uq_user_cars_client
  ON user_cars(user_id, country_code, client_id) WHERE client_id IS NOT NULL;
CREATE INDEX idx_user_cars_owner
  ON user_cars(country_code, user_id, updated_at DESC, id DESC);

CREATE TRIGGER trg_user_cars_country_insert
BEFORE INSERT ON user_cars
WHEN NOT EXISTS (
  SELECT 1 FROM users u
   WHERE u.id = NEW.user_id AND u.country_code = NEW.country_code
)
BEGIN
  SELECT RAISE(ABORT, 'country_isolation: car file country must match account country');
END;
CREATE TRIGGER trg_user_cars_country_update
BEFORE UPDATE OF user_id, country_code ON user_cars
WHEN NOT EXISTS (
  SELECT 1 FROM users u
   WHERE u.id = NEW.user_id AND u.country_code = NEW.country_code
)
BEGIN
  SELECT RAISE(ABORT, 'country_isolation: car file country must match account country');
END;

CREATE TABLE user_car_records (
  id            TEXT PRIMARY KEY,
  country_code  TEXT NOT NULL REFERENCES countries(code),
  car_id        TEXT NOT NULL REFERENCES user_cars(id) ON DELETE CASCADE,
  user_id       TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  client_id     TEXT,
  kind          TEXT NOT NULL CHECK (kind IN ('service', 'repair', 'accident', 'mileage', 'document', 'other')),
  record_date   TEXT NOT NULL,
  title         TEXT NOT NULL DEFAULT '',
  notes         TEXT,
  mileage_km    INTEGER CHECK (mileage_km IS NULL OR mileage_km BETWEEN 0 AND 5000000),
  cost          REAL CHECK (cost IS NULL OR cost BETWEEN 0 AND 100000000),
  currency      TEXT,
  receipt_url   TEXT,
  severity      TEXT CHECK (severity IS NULL OR severity IN ('minor', 'major')),
  created_at    INTEGER NOT NULL,
  UNIQUE (id, country_code)
);
CREATE UNIQUE INDEX uq_user_car_records_client
  ON user_car_records(car_id, client_id) WHERE client_id IS NOT NULL;
CREATE INDEX idx_user_car_records_car
  ON user_car_records(country_code, car_id, record_date DESC, id DESC);

CREATE TRIGGER trg_user_car_records_country_insert
BEFORE INSERT ON user_car_records
WHEN NOT EXISTS (
  SELECT 1 FROM user_cars c
   WHERE c.id = NEW.car_id AND c.country_code = NEW.country_code
     AND c.user_id = NEW.user_id
)
BEGIN
  SELECT RAISE(ABORT, 'country_isolation: car record country must match car file and owner');
END;
CREATE TRIGGER trg_user_car_records_country_update
BEFORE UPDATE OF car_id, user_id, country_code ON user_car_records
WHEN NOT EXISTS (
  SELECT 1 FROM user_cars c
   WHERE c.id = NEW.car_id AND c.country_code = NEW.country_code
     AND c.user_id = NEW.user_id
)
BEGIN
  SELECT RAISE(ABORT, 'country_isolation: car record country must match car file and owner');
END;

CREATE TABLE listing_drafts (
  id                       TEXT PRIMARY KEY,
  country_code             TEXT NOT NULL REFERENCES countries(code),
  user_id                  TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind                     TEXT NOT NULL DEFAULT 'create' CHECK (kind IN ('create', 'edit')),
  listing_id               TEXT REFERENCES listings(id),
  client_draft_id          TEXT,
  status                   TEXT NOT NULL DEFAULT 'active'
                           CHECK (status IN ('active', 'publishing', 'published')),
  version                  INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  payload_json             TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(payload_json)),
  publish_key              TEXT,
  published_listing_id     TEXT REFERENCES listings(id),
  publishing_started_at    INTEGER,
  base_listing_updated_at  INTEGER,
  last_publish_error       TEXT,
  created_at               INTEGER NOT NULL,
  updated_at               INTEGER NOT NULL,
  expires_at               INTEGER NOT NULL,
  UNIQUE (id, country_code),
  CHECK (kind = 'create' OR listing_id IS NOT NULL)
);
CREATE UNIQUE INDEX uq_listing_drafts_client
  ON listing_drafts(user_id, client_draft_id) WHERE client_draft_id IS NOT NULL;
CREATE UNIQUE INDEX uq_listing_drafts_edit
  ON listing_drafts(user_id, listing_id)
  WHERE kind = 'edit' AND status IN ('active', 'publishing');
CREATE INDEX idx_listing_drafts_owner
  ON listing_drafts(country_code, user_id, status, updated_at DESC, id DESC);

CREATE TRIGGER trg_listing_drafts_country_insert
BEFORE INSERT ON listing_drafts
WHEN NOT EXISTS (
  SELECT 1 FROM users u
   WHERE u.id = NEW.user_id AND u.country_code = NEW.country_code
) OR (NEW.listing_id IS NOT NULL AND NOT EXISTS (
  SELECT 1 FROM listings l
   WHERE l.id = NEW.listing_id AND l.country_code = NEW.country_code
     AND l.seller_id = NEW.user_id
))
BEGIN
  SELECT RAISE(ABORT, 'country_isolation: draft country must match account and listing');
END;
CREATE TRIGGER trg_listing_drafts_country_update
BEFORE UPDATE OF user_id, listing_id, country_code ON listing_drafts
WHEN NOT EXISTS (
  SELECT 1 FROM users u
   WHERE u.id = NEW.user_id AND u.country_code = NEW.country_code
) OR (NEW.listing_id IS NOT NULL AND NOT EXISTS (
  SELECT 1 FROM listings l
   WHERE l.id = NEW.listing_id AND l.country_code = NEW.country_code
     AND l.seller_id = NEW.user_id
))
BEGIN
  SELECT RAISE(ABORT, 'country_isolation: draft country must match account and listing');
END;

CREATE TABLE price_drop_schedules (
  id               TEXT PRIMARY KEY,
  country_code     TEXT NOT NULL REFERENCES countries(code),
  listing_id       TEXT NOT NULL REFERENCES listings(id) ON DELETE CASCADE,
  user_id          TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  pct              INTEGER NOT NULL CHECK (pct BETWEEN 1 AND 30),
  interval_days    INTEGER NOT NULL CHECK (interval_days BETWEEN 1 AND 30),
  floor_price_minor INTEGER NOT NULL CHECK (floor_price_minor > 0),
  status           TEXT NOT NULL DEFAULT 'active'
                   CHECK (status IN ('active', 'paused', 'completed', 'cancelled')),
  pause_reason     TEXT,
  next_drop_at     INTEGER,
  drops_json       TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(drops_json)),
  created_at       INTEGER NOT NULL,
  updated_at       INTEGER NOT NULL,
  UNIQUE (id, country_code)
);
CREATE INDEX idx_price_drop_schedules_owner
  ON price_drop_schedules(country_code, user_id, status, next_drop_at ASC, id ASC);

CREATE TRIGGER trg_price_drop_schedules_country_insert
BEFORE INSERT ON price_drop_schedules
WHEN NOT EXISTS (
  SELECT 1 FROM listings l
   WHERE l.id = NEW.listing_id AND l.country_code = NEW.country_code
     AND l.seller_id = NEW.user_id
)
BEGIN
  SELECT RAISE(ABORT, 'country_isolation: price drop schedule country must match listing and owner');
END;
CREATE TRIGGER trg_price_drop_schedules_country_update
BEFORE UPDATE OF listing_id, user_id, country_code ON price_drop_schedules
WHEN NOT EXISTS (
  SELECT 1 FROM listings l
   WHERE l.id = NEW.listing_id AND l.country_code = NEW.country_code
     AND l.seller_id = NEW.user_id
)
BEGIN
  SELECT RAISE(ABORT, 'country_isolation: price drop schedule country must match listing and owner');
END;

ALTER TABLE listings ADD COLUMN possession_badge_expires_at INTEGER;
ALTER TABLE listings ADD COLUMN possession_verified_at INTEGER;
ALTER TABLE listings ADD COLUMN vacation_paused INTEGER NOT NULL DEFAULT 0
  CHECK (vacation_paused IN (0, 1));
CREATE INDEX idx_listings_possession_renewal
  ON listings(country_code, seller_id, status, possession_badge_expires_at);

CREATE TABLE user_vacation_modes (
  user_id             TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  country_code        TEXT NOT NULL REFERENCES countries(code),
  active              INTEGER NOT NULL DEFAULT 0 CHECK (active IN (0, 1)),
  starts_at           INTEGER,
  ends_at             INTEGER,
  message             TEXT NOT NULL DEFAULT '',
  pause_notifications INTEGER NOT NULL DEFAULT 1 CHECK (pause_notifications IN (0, 1)),
  paused_count        INTEGER NOT NULL DEFAULT 0 CHECK (paused_count >= 0),
  ended_at            INTEGER,
  created_at          INTEGER NOT NULL,
  updated_at          INTEGER NOT NULL,
  PRIMARY KEY (user_id, country_code)
);

CREATE TRIGGER trg_user_vacation_modes_country_insert
BEFORE INSERT ON user_vacation_modes
WHEN NOT EXISTS (
  SELECT 1 FROM users u
   WHERE u.id = NEW.user_id AND u.country_code = NEW.country_code
)
BEGIN
  SELECT RAISE(ABORT, 'country_isolation: vacation country must match account country');
END;
CREATE TRIGGER trg_user_vacation_modes_country_update
BEFORE UPDATE OF user_id, country_code ON user_vacation_modes
WHEN NOT EXISTS (
  SELECT 1 FROM users u
   WHERE u.id = NEW.user_id AND u.country_code = NEW.country_code
)
BEGIN
  SELECT RAISE(ABORT, 'country_isolation: vacation country must match account country');
END;

CREATE TABLE user_last_search (
  user_id       TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  country_code  TEXT NOT NULL REFERENCES countries(code),
  query         TEXT NOT NULL DEFAULT '',
  category      TEXT NOT NULL DEFAULT '',
  city          TEXT NOT NULL DEFAULT '',
  results_count INTEGER NOT NULL DEFAULT 0 CHECK (results_count BETWEEN 0 AND 1000000),
  reminded      INTEGER NOT NULL DEFAULT 0 CHECK (reminded IN (0, 1)),
  created_at    INTEGER NOT NULL,
  updated_at    INTEGER NOT NULL,
  PRIMARY KEY (user_id, country_code)
);

CREATE TRIGGER trg_user_last_search_country_insert
BEFORE INSERT ON user_last_search
WHEN NOT EXISTS (
  SELECT 1 FROM users u
   WHERE u.id = NEW.user_id AND u.country_code = NEW.country_code
)
BEGIN
  SELECT RAISE(ABORT, 'country_isolation: last search country must match account country');
END;
CREATE TRIGGER trg_user_last_search_country_update
BEFORE UPDATE OF user_id, country_code ON user_last_search
WHEN NOT EXISTS (
  SELECT 1 FROM users u
   WHERE u.id = NEW.user_id AND u.country_code = NEW.country_code
)
BEGIN
  SELECT RAISE(ABORT, 'country_isolation: last search country must match account country');
END;

CREATE TABLE user_storefronts (
  user_id          TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  country_code     TEXT NOT NULL REFERENCES countries(code),
  store_name       TEXT NOT NULL DEFAULT '',
  store_slug       TEXT NOT NULL DEFAULT '',
  store_description TEXT NOT NULL DEFAULT '',
  store_logo       TEXT,
  store_cover      TEXT,
  business_hours_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(business_hours_json)),
  created_at       INTEGER NOT NULL,
  updated_at       INTEGER NOT NULL,
  UNIQUE (user_id, country_code)
);
CREATE UNIQUE INDEX uq_user_storefronts_slug
  ON user_storefronts(country_code, store_slug) WHERE store_slug <> '';

CREATE TRIGGER trg_user_storefronts_country_insert
BEFORE INSERT ON user_storefronts
WHEN NOT EXISTS (
  SELECT 1 FROM users u
   WHERE u.id = NEW.user_id AND u.country_code = NEW.country_code
)
BEGIN
  SELECT RAISE(ABORT, 'country_isolation: storefront country must match account country');
END;
CREATE TRIGGER trg_user_storefronts_country_update
BEFORE UPDATE OF user_id, country_code ON user_storefronts
WHEN NOT EXISTS (
  SELECT 1 FROM users u
   WHERE u.id = NEW.user_id AND u.country_code = NEW.country_code
)
BEGIN
  SELECT RAISE(ABORT, 'country_isolation: storefront country must match account country');
END;
