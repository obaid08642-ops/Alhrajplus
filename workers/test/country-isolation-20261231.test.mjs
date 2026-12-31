// Country isolation, backend audit 2026-12-31 (owner order: total
// isolation, seven markets SA/AE/KW/QA/BH/OM/EG). Real SQLite + all
// migrations + D1 shim + the real router. Every market seeds a
// seller, buyer, moderator and one active listing carrying a unique
// MARKER<CC> title; public surfaces must never surface a foreign
// marker, authenticated cross-country actions must be rejected for
// all 42 ordered country pairs, and the defects fixed in this slice
// (seriousness/sold-prices alias handling, gap countryGate aliases,
// account-transfer listing pause, broadcast-drain country scope,
// media IP-country fallback, migration 0076 triggers) stay pinned.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { handleRequest } from '../src/index.ts';
import { normalizeArabic } from '../src/logic.mjs';
import { signSessionJwt, sha256Hex } from '../src/auth.mjs';
import { createD1Store } from '../src/session-account.mjs';
import {
  enqueueBroadcastJob, processBroadcastJobs,
} from '../src/phase6-notifications.ts';

const KEY = 'test-signing-key-country-isolation-20261231';
const NOW = Date.now();
const CC = [
  ['SA', 'SAR', '+966'], ['AE', 'AED', '+971'], ['KW', 'KWD', '+965'],
  ['QA', 'QAR', '+974'], ['BH', 'BHD', '+973'], ['OM', 'OMR', '+968'],
  ['EG', 'EGP', '+20'],
];
const CODES = CC.map(([cc]) => cc);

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

function makeDb() {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  for (const file of readdirSync(new URL('../migrations/', import.meta.url))
    .filter((f) => f.endsWith('.sql')).sort()) {
    db.exec(readFileSync(new URL(`../migrations/${file}`, import.meta.url), 'utf8'));
  }
  const ins = (sql, ...v) => db.prepare(sql).run(...v);
  CC.forEach(([cc, cur, ph], i) => {
    ins('INSERT OR IGNORE INTO countries VALUES (?,?,?,?,?,1,1,?,?)',
      cc, cc, cc, cur, ph, NOW, NOW);
    ins('INSERT INTO categories (id,country_code,slug,name_ar,created_at,updated_at) VALUES (?,?,?,?,?,?)',
      `cat-${cc}`, cc, 'cars', 'سيارات', NOW, NOW);
    ins("INSERT INTO locations (id,country_code,parent_id,level,slug,name_ar,lat,lng,created_at,updated_at) VALUES (?,?,NULL,'adm1',?,?,?,?,?,?)",
      `reg-${cc}`, cc, `reg-${cc}`, `منطقة ${cc}`, 24, 45, NOW, NOW);
    ins("INSERT INTO locations (id,country_code,parent_id,level,slug,name_ar,lat,lng,created_at,updated_at) VALUES (?,?,?,'adm2',?,?,?,?,?,?)",
      `city-${cc}`, cc, `reg-${cc}`, `city-${cc.toLowerCase()}`, `مدينة ${cc}`, 24.7, 46.7, NOW, NOW);
    for (const [kind, role] of [['seller', 'user'], ['buyer', 'user'], ['mod', 'moderator']]) {
      ins('INSERT INTO users (id,country_code,display_name,email,phone_e164,role,profile_json,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?)',
        `${kind}-${cc}`, cc, `${kind} ${cc}`, `${kind}${cc}@x.invalid`,
        `${ph}50000${i}${kind.length}`, role, '{}', NOW - 30 * 86400000, NOW);
    }
    const title = `سيارة MARKER${cc} للبيع`;
    ins('INSERT INTO listings (id,country_code,seller_id,category_id,city_id,slug,title,description,title_norm,desc_norm,price_minor,currency_code,price_type,status,attrs_json,lat,lng,sort_at,published_at,expires_at,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
      `list-${cc}`, cc, `seller-${cc}`, `cat-${cc}`, `city-${cc}`, 'same-slug',
      title, `وصف MARKER${cc}`, normalizeArabic(title), normalizeArabic('وصف'),
      100000, cur, 'fixed', 'active', '{}', 24.7, 46.7, NOW, NOW,
      NOW + 30 * 86400000, NOW, NOW);
    ins('INSERT INTO listings_fts (listing_id,country_code,title_norm,desc_norm) VALUES (?,?,?,?)',
      `list-${cc}`, cc, normalizeArabic(title), normalizeArabic('وصف'));
    ins('INSERT INTO user_storefronts (user_id,country_code,store_slug,store_name,created_at,updated_at) VALUES (?,?,?,?,?,?)',
      `seller-${cc}`, cc, 'same-store', `متجر ${cc}`, NOW, NOW);
    ins('INSERT INTO media_assets (id,country_code,owner_id,listing_id,kind,scope,r2_key,mime_type,size_bytes,status,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)',
      `media-${cc}`, cc, `seller-${cc}`, `list-${cc}`, 'image', 'listing',
      `${cc.toLowerCase()}/media/listing/seller-${cc}/media-${cc}-main.jpg`,
      'image/jpeg', 1000, 'ready', NOW);
  });
  return db;
}

