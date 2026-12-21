-- Alhrajplus D1 core schema, migration 0001 (Phase 0 slice B, 2026-12-21).
-- Target: Cloudflare D1 (SQLite). Free-tier stack: Pages + Workers + R2 + D1 + Durable Objects.
-- Product rules encoded here: direct classifieds only (no payments, no escrow, no shipping,
-- no money wallet; coins are earned-only), guest-first browsing, social + email/Telegram OTP
-- auth with OPTIONAL password, strict country isolation, WhatsApp-grade chat reliability
-- (client_msg_id dedupe + server sequence per conversation, assigned by the chat DO).
--
-- Conventions:
--   * ids are TEXT (ULID for new rows; legacy Mongo ObjectId hex preserved on migration).
--   * timestamps are INTEGER epoch milliseconds (UTC). *_at columns follow this everywhere.
--   * money is INTEGER minor units (price_minor) + ISO currency code; never floats.
--   * country_code is ISO 3166-1 alpha-2, present on every country-scoped table and leading
--     its browse indexes; listings also enforce it by composite FK into categories/locations.
--   * flexible/rare legacy fields go to *_json TEXT with json_valid() checks, not new columns.
--   * Arabic search text is normalized in the app layer (src/logic.mjs normalizeArabic:
--     hamza/taa-marbuta/yaa folding, diacritics + tatweel stripped, Arabic-Indic digits folded)
--     into title_norm/desc_norm; SQLite cannot do this folding, so triggers only mirror the
--     already-normalized columns into FTS5. Never write listings bypassing normalization.
--   * Mongo collection -> table mapping for all ~145 legacy collections: docs/schema-map.md.
--     This migration creates the CORE tables only; later phases add their tables in 0002+.
--
-- D1 notes: PRAGMA foreign_keys is ON by default in D1; journal_mode/WAL pragmas are not
-- applicable and intentionally absent. Run via: wrangler d1 migrations apply <DB> (owner step).

-- ---------------------------------------------------------------------------
-- Reference data: countries, categories, locations (Phase 2 seeds these)
-- ---------------------------------------------------------------------------
CREATE TABLE countries (
  code          TEXT PRIMARY KEY CHECK (length(code) = 2),
  name_ar       TEXT NOT NULL,
  name_en       TEXT NOT NULL,
  currency_code TEXT NOT NULL CHECK (length(currency_code) = 3),
  phone_code    TEXT NOT NULL,
  is_active     INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
  sort_order    INTEGER NOT NULL DEFAULT 0,
  created_at    INTEGER NOT NULL,
  updated_at    INTEGER NOT NULL
);

CREATE TABLE categories (
  id           TEXT PRIMARY KEY,
  country_code TEXT NOT NULL REFERENCES countries(code),
  parent_id    TEXT REFERENCES categories(id),
  slug         TEXT NOT NULL,
  name_ar      TEXT NOT NULL,
  name_en      TEXT,
  icon         TEXT,
  sort_order   INTEGER NOT NULL DEFAULT 0,
  is_active    INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
  attrs_schema_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(attrs_schema_json)),
  created_at   INTEGER NOT NULL,
  updated_at   INTEGER NOT NULL,
  UNIQUE (country_code, slug),
  UNIQUE (id, country_code)  -- target for composite FK from listings
);
CREATE INDEX idx_categories_country_parent ON categories(country_code, parent_id, sort_order);

