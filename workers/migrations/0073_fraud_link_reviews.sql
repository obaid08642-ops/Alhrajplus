-- Fraud account-linkage human-review queue (2026-12-31): Workers
-- port of backend/fraud_linkage.py enqueue/list/decide. One row per
-- unordered account pair per country (pair_key = SHA-256 of
-- country + sorted user ids; the ids themselves are stored for the
-- reviewer, the key only deduplicates). Signals snapshot carries
-- kinds/points/counts and listing ids ONLY: no raw phone/e-mail/IP
-- and no signal hash value is ever persisted. Confirming a link
-- bans nobody; any ban stays the separate existing admin action.
-- Apply before deploying code that reads it; the three admin
-- routes answer 503 fraud_link_reviews_not_migrated on a pre-0073
-- D1 instead of fabricating an empty queue.
CREATE TABLE IF NOT EXISTS fraud_link_reviews (
  id             TEXT PRIMARY KEY,
  country_code   TEXT NOT NULL,
  pair_key       TEXT NOT NULL
                 CHECK (length(pair_key) = 64 AND
                        pair_key NOT GLOB '*[^0-9a-f]*'),
  user_id        TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  linked_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  score          INTEGER NOT NULL CHECK (score BETWEEN 0 AND 100),
  level          TEXT NOT NULL
                 CHECK (level IN ('low', 'medium', 'high', 'critical')),
  signals_json   TEXT NOT NULL DEFAULT '[]'
                 CHECK (json_valid(signals_json) AND
                        length(signals_json) <= 8192),
  listing_pairs_json TEXT NOT NULL DEFAULT '[]'
                 CHECK (json_valid(listing_pairs_json) AND
                        length(listing_pairs_json) <= 4096),
  status         TEXT NOT NULL DEFAULT 'open'
                 CHECK (status IN ('open', 'needs_more_info',
                                   'confirmed_link', 'dismissed')),
  created_by     TEXT REFERENCES users(id),
  decided_by     TEXT REFERENCES users(id),
  decision_reason TEXT CHECK (decision_reason IS NULL OR
                              length(decision_reason) <= 500),
  decided_at     INTEGER,
  created_at     INTEGER NOT NULL,
  updated_at     INTEGER NOT NULL,
  CHECK (user_id <> linked_user_id),
  UNIQUE (country_code, pair_key)
);
CREATE INDEX IF NOT EXISTS idx_fraud_link_reviews_queue
  ON fraud_link_reviews(country_code, status, score DESC, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_fraud_link_reviews_user
  ON fraud_link_reviews(country_code, user_id, status);
CREATE INDEX IF NOT EXISTS idx_fraud_link_reviews_linked
  ON fraud_link_reviews(country_code, linked_user_id, status);

-- Country isolation, same law as fraud_alerts (0019): both accounts
-- must live in the row's country.
CREATE TRIGGER trg_fraud_link_reviews_country_insert
BEFORE INSERT ON fraud_link_reviews
WHEN NOT EXISTS (SELECT 1 FROM users u
                  WHERE u.id = NEW.user_id
                    AND u.country_code = NEW.country_code)
  OR NOT EXISTS (SELECT 1 FROM users u
                  WHERE u.id = NEW.linked_user_id
                    AND u.country_code = NEW.country_code)
BEGIN SELECT RAISE(ABORT, 'country_isolation: fraud_link_reviews'); END;

CREATE TRIGGER trg_fraud_link_reviews_country_update
BEFORE UPDATE OF user_id, linked_user_id, country_code
ON fraud_link_reviews
WHEN NOT EXISTS (SELECT 1 FROM users u
                  WHERE u.id = NEW.user_id
                    AND u.country_code = NEW.country_code)
  OR NOT EXISTS (SELECT 1 FROM users u
                  WHERE u.id = NEW.linked_user_id
                    AND u.country_code = NEW.country_code)
BEGIN SELECT RAISE(ABORT, 'country_isolation: fraud_link_reviews'); END;
