-- Alhrajplus D1 migration 0010: Phase 2 group B listing adjuncts.
-- Quality score (stateless), reconfirm-due/reconfirm/confirm-availability
-- freshness stamps, trending (reads listings), shares (dedupe ledger),
-- boost state (boosted_until already exists; purchase is Phase 5 coins),
-- car timeline, moving mode, possession challenge, price-drop schedule,
-- price position (reads listings), price votes, reserve requests,
-- trade-ins, listing translation cache.
-- Numbering: after 0009 (group A). price_drop_schedules is created in
-- 0009 with the unified contract; this file only indexes it.
-- Direct classifieds only: reserve/trade-in rows are
-- buyer<->seller intent records; no payment/escrow/shipping/guarantee.
--
-- Isolation: every child row carries country_code stamped from the
-- account/listing (never the client) and triggers refuse any row whose
-- country differs from its listing or its actor/seller (DB-enforced).

-- Freshness stamps on listings (legacy availability_confirmed_at /
-- reconfirm_prompted_at). NULL = never confirmed; created_at is the
-- fallback confirmation (posting is a confirmation).
ALTER TABLE listings ADD COLUMN availability_confirmed_at INTEGER;
ALTER TABLE listings ADD COLUMN reconfirm_prompted_at INTEGER;
CREATE INDEX idx_listings_reconfirm_due
  ON listings(country_code, seller_id, availability_confirmed_at, created_at)
  WHERE status = 'active' AND deleted_at IS NULL;
CREATE INDEX idx_listings_trending
  ON listings(country_code, view_count DESC, created_at DESC, id DESC)
  WHERE status = 'active' AND deleted_at IS NULL;

-- Shares: one row per (sharer, client_share_id) — the dedupe key makes
-- share creation idempotent; reward qualification is Phase 5 coins.
CREATE TABLE listing_shares (
  id              TEXT PRIMARY KEY,
  country_code    TEXT NOT NULL REFERENCES countries(code),
  listing_id      TEXT NOT NULL REFERENCES listings(id) ON DELETE CASCADE,
  sharer_id       TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  channel         TEXT NOT NULL CHECK (length(channel) BETWEEN 2 AND 40),
  client_share_id TEXT NOT NULL
                  CHECK (length(client_share_id) BETWEEN 8 AND 160),
  status          TEXT NOT NULL DEFAULT 'created'
                  CHECK (status IN ('created', 'rewarded')),
  created_at      INTEGER NOT NULL,
  UNIQUE (sharer_id, client_share_id)
);
CREATE INDEX idx_listing_shares_listing
  ON listing_shares(country_code, listing_id, created_at DESC);

-- Price votes: one row per (listing, voter); aggregate is computed from
-- real rows behind the >=5 distinct-voter honesty gate (app layer).
CREATE TABLE price_votes (
  id                  TEXT PRIMARY KEY,
  country_code        TEXT NOT NULL REFERENCES countries(code),
  listing_id          TEXT NOT NULL REFERENCES listings(id) ON DELETE CASCADE,
  user_id             TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  seller_id           TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  vote                TEXT NOT NULL CHECK (vote IN ('fair', 'expensive')),
  weight              REAL NOT NULL DEFAULT 1.0
                      CHECK (weight BETWEEN 0.5 AND 2.0),
  price_at_vote_minor INTEGER NOT NULL CHECK (price_at_vote_minor > 0),
  created_at          INTEGER NOT NULL,
  updated_at          INTEGER NOT NULL,
  UNIQUE (listing_id, user_id)
);
CREATE INDEX idx_price_votes_listing
  ON price_votes(country_code, listing_id);
CREATE INDEX idx_price_votes_user_day
  ON price_votes(user_id, country_code, created_at DESC);

-- Price-drop schedule: table + country triggers are created in 0009
-- with the unified contract (see there); group B only adds the
-- one-live-per-listing partial unique index and the due-sweep index.
-- The sweep that applies due drops is a later cron slice; the floor
-- price is owner-only and never leaves in the public label.
CREATE UNIQUE INDEX uq_price_drop_live
  ON price_drop_schedules(listing_id)
  WHERE status IN ('active', 'paused');
CREATE INDEX idx_price_drop_due
  ON price_drop_schedules(status, next_drop_at)
  WHERE status = 'active';

