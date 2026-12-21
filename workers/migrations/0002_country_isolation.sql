-- Alhrajplus D1 migration 0002: total country isolation + scale foundations
-- (owner order 2026-12-21 ~15:28 Riyadh; architecture in
-- docs/country-isolation-scale.md).
--
-- 0001 already gives listings composite FKs into categories/locations of the
-- SAME country. The gaps closed here, enforced in the database itself (not
-- only app code), because a cross-country leak fails every phase gate:
--   1. child rows must carry their parent's country (comments/questions/
--      favorites/conversations/media/auctions -> listing; messages ->
--      conversation; bids -> auction; category follows -> category;
--      category/location parents must be same-country);
--   2. country_code on tables without a countries FK must still name a real
--      seeded country (no 'XX' rows can exist);
--   3. media r2_key/thumb_r2_key must start with the lowercase country
--      prefix '<cc>/', so R2 listing/cleanup/signed uploads stay scoped;
--   4. browse index matching the guest query exactly (country, status,
--      created_at, id) for cursor pagination at scale, and a country-first
--      outbox index so heavy-op batches drain per country fairly.
-- Triggers (not table rebuilds) so this applies cleanly on top of 0001 on
-- the shared DB today and unchanged on a future per-country D1 database.


CREATE TRIGGER trg_categories_parent_country_insert
BEFORE INSERT ON categories
WHEN NEW.parent_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM categories p WHERE p.id = NEW.parent_id AND p.country_code = NEW.country_code)
BEGIN
  SELECT RAISE(ABORT, 'country_isolation: categories parent must be same country');
END;

CREATE TRIGGER trg_categories_parent_country_update
BEFORE UPDATE OF parent_id, country_code ON categories
WHEN NEW.parent_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM categories p WHERE p.id = NEW.parent_id AND p.country_code = NEW.country_code)
BEGIN
  SELECT RAISE(ABORT, 'country_isolation: categories parent must be same country');
END;

CREATE TRIGGER trg_locations_parent_country_insert
BEFORE INSERT ON locations
WHEN NEW.parent_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM locations p WHERE p.id = NEW.parent_id AND p.country_code = NEW.country_code)
BEGIN
  SELECT RAISE(ABORT, 'country_isolation: locations parent must be same country');
END;

CREATE TRIGGER trg_locations_parent_country_update
BEFORE UPDATE OF parent_id, country_code ON locations
WHEN NEW.parent_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM locations p WHERE p.id = NEW.parent_id AND p.country_code = NEW.country_code)
BEGIN
  SELECT RAISE(ABORT, 'country_isolation: locations parent must be same country');
END;

CREATE TRIGGER trg_favorites_listing_country_insert
BEFORE INSERT ON favorites
WHEN NEW.listing_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM listings l WHERE l.id = NEW.listing_id AND l.country_code = NEW.country_code)
BEGIN
  SELECT RAISE(ABORT, 'country_isolation: favorites country must match listing country');
END;

CREATE TRIGGER trg_favorites_listing_country_update
BEFORE UPDATE OF listing_id, country_code ON favorites
WHEN NEW.listing_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM listings l WHERE l.id = NEW.listing_id AND l.country_code = NEW.country_code)
BEGIN
  SELECT RAISE(ABORT, 'country_isolation: favorites country must match listing country');
END;

CREATE TRIGGER trg_listing_comments_listing_country_insert
BEFORE INSERT ON listing_comments
WHEN NEW.listing_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM listings l WHERE l.id = NEW.listing_id AND l.country_code = NEW.country_code)
BEGIN
  SELECT RAISE(ABORT, 'country_isolation: listing_comments country must match listing country');
END;

CREATE TRIGGER trg_listing_comments_listing_country_update
BEFORE UPDATE OF listing_id, country_code ON listing_comments
WHEN NEW.listing_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM listings l WHERE l.id = NEW.listing_id AND l.country_code = NEW.country_code)
BEGIN
  SELECT RAISE(ABORT, 'country_isolation: listing_comments country must match listing country');
END;

CREATE TRIGGER trg_listing_questions_listing_country_insert
BEFORE INSERT ON listing_questions
WHEN NEW.listing_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM listings l WHERE l.id = NEW.listing_id AND l.country_code = NEW.country_code)
BEGIN
  SELECT RAISE(ABORT, 'country_isolation: listing_questions country must match listing country');
END;

CREATE TRIGGER trg_listing_questions_listing_country_update
BEFORE UPDATE OF listing_id, country_code ON listing_questions
WHEN NEW.listing_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM listings l WHERE l.id = NEW.listing_id AND l.country_code = NEW.country_code)
BEGIN
  SELECT RAISE(ABORT, 'country_isolation: listing_questions country must match listing country');
