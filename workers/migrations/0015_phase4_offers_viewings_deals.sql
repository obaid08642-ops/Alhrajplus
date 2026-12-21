-- Phase 4 remainder group A (offers/haggle, viewings, deals/receipts/
-- stories), 2026-12-21. Direct classifieds only: an accepted offer, a
-- viewing, a deal confirmation and a receipt are records of an offline
-- agreement between the two parties -- no payment, escrow, shipping or
-- money wallet anywhere. The viewing stake holds EARNED coins only
-- (fixed tiers, refunded on check-in/cancel, burned to the community
-- pool after a no-show dispute window; never paid to the counterparty,
-- never purchasable, never cashable).
--
-- Isolation rule (total country isolation): every table carries
-- country_code, a seeded-country trigger, and parent-country triggers
-- (listing + both parties must be in the row's country), so a
-- cross-country row cannot be written even by a buggy handler.
-- Client dedupe ids are unique per actor where a create exists.

-- ---------------------------------------------------------------------------
-- Listing offers + structured haggle.
-- ---------------------------------------------------------------------------
CREATE TABLE listing_offers (
  id                    TEXT PRIMARY KEY,
  country_code          TEXT NOT NULL,
  listing_id            TEXT NOT NULL REFERENCES listings(id) ON DELETE CASCADE,
  seller_id             TEXT NOT NULL REFERENCES users(id),
  buyer_id              TEXT NOT NULL REFERENCES users(id),
  amount_minor          INTEGER NOT NULL CHECK (amount_minor > 0),
  original_amount_minor INTEGER NOT NULL CHECK (original_amount_minor > 0),
  counter_amount_minor  INTEGER CHECK (counter_amount_minor IS NULL OR counter_amount_minor > 0),
  accepted_amount_minor INTEGER CHECK (accepted_amount_minor IS NULL OR accepted_amount_minor > 0),
  currency_code         TEXT NOT NULL CHECK (length(currency_code) = 3),
  message               TEXT NOT NULL DEFAULT '' CHECK (length(message) <= 1000),
  status                TEXT NOT NULL DEFAULT 'pending'
                        CHECK (status IN ('pending', 'countered', 'accepted',
                                          'rejected', 'expired', 'auto_rejected')),
  auto_reject_reason    TEXT CHECK (auto_reject_reason IS NULL OR
                        auto_reject_reason IN ('haggle_below_floor',
                                               'below_seller_minimum')),
  countered_by          TEXT,  -- user id or 'system' (haggle auto-counter)
  haggle_auto           INTEGER NOT NULL DEFAULT 0 CHECK (haggle_auto IN (0, 1)),
  client_offer_id       TEXT CHECK (client_offer_id IS NULL OR
                        length(client_offer_id) BETWEEN 8 AND 100),
  client_action_id      TEXT CHECK (client_action_id IS NULL OR
                        length(client_action_id) BETWEEN 8 AND 100),
  decision_message      TEXT NOT NULL DEFAULT '' CHECK (length(decision_message) <= 1000),
  decision_at           INTEGER,
  decision_by           TEXT,
  history_json          TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(history_json)),
  expires_at            INTEGER NOT NULL,
  created_at            INTEGER NOT NULL,
  updated_at            INTEGER NOT NULL,
  CHECK (buyer_id <> seller_id)
);
CREATE UNIQUE INDEX uq_listing_offers_client
  ON listing_offers(buyer_id, client_offer_id) WHERE client_offer_id IS NOT NULL;
-- One open negotiation per buyer x listing (a new offer revises the
-- pending row; a countered row must be answered first).
CREATE UNIQUE INDEX uq_listing_offers_one_pending
  ON listing_offers(listing_id, buyer_id) WHERE status = 'pending';
CREATE UNIQUE INDEX uq_listing_offers_one_countered
  ON listing_offers(listing_id, buyer_id) WHERE status = 'countered';
CREATE INDEX idx_listing_offers_listing
  ON listing_offers(country_code, listing_id, updated_at DESC);
CREATE INDEX idx_listing_offers_buyer
  ON listing_offers(country_code, buyer_id, updated_at DESC);
CREATE INDEX idx_listing_offers_seller
  ON listing_offers(country_code, seller_id, updated_at DESC);