-- Moving mode: one row per listing, computed label only.
CREATE TABLE moving_modes (
  listing_id       TEXT PRIMARY KEY REFERENCES listings(id) ON DELETE CASCADE,
  country_code     TEXT NOT NULL REFERENCES countries(code),
  seller_id        TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  deadline         INTEGER NOT NULL,
  started_at       INTEGER NOT NULL,
  max_discount_pct REAL NOT NULL
                   CHECK (max_discount_pct BETWEEN 5 AND 50),
  created_at       INTEGER NOT NULL,
  updated_at       INTEGER NOT NULL,
  CHECK (deadline > started_at)
);

-- Car timeline: seller-declared entries (append-only merge in app).
CREATE TABLE car_timelines (
  listing_id   TEXT PRIMARY KEY REFERENCES listings(id) ON DELETE CASCADE,
  country_code TEXT NOT NULL REFERENCES countries(code),
  seller_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  entries_json TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(entries_json)),
  fingerprint  TEXT,
  created_at   INTEGER NOT NULL,
  updated_at   INTEGER NOT NULL
);
CREATE INDEX idx_car_timelines_fingerprint
  ON car_timelines(country_code, fingerprint);

-- Possession: challenge state (salted hash only, never the code) plus
-- the completed badge; challenge log enforces the daily mint limit.
CREATE TABLE listing_possession (
  listing_id         TEXT PRIMARY KEY REFERENCES listings(id) ON DELETE CASCADE,
  country_code       TEXT NOT NULL REFERENCES countries(code),
  seller_id          TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  code_hash          TEXT,
  code_salt          TEXT,
  challenge_expires_at INTEGER,
  attempts           INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  photo_url          TEXT,
  completed_at       INTEGER,
  badge_expires_at   INTEGER,
  basis              TEXT,
  created_at         INTEGER NOT NULL,
  updated_at         INTEGER NOT NULL
);
CREATE TABLE possession_challenges (
  id           TEXT PRIMARY KEY,
  country_code TEXT NOT NULL REFERENCES countries(code),
  listing_id   TEXT NOT NULL REFERENCES listings(id) ON DELETE CASCADE,
  user_id      TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at   INTEGER NOT NULL
);
CREATE INDEX idx_possession_challenges_listing_day
  ON possession_challenges(listing_id, created_at DESC);

-- Reserve requests: buyer asks, seller decides (respond is a later
-- slice). At most one open request per (buyer, listing).
CREATE TABLE listing_reservations (
  id           TEXT PRIMARY KEY,
  country_code TEXT NOT NULL REFERENCES countries(code),
  listing_id   TEXT NOT NULL REFERENCES listings(id) ON DELETE CASCADE,
  buyer_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  seller_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  hold_hours   INTEGER NOT NULL CHECK (hold_hours BETWEEN 1 AND 168),
  message      TEXT NOT NULL DEFAULT '' CHECK (length(message) <= 500),
  status       TEXT NOT NULL DEFAULT 'requested'
               CHECK (status IN ('requested', 'reserved', 'rejected',
                                 'cancelled', 'released', 'completed',
                                 'expired')),
  expires_at   INTEGER NOT NULL,
  created_at   INTEGER NOT NULL,
  updated_at   INTEGER NOT NULL,
  CHECK (buyer_id <> seller_id)
);
CREATE UNIQUE INDEX uq_reservation_open
  ON listing_reservations(buyer_id, listing_id)
  WHERE status IN ('requested', 'reserved');
CREATE INDEX idx_reservations_buyer
  ON listing_reservations(country_code, buyer_id, status, created_at DESC);
CREATE INDEX idx_reservations_listing
  ON listing_reservations(country_code, listing_id, status, expires_at);

-- Trade-ins: UNIFIED contract (integration 2026-12-21). Group B
-- creates (POST /listings/{id}/trade-in), group C reads the seller
-- inbox (GET /seller/trade-ins). Declared-value intent toward a
-- dealer listing; the estimated difference is arithmetic on declared
-- numbers only. Status union covers both slices (cancelled from B,
-- expired from C); updated_at is written by the creator. 0011 must
-- not recreate this table.
CREATE TABLE trade_ins (
  id                          TEXT PRIMARY KEY,
  country_code                TEXT NOT NULL REFERENCES countries(code),
  listing_id                  TEXT NOT NULL REFERENCES listings(id) ON DELETE CASCADE,
  seller_id                   TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  buyer_id                    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  trade_in_title              TEXT NOT NULL
                              CHECK (length(trade_in_title) BETWEEN 2 AND 120),
  message                     TEXT NOT NULL DEFAULT ''
                              CHECK (length(message) <= 1000),
  listing_price_minor         INTEGER NOT NULL CHECK (listing_price_minor > 0),
  trade_in_value_minor        INTEGER NOT NULL
                              CHECK (trade_in_value_minor >= 0),
  estimated_difference_minor  INTEGER NOT NULL,
  status                      TEXT NOT NULL DEFAULT 'pending'
                              CHECK (status IN ('pending', 'accepted',
                                                'rejected', 'cancelled',
                                                'expired')),
  created_at                  INTEGER NOT NULL,
  updated_at                  INTEGER NOT NULL,
  CHECK (buyer_id <> seller_id)
);
CREATE INDEX idx_trade_ins_seller
  ON trade_ins(country_code, seller_id, created_at DESC, id DESC);
