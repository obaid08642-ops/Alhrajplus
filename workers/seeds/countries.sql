-- Shaary supported countries seed (S05). Idempotent: safe to re-run.
-- Source of truth for values: backend/seed_data.py COUNTRIES.
-- Apply after migrations, before category/location seed packs (FK target).
INSERT INTO countries (code, name_ar, name_en, currency_code, phone_code,
  is_active, sort_order, created_at, updated_at) VALUES
  ('SA', 'السعودية', 'Saudi Arabia', 'SAR', '+966', 1, 0, 0, 0),
  ('AE', 'الإمارات', 'UAE', 'AED', '+971', 1, 1, 0, 0),
  ('KW', 'الكويت', 'Kuwait', 'KWD', '+965', 1, 2, 0, 0),
  ('QA', 'قطر', 'Qatar', 'QAR', '+974', 1, 3, 0, 0),
  ('BH', 'البحرين', 'Bahrain', 'BHD', '+973', 1, 4, 0, 0),
  ('OM', 'عُمان', 'Oman', 'OMR', '+968', 1, 5, 0, 0),
  ('EG', 'مصر', 'Egypt', 'EGP', '+20', 1, 6, 0, 0)
ON CONFLICT(code) DO UPDATE SET
  name_ar = excluded.name_ar,
  name_en = excluded.name_en,
  currency_code = excluded.currency_code,
  phone_code = excluded.phone_code,
  is_active = excluded.is_active,
  sort_order = excluded.sort_order;
