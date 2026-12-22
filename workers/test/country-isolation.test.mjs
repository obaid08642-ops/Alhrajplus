// Total country isolation gate tests (owner order 2026-12-21 ~15:28).
// Any cross-country leak fails the phase gate: EG-chosen users must never
// see SA listings (and vice versa) in logic, router responses, scoped keys,
// DB routing, or the D1 schema itself (migrations applied to real SQLite).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import {
  SUPPORTED_COUNTRIES,
  isSupportedCountry,
  resolveCountry,
  scopedKey,
  browseCacheKey,
  snapshotKey,
  mediaKey,
  doName,
  dbBindingName,
  dbForCountry,
  filterCountryRows,
} from '../src/logic.mjs';
import { handleRequest } from '../src/index.ts';

const req = (path, init) => new Request(`https://api.invalid${path}`, init);

test('allowlist matches production countries; anything else unsupported', () => {
  assert.deepEqual([...SUPPORTED_COUNTRIES], ['SA', 'AE', 'KW', 'QA', 'BH', 'OM', 'EG']);
  assert.equal(isSupportedCountry('eg'), true);
  assert.equal(isSupportedCountry('SA'), true);
  assert.equal(isSupportedCountry('XX'), false);
  assert.equal(isSupportedCountry('EGY'), false);
  assert.equal(isSupportedCountry(''), false);
  assert.equal(isSupportedCountry(null), false);
});

test('explicit choice wins over stored/detected/default (Egyptian in Saudi sees Egypt)', () => {
  assert.deepEqual(
    resolveCountry({ explicit: 'EG', stored: 'SA', detected: 'SA', fallback: 'SA' }),
    { country: 'EG', source: 'explicit' },
  );
  assert.deepEqual(resolveCountry({ stored: 'SA', detected: 'EG' }), {
    country: 'SA',
    source: 'stored',
  });
  assert.deepEqual(resolveCountry({ detected: 'KW', fallback: 'EG' }), {
    country: 'KW',
    source: 'detected',
  });
  assert.deepEqual(resolveCountry({ fallback: 'EG' }), { country: 'EG', source: 'default' });
  assert.deepEqual(resolveCountry({}), { country: null, source: 'none' });
});

test('explicit unsupported/malformed country is rejected, never substituted', () => {
  for (const bad of ['XX', 'EGY', 'E1', 'e g', '12']) {
    assert.deepEqual(
      resolveCountry({ explicit: bad, stored: 'EG', fallback: 'EG' }),
      { country: null, source: 'rejected' },
      bad,
    );
  }
});

test('every scoped key starts with its country; escape attempts throw', () => {
  assert.equal(browseCacheKey('EG', 'cars', 'cairo', 1), 'eg/browse/cars/cairo/1');
  assert.equal(browseCacheKey('SA'), 'sa/browse/all/all/1');
  assert.equal(snapshotKey('EG', 'home'), 'eg/snapshot/home');
  assert.equal(mediaKey('SA', 'listings', 'u1', 'a.jpg'), 'sa/media/listings/u1/a.jpg');
  assert.equal(doName('EG', 'chat', 'c1'), 'eg:chat:c1');
  assert.equal(doName('SA', 'auction', 'l9'), 'sa:auction:l9');
  assert.throws(() => scopedKey('XX', 'browse', 'x'));
  assert.throws(() => scopedKey('EG', 'nope', 'x'));
  assert.throws(() => scopedKey('EG', 'browse', '../sa'));
  assert.throws(() => scopedKey('EG', 'browse', 'a/b'));
  assert.throws(() => scopedKey('EG', 'browse', ''));
  assert.throws(() => doName('EG', 'browse', 'x'));
});

