-- Phase 4 remainder group B (inspections / buy-requests / barter /
-- bundle + seller offers / rental + reservations), 2026-12-21.
-- Barter is a read surface over listings.attrs_json (listing_mode /
-- barter.want_category) and needs no table; reservations reuse
-- listing_reservations from 0010 (reserve-request create, Phase 2)
-- and gain the title/history columns the respond surface needs.
-- Everything else is new here. Renumber on raise if 0015 was taken
-- (0014 is the parallel Phase 4 group A slice).
--
-- Owner model throughout: direct classifieds only. Every row records
-- an agreement/intent for an OFFLINE deal between the parties; there
-- is no payment, escrow, shipping, deposit-holding or guarantee
-- column anywhere in this migration, by design.
--
-- Money is integer minor units (price_minor convention from 0001);
-- discount percents stay REAL (legacy float percent 1..90).
-- Isolation rule (total country isolation): every table carries
-- country_code plus seeded-country / parent-country / party-country
-- triggers below, so a cross-country row cannot be written even by
-- a buggy handler. Client dedupe ids are partial-unique per actor:
-- a retried create replays the original row instead of duplicating.

-- Signed joint inspection checklists (legacy inspection_checklists).
-- Creator signs v1; an edit is a new version signed only by the
-- editor (the other signature is discarded, never carried); sign
-- must name the exact version + content_hash shown. In-app
-- acknowledgement only, never a legal e-signature claim.
CREATE TABLE inspection_checklists (
  id              TEXT PRIMARY KEY,
  country_code    TEXT NOT NULL,
  listing_id      TEXT NOT NULL REFERENCES listings(id) ON DELETE CASCADE,
  listing_title   TEXT NOT NULL DEFAULT '',
  category_slug   TEXT NOT NULL DEFAULT 'generic',
  seller_id       TEXT NOT NULL REFERENCES users(id),
  buyer_id        TEXT NOT NULL REFERENCES users(id),
  creator_id      TEXT NOT NULL REFERENCES users(id),
  answers_json    TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(answers_json)),
  notes           TEXT NOT NULL DEFAULT '' CHECK (length(notes) <= 500),
  status          TEXT NOT NULL DEFAULT 'pending_signatures'
                  CHECK (status IN ('pending_signatures', 'completed',
                                    'rejected', 'cancelled', 'expired')),
  version         INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  content_hash    TEXT NOT NULL CHECK (length(content_hash) BETWEEN 16 AND 128),
  signatures_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(signatures_json)),
  client_inspection_id TEXT
                  CHECK (client_inspection_id IS NULL
                         OR length(client_inspection_id) BETWEEN 8 AND 128),
  history_json    TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(history_json)),
  completed_at    INTEGER,
  expires_at      INTEGER NOT NULL,
  created_at      INTEGER NOT NULL,
  updated_at      INTEGER NOT NULL,
  CHECK (seller_id <> buyer_id)
);
CREATE UNIQUE INDEX uq_inspections_creator_client
  ON inspection_checklists(creator_id, client_inspection_id)
  WHERE client_inspection_id IS NOT NULL;
CREATE INDEX idx_inspections_seller
  ON inspection_checklists(country_code, seller_id, status, created_at DESC);
CREATE INDEX idx_inspections_buyer
  ON inspection_checklists(country_code, buyer_id, status, created_at DESC);
CREATE INDEX idx_inspections_listing
  ON inspection_checklists(country_code, listing_id, created_at DESC);

