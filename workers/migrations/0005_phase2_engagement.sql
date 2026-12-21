-- Alhrajplus D1 migration 0005: Phase 2 slice A (engagement).
-- Favorites + hidden listings, comments/questions with moderation states,
-- seller ratings, saved searches + search history + trending, and atomic
-- view/click counters. Applies after 0004; statements are independent of
-- 0003 (Phase 1 integration, PR #325).
--
-- 0001 already has favorites + listing_comments + listing_questions;
-- 0002 already enforces their listing-country match. This migration adds:
--   1. hidden_listings (per-user "not interested", country-scoped).
--   2. comment/question client_id dedupe + moderation_state
--      ('approved' | 'pending' | 'rejected') beside the existing status
--      ('visible' | 'hidden' | 'deleted'): public = visible+approved.
--      A separate column avoids a table rebuild to widen the status CHECK.
--   3. seller_ratings: ONE row per (buyer, seller, listing), stars 1..5,
--      aggregate is always computed from real visible rows (no fake counts).
--   4. saved_searches / search_history (personal, home-country stamped) and
--      search_events (anonymized actor_hash only, feeds per-country
--      trending; no user id ever lands in the trending source).
--   5. listing_counter_events: dedupe ledger for view/click counters.
--      UNIQUE(listing, kind, actor_hash, window_bucket) makes the increment
--      exactly-once per actor per window; listings.view_count/click_count
--      only move when a real event row lands.
--   6. DB-enforced country match on every new child row (listing country,
--      actor home country, seller country, category/city country) plus
--      counter-maintenance triggers for favorite_count/comment_count so
--      app code can never drift them.

-- ---------------------------------------------------------------------------
-- Hidden listings ("not interested"), mirror of favorites shape.
-- ---------------------------------------------------------------------------
CREATE TABLE hidden_listings (
  user_id      TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  listing_id   TEXT NOT NULL REFERENCES listings(id) ON DELETE CASCADE,
  country_code TEXT NOT NULL,
  created_at   INTEGER NOT NULL,
  PRIMARY KEY (user_id, listing_id)
);
CREATE INDEX idx_hidden_listings_country ON hidden_listings(country_code, listing_id);
CREATE INDEX idx_hidden_listings_user_time ON hidden_listings(user_id, created_at DESC);
CREATE INDEX idx_favorites_user_time ON favorites(user_id, created_at DESC);

-- ---------------------------------------------------------------------------
-- Comments / questions: client dedupe + moderation state.
-- ---------------------------------------------------------------------------
ALTER TABLE listing_comments ADD COLUMN client_id TEXT;
ALTER TABLE listing_comments ADD COLUMN moderation_state TEXT NOT NULL DEFAULT 'approved'
  CHECK (moderation_state IN ('approved', 'pending', 'rejected'));
ALTER TABLE listing_comments ADD COLUMN moderated_by TEXT REFERENCES users(id);
ALTER TABLE listing_comments ADD COLUMN moderated_at INTEGER;
ALTER TABLE listing_comments ADD COLUMN moderation_reason TEXT;
CREATE UNIQUE INDEX uq_comments_author_client
  ON listing_comments(author_id, client_id) WHERE client_id IS NOT NULL;
CREATE INDEX idx_comments_moderation_queue
  ON listing_comments(country_code, created_at ASC)
  WHERE moderation_state = 'pending' AND status = 'visible' AND deleted_at IS NULL;

ALTER TABLE listing_questions ADD COLUMN client_id TEXT;
ALTER TABLE listing_questions ADD COLUMN moderation_state TEXT NOT NULL DEFAULT 'approved'
  CHECK (moderation_state IN ('approved', 'pending', 'rejected'));
ALTER TABLE listing_questions ADD COLUMN moderated_by TEXT REFERENCES users(id);
ALTER TABLE listing_questions ADD COLUMN moderated_at INTEGER;
ALTER TABLE listing_questions ADD COLUMN moderation_reason TEXT;
CREATE UNIQUE INDEX uq_questions_asker_client
  ON listing_questions(asker_id, client_id) WHERE client_id IS NOT NULL;
CREATE INDEX idx_questions_moderation_queue
  ON listing_questions(country_code, created_at ASC)
  WHERE moderation_state = 'pending' AND status = 'visible';

-- Author/asker home country must equal the row country (total isolation:
-- a foreign account cannot comment/ask across the border, DB-enforced).
CREATE TRIGGER trg_comments_author_country_insert
BEFORE INSERT ON listing_comments
WHEN NOT EXISTS (SELECT 1 FROM users u WHERE u.id = NEW.author_id AND u.country_code = NEW.country_code)
BEGIN
  SELECT RAISE(ABORT, 'country_isolation: comment author country must match comment country');
END;
CREATE TRIGGER trg_comments_author_country_update
BEFORE UPDATE OF author_id, country_code ON listing_comments
WHEN NOT EXISTS (SELECT 1 FROM users u WHERE u.id = NEW.author_id AND u.country_code = NEW.country_code)
BEGIN
  SELECT RAISE(ABORT, 'country_isolation: comment author country must match comment country');
END;
CREATE TRIGGER trg_questions_asker_country_insert
BEFORE INSERT ON listing_questions
WHEN NOT EXISTS (SELECT 1 FROM users u WHERE u.id = NEW.asker_id AND u.country_code = NEW.country_code)
BEGIN
  SELECT RAISE(ABORT, 'country_isolation: question asker country must match question country');
END;
CREATE TRIGGER trg_questions_asker_country_update
BEFORE UPDATE OF asker_id, country_code ON listing_questions
WHEN NOT EXISTS (SELECT 1 FROM users u WHERE u.id = NEW.asker_id AND u.country_code = NEW.country_code)
BEGIN
  SELECT RAISE(ABORT, 'country_isolation: question asker country must match question country');
END;

-- Favorites/hidden: actor home country must equal the row country too
-- (0002 already pins the row to the listing country).
CREATE TRIGGER trg_favorites_user_country_insert
BEFORE INSERT ON favorites
WHEN NOT EXISTS (SELECT 1 FROM users u WHERE u.id = NEW.user_id AND u.country_code = NEW.country_code)
BEGIN
  SELECT RAISE(ABORT, 'country_isolation: favorite user country must match favorite country');
END;
CREATE TRIGGER trg_favorites_user_country_update
BEFORE UPDATE OF user_id, country_code ON favorites
WHEN NOT EXISTS (SELECT 1 FROM users u WHERE u.id = NEW.user_id AND u.country_code = NEW.country_code)
BEGIN
  SELECT RAISE(ABORT, 'country_isolation: favorite user country must match favorite country');
END;
CREATE TRIGGER trg_hidden_listings_listing_country_insert
BEFORE INSERT ON hidden_listings
WHEN NOT EXISTS (SELECT 1 FROM listings l WHERE l.id = NEW.listing_id AND l.country_code = NEW.country_code)
BEGIN
  SELECT RAISE(ABORT, 'country_isolation: hidden listing country must match listing country');
END;
CREATE TRIGGER trg_hidden_listings_listing_country_update
BEFORE UPDATE OF listing_id, country_code ON hidden_listings
WHEN NOT EXISTS (SELECT 1 FROM listings l WHERE l.id = NEW.listing_id AND l.country_code = NEW.country_code)
BEGIN
  SELECT RAISE(ABORT, 'country_isolation: hidden listing country must match listing country');
END;
CREATE TRIGGER trg_hidden_listings_user_country_insert
BEFORE INSERT ON hidden_listings
WHEN NOT EXISTS (SELECT 1 FROM users u WHERE u.id = NEW.user_id AND u.country_code = NEW.country_code)
BEGIN
  SELECT RAISE(ABORT, 'country_isolation: hidden listing user country must match hidden country');
END;
CREATE TRIGGER trg_hidden_listings_user_country_update
BEFORE UPDATE OF user_id, country_code ON hidden_listings
WHEN NOT EXISTS (SELECT 1 FROM users u WHERE u.id = NEW.user_id AND u.country_code = NEW.country_code)
BEGIN
  SELECT RAISE(ABORT, 'country_isolation: hidden listing user country must match hidden country');
END;
CREATE TRIGGER trg_hidden_listings_country_exists_insert
BEFORE INSERT ON hidden_listings
WHEN NOT EXISTS (SELECT 1 FROM countries c WHERE c.code = NEW.country_code)
BEGIN
  SELECT RAISE(ABORT, 'country_isolation: hidden_listings country_code must be a seeded country');
END;

-- ---------------------------------------------------------------------------
-- Seller ratings: one per buyer-seller-listing. Aggregate from real rows.
-- ---------------------------------------------------------------------------
CREATE TABLE seller_ratings (
  id           TEXT PRIMARY KEY,
  country_code TEXT NOT NULL,
  seller_id    TEXT NOT NULL REFERENCES users(id),
  buyer_id     TEXT NOT NULL REFERENCES users(id),
  listing_id   TEXT NOT NULL REFERENCES listings(id) ON DELETE CASCADE,
  stars        INTEGER NOT NULL CHECK (stars BETWEEN 1 AND 5),
  body         TEXT NOT NULL DEFAULT '' CHECK (length(body) <= 1000),
  status       TEXT NOT NULL DEFAULT 'visible'
               CHECK (status IN ('visible', 'hidden', 'deleted')),
  client_id    TEXT,
  moderated_by TEXT REFERENCES users(id),
  moderated_at INTEGER,
  created_at   INTEGER NOT NULL,
  updated_at   INTEGER NOT NULL,
  UNIQUE (buyer_id, seller_id, listing_id),
  CHECK (buyer_id <> seller_id)
);
CREATE INDEX idx_seller_ratings_seller
  ON seller_ratings(country_code, seller_id, status, created_at DESC);
CREATE INDEX idx_seller_ratings_buyer ON seller_ratings(buyer_id, created_at DESC);

CREATE TRIGGER trg_seller_ratings_country_insert
BEFORE INSERT ON seller_ratings
WHEN NOT EXISTS (
       SELECT 1 FROM listings l
        WHERE l.id = NEW.listing_id AND l.country_code = NEW.country_code
          AND l.seller_id = NEW.seller_id)
  OR NOT EXISTS (SELECT 1 FROM users s WHERE s.id = NEW.seller_id AND s.country_code = NEW.country_code)
  OR NOT EXISTS (SELECT 1 FROM users b WHERE b.id = NEW.buyer_id AND b.country_code = NEW.country_code)
BEGIN
  SELECT RAISE(ABORT, 'country_isolation: rating country must match listing, seller and buyer country');
END;
CREATE TRIGGER trg_seller_ratings_country_update
BEFORE UPDATE OF listing_id, seller_id, buyer_id, country_code ON seller_ratings
WHEN NOT EXISTS (
       SELECT 1 FROM listings l
        WHERE l.id = NEW.listing_id AND l.country_code = NEW.country_code
          AND l.seller_id = NEW.seller_id)
  OR NOT EXISTS (SELECT 1 FROM users s WHERE s.id = NEW.seller_id AND s.country_code = NEW.country_code)
  OR NOT EXISTS (SELECT 1 FROM users b WHERE b.id = NEW.buyer_id AND b.country_code = NEW.country_code)
BEGIN
  SELECT RAISE(ABORT, 'country_isolation: rating country must match listing, seller and buyer country');
END;

-- ---------------------------------------------------------------------------
-- Saved searches + personal history (home-country stamped, never client).
-- ---------------------------------------------------------------------------
CREATE TABLE saved_searches (
  id              TEXT PRIMARY KEY,
  user_id         TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  country_code    TEXT NOT NULL,
  name            TEXT NOT NULL DEFAULT '' CHECK (length(name) <= 80),
  q               TEXT NOT NULL DEFAULT '' CHECK (length(q) <= 200),
  q_norm          TEXT NOT NULL DEFAULT '',
  category_id     TEXT,
  city_id         TEXT,
  min_price_minor INTEGER CHECK (min_price_minor IS NULL OR min_price_minor >= 0),
  max_price_minor INTEGER CHECK (max_price_minor IS NULL OR max_price_minor >= 0),
  signature       TEXT NOT NULL,
  created_at      INTEGER NOT NULL,
  updated_at      INTEGER NOT NULL,
  UNIQUE (user_id, signature),
  CHECK (min_price_minor IS NULL OR max_price_minor IS NULL
         OR min_price_minor <= max_price_minor)
);
CREATE INDEX idx_saved_searches_user ON saved_searches(user_id, country_code, created_at DESC);

CREATE TRIGGER trg_saved_searches_country_insert
BEFORE INSERT ON saved_searches
WHEN NOT EXISTS (SELECT 1 FROM users u WHERE u.id = NEW.user_id AND u.country_code = NEW.country_code)
  OR (NEW.category_id IS NOT NULL AND NOT EXISTS (
       SELECT 1 FROM categories c WHERE c.id = NEW.category_id AND c.country_code = NEW.country_code))
  OR (NEW.city_id IS NOT NULL AND NOT EXISTS (
       SELECT 1 FROM locations lo WHERE lo.id = NEW.city_id AND lo.country_code = NEW.country_code))
BEGIN
  SELECT RAISE(ABORT, 'country_isolation: saved search country must match user, category and city country');
END;
CREATE TRIGGER trg_saved_searches_country_update
BEFORE UPDATE OF user_id, country_code, category_id, city_id ON saved_searches
WHEN NOT EXISTS (SELECT 1 FROM users u WHERE u.id = NEW.user_id AND u.country_code = NEW.country_code)
  OR (NEW.category_id IS NOT NULL AND NOT EXISTS (
       SELECT 1 FROM categories c WHERE c.id = NEW.category_id AND c.country_code = NEW.country_code))
  OR (NEW.city_id IS NOT NULL AND NOT EXISTS (
       SELECT 1 FROM locations lo WHERE lo.id = NEW.city_id AND lo.country_code = NEW.country_code))
BEGIN
  SELECT RAISE(ABORT, 'country_isolation: saved search country must match user, category and city country');
END;

CREATE TABLE search_history (
  id               TEXT PRIMARY KEY,
  user_id          TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  country_code     TEXT NOT NULL,
  q                TEXT NOT NULL CHECK (length(q) BETWEEN 1 AND 200),
  q_norm           TEXT NOT NULL,
  search_count     INTEGER NOT NULL DEFAULT 1 CHECK (search_count >= 1),
  last_searched_at INTEGER NOT NULL,
  created_at       INTEGER NOT NULL,
  UNIQUE (user_id, country_code, q_norm)
);
CREATE INDEX idx_search_history_user
  ON search_history(user_id, country_code, last_searched_at DESC);

CREATE TRIGGER trg_search_history_country_insert
BEFORE INSERT ON search_history
WHEN NOT EXISTS (SELECT 1 FROM users u WHERE u.id = NEW.user_id AND u.country_code = NEW.country_code)
BEGIN
  SELECT RAISE(ABORT, 'country_isolation: search history country must match user country');
END;
CREATE TRIGGER trg_search_history_country_update
BEFORE UPDATE OF user_id, country_code ON search_history
WHEN NOT EXISTS (SELECT 1 FROM users u WHERE u.id = NEW.user_id AND u.country_code = NEW.country_code)
BEGIN
  SELECT RAISE(ABORT, 'country_isolation: search history country must match user country');
END;

-- Anonymized trending source: actor_hash only (sha256 of user/client id),
-- one row per actor+query+hour so a single actor cannot inflate a trend.
-- Trending reads aggregate by country with a distinct-actor threshold.
CREATE TABLE search_events (
  id           TEXT PRIMARY KEY,
  country_code TEXT NOT NULL,
  q_norm       TEXT NOT NULL CHECK (length(q_norm) BETWEEN 2 AND 200),
  actor_hash   TEXT NOT NULL CHECK (length(actor_hash) BETWEEN 16 AND 128),
  bucket_hour  INTEGER NOT NULL,
  created_at   INTEGER NOT NULL,
  UNIQUE (country_code, q_norm, actor_hash, bucket_hour)
);
CREATE INDEX idx_search_events_trending
  ON search_events(country_code, created_at DESC, q_norm);
CREATE TRIGGER trg_search_events_country_exists_insert
BEFORE INSERT ON search_events
WHEN NOT EXISTS (SELECT 1 FROM countries c WHERE c.code = NEW.country_code)
BEGIN
  SELECT RAISE(ABORT, 'country_isolation: search_events country_code must be a seeded country');
END;

-- ---------------------------------------------------------------------------
-- View/click counters: dedupe ledger + click_count column.
-- ---------------------------------------------------------------------------
ALTER TABLE listings ADD COLUMN click_count INTEGER NOT NULL DEFAULT 0
  CHECK (click_count >= 0);

CREATE TABLE listing_counter_events (
  id            TEXT PRIMARY KEY,
  country_code  TEXT NOT NULL,
  listing_id    TEXT NOT NULL REFERENCES listings(id) ON DELETE CASCADE,
  kind          TEXT NOT NULL CHECK (kind IN ('view', 'click')),
  actor_hash    TEXT NOT NULL CHECK (length(actor_hash) BETWEEN 16 AND 128),
  window_bucket INTEGER NOT NULL,
  created_at    INTEGER NOT NULL,
  UNIQUE (listing_id, kind, actor_hash, window_bucket)
);
CREATE INDEX idx_counter_events_listing
  ON listing_counter_events(country_code, listing_id, kind, created_at DESC);

CREATE TRIGGER trg_counter_events_country_insert
BEFORE INSERT ON listing_counter_events
WHEN NOT EXISTS (
  SELECT 1 FROM listings l
   WHERE l.id = NEW.listing_id AND l.country_code = NEW.country_code)
BEGIN
  SELECT RAISE(ABORT, 'country_isolation: counter event country must match listing country');
END;
CREATE TRIGGER trg_counter_events_country_update
BEFORE UPDATE OF listing_id, country_code ON listing_counter_events
WHEN NOT EXISTS (
  SELECT 1 FROM listings l
   WHERE l.id = NEW.listing_id AND l.country_code = NEW.country_code)
BEGIN
  SELECT RAISE(ABORT, 'country_isolation: counter event country must match listing country');
END;

-- ---------------------------------------------------------------------------
-- Counter maintenance: favorite_count / comment_count move only with real
-- rows, in the same statement, so no app path can drift or fake them.
-- comment_count counts publicly visible comments (visible + approved).
-- ---------------------------------------------------------------------------
CREATE TRIGGER trg_favorites_count_insert AFTER INSERT ON favorites BEGIN
  UPDATE listings SET favorite_count = favorite_count + 1 WHERE id = NEW.listing_id;
END;
CREATE TRIGGER trg_favorites_count_delete AFTER DELETE ON favorites BEGIN
  UPDATE listings
     SET favorite_count = MAX(0, favorite_count - 1)
   WHERE id = OLD.listing_id;
END;

CREATE TRIGGER trg_comments_count_insert
AFTER INSERT ON listing_comments
WHEN NEW.status = 'visible' AND NEW.moderation_state = 'approved' AND NEW.deleted_at IS NULL
BEGIN
  UPDATE listings SET comment_count = comment_count + 1 WHERE id = NEW.listing_id;
END;
CREATE TRIGGER trg_comments_count_delete
AFTER DELETE ON listing_comments
WHEN OLD.status = 'visible' AND OLD.moderation_state = 'approved' AND OLD.deleted_at IS NULL
BEGIN
  UPDATE listings
     SET comment_count = MAX(0, comment_count - 1)
   WHERE id = OLD.listing_id;
END;
CREATE TRIGGER trg_comments_count_update
AFTER UPDATE OF status, moderation_state, deleted_at ON listing_comments
WHEN (OLD.status = 'visible' AND OLD.moderation_state = 'approved' AND OLD.deleted_at IS NULL)
  <> (NEW.status = 'visible' AND NEW.moderation_state = 'approved' AND NEW.deleted_at IS NULL)
BEGIN
  UPDATE listings
     SET comment_count = MAX(0, comment_count +
       CASE WHEN NEW.status = 'visible' AND NEW.moderation_state = 'approved'
                 AND NEW.deleted_at IS NULL THEN 1 ELSE -1 END)
   WHERE id = NEW.listing_id;
END;
