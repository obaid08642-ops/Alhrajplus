// Task B adversarial gate: locations completeness + country isolation.
// Fixtures use real seed shapes (adm1>adm2>adm3, EG adm3>city village),
// never the level='city' city fixture that hid the publish break.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { validateSeedPack } from '../src/discovery.mjs';
import { handleRequest } from '../src/index.ts';
import { signSessionJwt, sha256Hex } from '../src/auth.mjs';

const loc = (over) => ({
  id: 'eg-x', parent_id: null, level: 'adm1', slug: 'eg-x',
  name_ar: 'مكان', name_en: 'Place', lat: null, lng: null,
  sort_order: 0, is_active: 1, needs_parent: 0,
  merged_into_id: null, former_parent_id: null, former_grandparent_id: null,
  ...over,
});
const pack = (locations, country = 'EG') => ({
  schema_version: 1, country, categories: [], locations, synonyms: [],
});
const egTree = () => [
  loc({ id: 'eg-c', slug: 'eg-c', level: 'adm1' }),
  loc({ id: 'eg-c-01', slug: 'eg-c-01', parent_id: 'eg-c', level: 'adm2' }),
  loc({ id: 'eg-c-01-001', slug: 'eg-c-01-001', parent_id: 'eg-c-01', level: 'adm3' }),
  loc({ id: 'eg-c-01-001-v1', slug: 'eg-c-01-001-v1', parent_id: 'eg-c-01-001', level: 'city' }),
];

test('seed pack: real adm1>adm2>adm3>city tree is valid', () => {
  assert.deepEqual(validateSeedPack(pack(egTree())), []);
});

test('seed pack: hierarchy, prefix, coords, links are enforced', () => {
  const cases = [
    // adm3 directly under adm1 / adm2 under adm3 / adm1 with a parent
    [[...egTree(), loc({ id: 'eg-bad1', slug: 'eg-bad1', parent_id: 'eg-c', level: 'adm3' })],
      'location_parent_level:eg-bad1'],
    [[...egTree(), loc({ id: 'eg-bad2', slug: 'eg-bad2', parent_id: 'eg-c-01-001', level: 'adm2' })],
      'location_parent_level:eg-bad2'],
    // foreign-country id inside an EG pack (seed hijack vector)
    [[...egTree(), loc({ id: 'sa-ruh-001', slug: 'sa-ruh-001', parent_id: 'eg-c', level: 'adm2' })],
      'location_id_country_prefix:sa-ruh-001'],
    // half coords and the (0,0) null-island placeholder
    [[loc({ lat: 30.0, lng: null })], 'location_coords_pair:eg-x'],
    [[loc({ lat: 0, lng: 0 })], 'location_coords_zero:eg-x'],
    [[loc({ is_active: 2 })], 'location_is_active_invalid:eg-x'],
    // merged loser pointing outside the pack / still active
    [[...egTree(), loc({ id: 'eg-loser', slug: 'eg-loser', parent_id: 'eg-c-01',
        level: 'adm3', is_active: 0, merged_into_id: 'sa-keeper' })],
      'location_merged_target:eg-loser'],
    [[...egTree(), loc({ id: 'eg-loser', slug: 'eg-loser', parent_id: 'eg-c-01',
        level: 'adm3', is_active: 1, merged_into_id: 'eg-c-01-001' })],
      'location_merged_target:eg-loser'],
    // former parent outside the pack (stale-chain excuse must be pinned)
    [[...egTree(), loc({ id: 'eg-moved', slug: 'eg-moved', parent_id: 'eg-c-01',
        level: 'adm3', former_parent_id: 'sa-old-city' })],
      'location_former_target:eg-moved'],
    // active child under a deactivated parent is unreachable in picker
    [[loc({ id: 'eg-c', slug: 'eg-c', is_active: 0 }),
      loc({ id: 'eg-c-01', slug: 'eg-c-01', parent_id: 'eg-c', level: 'adm2' })],
      'location_parent_inactive:eg-c-01'],
    // orphan adm2 must declare needs_parent, not pose as a root region
    [[loc({ id: 'eg-orphan', slug: 'eg-orphan', level: 'adm2', needs_parent: 0 })],
      'location_parent_level:eg-orphan'],
  ];
  for (const [locations, expected] of cases) {
    const errors = validateSeedPack(pack(locations));
    assert.ok(errors.includes(expected), `${expected} in ${JSON.stringify(errors)}`);
  }
  // Documented legacy EG governorate-head ids stay valid in EG only.
  assert.deepEqual(validateSeedPack(pack([
    loc({ id: 'lux-lux', slug: 'lux-lux', level: 'adm1' }),
    loc({ id: 'lux-lux-1', slug: 'lux-lux-1', parent_id: 'lux-lux', level: 'adm2' }),
  ])), []);
  assert.ok(validateSeedPack(pack([
    loc({ id: 'lux-lux', slug: 'lux-lux', level: 'adm1' }),
  ], 'SA')).includes('location_id_country_prefix:lux-lux'));
  // Declared orphan is the one legal parentless adm2.
  assert.deepEqual(validateSeedPack(pack([
    loc({ id: 'eg-orphan', slug: 'eg-orphan', level: 'adm2', needs_parent: 1 }),
  ])), []);
});