-- Buy requests / wanted posts (legacy buy_requests). Public to
-- same-market sellers; contact patterns are masked at write.
CREATE TABLE buy_requests (
  id              TEXT PRIMARY KEY,
  country_code    TEXT NOT NULL,
  user_id         TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title           TEXT NOT NULL CHECK (length(trim(title)) BETWEEN 3 AND 160),
  category_slug   TEXT NOT NULL,
  subcategory_slug TEXT,
  keywords_json   TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(keywords_json)),
  condition       TEXT NOT NULL DEFAULT 'any'
                  CHECK (condition IN ('new', 'used', 'any')),
  description     TEXT NOT NULL DEFAULT '' CHECK (length(description) <= 4000),
  budget_min_minor INTEGER CHECK (budget_min_minor IS NULL OR budget_min_minor >= 0),
  budget_max_minor INTEGER CHECK (budget_max_minor IS NULL OR budget_max_minor >= 0),
  currency_code   TEXT NOT NULL CHECK (length(currency_code) = 3),
  city_name       TEXT NOT NULL DEFAULT '' CHECK (length(city_name) <= 120),
  region_id       TEXT REFERENCES locations(id),
  city_id         TEXT REFERENCES locations(id),
  district_id     TEXT REFERENCES locations(id),
  location_id     TEXT REFERENCES locations(id),
  alerts_enabled  INTEGER NOT NULL DEFAULT 1 CHECK (alerts_enabled IN (0, 1)),
  status          TEXT NOT NULL DEFAULT 'open'
                  CHECK (status IN ('open', 'closed')),
  client_request_id TEXT
                  CHECK (client_request_id IS NULL
                         OR length(client_request_id) BETWEEN 8 AND 128),
  expires_at      INTEGER NOT NULL,
  created_at      INTEGER NOT NULL,
  updated_at      INTEGER NOT NULL,
  CHECK (budget_min_minor IS NULL OR budget_max_minor IS NULL
         OR budget_min_minor <= budget_max_minor)
);
CREATE UNIQUE INDEX uq_buy_requests_user_client
  ON buy_requests(user_id, client_request_id)
  WHERE client_request_id IS NOT NULL;
CREATE INDEX idx_buy_requests_browse
  ON buy_requests(country_code, status, expires_at, created_at DESC);
CREATE INDEX idx_buy_requests_category
  ON buy_requests(country_code, category_slug, status, created_at DESC);
CREATE INDEX idx_buy_requests_mine
  ON buy_requests(country_code, user_id, created_at DESC);

-- Seller responses to a buy request (legacy buy_request_matches):
-- one response per responder per request, ever.
CREATE TABLE buy_request_responses (
  id              TEXT PRIMARY KEY,
  country_code    TEXT NOT NULL,
  request_id      TEXT NOT NULL REFERENCES buy_requests(id) ON DELETE CASCADE,
  responder_id    TEXT NOT NULL REFERENCES users(id),
  listing_id      TEXT REFERENCES listings(id) ON DELETE SET NULL,
  message         TEXT NOT NULL CHECK (length(trim(message)) BETWEEN 1 AND 2000),
  status          TEXT NOT NULL DEFAULT 'sent' CHECK (status IN ('sent')),
  client_response_id TEXT
                  CHECK (client_response_id IS NULL
                         OR length(client_response_id) BETWEEN 8 AND 128),
  created_at      INTEGER NOT NULL,
  UNIQUE (request_id, responder_id)
);
CREATE UNIQUE INDEX uq_buy_responses_responder_client
  ON buy_request_responses(responder_id, client_response_id)
  WHERE client_response_id IS NOT NULL;
CREATE INDEX idx_buy_responses_request
  ON buy_request_responses(country_code, request_id, created_at DESC);

-- Wanted-post listing matches (legacy wanted_listing_matches):
-- silent backfill on create; one row per (request, listing).
CREATE TABLE buy_request_matches (
  id              TEXT PRIMARY KEY,
  country_code    TEXT NOT NULL,
  request_id      TEXT NOT NULL REFERENCES buy_requests(id) ON DELETE CASCADE,
  owner_id        TEXT NOT NULL REFERENCES users(id),
  listing_id      TEXT NOT NULL REFERENCES listings(id) ON DELETE CASCADE,
  listing_title   TEXT NOT NULL DEFAULT '',
  price_minor     INTEGER CHECK (price_minor IS NULL OR price_minor >= 0),
  score           INTEGER NOT NULL DEFAULT 0,
  keyword_hits_json TEXT NOT NULL DEFAULT '[]'
                  CHECK (json_valid(keyword_hits_json)),
  status          TEXT NOT NULL DEFAULT 'new' CHECK (status IN ('new')),
  created_at      INTEGER NOT NULL,
  UNIQUE (request_id, listing_id)
);
CREATE INDEX idx_buy_matches_request
  ON buy_request_matches(country_code, request_id, score DESC, created_at DESC);