-- Seller-private haggle floor: its own table, never on the listing row,
-- never returned to non-owners. Exactly one of pct / floor.
CREATE TABLE haggle_rules (
  id               TEXT PRIMARY KEY,
  country_code     TEXT NOT NULL,
  listing_id       TEXT NOT NULL UNIQUE REFERENCES listings(id) ON DELETE CASCADE,
  seller_id        TEXT NOT NULL REFERENCES users(id),
  mode             TEXT NOT NULL CHECK (mode IN ('pct', 'floor')),
  max_discount_pct REAL CHECK (max_discount_pct IS NULL OR
                   (max_discount_pct > 0 AND max_discount_pct <= 90)),
  floor_price_minor INTEGER CHECK (floor_price_minor IS NULL OR floor_price_minor > 0),
  auto_counter     INTEGER NOT NULL DEFAULT 1 CHECK (auto_counter IN (0, 1)),
  active           INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
  created_at       INTEGER NOT NULL,
  updated_at       INTEGER NOT NULL,
  CHECK ((mode = 'pct' AND max_discount_pct IS NOT NULL) OR
         (mode = 'floor' AND floor_price_minor IS NOT NULL))
);
CREATE INDEX idx_haggle_rules_country ON haggle_rules(country_code, seller_id);

-- Haggle interventions (auto-counter / decline) for the per-buyer
-- counter cap that stops binary-search probing of the hidden floor.
CREATE TABLE haggle_events (
  id                   TEXT PRIMARY KEY,
  country_code         TEXT NOT NULL,
  listing_id           TEXT NOT NULL REFERENCES listings(id) ON DELETE CASCADE,
  buyer_id             TEXT NOT NULL REFERENCES users(id),
  seller_id            TEXT NOT NULL REFERENCES users(id),
  outcome              TEXT NOT NULL CHECK (outcome IN ('counter', 'decline')),
  offer_amount_minor   INTEGER NOT NULL CHECK (offer_amount_minor > 0),
  counter_amount_minor INTEGER CHECK (counter_amount_minor IS NULL OR counter_amount_minor > 0),
  created_at           INTEGER NOT NULL
);
CREATE INDEX idx_haggle_events_cap
  ON haggle_events(listing_id, buyer_id, outcome, created_at DESC);

-- Seller discount offers to interested users / followers. Accepting
-- records the agreed price only; payment stays offline.
CREATE TABLE seller_offers (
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
                   CHECK (status IN ('pending', 'accepted', 'rejected', 'expired')),
  source           TEXT NOT NULL DEFAULT 'interested'
                   CHECK (source IN ('interested', 'follower')),
  history_json     TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(history_json)),
  expires_at       INTEGER NOT NULL,
  created_at       INTEGER NOT NULL,
  updated_at       INTEGER NOT NULL,
  CHECK (buyer_id <> seller_id)
);
CREATE UNIQUE INDEX uq_seller_offers_one_pending
  ON seller_offers(listing_id, buyer_id) WHERE status = 'pending';
CREATE INDEX idx_seller_offers_seller
  ON seller_offers(country_code, seller_id, created_at DESC);
CREATE INDEX idx_seller_offers_buyer
  ON seller_offers(country_code, buyer_id, created_at DESC);

CREATE TABLE follower_offers (
  id            TEXT PRIMARY KEY,
  country_code  TEXT NOT NULL,
  listing_id    TEXT NOT NULL REFERENCES listings(id) ON DELETE CASCADE,
  seller_id     TEXT NOT NULL REFERENCES users(id),
  discount_pct  REAL NOT NULL CHECK (discount_pct >= 1 AND discount_pct <= 50),
  hours         INTEGER NOT NULL CHECK (hours BETWEEN 1 AND 168),
  client_offer_id TEXT CHECK (client_offer_id IS NULL OR
                  length(client_offer_id) BETWEEN 8 AND 100),
  expires_at    INTEGER NOT NULL,
  created_at    INTEGER NOT NULL
);
CREATE UNIQUE INDEX uq_follower_offers_client
  ON follower_offers(seller_id, client_offer_id) WHERE client_offer_id IS NOT NULL;
CREATE INDEX idx_follower_offers_listing
  ON follower_offers(country_code, listing_id, created_at DESC);

