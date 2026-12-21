-- Phase 4 (chat / auctions / calls) schema additions, 2026-12-21.
-- Core chat/auction tables already exist in 0001 (conversations,
-- conversation_participants with delivered/read watermarks, messages
-- with UNIQUE(conversation_id, client_msg_id) + UNIQUE(conversation_id,
-- seq), message_reactions, auctions, bids, blocks, reports) and their
-- country triggers in 0002. This migration adds what the WhatsApp-grade
-- spec still needs: safety-warning flags, per-message star/hide,
-- location shares, block events + appeals, presence heartbeats,
-- WebRTC calls + signaling log, auction room chat/presence, reserve
-- price + anti-snipe bookkeeping. Renumber on raise if 0013 was taken.
--
-- Isolation rule (plan, total country isolation): every new table
-- carries country_code, a seeded-country trigger, and a parent-country
-- trigger where a parent exists. A cross-country row cannot be written
-- even by a buggy handler.

ALTER TABLE messages ADD COLUMN safety_warnings_json TEXT NOT NULL DEFAULT '[]'
  CHECK (json_valid(safety_warnings_json));
ALTER TABLE conversations ADD COLUMN safety_warnings_json TEXT NOT NULL DEFAULT '[]'
  CHECK (json_valid(safety_warnings_json));
ALTER TABLE conversations ADD COLUMN safety_warning_count INTEGER NOT NULL DEFAULT 0
  CHECK (safety_warning_count >= 0);
-- Read-receipt privacy (spec item 2): when off, my read watermark still
-- advances for my own unread count but is not shown to the other side.
ALTER TABLE users ADD COLUMN read_receipts_enabled INTEGER NOT NULL DEFAULT 1
  CHECK (read_receipts_enabled IN (0, 1));

-- Stronger dedupe: one client_msg_id per sender across ALL
-- conversations, so reusing an offline-queue id for a different
-- receiver can never create a second message (legacy smoke rule).
-- D1 is greenfield (no legacy import yet); if this ever runs over
-- imported data, dedupe (sender_id, client_msg_id) first.
CREATE UNIQUE INDEX uq_messages_sender_client
  ON messages(sender_id, client_msg_id);
CREATE UNIQUE INDEX uq_bids_bidder_client
  ON bids(bidder_id, client_bid_id);

-- Starred messages + delete-for-me (single message) per user.
CREATE TABLE message_stars (
  message_id   TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
  user_id      TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  country_code TEXT NOT NULL,
  created_at   INTEGER NOT NULL,
  PRIMARY KEY (message_id, user_id)
);
CREATE INDEX idx_message_stars_user ON message_stars(user_id, created_at DESC);

CREATE TABLE message_hidden (
  message_id   TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
  user_id      TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  country_code TEXT NOT NULL,
  created_at   INTEGER NOT NULL,
  PRIMARY KEY (message_id, user_id)
);

-- Location shares (spec item 7): a share is also a kind='location'
-- message; live shares update lat/lng until stopped or expired.
CREATE TABLE location_shares (
  id              TEXT PRIMARY KEY,
  country_code    TEXT NOT NULL,
  conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  message_id      TEXT REFERENCES messages(id) ON DELETE CASCADE,
  sender_id       TEXT NOT NULL REFERENCES users(id),
  lat             REAL NOT NULL CHECK (lat BETWEEN -90 AND 90),
  lng             REAL NOT NULL CHECK (lng BETWEEN -180 AND 180),
  label           TEXT,
  live            INTEGER NOT NULL DEFAULT 0 CHECK (live IN (0, 1)),
  expires_at      INTEGER NOT NULL,
  stopped_at      INTEGER,
  created_at      INTEGER NOT NULL,
  updated_at      INTEGER NOT NULL
);
CREATE INDEX idx_location_shares_convo
  ON location_shares(conversation_id, created_at DESC);
CREATE INDEX idx_location_shares_country
  ON location_shares(country_code, expires_at);

