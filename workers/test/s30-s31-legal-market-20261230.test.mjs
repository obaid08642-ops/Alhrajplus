// S30+S31 (2026-12-30): regulated-category honest blocking,
// terms/privacy honesty guards, market counts excluding demo/seed,
// liquidity gate, safe real-listing import, seed never active/real.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { regulatedGateDecision } from '../src/regulated-gate.mjs';
import { regulatedGateError } from '../src/listings-routes.ts';
import {
  marketReport, evaluateLiquidity, PROPOSED_THRESHOLDS,
} from '../tools/s31/market-liquidity.mjs';
import {
  validateImportRows, importSql,
} from '../tools/s31/import-real-listings.mjs';

test('SA real estate blocked by default, even with declared licence', () => {
  const d = regulatedGateDecision({ country: 'SA',
    categorySlug: 'apartments', parentSlug: 'realestate',
    attrs: { fal_license_number: '123456' }, env: {} });
  assert.equal(d.blocked, true);
  assert.equal(d.code, 'regulated_category_blocked');
  assert.deepEqual(d.missing, ['rega_platform_compliance']);
  assert.equal(d.licence_declared, true);
});

test('SA real estate: compliance flag alone still needs licence', () => {
  const env = { SA_REAL_ESTATE_REGA_COMPLIANT: 'true' };
  const noLicence = regulatedGateDecision({ country: 'SA',
    categorySlug: 'realestate', attrs: {}, env });
  assert.equal(noLicence.blocked, true);
  assert.equal(noLicence.code, 'regulated_licence_missing');
  const ok = regulatedGateDecision({ country: 'SA',
    categorySlug: 'realestate',
    attrs: { ad_license_number: 'AD-9' }, env });
  assert.equal(ok.blocked, false);
  // Any non-'true' flag value stays blocked (fail closed).
  assert.equal(regulatedGateDecision({ country: 'SA',
    categorySlug: 'realestate', attrs: { ad_license_number: 'x9y' },
    env: { SA_REAL_ESTATE_REGA_COMPLIANT: '1' } }).blocked, true);
});

test('non-SA real estate and ordinary categories are not gated', () => {
  assert.equal(regulatedGateDecision({ country: 'EG',
    categorySlug: 'realestate', attrs: {}, env: {} }).blocked, false);
  assert.equal(regulatedGateDecision({ country: 'SA',
    categorySlug: 'cars', attrs: {}, env: {} }).regulated, false);
});

test('extra regulated slugs blocked until per-slug compliance', () => {
  const env = { REGULATED_CATEGORY_SLUGS: 'jobs, services' };
  assert.equal(regulatedGateDecision({ country: 'EG',
    categorySlug: 'jobs', attrs: {}, env }).blocked, true);
  assert.equal(regulatedGateDecision({ country: 'EG',
    categorySlug: 'jobs', attrs: {},
    env: { ...env, REGULATED_CATEGORY_COMPLIANCE_JOBS: 'true' },
  }).blocked, false);
});

function d1Shim(db) {
  return { prepare(sql) {
    const stmt = db.prepare(sql);
    const wrap = (values) => ({
      bind: (...more) => wrap([...values, ...more]),
      async first() {
        const row = stmt.get(...values);
        return row ? { ...row } : null;
      },
    });
    return wrap([]);
  } };
}

test('regulatedGateError resolves parent slug and fails closed', async () => {
  const db = new DatabaseSync(':memory:');
  db.exec(`CREATE TABLE categories (id TEXT, country_code TEXT,
    parent_id TEXT, slug TEXT);
    INSERT INTO categories VALUES
      ('re','SA',NULL,'realestate'),
      ('apt','SA','re','apartments'),
      ('car','SA',NULL,'cars');`);
  const blocked = await regulatedGateError({}, d1Shim(db), 'SA',
    'apt', {});
  assert.equal(blocked.status, 403);
  const body = await blocked.json();
  assert.equal(body.error ?? body.code, 'regulated_category_blocked');
  assert.equal(await regulatedGateError({}, d1Shim(db), 'SA',
    'car', {}), null);
  const missing = await regulatedGateError({}, d1Shim(db), 'SA',
    'nope', {});
  assert.equal(missing.status, 503);
});