CREATE INDEX idx_trade_ins_buyer
  ON trade_ins(country_code, buyer_id, created_at DESC);

-- Translation cache: keyed by hash of (country, target, source text);
-- rows are only written from a real provider response.
CREATE TABLE translation_cache (
  cache_key    TEXT PRIMARY KEY,
  country_code TEXT NOT NULL REFERENCES countries(code),
  target_lang  TEXT NOT NULL CHECK (length(target_lang) BETWEEN 2 AND 8),
  translated   TEXT NOT NULL,
  created_at   INTEGER NOT NULL
);

-- ---------------------------------------------------------------------------
-- Country-isolation triggers: child country must match listing country
-- and actor/seller home country, on insert and on re-pointing updates.
-- ---------------------------------------------------------------------------
CREATE TRIGGER trg_listing_shares_country_insert
BEFORE INSERT ON listing_shares
WHEN NOT EXISTS (SELECT 1 FROM listings l
  WHERE l.id = NEW.listing_id AND l.country_code = NEW.country_code)
  OR NOT EXISTS (SELECT 1 FROM users u
  WHERE u.id = NEW.sharer_id AND u.country_code = NEW.country_code)
BEGIN
  SELECT RAISE(ABORT, 'country_isolation: share country must match listing and sharer country');
END;
CREATE TRIGGER trg_listing_shares_country_update
BEFORE UPDATE OF listing_id, sharer_id, country_code ON listing_shares
WHEN NOT EXISTS (SELECT 1 FROM listings l
  WHERE l.id = NEW.listing_id AND l.country_code = NEW.country_code)
  OR NOT EXISTS (SELECT 1 FROM users u
  WHERE u.id = NEW.sharer_id AND u.country_code = NEW.country_code)
BEGIN
  SELECT RAISE(ABORT, 'country_isolation: share country must match listing and sharer country');
END;

CREATE TRIGGER trg_price_votes_country_insert
BEFORE INSERT ON price_votes
WHEN NOT EXISTS (SELECT 1 FROM listings l
  WHERE l.id = NEW.listing_id AND l.country_code = NEW.country_code
    AND l.seller_id = NEW.seller_id)
  OR NOT EXISTS (SELECT 1 FROM users u
  WHERE u.id = NEW.user_id AND u.country_code = NEW.country_code)
BEGIN
  SELECT RAISE(ABORT, 'country_isolation: price vote country must match listing, seller and voter country');
END;
CREATE TRIGGER trg_price_votes_country_update
BEFORE UPDATE OF listing_id, user_id, seller_id, country_code ON price_votes
WHEN NOT EXISTS (SELECT 1 FROM listings l
  WHERE l.id = NEW.listing_id AND l.country_code = NEW.country_code
    AND l.seller_id = NEW.seller_id)
  OR NOT EXISTS (SELECT 1 FROM users u
  WHERE u.id = NEW.user_id AND u.country_code = NEW.country_code)
BEGIN
  SELECT RAISE(ABORT, 'country_isolation: price vote country must match listing, seller and voter country');
END;

CREATE TRIGGER trg_moving_modes_country_insert
BEFORE INSERT ON moving_modes
WHEN NOT EXISTS (SELECT 1 FROM listings l
  WHERE l.id = NEW.listing_id AND l.country_code = NEW.country_code
    AND l.seller_id = NEW.seller_id)
BEGIN
  SELECT RAISE(ABORT, 'country_isolation: moving mode country must match listing and seller country');
END;
CREATE TRIGGER trg_moving_modes_country_update
BEFORE UPDATE OF listing_id, seller_id, country_code ON moving_modes
WHEN NOT EXISTS (SELECT 1 FROM listings l
  WHERE l.id = NEW.listing_id AND l.country_code = NEW.country_code
    AND l.seller_id = NEW.seller_id)
BEGIN
  SELECT RAISE(ABORT, 'country_isolation: moving mode country must match listing and seller country');
END;