CREATE TABLE locations (
  id           TEXT PRIMARY KEY,
  country_code TEXT NOT NULL REFERENCES countries(code),
  parent_id    TEXT REFERENCES locations(id),
  level        TEXT NOT NULL CHECK (level IN ('adm1', 'adm2', 'adm3', 'city', 'district')),
  slug         TEXT NOT NULL,
  name_ar      TEXT NOT NULL,
  name_en      TEXT,
  lat          REAL CHECK (lat IS NULL OR (lat BETWEEN -90 AND 90)),
  lng          REAL CHECK (lng IS NULL OR (lng BETWEEN -180 AND 180)),
  sort_order   INTEGER NOT NULL DEFAULT 0,
  is_active    INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
  created_at   INTEGER NOT NULL,
  updated_at   INTEGER NOT NULL,
  UNIQUE (country_code, slug),
  UNIQUE (id, country_code)  -- target for composite FK from listings
);
CREATE INDEX idx_locations_country_parent ON locations(country_code, parent_id, sort_order);

-- ---------------------------------------------------------------------------
-- Identity: users, identities (social / OTP / optional password), sessions
-- Legacy: users, auth_sessions, email_verify_tokens, password_reset_tokens,
-- phone_verification_attempts, login_attempts, mfa_* (MFA tables land in Phase 1).
-- Password is OPTIONAL and never required: password_hash stays NULL for social/OTP
-- accounts. Strong password hashing cannot run inside the Workers free 10ms CPU
-- budget, so verification is external-or-deferred (plan Phase 1); the column only
-- reserves the slot and stores no weak hash, ever.
-- ---------------------------------------------------------------------------
CREATE TABLE users (
  id              TEXT PRIMARY KEY,
  country_code    TEXT NOT NULL REFERENCES countries(code),  -- home country
  display_name    TEXT NOT NULL DEFAULT '',
  email           TEXT,  -- normalized lower-case; uniqueness via partial index below
  phone_e164      TEXT,  -- normalized E.164; uniqueness via partial index below
  avatar_media_id TEXT,  -- FK added by media_assets owner link; kept loose to avoid cycle
  locale          TEXT NOT NULL DEFAULT 'ar',
  role            TEXT NOT NULL DEFAULT 'user'
                  CHECK (role IN ('user', 'moderator', 'admin')),
  status          TEXT NOT NULL DEFAULT 'active'
                  CHECK (status IN ('active', 'suspended', 'banned', 'deleted')),
  email_verified_at INTEGER,
  phone_verified_at INTEGER,
  last_seen_at    INTEGER,
  -- Chat privacy (presence / last-seen visibility), per chat spec item 2.
  presence_visibility TEXT NOT NULL DEFAULT 'everyone'
                  CHECK (presence_visibility IN ('everyone', 'contacts', 'nobody')),
  profile_json    TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(profile_json)),
  created_at      INTEGER NOT NULL,
  updated_at      INTEGER NOT NULL,
  deleted_at      INTEGER
);
CREATE UNIQUE INDEX uq_users_email ON users(email) WHERE email IS NOT NULL AND deleted_at IS NULL;
CREATE UNIQUE INDEX uq_users_phone ON users(phone_e164) WHERE phone_e164 IS NOT NULL AND deleted_at IS NULL;
CREATE INDEX idx_users_country_status ON users(country_code, status, created_at DESC);

CREATE TABLE identities (
  id               TEXT PRIMARY KEY,
  user_id          TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  provider         TEXT NOT NULL
                   CHECK (provider IN ('google', 'apple', 'snapchat', 'x',
                                       'email_otp', 'telegram_otp', 'password')),
  provider_subject TEXT NOT NULL,  -- OAuth sub / normalized email / telegram id / user id
  email            TEXT,
  phone_e164       TEXT,
  password_hash    TEXT,  -- only for provider='password'; NULL otherwise (see header)
  password_algo    TEXT,  -- e.g. external verifier id; never a home-grown weak scheme
  linked_at        INTEGER NOT NULL,
  last_used_at     INTEGER,
  UNIQUE (provider, provider_subject)
);
CREATE INDEX idx_identities_user ON identities(user_id, provider);

