// Post-741 deep audit (2027-01-01): D1 caps bound parameters at
// 100 per statement, but the SQLite test shim does not -- so a
// whole class of "works in tests, throws on production D1" defects
// survived: full pages (100 ids + country = 101 binds), 200/500-row
// admin/bulk/job/broadcast lists, 5000 descendant location ids and
// 1000 blocked/hidden ids bound into NOT IN (...). These tests pin
// the fixed shapes with a bind-enforcing fake D1 and real SQLite
// for the json_each / recursive-tree SQL.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { chatMediaViews } from '../src/chat-engine.ts';
import { majorToMinor } from '../src/currency.mjs';

const src = (name) =>
  readFileSync(new URL(`../src/${name}`, import.meta.url), 'utf8');

test('chat media: 200 ids stay under the 100-bind cap, none lost', async () => {
  const ids = Array.from({ length: 200 }, (_, i) => `media-${i}`);
  const bindCounts = [];
  const db = {
    prepare(sql) {
      assert.match(sql, /FROM media_assets/);
      return {
        bind(...values) {
          // Production D1 behaviour the old single statement hit.
          if (values.length > 100) {
            throw new Error('too many SQL variables');
          }
          bindCounts.push(values.length);
          // Union of #743 chunking and #744 json_each: either many
          // id binds per chunk, or one JSON bind carrying all ids.
          const chunkIds = sql.includes('json_each')
            ? JSON.parse(values[0])
            : values.slice(0, -1);
          return {
            async all() {
              return {
                results: chunkIds.map((id) => ({
                  id, kind: 'image', scope: 'chat', status: 'ready',
                  mime_type: 'image/jpeg', size_bytes: 10, width: 1,
                  height: 1, duration_ms: null,
                  r2_key: `sa/chat/${id}.jpg`, thumb_r2_key: null,
                })),
              };
            },
          };
        },
      };
    },
  };
  const views = await chatMediaViews(db, 'SA', ids, null, 1_700_000_000_000);
  assert.equal(views.size, 200);
  assert.ok(bindCounts.length >= 1, `queries: ${bindCounts}`);
  assert.ok(bindCounts.every((n) => n <= 100), `binds: ${bindCounts}`);
});

test('currency: exact decimal half-up at the ISO scale', () => {
  // Math.round(1.005 * 100) === 100 in binary float; half-up is 101.
  assert.equal(majorToMinor(1.005, 'SAR'), 101);
  assert.equal(majorToMinor(1.015, 'SAR'), 102);
  assert.equal(majorToMinor(2.675, 'SAR'), 268);
  assert.equal(majorToMinor(1.2345, 'KWD'), 1235);
  assert.equal(majorToMinor(0.0005, 'KWD'), 1);
  assert.equal(majorToMinor(19.99, 'EGP'), 1999);
  assert.equal(majorToMinor(1.234, 'KWD'), 1234);
  assert.equal(majorToMinor(0, 'SAR'), 0);
  assert.equal(majorToMinor(-1, 'SAR'), null);
});

test('json_each id lists match exactly (admin/bulk/broadcast shape)', () => {
  const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE t (id TEXT, country_code TEXT)');
  const ins = db.prepare('INSERT INTO t VALUES (?, ?)');
  for (let i = 0; i < 500; i += 1) ins.run(`id-${i}`, 'SA');
  ins.run('id-0', 'EG');
  const wanted = Array.from({ length: 500 }, (_, i) => `id-${i}`);
  const rows = db.prepare(
    'SELECT id FROM t WHERE country_code = ? ' +
    'AND id IN (SELECT value FROM json_each(?))',
  ).all('SA', JSON.stringify(wanted));
  assert.equal(rows.length, 500);
});

test('multi-location tree: district place matches district_id listings', () => {
  const db = new DatabaseSync(':memory:');
  db.exec(
    'CREATE TABLE locations (id TEXT, parent_id TEXT, ' +
    'country_code TEXT, is_active INTEGER);' +
    'CREATE TABLE listings (id TEXT, city_id TEXT, region_id TEXT, ' +
    'district_id TEXT);',
  );
  const loc = db.prepare('INSERT INTO locations VALUES (?, ?, ?, 1)');
  loc.run('region-1', null, 'SA');
  loc.run('city-1', 'region-1', 'SA');
  loc.run('district-1', 'city-1', 'SA');
  loc.run('district-2', 'city-1', 'SA');
  const lst = db.prepare('INSERT INTO listings VALUES (?, ?, ?, ?)');
  lst.run('in-district-1', 'city-1', 'region-1', 'district-1');
  lst.run('in-district-2', 'city-1', 'region-1', 'district-2');
  const query = (roots) => db.prepare(
    'WITH RECURSIVE loctree(id) AS (' +
    'SELECT id FROM locations WHERE country_code = ? ' +
    'AND is_active = 1 AND id IN (?) ' +
    'UNION ALL SELECT c.id FROM locations c ' +
    'JOIN loctree ON c.parent_id = loctree.id ' +
    'WHERE c.country_code = ? AND c.is_active = 1) ' +
    'SELECT id FROM listings l WHERE ' +
    '(l.city_id IN (SELECT id FROM loctree) ' +
    'OR l.region_id IN (SELECT id FROM loctree) ' +
    'OR l.district_id IN (SELECT id FROM loctree)) ORDER BY id',
  ).all('SA', roots, 'SA').map((r) => r.id);
  // The old city_id-only predicate returned [] for a district.
  assert.deepEqual(query('district-1'), ['in-district-1']);
  assert.deepEqual(query('region-1'),
    ['in-district-1', 'in-district-2']);
});

test('no fixed site binds an unbounded id list any more', () => {
  const groupc = src('groupc-routes.ts');
  assert.ok(!groupc.includes('locIds'),
    'descendant ids must not be bound');
  assert.ok(!groupc.includes('NOT IN (${blockedSellers'),
    'blocked ids must not be bound');
  assert.ok(!groupc.includes('NOT IN (${hiddenIds'),
    'hidden ids must not be bound');
  assert.match(groupc, /WITH RECURSIVE loctree/);
  assert.match(groupc, /NOT EXISTS \(SELECT 1 FROM blocks/);
  for (const [file, pattern] of [
    ['phase5-admin.ts', /json_each/],
    ['phase6-notifications.ts', /json_each/],
    ['s15-engagement.ts', /json_each/],
    ['s20-seller-routes.ts', /json_each/],
  ]) {
    assert.match(src(file), pattern, file);
  }
  // Chunked sites use 90 (or 45 when ids bind twice), never 100
  // with an extra scalar bind on top.
  for (const file of [
    'chat-engine.ts', 'discovery-routes.ts', 'gap-routes.ts',
    'listings-routes.ts', 'engagement-routes.ts', 'jobs-routes.ts',
    'groupc-routes.ts', 'index.ts',
  ]) {
    assert.ok(!/i \+= 100/.test(src(file)),
      `${file} still chunks at 100`);
  }
});