async function mint(db, sub, country, role = 'user') {
  const sid = crypto.randomUUID();
  const tok = await signSessionJwt({ sub, country, role, sid }, KEY, { nowMs: Date.now() });
  db.prepare('INSERT INTO sessions (id,user_id,token_hash,refresh_hash,created_at,last_used_at,expires_at) VALUES (?,?,?,?,?,?,?)')
    .run(sid, sub, await sha256Hex(tok), await sha256Hex(tok + ':r'),
      NOW, NOW, NOW + 86400000);
  return tok;
}

function harness(db) {
  const env = { DB: d1Shim(db), SESSION_SIGNING_KEY: KEY, DEFAULT_COUNTRY: 'EG' };
  const call = async (path, { method = 'GET', token, body, cf } = {}) => {
    const init = { method, headers: {} };
    if (token) init.headers.authorization = `Bearer ${token}`;
    if (body !== undefined) {
      init.headers['content-type'] = 'application/json';
      init.body = JSON.stringify(body);
    }
    const req = new Request(`https://api.invalid${path}`, init);
    if (cf) Object.defineProperty(req, 'cf', { value: { country: cf } });
    const res = await handleRequest(req, env);
    return { status: res.status, text: await res.text(), headers: res.headers };
  };
  return { env, call };
}

const foreignMarkers = (text, own) =>
  CODES.filter((cc) => cc !== own && text.includes(`MARKER${cc}`));

test('public surfaces: no foreign marker in any of the 7 markets', async () => {
  const db = makeDb();
  const { call } = harness(db);
  let checks = 0;
  for (const cc of CODES) {
    const q = encodeURIComponent('سيارة');
    const paths = [
      `/api/listings?country=${cc}`,
      `/api/listings?country=${cc}&q=${q}`,
      `/api/listings/trending?country=${cc}`,
      `/api/listings/recommended?country=${cc}`,
      `/api/listings/stories?country=${cc}`,
      `/api/search/trending?country=${cc}`,
      `/api/search/suggest?country=${cc}&q=${encodeURIComponent('سي')}`,
      `/api/listings/map/nearby?country=${cc}&lat=24.7&lng=46.7&radius_km=50`,
      `/api/sellers/seller-${cc}?country=${cc}`,
      `/api/sellers/seller-${cc}/listings?country=${cc}`,
      `/api/listings/list-${cc}?country=${cc}`,
      `/api/listings/by-slug/same-slug?country=${cc}`,
      `/api/listings/list-${cc}/share-pack?country=${cc}`,
      `/api/listings/list-${cc}/neighbors?country=${cc}`,
      `/api/deals/today?country=${cc}`,
      `/api/free-section?country=${cc}`,
      `/api/listings/short-videos?country=${cc}`,
      `/api/discovery/listings?country=${cc}`,
      `/api/agent/search?country=${cc}&q=${q}`,
      `/api/market/heat?country=${cc}`,
      `/api/market/heat/top?country=${cc}`,
      `/api/buy-requests?country=${cc}`,
      `/api/collections?country=${cc}`,
      `/api/seo/landing?country=${cc}&category=cars`,
      `/api/feed.xml?country=${cc}`,
      `/${cc.toLowerCase()}/sitemaps/listings/1.xml`,
      `/${cc.toLowerCase()}/sitemaps/sellers/1.xml`,
    ];
    for (const path of paths) {
      const r = await call(path);
      checks += 1;
      assert.deepEqual(foreignMarkers(r.text, cc), [], `${path} -> ${r.status}`);
    }
    // Foreign direct links are indistinguishable 404s.
    for (const fc of CODES) {
      if (fc === cc) continue;
      for (const path of [
        `/api/listings/list-${fc}?country=${cc}`,
        `/api/sellers/seller-${fc}?country=${cc}`,
        `/api/sellers/seller-${fc}/listings?country=${cc}`,
        `/api/media/media-${fc}?country=${cc}`,
      ]) {
        const r = await call(path);
        checks += 1;
        assert.equal(r.status, 404, path);
        assert.deepEqual(foreignMarkers(r.text, cc), [], path);
      }
    }
  }
  assert.equal(checks, 7 * 27 + 42 * 4);
});