test('DB routing: per-country binding wins, shared is fallback, bad country throws', () => {
  const shared = { name: 'shared' };
  const eg = { name: 'eg-only' };
  assert.equal(dbBindingName('eg'), 'DB_EG');
  assert.equal(dbForCountry({ DB: shared, DB_EG: eg }, 'EG'), eg);
  assert.equal(dbForCountry({ DB: shared, DB_EG: eg }, 'SA'), shared);
  assert.equal(dbForCountry({}, 'EG'), undefined);
  assert.throws(() => dbForCountry({ DB: shared }, 'XX'));
});

test('filterCountryRows drops foreign rows (defense in depth)', () => {
  const rows = [
    { id: '1', country_code: 'EG' },
    { id: '2', country_code: 'SA' },
    { id: '3', country_code: 'EG' },
    null,
    { id: '4' },
  ];
  assert.deepEqual(filterCountryRows(rows, 'EG').map((r) => r.id), ['1', '3']);
  assert.deepEqual(filterCountryRows(rows, 'XX'), []);
  assert.deepEqual(filterCountryRows(null, 'EG'), []);
});

test('router: explicit unsupported country -> 400, no silent EG substitution', async () => {
  for (const bad of ['XX', 'EGY', 'E1']) {
    const res = await handleRequest(req(`/api/listings?country=${bad}`), {});
    assert.equal(res.status, 400, bad);
    const body = await res.json();
    assert.equal(body.code, 'country_unsupported');
    assert.equal(body.country, bad);
  }
});

test('router: EG browse never surfaces an SA row even if DB returns one', async () => {
  const env = {
    DB: {
      prepare() {
        return {
          bind() {
            return {
              async all() {
                return {
                  results: [
                    { id: 'EG1', country_code: 'EG', seller_id: 'u-1', category_id: 'cat-1', city_id: 'city-1', slug: 'eg1', title: 'cairo car', description: 'd', price_minor: 100, currency_code: 'EGP', price_type: 'fixed', status: 'active' },
                    { id: 'SA1', country_code: 'SA', seller_id: 'u-1', category_id: 'cat-1', city_id: 'city-1', slug: 'sa1', title: 'riyadh car', description: 'd', price_minor: 100, currency_code: 'SAR', price_type: 'fixed', status: 'active' },
                  ],
                };
              },
            };
          },
        };
      },
    },
  };
  const res = await handleRequest(req('/api/listings?country=EG'), env);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('x-country-code'), 'EG');
  const body = await res.json();
  assert.deepEqual(body.items.map((i) => i.id), ['EG1']);
  assert.ok(!JSON.stringify(body).includes('riyadh'));
});

test('router: per-country DB binding is used for that country only', async () => {
  const seen = [];
  const mk = (name) => ({
    prepare() {
      seen.push(name);
      return { bind: () => ({ all: async () => ({ results: [] }) }) };
    },
  });
  const env = { DB: mk('shared'), DB_EG: mk('eg-only') };
  await handleRequest(req('/api/listings?country=EG'), env);
  await handleRequest(req('/api/listings?country=SA'), env);
  assert.deepEqual(seen, ['eg-only', 'shared']);
});

