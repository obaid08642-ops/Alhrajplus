// Scale foundation 2026-12-23: migration 0031 boost_rank (trigger-
// derived, index-served browse ordering) + s-maxage public headers so
// shared caches / pollers are served at the edge, not by D1/origin.
// Honest scope: hundreds of thousands of concurrent readers need this
// CDN/Workers-cache layer in front; no single origin/VPS serves that.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { publicCacheHeaders } from '../src/listings-routes.ts';

const migration = readFileSync(
  new URL('../migrations/0031_boost_rank_scale.sql', import.meta.url), 'utf8');

function makeDb() {
  const db = new DatabaseSync(':memory:');
  db.exec(`CREATE TABLE listings (
    id TEXT PRIMARY KEY, country_code TEXT NOT NULL, category_id TEXT,
    city_id TEXT, status TEXT NOT NULL DEFAULT 'active',
    deleted_at INTEGER, boosted_until INTEGER,
    sort_at INTEGER NOT NULL DEFAULT 0);`);
  db.exec(migration);
  return db;
}
const rank = (db, id) =>
  db.prepare('SELECT boost_rank FROM listings WHERE id = ?').get(id).boost_rank;

test('boost_rank: trigger derives rank from boosted_until on insert/update', () => {
  const db = makeDb();
  const now = Date.now();
  db.prepare('INSERT INTO listings (id, country_code, boosted_until, sort_at) VALUES (?, ?, ?, ?)')
    .run('boosted', 'EG', now + 3600_000, 1);
  db.prepare('INSERT INTO listings (id, country_code, boosted_until, sort_at) VALUES (?, ?, ?, ?)')
    .run('plain', 'EG', null, 999);
  db.prepare('INSERT INTO listings (id, country_code, boosted_until, sort_at) VALUES (?, ?, ?, ?)')
    .run('elapsed', 'EG', now - 1000, 500);
  assert.equal(rank(db, 'boosted'), 1);
  assert.equal(rank(db, 'plain'), 0);
  assert.equal(rank(db, 'elapsed'), 0);
  // Writer only ever sets boosted_until; rank follows both ways.
  db.prepare('UPDATE listings SET boosted_until = ? WHERE id = ?').run(now + 60_000, 'plain');
  assert.equal(rank(db, 'plain'), 1);
  db.prepare('UPDATE listings SET boosted_until = NULL WHERE id = ?').run('plain');
  assert.equal(rank(db, 'plain'), 0);
  // Unrelated writes do not disturb rank.
  db.prepare('UPDATE listings SET sort_at = 1000 WHERE id = ?').run('boosted');
  assert.equal(rank(db, 'boosted'), 1);
});

test('boost_rank: browse ordering is index-served, boosted first', () => {
  const db = makeDb();
  const now = Date.now();
  const ins = db.prepare(
    'INSERT INTO listings (id, country_code, boosted_until, sort_at) VALUES (?, ?, ?, ?)');
  for (let i = 0; i < 200; i += 1) ins.run(`eg-${i}`, 'EG', null, i);
  ins.run('eg-boosted-old', 'EG', now + 3600_000, 0);
  ins.run('sa-boosted', 'SA', now + 3600_000, 10_000);
  const rows = db.prepare(
    `SELECT id FROM listings
      WHERE country_code = 'EG' AND status = 'active' AND deleted_at IS NULL
      ORDER BY boost_rank DESC, sort_at DESC, id DESC LIMIT 3`).all();
  assert.deepEqual(rows.map((r) => r.id), ['eg-boosted-old', 'eg-199', 'eg-198']);
  const plan = db.prepare(
    `EXPLAIN QUERY PLAN SELECT id FROM listings
      WHERE country_code = 'EG' AND status = 'active' AND deleted_at IS NULL
      ORDER BY boost_rank DESC, sort_at DESC, id DESC LIMIT 20`).all()
    .map((r) => r.detail).join(' ');
  assert.match(plan, /idx_listings_public_boost_sort/);
  assert.doesNotMatch(plan, /TEMP B-TREE/i);
});

test('boost_rank: cron sweep statement clears elapsed boosts only', () => {
  const db = makeDb();
  const now = Date.now();
  const ins = db.prepare(
    'INSERT INTO listings (id, country_code, boosted_until, sort_at) VALUES (?, ?, ?, ?)');
  ins.run('live', 'EG', now + 3600_000, 1);
  ins.run('stale', 'EG', now + 1000, 2);
  // Simulate time passing past 'stale' without any write, then sweep
  // with the exact statement shape workers/src/index.ts runs.
  db.prepare(
    `UPDATE listings SET boost_rank = 0 WHERE id IN
       (SELECT id FROM listings
         WHERE boost_rank = 1 AND (boosted_until IS NULL OR boosted_until <= ?)
         LIMIT 500)`).run(now + 2000);
  assert.equal(rank(db, 'live'), 1);
  assert.equal(rank(db, 'stale'), 0);
});

test('public cache headers carry s-maxage for shared caches/pollers', () => {
  const pub = publicCacheHeaders('EG', true);
  assert.equal(pub['cache-control'],
    'public, max-age=60, s-maxage=60, stale-while-revalidate=300, stale-if-error=3600');
  // Implicit country stays private: shared cache must never cross countries.
  assert.match(publicCacheHeaders('EG', false)['cache-control'], /^private/);
  assert.match(publicCacheHeaders('junk', true)['cache-control'], /^private/);
});
