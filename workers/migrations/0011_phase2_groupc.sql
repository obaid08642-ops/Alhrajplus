-- Alhrajplus D1 migration 0011: Phase 2 remainder group C (seller
-- auto-reply / bulk import / dashboard / scheduled renew / showcase /
-- trade-ins / analytics, response-time, AI helpers, meta catalogs,
-- locations get/path/locate/detect, search empty/multi-location/log,
-- real-estate unit groups, car report, short videos, delete answer).
-- Numbering: after 0009/0010. Shared tables are created exactly once
-- with unified contracts: price_drop_schedules + user_cars +
-- user_car_records in 0009, trade_ins in 0010; this file creates only
-- group C's own tables (seller_events included -- no other slice
-- creates it).
--
-- Isolation: every table carries country_code stamped from the account
-- (private) or the listing/car (public), with triggers refusing any row
-- whose country differs from its owner/listing. Coins stay earned-only:
-- showcase spends through the existing coins_ledger (feature_spend);
-- scheduled renew is free automation and charges nothing, ever.

-- Seller-approved auto-reply: one config per seller, opt-in only.
CREATE TABLE seller_auto_replies (
  user_id      TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  country_code TEXT NOT NULL REFERENCES countries(code),
  enabled      INTEGER NOT NULL DEFAULT 0 CHECK (enabled IN (0, 1)),
  template     TEXT NOT NULL DEFAULT '' CHECK (length(template) <= 500),
  created_at   INTEGER NOT NULL,
  updated_at   INTEGER NOT NULL,
  CHECK (enabled = 0 OR length(trim(template)) >= 5)
);
CREATE TRIGGER trg_seller_auto_replies_country_insert
BEFORE INSERT ON seller_auto_replies
WHEN NOT EXISTS (
  SELECT 1 FROM users u
   WHERE u.id = NEW.user_id AND u.country_code = NEW.country_code
)
BEGIN
  SELECT RAISE(ABORT, 'country_isolation: auto-reply country must match account country');
END;
CREATE TRIGGER trg_seller_auto_replies_country_update
BEFORE UPDATE OF user_id, country_code ON seller_auto_replies
WHEN NOT EXISTS (
  SELECT 1 FROM users u
   WHERE u.id = NEW.user_id AND u.country_code = NEW.country_code
)
BEGIN
  SELECT RAISE(ABORT, 'country_isolation: auto-reply country must match account country');
END;

-- Scheduled free renewals (automation of the always-free 24h renew).
CREATE TABLE scheduled_renews (
  id           TEXT PRIMARY KEY,
  user_id      TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  country_code TEXT NOT NULL REFERENCES countries(code),
  listing_id   TEXT NOT NULL REFERENCES listings(id) ON DELETE CASCADE,
  run_at       INTEGER NOT NULL,
  status       TEXT NOT NULL DEFAULT 'scheduled'
               CHECK (status IN ('scheduled', 'done', 'failed', 'cancelled')),
  error        TEXT,
  created_at   INTEGER NOT NULL,
  done_at      INTEGER,
  UNIQUE (user_id, listing_id, run_at)
);
CREATE INDEX idx_scheduled_renews_due
  ON scheduled_renews(status, run_at) WHERE status = 'scheduled';
CREATE INDEX idx_scheduled_renews_user
  ON scheduled_renews(country_code, user_id, run_at);
CREATE TRIGGER trg_scheduled_renews_country_insert
BEFORE INSERT ON scheduled_renews
WHEN NOT EXISTS (
  SELECT 1 FROM listings l
   WHERE l.id = NEW.listing_id AND l.country_code = NEW.country_code
     AND l.seller_id = NEW.user_id
) OR NOT EXISTS (
  SELECT 1 FROM users u
   WHERE u.id = NEW.user_id AND u.country_code = NEW.country_code
)
BEGIN
  SELECT RAISE(ABORT, 'country_isolation: scheduled renew country must match listing, owner and account');
END;

-- Bulk import identity + showcase window on listings.
ALTER TABLE listings ADD COLUMN bulk_external_id TEXT;
ALTER TABLE listings ADD COLUMN showcase_until INTEGER;
CREATE UNIQUE INDEX uq_listings_bulk_external
  ON listings(seller_id, country_code, bulk_external_id)
  WHERE bulk_external_id IS NOT NULL AND deleted_at IS NULL;
CREATE INDEX idx_listings_showcase
  ON listings(country_code, showcase_until DESC)
  WHERE status = 'active' AND deleted_at IS NULL AND showcase_until IS NOT NULL;
-- Short-video feed keyset (created_at, id) behind the country predicate.
CREATE INDEX idx_listings_public_created
  ON listings(country_code, created_at DESC, id DESC)
  WHERE status = 'active' AND deleted_at IS NULL;
