-- 0027: scale indexes (renumbered from 0026; locations completeness is 0026 after #365 took 0025 on main).
-- Scale audit 2026-12-22: two hot paths used a temp B-tree for ORDER BY
-- on the seeded probe (7 countries x 1000 users / 3000 listings,
-- EXPLAIN QUERY PLAN in docs/scale-security-audit-2026-12-22.md).
-- Broadcast/digest audience cursor pages users by (created_at, id) ASC
-- inside one country; the existing idx_users_country_status is
-- created_at DESC, so SQLite sorted the tail separately.
CREATE INDEX IF NOT EXISTS idx_users_audience_cursor
  ON users(country_code, status, created_at, id)
  WHERE deleted_at IS NULL AND role = 'user';
-- Notification inbox pages by (created_at, id) DESC inside
-- (user, country); idx_notifications_user leads with read_at, so the
-- inbox sort also fell back to a temp B-tree.
CREATE INDEX IF NOT EXISTS idx_notifications_inbox
  ON notifications(user_id, country_code, created_at DESC, id DESC);
