-- Alhrajplus D1 migration 0018: Phase 5 group A — coins/economy.
-- Coins are EARNED ONLY (welcome bonus, publish tiers/missions, qualified
-- referral) and spent only on boost/feature. There is deliberately NO
-- topup/purchase table, reason or money column anywhere here: the wallet
-- routes are aliases over coins_ledger (0001, widened in 0015) and
-- POST /api/wallet/topup refuses with coins_not_for_sale.
-- Table names follow docs/schema-map.md (economy_config, mission_claims,
-- referral_events, referral_opens, ads, analytics_events). Admin write
-- surfaces (PUT /api/admin/economy/config, /api/admin/ads CRUD) are
-- Phase 5 group C; this migration only creates the tables they write.
-- Country isolation: every table carries country_code, FK/trigger-checked
-- against seeded countries, and user-owned rows must match the user's
-- account country (same trigger pattern as 0002).

-- Per-country economy overrides over the code defaults in
-- src/phase5-coins.ts (welcome_coins, boost_products, referral_coins,
-- referral_invitee_coins, referral_qualify_days, monthly_earn_cap,
-- publish_coins, coins_expiry_days). One row per (country, key);
-- value_json is a JSON scalar/array validated again on read, so a bad
-- admin write falls back to the code default instead of breaking reads.
CREATE TABLE economy_config (
  country_code TEXT NOT NULL REFERENCES countries(code),
  key          TEXT NOT NULL CHECK (length(key) BETWEEN 1 AND 64),
  value_json   TEXT NOT NULL CHECK (json_valid(value_json)),
  updated_by   TEXT REFERENCES users(id),
  updated_at   INTEGER NOT NULL,
  PRIMARY KEY (country_code, key)
);

-- One-time mission claims. The claim row + coins_ledger row
-- (reason='mission', ref_id=mission key) land in one D1 batch; the PK
-- makes a replayed claim return the original instead of double-paying.
CREATE TABLE mission_claims (
  user_id      TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  mission_key  TEXT NOT NULL CHECK (length(mission_key) BETWEEN 1 AND 64),
  country_code TEXT NOT NULL,
  coins        INTEGER NOT NULL CHECK (coins > 0),
  ledger_id    TEXT,
  claimed_at   INTEGER NOT NULL,
  PRIMARY KEY (user_id, mission_key)
);
CREATE INDEX idx_mission_claims_country
  ON mission_claims(country_code, mission_key, claimed_at DESC);

-- Referral: one stable invite code per user; an invitee links to exactly
-- one referrer, same country only. Qualification (invitee published a
-- listing + account-age gate from economy config) is evaluated lazily by
-- the routes; both parties are credited via coins_ledger
-- reason='referral' with per-event idempotency keys.
CREATE TABLE referral_profiles (
  user_id      TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  country_code TEXT NOT NULL,
  code         TEXT NOT NULL UNIQUE CHECK (length(code) BETWEEN 6 AND 32),
  created_at   INTEGER NOT NULL
);
CREATE INDEX idx_referral_profiles_country
  ON referral_profiles(country_code, created_at DESC);

CREATE TABLE referral_events (
  id           TEXT PRIMARY KEY,
  country_code TEXT NOT NULL,
  referrer_id  TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  invitee_id   TEXT NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
  code         TEXT NOT NULL,
  status       TEXT NOT NULL DEFAULT 'pending'
               CHECK (status IN ('pending', 'qualified', 'rejected')),
  created_at   INTEGER NOT NULL,
  qualified_at INTEGER,
  CHECK (referrer_id <> invitee_id)
);
CREATE INDEX idx_referral_events_referrer
  ON referral_events(country_code, referrer_id, status, created_at DESC);
CREATE INDEX idx_referral_events_pending
  ON referral_events(country_code, status, created_at)
  WHERE status = 'pending';

