-- 0081: old-brand cleanup in DB-stored platform text.
--
-- Root cause found live 2027-01-01: production D1 categories still
-- carried the pre-rename «كل الحراج» for slug='all' in the six Gulf
-- countries (SA/AE/KW/QA/BH/OM; EG said «كل الإعلانات»). Owner law:
-- the 'all' classification is «كل الفئات» (All categories) -- not
-- «كل الإعلانات», which stays only in running text (e.g. browse-all
-- sentences in SEO/config text below). The old-brand guard
-- scanned code only, never DB-stored reference data, so it stayed
-- green while users saw the old name. This migration rewrites the
-- platform-owned reference/config text in place. It deliberately
-- does NOT touch user content (listings/messages) or real place
-- names in locations (e.g. الحراجية in Egypt), and it does not
-- rename the real competitor in comparison data (code-side,
-- documented in docs/OLD-BRAND-REMOVAL-AR.md).
--
-- Idempotent: every statement only matches rows still containing
-- the old phrases, so re-running changes nothing.

-- Categories (main + subcategories share this table): the exact
-- live defect first, then any other old-brand category label.
UPDATE categories
SET name_ar = 'كل الفئات', name_en = 'All categories',
    updated_at = updated_at
WHERE slug = 'all'
  AND (name_ar LIKE '%حراج%' OR name_ar = 'كل الإعلانات'
       OR name_en = 'Everything');

UPDATE categories
SET name_ar = replace(replace(name_ar, 'الحراج بلس', 'شاري'), 'كل الحراج', 'كل الفئات')
WHERE name_ar LIKE '%الحراج بلس%' OR name_ar LIKE '%كل الحراج%';

UPDATE categories
SET name_en = replace(replace(name_en, 'Haraj Plus', 'Shaary'), 'Alhraj Plus', 'Shaary')
WHERE name_en LIKE '%Haraj Plus%' OR name_en LIKE '%Alhraj Plus%';

-- Platform-owned SEO/config/template text seeded into D1.
UPDATE seo_static_pages
SET title = replace(replace(title, 'الحراج بلس', 'شاري'), 'كل الحراج', 'كل الإعلانات'),
    body  = replace(replace(body,  'الحراج بلس', 'شاري'), 'كل الحراج', 'كل الإعلانات')
WHERE title LIKE '%الحراج بلس%' OR title LIKE '%كل الحراج%'
   OR body  LIKE '%الحراج بلس%' OR body  LIKE '%كل الحراج%';

UPDATE seo_guides
SET title = replace(replace(title, 'الحراج بلس', 'شاري'), 'كل الحراج', 'كل الإعلانات'),
    body  = replace(replace(body,  'الحراج بلس', 'شاري'), 'كل الحراج', 'كل الإعلانات')
WHERE title LIKE '%الحراج بلس%' OR title LIKE '%كل الحراج%'
   OR body  LIKE '%الحراج بلس%' OR body  LIKE '%كل الحراج%';

UPDATE seo_settings
SET settings_json = replace(replace(settings_json, 'الحراج بلس', 'شاري'), 'كل الحراج', 'كل الإعلانات')
WHERE settings_json LIKE '%الحراج بلس%' OR settings_json LIKE '%كل الحراج%';

UPDATE admin_controls
SET value_json = replace(replace(value_json, 'الحراج بلس', 'شاري'), 'كل الحراج', 'كل الإعلانات')
WHERE value_json LIKE '%الحراج بلس%' OR value_json LIKE '%كل الحراج%';

UPDATE notification_templates
SET title = replace(replace(title, 'الحراج بلس', 'شاري'), 'كل الحراج', 'كل الإعلانات'),
    body  = replace(replace(body,  'الحراج بلس', 'شاري'), 'كل الحراج', 'كل الإعلانات')
WHERE title LIKE '%الحراج بلس%' OR title LIKE '%كل الحراج%'
   OR body  LIKE '%الحراج بلس%' OR body  LIKE '%كل الحراج%';

UPDATE taxonomy_options
SET label_ar = replace(replace(label_ar, 'الحراج بلس', 'شاري'), 'كل الحراج', 'كل الفئات')
WHERE label_ar LIKE '%الحراج بلس%' OR label_ar LIKE '%كل الحراج%';
