-- Phase 6 notifications. Country partition key everywhere; caps enforced in
-- handler (marketing/broadcast/digest 2/day, 5/week per user). Quiet hours
-- (country-local) defer push transport via notification_deliveries
-- channel='push' status='deferred_quiet', flushed by cron. Broadcast/digest
-- fan-out is notification_broadcast_jobs drained in 50-recipient chunks by
-- the 1-minute Cron Trigger (max 5000 recipients/job): NO Cloudflare Queues
-- binding yet — that is an owner step, this table is the durable queue.
ALTER TABLE notifications ADD COLUMN category TEXT NOT NULL DEFAULT 'system';
ALTER TABLE notifications ADD COLUMN priority TEXT NOT NULL DEFAULT 'normal'
  CHECK (priority IN ('low','normal','high'));
CREATE INDEX idx_notifications_cap ON notifications(user_id, category, created_at DESC);

CREATE TABLE notification_preferences (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  country_code TEXT NOT NULL REFERENCES countries(code),
  categories_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(categories_json)),
  channels_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(channels_json)),
  digest_enabled INTEGER NOT NULL DEFAULT 1 CHECK (digest_enabled IN (0,1)),
  quiet_start INTEGER CHECK (quiet_start IS NULL OR quiet_start BETWEEN 0 AND 23),
  quiet_end INTEGER CHECK (quiet_end IS NULL OR quiet_end BETWEEN 0 AND 23),
  locale TEXT NOT NULL DEFAULT 'ar' CHECK (locale IN ('ar','en','ur','hi','bn','fr')),
  updated_at INTEGER NOT NULL
);
CREATE TABLE notification_mutes (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  country_code TEXT NOT NULL REFERENCES countries(code),
  scope TEXT NOT NULL CHECK (scope IN ('user','conversation','listing','category','kind')),
  target_id TEXT NOT NULL CHECK (length(target_id) BETWEEN 1 AND 200),
  created_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, scope, target_id)
);
CREATE TABLE push_subscriptions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  country_code TEXT NOT NULL REFERENCES countries(code),
  platform TEXT NOT NULL CHECK (platform IN ('web','android','ios')),
  endpoint TEXT NOT NULL CHECK (length(endpoint) BETWEEN 8 AND 2048),
  keys_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(keys_json)),
  user_agent TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  last_seen_at INTEGER NOT NULL,
  revoked_at INTEGER,
  UNIQUE (platform, endpoint)
);
CREATE INDEX idx_push_sub_user ON push_subscriptions(user_id, revoked_at);
CREATE TABLE notification_templates (
  id TEXT PRIMARY KEY,
  country_code TEXT NOT NULL REFERENCES countries(code),
  key TEXT NOT NULL CHECK (length(key) BETWEEN 1 AND 100),
  locale TEXT NOT NULL CHECK (locale IN ('ar','en','ur','hi','bn','fr')),
  category TEXT NOT NULL DEFAULT 'broadcast',
  title TEXT NOT NULL CHECK (length(trim(title)) BETWEEN 1 AND 200),
  body TEXT NOT NULL DEFAULT '' CHECK (length(body) <= 1000),
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0,1)),
  created_by TEXT REFERENCES users(id),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE (country_code, key, locale)
);
CREATE TABLE notification_schedules (
  id TEXT PRIMARY KEY,
  country_code TEXT NOT NULL REFERENCES countries(code),
  template_key TEXT,
  category TEXT NOT NULL DEFAULT 'broadcast',
  title TEXT NOT NULL DEFAULT '',
  body TEXT NOT NULL DEFAULT '',
  segment_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(segment_json)),
  send_at INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','sending','sent','cancelled','failed')),
  job_id TEXT,
  created_by TEXT REFERENCES users(id),
  sent_at INTEGER,
  recipients INTEGER NOT NULL DEFAULT 0,
  skipped INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX idx_notif_sched_due ON notification_schedules(status, send_at);
CREATE TABLE notification_deliveries (
  id TEXT PRIMARY KEY,
  notification_id TEXT REFERENCES notifications(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  country_code TEXT NOT NULL REFERENCES countries(code),
  channel TEXT NOT NULL CHECK (channel IN ('inbox','web_push','expo_push','push')),
  status TEXT NOT NULL CHECK (status IN ('queued','sent','failed','skipped_cap','skipped_pref','skipped_mute','unconfigured','deferred_quiet')),
  provider TEXT NOT NULL DEFAULT '',
  error TEXT NOT NULL DEFAULT '',
  attempts INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  sent_at INTEGER
);
CREATE INDEX idx_notif_deliv_user ON notification_deliveries(user_id, created_at DESC);
CREATE TABLE inbox_intents (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  country_code TEXT NOT NULL REFERENCES countries(code),
  kind TEXT NOT NULL,
  title_key TEXT NOT NULL,
  body_key TEXT,
  params_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(params_json)),
  deep_link TEXT,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','done','dismissed')),
  dedupe_key TEXT UNIQUE,
  created_at INTEGER NOT NULL,
  expires_at INTEGER
);
CREATE INDEX idx_inbox_intents_user ON inbox_intents(user_id, status, created_at DESC);

CREATE TABLE notification_broadcast_jobs (
  id TEXT PRIMARY KEY,
  country_code TEXT NOT NULL REFERENCES countries(code),
  dedupe_prefix TEXT NOT NULL UNIQUE,
  kind TEXT NOT NULL DEFAULT 'broadcast' CHECK (kind IN ('broadcast','digest')),
  template_key TEXT,
  category TEXT NOT NULL DEFAULT 'broadcast',
  title TEXT NOT NULL DEFAULT '',
  body TEXT NOT NULL DEFAULT '',
  segment_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(segment_json)),
  schedule_id TEXT,
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending','running','done','failed','cancelled')),
  audience_cap INTEGER NOT NULL DEFAULT 5000 CHECK (audience_cap BETWEEN 1 AND 5000),
  audience_capped INTEGER NOT NULL DEFAULT 0 CHECK (audience_capped IN (0,1)),
  processed INTEGER NOT NULL DEFAULT 0,
  recipients INTEGER NOT NULL DEFAULT 0,
  skipped INTEGER NOT NULL DEFAULT 0,
  cursor_created_at INTEGER,
  cursor_user_id TEXT,
  claimed_at INTEGER,
  created_by TEXT REFERENCES users(id),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  completed_at INTEGER
);
CREATE INDEX idx_notif_bcast_jobs_due
  ON notification_broadcast_jobs(status, created_at, id);
CREATE INDEX idx_notif_deliv_deferred
  ON notification_deliveries(channel, status, created_at);