-- Invite-link opens (guest or signed-in), deduped per visitor hash so
-- refresh loops cannot inflate counts. Raw visitor ids are never stored.
CREATE TABLE referral_opens (
  id           TEXT PRIMARY KEY,
  country_code TEXT NOT NULL,
  code         TEXT NOT NULL,
  referrer_id  TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  visitor_hash TEXT NOT NULL,
  user_id      TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at   INTEGER NOT NULL,
  UNIQUE (code, visitor_hash)
);
CREATE INDEX idx_referral_opens_country
  ON referral_opens(country_code, code, created_at DESC);

-- House ads (admin-managed, group C writes). Country-scoped serving only;
-- impression/click counters move only via deduped ad_events below.
CREATE TABLE ads (
  id               TEXT PRIMARY KEY,
  country_code     TEXT NOT NULL REFERENCES countries(code),
  title            TEXT NOT NULL CHECK (length(trim(title)) BETWEEN 1 AND 200),
  body             TEXT NOT NULL DEFAULT '',
  ad_type          TEXT NOT NULL DEFAULT 'image'
                   CHECK (ad_type IN ('image', 'iframe', 'text')),
  image_url        TEXT NOT NULL DEFAULT '',
  link_url         TEXT NOT NULL DEFAULT '',
  iframe_url       TEXT NOT NULL DEFAULT '',
  iframe_width     INTEGER CHECK (iframe_width IS NULL OR iframe_width BETWEEN 1 AND 2000),
  iframe_height    INTEGER CHECK (iframe_height IS NULL OR iframe_height BETWEEN 1 AND 2000),
  placement        TEXT NOT NULL DEFAULT 'home'
                   CHECK (length(placement) BETWEEN 1 AND 64),
  priority         INTEGER NOT NULL DEFAULT 0,
  is_active        INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
  starts_at        INTEGER,
  ends_at          INTEGER,
  impression_count INTEGER NOT NULL DEFAULT 0 CHECK (impression_count >= 0),
  click_count      INTEGER NOT NULL DEFAULT 0 CHECK (click_count >= 0),
  created_by       TEXT REFERENCES users(id),
  created_at       INTEGER NOT NULL,
  updated_at       INTEGER NOT NULL,
  CHECK (ends_at IS NULL OR starts_at IS NULL OR ends_at > starts_at)
);
CREATE INDEX idx_ads_serving
  ON ads(country_code, placement, is_active, priority DESC, created_at DESC);

-- Deduped ad counters: one row per (ad, kind, client dedupe key).
-- counted flips 0->1 in the same batch that increments the ad counter,
-- so a replayed impression/click can never double-count.
CREATE TABLE ad_events (
  ad_id        TEXT NOT NULL REFERENCES ads(id) ON DELETE CASCADE,
  kind         TEXT NOT NULL CHECK (kind IN ('impression', 'click')),
  dedupe_key   TEXT NOT NULL CHECK (length(dedupe_key) BETWEEN 1 AND 160),
  country_code TEXT NOT NULL,
  user_id      TEXT REFERENCES users(id) ON DELETE SET NULL,
  counted      INTEGER NOT NULL DEFAULT 0 CHECK (counted IN (0, 1)),
  created_at   INTEGER NOT NULL,
  PRIMARY KEY (ad_id, kind, dedupe_key)
);
CREATE INDEX idx_ad_events_country
  ON ad_events(country_code, kind, created_at DESC);

-- Bounded product analytics. No PII: the route rejects PII keys/values,
-- props are flat scalars only, and country_code is stamped server-side
-- (account country, else resolved browse country) — never client input.
-- Sampled/pruned by a later cron (schema-map note); no raw IP/UA columns.
CREATE TABLE analytics_events (
  id           TEXT PRIMARY KEY,
  country_code TEXT NOT NULL,
  user_id      TEXT REFERENCES users(id) ON DELETE SET NULL,
  event_name   TEXT NOT NULL CHECK (length(event_name) BETWEEN 2 AND 64),
  props_json   TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(props_json)),
  created_at   INTEGER NOT NULL
);
CREATE INDEX idx_analytics_country_name
  ON analytics_events(country_code, event_name, created_at DESC);
CREATE INDEX idx_analytics_user
  ON analytics_events(user_id, created_at DESC) WHERE user_id IS NOT NULL;