function seededDb() {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  for (const f of ['0001_core.sql', '0002_country_isolation.sql',
                   '0004_phase2_listings.sql',
                   '0025_locations_completeness.sql']) {
    db.exec(readFileSync(new URL(`../migrations/${f}`, import.meta.url), 'utf8'));
  }
  const now = 1700000000000;
  const ins = (sql, ...v) => db.prepare(sql).run(...v);
  for (const [cc, cur] of [['EG', 'EGP'], ['SA', 'SAR']]) {
    ins('INSERT INTO countries VALUES (?,?,?,?,?,1,0,?,?)',
      cc, cc, cc, cur, '+20', now, now);
    ins(`INSERT INTO categories(id,country_code,slug,name_ar,created_at,updated_at)
         VALUES (?,?, 'cars','سيارات',?,?)`, `${cc.toLowerCase()}-cat-cars`, cc, now, now);
    ins(`INSERT INTO users(id,country_code,created_at,updated_at) VALUES (?,?,?,?)`,
      `u-${cc}`, cc, now, now);
  }
  const L = (id, cc, parent, level) => ins(
    `INSERT INTO locations(id,country_code,parent_id,level,slug,name_ar,created_at,updated_at)
     VALUES (?,?,?,?,?,?,?,?)`, id, cc, parent, level, id, id, now, now);
  L('eg-c', 'EG', null, 'adm1'); L('eg-c-01', 'EG', 'eg-c', 'adm2');
  L('eg-c-01-001', 'EG', 'eg-c-01', 'adm3');
  L('sa-central', 'SA', null, 'adm1'); L('sa-ruh', 'SA', 'sa-central', 'adm2');
  L('sa-ruh-001', 'SA', 'sa-ruh', 'adm3');
  return { db, now };
}

