// Competitor free features (2026-12-31): search facet counts +
// condition filter, interests onboarding feeding recommendations,
// stale-listing seller nudge. Real SQLite + every migration + real
// route handlers; country isolation pinned on each surface.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { handleListingsRoute } from '../src/listings-routes.ts';
import { handleSocialRoute } from '../src/social-routes.ts';
import { sweepStaleListingNotifications } from '../src/phase6-notifications.ts';
import { normalizeArabic } from '../src/logic.mjs';
import { signSessionJwt, sha256Hex } from '../src/auth.mjs';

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

const NOW = Date.now();
const DAY = 86_400_000;
// One migrated DB for the whole file (migrations are the slow part);
// each test seeds its own ids/countries slices.
const db = new DatabaseSync(':memory:');
for (const file of readdirSync(new URL('../migrations/', import.meta.url))
  .filter((f) => f.endsWith('.sql')).sort()) {
  db.exec(readFileSync(new URL(`../migrations/${file}`, import.meta.url), 'utf8'));
}
const ins = (sql, ...v) => db.prepare(sql).run(...v);
for (const [cc, cur] of [['EG', 'EGP'], ['SA', 'SAR']]) {
  ins("INSERT OR IGNORE INTO countries VALUES (?,?,?,?,?,1,1,?,?)",
    cc, cc, cc, cur, '+20', NOW, NOW);
  ins('INSERT INTO categories (id,country_code,slug,name_ar,name_en,created_at,updated_at) VALUES (?,?,?,?,?,?,?)',
    `cat-${cc}-cars`, cc, 'cars', 'عربيات', 'Cars', NOW, NOW);
  ins('INSERT INTO categories (id,country_code,parent_id,slug,name_ar,name_en,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)',
    `cat-${cc}-suv`, cc, `cat-${cc}-cars`, 'suv', 'دفع رباعي', 'SUV', NOW, NOW);
  ins('INSERT INTO categories (id,country_code,slug,name_ar,name_en,created_at,updated_at) VALUES (?,?,?,?,?,?,?)',
    `cat-${cc}-phones`, cc, 'phones', 'موبايلات', 'Phones', NOW, NOW);
  ins("INSERT INTO locations (id,country_code,parent_id,level,slug,name_ar,name_en,created_at,updated_at) VALUES (?,?,NULL,'adm1',?,?,?,?,?)",
    `region-${cc}`, cc, 'region', 'المنطقة', 'Region', NOW, NOW);
  ins("INSERT INTO locations (id,country_code,parent_id,level,slug,name_ar,name_en,created_at,updated_at) VALUES (?,?,?,'adm2',?,?,?,?,?)",
    `city-${cc}-a`, cc, `region-${cc}`, 'capital', 'العاصمة', 'Capital', NOW, NOW);
  ins("INSERT INTO locations (id,country_code,parent_id,level,slug,name_ar,name_en,created_at,updated_at) VALUES (?,?,?,'adm2',?,?,?,?,?)",
    `city-${cc}-b`, cc, `region-${cc}`, 'other', 'مدينة أخرى', 'Other', NOW, NOW);
  ins('INSERT INTO users (id,country_code,display_name,email,phone_e164,role,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)',
    `seller-${cc}`, cc, 'seller', `s@${cc}.test`, cc === 'EG' ? '+20100000001' : '+966500000001', 'user', NOW, NOW);
  ins('INSERT INTO users (id,country_code,display_name,email,phone_e164,role,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)',
    `buyer-${cc}`, cc, 'buyer', `b@${cc}.test`, cc === 'EG' ? '+20100000002' : '+966500000002', 'user', NOW, NOW);
}

