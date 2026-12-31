// Relevance tie-breaks (2026-12-31): equal BM25 + equal earned
// boost -> city proximity, then seller trust, then popularity
// buckets, then recency. Cursor pages the full tuple with no
// duplicates/skips; pre-tie relevance cursors are refused; country
// isolation unchanged. Real SQLite + every migration + real route.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { handleListingsRoute } from '../src/listings-routes.ts';
import { normalizeArabic } from '../src/logic.mjs';
import { encodeCursor, decodeCursor } from '../src/listings.mjs';

const KEY = 'test-signing-key-relevance-tie';
const NOW = Date.now();
const DAY = 86_400_000;

function d1Shim(db) {
  return {
    prepare(sql) {
      const stmt = db.prepare(sql);
      const wrap = (values) => ({
        bind: (...more) => wrap([...values, ...more]),
        async all() {
          return { results: stmt.all(...values.map((v) => v ?? null))
            .map((r) => ({ ...r })) };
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
const envFor = (db) => ({
  DB: d1Shim(db), SESSION_SIGNING_KEY: KEY, DEFAULT_COUNTRY: 'EG',
});

function makeDb() {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  for (const file of readdirSync(new URL('../migrations/', import.meta.url))
    .filter((f) => f.endsWith('.sql')).sort()) {
    db.exec(readFileSync(
      new URL(`../migrations/${file}`, import.meta.url), 'utf8'));
  }
  const ins = (sql, ...v) => db.prepare(sql).run(...v);
  ins("INSERT OR IGNORE INTO countries VALUES ('EG','مصر','Egypt','EGP','+20',1,1,?,?)", NOW, NOW);
  ins("INSERT OR IGNORE INTO countries VALUES ('SA','السعودية','Saudi','SAR','+966',1,1,?,?)", NOW, NOW);
  for (const cc of ['EG', 'SA']) {
    const p = cc.toLowerCase();
    ins('INSERT INTO categories (id,country_code,slug,name_ar,created_at,updated_at) VALUES (?,?,?,?,?,?)',
      `cat-${p}-phones`, cc, 'phones', 'موبايلات', NOW, NOW);
    ins("INSERT INTO locations (id,country_code,parent_id,level,slug,name_ar,created_at,updated_at) VALUES (?,?,NULL,'adm1',?,?,?,?)",
      `region-${p}`, cc, 'region', 'المنطقة', NOW, NOW);
    ins("INSERT INTO locations (id,country_code,parent_id,level,slug,name_ar,created_at,updated_at) VALUES (?,?,?,'adm2',?,?,?,?)",
      `city-${p}`, cc, `region-${p}`, 'capital', 'العاصمة', NOW, NOW);
    ins("INSERT INTO locations (id,country_code,parent_id,level,slug,name_ar,created_at,updated_at) VALUES (?,?,?,'adm2',?,?,?,?)",
      `city-${p}-far`, cc, `region-${p}`, 'far', 'بعيدة', NOW, NOW);
  }
  // Plain seller (new, unverified) vs trusted seller (licence +
  // proven phone + verified email + old account).
  ins('INSERT INTO users (id,country_code,display_name,email,phone_e164,role,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)',
    'u-plain', 'EG', 'plain', 'plain@test', '+20100000001', 'user', NOW, NOW);
  ins('INSERT INTO users (id,country_code,display_name,email,phone_e164,role,created_at,updated_at,email_verified_at,phone_verified_at,phone_proof_method,licence_verified_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)',
    'u-trusted', 'EG', 'trusted', 'trusted@test', '+20100000002', 'user',
    NOW - 200 * DAY, NOW, NOW - DAY, NOW - DAY, 'sms_otp', NOW - DAY);
  ins('INSERT INTO users (id,country_code,display_name,email,phone_e164,role,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)',
    'u-sa', 'SA', 'sa', 'sa@test', '+966500000001', 'user', NOW, NOW);
  return db;
}

function seed(db, id, opts = {}) {
  const o = {
    cc: 'EG', seller: 'u-plain', city: 'city-eg-far',
    title: 'ايفون للبيع', desc: 'وصف كافٍ وواضح للإعلان هنا',
    sortAt: NOW, views: 0, favs: 0, clicks: 0, lat: null, lng: null,
    ...opts,
  };
  db.prepare(
    'INSERT INTO listings (id,country_code,seller_id,category_id,city_id,' +
    'region_id,slug,title,description,title_norm,desc_norm,price_minor,' +
    'currency_code,price_type,status,attrs_json,sort_at,published_at,' +
    'expires_at,created_at,updated_at,view_count,favorite_count,' +
    'click_count,lat,lng) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
  ).run(id, o.cc, o.seller, `cat-${o.cc.toLowerCase()}-phones`, o.city,
    `region-${o.cc.toLowerCase()}`, `slug-${id}`, o.title, o.desc,
    normalizeArabic(o.title), normalizeArabic(o.desc), 100000,
    o.cc === 'EG' ? 'EGP' : 'SAR', 'fixed', 'active', '{}',
    o.sortAt, o.sortAt, NOW + DAY, NOW, NOW, o.views, o.favs, o.clicks,
    o.lat, o.lng);
}

async function browse(db, path) {
  const req = new Request(`https://api.invalid${path}`);
  const res = await handleListingsRoute(req, envFor(db), new URL(req.url));
  return { status: res.status, json: await res.json() };
}
const q = encodeURIComponent('ايفون');

test('cursor tie field round-trips and is bounded', () => {
  const c = encodeCursor({
    kind: 'search', country: 'EG', sig: 's', key: -1.5, id: 'l1',
    boost: 0, sort: NOW, tie: 51,
  });
  assert.equal(decodeCursor(c, { kind: 'search', country: 'EG', sig: 's' }).tie, 51);
  assert.equal(encodeCursor({
    kind: 'search', country: 'EG', sig: 's', key: 0, id: 'l1', tie: 1000,
  }), null);
  assert.equal(encodeCursor({
    kind: 'search', country: 'EG', sig: 's', key: 0, id: 'l1', tie: -1,
  }), null);
});

test('relevance ties: proximity > trust > popularity > recency; cursor exact', async () => {
  const db = makeDb();
  // Identical title/desc => equal BM25. Newest is the plain far one,
  // so recency alone would rank it first; tie signals must win.
  seed(db, 'l-plain-new', { sortAt: NOW });
  seed(db, 'l-popular', { sortAt: NOW - 1000, views: 5000 });
  seed(db, 'l-trusted', { seller: 'u-trusted', sortAt: NOW - 2000 });
  seed(db, 'l-near', { city: 'city-eg', sortAt: NOW - 3000 });
  seed(db, 'l-sa', {
    cc: 'SA', seller: 'u-sa', city: 'city-sa', sortAt: NOW,
  });

  let r = await browse(db,
    `/api/listings?country=EG&q=${q}&near_city_id=city-eg`);
  assert.equal(r.status, 200);
  assert.deepEqual(r.json.items.map((i) => i.id),
    ['l-near', 'l-trusted', 'l-popular', 'l-plain-new']);

  // Without near_city, trust still beats popularity and recency.
  r = await browse(db, `/api/listings?country=EG&q=${q}`);
  assert.deepEqual(r.json.items.map((i) => i.id),
    ['l-trusted', 'l-popular', 'l-plain-new', 'l-near']);

  // Coordinates: listing at the viewer point wins the tie.
  db.prepare("UPDATE listings SET lat=30.0, lng=31.0 WHERE id='l-near'").run();
  db.prepare("UPDATE listings SET lat=24.0, lng=32.0 WHERE id='l-trusted'").run();
  r = await browse(db, `/api/listings?country=EG&q=${q}&lat=30.01&lng=31.01`);
  assert.equal(r.json.items[0].id, 'l-near');

  // Cursor paging over the tuple: every row exactly once, same order.
  const seen = [];
  let cursor = null;
  for (let page = 0; page < 6; page += 1) {
    const path = `/api/listings?country=EG&q=${q}&near_city_id=city-eg` +
      `&limit=1${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`;
    const p = await browse(db, path);
    assert.equal(p.status, 200);
    seen.push(...p.json.items.map((i) => i.id));
    cursor = p.json.next_cursor;
    if (!cursor) break;
  }
  assert.deepEqual(seen,
    ['l-near', 'l-trusted', 'l-popular', 'l-plain-new']);

  // Changing near_city mid-pagination invalidates the cursor (sig).
  const first = await browse(db,
    `/api/listings?country=EG&q=${q}&near_city_id=city-eg&limit=1`);
  const mixed = await browse(db,
    `/api/listings?country=EG&q=${q}&near_city_id=city-eg-far&limit=1` +
    `&cursor=${encodeURIComponent(first.json.next_cursor)}`);
  assert.equal(mixed.status, 400);

  // Malformed near_city_id is a filter error, never a silent ignore.
  const bad = await browse(db,
    `/api/listings?country=EG&q=${q}&near_city_id=${encodeURIComponent('a b!')}`);
  assert.equal(bad.status, 400);
});