test('authenticated cross-country actions rejected for all 42 ordered pairs', async () => {
  const db = makeDb();
  const { call } = harness(db);
  const tokens = {};
  for (const cc of CODES) {
    tokens[cc] = await mint(db, `buyer-${cc}`, cc);
    tokens[`mod-${cc}`] = await mint(db, `mod-${cc}`, cc, 'moderator');
  }
  let checks = 0;
  for (const cc of CODES) {
    const t = tokens[cc];
    for (const fc of CODES) {
      if (fc === cc) continue;
      const attempts = [
        [`/api/favorites/list-${fc}`, { method: 'POST', token: t, body: {} }],
        ['/api/chat/send', { method: 'POST', token: t, body: { listing_id: `list-${fc}`, body: 'hi' } }],
        ['/api/chat/send', { method: 'POST', token: t, body: { receiver_id: `seller-${fc}`, body: 'hi' } }],
        [`/api/sellers/seller-${fc}/follow`, { method: 'POST', token: t, body: { following: true } }],
        [`/api/listings/list-${fc}/comments`, { method: 'POST', token: t, body: { body: 'hi' } }],
        [`/api/listings/list-${fc}/offers`, { method: 'POST', token: t, body: { amount_minor: 1000 } }],
        ['/api/reports', { method: 'POST', token: t, body: { target_type: 'listing', target_id: `list-${fc}`, reason: 'spam' } }],
        [`/api/admin/listings?country=${fc}`, { token: tokens[`mod-${cc}`] }],
      ];
      for (const [path, init] of attempts) {
        const r = await call(path, init);
        checks += 1;
        assert.ok([400, 403, 404, 409, 422].includes(r.status),
          `${cc} -> ${fc} ${path} = ${r.status} ${r.text.slice(0, 160)}`);
        assert.deepEqual(foreignMarkers(r.text, cc), [], path);
      }
    }
  }
  assert.equal(checks, 42 * 8);
  // Nothing was written cross-country.
  for (const table of ['favorites', 'conversations', 'messages', 'follows',
    'listing_comments', 'listing_offers', 'reports']) {
    const n = db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n;
    assert.equal(n, 0, table);
  }
});