function seed(id, opts = {}) {
  const o = {
    cc: 'EG', seller: null, category: null, city: null, price: 100000,
    condition: null, views: 0, favorites: 0, comments: 0,
    sortAt: NOW, createdAt: NOW, title: 'سيارة للبيع', ...opts,
  };
  o.seller = o.seller ?? `seller-${o.cc}`;
  o.category = o.category ?? `cat-${o.cc}-cars`;
  o.city = o.city ?? `city-${o.cc}-a`;
  db.prepare(
    'INSERT INTO listings (id,country_code,seller_id,category_id,city_id,' +
    'slug,title,description,title_norm,desc_norm,price_minor,currency_code,' +
    'price_type,condition,status,attrs_json,view_count,favorite_count,' +
    'comment_count,sort_at,published_at,expires_at,created_at,updated_at) ' +
    'VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
  ).run(id, o.cc, o.seller, o.category, o.city, `slug-${id}`, o.title,
    'وصف كافٍ للإعلان هنا', normalizeArabic(o.title),
    normalizeArabic('وصف'), o.price, o.cc === 'EG' ? 'EGP' : 'SAR',
    'fixed', o.condition, 'active', '{}', o.views, o.favorites,
    o.comments, o.sortAt, o.createdAt, NOW + 30 * DAY, o.createdAt, NOW);
}

const env = () => ({
  DB: d1Shim(db), SESSION_SIGNING_KEY: 'test-key-competitor-features-20261231',
  DEFAULT_COUNTRY: 'EG',
});
async function browse(path) {
  const req = new Request(`https://api.invalid${path}`);
  const res = await handleListingsRoute(req, env(), new URL(req.url));
  return { status: res.status, json: await res.json() };
}
async function social(path, init = {}) {
  const req = new Request(`https://api.invalid${path}`, init);
  const res = await handleSocialRoute(req, env(), new URL(req.url));
  return res ? { status: res.status, json: await res.json() } : null;
}

// --- 1. Facet counts -------------------------------------------------------
test('facets: opt-in counts exclude only their own dimension, country-fenced', async () => {
  seed('f-car-a1', { condition: 'used', price: 50000 });
  seed('f-car-a2', { condition: 'new', price: 150000 });
  seed('f-phone-b', {
    category: 'cat-EG-phones', city: 'city-EG-b',
    condition: 'used', price: 20000, title: 'موبايل للبيع',
  });
  seed('f-sa-car', { cc: 'SA', condition: 'used', price: 99900 });

  // No facets param -> no facets key (zero extra queries by default).
  let r = await browse('/api/listings?country=EG');
  assert.equal(r.status, 200);
  assert.equal('facets' in r.json, false);

  r = await browse('/api/listings?country=EG&facets=1');
  assert.equal(r.status, 200);
  const bySlug = Object.fromEntries(
    r.json.facets.categories.map((c) => [c.slug, c.count]));
  assert.deepEqual(bySlug, { cars: 2, phones: 1 }); // SA row never counted
  const byCity = Object.fromEntries(
    r.json.facets.cities.map((c) => [c.slug, c.count]));
  assert.deepEqual(byCity, { capital: 2, other: 1 });
  const byCond = Object.fromEntries(
    r.json.facets.conditions.map((c) => [c.value, c.count]));
  assert.deepEqual(byCond, { used: 2, new: 1 });
  assert.deepEqual(r.json.facets.price,
    { total: 3, priced: 3, min_minor: 20000, max_minor: 150000 });

  // Category filter applied: items narrow, category facet still shows
  // the sibling category (own dimension excluded), city facet narrows.
  r = await browse('/api/listings?country=EG&facets=1&category=cars');
  assert.deepEqual(r.json.items.map((i) => i.id).sort(),
    ['f-car-a1', 'f-car-a2']);
  assert.deepEqual(Object.fromEntries(
    r.json.facets.categories.map((c) => [c.slug, c.count])),
  { cars: 2, phones: 1 });
  assert.deepEqual(Object.fromEntries(
    r.json.facets.cities.map((c) => [c.slug, c.count])),
  { capital: 2 });

  // Price bounds applied: price stats ignore the bounds themselves.
  r = await browse('/api/listings?country=EG&facets=1&min_price=100000');
  assert.deepEqual(r.json.items.map((i) => i.id), ['f-car-a2']);
  assert.equal(r.json.facets.price.min_minor, 20000);
  assert.equal(r.json.facets.price.total, 3);

  // Condition filter is real and its facet excludes itself.
  r = await browse('/api/listings?country=EG&facets=1&condition=used');
  assert.deepEqual(r.json.items.map((i) => i.id).sort(),
    ['f-car-a1', 'f-phone-b']);
  assert.deepEqual(Object.fromEntries(
    r.json.facets.conditions.map((c) => [c.value, c.count])),
  { used: 2, new: 1 });

  // Invalid values are rejected, never silently widened.
  r = await browse('/api/listings?country=EG&condition=bogus');
  assert.equal(r.status, 400);
  r = await browse('/api/listings?country=EG&facets=banana');
  assert.equal(r.status, 400);
});