-- ---------------------------------------------------------------------------
-- Country-isolation triggers (0002 pattern): seeded country must exist,
-- and user/ad-owned rows must carry the owner's country.
-- ---------------------------------------------------------------------------
CREATE TRIGGER trg_mission_claims_country_insert
BEFORE INSERT ON mission_claims
WHEN NOT EXISTS (SELECT 1 FROM users u WHERE u.id = NEW.user_id AND u.country_code = NEW.country_code)
BEGIN
  SELECT RAISE(ABORT, 'country_isolation: mission_claims country must match user country');
END;
CREATE TRIGGER trg_mission_claims_country_update
BEFORE UPDATE OF user_id, country_code ON mission_claims
WHEN NOT EXISTS (SELECT 1 FROM users u WHERE u.id = NEW.user_id AND u.country_code = NEW.country_code)
BEGIN
  SELECT RAISE(ABORT, 'country_isolation: mission_claims country must match user country');
END;

CREATE TRIGGER trg_referral_profiles_country_insert
BEFORE INSERT ON referral_profiles
WHEN NOT EXISTS (SELECT 1 FROM users u WHERE u.id = NEW.user_id AND u.country_code = NEW.country_code)
BEGIN
  SELECT RAISE(ABORT, 'country_isolation: referral_profiles country must match user country');
END;
CREATE TRIGGER trg_referral_profiles_country_update
BEFORE UPDATE OF user_id, country_code ON referral_profiles
WHEN NOT EXISTS (SELECT 1 FROM users u WHERE u.id = NEW.user_id AND u.country_code = NEW.country_code)
BEGIN
  SELECT RAISE(ABORT, 'country_isolation: referral_profiles country must match user country');
END;

CREATE TRIGGER trg_referral_events_country_insert
BEFORE INSERT ON referral_events
WHEN NOT EXISTS (SELECT 1 FROM users u WHERE u.id = NEW.referrer_id AND u.country_code = NEW.country_code)
  OR NOT EXISTS (SELECT 1 FROM users u WHERE u.id = NEW.invitee_id AND u.country_code = NEW.country_code)
BEGIN
  SELECT RAISE(ABORT, 'country_isolation: referral_events parties must share the event country');
END;
CREATE TRIGGER trg_referral_events_country_update
BEFORE UPDATE OF referrer_id, invitee_id, country_code ON referral_events
WHEN NOT EXISTS (SELECT 1 FROM users u WHERE u.id = NEW.referrer_id AND u.country_code = NEW.country_code)
  OR NOT EXISTS (SELECT 1 FROM users u WHERE u.id = NEW.invitee_id AND u.country_code = NEW.country_code)
BEGIN
  SELECT RAISE(ABORT, 'country_isolation: referral_events parties must share the event country');
END;

CREATE TRIGGER trg_referral_opens_country_insert
BEFORE INSERT ON referral_opens
WHEN NOT EXISTS (SELECT 1 FROM countries c WHERE c.code = NEW.country_code)
  OR NOT EXISTS (SELECT 1 FROM users u WHERE u.id = NEW.referrer_id AND u.country_code = NEW.country_code)
BEGIN
  SELECT RAISE(ABORT, 'country_isolation: referral_opens country must match referrer country');
END;

CREATE TRIGGER trg_ad_events_country_insert
BEFORE INSERT ON ad_events
WHEN NOT EXISTS (SELECT 1 FROM ads a WHERE a.id = NEW.ad_id AND a.country_code = NEW.country_code)
BEGIN
  SELECT RAISE(ABORT, 'country_isolation: ad_events country must match ad country');
END;

CREATE TRIGGER trg_analytics_events_country_insert
BEFORE INSERT ON analytics_events
WHEN NOT EXISTS (SELECT 1 FROM countries c WHERE c.code = NEW.country_code)
  OR (NEW.user_id IS NOT NULL AND NOT EXISTS
      (SELECT 1 FROM users u WHERE u.id = NEW.user_id AND u.country_code = NEW.country_code))
BEGIN
  SELECT RAISE(ABORT, 'country_isolation: analytics_events country must be seeded and match user country');
END;
