-- AI moderation store (2026-12-27): backend ai_moderation_*
-- (server.py ai_moderate_listing) had no D1 columns, so the
-- ai_moderation_flagged admin notification had no workers
-- source. NULL score = never classified (no provider key /
-- provider error / pre-0045 row), never a fabricated clean 0.
-- Admin-only: never selected into public/owner listing
-- views (backend strips ai_moderation_* from public shapes).
-- Apply 0045 before/with the deploy that ships the writer,
-- same law as 0042/0044: the writer fails closed (no write,
-- no flag, no ping) while the columns are absent.
-- Direct classifieds only.
ALTER TABLE listings ADD COLUMN ai_moderation_score REAL
  CHECK (ai_moderation_score IS NULL OR
         (ai_moderation_score >= 0 AND ai_moderation_score <= 1));
ALTER TABLE listings ADD COLUMN ai_moderation_categories_json TEXT
  CHECK (ai_moderation_categories_json IS NULL OR
         json_valid(ai_moderation_categories_json));
ALTER TABLE listings ADD COLUMN ai_moderation_reason TEXT;
ALTER TABLE listings ADD COLUMN ai_moderation_at INTEGER;
CREATE INDEX idx_listings_ai_moderation
  ON listings(country_code, ai_moderation_score DESC)
  WHERE ai_moderation_score IS NOT NULL
    AND deleted_at IS NULL;