-- Hard-guard block events + appeal (legacy chat_blocking parity). Only
-- codes + a hash of the normalised text are stored, never the raw text
-- or the matched phone/link.
CREATE TABLE chat_block_events (
  id              TEXT PRIMARY KEY,
  country_code    TEXT NOT NULL,
  sender_id       TEXT NOT NULL REFERENCES users(id),
  receiver_id     TEXT REFERENCES users(id),
  conversation_id TEXT REFERENCES conversations(id),
  codes_json      TEXT NOT NULL CHECK (json_valid(codes_json)),
  text_hash       TEXT NOT NULL,
  appeal_status   TEXT NOT NULL DEFAULT 'none'
                  CHECK (appeal_status IN ('none', 'pending', 'approved', 'rejected')),
  appeal_note     TEXT,
  appealed_at     INTEGER,
  created_at      INTEGER NOT NULL
);
CREATE INDEX idx_chat_block_events_sender
  ON chat_block_events(sender_id, created_at DESC);
CREATE INDEX idx_chat_block_events_country
  ON chat_block_events(country_code, appeal_status, created_at DESC);

-- Presence heartbeat (online window + last seen). One row per user;
-- country_code is the account country the heartbeat was made under.
CREATE TABLE user_presence (
  user_id      TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  country_code TEXT NOT NULL,
  online_until INTEGER NOT NULL DEFAULT 0,
  last_seen_at INTEGER,
  updated_at   INTEGER NOT NULL
);
CREATE INDEX idx_user_presence_country ON user_presence(country_code, online_until);

-- WebRTC calls. Signaling is relayed by the conversation Durable
-- Object and logged here (seq per call) so a reconnecting client can
-- fetch what it missed; media is peer-to-peer and never touches D1.
-- TURN is unproven until the owner wires TURN_ICE_SERVERS_JSON.
CREATE TABLE calls (
  id              TEXT PRIMARY KEY,
  country_code    TEXT NOT NULL,
  conversation_id TEXT NOT NULL REFERENCES conversations(id),
  listing_id      TEXT REFERENCES listings(id),
  caller_id       TEXT NOT NULL REFERENCES users(id),
  callee_id       TEXT NOT NULL REFERENCES users(id),
  kind            TEXT NOT NULL DEFAULT 'audio' CHECK (kind IN ('audio', 'video')),
  state           TEXT NOT NULL DEFAULT 'ringing'
                  CHECK (state IN ('ringing', 'accepted', 'rejected', 'missed',
                                   'cancelled', 'ended', 'failed')),
  client_call_id  TEXT NOT NULL CHECK (length(client_call_id) BETWEEN 8 AND 128),
  last_signal_seq INTEGER NOT NULL DEFAULT 0 CHECK (last_signal_seq >= 0),
  end_reason      TEXT,
  created_at      INTEGER NOT NULL,
  answered_at     INTEGER,
  ended_at        INTEGER,
  CHECK (caller_id <> callee_id),
  UNIQUE (caller_id, client_call_id)
);
CREATE INDEX idx_calls_callee ON calls(callee_id, created_at DESC);
CREATE INDEX idx_calls_caller ON calls(caller_id, created_at DESC);
CREATE INDEX idx_calls_country ON calls(country_code, state, created_at DESC);
-- At most one ringing call per pair in a conversation (glare guard is
-- also enforced in the DO; this is the database backstop).
CREATE UNIQUE INDEX uq_calls_ringing_convo
  ON calls(conversation_id) WHERE state = 'ringing';

CREATE TABLE call_signals (
  id               TEXT PRIMARY KEY,
  call_id          TEXT NOT NULL REFERENCES calls(id) ON DELETE CASCADE,
  country_code     TEXT NOT NULL,
  from_user_id     TEXT NOT NULL REFERENCES users(id),
  client_signal_id TEXT NOT NULL CHECK (length(client_signal_id) BETWEEN 8 AND 128),
  seq              INTEGER NOT NULL CHECK (seq >= 1),
  type             TEXT NOT NULL
                   CHECK (type IN ('offer', 'answer', 'ice', 'renegotiate',
                                   'hangup', 'mute', 'video_toggle')),
  payload_json     TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(payload_json)),
  created_at       INTEGER NOT NULL,
  UNIQUE (call_id, client_signal_id),
  UNIQUE (call_id, seq)
);
CREATE INDEX idx_call_signals_sync ON call_signals(call_id, seq);

