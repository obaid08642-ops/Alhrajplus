// Old-brand DB cleanup (2027-01-01): production D1 categories kept
// «كل الحراج» for slug='all' in the six Gulf countries (EG said
// «كل الإعلانات») — the guard scanned code, not DB data. Owner law:
// the 'all' classification is «كل الفئات», not «كل الإعلانات».
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';

const read = (p) => readFileSync(new URL(p, import.meta.url), 'utf8');

function fixture() {
  const db = new DatabaseSync(':memory:');
  db.exec(`
    CREATE TABLE categories (id TEXT PRIMARY KEY, country_code TEXT,
      slug TEXT, name_ar TEXT, name_en TEXT, updated_at INTEGER);
    CREATE TABLE seo_static_pages (country_code TEXT, slug TEXT, title TEXT, body TEXT, updated_at INTEGER);
    CREATE TABLE seo_guides (country_code TEXT, slug TEXT, category_key TEXT, title TEXT, body TEXT, updated_at INTEGER);
    CREATE TABLE seo_settings (country_code TEXT, settings_json TEXT, updated_by TEXT, updated_at INTEGER);
    CREATE TABLE admin_controls (country_code TEXT, key TEXT, value_json TEXT, updated_by TEXT, updated_at INTEGER);
    CREATE TABLE notification_templates (id TEXT, country_code TEXT, key TEXT, locale TEXT, category TEXT, title TEXT, body TEXT, active INTEGER, created_by TEXT, created_at INTEGER, updated_at INTEGER);
    CREATE TABLE taxonomy_options (id TEXT, country_code TEXT, set_key TEXT, category_key TEXT, subcategory_key TEXT, field_key TEXT, kind TEXT, parent_value TEXT, value_key TEXT, label_ar TEXT, label_en TEXT, labels_json TEXT, sort_order INTEGER, is_active INTEGER, created_at INTEGER, updated_at INTEGER);
    CREATE TABLE locations (id TEXT, country_code TEXT, name_ar TEXT);
  `);
  for (const cc of ['SA', 'AE', 'KW', 'QA', 'BH', 'OM']) {
    db.prepare('INSERT INTO categories VALUES (?,?,?,?,?,1)')
      .run(`${cc.toLowerCase()}-cat-all`, cc, 'all', 'كل الحراج', 'Everything');
  }
  db.prepare('INSERT INTO categories VALUES (?,?,?,?,?,1)')
    .run('eg-cat-all', 'EG', 'all', 'كل الإعلانات', 'Everything');
  db.prepare('INSERT INTO categories VALUES (?,?,?,?,?,1)')
    .run('sa-cat-cars', 'SA', 'cars', 'السيارات', 'Cars');
  db.prepare('INSERT INTO seo_static_pages VALUES (?,?,?,?,1)')
    .run('SA', 'about', 'عن الحراج بلس', 'تصفح كل الحراج');
  db.prepare('INSERT INTO locations VALUES (?,?,?)')
    .run('eg-loc-1', 'EG', 'الحراجية');
  return db;
}

test('0081 renames all-category to كل الفئات in all seven countries and platform DB text, idempotent', () => {
  const db = fixture();
  const migration = read('../migrations/0081_old_brand_db_cleanup.sql');
  db.exec(migration);
  db.exec(migration); // re-runnable, no double rewrite
  const rows = db.prepare(
    "SELECT country_code, name_ar FROM categories WHERE slug='all' ORDER BY country_code",
  ).all();
  assert.equal(rows.length, 7);
  for (const r of rows) assert.equal(r.name_ar, 'كل الفئات', r.country_code);
  assert.equal(
    db.prepare("SELECT name_ar FROM categories WHERE slug='cars'").get().name_ar,
    'السيارات');
  const ens = db.prepare(
    "SELECT name_en FROM categories WHERE slug='all'").all();
  for (const r of ens) assert.equal(r.name_en, 'All categories');
  const page = db.prepare('SELECT title, body FROM seo_static_pages').get();
  assert.equal(page.title, 'عن شاري');
  assert.equal(page.body, 'تصفح كل الإعلانات');
  // Real Egyptian place name is not the old brand: untouched.
  assert.equal(db.prepare('SELECT name_ar FROM locations').get().name_ar, 'الحراجية');
});
