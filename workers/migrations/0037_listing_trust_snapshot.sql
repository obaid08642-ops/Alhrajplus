-- Listing trust snapshot (matrix 2026-12-25, last 3 detail keys):
-- backend price_percentile_snapshot / identifiers /
-- saved_search_alerts_dispatched_at had no D1 columns or writers.
-- Existing rows: price_percentile_json + identifiers_json stay NULL
-- (no snapshot/record was ever computed or declared -- the detail
-- read answers null / {}, never a fabricated block) and
-- saved_search_alerts_dispatched_at stays NULL (workers never
-- dispatched saved-search alerts before this slice, so null is the
-- honest "not dispatched", not an unknown). Full IMEI/VIN are
-- never stored: identifiers_json holds masked + one-way hash only
-- (trust_core.identifier_record).
ALTER TABLE listings ADD COLUMN price_percentile_json TEXT
  CHECK (price_percentile_json IS NULL
         OR json_valid(price_percentile_json));
ALTER TABLE listings ADD COLUMN identifiers_json TEXT
  CHECK (identifiers_json IS NULL OR json_valid(identifiers_json));
ALTER TABLE listings ADD COLUMN saved_search_alerts_dispatched_at
  INTEGER;
CREATE INDEX idx_saved_searches_alert
  ON saved_searches(country_code, category_id, created_at);