async function authHeaders(sub, country) {
  const sid = crypto.randomUUID();
  const tok = await signSessionJwt(
    { sub, country, role: 'user', sid },
    'test-key-competitor-features-20261231', { nowMs: Date.now() });
  ins('INSERT INTO sessions (id,user_id,token_hash,refresh_hash,' +
    'created_at,last_used_at,expires_at) VALUES (?,?,?,?,?,?,?)',
  sid, sub, await sha256Hex(tok), await sha256Hex(tok + ':refresh'),
  Date.now(), Date.now(), Date.now() + DAY);
  return { authorization: `Bearer ${tok}`,
    'content-type': 'application/json' };
}

// --- 2. Interests onboarding ----------------------------------------------
test('interests: account PUT/GET, no follow/alert subscription, isolation', async () => {
  const headers = await authHeaders('buyer-EG', 'EG');
  let r = await social('/api/users/me/interests', { headers });
  assert.equal(r.status, 200);
  assert.deepEqual(r.json.category_slugs, []);

  r = await social('/api/users/me/interests', {
    method: 'PUT', headers,
    body: JSON.stringify({ category_slugs: ['phones', 'cars'] }),
  });
  assert.equal(r.status, 200);
  assert.deepEqual([...r.json.category_slugs].sort(), ['cars', 'phones']);

  r = await social('/api/users/me/interests', { headers });
  assert.deepEqual([...r.json.category_slugs].sort(), ['cars', 'phones']);
  // Interests are NOT follows: no alert subscription was created.
  const follows = db.prepare(
    'SELECT COUNT(*) AS n FROM follows WHERE follower_id = ?',
  ).get('buyer-EG');
  assert.equal(follows.n, 0);

  // Unknown slug rejects the whole set; prior state survives.
  r = await social('/api/users/me/interests', {
    method: 'PUT', headers,
    body: JSON.stringify({ category_slugs: ['cars', 'nope'] }),
  });
  assert.equal(r.status, 422);
  r = await social('/api/users/me/interests', { headers });
  assert.deepEqual([...r.json.category_slugs].sort(), ['cars', 'phones']);

  // Over-cap and malformed payloads are 400, guests are 401.
  r = await social('/api/users/me/interests', {
    method: 'PUT', headers,
    body: JSON.stringify({
      category_slugs: Array.from({ length: 13 }, (_, i) => `c${i}`),
    }),
  });
  assert.equal(r.status, 400);
  r = await social('/api/users/me/interests');
  assert.equal(r.status, 401);

  // Replace with empty clears.
  r = await social('/api/users/me/interests', {
    method: 'PUT', headers,
    body: JSON.stringify({ category_slugs: [] }),
  });
  assert.equal(r.status, 200);
  assert.deepEqual(r.json.category_slugs, []);
});