-- OTP challenges for email/Telegram login (one channel is enough; password optional).
-- Only the code HASH is stored. Rate limits/expiry enforced in Phase 1 logic + indexes.
CREATE TABLE otp_challenges (
  id           TEXT PRIMARY KEY,
  channel      TEXT NOT NULL CHECK (channel IN ('email', 'telegram')),
  destination  TEXT NOT NULL,  -- normalized email or telegram chat/user id
  code_hash    TEXT NOT NULL,
  purpose      TEXT NOT NULL DEFAULT 'login'
               CHECK (purpose IN ('login', 'register', 'reset_password', 'verify_contact')),
  attempts     INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  max_attempts INTEGER NOT NULL DEFAULT 5 CHECK (max_attempts BETWEEN 1 AND 10),
  expires_at   INTEGER NOT NULL,
  consumed_at  INTEGER,
  ip_hash      TEXT,  -- hashed, for abuse rate limiting without storing raw IPs
  created_at   INTEGER NOT NULL
);
CREATE INDEX idx_otp_destination ON otp_challenges(channel, destination, created_at DESC);
CREATE INDEX idx_otp_expiry ON otp_challenges(expires_at) WHERE consumed_at IS NULL;

CREATE TABLE sessions (
  id            TEXT PRIMARY KEY,
  user_id       TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash    TEXT NOT NULL UNIQUE,  -- SHA-256 of the bearer token; raw token never stored
  refresh_hash  TEXT UNIQUE,
  device_label  TEXT,
  platform      TEXT CHECK (platform IS NULL OR platform IN ('web', 'android', 'ios')),
  ip_hash       TEXT,
  created_at    INTEGER NOT NULL,
  last_used_at  INTEGER,
  expires_at    INTEGER NOT NULL,
  revoked_at    INTEGER,
  CHECK (expires_at > created_at)
);
CREATE INDEX idx_sessions_user_active ON sessions(user_id, expires_at) WHERE revoked_at IS NULL;

-- ---------------------------------------------------------------------------
-- Listings + FTS5 Arabic search (Phase 2)
-- Legacy: listings (+ draft_listings/listing_drafts merged as status='draft',
-- listings_archive as status in ('expired','deleted') + retention job, Phase 5/9).
-- ---------------------------------------------------------------------------
CREATE TABLE listings (
  id            TEXT PRIMARY KEY,
  country_code  TEXT NOT NULL,
  seller_id     TEXT NOT NULL REFERENCES users(id),
  category_id   TEXT NOT NULL,
  city_id       TEXT NOT NULL,
  slug          TEXT,
  title         TEXT NOT NULL CHECK (length(trim(title)) BETWEEN 3 AND 200),
  description   TEXT NOT NULL DEFAULT '',
  title_norm    TEXT NOT NULL,  -- normalizeArabic(title), app layer
  desc_norm     TEXT NOT NULL DEFAULT '',
  price_minor   INTEGER CHECK (price_minor IS NULL OR price_minor >= 0),
  currency_code TEXT NOT NULL CHECK (length(currency_code) = 3),
  price_type    TEXT NOT NULL DEFAULT 'fixed'
                CHECK (price_type IN ('fixed', 'negotiable', 'free', 'auction', 'on_request')),
  condition     TEXT CHECK (condition IS NULL OR condition IN ('new', 'used', 'refurbished')),
  status        TEXT NOT NULL DEFAULT 'draft'
                CHECK (status IN ('draft', 'pending_review', 'active', 'paused',
                                  'sold', 'expired', 'hidden', 'rejected', 'deleted')),
  attrs_json    TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(attrs_json)),
  lat           REAL CHECK (lat IS NULL OR (lat BETWEEN -90 AND 90)),
  lng           REAL CHECK (lng IS NULL OR (lng BETWEEN -180 AND 180)),
  view_count    INTEGER NOT NULL DEFAULT 0 CHECK (view_count >= 0),
  favorite_count INTEGER NOT NULL DEFAULT 0 CHECK (favorite_count >= 0),
  comment_count INTEGER NOT NULL DEFAULT 0 CHECK (comment_count >= 0),
  boosted_until INTEGER,
  renewed_at    INTEGER,
  expires_at    INTEGER,
  published_at  INTEGER,
  sold_at       INTEGER,
  version       INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),  -- optimistic locking
  created_at    INTEGER NOT NULL,
  updated_at    INTEGER NOT NULL,
  deleted_at    INTEGER,
  -- Country isolation enforced structurally: category and city must belong to
  -- the same country as the listing itself.
  FOREIGN KEY (category_id, country_code) REFERENCES categories(id, country_code),
  FOREIGN KEY (city_id, country_code) REFERENCES locations(id, country_code)
);
CREATE UNIQUE INDEX uq_listings_slug ON listings(country_code, slug)
  WHERE slug IS NOT NULL AND deleted_at IS NULL;
