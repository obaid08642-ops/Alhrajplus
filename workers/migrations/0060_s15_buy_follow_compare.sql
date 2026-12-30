-- Alhrajplus D1 migration 0060: S15 buy-request alerts, follow
-- (seller/category/location) new-listing alerts, private favorite
-- folders, real recently-viewed, listing compare sets, and the
-- durable alert fan-out queue (no silent loss past any batch cap:
-- every matched recipient is enqueued once, dedupe_key unique, and
-- the queue drains in batches + cron sweep until sent).
-- All free: budget/price are match criteria only, never priority.

-- Buy matches: notified_at separates silent backfill (stamped at
-- insert by the create path) from activation matches that still
-- owe the owner exactly one alert.
ALTER TABLE buy_request_matches ADD COLUMN notified_at INTEGER;
CREATE INDEX idx_buy_matches_unnotified
  ON buy_request_matches(country_code, notified_at)
  WHERE notified_at IS NULL;
CREATE INDEX idx_buy_requests_alert_scan
  ON buy_requests(country_code, category_slug, status, alerts_enabled, id);

-- Location follows live beside seller/category follows (the 0001
-- CHECK cannot grow without a table rebuild; same country law,
-- same per-user cap enforced in code across both tables).
CREATE TABLE location_follows (
  follower_id  TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  location_id  TEXT NOT NULL REFERENCES locations(id) ON DELETE CASCADE,
  country_code TEXT NOT NULL,
  created_at   INTEGER NOT NULL,
  PRIMARY KEY (follower_id, location_id)
);
CREATE INDEX idx_location_follows_target
  ON location_follows(location_id, country_code, created_at DESC);
CREATE INDEX idx_location_follows_follower
  ON location_follows(follower_id, country_code, created_at DESC);
CREATE TRIGGER trg_location_follows_country_insert
BEFORE INSERT ON location_follows
WHEN NOT EXISTS (
  SELECT 1 FROM locations l
   WHERE l.id = NEW.location_id AND l.country_code = NEW.country_code
) OR NOT EXISTS (
  SELECT 1 FROM users u
   WHERE u.id = NEW.follower_id AND u.country_code = NEW.country_code
)
BEGIN
  SELECT RAISE(ABORT, 'country_isolation: location follow country mismatch');
END;

-- Private favorite folders (owner-only; never shared, no member
-- list exists to leak). Items reference listings; folder rows
-- cascade with the folder, item rows cascade with the listing.
CREATE TABLE favorite_folders (
  id           TEXT PRIMARY KEY,
  user_id      TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  country_code TEXT NOT NULL,
  name         TEXT NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 80),
  created_at   INTEGER NOT NULL,
  updated_at   INTEGER NOT NULL,
  UNIQUE (user_id, country_code, name)
);
CREATE INDEX idx_favorite_folders_user
  ON favorite_folders(user_id, country_code, created_at DESC);
CREATE TABLE favorite_folder_items (
  folder_id    TEXT NOT NULL REFERENCES favorite_folders(id) ON DELETE CASCADE,
  listing_id   TEXT NOT NULL REFERENCES listings(id) ON DELETE CASCADE,
  country_code TEXT NOT NULL,
  added_at     INTEGER NOT NULL,
  PRIMARY KEY (folder_id, listing_id)
);
CREATE INDEX idx_favorite_folder_items_listing
  ON favorite_folder_items(listing_id, country_code);

-- Real recently-viewed: one row per (user, listing), viewed_at
-- moves on re-view. Pruned to the newest 100 per user in code;
-- the pref row lets a user stop recording entirely (and clears).
CREATE TABLE recent_views (
  user_id      TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  listing_id   TEXT NOT NULL REFERENCES listings(id) ON DELETE CASCADE,
  country_code TEXT NOT NULL,
  viewed_at    INTEGER NOT NULL,
  PRIMARY KEY (user_id, listing_id)
);
CREATE INDEX idx_recent_views_user
  ON recent_views(user_id, country_code, viewed_at DESC);
CREATE TABLE recent_view_prefs (
  user_id      TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  country_code TEXT NOT NULL,
  enabled      INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
  updated_at   INTEGER NOT NULL,
  PRIMARY KEY (user_id, country_code)
);

-- Saved compare set per account (2..4 listing ids, JSON array).
-- Guests keep theirs locally; signing in syncs through this row.
CREATE TABLE compare_sets (
  user_id         TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  country_code    TEXT NOT NULL,
  listing_ids_json TEXT NOT NULL DEFAULT '[]'
                  CHECK (json_valid(listing_ids_json)),
  updated_at      INTEGER NOT NULL,
  PRIMARY KEY (user_id, country_code)
);

-- Shared collections privacy: join requires the owner's invite
-- token (hash only stored; rotating it revokes old invites).
-- Legacy rows have NULL = join closed until the owner mints one.
ALTER TABLE shared_collections ADD COLUMN invite_token_hash TEXT;

-- Durable fan-out queue. kind: buy_match | follow_listing |
-- saved_search. dedupe_key makes enqueue idempotent across
-- activation retries, edits and sweeps; status pending -> sent
-- (or skipped when the recipient/listing stopped qualifying,
-- recorded honestly instead of silently dropped).
CREATE TABLE s15_alert_queue (
  id           TEXT PRIMARY KEY,
  country_code TEXT NOT NULL,
  kind         TEXT NOT NULL
               CHECK (kind IN ('buy_match', 'follow_listing', 'saved_search')),
  recipient_id TEXT NOT NULL,
  listing_id   TEXT NOT NULL,
  ref_id       TEXT,
  dedupe_key   TEXT NOT NULL UNIQUE,
  deep_link    TEXT NOT NULL,
  title        TEXT NOT NULL DEFAULT '',
  status       TEXT NOT NULL DEFAULT 'pending'
               CHECK (status IN ('pending', 'sent', 'skipped')),
  attempts     INTEGER NOT NULL DEFAULT 0,
  created_at   INTEGER NOT NULL,
  sent_at      INTEGER
);
CREATE INDEX idx_s15_alert_queue_pending
  ON s15_alert_queue(country_code, status, created_at ASC, id ASC);
