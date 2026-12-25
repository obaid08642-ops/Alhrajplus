-- Listing moderation flags (matrix 2026-12-25 watch-2112):
-- backend moderation_flags had no D1 store. A consistent
-- derived high risk triple (0041) routes to review:
-- moderation_flags_json gains 'risk_high' + 'risk:<code>'
-- per reason and status holds pending_review (writers in
-- listings-routes/groupa-routes; admin clears the risk
-- flags by approving). NULL = never computed (legacy /
-- not derived), never a fabricated clean []. Apply
-- 0042 before/with deploy: create/edit write the column
-- unconditionally, same law as 0039/0041. Admin-only:
-- never selected into public/owner listing views.
-- Direct classifieds only.
ALTER TABLE listings ADD COLUMN moderation_flags_json TEXT
  CHECK (moderation_flags_json IS NULL OR
         json_valid(moderation_flags_json));
-- Backfill ONLY a consistent high triple: score 60..100,
-- level high, 1..9 distinct known reason codes whose
-- trust_core weights sum (capped 100) to the stored
-- score. Corrupt/inconsistent rows stay NULL and never
-- route on a guess. risk_reasons_json json_valid is
-- already CHECK-enforced by 0041.
UPDATE listings
SET moderation_flags_json = (
  SELECT json_group_array(flag) FROM (
    SELECT 'risk_high' AS flag
    UNION ALL
    SELECT 'risk:' || value FROM json_each(risk_reasons_json)
  )
)
WHERE risk_level = 'high'
  AND risk_score >= 60 AND risk_score <= 100
  AND risk_reasons_json IS NOT NULL
  AND json_array_length(risk_reasons_json) BETWEEN 1 AND 9
  AND (SELECT COUNT(*) FROM json_each(risk_reasons_json))
    = (SELECT COUNT(DISTINCT value)
       FROM json_each(risk_reasons_json))
  AND NOT EXISTS (
    SELECT 1 FROM json_each(risk_reasons_json)
    WHERE type <> 'text' OR value NOT IN (
      'price_far_below_market', 'price_below_market',
      'duplicate_photo_other_seller',
      'duplicate_identifier_other_seller',
      'new_account_high_value', 'contact_in_description',
      'repeated_identical_listings',
      'missing_defect_disclosure',
      'reused_photo_within_listing'))
  AND risk_score = MIN(100, (
    SELECT COALESCE(SUM(CASE value
      WHEN 'price_far_below_market' THEN 35
      WHEN 'price_below_market' THEN 20
      WHEN 'duplicate_photo_other_seller' THEN 45
      WHEN 'duplicate_identifier_other_seller' THEN 50
      WHEN 'new_account_high_value' THEN 20
      WHEN 'contact_in_description' THEN 15
      WHEN 'repeated_identical_listings' THEN 20
      WHEN 'missing_defect_disclosure' THEN 15
      WHEN 'reused_photo_within_listing' THEN 10
      ELSE 0 END), 0)
    FROM json_each(risk_reasons_json)));
CREATE INDEX idx_listings_moderation_flags
  ON listings(country_code, status, created_at DESC)
  WHERE moderation_flags_json IS NOT NULL
    AND deleted_at IS NULL;