-- ---------------------------------------------------------------------------
-- Safe-meeting viewings + earned-coin stake.
-- ---------------------------------------------------------------------------
CREATE TABLE viewing_appointments (
  id                TEXT PRIMARY KEY,
  country_code      TEXT NOT NULL,
  listing_id        TEXT NOT NULL REFERENCES listings(id) ON DELETE CASCADE,
  listing_title     TEXT NOT NULL DEFAULT '',
  conversation_id   TEXT REFERENCES conversations(id),
  buyer_id          TEXT NOT NULL REFERENCES users(id),
  seller_id         TEXT NOT NULL REFERENCES users(id),
  proposer_id       TEXT NOT NULL REFERENCES users(id),
  proposed_at       INTEGER NOT NULL,
  place_name        TEXT NOT NULL CHECK (length(trim(place_name)) BETWEEN 3 AND 120),
  note              TEXT CHECK (note IS NULL OR length(note) <= 500),
  status            TEXT NOT NULL DEFAULT 'proposed'
                    CHECK (status IN ('proposed', 'accepted', 'declined',
                                      'cancelled', 'expired', 'completed',
                                      'no_show_reported')),
  history_json      TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(history_json)),
  no_show_json      TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(no_show_json)),
  client_viewing_id TEXT CHECK (client_viewing_id IS NULL OR
                    length(client_viewing_id) BETWEEN 8 AND 100),
  stake_tier        INTEGER CHECK (stake_tier IS NULL OR stake_tier IN (5, 10, 20)),
  stake_status      TEXT CHECK (stake_status IS NULL OR stake_status IN
                    ('open', 'pending_settlement', 'disputed', 'settled')),
  stake_dispute_until INTEGER,
  stake_dispute_json  TEXT CHECK (stake_dispute_json IS NULL OR json_valid(stake_dispute_json)),
  stake_code_attempts INTEGER NOT NULL DEFAULT 0 CHECK (stake_code_attempts >= 0),
  buyer_checked_in_at  INTEGER,
  seller_checked_in_at INTEGER,
  created_at        INTEGER NOT NULL,
  updated_at        INTEGER NOT NULL,
  CHECK (buyer_id <> seller_id),
  CHECK (proposer_id IN (buyer_id, seller_id))
);
CREATE UNIQUE INDEX uq_viewings_client
  ON viewing_appointments(proposer_id, client_viewing_id)
  WHERE client_viewing_id IS NOT NULL;
CREATE UNIQUE INDEX uq_viewings_one_pending
  ON viewing_appointments(listing_id, buyer_id) WHERE status = 'proposed';
CREATE INDEX idx_viewings_buyer
  ON viewing_appointments(country_code, buyer_id, proposed_at);
CREATE INDEX idx_viewings_seller
  ON viewing_appointments(country_code, seller_id, proposed_at);
CREATE INDEX idx_viewings_proposer
  ON viewing_appointments(country_code, proposer_id, created_at DESC);

CREATE TABLE viewing_stakes (
  viewing_id   TEXT NOT NULL REFERENCES viewing_appointments(id) ON DELETE CASCADE,
  role         TEXT NOT NULL CHECK (role IN ('buyer', 'seller')),
  country_code TEXT NOT NULL,
  user_id      TEXT NOT NULL REFERENCES users(id),
  amount       INTEGER NOT NULL CHECK (amount IN (5, 10, 20)),
  status       TEXT NOT NULL DEFAULT 'placing'
               CHECK (status IN ('placing', 'held', 'checked_in', 'refunded',
                                 'pending_burn', 'disputed', 'burned')),
  code_hash    TEXT,
  placed_at    INTEGER NOT NULL,
  checkin_at   INTEGER,
  mutual_confirmed INTEGER NOT NULL DEFAULT 0 CHECK (mutual_confirmed IN (0, 1)),
  settled_at   INTEGER,
  PRIMARY KEY (viewing_id, role)
);
CREATE INDEX idx_viewing_stakes_user
  ON viewing_stakes(country_code, user_id, status);

-- Earned-coin ledger: widen the reason set for stake hold/refund.
-- (SQLite cannot alter a CHECK; rebuild preserving every column/row.
-- No table references coins_ledger. Indexes + 0002 triggers recreated.)
CREATE TABLE coins_ledger_new (
  id              TEXT PRIMARY KEY,
  user_id         TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  country_code    TEXT NOT NULL,
  delta           INTEGER NOT NULL CHECK (delta <> 0),
  balance_after   INTEGER NOT NULL CHECK (balance_after >= 0),
  reason          TEXT NOT NULL
                  CHECK (reason IN ('welcome_bonus', 'daily_login', 'publish_listing',
                                    'renew_listing', 'mission', 'referral', 'community_pool',
                                    'boost_spend', 'feature_spend', 'admin_grant',
                                    'admin_adjust', 'expiry', 'migration_opening',
                                    'meetup_stake_hold', 'meetup_stake_refund')),
  ref_type        TEXT,
  ref_id          TEXT,
  idempotency_key TEXT NOT NULL UNIQUE,
  created_at      INTEGER NOT NULL
);
INSERT INTO coins_ledger_new
  (id, user_id, country_code, delta, balance_after, reason, ref_type,
   ref_id, idempotency_key, created_at)
  SELECT id, user_id, country_code, delta, balance_after, reason, ref_type,
         ref_id, idempotency_key, created_at FROM coins_ledger;
