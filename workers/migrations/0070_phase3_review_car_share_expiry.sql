-- Phase 3 review (U-099): MyCars share links must expire. Existing
-- enabled links get 30 days from their last update; the public
-- car-report reader rejects expired / expiry-less links, and
-- disabling sharing clears token + expiry together.
ALTER TABLE user_cars ADD COLUMN share_expires_at INTEGER;
UPDATE user_cars
   SET share_expires_at = updated_at + 2592000000
 WHERE share_enabled = 1 AND share_expires_at IS NULL;