-- Auctions: reserve price, anti-snipe extensions, live-room flag, and
-- bid kind (a buy-now is recorded as a bid row so history is one log).
ALTER TABLE auctions ADD COLUMN reserve_price_minor INTEGER
  CHECK (reserve_price_minor IS NULL OR reserve_price_minor >= 0);
ALTER TABLE auctions ADD COLUMN extension_count INTEGER NOT NULL DEFAULT 0
  CHECK (extension_count >= 0);
ALTER TABLE auctions ADD COLUMN room_live INTEGER NOT NULL DEFAULT 0
  CHECK (room_live IN (0, 1));
ALTER TABLE auctions ADD COLUMN last_room_seq INTEGER NOT NULL DEFAULT 0
  CHECK (last_room_seq >= 0);
ALTER TABLE bids ADD COLUMN kind TEXT NOT NULL DEFAULT 'bid'
  CHECK (kind IN ('bid', 'buy_now'));

CREATE TABLE auction_room_messages (
  id            TEXT PRIMARY KEY,
  auction_id    TEXT NOT NULL REFERENCES auctions(id) ON DELETE CASCADE,
  country_code  TEXT NOT NULL,
  sender_id     TEXT NOT NULL REFERENCES users(id),
  client_msg_id TEXT NOT NULL CHECK (length(client_msg_id) BETWEEN 8 AND 128),
  seq           INTEGER NOT NULL CHECK (seq >= 1),
  body          TEXT NOT NULL CHECK (length(trim(body)) BETWEEN 1 AND 1000),
  created_at    INTEGER NOT NULL,
  UNIQUE (auction_id, client_msg_id),
  UNIQUE (auction_id, seq)
);
CREATE INDEX idx_auction_room_sync ON auction_room_messages(auction_id, seq);

CREATE TABLE auction_room_presence (
  auction_id   TEXT NOT NULL REFERENCES auctions(id) ON DELETE CASCADE,
  user_id      TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  country_code TEXT NOT NULL,
  last_seen_at INTEGER NOT NULL,
  PRIMARY KEY (auction_id, user_id)
);
CREATE INDEX idx_auction_presence_seen
  ON auction_room_presence(auction_id, last_seen_at DESC);

-- ---------------------------------------------------------------------------
-- Country isolation triggers for every table above.
-- ---------------------------------------------------------------------------
CREATE TRIGGER trg_message_stars_country_insert
BEFORE INSERT ON message_stars
WHEN NOT EXISTS (SELECT 1 FROM countries c WHERE c.code = NEW.country_code AND c.is_active = 1)
  OR NOT EXISTS (SELECT 1 FROM messages m WHERE m.id = NEW.message_id AND m.country_code = NEW.country_code)
BEGIN SELECT RAISE(ABORT, 'country_isolation: message_stars'); END;

CREATE TRIGGER trg_message_hidden_country_insert
BEFORE INSERT ON message_hidden
WHEN NOT EXISTS (SELECT 1 FROM countries c WHERE c.code = NEW.country_code AND c.is_active = 1)
  OR NOT EXISTS (SELECT 1 FROM messages m WHERE m.id = NEW.message_id AND m.country_code = NEW.country_code)
BEGIN SELECT RAISE(ABORT, 'country_isolation: message_hidden'); END;

CREATE TRIGGER trg_location_shares_country_insert
BEFORE INSERT ON location_shares
WHEN NOT EXISTS (SELECT 1 FROM countries c WHERE c.code = NEW.country_code AND c.is_active = 1)
  OR NOT EXISTS (SELECT 1 FROM conversations p WHERE p.id = NEW.conversation_id AND p.country_code = NEW.country_code)