DROP TABLE coins_ledger;
ALTER TABLE coins_ledger_new RENAME TO coins_ledger;
CREATE INDEX idx_coins_user ON coins_ledger(user_id, created_at DESC);
CREATE INDEX idx_coins_country ON coins_ledger(country_code, reason, created_at DESC);
CREATE TRIGGER trg_coins_ledger_country_exists_insert
BEFORE INSERT ON coins_ledger
WHEN NOT EXISTS (SELECT 1 FROM countries c WHERE c.code = NEW.country_code)
BEGIN
  SELECT RAISE(ABORT, 'country_isolation: coins_ledger country_code must be a seeded country');
END;
CREATE TRIGGER trg_coins_ledger_country_exists_update
BEFORE UPDATE OF country_code ON coins_ledger
WHEN NOT EXISTS (SELECT 1 FROM countries c WHERE c.code = NEW.country_code)
BEGIN
  SELECT RAISE(ABORT, 'country_isolation: coins_ledger country_code must be a seeded country');
END;

-- Burned stakes go to the per-country community pool, never to the
-- counterparty. Pool ledger idempotency key gates the counter.
CREATE TABLE coins_community_pool (
  country_code TEXT PRIMARY KEY,
  burned_total INTEGER NOT NULL DEFAULT 0 CHECK (burned_total >= 0),
  created_at   INTEGER NOT NULL,
  updated_at   INTEGER NOT NULL
);
CREATE TABLE coins_community_pool_ledger (
  id              TEXT PRIMARY KEY,
  country_code    TEXT NOT NULL,
  viewing_id      TEXT NOT NULL REFERENCES viewing_appointments(id),
  user_id         TEXT NOT NULL REFERENCES users(id),
  amount          INTEGER NOT NULL CHECK (amount > 0),
  idempotency_key TEXT NOT NULL UNIQUE,
  created_at      INTEGER NOT NULL
);
CREATE INDEX idx_pool_ledger_country
  ON coins_community_pool_ledger(country_code, created_at DESC);

-- ---------------------------------------------------------------------------
-- Deal confirmations (both parties, same final price), delivery PIN,
-- blind ratings, meetup receipts, anonymised stories.
-- ---------------------------------------------------------------------------
CREATE TABLE deal_confirmations (
  id               TEXT PRIMARY KEY,
  country_code     TEXT NOT NULL,
  listing_id       TEXT NOT NULL REFERENCES listings(id) ON DELETE CASCADE,
  listing_title    TEXT NOT NULL DEFAULT '',
  category_id      TEXT,
  city_id          TEXT,
  seller_id        TEXT NOT NULL REFERENCES users(id),
  buyer_id         TEXT NOT NULL REFERENCES users(id),
  initiator_id     TEXT NOT NULL REFERENCES users(id),
  asking_price_minor INTEGER CHECK (asking_price_minor IS NULL OR asking_price_minor >= 0),
  final_price_minor  INTEGER NOT NULL CHECK (final_price_minor > 100),
  currency_code    TEXT CHECK (currency_code IS NULL OR length(currency_code) = 3),
  status           TEXT NOT NULL DEFAULT 'pending'
                   CHECK (status IN ('pending', 'confirmed', 'rejected',
                                     'cancelled', 'expired')),
  consent_json     TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(consent_json)),
  source           TEXT NOT NULL DEFAULT 'direct'
                   CHECK (source IN ('direct', 'qr_deal_receipt')),
  receipt_id       TEXT,
  condition        TEXT,
  client_deal_id   TEXT CHECK (client_deal_id IS NULL OR
                   length(client_deal_id) BETWEEN 8 AND 100),
  history_json     TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(history_json)),
  confirmed_at     INTEGER,
  expires_at       INTEGER,
  -- Delivery handover PIN (hash + salt only; shown once to creator).
  delivery_pin_hash     TEXT,
  delivery_pin_salt     TEXT,
  delivery_pin_created_by TEXT,
  delivery_pin_expires_at INTEGER,
  delivery_attempts     INTEGER NOT NULL DEFAULT 0 CHECK (delivery_attempts >= 0),
  delivered_at          INTEGER,
  delivered_by          TEXT,
  created_at       INTEGER NOT NULL,
  updated_at       INTEGER NOT NULL,
  CHECK (buyer_id <> seller_id),
  CHECK (initiator_id IN (buyer_id, seller_id))
);
CREATE UNIQUE INDEX uq_deal_confirmations_client
  ON deal_confirmations(initiator_id, client_deal_id)
  WHERE client_deal_id IS NOT NULL;