// --- Schema gate: apply 0001+0002 to real SQLite, seed EG+SA, prove leaks
// are rejected by the database itself. ---
function seededDb() {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  for (const f of ['0001_core.sql', '0002_country_isolation.sql']) {
    db.exec(readFileSync(new URL(`../migrations/${f}`, import.meta.url), 'utf8'));
  }
  const now = 1700000000000;
  for (const [code, cur] of [['EG', 'EGP'], ['SA', 'SAR']]) {
    db.prepare(
      'INSERT OR IGNORE INTO countries(code,name_ar,name_en,currency_code,phone_code,created_at,updated_at) VALUES (?,?,?,?,?,?,?)',
    ).run(code, code, code, cur, '+20', now, now);
    db.prepare(
      'INSERT INTO categories(id,country_code,slug,name_ar,created_at,updated_at) VALUES (?,?,?,?,?,?)',
    ).run(`cat-${code}`, code, 'cars', 'cars', now, now);
    db.prepare(
      'INSERT INTO locations(id,country_code,parent_id,level,slug,name_ar,created_at,updated_at) VALUES (?,?,NULL,?,?,?,?,?)',
    ).run(`region-${code}`, code, 'adm1', 'region', 'region', now, now);
    db.prepare(
      'INSERT INTO locations(id,country_code,parent_id,level,slug,name_ar,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)',
    ).run(`city-${code}`, code, `region-${code}`, 'adm2', 'capital', 'capital', now, now);
    db.prepare('INSERT INTO users(id,country_code,created_at,updated_at) VALUES (?,?,?,?)').run(
      `user-${code}`, code, now, now,
    );
    db.prepare(
      `INSERT INTO listings(id,country_code,seller_id,category_id,city_id,title,title_norm,currency_code,status,created_at,updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
    ).run(`list-${code}`, code, `user-${code}`, `cat-${code}`, `city-${code}`,
      `${code} car`, `${code} car`, cur, 'active', now, now);
  }
  return db;
}

test('schema: same-country child rows pass, cross-country rows abort', () => {
  const db = seededDb();
  const now = 1700000000000;
  // Same-country favorite + comment pass.
  db.prepare('INSERT INTO favorites(user_id,listing_id,country_code,created_at) VALUES (?,?,?,?)')
    .run('user-EG', 'list-EG', 'EG', now);
  // EG favorite pointing at SA listing but claiming EG: abort.
  assert.throws(
    () => db.prepare('INSERT INTO favorites(user_id,listing_id,country_code,created_at) VALUES (?,?,?,?)')
      .run('user-EG', 'list-SA', 'EG', now),
    /country_isolation/,
  );
  // Comment claiming SA on EG listing: abort.
  assert.throws(
    () => db.prepare(
      'INSERT INTO listing_comments(id,listing_id,country_code,author_id,body,created_at,updated_at) VALUES (?,?,?,?,?,?,?)',
    ).run('c1', 'list-EG', 'SA', 'user-SA', 'hi', now, now),
    /country_isolation/,
  );
  // Unseeded country anywhere: abort.
  assert.throws(
    () => db.prepare(
      'INSERT INTO notifications(id,user_id,country_code,kind,title_key,created_at) VALUES (?,?,?,?,?,?)',
    ).run('n1', 'user-EG', 'XX', 'k', 't', now),
    /country_isolation/,
  );
  // Category child under foreign parent: abort.
  assert.throws(
    () => db.prepare(
      'INSERT INTO categories(id,country_code,parent_id,slug,name_ar,created_at,updated_at) VALUES (?,?,?,?,?,?,?)',
    ).run('cat-x', 'EG', 'cat-SA', 'sub', 'sub', now, now),
    /country_isolation/,
  );
  // Media without country R2 prefix: abort; with prefix: pass.
  assert.throws(
    () => db.prepare(
      `INSERT INTO media_assets(id,country_code,owner_id,listing_id,kind,r2_key,mime_type,size_bytes,created_at)
       VALUES (?,?,?,?,?,?,?,?,?)`,
    ).run('m1', 'EG', 'user-EG', 'list-EG', 'image', 'sa/media/x.jpg', 'image/jpeg', 10, now),
    /country_isolation/,
  );
  db.prepare(
    `INSERT INTO media_assets(id,country_code,owner_id,listing_id,kind,r2_key,mime_type,size_bytes,created_at)
     VALUES (?,?,?,?,?,?,?,?,?)`,
  ).run('m2', 'EG', 'user-EG', 'list-EG', 'image', 'eg/media/x.jpg', 'image/jpeg', 10, now);
  // Browse query shape returns only the chosen country.
  const eg = db.prepare(
    "SELECT id FROM listings WHERE country_code='EG' AND status='active' ORDER BY created_at DESC, id DESC",
  ).all();
  assert.deepEqual(eg.map((r) => r.id), ['list-EG']);
});
