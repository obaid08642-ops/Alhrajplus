-- Listing risk score (matrix 2026-12-25 watch-2027): backend
-- _risk_storage_fields (trust_core.compute_risk) had no D1
-- store; workers stored only the observed signals (0038/0039)
-- and the exact-hash photo signals (0040). Now that every
-- compute_risk input is genuinely observed on the edit path,
-- the score is derived -- but ONLY from a complete signal
-- set: any required signal unobserved (create has no media
-- attached yet, a partial content-hash set, an unresolvable
-- category, a failed read) leaves all four columns NULL
-- (not derived), never a fabricated clean 0/low. Existing
-- rows stay NULL for the same reason; no backfill is guessed.
-- price_ratio absent is the backend None case (no comparable
-- sample cleared the 8-sample gate), not a missing signal.
-- risk_reasons_json is a JSON array of reason CODES only
-- (weights are never stored or exposed). risk_computed_at is
-- epoch ms like every other workers stamp. Admin-only: never
-- selected into public/owner listing views. Direct
-- classifieds only.
ALTER TABLE listings ADD COLUMN risk_score INTEGER
  CHECK (risk_score IS NULL OR
         (risk_score >= 0 AND risk_score <= 100));
ALTER TABLE listings ADD COLUMN risk_level TEXT
  CHECK (risk_level IS NULL OR
         risk_level IN ('low', 'medium', 'high'));
ALTER TABLE listings ADD COLUMN risk_reasons_json TEXT
  CHECK (risk_reasons_json IS NULL OR
         json_valid(risk_reasons_json));
ALTER TABLE listings ADD COLUMN risk_computed_at INTEGER
  CHECK (risk_computed_at IS NULL OR risk_computed_at > 0);
CREATE INDEX idx_listings_risk_queue
  ON listings(country_code, risk_level, created_at DESC)
  WHERE risk_score IS NOT NULL AND deleted_at IS NULL;