CREATE UNIQUE INDEX uq_deal_confirmations_one_confirmed
  ON deal_confirmations(listing_id) WHERE status = 'confirmed';
CREATE UNIQUE INDEX uq_deal_confirmations_one_pending
  ON deal_confirmations(listing_id, seller_id, buyer_id) WHERE status = 'pending';
CREATE INDEX idx_deal_confirmations_seller
  ON deal_confirmations(country_code, seller_id, created_at DESC);
CREATE INDEX idx_deal_confirmations_buyer
  ON deal_confirmations(country_code, buyer_id, created_at DESC);

CREATE TABLE deal_ratings (
  id               TEXT PRIMARY KEY,
  country_code     TEXT NOT NULL,
  deal_id          TEXT NOT NULL REFERENCES deal_confirmations(id) ON DELETE CASCADE,
  listing_id       TEXT NOT NULL REFERENCES listings(id) ON DELETE CASCADE,
  listing_title    TEXT NOT NULL DEFAULT '',
  author_id        TEXT NOT NULL REFERENCES users(id),
  subject_id       TEXT NOT NULL REFERENCES users(id),
  role             TEXT NOT NULL CHECK (role IN ('buyer', 'seller')),
  stars            INTEGER NOT NULL CHECK (stars BETWEEN 1 AND 5),
  comment          TEXT NOT NULL DEFAULT '' CHECK (length(comment) <= 500),
  would_deal_again INTEGER CHECK (would_deal_again IS NULL OR would_deal_again IN (0, 1)),
  status           TEXT NOT NULL DEFAULT 'hidden'
                   CHECK (status IN ('hidden', 'revealed')),
  window_closes_at INTEGER NOT NULL,
  revealed_at      INTEGER,
  created_at       INTEGER NOT NULL,
  updated_at       INTEGER NOT NULL,
  CHECK (author_id <> subject_id),
  UNIQUE (deal_id, author_id)
);
CREATE INDEX idx_deal_ratings_author
  ON deal_ratings(country_code, author_id, created_at DESC);
CREATE INDEX idx_deal_ratings_subject
  ON deal_ratings(country_code, subject_id, created_at DESC);

CREATE TABLE deal_receipts (
  id               TEXT PRIMARY KEY,
  country_code     TEXT NOT NULL,
  listing_id       TEXT NOT NULL REFERENCES listings(id) ON DELETE CASCADE,
  listing_title    TEXT NOT NULL DEFAULT '',
  category_id      TEXT,
  city_id          TEXT,
  seller_id        TEXT NOT NULL REFERENCES users(id),
  buyer_id         TEXT NOT NULL REFERENCES users(id),
  initiator_id     TEXT NOT NULL REFERENCES users(id),
  asking_price_minor INTEGER CHECK (asking_price_minor IS NULL OR asking_price_minor >= 0),
  final_price_minor  INTEGER NOT NULL CHECK (final_price_minor > 0),
  condition        TEXT NOT NULL
                   CHECK (condition IN ('new', 'like_new', 'excellent',
                                        'good', 'fair', 'for_parts')),
  currency_code    TEXT CHECK (currency_code IS NULL OR length(currency_code) = 3),
  status           TEXT NOT NULL DEFAULT 'pending'
                   CHECK (status IN ('pending', 'confirmed', 'cancelled', 'expired')),
  code_hash        TEXT NOT NULL,
  code_attempts    INTEGER NOT NULL DEFAULT 0 CHECK (code_attempts >= 0),
  code_locked      INTEGER NOT NULL DEFAULT 0 CHECK (code_locked IN (0, 1)),
  confirmations_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(confirmations_json)),
  consent_json     TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(consent_json)),
  client_receipt_id TEXT CHECK (client_receipt_id IS NULL OR
                    length(client_receipt_id) BETWEEN 8 AND 100),
  history_json     TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(history_json)),
  version          INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  confirmed_at     INTEGER,
  deal_confirmation_id TEXT REFERENCES deal_confirmations(id),
  expires_at       INTEGER NOT NULL,
  created_at       INTEGER NOT NULL,
  updated_at       INTEGER NOT NULL,
  CHECK (buyer_id <> seller_id),
  CHECK (initiator_id IN (buyer_id, seller_id))
);
CREATE UNIQUE INDEX uq_deal_receipts_client
  ON deal_receipts(initiator_id, client_receipt_id)
  WHERE client_receipt_id IS NOT NULL;