END;

CREATE TRIGGER trg_conversations_listing_country_insert
BEFORE INSERT ON conversations
WHEN NEW.listing_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM listings l WHERE l.id = NEW.listing_id AND l.country_code = NEW.country_code)
BEGIN
  SELECT RAISE(ABORT, 'country_isolation: conversations country must match listing country');
END;

CREATE TRIGGER trg_conversations_listing_country_update
BEFORE UPDATE OF listing_id, country_code ON conversations
WHEN NEW.listing_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM listings l WHERE l.id = NEW.listing_id AND l.country_code = NEW.country_code)
BEGIN
  SELECT RAISE(ABORT, 'country_isolation: conversations country must match listing country');
END;

CREATE TRIGGER trg_media_assets_listing_country_insert
BEFORE INSERT ON media_assets
WHEN NEW.listing_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM listings l WHERE l.id = NEW.listing_id AND l.country_code = NEW.country_code)
BEGIN
  SELECT RAISE(ABORT, 'country_isolation: media_assets country must match listing country');
END;

CREATE TRIGGER trg_media_assets_listing_country_update
BEFORE UPDATE OF listing_id, country_code ON media_assets
WHEN NEW.listing_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM listings l WHERE l.id = NEW.listing_id AND l.country_code = NEW.country_code)
BEGIN
  SELECT RAISE(ABORT, 'country_isolation: media_assets country must match listing country');
END;

CREATE TRIGGER trg_auctions_listing_country_insert
BEFORE INSERT ON auctions
WHEN NEW.listing_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM listings l WHERE l.id = NEW.listing_id AND l.country_code = NEW.country_code)
BEGIN
  SELECT RAISE(ABORT, 'country_isolation: auctions country must match listing country');
END;

CREATE TRIGGER trg_auctions_listing_country_update
BEFORE UPDATE OF listing_id, country_code ON auctions
WHEN NEW.listing_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM listings l WHERE l.id = NEW.listing_id AND l.country_code = NEW.country_code)
BEGIN
  SELECT RAISE(ABORT, 'country_isolation: auctions country must match listing country');
END;

CREATE TRIGGER trg_messages_parent_country_insert
BEFORE INSERT ON messages
WHEN NOT EXISTS (SELECT 1 FROM conversations p WHERE p.id = NEW.conversation_id AND p.country_code = NEW.country_code)
BEGIN
  SELECT RAISE(ABORT, 'country_isolation: messages country must match conversations country');
END;

CREATE TRIGGER trg_messages_parent_country_update
BEFORE UPDATE OF conversation_id, country_code ON messages
WHEN NOT EXISTS (SELECT 1 FROM conversations p WHERE p.id = NEW.conversation_id AND p.country_code = NEW.country_code)
BEGIN
  SELECT RAISE(ABORT, 'country_isolation: messages country must match conversations country');
END;

CREATE TRIGGER trg_bids_parent_country_insert
BEFORE INSERT ON bids
WHEN NOT EXISTS (SELECT 1 FROM auctions p WHERE p.id = NEW.auction_id AND p.country_code = NEW.country_code)
BEGIN
  SELECT RAISE(ABORT, 'country_isolation: bids country must match auctions country');
END;

CREATE TRIGGER trg_bids_parent_country_update
BEFORE UPDATE OF auction_id, country_code ON bids
WHEN NOT EXISTS (SELECT 1 FROM auctions p WHERE p.id = NEW.auction_id AND p.country_code = NEW.country_code)
BEGIN
  SELECT RAISE(ABORT, 'country_isolation: bids country must match auctions country');
END;

CREATE TRIGGER trg_follows_category_country_insert
BEFORE INSERT ON follows
WHEN NEW.target_type = 'category' AND NOT EXISTS (SELECT 1 FROM categories c WHERE c.id = NEW.target_id AND c.country_code = NEW.country_code)
BEGIN
  SELECT RAISE(ABORT, 'country_isolation: follows country must match category country');
END;

CREATE TRIGGER trg_follows_category_country_update
BEFORE UPDATE OF target_type, target_id, country_code ON follows
WHEN NEW.target_type = 'category' AND NOT EXISTS (SELECT 1 FROM categories c WHERE c.id = NEW.target_id AND c.country_code = NEW.country_code)
BEGIN
  SELECT RAISE(ABORT, 'country_isolation: follows country must match category country');
END;

CREATE TRIGGER trg_favorites_country_exists_insert
BEFORE INSERT ON favorites
WHEN NOT EXISTS (SELECT 1 FROM countries c WHERE c.code = NEW.country_code)
BEGIN
  SELECT RAISE(ABORT, 'country_isolation: favorites country_code must be a seeded country');
