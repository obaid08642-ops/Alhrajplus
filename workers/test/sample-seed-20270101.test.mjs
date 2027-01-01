// Labeled sample seed: generator guards + SQL shape + retirement.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import {
  assertTargetAllowed, seedSql, retireSql, FINAL_APPROVAL_PHRASE, SAMPLES,
} from '../scripts/sample_seed.mjs';

test('production seed refused without explicit final approval', () => {
  assert.equal(assertTargetAllowed('local', {}), 'local');
  assert.equal(assertTargetAllowed('staging', {}), 'staging');
  assert.throws(() => assertTargetAllowed('production', {}), /final owner approval/);
  assert.throws(
    () => assertTargetAllowed('production', { SAMPLE_SEED_FINAL_APPROVAL: 'ok' }),
    /final owner approval/);
  assert.equal(
    assertTargetAllowed('production', { SAMPLE_SEED_FINAL_APPROVAL: FINAL_APPROVAL_PHRASE }),
    'production');
});

function fixture() {
  const db = new DatabaseSync(':memory:');
  db.exec(`
    CREATE TABLE users (id TEXT PRIMARY KEY, country_code TEXT, display_name TEXT,
      email TEXT, phone_e164 TEXT, locale TEXT, role TEXT, status TEXT,
      profile_json TEXT, created_at INTEGER, updated_at INTEGER);
    CREATE TABLE categories (id TEXT, country_code TEXT, slug TEXT, is_active INTEGER);
    CREATE TABLE locations (id TEXT, country_code TEXT, level TEXT, is_active INTEGER, sort_order INTEGER);
    CREATE TABLE listings (id TEXT PRIMARY KEY, country_code TEXT, seller_id TEXT,
      category_id TEXT, city_id TEXT, slug TEXT, title TEXT, description TEXT,
      title_norm TEXT, desc_norm TEXT, price_minor INTEGER, currency_code TEXT,
      price_type TEXT, condition TEXT, status TEXT, attrs_json TEXT, is_demo INTEGER,
      published_at INTEGER, expires_at INTEGER, created_at INTEGER, updated_at INTEGER,
      deleted_at INTEGER, version INTEGER DEFAULT 1);
    INSERT INTO locations VALUES ('sa-city-1','SA','adm2',1,1);
  `);
  for (const [cat] of SAMPLES) {
    db.prepare('INSERT INTO categories VALUES (?,?,?,1)').run(`sa-cat-${cat}`, 'SA', cat);
  }
  return db;
}

test('seed SQL: one labeled seller, no phone, all rows is_demo=1, idempotent', () => {
  const db = fixture();
  const sql = seedSql('SA', 1000);
  db.exec(sql);
  db.exec(sql);
  const seller = db.prepare('SELECT * FROM users').all();
  assert.equal(seller.length, 1);
  assert.equal(seller[0].phone_e164, null);
  assert.match(seller[0].display_name, /عيّنة/);
  const rows = db.prepare('SELECT * FROM listings').all();
  assert.equal(rows.length, SAMPLES.length);
  for (const r of rows) {
    assert.equal(r.is_demo, 1);
    assert.match(r.title, /^عيّنة:/);
    assert.match(r.description, /ليست للبيع/);
    assert.equal(r.city_id, 'sa-city-1');
  }
});

test('retire SQL inert before threshold, deletes samples only after', () => {
  const db = fixture();
  db.exec(seedSql('SA', 1000));
  db.exec(retireSql('SA', 2, 2000));
  assert.equal(
    db.prepare('SELECT COUNT(*) n FROM listings WHERE deleted_at IS NULL').get().n,
    SAMPLES.length);
  for (const id of ['real-1', 'real-2']) {
    db.prepare(`INSERT INTO listings (id,country_code,seller_id,category_id,city_id,slug,title,description,title_norm,desc_norm,currency_code,price_type,status,attrs_json,is_demo,published_at,expires_at,created_at,updated_at)
      VALUES (?,'SA','u1','sa-cat-cars','sa-city-1',?,'حقيقي','','حقيقي','','SAR','fixed','active','{}',0,1,9,1,1)`).run(id, id);
  }
  db.exec(retireSql('SA', 2, 3000));
  assert.equal(
    db.prepare('SELECT COUNT(*) n FROM listings WHERE is_demo=1 AND deleted_at IS NULL').get().n, 0);
  assert.equal(
    db.prepare('SELECT COUNT(*) n FROM listings WHERE is_demo=0 AND deleted_at IS NULL').get().n, 2);
});