CREATE INDEX idx_listings_browse
  ON listings(country_code, status, category_id, city_id, created_at DESC);
CREATE INDEX idx_listings_seller ON listings(seller_id, status, created_at DESC);
CREATE INDEX idx_listings_expiry ON listings(status, expires_at) WHERE status = 'active';
CREATE INDEX idx_listings_boosted ON listings(country_code, boosted_until DESC)
  WHERE status = 'active';

-- Standalone FTS5 (not external-content) so country/status filtering joins back to
-- listings; triggers below keep it in sync with the normalized columns.
CREATE VIRTUAL TABLE listings_fts USING fts5(
  listing_id UNINDEXED,
  country_code UNINDEXED,
  title_norm,
  desc_norm,
  tokenize = 'unicode61 remove_diacritics 2'
);
CREATE TRIGGER trg_listings_fts_insert AFTER INSERT ON listings BEGIN
  INSERT INTO listings_fts(listing_id, country_code, title_norm, desc_norm)
  VALUES (NEW.id, NEW.country_code, NEW.title_norm, NEW.desc_norm);
END;
CREATE TRIGGER trg_listings_fts_update
AFTER UPDATE OF title_norm, desc_norm, country_code ON listings BEGIN
  UPDATE listings_fts
     SET country_code = NEW.country_code,
         title_norm = NEW.title_norm,
         desc_norm = NEW.desc_norm
   WHERE listing_id = NEW.id;
END;
CREATE TRIGGER trg_listings_fts_delete AFTER DELETE ON listings BEGIN
  DELETE FROM listings_fts WHERE listing_id = OLD.id;
END;

-- Media metadata; bytes live in R2 (Phase 3). Legacy: media_assets.
CREATE TABLE media_assets (
  id            TEXT PRIMARY KEY,
  country_code  TEXT NOT NULL REFERENCES countries(code),
  owner_id      TEXT NOT NULL REFERENCES users(id),
  listing_id    TEXT REFERENCES listings(id) ON DELETE CASCADE,
  kind          TEXT NOT NULL CHECK (kind IN ('image', 'video', 'audio', 'document', 'avatar')),
  r2_key        TEXT NOT NULL UNIQUE,
  thumb_r2_key  TEXT,  -- client-generated thumbnail/poster (no CF image transforms, ever)
  mime_type     TEXT NOT NULL,
  size_bytes    INTEGER NOT NULL CHECK (size_bytes > 0),
  width         INTEGER CHECK (width IS NULL OR width > 0),
  height        INTEGER CHECK (height IS NULL OR height > 0),
  duration_ms   INTEGER CHECK (duration_ms IS NULL OR duration_ms >= 0),
  sort_order    INTEGER NOT NULL DEFAULT 0,
  status        TEXT NOT NULL DEFAULT 'ready'
                CHECK (status IN ('uploading', 'ready', 'failed', 'deleted')),
  created_at    INTEGER NOT NULL,
  deleted_at    INTEGER
);
CREATE INDEX idx_media_listing ON media_assets(listing_id, sort_order) WHERE deleted_at IS NULL;
CREATE INDEX idx_media_owner ON media_assets(owner_id, created_at DESC);