END;

CREATE TRIGGER trg_favorites_country_exists_update
BEFORE UPDATE OF country_code ON favorites
WHEN NOT EXISTS (SELECT 1 FROM countries c WHERE c.code = NEW.country_code)
BEGIN
  SELECT RAISE(ABORT, 'country_isolation: favorites country_code must be a seeded country');
END;

CREATE TRIGGER trg_follows_country_exists_insert
BEFORE INSERT ON follows
WHEN NOT EXISTS (SELECT 1 FROM countries c WHERE c.code = NEW.country_code)
BEGIN
  SELECT RAISE(ABORT, 'country_isolation: follows country_code must be a seeded country');
END;

CREATE TRIGGER trg_follows_country_exists_update
BEFORE UPDATE OF country_code ON follows
WHEN NOT EXISTS (SELECT 1 FROM countries c WHERE c.code = NEW.country_code)
BEGIN
  SELECT RAISE(ABORT, 'country_isolation: follows country_code must be a seeded country');
END;

CREATE TRIGGER trg_listing_comments_country_exists_insert
BEFORE INSERT ON listing_comments
WHEN NOT EXISTS (SELECT 1 FROM countries c WHERE c.code = NEW.country_code)
BEGIN
  SELECT RAISE(ABORT, 'country_isolation: listing_comments country_code must be a seeded country');
END;

CREATE TRIGGER trg_listing_comments_country_exists_update
BEFORE UPDATE OF country_code ON listing_comments
WHEN NOT EXISTS (SELECT 1 FROM countries c WHERE c.code = NEW.country_code)
BEGIN
  SELECT RAISE(ABORT, 'country_isolation: listing_comments country_code must be a seeded country');
END;

CREATE TRIGGER trg_listing_questions_country_exists_insert
BEFORE INSERT ON listing_questions
WHEN NOT EXISTS (SELECT 1 FROM countries c WHERE c.code = NEW.country_code)
BEGIN
  SELECT RAISE(ABORT, 'country_isolation: listing_questions country_code must be a seeded country');
END;

CREATE TRIGGER trg_listing_questions_country_exists_update
BEFORE UPDATE OF country_code ON listing_questions
WHEN NOT EXISTS (SELECT 1 FROM countries c WHERE c.code = NEW.country_code)
BEGIN
  SELECT RAISE(ABORT, 'country_isolation: listing_questions country_code must be a seeded country');
END;

CREATE TRIGGER trg_conversations_country_exists_insert
BEFORE INSERT ON conversations
WHEN NOT EXISTS (SELECT 1 FROM countries c WHERE c.code = NEW.country_code)
BEGIN
  SELECT RAISE(ABORT, 'country_isolation: conversations country_code must be a seeded country');
END;

CREATE TRIGGER trg_conversations_country_exists_update
BEFORE UPDATE OF country_code ON conversations
WHEN NOT EXISTS (SELECT 1 FROM countries c WHERE c.code = NEW.country_code)
BEGIN
  SELECT RAISE(ABORT, 'country_isolation: conversations country_code must be a seeded country');
END;

CREATE TRIGGER trg_messages_country_exists_insert
BEFORE INSERT ON messages
WHEN NOT EXISTS (SELECT 1 FROM countries c WHERE c.code = NEW.country_code)
BEGIN
  SELECT RAISE(ABORT, 'country_isolation: messages country_code must be a seeded country');
END;

CREATE TRIGGER trg_messages_country_exists_update
BEFORE UPDATE OF country_code ON messages
WHEN NOT EXISTS (SELECT 1 FROM countries c WHERE c.code = NEW.country_code)
BEGIN
  SELECT RAISE(ABORT, 'country_isolation: messages country_code must be a seeded country');
END;

CREATE TRIGGER trg_auctions_country_exists_insert
BEFORE INSERT ON auctions
WHEN NOT EXISTS (SELECT 1 FROM countries c WHERE c.code = NEW.country_code)
BEGIN
  SELECT RAISE(ABORT, 'country_isolation: auctions country_code must be a seeded country');
END;

CREATE TRIGGER trg_auctions_country_exists_update
BEFORE UPDATE OF country_code ON auctions
WHEN NOT EXISTS (SELECT 1 FROM countries c WHERE c.code = NEW.country_code)
BEGIN
  SELECT RAISE(ABORT, 'country_isolation: auctions country_code must be a seeded country');
END;