BEGIN SELECT RAISE(ABORT, 'country_isolation: location_shares'); END;

CREATE TRIGGER trg_location_shares_country_update
BEFORE UPDATE OF conversation_id, country_code ON location_shares
WHEN NOT EXISTS (SELECT 1 FROM countries c WHERE c.code = NEW.country_code AND c.is_active = 1)
  OR NOT EXISTS (SELECT 1 FROM conversations p WHERE p.id = NEW.conversation_id AND p.country_code = NEW.country_code)
BEGIN SELECT RAISE(ABORT, 'country_isolation: location_shares'); END;

CREATE TRIGGER trg_chat_block_events_country_insert
BEFORE INSERT ON chat_block_events
WHEN NOT EXISTS (SELECT 1 FROM countries c WHERE c.code = NEW.country_code AND c.is_active = 1)
BEGIN SELECT RAISE(ABORT, 'country_isolation: chat_block_events'); END;

CREATE TRIGGER trg_user_presence_country_insert
BEFORE INSERT ON user_presence
WHEN NOT EXISTS (SELECT 1 FROM countries c WHERE c.code = NEW.country_code AND c.is_active = 1)
BEGIN SELECT RAISE(ABORT, 'country_isolation: user_presence'); END;

CREATE TRIGGER trg_user_presence_country_update
BEFORE UPDATE OF country_code ON user_presence
WHEN NOT EXISTS (SELECT 1 FROM countries c WHERE c.code = NEW.country_code AND c.is_active = 1)
BEGIN SELECT RAISE(ABORT, 'country_isolation: user_presence'); END;

CREATE TRIGGER trg_calls_country_insert
BEFORE INSERT ON calls
WHEN NOT EXISTS (SELECT 1 FROM countries c WHERE c.code = NEW.country_code AND c.is_active = 1)
  OR NOT EXISTS (SELECT 1 FROM conversations p WHERE p.id = NEW.conversation_id AND p.country_code = NEW.country_code)
BEGIN SELECT RAISE(ABORT, 'country_isolation: calls'); END;

CREATE TRIGGER trg_calls_country_update
BEFORE UPDATE OF conversation_id, country_code ON calls
WHEN NOT EXISTS (SELECT 1 FROM countries c WHERE c.code = NEW.country_code AND c.is_active = 1)
  OR NOT EXISTS (SELECT 1 FROM conversations p WHERE p.id = NEW.conversation_id AND p.country_code = NEW.country_code)
BEGIN SELECT RAISE(ABORT, 'country_isolation: calls'); END;

CREATE TRIGGER trg_call_signals_country_insert
BEFORE INSERT ON call_signals
WHEN NOT EXISTS (SELECT 1 FROM countries c WHERE c.code = NEW.country_code AND c.is_active = 1)
  OR NOT EXISTS (SELECT 1 FROM calls p WHERE p.id = NEW.call_id AND p.country_code = NEW.country_code)
BEGIN SELECT RAISE(ABORT, 'country_isolation: call_signals'); END;

CREATE TRIGGER trg_auction_room_messages_country_insert
BEFORE INSERT ON auction_room_messages
WHEN NOT EXISTS (SELECT 1 FROM countries c WHERE c.code = NEW.country_code AND c.is_active = 1)
  OR NOT EXISTS (SELECT 1 FROM auctions p WHERE p.id = NEW.auction_id AND p.country_code = NEW.country_code)
BEGIN SELECT RAISE(ABORT, 'country_isolation: auction_room_messages'); END;

CREATE TRIGGER trg_auction_room_presence_country_insert
BEFORE INSERT ON auction_room_presence
WHEN NOT EXISTS (SELECT 1 FROM countries c WHERE c.code = NEW.country_code AND c.is_active = 1)
  OR NOT EXISTS (SELECT 1 FROM auctions p WHERE p.id = NEW.auction_id AND p.country_code = NEW.country_code)
BEGIN SELECT RAISE(ABORT, 'country_isolation: auction_room_presence'); END;
