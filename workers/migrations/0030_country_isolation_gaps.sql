-- Alhrajplus D1 migration 0030: country-isolation trigger gaps
-- (full-source audit 2026-12-22, Task B dynamic DB probe).
--
-- Proven on real SQLite with 0001..0028 applied (0029 reserved by PR #405 gap routes): a listing in EG could
-- name an SA seller, an SA user could join an EG conversation
-- (conversation_participants has no country_code of its own), and
-- user-owned rows (push/mutes/preferences/deliveries, shared
-- collections + members, KYC, phone verifications, verification
-- reviews) could carry a country different from their owner's.
-- App code always writes the actor's own country for these rows
-- (listings-routes createListing, chat-engine, discovery-routes,
-- phase1-routes, phase6-notifications), so enforcing it in the
-- database cannot break a legitimate write; it only closes the
-- direct-DB / future-bug path, same as migration 0002.
-- Staff cross-country tables (audit_log, ads, notification
-- templates/schedules/broadcasts) are deliberately NOT constrained:
-- an admin may act on another supported country explicitly.


CREATE TRIGGER trg_listings_seller_id_country_insert
BEFORE INSERT ON listings
WHEN NEW.seller_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM users r WHERE r.id = NEW.seller_id AND r.country_code = NEW.country_code)
BEGIN
  SELECT RAISE(ABORT, 'country_isolation: listings country must match users country');
END;

CREATE TRIGGER trg_listings_seller_id_country_update
BEFORE UPDATE OF seller_id, country_code ON listings
WHEN NEW.seller_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM users r WHERE r.id = NEW.seller_id AND r.country_code = NEW.country_code)
BEGIN
  SELECT RAISE(ABORT, 'country_isolation: listings country must match users country');
END;

CREATE TRIGGER trg_push_subscriptions_user_id_country_insert
BEFORE INSERT ON push_subscriptions
WHEN NEW.user_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM users r WHERE r.id = NEW.user_id AND r.country_code = NEW.country_code)
BEGIN
  SELECT RAISE(ABORT, 'country_isolation: push_subscriptions country must match users country');
END;

CREATE TRIGGER trg_push_subscriptions_user_id_country_update
BEFORE UPDATE OF user_id, country_code ON push_subscriptions
WHEN NEW.user_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM users r WHERE r.id = NEW.user_id AND r.country_code = NEW.country_code)
BEGIN
  SELECT RAISE(ABORT, 'country_isolation: push_subscriptions country must match users country');
END;

CREATE TRIGGER trg_notification_mutes_user_id_country_insert
BEFORE INSERT ON notification_mutes
WHEN NEW.user_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM users r WHERE r.id = NEW.user_id AND r.country_code = NEW.country_code)
BEGIN
  SELECT RAISE(ABORT, 'country_isolation: notification_mutes country must match users country');
END;

CREATE TRIGGER trg_notification_mutes_user_id_country_update
BEFORE UPDATE OF user_id, country_code ON notification_mutes
WHEN NEW.user_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM users r WHERE r.id = NEW.user_id AND r.country_code = NEW.country_code)
BEGIN
  SELECT RAISE(ABORT, 'country_isolation: notification_mutes country must match users country');
END;

CREATE TRIGGER trg_notification_preferences_user_id_country_insert
BEFORE INSERT ON notification_preferences
WHEN NEW.user_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM users r WHERE r.id = NEW.user_id AND r.country_code = NEW.country_code)
BEGIN
  SELECT RAISE(ABORT, 'country_isolation: notification_preferences country must match users country');
END;

CREATE TRIGGER trg_notification_preferences_user_id_country_update
BEFORE UPDATE OF user_id, country_code ON notification_preferences
WHEN NEW.user_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM users r WHERE r.id = NEW.user_id AND r.country_code = NEW.country_code)
BEGIN
  SELECT RAISE(ABORT, 'country_isolation: notification_preferences country must match users country');
END;

CREATE TRIGGER trg_notification_deliveries_user_id_country_insert
BEFORE INSERT ON notification_deliveries
WHEN NEW.user_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM users r WHERE r.id = NEW.user_id AND r.country_code = NEW.country_code)
BEGIN
  SELECT RAISE(ABORT, 'country_isolation: notification_deliveries country must match users country');
END;

CREATE TRIGGER trg_notification_deliveries_user_id_country_update
BEFORE UPDATE OF user_id, country_code ON notification_deliveries
WHEN NEW.user_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM users r WHERE r.id = NEW.user_id AND r.country_code = NEW.country_code)
BEGIN
  SELECT RAISE(ABORT, 'country_isolation: notification_deliveries country must match users country');
END;

CREATE TRIGGER trg_shared_collections_owner_id_country_insert
BEFORE INSERT ON shared_collections
WHEN NEW.owner_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM users r WHERE r.id = NEW.owner_id AND r.country_code = NEW.country_code)
BEGIN
  SELECT RAISE(ABORT, 'country_isolation: shared_collections country must match users country');
END;

CREATE TRIGGER trg_shared_collections_owner_id_country_update
BEFORE UPDATE OF owner_id, country_code ON shared_collections
WHEN NEW.owner_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM users r WHERE r.id = NEW.owner_id AND r.country_code = NEW.country_code)
BEGIN
  SELECT RAISE(ABORT, 'country_isolation: shared_collections country must match users country');