CREATE TRIGGER trg_bids_country_exists_insert
BEFORE INSERT ON bids
WHEN NOT EXISTS (SELECT 1 FROM countries c WHERE c.code = NEW.country_code)
BEGIN
  SELECT RAISE(ABORT, 'country_isolation: bids country_code must be a seeded country');
END;

CREATE TRIGGER trg_bids_country_exists_update
BEFORE UPDATE OF country_code ON bids
WHEN NOT EXISTS (SELECT 1 FROM countries c WHERE c.code = NEW.country_code)
BEGIN
  SELECT RAISE(ABORT, 'country_isolation: bids country_code must be a seeded country');
END;

CREATE TRIGGER trg_coins_ledger_country_exists_insert
BEFORE INSERT ON coins_ledger
WHEN NOT EXISTS (SELECT 1 FROM countries c WHERE c.code = NEW.country_code)
BEGIN
  SELECT RAISE(ABORT, 'country_isolation: coins_ledger country_code must be a seeded country');
END;

CREATE TRIGGER trg_coins_ledger_country_exists_update
BEFORE UPDATE OF country_code ON coins_ledger
WHEN NOT EXISTS (SELECT 1 FROM countries c WHERE c.code = NEW.country_code)
BEGIN
  SELECT RAISE(ABORT, 'country_isolation: coins_ledger country_code must be a seeded country');
END;

CREATE TRIGGER trg_notifications_country_exists_insert
BEFORE INSERT ON notifications
WHEN NOT EXISTS (SELECT 1 FROM countries c WHERE c.code = NEW.country_code)
BEGIN
  SELECT RAISE(ABORT, 'country_isolation: notifications country_code must be a seeded country');
END;

CREATE TRIGGER trg_notifications_country_exists_update
BEFORE UPDATE OF country_code ON notifications
WHEN NOT EXISTS (SELECT 1 FROM countries c WHERE c.code = NEW.country_code)
BEGIN
  SELECT RAISE(ABORT, 'country_isolation: notifications country_code must be a seeded country');
END;

CREATE TRIGGER trg_reports_country_exists_insert
BEFORE INSERT ON reports
WHEN NOT EXISTS (SELECT 1 FROM countries c WHERE c.code = NEW.country_code)
BEGIN
  SELECT RAISE(ABORT, 'country_isolation: reports country_code must be a seeded country');
END;

CREATE TRIGGER trg_reports_country_exists_update
BEFORE UPDATE OF country_code ON reports
WHEN NOT EXISTS (SELECT 1 FROM countries c WHERE c.code = NEW.country_code)
BEGIN
  SELECT RAISE(ABORT, 'country_isolation: reports country_code must be a seeded country');
END;

CREATE TRIGGER trg_blocks_country_exists_insert
BEFORE INSERT ON blocks
WHEN NOT EXISTS (SELECT 1 FROM countries c WHERE c.code = NEW.country_code)
BEGIN
  SELECT RAISE(ABORT, 'country_isolation: blocks country_code must be a seeded country');
END;

CREATE TRIGGER trg_blocks_country_exists_update
BEFORE UPDATE OF country_code ON blocks
WHEN NOT EXISTS (SELECT 1 FROM countries c WHERE c.code = NEW.country_code)
BEGIN
  SELECT RAISE(ABORT, 'country_isolation: blocks country_code must be a seeded country');
END;

CREATE TRIGGER trg_media_r2_prefix_insert
BEFORE INSERT ON media_assets
WHEN substr(NEW.r2_key, 1, 3) <> lower(NEW.country_code) || '/' OR (NEW.thumb_r2_key IS NOT NULL AND substr(NEW.thumb_r2_key, 1, 3) <> lower(NEW.country_code) || '/')
BEGIN
  SELECT RAISE(ABORT, 'country_isolation: media r2_key must start with <cc>/ prefix');
END;

CREATE TRIGGER trg_media_r2_prefix_update
BEFORE UPDATE OF r2_key, thumb_r2_key, country_code ON media_assets
WHEN substr(NEW.r2_key, 1, 3) <> lower(NEW.country_code) || '/' OR (NEW.thumb_r2_key IS NOT NULL AND substr(NEW.thumb_r2_key, 1, 3) <> lower(NEW.country_code) || '/')
BEGIN
  SELECT RAISE(ABORT, 'country_isolation: media r2_key must start with <cc>/ prefix');
END;

-- Scale indexes: exact guest-browse shape + cursor pagination; per-country
-- outbox draining for heavy precise ops (counters, snapshots, push batches).
CREATE INDEX idx_listings_country_created
  ON listings(country_code, status, created_at DESC, id DESC);
CREATE INDEX idx_outbox_country_pending
  ON outbox(country_code, processed_at, available_at) WHERE processed_at IS NULL;
