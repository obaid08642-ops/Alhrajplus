-- Mute seller / mute saved-search scopes (lane B 2026-12-29): the
-- web+mobile UI and the mutes API have long accepted scope 'seller'
-- (listing detail) and 'search' (saved searches), but the 0021 CHECK
-- never included them, so INSERT OR IGNORE silently stored nothing
-- and the buttons appeared to work while muting nothing. Widen the
-- CHECK via table rebuild, preserving rows and recreating the 0030
-- country-isolation triggers verbatim (dropping the table drops
-- its triggers).
CREATE TABLE notification_mutes_new (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  country_code TEXT NOT NULL REFERENCES countries(code),
  scope TEXT NOT NULL CHECK (scope IN ('user','conversation','listing','category','kind','seller','search')),
  target_id TEXT NOT NULL CHECK (length(target_id) BETWEEN 1 AND 200),
  created_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, scope, target_id)
);
INSERT INTO notification_mutes_new
  (user_id, country_code, scope, target_id, created_at)
SELECT user_id, country_code, scope, target_id, created_at
FROM notification_mutes;
DROP TABLE notification_mutes;
ALTER TABLE notification_mutes_new RENAME TO notification_mutes;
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
