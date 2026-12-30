-- S07: moderator actions must audit as moderator, not as plain user.
-- SQLite cannot alter a CHECK in place; rebuild preserving every row.
CREATE TABLE audit_log_new (
  id           TEXT PRIMARY KEY,
  country_code TEXT,
  actor_id     TEXT REFERENCES users(id),
  actor_kind   TEXT NOT NULL DEFAULT 'user'
               CHECK (actor_kind IN ('user', 'moderator', 'admin', 'system', 'cron')),
  action       TEXT NOT NULL,
  target_type  TEXT,
  target_id    TEXT,
  details_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(details_json)),
  ip_hash      TEXT,
  created_at   INTEGER NOT NULL
);
INSERT INTO audit_log_new (id, country_code, actor_id, actor_kind, action,
  target_type, target_id, details_json, ip_hash, created_at)
SELECT id, country_code, actor_id, actor_kind, action,
  target_type, target_id, details_json, ip_hash, created_at FROM audit_log;
DROP TABLE audit_log;
ALTER TABLE audit_log_new RENAME TO audit_log;
CREATE INDEX idx_audit_target ON audit_log(target_type, target_id, created_at DESC);
CREATE INDEX idx_audit_actor ON audit_log(actor_id, created_at DESC);
CREATE INDEX idx_audit_country ON audit_log(country_code, action, created_at DESC);
