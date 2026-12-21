-- Alhrajplus D1 migration 0007: Phase 2 social slice (follows,
-- recommended/stories feeds, comment edit). Applies after 0005/0006.
--
-- 0001 already has follows (seller|category) + listing_comments; 0002
-- pins category follows + country existence. This migration adds:
--   1. DB-enforced country match for seller follows: follower home
--      country AND seller home country must equal the row country, so
--      a cross-country follow row cannot exist even if app code errs.
--   2. listing_comments.edited_at (comment edit is author-only and
--      re-moderated in app code; edited_at makes the edit visible).
--   3. Feed indexes: follows by follower/target inside one country,
--      story-format listings, recommended trending order. Country is
--      always the first column (partition key).

CREATE TRIGGER trg_follows_actor_country_insert
BEFORE INSERT ON follows
WHEN NOT EXISTS (
       SELECT 1 FROM users u
        WHERE u.id = NEW.follower_id AND u.country_code = NEW.country_code)
  OR (NEW.target_type = 'seller' AND NOT EXISTS (
       SELECT 1 FROM users s
        WHERE s.id = NEW.target_id AND s.country_code = NEW.country_code))
BEGIN
  SELECT RAISE(ABORT, 'country_isolation: follow country must match follower and seller country');
END;
CREATE TRIGGER trg_follows_actor_country_update
BEFORE UPDATE OF follower_id, target_type, target_id, country_code ON follows
WHEN NOT EXISTS (
       SELECT 1 FROM users u
        WHERE u.id = NEW.follower_id AND u.country_code = NEW.country_code)
  OR (NEW.target_type = 'seller' AND NOT EXISTS (
       SELECT 1 FROM users s
        WHERE s.id = NEW.target_id AND s.country_code = NEW.country_code))
BEGIN
  SELECT RAISE(ABORT, 'country_isolation: follow country must match follower and seller country');
END;

ALTER TABLE listing_comments ADD COLUMN edited_at INTEGER;

CREATE INDEX idx_follows_follower_country
  ON follows(follower_id, country_code, target_type, created_at DESC);
CREATE INDEX idx_follows_target_country_time
  ON follows(target_type, target_id, country_code, created_at DESC);

-- Stories are story-format listings (attrs listing_format='story',
-- legacy is_story=true); expression index keeps the rail country-first.
CREATE INDEX idx_listings_story_country
  ON listings(country_code, created_at DESC, id DESC)
  WHERE status = 'active' AND deleted_at IS NULL
    AND (json_extract(attrs_json, '$.listing_format') = 'story'
         OR json_extract(attrs_json, '$.is_story') = 1);

-- Recommended trending slice: most viewed inside the country/window.
CREATE INDEX idx_listings_recommended_country
  ON listings(country_code, view_count DESC, created_at DESC, id DESC)
  WHERE status = 'active' AND deleted_at IS NULL;
