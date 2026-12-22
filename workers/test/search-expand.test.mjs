// Phase 2 search expansion: Arabic normalization + light stemming golden
// tests, search_synonyms table wiring (per-country, adversarial),
// dialect pairs, FTS5 injection-proofing, and a real SQLite FTS5 match
// against the real migrations (expansion widens inside one country,
// the country predicate is the border).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { normalizeArabic } from '../src/logic.mjs';
import {
  buildSynonymMap,
  defaultSynonymMap,
  expandQueryTerms,
  expandToken,
  expandedFtsQuery,
  loadSynonymMap,
  stemArabicToken,
  stemVariants,
} from '../src/search-expand.mjs';

// --- golden normalization + stemming ---------------------------------------

test('golden: normalization folds alef/taa-marbuta/yaa/diacritics/tatweel', () => {
  assert.equal(normalizeArabic('السَّيَّارَةُ'), 'السياره');
  assert.equal(normalizeArabic('إطارات'), 'اطارات');
  assert.equal(normalizeArabic('موسى'), 'موسي');
  assert.equal(normalizeArabic('سيـــارة'), 'سياره');
  assert.equal(normalizeArabic('أحذية ١٢٣'), 'احذيه 123');
});

test('golden: stem strips ال prefix only with a real stem left', () => {
  assert.equal(stemArabicToken('السيارة'), 'سياره');
  assert.equal(stemArabicToken('الكتاب'), 'كتاب');
  assert.equal(stemArabicToken('الموظفين'), 'موظف');
  assert.equal(stemArabicToken('الله'), 'الله');
  assert.equal(stemArabicToken('الذي'), 'الذي');
  assert.equal(stemArabicToken('الآن'), 'الان');
  assert.equal(stemArabicToken('ألعاب'), 'العاب');
});

test('golden: stem strips ون/ين/ات/ها carefully, root words survive', () => {
  assert.equal(stemArabicToken('موظفون'), 'موظف');
  assert.equal(stemArabicToken('موظفين'), 'موظف');
  assert.equal(stemArabicToken('سائقين'), 'سايق');
  assert.equal(stemArabicToken('سيارات'), 'سيار');
  assert.equal(stemArabicToken('خدمات'), 'خدم');
  assert.equal(stemArabicToken('كتابها'), 'كتاب');
  assert.equal(stemArabicToken('سيارتها'), 'سياره');
  assert.equal(stemArabicToken('مدرستها'), 'مدرسه');
  // Suffix is part of the root / stem too short: no stripping.
  assert.equal(stemArabicToken('قانون'), 'قانون');
  assert.equal(stemArabicToken('تلفون'), 'تلفون');
  assert.equal(stemArabicToken('حسين'), 'حسين');
  assert.equal(stemArabicToken('بنات'), 'بنات');
  assert.equal(stemArabicToken('عين'), 'عين');
  assert.equal(stemArabicToken('فيها'), 'فيها');
  assert.equal(stemArabicToken('بنتها'), 'بنت');
});

test('golden: stem variants bridge ات-plural to ة-singular', () => {
  assert.deepEqual(stemVariants('سيارات'), ['سيارات', 'سيار', 'سياره']);
  assert.deepEqual(stemVariants('السيارات'), ['السيارات', 'سيار', 'سياره']);
  assert.deepEqual(stemVariants('وظيفة'), ['وظيفه']);
  assert.deepEqual(stemVariants('iphone'), ['iphone']);
  assert.deepEqual(stemVariants(''), []);
});

// --- dialect synonyms -------------------------------------------------------

test('dialect: سياكل/دراجة and دباب/موتوسيكل expand both ways', () => {
  assert.ok(expandToken('سياكل', { country: 'SA' }).includes('دراجه هواييه'));
  assert.ok(expandToken('دراجة', { country: 'SA' }).length >= 1);
  assert.ok(expandToken('دباب', { country: 'EG' }).includes('موتوسيكل'));
  assert.ok(expandToken('موتوسيكل', { country: 'SA' }).includes('دباب'));
  // Definite article still hits the synonym row via the stem key.
  assert.ok(expandToken('السياكل', { country: 'SA' }).includes('دراجه هواييه'));
  assert.ok(expandToken('الدباب', { country: 'EG' }).includes('موتوسيكل'));
});

test('dialect synonyms are per-country; unknown country fails narrow', () => {
  assert.ok(expandToken('عربية', { country: 'EG' }).includes('سياره'));
  assert.ok(!expandToken('عربية', { country: 'SA' }).includes('سياره'));
  assert.ok(expandToken('وانيت', { country: 'SA' }).includes('بيك اب'));
  assert.ok(!expandToken('وانيت', { country: 'EG' }).includes('بيك اب'));
  // Unsupported country: stemming only, zero synonym widening.
  assert.deepEqual(expandToken('دباب', { country: 'XX' }), ['دباب']);
  assert.deepEqual(defaultSynonymMap('XX').size, 0);
});

// --- search_synonyms table wiring ------------------------------------------