test('interests feed recommendations for guest (device) and account', async () => {
  seed('i-phone-1', {
    category: 'cat-EG-phones', title: 'موبايل جديد للبيع',
  });
  seed('i-car-1', { title: 'عربية للبيع' });
  // Guest with on-device interest in phones: personalized rail with
  // the phone first and an honest your_interests reason.
  let r = await social(
    '/api/listings/recommended?country=EG&interests=phones&limit=10');
  assert.equal(r.status, 200);
  assert.equal(r.json.personalized, true);
  const phone = r.json.items.find((i) => i.id === 'i-phone-1');
  assert.ok(phone, 'interest category listing is recommended');
  assert.ok(phone.recommended_reasons.includes('your_interests'));
  assert.equal(r.json.items[0].id, 'i-phone-1');
  // SA listings never leak into the EG rail.
  assert.ok(!r.json.items.some((i) => i.id === 'f-sa-car'));

  // Account interests do the same without the query param.
  const headers = await authHeaders('buyer-EG', 'EG');
  await social('/api/users/me/interests', {
    method: 'PUT', headers,
    body: JSON.stringify({ category_slugs: ['phones'] }),
  });
  r = await social('/api/listings/recommended?country=EG&limit=10',
    { headers });
  assert.equal(r.json.personalized, true);
  assert.equal(r.json.items[0].id, 'i-phone-1');
});

// --- 3. Stale-listing nudge -------------------------------------------------
test('stale nudge: bounded, cooled down, capped, opt-out honored', async () => {
  // Stale: 10 days, no engagement. Fresh/engaged/ancient: excluded.
  seed('s-stale-1', {
    sortAt: NOW - 10 * DAY, createdAt: NOW - 10 * DAY, views: 3,
  });
  seed('s-fresh', { sortAt: NOW - 2 * DAY, createdAt: NOW - 2 * DAY });
  seed('s-engaged', {
    sortAt: NOW - 10 * DAY, createdAt: NOW - 10 * DAY, views: 500,
  });
  seed('s-ancient', {
    sortAt: NOW - 40 * DAY, createdAt: NOW - 40 * DAY, views: 0,
  });
  const shim = d1Shim(db);
  let swept = await sweepStaleListingNotifications(env(), shim, NOW);
  assert.equal(swept.sent, 1);
  const rows = db.prepare(
    "SELECT * FROM notifications WHERE kind = 'listing_stale_price'",
  ).all();
  assert.equal(rows.length, 1);
  assert.equal(rows[0].user_id, 'seller-EG');
  assert.equal(rows[0].country_code, 'EG');
  assert.equal(rows[0].category, 'marketing'); // under daily/weekly caps
  assert.equal(JSON.parse(rows[0].params_json).listing_id, 's-stale-1');

  // Immediate rerun: cooldown + dedupe, nothing new.
  swept = await sweepStaleListingNotifications(env(), shim, NOW + 3600000);
  assert.equal(swept.sent, 0);

  // Opt-out toggle silences the next stale listing entirely.
  ins('INSERT INTO notification_preferences (user_id,country_code,' +
    'categories_json,channels_json,digest_enabled,quiet_start,' +
    'quiet_end,locale,updated_at) VALUES (?,?,?,?,1,NULL,NULL,?,?) ' +
    'ON CONFLICT(user_id) DO UPDATE SET categories_json = excluded.categories_json',
  'seller-EG', 'EG', JSON.stringify({ stale_listing_alerts: false }),
  '{}', 'ar', NOW);
  seed('s-stale-2', {
    sortAt: NOW - 9 * DAY, createdAt: NOW - 9 * DAY, views: 1,
  });
  swept = await sweepStaleListingNotifications(env(), shim, NOW + 7200000);
  assert.equal(swept.sent, 0);
  assert.equal(db.prepare(
    "SELECT COUNT(*) AS n FROM notifications " +
    "WHERE kind = 'listing_stale_price'",
  ).get().n, 1);
});