test('seriousness + sold-prices + gap gate: aliases are one explicit choice', async () => {
  const db = makeDb();
  const { call } = harness(db);
  // ?country=EG must behave exactly like ?country_code=EG (empty
  // score for a foreign seller), never return the SA seller's data.
  for (const alias of ['country', 'country_code', 'cc']) {
    const r = await call(`/api/sellers/seller-SA/seriousness?${alias}=EG`);
    assert.equal(r.status, 200, alias);
    const body = JSON.parse(r.text);
    assert.equal(body.country_code, 'EG', alias);
    assert.equal(body.available, false, alias);
  }
  // Unsupported explicit country is rejected, never echoed with 200.
  let r = await call('/api/sellers/seller-SA/seriousness?country_code=XX');
  assert.equal(r.status, 400);
  assert.equal(JSON.parse(r.text).code, 'country_unsupported');
  // Conflicting aliases are a conflict, in either order.
  for (const path of [
    '/api/sellers/seller-SA/seriousness?country_code=SA&country=EG',
    '/api/sellers/seller-SA/seriousness?country_code=EG&country_code=SA',
    '/api/sold-prices/history?country_code=EG&country=SA&category=cars',
    '/api/sold-prices/history?country=EG&country=SA&category=cars',
    '/api/sold-prices/history?cc=KW&country=SA&category=cars',
  ]) {
    r = await call(path);
    assert.equal(r.status, 400, path);
    assert.equal(JSON.parse(r.text).code, 'country_conflict', path);
  }
  // Gap private gate: a foreign alias is 409, conflicting aliases 400.
  const eg = await mint(db, 'buyer-EG', 'EG');
  r = await call('/api/users/me/seriousness?country=SA', { token: eg });
  assert.equal(r.status, 409);
  r = await call('/api/users/me/seriousness?cc=SA', { token: eg });
  assert.equal(r.status, 409);
  r = await call('/api/users/me/seriousness?country_code=EG&cc=SA', { token: eg });
  assert.equal(r.status, 400);
  r = await call('/api/users/me/seriousness?country=EG', { token: eg });
  assert.equal(r.status, 200);
});

test('account transfer pauses old-country listings (gap + session paths)', async () => {
  const db = makeDb();
  const { call } = harness(db);
  db.prepare(
    'INSERT INTO buy_requests (id,country_code,user_id,title,category_slug,currency_code,status,expires_at,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)',
  ).run('buy-EG', 'EG', 'seller-EG', 'أبحث عن سيارة', 'cars', 'EGP', 'open',
    NOW + 86400000, NOW, NOW);
  const egSeller = await mint(db, 'seller-EG', 'EG');
  let r = await call('/api/users/me', {
    method: 'PUT', token: egSeller,
    body: { account_country_code: 'SA', confirm_country_transfer: true },
  });
  assert.equal(r.status, 200, r.text);
  const body = JSON.parse(r.text);
  assert.equal(body.account_country_transferred, true);
  assert.equal(body.paused_listings, 1);
  assert.equal(
    db.prepare("SELECT status FROM listings WHERE id = 'list-EG'").get().status,
    'paused');
  // The paused listing no longer surfaces in EG browse/detail.
  r = await call('/api/listings?country=EG');
  assert.ok(!r.text.includes('MARKEREG'));
  r = await call('/api/listings/list-EG?country=EG');
  assert.equal(r.status, 404);
  assert.equal(
    db.prepare("SELECT status FROM buy_requests WHERE id = 'buy-EG'").get().status,
    'closed');
  // Other markets untouched.
  assert.equal(
    db.prepare("SELECT status FROM listings WHERE id = 'list-SA'").get().status,
    'active');

  // Session-account D1 store path (phase1 profile update).
  const store = createD1Store(d1Shim(db));
  const updated = await store.updateUserProfile(
    'seller-KW', { country_code: 'QA' }, Date.now());
  assert.equal(updated.country_code, 'QA');
  assert.equal(updated.paused_listings, 1);
  assert.equal(
    db.prepare("SELECT status FROM listings WHERE id = 'list-KW'").get().status,
    'paused');
});

test('broadcast drain: a country wake spends only its own budget', async () => {
  const db = makeDb();
  const { env } = harness(db);
  for (const cc of ['EG', 'SA']) {
    const job = await enqueueBroadcastJob(env.DB, cc, {
      title: `تنبيه ${cc}`, body: 'نص', category: 'broadcast',
      segment: {}, dedupePrefix: `iso-test:${cc}`,
    });
    assert.ok(!('error' in job), cc);
  }
  const r = await processBroadcastJobs(env, env.DB, Date.now(), undefined, 'EG');
  assert.ok(r.processed > 0);
  const egNotifs = db.prepare(
    "SELECT COUNT(*) AS n FROM notifications WHERE country_code = 'EG'").get().n;
  const saNotifs = db.prepare(
    "SELECT COUNT(*) AS n FROM notifications WHERE country_code = 'SA'").get().n;
  assert.ok(egNotifs > 0);
  assert.equal(saNotifs, 0);
  assert.equal(db.prepare(
    "SELECT status FROM notification_broadcast_jobs WHERE country_code = 'SA'",
  ).get().status, 'pending');
});