-- ---------------------------------------------------------------------------
-- Social graph + engagement (Phase 2)
-- Legacy: favorites, follows, category_follows, hidden_listings (deferred Phase 2),
-- listing_comments, listing_questions, public_replies (folded into comments).
-- ---------------------------------------------------------------------------
CREATE TABLE favorites (
  user_id      TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  listing_id   TEXT NOT NULL REFERENCES listings(id) ON DELETE CASCADE,
  country_code TEXT NOT NULL,
  created_at   INTEGER NOT NULL,
  PRIMARY KEY (user_id, listing_id)
);
CREATE INDEX idx_favorites_country ON favorites(country_code, listing_id);

CREATE TABLE follows (
  follower_id  TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  target_type  TEXT NOT NULL CHECK (target_type IN ('seller', 'category')),
  target_id    TEXT NOT NULL,  -- users.id or categories.id per target_type
  country_code TEXT NOT NULL,
  created_at   INTEGER NOT NULL,
  PRIMARY KEY (follower_id, target_type, target_id),
  CHECK (target_type <> 'seller' OR target_id <> follower_id)
);
CREATE INDEX idx_follows_target ON follows(target_type, target_id, country_code);

CREATE TABLE listing_comments (
  id           TEXT PRIMARY KEY,
  listing_id   TEXT NOT NULL REFERENCES listings(id) ON DELETE CASCADE,
  country_code TEXT NOT NULL,
  author_id    TEXT NOT NULL REFERENCES users(id),
  parent_id    TEXT REFERENCES listing_comments(id) ON DELETE CASCADE,
  body         TEXT NOT NULL CHECK (length(trim(body)) BETWEEN 1 AND 2000),
  status       TEXT NOT NULL DEFAULT 'visible'
               CHECK (status IN ('visible', 'hidden', 'deleted')),
  created_at   INTEGER NOT NULL,
  updated_at   INTEGER NOT NULL,
  deleted_at   INTEGER
);
CREATE INDEX idx_comments_listing ON listing_comments(listing_id, status, created_at);
CREATE INDEX idx_comments_country ON listing_comments(country_code, created_at DESC);

CREATE TABLE listing_questions (
  id           TEXT PRIMARY KEY,
  listing_id   TEXT NOT NULL REFERENCES listings(id) ON DELETE CASCADE,
  country_code TEXT NOT NULL,
  asker_id     TEXT NOT NULL REFERENCES users(id),
  question     TEXT NOT NULL CHECK (length(trim(question)) BETWEEN 1 AND 1000),
  answer       TEXT,
  answered_at  INTEGER,
  status       TEXT NOT NULL DEFAULT 'visible'
               CHECK (status IN ('visible', 'hidden', 'deleted')),
  created_at   INTEGER NOT NULL,
  updated_at   INTEGER NOT NULL
);
CREATE INDEX idx_questions_listing ON listing_questions(listing_id, status, created_at);
CREATE INDEX idx_questions_country ON listing_questions(country_code, created_at DESC);

-- ---------------------------------------------------------------------------
-- Chat (Phase 4). One Durable Object per conversation serializes sends and
-- assigns seq; D1 is the durable record. Reliability contract (chat spec 9-12):
--   * UNIQUE(conversation_id, client_msg_id): retries/reconnect resends dedupe,
--     the same row is returned, a message can never duplicate.
--   * UNIQUE(conversation_id, seq): total order by server sequence, never by
--     device clock; clients sync "everything after last known seq".
-- Legacy: conversations, messages, location_shares (kind='location' + payload_json).
-- ---------------------------------------------------------------------------
CREATE TABLE conversations (
  id            TEXT PRIMARY KEY,
  country_code  TEXT NOT NULL,
  listing_id    TEXT REFERENCES listings(id),
  kind          TEXT NOT NULL DEFAULT 'direct' CHECK (kind IN ('direct', 'support')),
  last_seq      INTEGER NOT NULL DEFAULT 0 CHECK (last_seq >= 0),
  last_message_at INTEGER,
  created_at    INTEGER NOT NULL,
  updated_at    INTEGER NOT NULL,
  -- One buyer thread per listing: enforced for direct listing chats by partial
  -- unique index on participants below is not expressible, so the pair key is
  -- materialized here by the app: '<listing_id>:<buyer_id>'.
  dedupe_key    TEXT UNIQUE
);
CREATE INDEX idx_conversations_country ON conversations(country_code, last_message_at DESC);
CREATE INDEX idx_conversations_listing ON conversations(listing_id);

