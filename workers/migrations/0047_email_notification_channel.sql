-- Opt-in email notification channel (lane B 2026-12-29): widen the
-- notification_deliveries channel CHECK to include 'email' so email
-- outcomes are logged like inbox/push. Table rebuild preserves rows,
-- the user index, and the 0030 country-isolation triggers (dropping
-- the table drops its triggers, so they are recreated verbatim).
CREATE TABLE notification_deliveries_new (
  id TEXT PRIMARY KEY,
  notification_id TEXT REFERENCES notifications(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  country_code TEXT NOT NULL REFERENCES countries(code),
  channel TEXT NOT NULL CHECK (channel IN ('inbox','web_push','expo_push','push','email')),
  status TEXT NOT NULL CHECK (status IN ('queued','sent','failed','skipped_cap','skipped_pref','skipped_mute','unconfigured','deferred_quiet')),
  provider TEXT NOT NULL DEFAULT '',
  error TEXT NOT NULL DEFAULT '',
  attempts INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  sent_at INTEGER
);
INSERT INTO notification_deliveries_new
  (id, notification_id, user_id, country_code, channel, status,
   provider, error, attempts, created_at, sent_at)
SELECT id, notification_id, user_id, country_code, channel, status,
  provider, error, attempts, created_at, sent_at
FROM notification_deliveries;
DROP TABLE notification_deliveries;
ALTER TABLE notification_deliveries_new RENAME TO notification_deliveries;
CREATE INDEX idx_notif_deliv_user ON notification_deliveries(user_id, created_at DESC);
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
