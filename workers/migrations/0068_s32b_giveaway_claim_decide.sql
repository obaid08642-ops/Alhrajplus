-- S32b completion (U-082/U-083): giveaway claim lifecycle must not
-- end at 'pending'. The claimer may cancel a pending claim, so the
-- status CHECK gains 'cancelled' (SQLite cannot alter a CHECK in
-- place; rebuild preserving every row, same pattern as 0053), and
-- an accepted claim stamps who received the item and when on the
-- listing itself. Completely free: no fee/plan/coin columns.
-- Number 0068 follows 0067 (renumbered from 0069 at the
-- big-PR3 merge simulation).

ALTER TABLE listings ADD COLUMN giveaway_claimed_by TEXT
  REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE listings ADD COLUMN giveaway_claimed_at INTEGER;

CREATE TABLE giveaway_claims_new (
  id               TEXT PRIMARY KEY,
  country_code     TEXT NOT NULL REFERENCES countries(code),
  listing_id       TEXT NOT NULL REFERENCES listings(id) ON DELETE CASCADE,
  listing_title    TEXT NOT NULL DEFAULT '',
  giver_id         TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  claimer_id       TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  status           TEXT NOT NULL DEFAULT 'pending'
                   CHECK (status IN ('pending','accepted','declined','cancelled')),
  pledge_no_resale INTEGER NOT NULL DEFAULT 1 CHECK (pledge_no_resale = 1),
  message          TEXT CHECK (message IS NULL OR length(message) <= 500),
  created_at       INTEGER NOT NULL,
  decided_at       INTEGER,
  CHECK (giver_id <> claimer_id)
);
INSERT INTO giveaway_claims_new (id, country_code, listing_id,
  listing_title, giver_id, claimer_id, status, pledge_no_resale,
  message, created_at, decided_at)
SELECT id, country_code, listing_id, listing_title, giver_id,
  claimer_id, status, pledge_no_resale, message, created_at,
  decided_at FROM giveaway_claims;
DROP TABLE giveaway_claims;
ALTER TABLE giveaway_claims_new RENAME TO giveaway_claims;
CREATE UNIQUE INDEX uq_giveaway_claim_pending
  ON giveaway_claims(listing_id, claimer_id) WHERE status = 'pending';
CREATE INDEX idx_giveaway_claims_claimer
  ON giveaway_claims(claimer_id, status, decided_at DESC);
CREATE INDEX idx_giveaway_claims_giver
  ON giveaway_claims(giver_id, status, created_at DESC);
CREATE INDEX idx_giveaway_claims_listing
  ON giveaway_claims(listing_id, status, created_at DESC);
