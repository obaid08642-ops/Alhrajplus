-- S32b free growth (U-082/U-083): free showroom/agency entities,
-- giveaway/reuse section. Completely free: no plan/subscription/fee
-- columns exist; earned referral coins (0051) untouched. Country
-- isolation on every table. Number 0068 coordinated after 0067;
-- parallel slices may renumber at merge simulation.

CREATE TABLE IF NOT EXISTS seller_entities (
  id           TEXT PRIMARY KEY,
  country_code TEXT NOT NULL REFERENCES countries(code),
  owner_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind         TEXT NOT NULL CHECK (kind IN ('showroom','agency','store')),
  name         TEXT NOT NULL CHECK (length(trim(name)) BETWEEN 3 AND 100),
  slug         TEXT NOT NULL,
  description  TEXT NOT NULL DEFAULT '' CHECK (length(description) <= 1000),
  city         TEXT,
  categories_json TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(categories_json)),
  status       TEXT NOT NULL DEFAULT 'active'
               CHECK (status IN ('active','paused','deleted')),
  created_at   INTEGER NOT NULL,
  updated_at   INTEGER NOT NULL,
  UNIQUE (country_code, slug)
);
CREATE INDEX IF NOT EXISTS idx_seller_entities_country_kind
  ON seller_entities(country_code, status, kind, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_seller_entities_owner
  ON seller_entities(owner_id, country_code, status);

CREATE TABLE IF NOT EXISTS seller_entity_members (
  id           TEXT PRIMARY KEY,
  entity_id    TEXT NOT NULL REFERENCES seller_entities(id) ON DELETE CASCADE,
  country_code TEXT NOT NULL REFERENCES countries(code),
  user_id      TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role         TEXT NOT NULL DEFAULT 'member'
               CHECK (role IN ('manager','member')),
  status       TEXT NOT NULL DEFAULT 'invited'
               CHECK (status IN ('invited','active','declined','removed')),
  invited_by   TEXT REFERENCES users(id),
  created_at   INTEGER NOT NULL,
  updated_at   INTEGER NOT NULL,
  joined_at    INTEGER,
  UNIQUE (entity_id, user_id)
);
CREATE INDEX IF NOT EXISTS idx_entity_members_user
  ON seller_entity_members(user_id, status);
CREATE INDEX IF NOT EXISTS idx_entity_members_entity
  ON seller_entity_members(entity_id, status);

CREATE TABLE IF NOT EXISTS seller_entity_audit (
  id         TEXT PRIMARY KEY,
  entity_id  TEXT NOT NULL REFERENCES seller_entities(id) ON DELETE CASCADE,
  actor_id   TEXT NOT NULL REFERENCES users(id),
  action     TEXT NOT NULL,
  meta_json  TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(meta_json)),
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_entity_audit_entity_time
  ON seller_entity_audit(entity_id, created_at DESC);

-- Giveaway/reuse on listings: intentional labelled zero only.
ALTER TABLE listings ADD COLUMN entity_id TEXT
  REFERENCES seller_entities(id) ON DELETE SET NULL;
ALTER TABLE listings ADD COLUMN giveaway_kind TEXT
  CHECK (giveaway_kind IS NULL OR
         giveaway_kind IN ('giveaway','reuse','donation'));
ALTER TABLE listings ADD COLUMN giveaway_state TEXT
  CHECK (giveaway_state IS NULL OR
         giveaway_state IN ('available','claimed'));
ALTER TABLE listings ADD COLUMN giveaway_condition TEXT
  CHECK (giveaway_condition IS NULL OR giveaway_condition IN
         ('new','like_new','good','used','needs_repair'));
CREATE INDEX IF NOT EXISTS idx_listings_entity
  ON listings(country_code, entity_id, status, created_at DESC)
  WHERE entity_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_listings_free_section
  ON listings(country_code, price_type, giveaway_kind, created_at DESC)
  WHERE price_type = 'free' AND status = 'active';
-- A giveaway row must be an intentional zero, never a priced listing
-- wearing a free label.
CREATE TRIGGER IF NOT EXISTS trg_listings_giveaway_zero_insert
BEFORE INSERT ON listings
WHEN NEW.giveaway_kind IS NOT NULL
 AND (NEW.price_type <> 'free' OR COALESCE(NEW.price_minor, 0) <> 0)
BEGIN
  SELECT RAISE(ABORT, 'giveaway: price must be intentional zero');
END;
CREATE TRIGGER IF NOT EXISTS trg_listings_giveaway_zero_update
BEFORE UPDATE ON listings
WHEN NEW.giveaway_kind IS NOT NULL
 AND (NEW.price_type <> 'free' OR COALESCE(NEW.price_minor, 0) <> 0)
BEGIN
  SELECT RAISE(ABORT, 'giveaway: price must be intentional zero');
END;

CREATE TABLE IF NOT EXISTS giveaway_claims (
  id               TEXT PRIMARY KEY,
  country_code     TEXT NOT NULL REFERENCES countries(code),
  listing_id       TEXT NOT NULL REFERENCES listings(id) ON DELETE CASCADE,
  listing_title    TEXT NOT NULL DEFAULT '',
  giver_id         TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  claimer_id       TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  status           TEXT NOT NULL DEFAULT 'pending'
                   CHECK (status IN ('pending','accepted','declined')),
  pledge_no_resale INTEGER NOT NULL DEFAULT 1 CHECK (pledge_no_resale = 1),
  message          TEXT CHECK (message IS NULL OR length(message) <= 500),
  created_at       INTEGER NOT NULL,
  decided_at       INTEGER,
  CHECK (giver_id <> claimer_id)
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_giveaway_claim_pending
  ON giveaway_claims(listing_id, claimer_id) WHERE status = 'pending';
CREATE INDEX IF NOT EXISTS idx_giveaway_claims_claimer
  ON giveaway_claims(claimer_id, status, decided_at DESC);
CREATE INDEX IF NOT EXISTS idx_giveaway_claims_giver
  ON giveaway_claims(giver_id, status, created_at DESC);