-- Bundle discount offers (legacy bundle_offers): buyer proposes
-- 2..10 of ONE seller's standard listings at a % discount; seller
-- accepts / rejects / counters; buyer answers a counter. Accepting
-- records the agreed total for the offline deal only. open_key is
-- the deterministic one-open-offer guard (partial unique below).
CREATE TABLE bundle_offers (
  id              TEXT PRIMARY KEY,
  country_code    TEXT NOT NULL,
  buyer_id        TEXT NOT NULL REFERENCES users(id),
  seller_id       TEXT NOT NULL REFERENCES users(id),
  listing_ids_json TEXT NOT NULL CHECK (json_valid(listing_ids_json)),
  items_json      TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(items_json)),
  currency_code   TEXT NOT NULL CHECK (length(currency_code) = 3),
  subtotal_minor  INTEGER NOT NULL CHECK (subtotal_minor > 0),
  discount_percent REAL NOT NULL CHECK (discount_percent BETWEEN 1 AND 90),
  counter_discount_percent REAL
                  CHECK (counter_discount_percent IS NULL
                         OR counter_discount_percent BETWEEN 1 AND 90),
  discount_amount_minor INTEGER NOT NULL CHECK (discount_amount_minor >= 0),
  total_minor     INTEGER NOT NULL CHECK (total_minor >= 0),
  agreed_total_minor INTEGER CHECK (agreed_total_minor IS NULL
                                    OR agreed_total_minor >= 0),
  message         TEXT NOT NULL DEFAULT '' CHECK (length(message) <= 500),
  status          TEXT NOT NULL DEFAULT 'pending'
                  CHECK (status IN ('pending', 'countered', 'accepted',
                                    'rejected', 'cancelled', 'expired')),
  client_bundle_id TEXT
                  CHECK (client_bundle_id IS NULL
                         OR length(client_bundle_id) BETWEEN 8 AND 128),
  open_key        TEXT NOT NULL,
  history_json    TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(history_json)),
  accepted_at     INTEGER,
  expires_at      INTEGER NOT NULL,
  created_at      INTEGER NOT NULL,
  updated_at      INTEGER NOT NULL,
  CHECK (buyer_id <> seller_id)
);
CREATE UNIQUE INDEX uq_bundle_offers_open
  ON bundle_offers(open_key) WHERE status IN ('pending', 'countered');
CREATE UNIQUE INDEX uq_bundle_offers_buyer_client
  ON bundle_offers(buyer_id, client_bundle_id)
  WHERE client_bundle_id IS NOT NULL;
CREATE INDEX idx_bundle_offers_buyer
  ON bundle_offers(country_code, buyer_id, created_at DESC);
CREATE INDEX idx_bundle_offers_seller
  ON bundle_offers(country_code, seller_id, created_at DESC);

-- Preset bundle discount tiers per seller (legacy bundle_presets):
-- {"2": pct, "3": pct, "5": pct}, non-decreasing, 1..90.
CREATE TABLE bundle_presets (
  user_id      TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  country_code TEXT NOT NULL,
  tiers_json   TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(tiers_json)),
  created_at   INTEGER NOT NULL,
  updated_at   INTEGER NOT NULL,
  PRIMARY KEY (user_id, country_code)
);

-- Seller offers to interested buyers: the table lands in 0014
-- (group A send side) but without the legacy 'cancelled' status
-- the respond surface needs and without client_request_id dedupe
-- (group C). Rebuild it here with both, preserving every 0014
-- column/index/trigger; rows are copied verbatim.
CREATE TABLE seller_offers_new (
  id               TEXT PRIMARY KEY,
  country_code     TEXT NOT NULL,
  listing_id       TEXT NOT NULL REFERENCES listings(id) ON DELETE CASCADE,
  listing_title    TEXT NOT NULL DEFAULT '',
  seller_id        TEXT NOT NULL REFERENCES users(id),
  buyer_id         TEXT NOT NULL REFERENCES users(id),
  amount_minor     INTEGER NOT NULL CHECK (amount_minor > 0),
  asking_price_minor INTEGER CHECK (asking_price_minor IS NULL OR asking_price_minor > 0),
  discount_percent REAL NOT NULL CHECK (discount_percent > 0 AND discount_percent <= 90),
  currency_code    TEXT CHECK (currency_code IS NULL OR length(currency_code) = 3),
  message          TEXT NOT NULL DEFAULT '' CHECK (length(message) <= 500),
  status           TEXT NOT NULL DEFAULT 'pending'
                   CHECK (status IN ('pending', 'accepted', 'rejected',
                                     'cancelled', 'expired')),
  source           TEXT NOT NULL DEFAULT 'interested'
                   CHECK (source IN ('interested', 'follower')),
  client_request_id TEXT
                   CHECK (client_request_id IS NULL
                          OR length(client_request_id) BETWEEN 8 AND 128),
  history_json     TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(history_json)),
  expires_at       INTEGER NOT NULL,
  created_at       INTEGER NOT NULL,
  updated_at       INTEGER NOT NULL,
  CHECK (buyer_id <> seller_id)
);
INSERT INTO seller_offers_new (id, country_code, listing_id, listing_title,
  seller_id, buyer_id, amount_minor, asking_price_minor, discount_percent,
  currency_code, message, status, source, history_json, expires_at,
  created_at, updated_at)