test('schema 0025: country immutable, links same-country, chain enforced', () => {
  const { db, now } = seededDb();
  // Moving a location to another country aborts.
  assert.throws(() => db.prepare(
    "UPDATE locations SET country_code='SA' WHERE id='eg-c-01'").run(),
    /country_isolation/);
  // Foreign parent aborts (0002) and foreign merged target aborts (0025).
  assert.throws(() => db.prepare(
    `INSERT INTO locations(id,country_code,parent_id,level,slug,name_ar,created_at,updated_at)
     VALUES ('eg-x','EG','sa-ruh','adm3','eg-x','س',?,?)`).run(now, now),
    /country_isolation/);
  assert.throws(() => db.prepare(
    `INSERT INTO locations(id,country_code,parent_id,level,slug,name_ar,is_active,merged_into_id,created_at,updated_at)
     VALUES ('eg-loser','EG','eg-c-01','adm3','eg-loser','س',0,'sa-ruh-001',?,?)`).run(now, now),
    /country_isolation/);
  // Same-country merged loser + former parent pass.
  db.prepare(
    `INSERT INTO locations(id,country_code,parent_id,level,slug,name_ar,is_active,merged_into_id,former_parent_id,created_at,updated_at)
     VALUES ('eg-loser','EG','eg-c-01','adm3','eg-loser','س',0,'eg-c-01-001','eg-c',?,?)`)
    .run(now, now);
  // Listing with EG city + SA district aborts; EG district passes;
  // district under a different EG city aborts.
  const listing = (id, district) => db.prepare(
    `INSERT INTO listings(id,country_code,seller_id,category_id,city_id,region_id,district_id,
       title,title_norm,currency_code,status,created_at,updated_at)
     VALUES (?,'EG','u-EG','eg-cat-cars','eg-c-01','eg-c',?,'عنوان','عنوان','EGP','active',?,?)`)
    .run(id, district, now, now);
  assert.throws(() => listing('l-bad-foreign', 'sa-ruh-001'), /country_isolation/);
  listing('l-ok', 'eg-c-01-001');
  db.prepare(
    `INSERT INTO locations(id,country_code,parent_id,level,slug,name_ar,created_at,updated_at)
     VALUES ('eg-g-01','EG','eg-c','adm2','eg-g-01','الجيزة',?,?)`).run(now, now);
  db.prepare(
    `INSERT INTO locations(id,country_code,parent_id,level,slug,name_ar,created_at,updated_at)
     VALUES ('eg-g-01-001','EG','eg-g-01','adm3','eg-g-01-001','حي',?,?)`).run(now, now);
  assert.throws(() => listing('l-bad-city', 'eg-g-01-001'), /country_isolation/);
  // Foreign city_id itself is stopped by the 0001 composite FK.
  assert.throws(() => db.prepare(
    `INSERT INTO listings(id,country_code,seller_id,category_id,city_id,
       title,title_norm,currency_code,status,created_at,updated_at)
     VALUES ('l-bad2','EG','u-EG','eg-cat-cars','sa-ruh','عنوان','عنوان','EGP','active',?,?)`)
    .run(now, now));
});


