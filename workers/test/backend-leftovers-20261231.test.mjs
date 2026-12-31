// Backend leftovers sweep (2026-12-31): guards for residue that must
// stay retired — legacy stake pool freeze, no fake empty browse,
// no ISO no-currency code in trade rows, env drift lock.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';

const read = (p) => readFileSync(new URL(p, import.meta.url), 'utf8');

test('0078 freezes legacy community pool writes, keeps audit rows', () => {
  const db = new DatabaseSync(':memory:');
  db.exec(`
    CREATE TABLE coins_community_pool (
      country_code TEXT PRIMARY KEY, burned_total INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
    CREATE TABLE coins_community_pool_ledger (
      id TEXT PRIMARY KEY, country_code TEXT NOT NULL, viewing_id TEXT NOT NULL,
      user_id TEXT NOT NULL, amount INTEGER NOT NULL,
      idempotency_key TEXT NOT NULL UNIQUE, created_at INTEGER NOT NULL);
    INSERT INTO coins_community_pool VALUES ('SA', 5, 1, 1);
  `);
  const migration = read('../migrations/0078_freeze_legacy_community_pool.sql');
  db.exec(migration);
  db.exec(migration); // re-runnable
  assert.throws(
    () => db.exec("INSERT INTO coins_community_pool VALUES ('EG', 1, 1, 1)"),
    /frozen_legacy/);
  assert.throws(
    () => db.exec("UPDATE coins_community_pool SET burned_total = 9"),
    /frozen_legacy/);
  assert.throws(
    () => db.exec(
      "INSERT INTO coins_community_pool_ledger VALUES ('x','SA','v','u',1,'k',1)"),
    /frozen_legacy/);
  // Pre-law audit row is untouched; DELETE (erasure/cleanup) still works.
  assert.equal(
    db.prepare('SELECT burned_total FROM coins_community_pool').get().burned_total, 5);
  db.exec("DELETE FROM coins_community_pool WHERE country_code = 'SA'");
  assert.equal(
    db.prepare('SELECT COUNT(*) AS n FROM coins_community_pool').get().n, 0);
});

test('no stub_no_db fake-empty browse and no XXX currency in trade', () => {
  const srcDir = new URL('../src/', import.meta.url);
  for (const name of readdirSync(srcDir)) {
    if (!/\.(ts|mjs|mts)$/.test(name)) continue;
    const text = readFileSync(new URL(name, srcDir), 'utf8');
    assert.ok(!text.includes('stub_no_db'), `${name} still serves stub_no_db`);
  }
  const trade = read('../src/phase4-trade.ts');
  assert.ok(!trade.includes("'XXX'"), 'phase4-trade still writes XXX currency');
  assert.ok(trade.includes('currencyForCountry(country)'));
});

test('env.ts declared-but-unconsumed set matches the documented audit', () => {
  const envTs = read('../src/env.ts');
  const declared = [...envTs.matchAll(/^ {2}([A-Z][A-Z0-9_]*)\??:/gm)]
    .map((m) => m[1]);
  const srcDir = new URL('../src/', import.meta.url);
  const rest = readdirSync(srcDir)
    .filter((n) => n !== 'env.ts' && /\.(ts|mjs|mts)$/.test(n))
    .map((n) => readFileSync(new URL(n, srcDir), 'utf8'))
    .join('\n');
  const unconsumed = declared.filter((d) => !rest.includes(d)).sort();
  assert.deepEqual(unconsumed, [
    'ADMIN_EMAIL', 'ADMIN_PASSWORD', 'AUTOFILL_USER_MAX_PER_HOUR',
    'BING_WEBMASTER_API_KEY', 'CONTACT_EMAIL',
    'GOOGLE_INDEXING_SERVICE_ACCOUNT_JSON', 'IOS_BUNDLE_ID',
    'KYC_DOC_ENCRYPTION_KEY', 'POSSESSION_OCR_TOKEN',
    'SENTRY_TRACES_SAMPLE_RATE', 'SEO_LANDING_MIN',
    'SEO_LANDING_MIN_SELLERS', 'SUPPORT_EMAIL',
    'YANDEX_WEBMASTER_HOST_ID', 'YANDEX_WEBMASTER_TOKEN',
    'YANDEX_WEBMASTER_USER_ID',
  ]);
  // Every unconsumed name is named in the env.ts audit comment, so
  // nobody plants a secret expecting an effect that does not exist.
  for (const name of unconsumed) {
    assert.ok(envTs.split(name).length > 2, `${name} not in audit comment`);
  }
});

test('0079 refunds page is free/no-payment policy in all countries', () => {
  const db = new DatabaseSync(':memory:');
  db.exec(`
    CREATE TABLE countries (code TEXT PRIMARY KEY);
    INSERT INTO countries VALUES ('SA'),('AE'),('KW'),('QA'),('BH'),('OM'),('EG');
    CREATE TABLE seo_static_pages (
      country_code TEXT NOT NULL REFERENCES countries(code),
      slug TEXT NOT NULL, title TEXT NOT NULL,
      body TEXT NOT NULL DEFAULT '', updated_at INTEGER NOT NULL,
      PRIMARY KEY (country_code, slug));
    INSERT INTO seo_static_pages VALUES
      ('SA','refunds','old wallet policy','earn by posting',1);
  `);
  const migration = read('../migrations/0079_refunds_free_policy.sql');
  db.exec(migration);
  db.exec(migration);
  const rows = db.prepare(
    "SELECT country_code,title,body FROM seo_static_pages WHERE slug='refunds' ORDER BY country_code",
  ).all();
  assert.equal(rows.length, 7);
  for (const row of rows) {
    assert.equal(row.title, 'سياسة المجانية وعدم الدفع');
    assert.ok(row.body.includes('كل الميزات مجانية'));
    assert.ok(!row.body.includes('محفظة'));
    assert.ok(!row.body.includes('earn by posting'));
  }
  const backend = read('../../backend/server.py');
  assert.ok(!backend.includes('Refunds and Coins Policy'));
  assert.ok(!backend.includes('welcome reward on account verification'));
});