SELECT id, country_code, listing_id, listing_title, seller_id, buyer_id,
  amount_minor, asking_price_minor, discount_percent, currency_code,
  message, status, source, history_json, expires_at, created_at, updated_at
FROM seller_offers;
DROP TABLE seller_offers;
ALTER TABLE seller_offers_new RENAME TO seller_offers;
CREATE UNIQUE INDEX uq_seller_offers_one_pending
  ON seller_offers(listing_id, buyer_id) WHERE status = 'pending';
CREATE UNIQUE INDEX uq_seller_offers_client
  ON seller_offers(seller_id, client_request_id, buyer_id)
  WHERE client_request_id IS NOT NULL;
CREATE INDEX idx_seller_offers_seller
  ON seller_offers(country_code, seller_id, created_at DESC);
CREATE INDEX idx_seller_offers_buyer
  ON seller_offers(country_code, buyer_id, created_at DESC);
CREATE TRIGGER trg_seller_offers_country_insert
BEFORE INSERT ON seller_offers
WHEN NOT EXISTS (SELECT 1 FROM countries c WHERE c.code = NEW.country_code AND c.is_active = 1)
  OR NOT EXISTS (SELECT 1 FROM listings l WHERE l.id = NEW.listing_id
                   AND l.country_code = NEW.country_code AND l.seller_id = NEW.seller_id)
  OR NOT EXISTS (SELECT 1 FROM users u WHERE u.id = NEW.buyer_id AND u.country_code = NEW.country_code)
BEGIN SELECT RAISE(ABORT, 'country_isolation: seller_offers'); END;

-- Per-day rental requests (legacy rental_requests). Dates are
-- inclusive ISO calendar days (YYYY-MM-DD, UTC). The deposit is a
-- DECLARED amount the parties settle offline; the platform never
-- holds it (deposit_held_by_platform is always false in views).
-- Handover/return condition photos are private to their taker:
-- the other side sees confirmation + photo count only.
CREATE TABLE rental_requests (
  id              TEXT PRIMARY KEY,
  country_code    TEXT NOT NULL,
  listing_id      TEXT NOT NULL REFERENCES listings(id) ON DELETE CASCADE,
  listing_title   TEXT NOT NULL DEFAULT '',
  renter_id       TEXT NOT NULL REFERENCES users(id),
  owner_id        TEXT NOT NULL REFERENCES users(id),
  start_date      TEXT NOT NULL CHECK (length(start_date) = 10),
  end_date        TEXT NOT NULL CHECK (length(end_date) = 10),
  days            INTEGER NOT NULL CHECK (days >= 1),
  price_per_day_minor INTEGER NOT NULL CHECK (price_per_day_minor > 0),
  total_estimate_minor INTEGER NOT NULL CHECK (total_estimate_minor >= 0),
  currency_code   TEXT NOT NULL CHECK (length(currency_code) = 3),
  deposit_amount_declared_minor INTEGER
                  CHECK (deposit_amount_declared_minor IS NULL
                         OR deposit_amount_declared_minor >= 0),
  terms_json      TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(terms_json)),
  message         TEXT NOT NULL DEFAULT '' CHECK (length(message) <= 500),
  status          TEXT NOT NULL DEFAULT 'requested'
                  CHECK (status IN ('requested', 'accepted', 'rejected',
                                    'cancelled', 'handover_pending',
                                    'active', 'return_pending',
                                    'completed', 'expired')),
  handover_confirmations_json TEXT NOT NULL DEFAULT '{}'
                  CHECK (json_valid(handover_confirmations_json)),
  return_confirmations_json TEXT NOT NULL DEFAULT '{}'
                  CHECK (json_valid(return_confirmations_json)),
  client_rental_id TEXT
                  CHECK (client_rental_id IS NULL
                         OR length(client_rental_id) BETWEEN 8 AND 128),
  history_json    TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(history_json)),
  created_at      INTEGER NOT NULL,
  updated_at      INTEGER NOT NULL,
  CHECK (renter_id <> owner_id),
  CHECK (end_date >= start_date)
);
-- One open request per renter+listing+period (dedupe backstop);
-- accepted-period overlap is enforced atomically at accept time.
CREATE UNIQUE INDEX uq_rental_open_period
  ON rental_requests(renter_id, listing_id, start_date, end_date)
  WHERE status IN ('requested', 'accepted', 'handover_pending',
                   'active', 'return_pending');