CREATE INDEX idx_deal_receipts_seller
  ON deal_receipts(country_code, seller_id, created_at DESC);
CREATE INDEX idx_deal_receipts_buyer
  ON deal_receipts(country_code, buyer_id, created_at DESC);

-- Anonymised public story: no user ids, no names, price only with
-- both parties' consent (enforced by the handler before insert).
CREATE TABLE deal_stories (
  id               TEXT PRIMARY KEY REFERENCES deal_confirmations(id) ON DELETE CASCADE,
  country_code     TEXT NOT NULL,
  listing_id       TEXT NOT NULL REFERENCES listings(id) ON DELETE CASCADE,
  category_id      TEXT,
  city_id          TEXT,
  final_price_minor  INTEGER CHECK (final_price_minor IS NULL OR final_price_minor > 0),
  asking_price_minor INTEGER CHECK (asking_price_minor IS NULL OR asking_price_minor >= 0),
  currency_code    TEXT CHECK (currency_code IS NULL OR length(currency_code) = 3),
  days_to_sell     INTEGER CHECK (days_to_sell IS NULL OR days_to_sell >= 0),
  note             TEXT NOT NULL DEFAULT '' CHECK (length(note) <= 280),
  created_at       INTEGER NOT NULL,
  updated_at       INTEGER NOT NULL
);
CREATE INDEX idx_deal_stories_country
  ON deal_stories(country_code, category_id, city_id, created_at DESC);

-- ---------------------------------------------------------------------------
-- Country isolation triggers for every table above: seeded country +
-- listing country + both parties' account country must all match.
-- ---------------------------------------------------------------------------
CREATE TRIGGER trg_listing_offers_country_insert
BEFORE INSERT ON listing_offers
WHEN NOT EXISTS (SELECT 1 FROM countries c WHERE c.code = NEW.country_code AND c.is_active = 1)
  OR NOT EXISTS (SELECT 1 FROM listings l WHERE l.id = NEW.listing_id
                   AND l.country_code = NEW.country_code AND l.seller_id = NEW.seller_id)
  OR NOT EXISTS (SELECT 1 FROM users u WHERE u.id = NEW.buyer_id AND u.country_code = NEW.country_code)
  OR NOT EXISTS (SELECT 1 FROM users u WHERE u.id = NEW.seller_id AND u.country_code = NEW.country_code)
BEGIN SELECT RAISE(ABORT, 'country_isolation: listing_offers'); END;
CREATE TRIGGER trg_listing_offers_country_update
BEFORE UPDATE OF listing_id, seller_id, buyer_id, country_code ON listing_offers
WHEN NOT EXISTS (SELECT 1 FROM listings l WHERE l.id = NEW.listing_id
                   AND l.country_code = NEW.country_code AND l.seller_id = NEW.seller_id)
  OR NOT EXISTS (SELECT 1 FROM users u WHERE u.id = NEW.buyer_id AND u.country_code = NEW.country_code)
BEGIN SELECT RAISE(ABORT, 'country_isolation: listing_offers'); END;

CREATE TRIGGER trg_haggle_rules_country_insert
BEFORE INSERT ON haggle_rules
WHEN NOT EXISTS (SELECT 1 FROM countries c WHERE c.code = NEW.country_code AND c.is_active = 1)
  OR NOT EXISTS (SELECT 1 FROM listings l WHERE l.id = NEW.listing_id
                   AND l.country_code = NEW.country_code AND l.seller_id = NEW.seller_id)
BEGIN SELECT RAISE(ABORT, 'country_isolation: haggle_rules'); END;
CREATE TRIGGER trg_haggle_rules_country_update
BEFORE UPDATE OF listing_id, seller_id, country_code ON haggle_rules
WHEN NOT EXISTS (SELECT 1 FROM listings l WHERE l.id = NEW.listing_id
                   AND l.country_code = NEW.country_code AND l.seller_id = NEW.seller_id)