CREATE TABLE conversation_participants (
  conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  user_id         TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role            TEXT NOT NULL DEFAULT 'member' CHECK (role IN ('buyer', 'seller', 'member')),
  last_delivered_seq INTEGER NOT NULL DEFAULT 0 CHECK (last_delivered_seq >= 0),
  last_read_seq      INTEGER NOT NULL DEFAULT 0 CHECK (last_read_seq >= 0),
  muted_until     INTEGER,
  archived_at     INTEGER,
  pinned_at       INTEGER,
  cleared_before_seq INTEGER NOT NULL DEFAULT 0,  -- delete-for-me watermark
  joined_at       INTEGER NOT NULL,
  left_at         INTEGER,
  PRIMARY KEY (conversation_id, user_id),
  CHECK (last_read_seq <= last_delivered_seq OR last_delivered_seq = 0)
);
CREATE INDEX idx_participants_user ON conversation_participants(user_id, conversation_id);

CREATE TABLE messages (
  id              TEXT PRIMARY KEY,
  conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  country_code    TEXT NOT NULL,
  sender_id       TEXT NOT NULL REFERENCES users(id),
  client_msg_id   TEXT NOT NULL CHECK (length(client_msg_id) BETWEEN 8 AND 128),
  seq             INTEGER NOT NULL CHECK (seq >= 1),
  kind            TEXT NOT NULL DEFAULT 'text'
                  CHECK (kind IN ('text', 'image', 'video', 'audio', 'document',
                                  'location', 'system')),
  body            TEXT NOT NULL DEFAULT '',
  media_id        TEXT REFERENCES media_assets(id),
  reply_to_id     TEXT REFERENCES messages(id),
  forwarded_from_id TEXT REFERENCES messages(id),
  payload_json    TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(payload_json)),
  edited_at       INTEGER,
  deleted_for_all_at INTEGER,
  created_at      INTEGER NOT NULL,  -- server receipt time
  UNIQUE (conversation_id, client_msg_id),
  UNIQUE (conversation_id, seq)
);
CREATE INDEX idx_messages_sync ON messages(conversation_id, seq);
CREATE INDEX idx_messages_country ON messages(country_code, created_at DESC);
CREATE INDEX idx_messages_sender ON messages(sender_id, created_at DESC);

CREATE TABLE message_reactions (
  message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  emoji      TEXT NOT NULL CHECK (length(emoji) BETWEEN 1 AND 16),
  created_at INTEGER NOT NULL,
  PRIMARY KEY (message_id, user_id)
);

