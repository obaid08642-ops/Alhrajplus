-- Phase 5 Group C (admin/cron/meta/health), migration 0020.
-- Country is the partition key on every new table. Coins stay earned-only:
-- no money/payment columns anywhere here. KYC badge columns exist but stay
-- NULL/0 unless the KYC_ENABLED env flag is explicitly true (handler-enforced).

-- Generic per-country admin config store: controls, feature flags, theme,
-- site banner, AI config, economy config, referrals config.
CREATE TABLE admin_controls (
  country_code TEXT NOT NULL REFERENCES countries(code),
  key          TEXT NOT NULL CHECK (length(key) BETWEEN 1 AND 80),
  value_json   TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(value_json)),
  updated_by   TEXT REFERENCES users(id),
  updated_at   INTEGER NOT NULL,
  PRIMARY KEY (country_code, key)
);


CREATE TABLE banned_words (
  country_code TEXT NOT NULL REFERENCES countries(code),
  word         TEXT NOT NULL CHECK (length(trim(word)) BETWEEN 1 AND 80),
  word_norm    TEXT NOT NULL,
  created_by   TEXT REFERENCES users(id),
  created_at   INTEGER NOT NULL,
  PRIMARY KEY (country_code, word_norm)
);


-- One appeals table for fraud / listing / seriousness appeals.
CREATE TABLE admin_appeals (
  id              TEXT PRIMARY KEY,
  country_code    TEXT NOT NULL REFERENCES countries(code),
  kind            TEXT NOT NULL CHECK (kind IN ('fraud', 'listing', 'seriousness')),
  user_id         TEXT NOT NULL REFERENCES users(id),
  listing_id      TEXT REFERENCES listings(id),
  status          TEXT NOT NULL DEFAULT 'pending'
                  CHECK (status IN ('pending', 'approved', 'rejected')),
  reason          TEXT NOT NULL DEFAULT '' CHECK (length(reason) <= 2000),
  decision_reason TEXT CHECK (decision_reason IS NULL OR length(decision_reason) <= 1000),
  decided_by      TEXT REFERENCES users(id),
  decided_at      INTEGER,
  created_at      INTEGER NOT NULL,
  updated_at      INTEGER NOT NULL
);
CREATE INDEX idx_admin_appeals_queue ON admin_appeals(country_code, kind, status, created_at);

-- Identity/licence review records. badge_visible stays 0 while KYC is off.
CREATE TABLE verification_reviews (
  id            TEXT PRIMARY KEY,
  country_code  TEXT NOT NULL REFERENCES countries(code),
  user_id       TEXT NOT NULL REFERENCES users(id),
  kind          TEXT NOT NULL CHECK (kind IN ('identity', 'licence')),
  status        TEXT NOT NULL DEFAULT 'pending'
                CHECK (status IN ('pending', 'approved', 'rejected')),
  badge_visible INTEGER NOT NULL DEFAULT 0 CHECK (badge_visible IN (0, 1)),
  reviewer_id   TEXT REFERENCES users(id),
  reason        TEXT CHECK (reason IS NULL OR length(reason) <= 1000),
  created_at    INTEGER NOT NULL,
  updated_at    INTEGER NOT NULL,
  UNIQUE (user_id, kind)
);
CREATE INDEX idx_verification_queue ON verification_reviews(country_code, kind, status, updated_at DESC);

CREATE TABLE ai_usage_events (
  id           TEXT PRIMARY KEY,
  country_code TEXT NOT NULL REFERENCES countries(code),
  provider     TEXT NOT NULL CHECK (length(provider) BETWEEN 1 AND 60),
  model        TEXT NOT NULL DEFAULT '' CHECK (length(model) <= 120),
  feature      TEXT NOT NULL DEFAULT '' CHECK (length(feature) <= 60),
  units        INTEGER NOT NULL DEFAULT 0 CHECK (units >= 0),
  created_at   INTEGER NOT NULL
);
CREATE INDEX idx_ai_usage_country ON ai_usage_events(country_code, created_at DESC);

-- Visitor analytics (hashed visitor id only, never raw IP/UA).
CREATE TABLE phase5_visitor_events (
  id           TEXT PRIMARY KEY,
  country_code TEXT NOT NULL REFERENCES countries(code),
  visitor_hash TEXT NOT NULL CHECK (length(visitor_hash) BETWEEN 16 AND 128),
  event        TEXT NOT NULL DEFAULT 'page_view' CHECK (length(event) BETWEEN 1 AND 60),
  path         TEXT NOT NULL DEFAULT '' CHECK (length(path) <= 300),
  created_at   INTEGER NOT NULL
);
CREATE INDEX idx_visitor_events_country ON phase5_visitor_events(country_code, created_at DESC);

CREATE TABLE monitoring_snapshots (
  id           TEXT PRIMARY KEY,
  country_code TEXT NOT NULL REFERENCES countries(code),
  ok           INTEGER NOT NULL DEFAULT 1 CHECK (ok IN (0, 1)),
  metrics_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(metrics_json)),
  checked_at   INTEGER NOT NULL
);
CREATE INDEX idx_monitoring_country ON monitoring_snapshots(country_code, checked_at DESC);

CREATE TABLE data_integrity_runs (
  id            TEXT PRIMARY KEY,
  country_code  TEXT NOT NULL REFERENCES countries(code),
  kind          TEXT NOT NULL CHECK (kind IN ('fix', 'repair', 'rollback')),
  dry_run       INTEGER NOT NULL DEFAULT 1 CHECK (dry_run IN (0, 1)),
  findings_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(findings_json)),
  applied_json  TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(applied_json)),
  rollback_of   TEXT REFERENCES data_integrity_runs(id),
  actor_id      TEXT REFERENCES users(id),
  created_at    INTEGER NOT NULL
);
CREATE INDEX idx_integrity_country ON data_integrity_runs(country_code, created_at DESC);

-- Demo listings are explicitly flagged; demo cleanup never touches real rows.
ALTER TABLE listings ADD COLUMN is_demo INTEGER NOT NULL DEFAULT 0
  CHECK (is_demo IN (0, 1));
CREATE INDEX idx_listings_demo ON listings(country_code, is_demo) WHERE is_demo = 1;

ALTER TABLE users ADD COLUMN banned_reason TEXT;
ALTER TABLE users ADD COLUMN banned_at INTEGER;
ALTER TABLE users ADD COLUMN banned_by TEXT REFERENCES users(id);
ALTER TABLE users ADD COLUMN identity_verified_at INTEGER;
ALTER TABLE users ADD COLUMN licence_verified_at INTEGER;