CREATE TRIGGER trg_car_timelines_country_insert
BEFORE INSERT ON car_timelines
WHEN NOT EXISTS (SELECT 1 FROM listings l
  WHERE l.id = NEW.listing_id AND l.country_code = NEW.country_code
    AND l.seller_id = NEW.seller_id)
BEGIN
  SELECT RAISE(ABORT, 'country_isolation: car timeline country must match listing and seller country');
END;
CREATE TRIGGER trg_car_timelines_country_update
BEFORE UPDATE OF listing_id, seller_id, country_code ON car_timelines
WHEN NOT EXISTS (SELECT 1 FROM listings l
  WHERE l.id = NEW.listing_id AND l.country_code = NEW.country_code
    AND l.seller_id = NEW.seller_id)
BEGIN
  SELECT RAISE(ABORT, 'country_isolation: car timeline country must match listing and seller country');
END;

CREATE TRIGGER trg_listing_possession_country_insert
BEFORE INSERT ON listing_possession
WHEN NOT EXISTS (SELECT 1 FROM listings l
  WHERE l.id = NEW.listing_id AND l.country_code = NEW.country_code
    AND l.seller_id = NEW.seller_id)
BEGIN
  SELECT RAISE(ABORT, 'country_isolation: possession country must match listing and seller country');
END;
CREATE TRIGGER trg_listing_possession_country_update
BEFORE UPDATE OF listing_id, seller_id, country_code ON listing_possession
WHEN NOT EXISTS (SELECT 1 FROM listings l
  WHERE l.id = NEW.listing_id AND l.country_code = NEW.country_code
    AND l.seller_id = NEW.seller_id)
BEGIN
  SELECT RAISE(ABORT, 'country_isolation: possession country must match listing and seller country');
END;

CREATE TRIGGER trg_possession_challenges_country_insert
BEFORE INSERT ON possession_challenges
WHEN NOT EXISTS (SELECT 1 FROM listings l
  WHERE l.id = NEW.listing_id AND l.country_code = NEW.country_code
    AND l.seller_id = NEW.user_id)
BEGIN
  SELECT RAISE(ABORT, 'country_isolation: possession challenge country must match listing and owner country');
END;

CREATE TRIGGER trg_reservations_country_insert
BEFORE INSERT ON listing_reservations
WHEN NOT EXISTS (SELECT 1 FROM listings l
  WHERE l.id = NEW.listing_id AND l.country_code = NEW.country_code
    AND l.seller_id = NEW.seller_id)
  OR NOT EXISTS (SELECT 1 FROM users u
  WHERE u.id = NEW.buyer_id AND u.country_code = NEW.country_code)
BEGIN
  SELECT RAISE(ABORT, 'country_isolation: reservation country must match listing, seller and buyer country');
END;
CREATE TRIGGER trg_reservations_country_update
BEFORE UPDATE OF listing_id, buyer_id, seller_id, country_code
ON listing_reservations
WHEN NOT EXISTS (SELECT 1 FROM listings l
  WHERE l.id = NEW.listing_id AND l.country_code = NEW.country_code
    AND l.seller_id = NEW.seller_id)
  OR NOT EXISTS (SELECT 1 FROM users u
  WHERE u.id = NEW.buyer_id AND u.country_code = NEW.country_code)
BEGIN
  SELECT RAISE(ABORT, 'country_isolation: reservation country must match listing, seller and buyer country');
END;

CREATE TRIGGER trg_trade_ins_country_insert
BEFORE INSERT ON trade_ins
WHEN NOT EXISTS (SELECT 1 FROM listings l
  WHERE l.id = NEW.listing_id AND l.country_code = NEW.country_code
    AND l.seller_id = NEW.seller_id)
  OR NOT EXISTS (SELECT 1 FROM users u
  WHERE u.id = NEW.buyer_id AND u.country_code = NEW.country_code)
BEGIN
  SELECT RAISE(ABORT, 'country_isolation: trade-in country must match listing, seller and buyer country');
END;
CREATE TRIGGER trg_trade_ins_country_update
BEFORE UPDATE OF listing_id, buyer_id, seller_id, country_code ON trade_ins
WHEN NOT EXISTS (SELECT 1 FROM listings l
  WHERE l.id = NEW.listing_id AND l.country_code = NEW.country_code
    AND l.seller_id = NEW.seller_id)
  OR NOT EXISTS (SELECT 1 FROM users u
  WHERE u.id = NEW.buyer_id AND u.country_code = NEW.country_code)
BEGIN
  SELECT RAISE(ABORT, 'country_isolation: trade-in country must match listing, seller and buyer country');
END;