-- ---------------------------------------------------------------------------
-- Auctions (Phase 4). One DO per auction serializes bids; D1 records them.
-- Legacy: bids, auction_room_messages/presence (room chat -> messages/DO state).
-- ---------------------------------------------------------------------------
CREATE TABLE auctions (
  id             TEXT PRIMARY KEY,
  listing_id     TEXT NOT NULL UNIQUE REFERENCES listings(id) ON DELETE CASCADE,
  country_code   TEXT NOT NULL,
  seller_id      TEXT NOT NULL REFERENCES users(id),
  start_price_minor INTEGER NOT NULL CHECK (start_price_minor >= 0),
  min_increment_minor INTEGER NOT NULL DEFAULT 100 CHECK (min_increment_minor > 0),
  buy_now_price_minor INTEGER CHECK (buy_now_price_minor IS NULL OR buy_now_price_minor > 0),
  currency_code  TEXT NOT NULL CHECK (length(currency_code) = 3),
  current_price_minor INTEGER CHECK (current_price_minor IS NULL OR current_price_minor >= 0),
  current_winner_id TEXT REFERENCES users(id),
  bid_count      INTEGER NOT NULL DEFAULT 0 CHECK (bid_count >= 0),
  status         TEXT NOT NULL DEFAULT 'scheduled'
                 CHECK (status IN ('scheduled', 'live', 'ended', 'cancelled', 'sold')),
  starts_at      INTEGER NOT NULL,
  ends_at        INTEGER NOT NULL,
  extended_until INTEGER,
  created_at     INTEGER NOT NULL,
  updated_at     INTEGER NOT NULL,
  CHECK (ends_at > starts_at)
);
CREATE INDEX idx_auctions_country_live ON auctions(country_code, status, ends_at);

CREATE TABLE bids (
  id            TEXT PRIMARY KEY,
  auction_id    TEXT NOT NULL REFERENCES auctions(id) ON DELETE CASCADE,
  country_code  TEXT NOT NULL,
  bidder_id     TEXT NOT NULL REFERENCES users(id),
  client_bid_id TEXT NOT NULL CHECK (length(client_bid_id) BETWEEN 8 AND 128),
  seq           INTEGER NOT NULL CHECK (seq >= 1),  -- DO-assigned order
  amount_minor  INTEGER NOT NULL CHECK (amount_minor > 0),
  created_at    INTEGER NOT NULL,
  UNIQUE (auction_id, client_bid_id),
  UNIQUE (auction_id, seq)
);
CREATE INDEX idx_bids_auction ON bids(auction_id, seq DESC);
CREATE INDEX idx_bids_country ON bids(country_code, created_at DESC);

-- ---------------------------------------------------------------------------
-- Coins: earned-only ledger (Phase 5). No purchase/topup reason exists in the
-- CHECK list on purpose: there is no money wallet and no payment path.
-- Legacy: coins_ledger (+ wallet_transactions folded in; caps/pool tables Phase 5).
-- ---------------------------------------------------------------------------
CREATE TABLE coins_ledger (
  id              TEXT PRIMARY KEY,
  user_id         TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  country_code    TEXT NOT NULL,
  delta           INTEGER NOT NULL CHECK (delta <> 0),
  balance_after   INTEGER NOT NULL CHECK (balance_after >= 0),
  reason          TEXT NOT NULL
                  CHECK (reason IN ('welcome_bonus', 'daily_login', 'publish_listing',
                                    'renew_listing', 'mission', 'referral', 'community_pool',
                                    'boost_spend', 'feature_spend', 'admin_grant',
                                    'admin_adjust', 'expiry', 'migration_opening')),
  ref_type        TEXT,
  ref_id          TEXT,
  idempotency_key TEXT NOT NULL UNIQUE,
  created_at      INTEGER NOT NULL
);
CREATE INDEX idx_coins_user ON coins_ledger(user_id, created_at DESC);
CREATE INDEX idx_coins_country ON coins_ledger(country_code, reason, created_at DESC);

-- ---------------------------------------------------------------------------
-- Notifications (Phase 6 delivery; table lands now so chat/auction events have
-- a durable inbox). Legacy: notifications, sent_notifications (delivery log, P6).
-- ---------------------------------------------------------------------------
CREATE TABLE notifications (
  id           TEXT PRIMARY KEY,
  user_id      TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  country_code TEXT NOT NULL,
  kind         TEXT NOT NULL,
  title_key    TEXT NOT NULL,  -- i18n key, rendered per user locale (6 languages)
  body_key     TEXT,
  params_json  TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(params_json)),
  deep_link    TEXT,
  dedupe_key   TEXT UNIQUE,
  read_at      INTEGER,
  created_at   INTEGER NOT NULL,
  expires_at   INTEGER
);
CREATE INDEX idx_notifications_user ON notifications(user_id, read_at, created_at DESC);
CREATE INDEX idx_notifications_country ON notifications(country_code, kind, created_at DESC);