// --- Real publish round-trip at seed levels (adm2 city + adm3 district),
// EG <-> SA, through the actual HTTP handler on the full migration set.
const KEY = 'test-signing-key-locations-scale';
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
    async batch(stmts) {
      const out = [];
      for (const s of stmts) out.push(await s.run());
      return out;
    },
  };
}
function publishEnv() {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  for (const f of readdirSync(new URL('../migrations/', import.meta.url))
      .filter((x) => x.endsWith('.sql')).sort()) {
    db.exec(readFileSync(new URL(`../migrations/${f}`, import.meta.url), 'utf8'));
  }
  const now = Date.now();
  const ins = (sql, ...v) => db.prepare(sql).run(...v);
  ins("INSERT OR IGNORE INTO countries VALUES ('EG','مصر','Egypt','EGP','+20',1,1,?,?)", now, now);
  ins("INSERT OR IGNORE INTO countries VALUES ('SA','السعودية','Saudi','SAR','+966',1,0,?,?)", now, now);
  for (const cc of ['EG', 'SA']) {
    ins('INSERT INTO categories (id,country_code,slug,name_ar,created_at,updated_at) VALUES (?,?,?,?,?,?)',
      `${cc.toLowerCase()}-cat-cars`, cc, 'cars', 'سيارات', now, now);
    ins('INSERT INTO users (id,country_code,display_name,phone_e164,role,created_at,updated_at) VALUES (?,?,?,?,?,?,?)',
      `u-${cc}`, cc, cc, cc === 'EG' ? '+201000000001' : '+966500000001', 'user', now, now);
    ins('INSERT INTO users (id,country_code,display_name,phone_e164,role,created_at,updated_at) VALUES (?,?,?,?,?,?,?)',
      `mod-${cc}`, cc, 'mod', cc === 'EG' ? '+201000000009' : '+966500000009', 'moderator', now, now);
  }
  const L = (id, cc, parent, level, sort = 0) => ins(
    `INSERT INTO locations(id,country_code,parent_id,level,slug,name_ar,name_en,sort_order,created_at,updated_at)
     VALUES (?,?,?,?,?,?,?,?,?,?)`, id, cc, parent, level, id, id, id, sort, now, now);
  L('eg-c', 'EG', null, 'adm1'); L('eg-c-01', 'EG', 'eg-c', 'adm2');
  L('eg-c-01-001', 'EG', 'eg-c-01', 'adm3', 1);
  L('eg-c-01-002', 'EG', 'eg-c-01', 'adm3', 2);
  L('eg-c-01-001-v1', 'EG', 'eg-c-01-001', 'city', 1);
  L('eg-g', 'EG', null, 'adm1'); L('eg-g-01', 'EG', 'eg-g', 'adm2');
  L('eg-g-01-001', 'EG', 'eg-g-01', 'adm3');
  L('sa-central', 'SA', null, 'adm1'); L('sa-ruh', 'SA', 'sa-central', 'adm2');
  L('sa-ruh-001', 'SA', 'sa-ruh', 'adm3');
  return { db, env: { DB: d1Shim(db), SESSION_SIGNING_KEY: KEY, DEFAULT_COUNTRY: 'EG' } };
}
async function authHeaders(db, sub, country, role = 'user') {
  const sid = crypto.randomUUID();
  const now = Date.now();
  const tok = await signSessionJwt({ sub, country, role, sid }, KEY, { nowMs: now });
  db.prepare('INSERT INTO sessions (id,user_id,token_hash,refresh_hash,created_at,last_used_at,expires_at) VALUES (?,?,?,?,?,?,?)')
    .run(sid, sub, await sha256Hex(tok), await sha256Hex(tok + ':r'), now, now, now + 86400000);
  return { authorization: `Bearer ${tok}`, 'content-type': 'application/json' };
}
const req = (path, init) => new Request(`https://api.invalid${path}`, init);