END;

CREATE TRIGGER trg_collection_members_user_id_country_insert
BEFORE INSERT ON collection_members
WHEN NEW.user_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM users r WHERE r.id = NEW.user_id AND r.country_code = NEW.country_code)
BEGIN
  SELECT RAISE(ABORT, 'country_isolation: collection_members country must match users country');
END;

CREATE TRIGGER trg_collection_members_user_id_country_update
BEFORE UPDATE OF user_id, country_code ON collection_members
WHEN NEW.user_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM users r WHERE r.id = NEW.user_id AND r.country_code = NEW.country_code)
BEGIN
  SELECT RAISE(ABORT, 'country_isolation: collection_members country must match users country');
END;

CREATE TRIGGER trg_collection_members_collection_id_country_insert
BEFORE INSERT ON collection_members
WHEN NEW.collection_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM shared_collections r WHERE r.id = NEW.collection_id AND r.country_code = NEW.country_code)
BEGIN
  SELECT RAISE(ABORT, 'country_isolation: collection_members country must match shared_collections country');
END;

CREATE TRIGGER trg_collection_members_collection_id_country_update
BEFORE UPDATE OF collection_id, country_code ON collection_members
WHEN NEW.collection_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM shared_collections r WHERE r.id = NEW.collection_id AND r.country_code = NEW.country_code)
BEGIN
  SELECT RAISE(ABORT, 'country_isolation: collection_members country must match shared_collections country');
END;

CREATE TRIGGER trg_kyc_submissions_user_id_country_insert
BEFORE INSERT ON kyc_submissions
WHEN NEW.user_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM users r WHERE r.id = NEW.user_id AND r.country_code = NEW.country_code)
BEGIN
  SELECT RAISE(ABORT, 'country_isolation: kyc_submissions country must match users country');
END;

CREATE TRIGGER trg_kyc_submissions_user_id_country_update
BEFORE UPDATE OF user_id, country_code ON kyc_submissions
WHEN NEW.user_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM users r WHERE r.id = NEW.user_id AND r.country_code = NEW.country_code)
BEGIN
  SELECT RAISE(ABORT, 'country_isolation: kyc_submissions country must match users country');
END;

CREATE TRIGGER trg_phone_verifications_user_id_country_insert
BEFORE INSERT ON phone_verifications
WHEN NEW.user_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM users r WHERE r.id = NEW.user_id AND r.country_code = NEW.country_code)
BEGIN
  SELECT RAISE(ABORT, 'country_isolation: phone_verifications country must match users country');
END;

CREATE TRIGGER trg_phone_verifications_user_id_country_update
BEFORE UPDATE OF user_id, country_code ON phone_verifications
WHEN NEW.user_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM users r WHERE r.id = NEW.user_id AND r.country_code = NEW.country_code)
BEGIN
  SELECT RAISE(ABORT, 'country_isolation: phone_verifications country must match users country');
END;

CREATE TRIGGER trg_verification_reviews_user_id_country_insert
BEFORE INSERT ON verification_reviews
WHEN NEW.user_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM users r WHERE r.id = NEW.user_id AND r.country_code = NEW.country_code)
BEGIN
  SELECT RAISE(ABORT, 'country_isolation: verification_reviews country must match users country');
END;

CREATE TRIGGER trg_verification_reviews_user_id_country_update
BEFORE UPDATE OF user_id, country_code ON verification_reviews
WHEN NEW.user_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM users r WHERE r.id = NEW.user_id AND r.country_code = NEW.country_code)
BEGIN
  SELECT RAISE(ABORT, 'country_isolation: verification_reviews country must match users country');
END;

CREATE TRIGGER trg_conversation_participants_country_insert
BEFORE INSERT ON conversation_participants
WHEN NOT EXISTS (
  SELECT 1 FROM conversations c JOIN users u ON u.id = NEW.user_id
  WHERE c.id = NEW.conversation_id AND u.country_code = c.country_code)
BEGIN
  SELECT RAISE(ABORT, 'country_isolation: participant country must match conversation country');
END;

CREATE TRIGGER trg_conversation_participants_country_update
BEFORE UPDATE OF conversation_id, user_id ON conversation_participants
WHEN NOT EXISTS (
  SELECT 1 FROM conversations c JOIN users u ON u.id = NEW.user_id
  WHERE c.id = NEW.conversation_id AND u.country_code = c.country_code)
BEGIN
  SELECT RAISE(ABORT, 'country_isolation: participant country must match conversation country');
END;

CREATE TRIGGER trg_message_reactions_country_insert
BEFORE INSERT ON message_reactions
WHEN NOT EXISTS (
  SELECT 1 FROM messages m JOIN users u ON u.id = NEW.user_id
  WHERE m.id = NEW.message_id AND u.country_code = m.country_code)
BEGIN
  SELECT RAISE(ABORT, 'country_isolation: reaction country must match message country');
END;

CREATE TRIGGER trg_message_reactions_country_update
BEFORE UPDATE OF message_id, user_id ON message_reactions
WHEN NOT EXISTS (
  SELECT 1 FROM messages m JOIN users u ON u.id = NEW.user_id
  WHERE m.id = NEW.message_id AND u.country_code = m.country_code)
BEGIN
  SELECT RAISE(ABORT, 'country_isolation: reaction country must match message country');
END;