CREATE UNIQUE INDEX uq_rental_renter_client
  ON rental_requests(renter_id, client_rental_id)
  WHERE client_rental_id IS NOT NULL;
CREATE INDEX idx_rental_renter
  ON rental_requests(country_code, renter_id, created_at DESC);
CREATE INDEX idx_rental_owner
  ON rental_requests(country_code, owner_id, created_at DESC);
CREATE INDEX idx_rental_listing_period
  ON rental_requests(country_code, listing_id, status, start_date, end_date);

-- Reservations: title/history for the mine/respond surface over
-- the 0010 table (create lives in groupb reserve-request).
ALTER TABLE listing_reservations
  ADD COLUMN listing_title TEXT NOT NULL DEFAULT '';
ALTER TABLE listing_reservations
  ADD COLUMN history_json TEXT NOT NULL DEFAULT '[]'
  CHECK (json_valid(history_json));
ALTER TABLE listing_reservations ADD COLUMN responded_at INTEGER;
CREATE INDEX idx_reservations_seller
  ON listing_reservations(country_code, seller_id, status, created_at DESC);

-- ---------------------------------------------------------------------------
-- Country isolation triggers for every table above.
-- ---------------------------------------------------------------------------
CREATE TRIGGER trg_inspection_checklists_country_insert
BEFORE INSERT ON inspection_checklists
WHEN NOT EXISTS (SELECT 1 FROM countries c WHERE c.code = NEW.country_code AND c.is_active = 1) OR NOT EXISTS (SELECT 1 FROM listings p WHERE p.id = NEW.listing_id AND p.country_code = NEW.country_code) OR NOT EXISTS (SELECT 1 FROM users u WHERE u.id = NEW.seller_id AND u.country_code = NEW.country_code) OR NOT EXISTS (SELECT 1 FROM users u WHERE u.id = NEW.buyer_id AND u.country_code = NEW.country_code)
BEGIN SELECT RAISE(ABORT, 'country_isolation: inspection_checklists'); END;
CREATE TRIGGER trg_inspection_checklists_country_update
BEFORE UPDATE OF listing_id, seller_id, buyer_id, country_code ON inspection_checklists
WHEN NOT EXISTS (SELECT 1 FROM countries c WHERE c.code = NEW.country_code AND c.is_active = 1) OR NOT EXISTS (SELECT 1 FROM listings p WHERE p.id = NEW.listing_id AND p.country_code = NEW.country_code) OR NOT EXISTS (SELECT 1 FROM users u WHERE u.id = NEW.seller_id AND u.country_code = NEW.country_code) OR NOT EXISTS (SELECT 1 FROM users u WHERE u.id = NEW.buyer_id AND u.country_code = NEW.country_code)
BEGIN SELECT RAISE(ABORT, 'country_isolation: inspection_checklists'); END;

