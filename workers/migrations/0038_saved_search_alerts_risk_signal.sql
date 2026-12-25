-- Saved-search opt-out + duplicate-identifier signal (2026-12-25):
-- backend saved_searches.alerts_enabled (SavedSearchIn default True,
-- dispatch query alerts_enabled != False, legacy missing = on) and
-- trust_core duplicate_identifier_other_seller had no D1 store.
-- Existing saved searches default alerts_enabled = 1, exactly the
-- behaviour the 1857 dispatch already applied to every row.
-- duplicate_identifier_other_seller stays NULL on existing rows:
-- the signal was never computed for them, so null = not observed,
-- never a fabricated 0. Signal only: no risk score is stored or
-- derived from this one signal (backend weight 50 lives in the
-- full compute_risk, which workers does not port here). Full
-- IMEI/VIN are never stored; only the 0037 hash is compared.
ALTER TABLE saved_searches ADD COLUMN alerts_enabled INTEGER
  NOT NULL DEFAULT 1 CHECK (alerts_enabled IN (0, 1));
ALTER TABLE listings ADD COLUMN duplicate_identifier_other_seller
  INTEGER CHECK (duplicate_identifier_other_seller IS NULL
                 OR duplicate_identifier_other_seller IN (0, 1));
CREATE INDEX idx_saved_searches_alert_enabled
  ON saved_searches(country_code, alerts_enabled, category_id,
                    created_at);
CREATE INDEX idx_listings_saved_search_sweep
  ON listings(status, saved_search_alerts_dispatched_at, created_at);
CREATE INDEX idx_listings_imei_hash
  ON listings(country_code,
              json_extract(identifiers_json, '$.imei.hash'));
CREATE INDEX idx_listings_vin_hash
  ON listings(country_code,
              json_extract(identifiers_json, '$.vin.hash'));