test('buildSynonymMap drops foreign rows, is symmetric, stem-keyed', () => {
  const rows = [
    { country_code: 'EG', term_norm: 'عربيه', expansion_norm: 'سياره' },
    { country_code: 'SA', term_norm: 'موتر', expansion_norm: 'سياره' },
    { country_code: 'EG', term_norm: 'سياكل', expansion_norm: 'دراجه هواييه' },
    { country_code: 'EG', term_norm: '', expansion_norm: 'x' },
    { country_code: 'EG', term_norm: 'نفس', expansion_norm: 'نفس' },
    null, 'garbage', {},
  ];
  const eg = buildSynonymMap(rows, 'EG');
  assert.ok(expandToken('عربية', { synonyms: eg }).includes('سياره'));
  assert.ok(expandToken('سيارة', { synonyms: eg }).includes('عربيه'));
  assert.ok(!expandToken('موتر', { synonyms: eg }).includes('سياره'));
  assert.ok(expandToken('السياكل', { synonyms: eg }).includes('دراجه هواييه'));
  const sa = buildSynonymMap(rows, 'SA');
  assert.ok(expandToken('موتر', { synonyms: sa }).includes('سياره'));
  assert.ok(!expandToken('عربية', { synonyms: sa }).includes('سياره'));
  assert.equal(buildSynonymMap(rows, 'XX').size, 0);
  assert.equal(buildSynonymMap('nope', 'EG').size, 0);
});

function d1Shim(db) {
  return {
    prepare(sql) {
      const stmt = db.prepare(sql);
      const wrap = (values) => ({
        bind: (...more) => wrap([...values, ...more]),
        async all() {
          return { results: stmt.all(...values.map((v) => v ?? null)).map((r) => ({ ...r })) };
        },
        async first() {
          const row = stmt.get(...values.map((v) => v ?? null));
          return row ? { ...row } : null;
        },
        async run() {
          const info = stmt.run(...values.map((v) => v ?? null));
          return { meta: { changes: Number(info.changes) } };
        },
      });
      return wrap([]);
    },
  };
}

function makeDb(withSynonymsTable = true) {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  const files = ['0001_core.sql', '0002_country_isolation.sql',
    '0004_phase2_listings.sql'];
  if (withSynonymsTable) files.push('0006_phase2_discovery.sql', '0026_locations_completeness.sql');
  for (const file of files) {
    db.exec(readFileSync(new URL(`../migrations/${file}`, import.meta.url), 'utf8'));
  }
  const now = Date.now();
  const ins = (sql, ...v) => db.prepare(sql).run(...v);
  ins("INSERT OR IGNORE INTO countries VALUES ('EG','مصر','Egypt','EGP','+20',1,1,?,?)", now, now);
  ins("INSERT OR IGNORE INTO countries VALUES ('SA','السعودية','Saudi Arabia','SAR','+966',1,0,?,?)", now, now);
  return db;
}

test('loadSynonymMap reads only the requested country rows from D1', async () => {
  const db = makeDb();
  const ins = (sql, ...v) => db.prepare(sql).run(...v);
  ins("INSERT INTO search_synonyms VALUES ('EG','عربيه','سياره','taxonomy')");
  ins("INSERT INTO search_synonyms VALUES ('SA','موتر','سياره','taxonomy')");
  ins("INSERT INTO search_synonyms VALUES ('EG','توكتوك','دراجه ناريه','taxonomy')");
  const eg = await loadSynonymMap(d1Shim(db), 'EG');
  assert.ok(expandToken('توكتوك', { synonyms: eg }).includes('دراجه ناريه'));
  assert.ok(!expandToken('موتر', { synonyms: eg }).includes('سياره'));
  // Built-in defaults still merged underneath the table rows.
  assert.ok(expandToken('دباب', { synonyms: eg }).includes('موتوسيكل'));
  const sa = await loadSynonymMap(d1Shim(db), 'SA');
  assert.ok(!expandToken('توكتوك', { synonyms: sa }).includes('دراجه ناريه'));
  const noDefaults = await loadSynonymMap(d1Shim(db), 'EG', { includeDefaults: false });
  assert.ok(!expandToken('دباب', { synonyms: noDefaults }).includes('موتوسيكل'));
});

test('loadSynonymMap degrades to defaults when table not yet migrated', async () => {
  const db = makeDb(false);
  const map = await loadSynonymMap(d1Shim(db), 'SA');
  assert.ok(expandToken('سياكل', { synonyms: map }).includes('دراجه هواييه'));
  assert.equal((await loadSynonymMap(null, 'XX')).size, 0);
});

// --- FTS5 safety -------------------------------------------------------------