CREATE TRIGGER trg_buy_requests_country_insert
BEFORE INSERT ON buy_requests
WHEN NOT EXISTS (SELECT 1 FROM countries c WHERE c.code = NEW.country_code AND c.is_active = 1) OR NOT EXISTS (SELECT 1 FROM users u WHERE u.id = NEW.user_id AND u.country_code = NEW.country_code) OR (NEW.city_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM locations p WHERE p.id = NEW.city_id AND p.country_code = NEW.country_code)) OR (NEW.region_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM locations p WHERE p.id = NEW.region_id AND p.country_code = NEW.country_code)) OR (NEW.district_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM locations p WHERE p.id = NEW.district_id AND p.country_code = NEW.country_code)) OR (NEW.location_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM locations p WHERE p.id = NEW.location_id AND p.country_code = NEW.country_code))
BEGIN SELECT RAISE(ABORT, 'country_isolation: buy_requests'); END;
CREATE TRIGGER trg_buy_requests_country_update
BEFORE UPDATE OF user_id, city_id, region_id, district_id, location_id, country_code ON buy_requests
WHEN NOT EXISTS (SELECT 1 FROM countries c WHERE c.code = NEW.country_code AND c.is_active = 1) OR NOT EXISTS (SELECT 1 FROM users u WHERE u.id = NEW.user_id AND u.country_code = NEW.country_code) OR (NEW.city_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM locations p WHERE p.id = NEW.city_id AND p.country_code = NEW.country_code)) OR (NEW.region_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM locations p WHERE p.id = NEW.region_id AND p.country_code = NEW.country_code)) OR (NEW.district_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM locations p WHERE p.id = NEW.district_id AND p.country_code = NEW.country_code)) OR (NEW.location_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM locations p WHERE p.id = NEW.location_id AND p.country_code = NEW.country_code))
BEGIN SELECT RAISE(ABORT, 'country_isolation: buy_requests'); END;

CREATE TRIGGER trg_buy_request_responses_country_insert
BEFORE INSERT ON buy_request_responses
WHEN NOT EXISTS (SELECT 1 FROM countries c WHERE c.code = NEW.country_code AND c.is_active = 1) OR NOT EXISTS (SELECT 1 FROM buy_requests p WHERE p.id = NEW.request_id AND p.country_code = NEW.country_code) OR NOT EXISTS (SELECT 1 FROM users u WHERE u.id = NEW.responder_id AND u.country_code = NEW.country_code) OR (NEW.listing_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM listings p WHERE p.id = NEW.listing_id AND p.country_code = NEW.country_code))
BEGIN SELECT RAISE(ABORT, 'country_isolation: buy_request_responses'); END;
CREATE TRIGGER trg_buy_request_responses_country_update
BEFORE UPDATE OF request_id, responder_id, listing_id, country_code ON buy_request_responses
WHEN NOT EXISTS (SELECT 1 FROM countries c WHERE c.code = NEW.country_code AND c.is_active = 1) OR NOT EXISTS (SELECT 1 FROM buy_requests p WHERE p.id = NEW.request_id AND p.country_code = NEW.country_code) OR NOT EXISTS (SELECT 1 FROM users u WHERE u.id = NEW.responder_id AND u.country_code = NEW.country_code) OR (NEW.listing_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM listings p WHERE p.id = NEW.listing_id AND p.country_code = NEW.country_code))
BEGIN SELECT RAISE(ABORT, 'country_isolation: buy_request_responses'); END;

CREATE TRIGGER trg_buy_request_matches_country_insert
BEFORE INSERT ON buy_request_matches
WHEN NOT EXISTS (SELECT 1 FROM countries c WHERE c.code = NEW.country_code AND c.is_active = 1) OR NOT EXISTS (SELECT 1 FROM buy_requests p WHERE p.id = NEW.request_id AND p.country_code = NEW.country_code) OR NOT EXISTS (SELECT 1 FROM listings p WHERE p.id = NEW.listing_id AND p.country_code = NEW.country_code) OR NOT EXISTS (SELECT 1 FROM users u WHERE u.id = NEW.owner_id AND u.country_code = NEW.country_code)
BEGIN SELECT RAISE(ABORT, 'country_isolation: buy_request_matches'); END;
CREATE TRIGGER trg_buy_request_matches_country_update
BEFORE UPDATE OF request_id, listing_id, owner_id, country_code ON buy_request_matches
WHEN NOT EXISTS (SELECT 1 FROM countries c WHERE c.code = NEW.country_code AND c.is_active = 1) OR NOT EXISTS (SELECT 1 FROM buy_requests p WHERE p.id = NEW.request_id AND p.country_code = NEW.country_code) OR NOT EXISTS (SELECT 1 FROM listings p WHERE p.id = NEW.listing_id AND p.country_code = NEW.country_code) OR NOT EXISTS (SELECT 1 FROM users u WHERE u.id = NEW.owner_id AND u.country_code = NEW.country_code)
BEGIN SELECT RAISE(ABORT, 'country_isolation: buy_request_matches'); END;

