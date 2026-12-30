-- S18 offers completion (2026-12-30): buyer withdraw, multi-round
-- counter negotiation with a cap, accept = temporary reservation +
-- real cv_ conversation + closing the other open offers, expiry
-- notification bookkeeping, and amount-limit bookkeeping.
-- Direct classifieds only: an accepted offer records an offline
-- agreement and a temporary hold; no payment, escrow, wallet or
-- guarantee is created anywhere in this slice.
--
-- Numbering: 0063 claimed by S18 (renumbered from 0064 when main
-- was merged after #712, 2026-12-30; 0062 is reserved for S17,
-- which merges before S18); apply in lexical order before
-- deploying code that reads the new columns.
--
-- listing_offers is rebuilt (SQLite cannot widen a CHECK) to add the
-- 'withdrawn' (buyer withdrew) and 'superseded' (closed because
-- another offer on the listing was accepted) statuses plus:
--   counter_rounds          counter moves so far (cap enforced in code)
--   last_buyer_amount_minor / last_seller_amount_minor
--                           each side's latest number, so a counter
--                           must actually move toward the other side
--   conversation_id         the cv_ thread opened on accept
--   reservation_id          the listing_reservations hold on accept
--   reserve_until           when that temporary hold lapses
--   expiry_notified_at      expiry notification sent (once, deduped)
--   closed_reason           'withdrawn_by_buyer' | 'another_offer_accepted'
-- No table references listing_offers, so the rebuild is FK-safe.
-- Indexes and the 0015 country triggers are recreated verbatim.

CREATE TABLE listing_offers_new (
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
                                          'rejected', 'expired', 'auto_rejected',
                                          'withdrawn', 'superseded')),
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
  counter_rounds        INTEGER NOT NULL DEFAULT 0 CHECK (counter_rounds >= 0),
  last_buyer_amount_minor  INTEGER CHECK (last_buyer_amount_minor IS NULL OR last_buyer_amount_minor > 0),
  last_seller_amount_minor INTEGER CHECK (last_seller_amount_minor IS NULL OR last_seller_amount_minor > 0),
  conversation_id       TEXT CHECK (conversation_id IS NULL OR length(conversation_id) BETWEEN 4 AND 128),
  reservation_id        TEXT CHECK (reservation_id IS NULL OR length(reservation_id) BETWEEN 4 AND 128),
  reserve_until         INTEGER,
  expiry_notified_at    INTEGER,
  closed_reason         TEXT CHECK (closed_reason IS NULL OR
                        closed_reason IN ('withdrawn_by_buyer',
                                          'another_offer_accepted')),
  CHECK (buyer_id <> seller_id)
);
INSERT INTO listing_offers_new
  (id, country_code, listing_id, seller_id, buyer_id, amount_minor,
   original_amount_minor, counter_amount_minor, accepted_amount_minor,
   currency_code, message, status, auto_reject_reason, countered_by,
   haggle_auto, client_offer_id, client_action_id, decision_message,
   decision_at, decision_by, history_json, expires_at, created_at,
   updated_at, counter_rounds, last_buyer_amount_minor,
   last_seller_amount_minor)
  SELECT id, country_code, listing_id, seller_id, buyer_id, amount_minor,
         original_amount_minor, counter_amount_minor, accepted_amount_minor,
         currency_code, message, status, auto_reject_reason, countered_by,
         haggle_auto, client_offer_id, client_action_id, decision_message,
         decision_at, decision_by, history_json, expires_at, created_at,
         updated_at,
         -- Backfill: a countered row has had at least one counter move;
         -- the buyer's last number is the original, the seller's is the
         -- counter amount when present.
         CASE WHEN status = 'countered' THEN 1 ELSE 0 END,
         original_amount_minor,
         counter_amount_minor
  FROM listing_offers;
DROP TABLE listing_offers;
ALTER TABLE listing_offers_new RENAME TO listing_offers;
CREATE UNIQUE INDEX uq_listing_offers_client
  ON listing_offers(buyer_id, client_offer_id) WHERE client_offer_id IS NOT NULL;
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
-- Expiry sweep: open offers past expires_at, oldest first.
CREATE INDEX idx_listing_offers_expiry_sweep
  ON listing_offers(status, expires_at)
  WHERE status IN ('pending', 'countered');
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

-- Exactly one live hold per listing, enforced by the database so two
-- racing accepts (or an accept racing a reservation accept) cannot
-- both land: the loser's batch rolls back whole. Rows whose hold has
-- already lapsed are expired first, and any pre-existing duplicate
-- live holds keep only the most recently updated one, so the unique
-- index can always be created on real data.
UPDATE listing_reservations SET status = 'expired'
  WHERE status = 'reserved'
    AND expires_at <= CAST(strftime('%s', 'now') AS INTEGER) * 1000;
UPDATE listing_reservations SET status = 'expired'
  WHERE status = 'reserved' AND EXISTS (
    SELECT 1 FROM listing_reservations other
    WHERE other.listing_id = listing_reservations.listing_id
      AND other.status = 'reserved'
      AND (other.updated_at > listing_reservations.updated_at
           OR (other.updated_at = listing_reservations.updated_at
               AND other.id > listing_reservations.id)));
CREATE UNIQUE INDEX uq_reservation_one_reserved_per_listing
  ON listing_reservations(listing_id) WHERE status = 'reserved';