CREATE INDEX idx_media_listing_video
  ON media_assets(listing_id, kind, status)
  WHERE kind = 'video' AND deleted_at IS NULL;

-- Trade-ins: created in 0010 with the unified contract (group B
-- writes, group C reads the seller inbox); not recreated here.

-- Seller analytics events (impressions/views/contacts). Views/contacts
-- also have first-class ledgers (listing_counter_events /
-- listing_contact_reveals); this table is the impression + coalesced
-- source. Own data only: seller_id is the only read scope.
CREATE TABLE seller_events (
  id           TEXT PRIMARY KEY,
  country_code TEXT NOT NULL REFERENCES countries(code),
  seller_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  listing_id   TEXT REFERENCES listings(id) ON DELETE CASCADE,
  kind         TEXT NOT NULL CHECK (kind IN ('impressions', 'views', 'contacts')),
  count        INTEGER NOT NULL DEFAULT 1 CHECK (count >= 1),
  created_at   INTEGER NOT NULL
);
CREATE INDEX idx_seller_events_seller_time
  ON seller_events(country_code, seller_id, created_at DESC);
CREATE TRIGGER trg_seller_events_country_insert
BEFORE INSERT ON seller_events
WHEN NOT EXISTS (
  SELECT 1 FROM users u
   WHERE u.id = NEW.seller_id AND u.country_code = NEW.country_code
) OR (NEW.listing_id IS NOT NULL AND NOT EXISTS (
  SELECT 1 FROM listings l
   WHERE l.id = NEW.listing_id AND l.country_code = NEW.country_code
     AND l.seller_id = NEW.seller_id
))
BEGIN
  SELECT RAISE(ABORT, 'country_isolation: seller event country must match seller and listing');
END;

-- Dialect dictionary learning from zero-result searches (per country;
-- a term learned in EG never suggests in SA until reviewed there).
CREATE TABLE dialect_candidates (
  term           TEXT NOT NULL CHECK (length(term) BETWEEN 2 AND 60),
  country_code   TEXT NOT NULL REFERENCES countries(code),
  empty_searches INTEGER NOT NULL DEFAULT 1 CHECK (empty_searches >= 1),
  status         TEXT NOT NULL DEFAULT 'pending_review'
                 CHECK (status IN ('pending_review', 'approved', 'rejected')),
  created_at     INTEGER NOT NULL,
  updated_at     INTEGER NOT NULL,
  PRIMARY KEY (country_code, term)
);

-- Search log aggregates (per country) + one-vote-per-identity-per-day
-- poisoning guard. identity_hash is a SHA-256 of user id or IP+UA; raw
-- IPs are never stored. PII-shaped queries never reach search_terms.
CREATE TABLE search_terms (
  country_code TEXT NOT NULL REFERENCES countries(code),
  q_norm       TEXT NOT NULL CHECK (length(q_norm) BETWEEN 1 AND 100),
  q            TEXT NOT NULL,
  count        INTEGER NOT NULL DEFAULT 0 CHECK (count >= 0),
  zero_count   INTEGER NOT NULL DEFAULT 0 CHECK (zero_count >= 0),
  hit_count    INTEGER NOT NULL DEFAULT 0 CHECK (hit_count >= 0),
  last_results INTEGER,
  last_seen_at INTEGER NOT NULL,
  PRIMARY KEY (country_code, q_norm)
);
CREATE INDEX idx_search_terms_country_count
  ON search_terms(country_code, count DESC);
CREATE TABLE search_term_votes (
  identity_hash TEXT NOT NULL CHECK (length(identity_hash) BETWEEN 16 AND 128),
  country_code  TEXT NOT NULL REFERENCES countries(code),
  q_norm        TEXT NOT NULL,
  day           TEXT NOT NULL CHECK (length(day) = 10),
  created_at    INTEGER NOT NULL,
  PRIMARY KEY (identity_hash, country_code, q_norm, day)
);

-- Owner car file + records: user_cars / user_car_records are created
-- in 0009 (group A CRUD) with the unified contract group C's report
-- reads: share_token_hash (SHA-256, raw token never stored),
-- documents_json ({inspection|insurance|registration: {expiry}}; no
-- plate/VIN ever leaves in the report), deleted_at, and records in
-- user_car_records (not a separate car_records table). Not recreated
-- here; the 0009 country-isolation triggers already cover both.

-- Response-time scan: conversations of one seller in one country,
-- messages oldest-first (truncation can only lose a sample, never
-- shorten one).
CREATE INDEX idx_messages_country_created
  ON messages(country_code, created_at ASC, id ASC);