CREATE TRIGGER trg_bundle_offers_country_insert
BEFORE INSERT ON bundle_offers
WHEN NOT EXISTS (SELECT 1 FROM countries c WHERE c.code = NEW.country_code AND c.is_active = 1) OR NOT EXISTS (SELECT 1 FROM users u WHERE u.id = NEW.buyer_id AND u.country_code = NEW.country_code) OR NOT EXISTS (SELECT 1 FROM users u WHERE u.id = NEW.seller_id AND u.country_code = NEW.country_code)
BEGIN SELECT RAISE(ABORT, 'country_isolation: bundle_offers'); END;
CREATE TRIGGER trg_bundle_offers_country_update
BEFORE UPDATE OF buyer_id, seller_id, country_code ON bundle_offers
WHEN NOT EXISTS (SELECT 1 FROM countries c WHERE c.code = NEW.country_code AND c.is_active = 1) OR NOT EXISTS (SELECT 1 FROM users u WHERE u.id = NEW.buyer_id AND u.country_code = NEW.country_code) OR NOT EXISTS (SELECT 1 FROM users u WHERE u.id = NEW.seller_id AND u.country_code = NEW.country_code)
BEGIN SELECT RAISE(ABORT, 'country_isolation: bundle_offers'); END;

CREATE TRIGGER trg_bundle_presets_country_insert
BEFORE INSERT ON bundle_presets
WHEN NOT EXISTS (SELECT 1 FROM countries c WHERE c.code = NEW.country_code AND c.is_active = 1) OR NOT EXISTS (SELECT 1 FROM users u WHERE u.id = NEW.user_id AND u.country_code = NEW.country_code)
BEGIN SELECT RAISE(ABORT, 'country_isolation: bundle_presets'); END;
CREATE TRIGGER trg_bundle_presets_country_update
BEFORE UPDATE OF user_id, country_code ON bundle_presets
WHEN NOT EXISTS (SELECT 1 FROM countries c WHERE c.code = NEW.country_code AND c.is_active = 1) OR NOT EXISTS (SELECT 1 FROM users u WHERE u.id = NEW.user_id AND u.country_code = NEW.country_code)
BEGIN SELECT RAISE(ABORT, 'country_isolation: bundle_presets'); END;

CREATE TRIGGER trg_rental_requests_country_insert
BEFORE INSERT ON rental_requests
WHEN NOT EXISTS (SELECT 1 FROM countries c WHERE c.code = NEW.country_code AND c.is_active = 1) OR NOT EXISTS (SELECT 1 FROM listings p WHERE p.id = NEW.listing_id AND p.country_code = NEW.country_code) OR NOT EXISTS (SELECT 1 FROM users u WHERE u.id = NEW.renter_id AND u.country_code = NEW.country_code) OR NOT EXISTS (SELECT 1 FROM users u WHERE u.id = NEW.owner_id AND u.country_code = NEW.country_code)
BEGIN SELECT RAISE(ABORT, 'country_isolation: rental_requests'); END;
CREATE TRIGGER trg_rental_requests_country_update
BEFORE UPDATE OF listing_id, renter_id, owner_id, country_code ON rental_requests
WHEN NOT EXISTS (SELECT 1 FROM countries c WHERE c.code = NEW.country_code AND c.is_active = 1) OR NOT EXISTS (SELECT 1 FROM listings p WHERE p.id = NEW.listing_id AND p.country_code = NEW.country_code) OR NOT EXISTS (SELECT 1 FROM users u WHERE u.id = NEW.renter_id AND u.country_code = NEW.country_code) OR NOT EXISTS (SELECT 1 FROM users u WHERE u.id = NEW.owner_id AND u.country_code = NEW.country_code)
BEGIN SELECT RAISE(ABORT, 'country_isolation: rental_requests'); END;