BEGIN SELECT RAISE(ABORT, 'country_isolation: haggle_rules'); END;

CREATE TRIGGER trg_haggle_events_country_insert
BEFORE INSERT ON haggle_events
WHEN NOT EXISTS (SELECT 1 FROM countries c WHERE c.code = NEW.country_code AND c.is_active = 1)
  OR NOT EXISTS (SELECT 1 FROM listings l WHERE l.id = NEW.listing_id
                   AND l.country_code = NEW.country_code AND l.seller_id = NEW.seller_id)
  OR NOT EXISTS (SELECT 1 FROM users u WHERE u.id = NEW.buyer_id AND u.country_code = NEW.country_code)
BEGIN SELECT RAISE(ABORT, 'country_isolation: haggle_events'); END;

CREATE TRIGGER trg_seller_offers_country_insert
BEFORE INSERT ON seller_offers
WHEN NOT EXISTS (SELECT 1 FROM countries c WHERE c.code = NEW.country_code AND c.is_active = 1)
  OR NOT EXISTS (SELECT 1 FROM listings l WHERE l.id = NEW.listing_id
                   AND l.country_code = NEW.country_code AND l.seller_id = NEW.seller_id)
  OR NOT EXISTS (SELECT 1 FROM users u WHERE u.id = NEW.buyer_id AND u.country_code = NEW.country_code)
BEGIN SELECT RAISE(ABORT, 'country_isolation: seller_offers'); END;

CREATE TRIGGER trg_follower_offers_country_insert
BEFORE INSERT ON follower_offers
WHEN NOT EXISTS (SELECT 1 FROM countries c WHERE c.code = NEW.country_code AND c.is_active = 1)
  OR NOT EXISTS (SELECT 1 FROM listings l WHERE l.id = NEW.listing_id
                   AND l.country_code = NEW.country_code AND l.seller_id = NEW.seller_id)
BEGIN SELECT RAISE(ABORT, 'country_isolation: follower_offers'); END;

CREATE TRIGGER trg_viewings_country_insert
BEFORE INSERT ON viewing_appointments
WHEN NOT EXISTS (SELECT 1 FROM countries c WHERE c.code = NEW.country_code AND c.is_active = 1)
  OR NOT EXISTS (SELECT 1 FROM listings l WHERE l.id = NEW.listing_id
                   AND l.country_code = NEW.country_code AND l.seller_id = NEW.seller_id)
  OR NOT EXISTS (SELECT 1 FROM users u WHERE u.id = NEW.buyer_id AND u.country_code = NEW.country_code)
  OR NOT EXISTS (SELECT 1 FROM users u WHERE u.id = NEW.seller_id AND u.country_code = NEW.country_code)
BEGIN SELECT RAISE(ABORT, 'country_isolation: viewing_appointments'); END;
CREATE TRIGGER trg_viewings_country_update
BEFORE UPDATE OF listing_id, buyer_id, seller_id, country_code ON viewing_appointments
WHEN NOT EXISTS (SELECT 1 FROM listings l WHERE l.id = NEW.listing_id
                   AND l.country_code = NEW.country_code AND l.seller_id = NEW.seller_id)
  OR NOT EXISTS (SELECT 1 FROM users u WHERE u.id = NEW.buyer_id AND u.country_code = NEW.country_code)
BEGIN SELECT RAISE(ABORT, 'country_isolation: viewing_appointments'); END;

CREATE TRIGGER trg_viewing_stakes_country_insert
BEFORE INSERT ON viewing_stakes
WHEN NOT EXISTS (SELECT 1 FROM countries c WHERE c.code = NEW.country_code AND c.is_active = 1)
  OR NOT EXISTS (SELECT 1 FROM viewing_appointments v WHERE v.id = NEW.viewing_id
                   AND v.country_code = NEW.country_code
                   AND NEW.user_id IN (v.buyer_id, v.seller_id))
BEGIN SELECT RAISE(ABORT, 'country_isolation: viewing_stakes'); END;

CREATE TRIGGER trg_pool_country_insert
BEFORE INSERT ON coins_community_pool
WHEN NOT EXISTS (SELECT 1 FROM countries c WHERE c.code = NEW.country_code AND c.is_active = 1)
BEGIN SELECT RAISE(ABORT, 'country_isolation: coins_community_pool'); END;
CREATE TRIGGER trg_pool_ledger_country_insert
BEFORE INSERT ON coins_community_pool_ledger
WHEN NOT EXISTS (SELECT 1 FROM countries c WHERE c.code = NEW.country_code AND c.is_active = 1)
  OR NOT EXISTS (SELECT 1 FROM viewing_appointments v WHERE v.id = NEW.viewing_id
                   AND v.country_code = NEW.country_code)
