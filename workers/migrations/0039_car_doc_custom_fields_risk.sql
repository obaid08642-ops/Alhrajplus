-- Car-document reminders + saved-search custom_fields + observed
-- risk signals (2026-12-25): backend alert_dispatch
-- sweep_car_document_reminders stamps document_reminders_sent on
-- the car record, SavedSearchIn.custom_fields is stored and
-- matched by saved_search_matches, and trust_core.compute_risk
-- consumes observed signals. None had a D1 store. Existing rows:
-- custom_fields/reminders default '{}' (nothing was ever stored,
-- so empty is the true state, not a fabrication);
-- risk_signals_json stays NULL (never computed for those rows,
-- null = not observed). Signals only: no risk score/level is
-- stored or derived -- duplicate_photo/new_account/defect/
-- reused-photo signals are not observed in workers, so a score
-- would be fabricated. Direct classifieds only.
ALTER TABLE saved_searches ADD COLUMN custom_fields_json TEXT
  NOT NULL DEFAULT '{}' CHECK (json_valid(custom_fields_json));
ALTER TABLE user_cars ADD COLUMN document_reminders_sent_json TEXT
  NOT NULL DEFAULT '{}'
  CHECK (json_valid(document_reminders_sent_json));
ALTER TABLE listings ADD COLUMN risk_signals_json TEXT
  CHECK (risk_signals_json IS NULL OR json_valid(risk_signals_json));
CREATE INDEX idx_user_cars_doc_registration
  ON user_cars(json_extract(documents_json,
                            '$.registration.expiry'));
CREATE INDEX idx_user_cars_doc_inspection
  ON user_cars(json_extract(documents_json, '$.inspection.expiry'));
CREATE INDEX idx_user_cars_doc_insurance
  ON user_cars(json_extract(documents_json, '$.insurance.expiry'));