test('publish: adm2 city + adm3 district round-trip EG and SA, chain enforced', async () => {
  const { db, env } = publishEnv();
  const post = async (sub, cc, body) => handleRequest(req('/api/listings', {
    method: 'POST', headers: await authHeaders(db, sub, cc),
    body: JSON.stringify(body),
  }), env);
  // EG: adm2 city + adm3 district; region derived server-side.
  let res = await post('u-EG', 'EG', {
    title: 'سيارة للبيع في القاهرة', description: 'وصف', category_id: 'eg-cat-cars',
    city_id: 'eg-c-01', district_id: 'eg-c-01-001', price_minor: 100000,
    region_id: 'sa-central',
  });
  assert.equal(res.status, 201);
  const eg = await res.json();
  assert.equal(eg.city_id, 'eg-c-01');
  assert.equal(eg.district_id, 'eg-c-01-001');
  assert.equal(eg.region_id, 'eg-c');
  // SA mirror.
  res = await post('u-SA', 'SA', {
    title: 'سيارة للبيع في الرياض', description: 'وصف', category_id: 'sa-cat-cars',
    city_id: 'sa-ruh', district_id: 'sa-ruh-001', price_minor: 100000,
  });
  assert.equal(res.status, 201);
  const sa = await res.json();
  assert.equal(sa.region_id, 'sa-central');
  assert.equal(sa.district_id, 'sa-ruh-001');
  // Foreign district, district of another EG city, adm3 as city, and
  // village as city are all rejected; village as district is legal.
  res = await post('u-EG', 'EG', {
    title: 'عنوان صالح آخر', category_id: 'eg-cat-cars', city_id: 'eg-c-01',
    district_id: 'sa-ruh-001', price_minor: 100,
  });
  assert.equal(res.status, 400);
  assert.equal((await res.json()).code, 'district_not_in_city');
  res = await post('u-EG', 'EG', {
    title: 'عنوان صالح آخر', category_id: 'eg-cat-cars', city_id: 'eg-c-01',
    district_id: 'eg-g-01-001', price_minor: 100,
  });
  assert.equal(res.status, 400);
  assert.equal((await res.json()).code, 'district_not_in_city');
  res = await post('u-EG', 'EG', {
    title: 'عنوان صالح آخر', category_id: 'eg-cat-cars', city_id: 'eg-c-01-001',
    price_minor: 100,
  });
  assert.equal(res.status, 400);
  assert.equal((await res.json()).code, 'city_not_in_country');
  res = await post('u-EG', 'EG', {
    title: 'عنوان صالح آخر', category_id: 'eg-cat-cars', city_id: 'eg-c-01',
    district_id: 'eg-c-01-001-v1', price_minor: 100,
  });
  assert.equal(res.status, 201);
  // Approve EG listing, then browse by city (matches district listings),
  // by district, and by region -- all inside EG only.
  res = await handleRequest(req(`/api/listings/${eg.id}/moderate`, {
    method: 'POST', headers: await authHeaders(db, 'mod-EG', 'EG', 'moderator'),
    body: JSON.stringify({ decision: 'approve' }),
  }), env);
  assert.equal(res.status, 200);
  for (const q of ['city_id=eg-c-01', 'district_id=eg-c-01-001', 'region_id=eg-c']) {
    res = await handleRequest(req(`/api/listings?country=EG&${q}`), env);
    const body = await res.json();
    assert.deepEqual(body.items.map((i) => i.id), [eg.id], q);
    assert.equal(body.items[0].region_id, 'eg-c');
    assert.equal(body.items[0].district_id, 'eg-c-01-001');
  }
  res = await handleRequest(req('/api/listings?country=SA&district_id=eg-c-01-001'), env);
  assert.deepEqual((await res.json()).items, []);
  // Editing the district of a live listing re-moderates it.
  res = await handleRequest(req(`/api/listings/${eg.id}`, {
    method: 'PUT', headers: await authHeaders(db, 'u-EG', 'EG'),
    body: JSON.stringify({ district_id: 'eg-c-01-002' }),
  }), env);
  assert.equal(res.status, 200);
  const edited = await res.json();
  assert.equal(edited.district_id, 'eg-c-01-002');
  assert.equal(edited.status, 'pending_review');
});

test('location children: cursor pagination, foreign parent is 400', async () => {
  const { env } = publishEnv();
  let res = await handleRequest(
    req('/api/locations/children?country=EG&parent_id=eg-c-01&limit=1'), env);
  assert.equal(res.status, 200);
  let body = await res.json();
  assert.deepEqual(body.items.map((i) => i.id), ['eg-c-01-001']);
  assert.ok(body.next_cursor);
  res = await handleRequest(req(
    `/api/locations/children?country=EG&parent_id=eg-c-01&limit=1&cursor=${encodeURIComponent(body.next_cursor)}`), env);
  body = await res.json();
  assert.deepEqual(body.items.map((i) => i.id), ['eg-c-01-002']);
  assert.equal(body.next_cursor, null);
  // SA parent under EG and unknown parent: 400, not silent empty.
  for (const parent of ['sa-central', 'eg-nope']) {
    res = await handleRequest(
      req(`/api/locations/children?country=EG&parent_id=${parent}`), env);
    assert.equal(res.status, 400, parent);
    assert.equal((await res.json()).code, 'parent_not_in_country');
  }
  // Cursor replayed against another country/parent is rejected.
  res = await handleRequest(
    req('/api/locations/children?country=EG&parent_id=eg-c-01&limit=1'), env);
  const cursor = (await res.json()).next_cursor;
  res = await handleRequest(req(
    `/api/locations/children?country=SA&parent_id=sa-ruh&cursor=${encodeURIComponent(cursor)}`), env);
  assert.equal(res.status, 400);
});