function marketDb() {
  const db = new DatabaseSync(':memory:');
  db.exec(`CREATE TABLE users (id TEXT, country_code TEXT,
      email TEXT, status TEXT, deleted_at INTEGER,
      profile_json TEXT);
    CREATE TABLE listings (id TEXT, country_code TEXT,
      seller_id TEXT, category_id TEXT, city_id TEXT, status TEXT,
      deleted_at INTEGER, expires_at INTEGER, is_demo INTEGER);
    CREATE TABLE media_assets (id TEXT, listing_id TEXT, kind TEXT,
      status TEXT, deleted_at INTEGER);`);
  const now = Date.now();
  const u = db.prepare('INSERT INTO users VALUES (?,?,?,?,?,?)');
  u.run('real1', 'EG', 'a@shop.eg', 'active', null, '{}');
  u.run('seed-eg-seller-1', 'EG', 'seed-eg-1@seed.shaary.net',
    'active', null, '{"is_seed":true}');
  const l = db.prepare(
    'INSERT INTO listings VALUES (?,?,?,?,?,?,?,?,?)');
  l.run('l1', 'EG', 'real1', 'cars', 'cairo', 'active', null,
    now + 100000, 0);
  l.run('l2', 'EG', 'real1', 'phones', 'giza', 'active', null,
    null, 0);
  l.run('l3', 'EG', 'seed-eg-seller-1', 'cars', 'cairo', 'active',
    null, null, 1);
  l.run('l4', 'EG', 'real1', 'cars', 'cairo', 'draft', null, null, 0);
  db.prepare('INSERT INTO media_assets VALUES (?,?,?,?,?)')
    .run('m1', 'l1', 'image', 'ready', null);
  return db;
}

test('market counts exclude demo/seed and drafts', () => {
  const report = marketReport(marketDb());
  const eg = report.by_country.EG;
  assert.equal(eg.real_sellers, 1);
  assert.equal(eg.real_listings, 2);
  assert.equal(eg.listings_with_photos, 1);
  assert.equal(eg.photo_coverage, 0.5);
  assert.equal(eg.cities, 2);
  assert.equal(eg.demo_or_seed_listings_excluded, 1);
  assert.equal(report.demo_column_present, true);
});

test('liquidity: unagreed thresholds block even a liquid market', () => {
  const liquid = { by_country: {
    EG: { real_sellers: 99, real_listings: 999, cities: 9,
      categories: 9, photo_coverage: 1 },
    SA: { real_sellers: 99, real_listings: 999, cities: 9,
      categories: 9, photo_coverage: 1 } } };
  const blocked = evaluateLiquidity(
    liquid, PROPOSED_THRESHOLDS, false);
  assert.equal(blocked.verdict, 'BLOCKED_OWNER_THRESHOLD');
  assert.equal(blocked.marketing_spend_allowed, false);
  assert.equal(evaluateLiquidity(
    liquid, PROPOSED_THRESHOLDS, true).verdict, 'PASS');
  const empty = evaluateLiquidity(
    { by_country: {} }, PROPOSED_THRESHOLDS, true);
  assert.equal(empty.verdict, 'FAIL_MARKET_NOT_LIQUID');
  assert.equal(empty.marketing_spend_allowed, false);
});

const goodRow = { country_code: 'EG',
  seller_email: 'owner@realshop.eg', consent_source: 'signed_form',
  consent_at: '2026-12-30', external_id: 'ext-1',
  category_slug: 'cars', city_slug: 'cairo',
  title: 'سيارة حقيقية للبيع', description: 'وصف',
  price_minor: 50000000,
  photo_urls: ['https://cdn.realshop.eg/car1.jpg'] };

test('import: real row valid, SQL pending_review is_demo=0', () => {
  const { valid, errors } = validateImportRows([goodRow]);
  assert.deepEqual(errors, []);
  const sql = importSql(valid, 123);
  assert.match(sql, /'pending_review', 0/);
  assert.match(sql, /SELECT id FROM users/);
  assert.doesNotMatch(sql, /INSERT INTO users/);
});

test('import rejects demo, no-consent, placeholder, SA real estate', () => {
  const rows = [
    { ...goodRow, external_id: 'x1', title: 'demo car' },
    { ...goodRow, external_id: 'x2', consent_source: '' },
    { ...goodRow, external_id: 'x3',
      photo_urls: ['https://placehold.co/600x400'] },
    { ...goodRow, external_id: 'x4', country_code: 'SA',
      category_slug: 'realestate' },
    { ...goodRow, external_id: 'x5',
      seller_email: 'seed-1@seed.shaary.net' },
  ];
  const { valid, errors } = validateImportRows(rows);
  assert.equal(valid.length, 0);
  assert.equal(errors.length, 5);
});

test('seed generator never emits active or non-demo listings', () => {
  const src = readFileSync(new URL(
    '../tools/s25/seed-sellers.mjs', import.meta.url), 'utf8');
  assert.match(src, /'draft', 1/);
  assert.doesNotMatch(src, /'active', \$\{now\}/);
});

test('terms/privacy: regulated + badge honesty, no guarantee promise', () => {
  const src = readFileSync(new URL(
    '../../frontend/src/pages/StaticPages.js', import.meta.url),
    'utf8');
  assert.match(src, /الفئات المنظمة والعقار/);
  assert.match(src, /لا تُنشر حالياً/);
  assert.match(src, /ليست تحققاً رسمياً من الهوية/);
  assert.match(src, /جدول الاحتفاظ باختصار/);
  assert.doesNotMatch(src, /نضمن لك|ضمان استرداد|موثّق رسمياً من/);
});