test('media guest read: unsupported IP country falls back, explicit still 400', async () => {
  const db = makeDb();
  const { call } = harness(db);
  // Guest from outside the seven markets, no explicit country:
  // declared default EG serves EG media (canonical resolveCountry).
  let r = await call('/api/media/media-EG', { cf: 'US' });
  assert.equal(r.status, 200, r.text);
  assert.equal(r.headers.get('x-country-code'), 'EG');
  // ...but never foreign media under the default.
  r = await call('/api/media/media-SA', { cf: 'US' });
  assert.equal(r.status, 404);
  // Explicit unsupported country is still rejected.
  r = await call('/api/media/media-EG?country=XX', { cf: 'US' });
  assert.equal(r.status, 400);
});

test('migration 0076: cross-country child rows abort in the database', () => {
  const db = makeDb();
  const names = db.prepare(
    "SELECT name FROM sqlite_master WHERE type = 'trigger'").all()
    .map((r) => r.name);
  for (const t of ['watches', 'price_alerts', 'recent_views',
    'favorite_folder_items', 'compare_sets', 'giveaway_claims',
    'seller_entity_members', 'share_opens', 'phone_verifications',
    'seriousness_appeals', 'store_slug_history', 'reel_views']) {
    assert.ok(names.some((n) => n.startsWith(`trg_${t}_`)), t);
  }
  const now = NOW;
  // EG watch on an SA listing: abort. Same-country: pass.
  assert.throws(() => db.prepare(
    'INSERT INTO watches (id,user_id,listing_id,country_code,created_at,updated_at) VALUES (?,?,?,?,?,?)',
  ).run('w-x', 'buyer-EG', 'list-SA', 'EG', now, now), /country_isolation/);
  db.prepare(
    'INSERT INTO watches (id,user_id,listing_id,country_code,created_at,updated_at) VALUES (?,?,?,?,?,?)',
  ).run('w-ok', 'buyer-EG', 'list-EG', 'EG', now, now);
  // SA user cannot be a member of an EG seller entity.
  db.prepare(
    'INSERT INTO seller_entities (id,country_code,owner_id,kind,name,slug,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)',
  ).run('ent-EG', 'EG', 'seller-EG', 'store', 'متجر', 'ent-eg', now, now);
  assert.throws(() => db.prepare(
    'INSERT INTO seller_entity_members (id,entity_id,country_code,user_id,role,status,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)',
  ).run('m-x', 'ent-EG', 'EG', 'buyer-SA', 'member', 'invited', now, now),
  /country_isolation/);
  // Giveaway claim crossing markets: abort.
  assert.throws(() => db.prepare(
    'INSERT INTO giveaway_claims (id,country_code,listing_id,giver_id,claimer_id,status,created_at) VALUES (?,?,?,?,?,?,?)',
  ).run('g-x', 'EG', 'list-SA', 'seller-SA', 'buyer-EG', 'pending', now),
  /country_isolation/);
  // Recent view + compare set + price alert foreign rows: abort.
  assert.throws(() => db.prepare(
    'INSERT INTO recent_views (user_id,listing_id,country_code,viewed_at) VALUES (?,?,?,?)',
  ).run('buyer-EG', 'list-SA', 'EG', now), /country_isolation/);
  assert.throws(() => db.prepare(
    'INSERT INTO compare_sets (user_id,country_code,listing_ids_json,updated_at) VALUES (?,?,?,?)',
  ).run('buyer-SA', 'EG', '[]', now), /country_isolation/);
  assert.throws(() => db.prepare(
    'INSERT INTO price_alerts (id,user_id,listing_id,country_code,created_at,updated_at) VALUES (?,?,?,?,?,?)',
  ).run('pa-x', 'buyer-EG', 'list-SA', 'EG', now, now), /country_isolation/);
  // Update path is fenced too.
  assert.throws(() => db.prepare(
    "UPDATE watches SET country_code = 'SA' WHERE id = 'w-ok'",
  ).run(), /country_isolation/);
});
