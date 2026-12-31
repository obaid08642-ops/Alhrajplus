-- 0077: onboarding interests + stale-listing seller nudge
-- (2026-12-31 competitor free features).
--
-- 1) user_interests: categories a user picked in the onboarding
--    interest picker. Deliberately NOT follows: a category follow
--    subscribes the user to new-listing alerts, while an interest
--    only feeds the free recommendation ranking. Picking interests
--    must never silently subscribe anyone to notifications.
--    Country-isolated like every personal table: the row's country
--    must match both the account home country and the category's
--    country (triggers below, DB-enforced).
CREATE TABLE user_interests (
  user_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  country_code TEXT NOT NULL,
  category_id TEXT NOT NULL REFERENCES categories(id) ON DELETE CASCADE,
  created_at  INTEGER NOT NULL,
  PRIMARY KEY (user_id, category_id)
);
CREATE INDEX idx_user_interests_user
  ON user_interests(user_id, country_code, created_at DESC);
CREATE TRIGGER trg_user_interests_country_insert
BEFORE INSERT ON user_interests
WHEN NOT EXISTS (SELECT 1 FROM users u
  WHERE u.id = NEW.user_id AND u.country_code = NEW.country_code)
  OR NOT EXISTS (SELECT 1 FROM categories c
  WHERE c.id = NEW.category_id AND c.country_code = NEW.country_code)
BEGIN
  SELECT RAISE(ABORT, 'country_isolation: interest country must match user and category country');
END;
CREATE TRIGGER trg_user_interests_country_update
BEFORE UPDATE OF user_id, category_id, country_code ON user_interests
WHEN NOT EXISTS (SELECT 1 FROM users u
  WHERE u.id = NEW.user_id AND u.country_code = NEW.country_code)
  OR NOT EXISTS (SELECT 1 FROM categories c
  WHERE c.id = NEW.category_id AND c.country_code = NEW.country_code)
BEGIN
  SELECT RAISE(ABORT, 'country_isolation: interest country must match user and category country');
END;

-- 2) Stale-listing nudge sweep index: the hourly sweep scans active
--    listings whose sort_at fell into a bounded 7-21 day window with
--    near-zero engagement. Partial index keeps that a range scan
--    instead of a full active-listings scan per country DB.
CREATE INDEX idx_listings_stale_nudge
  ON listings(sort_at, view_count)
  WHERE status = 'active' AND deleted_at IS NULL;