BEGIN SELECT RAISE(ABORT, 'country_isolation: coins_community_pool_ledger'); END;

CREATE TRIGGER trg_deal_confirmations_country_insert
BEFORE INSERT ON deal_confirmations
WHEN NOT EXISTS (SELECT 1 FROM countries c WHERE c.code = NEW.country_code AND c.is_active = 1)
  OR NOT EXISTS (SELECT 1 FROM listings l WHERE l.id = NEW.listing_id
                   AND l.country_code = NEW.country_code AND l.seller_id = NEW.seller_id)
  OR NOT EXISTS (SELECT 1 FROM users u WHERE u.id = NEW.buyer_id AND u.country_code = NEW.country_code)
  OR NOT EXISTS (SELECT 1 FROM users u WHERE u.id = NEW.seller_id AND u.country_code = NEW.country_code)
BEGIN SELECT RAISE(ABORT, 'country_isolation: deal_confirmations'); END;
CREATE TRIGGER trg_deal_confirmations_country_update
BEFORE UPDATE OF listing_id, seller_id, buyer_id, country_code ON deal_confirmations
WHEN NOT EXISTS (SELECT 1 FROM listings l WHERE l.id = NEW.listing_id
                   AND l.country_code = NEW.country_code AND l.seller_id = NEW.seller_id)
  OR NOT EXISTS (SELECT 1 FROM users u WHERE u.id = NEW.buyer_id AND u.country_code = NEW.country_code)
BEGIN SELECT RAISE(ABORT, 'country_isolation: deal_confirmations'); END;

CREATE TRIGGER trg_deal_ratings_country_insert
BEFORE INSERT ON deal_ratings
WHEN NOT EXISTS (SELECT 1 FROM countries c WHERE c.code = NEW.country_code AND c.is_active = 1)
  OR NOT EXISTS (SELECT 1 FROM deal_confirmations d WHERE d.id = NEW.deal_id
                   AND d.country_code = NEW.country_code
                   AND NEW.author_id IN (d.buyer_id, d.seller_id)
                   AND NEW.subject_id IN (d.buyer_id, d.seller_id))
BEGIN SELECT RAISE(ABORT, 'country_isolation: deal_ratings'); END;

CREATE TRIGGER trg_deal_receipts_country_insert
BEFORE INSERT ON deal_receipts
WHEN NOT EXISTS (SELECT 1 FROM countries c WHERE c.code = NEW.country_code AND c.is_active = 1)
  OR NOT EXISTS (SELECT 1 FROM listings l WHERE l.id = NEW.listing_id
                   AND l.country_code = NEW.country_code AND l.seller_id = NEW.seller_id)
  OR NOT EXISTS (SELECT 1 FROM users u WHERE u.id = NEW.buyer_id AND u.country_code = NEW.country_code)
  OR NOT EXISTS (SELECT 1 FROM users u WHERE u.id = NEW.seller_id AND u.country_code = NEW.country_code)
BEGIN SELECT RAISE(ABORT, 'country_isolation: deal_receipts'); END;
CREATE TRIGGER trg_deal_receipts_country_update
BEFORE UPDATE OF listing_id, seller_id, buyer_id, country_code ON deal_receipts
WHEN NOT EXISTS (SELECT 1 FROM listings l WHERE l.id = NEW.listing_id
                   AND l.country_code = NEW.country_code AND l.seller_id = NEW.seller_id)
  OR NOT EXISTS (SELECT 1 FROM users u WHERE u.id = NEW.buyer_id AND u.country_code = NEW.country_code)
BEGIN SELECT RAISE(ABORT, 'country_isolation: deal_receipts'); END;

CREATE TRIGGER trg_deal_stories_country_insert
BEFORE INSERT ON deal_stories
WHEN NOT EXISTS (SELECT 1 FROM countries c WHERE c.code = NEW.country_code AND c.is_active = 1)
  OR NOT EXISTS (SELECT 1 FROM deal_confirmations d WHERE d.id = NEW.id
                   AND d.country_code = NEW.country_code AND d.listing_id = NEW.listing_id
                   AND d.status = 'confirmed')
BEGIN SELECT RAISE(ABORT, 'country_isolation: deal_stories'); END;