-- ---------------------------------------------------------------------------
-- Trust & safety: reports, blocks (Phase 5 moderation builds on these).
-- Legacy: reports, blocks, chat_block_events/appeals (appeals table Phase 5).
-- ---------------------------------------------------------------------------
CREATE TABLE reports (
  id            TEXT PRIMARY KEY,
  country_code  TEXT NOT NULL,
  reporter_id   TEXT NOT NULL REFERENCES users(id),
  target_type   TEXT NOT NULL
                CHECK (target_type IN ('listing', 'user', 'comment', 'question', 'message')),
  target_id     TEXT NOT NULL,
  reason        TEXT NOT NULL
                CHECK (reason IN ('spam', 'scam', 'prohibited_item', 'wrong_category',
                                  'offensive', 'duplicate', 'other')),
  details       TEXT NOT NULL DEFAULT '',
  status        TEXT NOT NULL DEFAULT 'open'
                CHECK (status IN ('open', 'reviewing', 'actioned', 'dismissed')),
  resolved_by   TEXT REFERENCES users(id),
  resolved_at   INTEGER,
  created_at    INTEGER NOT NULL,
  UNIQUE (reporter_id, target_type, target_id)
);
CREATE INDEX idx_reports_queue ON reports(country_code, status, created_at);
CREATE INDEX idx_reports_target ON reports(target_type, target_id, status);

CREATE TABLE blocks (
  blocker_id   TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  blocked_id   TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  country_code TEXT NOT NULL,
  reason       TEXT,
  created_at   INTEGER NOT NULL,
  PRIMARY KEY (blocker_id, blocked_id),
  CHECK (blocker_id <> blocked_id)
);
CREATE INDEX idx_blocks_blocked ON blocks(blocked_id, country_code);

-- ---------------------------------------------------------------------------
-- Audit + outbox (cross-cutting).
-- Legacy: admin_logs, security_events -> audit_log; counter_flushes/indexnow_outbox
-- -> outbox pattern (batched side effects within free Queues/Cron limits).
-- ---------------------------------------------------------------------------
CREATE TABLE audit_log (
  id           TEXT PRIMARY KEY,
  country_code TEXT,
  actor_id     TEXT REFERENCES users(id),
  actor_kind   TEXT NOT NULL DEFAULT 'user'
               CHECK (actor_kind IN ('user', 'admin', 'system', 'cron')),
  action       TEXT NOT NULL,
  target_type  TEXT,
  target_id    TEXT,
  details_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(details_json)),
  ip_hash      TEXT,
  created_at   INTEGER NOT NULL
);
CREATE INDEX idx_audit_target ON audit_log(target_type, target_id, created_at DESC);
CREATE INDEX idx_audit_actor ON audit_log(actor_id, created_at DESC);
CREATE INDEX idx_audit_country ON audit_log(country_code, action, created_at DESC);

CREATE TABLE outbox (
  id           TEXT PRIMARY KEY,
  country_code TEXT,
  kind         TEXT NOT NULL,  -- e.g. counter_flush, indexnow, push_batch, snapshot_rebuild
  payload_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(payload_json)),
  dedupe_key   TEXT UNIQUE,
  attempts     INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  available_at INTEGER NOT NULL,
  processed_at INTEGER,
  last_error   TEXT,
  created_at   INTEGER NOT NULL
);
CREATE INDEX idx_outbox_pending ON outbox(processed_at, available_at) WHERE processed_at IS NULL;