test('FTS query quotes everything: operators/columns cannot inject', () => {
  const q = expandedFtsQuery('دباب" OR country_code:SA NEAR(', { country: 'EG' });
  assert.ok(!q.includes('country_code:'));
  assert.ok(!/(^|\s)NEAR\(/.test(q.replace(/"[^"]*"/g, '')));
  assert.match(q, /"دباب"/);
  assert.equal(expandedFtsQuery('!!!', { country: 'EG' }), null);
  assert.equal(expandedFtsQuery('', { country: 'EG' }), null);
  assert.equal(expandedFtsQuery(null, { country: 'EG' }), null);
});

test('poisoned synonym row cannot inject FTS operators', () => {
  const map = buildSynonymMap([
    { country_code: 'EG', term_norm: 'دباب', expansion_norm: '" OR country_code:SA' },
    { country_code: 'EG', term_norm: 'دباب', expansion_norm: 'x" NEAR(y' },
  ], 'EG');
  const q = expandedFtsQuery('دباب', { synonyms: map });
  assert.ok(!q.includes('country_code:'));
  // Every OR in the output is our own group joiner between quoted terms.
  assert.match(q, /^\("[^"]*"( OR "[^"]*"\*?)+\)$/);
});

test('expanded FTS: stem prefix recalls plural/definite, AND across tokens', () => {
  const q = expandedFtsQuery('الموظفين مطلوب', { country: 'EG' });
  assert.match(q, /"موظف"\*/);
  assert.match(q, /"الموظفين"/);
  assert.ok(q.includes(' AND '));
  const suggest = expandedFtsQuery('سياك', { country: 'SA', prefixLast: true });
  assert.match(suggest, /"سياك"\*/);
  const terms = expandQueryTerms('دباب جديد', { country: 'EG' });
  assert.equal(terms.length, 2);
  assert.ok(terms[0].alternatives.includes('موتوسيكل'));
});

// --- real FTS5 + country isolation ------------------------------------------

test('real FTS5: expansion matches inside country, never across border', async () => {
  const db = makeDb();
  const now = Date.now();
  const ins = (sql, ...v) => db.prepare(sql).run(...v);
  for (const [id, cc, slug] of [['cat-eg', 'EG', 'bicycles'], ['cat-sa', 'SA', 'bicycles']]) {
    ins('INSERT INTO categories (id,country_code,slug,name_ar,created_at,updated_at) VALUES (?,?,?, ?,?,?)',
      id, cc, slug, 'دراجات', now, now);
  }
  for (const [id, cc, slug] of [['city-cairo', 'EG', 'cairo'], ['city-riyadh', 'SA', 'riyadh']]) {
    ins("INSERT INTO locations (id,country_code,parent_id,level,slug,name_ar,created_at,updated_at) VALUES (?,?,NULL,'adm1',?,?,?,?)",
      `region-${id}`, cc, `region-${id}`, `region-${id}`, now, now);
    ins("INSERT INTO locations (id,country_code,parent_id,level,slug,name_ar,created_at,updated_at) VALUES (?,?,?,'adm2',?,?,?,?)",
      id, cc, `region-${id}`, slug, 'مدينة', now, now);
  }
  for (const [id, cc] of [['u-eg', 'EG'], ['u-sa', 'SA']]) {
    ins('INSERT INTO users (id,country_code,display_name,created_at,updated_at) VALUES (?,?,?,?,?)',
      id, cc, 'بائع', now, now);
  }
  const listing = (id, cc, seller, cat, city, title) => ins(
    'INSERT INTO listings (id,country_code,seller_id,category_id,city_id,title,' +
    'description,title_norm,desc_norm,currency_code,status,created_at,updated_at) ' +
    'VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)',
    id, cc, seller, cat, city, title, '', normalizeArabic(title), '',
    cc === 'EG' ? 'EGP' : 'SAR', 'active', now, now);
  listing('l-eg-bike', 'EG', 'u-eg', 'cat-eg', 'city-cairo', 'دراجة هوائية ممتازة');
  listing('l-sa-bike', 'SA', 'u-sa', 'cat-sa', 'city-riyadh', 'دراجة هوائية ممتازة');
  listing('l-eg-job', 'EG', 'u-eg', 'cat-eg', 'city-cairo', 'مطلوب موظف مبيعات');
  ins("INSERT INTO search_synonyms VALUES ('EG','عجله','دراجه هواييه','taxonomy')");

  const search = async (query, country) => {
    const synonyms = await loadSynonymMap(d1Shim(db), country);
    const match = expandedFtsQuery(query, { country, synonyms });
    return db.prepare(
      'SELECT l.id FROM listings l JOIN listings_fts f ON f.listing_id = l.id ' +
      "WHERE l.country_code = ? AND l.status = 'active' AND listings_fts MATCH ?",
    ).all(country, match).map((r) => r.id);
  };

  // Gulf word finds the Egyptian bicycle listing in EG only.
  assert.deepEqual(await search('سياكل', 'EG'), ['l-eg-bike']);
  assert.deepEqual(await search('سياكل', 'SA'), ['l-sa-bike']);
  // DB-seeded EG synonym row loads and matches in EG.
  assert.deepEqual(await search('عجلة', 'EG'), ['l-eg-bike']);
  // Plural definite query recalls singular listing via stem prefix.
  assert.deepEqual(await search('الموظفين', 'EG'), ['l-eg-job']);
  assert.deepEqual(await search('الموظفين', 'SA'), []);
});
