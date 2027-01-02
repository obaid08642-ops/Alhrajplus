// Full-source audit 2026-12-22 Task B: dynamic sweep of EVERY contract
// route (611) against real SQLite with ALL migrations applied, seeded
// EG+SA, called as EG user / EG admin / guest. Guards:
//  * no route answers 500 or throws for any of the three callers;
//  * a guest never gets 2xx from an /api/admin/ route;
//  * honest 501s stay inside the known not-yet-migrated allowlist
//    (shrinks as gap routes land; growing it needs a deliberate edit);
//  * generic not_found 404s stay inside the known allowlist (SEO
//    param-shaped routes 404 on the probe's placeholder params, plus
//    the remaining unmigrated routes named below).
// Plus DB-level country isolation for migration 0030 and API-level
// EG/SA isolation on browse/detail/favorite.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { handleRequest } from '../src/index.ts';
import { signSessionJwt, sha256Hex } from '../src/auth.mjs';
import { normalizeArabic } from '../src/logic.mjs';

const KEY = 'taskb-session-signing-key-at-least-32-chars';
const migDir = new URL('../migrations/', import.meta.url);
const migFiles = readdirSync(migDir).filter((f) => f.endsWith('.sql')).sort();
const routes = JSON.parse(
  readFileSync(new URL('../contracts/routes.json', import.meta.url), 'utf8')).routes;

function d1Shim(db) {
  return {
    prepare(sql) {
      const stmt = db.prepare(sql);
      const wrap = (values) => ({
        bind: (...more) => wrap([...values, ...more]),
        async all() { return { results: stmt.all(...values.map((v) => v ?? null)).map((r) => ({ ...r })) }; },
        async first() { const r = stmt.get(...values.map((v) => v ?? null)); return r ? { ...r } : null; },
        async run() { const i = stmt.run(...values.map((v) => v ?? null)); return { meta: { changes: Number(i.changes), last_row_id: Number(i.lastInsertRowid) } }; },
      });
      return wrap([]);
    },
    async batch(stmts) { const out = []; for (const s of stmts) out.push(await s.run()); return out; },
    async exec(sql) { db.exec(sql); return { count: 0, duration: 0 }; },
  };
}
const envFor = (db) => ({
  DB: d1Shim(db), SESSION_SIGNING_KEY: KEY, JWT_SECRET: KEY,
  MFA_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString('base64'),
  KYC_DOC_ENCRYPTION_KEY: Buffer.alloc(32, 9).toString('base64'),
  DEFAULT_COUNTRY: 'EG', ENVIRONMENT: 'test',
  CRON_SECRET: 'taskb-cron-secret-123456',
});

let templateBuf = null;
let templateTokens = null;
async function makeEnv() {
  if (templateBuf) {
    const db = new DatabaseSync(':memory:');
    db.deserialize(templateBuf);
    db.exec('PRAGMA foreign_keys = ON');
    return { db, env: envFor(db), tokens: templateTokens };
  }
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  for (const f of migFiles) db.exec(readFileSync(new URL(f, migDir), 'utf8'));
  const now = Date.now();
  const ins = (sql, ...v) => db.prepare(sql).run(...v);
  for (const cc of ['EG', 'SA']) {
    const lc = cc.toLowerCase();
    ins('INSERT INTO categories (id,country_code,parent_id,slug,name_ar,created_at,updated_at) VALUES (?,?,NULL,?,?,?,?)',
      `cat-${lc}`, cc, 'vehicles', 'مركبات', now, now);
    ins("INSERT INTO locations (id,country_code,parent_id,level,slug,name_ar,created_at,updated_at) VALUES (?,?,NULL,'adm1',?,?,?,?)",
      `region-${lc}`, cc, `region-${lc}`, `region-${lc}`, now, now);
    ins("INSERT INTO locations (id,country_code,parent_id,level,slug,name_ar,created_at,updated_at) VALUES (?,?,?,'adm2',?,?,?,?)",
      `city-${lc}`, cc, `region-${lc}`, `city-${lc}`, `city-${lc}`, now, now);
    for (const [id, role] of [[`seller-${lc}`, 'user'], [`buyer-${lc}`, 'user'],
      [`admin-${lc}`, 'admin'], [`mod-${lc}`, 'moderator']]) {
      ins('INSERT INTO users (id,country_code,display_name,role,status,created_at,updated_at) VALUES (?,?,?,?,?,?,?)',
        id, cc, id, role, 'active', now, now);
    }
    ins('INSERT INTO listings (id,country_code,seller_id,category_id,city_id,slug,title,description,title_norm,desc_norm,price_minor,currency_code,price_type,status,contact_hidden,show_phone,sort_at,published_at,expires_at,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
      `l-${lc}`, cc, `seller-${lc}`, `cat-${lc}`, `city-${lc}`, `l-${lc}`,
      `سيارة ${cc}`, 'وصف', normalizeArabic('سيارة'), normalizeArabic('وصف'),
      1000, cc === 'EG' ? 'EGP' : 'SAR', 'fixed', 'active', 0, 1,
      now, now, now + 86400000, now, now);
  }
  const tokens = {};
  for (const [name, sub, cc, role] of [['user', 'buyer-eg', 'EG', 'user'],
    ['admin', 'admin-eg', 'EG', 'admin'], ['saUser', 'buyer-sa', 'SA', 'user']]) {
    const sid = crypto.randomUUID();
    const tok = await signSessionJwt({ sub, country: cc, role, sid }, KEY, { nowMs: now });
    ins('INSERT INTO sessions (id,user_id,token_hash,refresh_hash,created_at,last_used_at,expires_at) VALUES (?,?,?,?,?,?,?)',
      sid, sub, await sha256Hex(tok), await sha256Hex(tok + ':r'), now, now, now + 86400000);
    tokens[name] = tok;
  }
  templateBuf = db.serialize();
  templateTokens = tokens;
  return { db, env: envFor(db), tokens };
}

const PARAM = {
  listing_id: 'l-eg', lid: 'l-eg', listing_ref: 'l-eg', slug: 'l-eg',
  seller_id: 'seller-eg', uid: 'buyer-eg', user_id: 'buyer-eg',
  vouched_id: 'seller-eg', category: 'vehicles', category_key: 'vehicles',
  make_slug: 'toyota', model_slug: 'corolla', loc_id: 'city-eg',
  page: 'home', name: 'test', kind: 'listing', scope: 'seller',
  side: 'buy', shard: '0', sector_key: 'vehicles', word: 'test', key: 'test',
};
const fillPath = (path) =>
  path.replace(/\{(\w+)(?::[^}]*)?\}/g, (_, n) => PARAM[n] ?? `x-${n}`);

async function call(route, who) {
  const { env, tokens } = await makeEnv();
  let method = route.method;
  if (method === 'API_ROUTE' || method === 'WEBSOCKET') method = 'GET';
  const path = fillPath(route.path);
  const headers = { 'content-type': 'application/json' };
  if (who !== 'guest') headers.authorization = `Bearer ${tokens[who]}`;
  if (route.method === 'WEBSOCKET') { headers.upgrade = 'websocket'; headers.connection = 'Upgrade'; }
  const init = { method, headers };
  if (!['GET', 'HEAD'].includes(method)) init.body = JSON.stringify({});
  const res = await handleRequest(
    new Request(`https://api.invalid${path}?country=EG`, init), env);
  return { status: res.status, text: (await res.text()).slice(0, 300) };
}

// Known honest-501 routes at audit time (gap-route slices land these;
// the set may only shrink without a deliberate edit here).
const KNOWN_501 = new Set([
  'POST /api/push/register', 'DELETE /api/push/unregister',
  'POST /api/push/unregister', 'PUT /api/users/me',
  'POST /api/users/me/licence-declaration',
  'DELETE /api/users/me/licence-declaration',
  'GET /api/users/me/notifications/settings',
  'PUT /api/users/me/notifications/settings',
  'GET /api/users/me/seriousness', 'POST /api/users/me/seriousness/appeals',
  'GET /api/users/me/trust', 'GET /api/users/me/verification',
  'POST /api/listings/risk-preview', 'POST /api/cron/scheduled-renews',
  'GET /api/price-alerts', 'POST /api/price-alerts/{listing_id}',
  'DELETE /api/price-alerts/{listing_id}', 'POST /api/watches',
  'GET /api/watches', 'DELETE /api/watches/{listing_id}',
  'POST /api/locations/admin/nodes',
  'PATCH /api/locations/admin/nodes/{loc_id}',
  'DELETE /api/locations/admin/nodes/{loc_id}',
  'POST /api/locations/admin/import-seed', 'POST /api/locations/admin/import',
  // final-routes: deliberately deleted alias/stub routes in the
  // historical 611 contract; unhandled dispatch answers 501.
  'POST /api/media/upload', 'POST /api/admin/data-integrity/fix',
  'POST /api/admin/reports/{rid}/close',
]);
// Generic not_found on probe params: SEO param-shaped routes (numeric
// sitemap page / real city+guide+static slugs 404 honestly on
// placeholders) + remaining unmigrated routes.
const KNOWN_GENERIC_404 = new Set([
  'GET /api/auth/snapchat/callback-redirect',
  'GET /api/auth/x/callback-redirect', 'GET /', 'GET /api/',
  'GET /api/listings/{listing_id}/why-we-warn',
  'GET /api/sellers/{seller_id}/seriousness', 'GET /api/sold-prices/history',
  'POST /api/tools/finance-calculator', 'GET /{key}.txt',
  'DELETE /api/notification-mutes/{scope}/{target_id}',
  'GET /api/notification-mutes/{scope}/{target_id}',
  'POST /api/notifications/{nid}/read', 'POST /api/shares/{share_id}/open',
  'API_ROUTE /api/sitemaps/landings/{page}.xml',
  'API_ROUTE /api/sitemaps/listings-index/{shard}.xml',
  'API_ROUTE /api/sitemaps/listings/{page}.xml',
  'GET /api/static-pages/{slug}', 'GET /city/{slug}',
  'GET /city/{slug}/jobs/{sector_key}',
  'GET /city/{slug}/market/{category}/{make_slug}/{model_slug}',
  'GET /city/{slug}/model/{category}/{make_slug}/{model_slug}',
  'GET /city/{slug}/{category_key}', 'GET /guides/{slug}',
  // Probe slug 'l-eg' is not a seeded city: honest soft-404
  // (route itself fixed post-754; it was shadowed by market/model).
  'GET /market/city/{slug}/{category_key}',
  'API_ROUTE /sitemaps/landings/{page}.xml',
  'API_ROUTE /sitemaps/listings-index/{shard}.xml',
  'API_ROUTE /sitemaps/listings/{page}.xml', 'HEAD /',
  'GET /api/locations/admin/overview', 'GET /api/locations/admin/nodes',
  'GET /api/locations/cache/stats',
  // S24/U-064: debug endpoints deliberately removed from Workers;
  // the 611-route contract snapshot is historical Python truth.
  'GET /api/debug/db-check', 'GET /api/debug/listings-raw',
  // final-routes: deliberately deleted routes (404).
  'POST /api/auth/google', 'GET /api/cloudinary/signature',
  'GET /api/locations/countries',
]);

test('all 611 contract routes: no 500, guest never 2xx on admin, gaps allowlisted', async () => {
  assert.equal(routes.length, 611);
  const problems = [];
  for (const route of routes) {
    const label = `${route.method} ${route.path}`;
    const seen = {};
    for (const who of ['user', 'admin', 'guest']) {
      const r = await call(route, who);
      seen[who] = r;
      if (r.status >= 500 && r.status !== 501 && r.status !== 503) {
        problems.push(`${label} as ${who} -> ${r.status} ${r.text}`);
      }
      if (who === 'guest' && route.path.includes('/admin/')
          && r.status >= 200 && r.status < 300) {
        problems.push(`${label} guest admin 2xx ${r.status}`);
      }
      if (who !== 'guest' && r.status === 501 && !KNOWN_501.has(label)) {
        problems.push(`${label} as ${who} unexpected 501`);
      }
    }
    const user = seen.user;
    const admin = seen.admin;
    if (user.status === 404 && admin.status === 404
        && user.text.includes('"code":"not_found"')
        && !KNOWN_GENERIC_404.has(label)) {
      problems.push(`${label} unexpected generic 404`);
    }
  }
  assert.deepEqual(problems, []);
});

test('API country isolation: EG browse/detail/favorite never touch SA listing', async () => {
  const { env, tokens } = await makeEnv();
  const get = (path, tok) => handleRequest(new Request(`https://api.invalid${path}`, {
    headers: tok ? { authorization: `Bearer ${tok}` } : {},
  }), env);
  const browse = await get('/api/listings?country=EG');
  assert.equal(browse.status, 200);
  const browseText = await browse.text();
  assert.ok(browseText.includes('l-eg'));
  assert.ok(!browseText.includes('l-sa'));
  const detailCross = await get('/api/listings/l-sa?country=EG');
  assert.equal(detailCross.status, 404);
  const fav = await handleRequest(new Request(
    'https://api.invalid/api/favorites/l-sa?country=EG', {
      method: 'POST',
      headers: { authorization: `Bearer ${tokens.user}`, 'content-type': 'application/json' },
      body: '{}',
    }), env);
  assert.ok(fav.status >= 400, `cross-country favorite -> ${fav.status}`);
});

test('DB country isolation (0030): cross-country user-owned rows blocked', async () => {
  const { db } = await makeEnv();
  const now = Date.now();
  const blocked = (sql, ...v) => assert.throws(
    () => db.prepare(sql).run(...v), /country_isolation/, sql);
  // SA seller on an EG listing.
  blocked(`INSERT INTO listings (id,country_code,seller_id,category_id,city_id,slug,title,description,title_norm,desc_norm,price_minor,currency_code,price_type,status,sort_at,published_at,expires_at,created_at,updated_at)
    VALUES ('l-x','EG','seller-sa','cat-eg','city-eg','l-x','title x','desc x','t','d',100,'EGP','fixed','active',?,?,?, ?,?)`,
    now, now, now + 86400000, now, now);
  // SA participant in an EG conversation; SA reaction on an EG message.
  db.prepare(`INSERT INTO conversations (id,country_code,listing_id,created_at,updated_at)
    VALUES ('c-eg','EG','l-eg',?,?)`).run(now, now);
  blocked(`INSERT INTO conversation_participants (conversation_id,user_id,role,joined_at)
    VALUES ('c-eg','buyer-sa','buyer',?)`, now);
  db.prepare(`INSERT INTO messages (id,country_code,conversation_id,sender_id,seq,client_msg_id,body,created_at)
    VALUES ('m-eg','EG','c-eg','buyer-eg',1,'cm-12345678','hi',?)`).run(now);
  blocked(`INSERT INTO message_reactions (message_id,user_id,emoji,created_at)
    VALUES ('m-eg','buyer-sa','x',?)`, now);
  // User-owned rows carrying a foreign country.
  blocked(`INSERT INTO push_subscriptions (id,user_id,country_code,platform,endpoint,keys_json,created_at,last_seen_at)
    VALUES ('p1','buyer-eg','SA','web','https://push.invalid/1','{}',?,?)`, now, now);
  blocked(`INSERT INTO notification_mutes (user_id,country_code,scope,target_id,created_at)
    VALUES ('buyer-eg','SA','seller','seller-eg',?)`, now);
  blocked(`INSERT INTO shared_collections (id,country_code,owner_id,title,created_at,updated_at)
    VALUES ('sc1','SA','buyer-eg','t',?,?)`, now, now);
  blocked(`INSERT INTO kyc_submissions (id,user_id,country_code,document_type,consent_version,created_at,updated_at)
    VALUES ('k1','buyer-eg','SA','passport','v1',?,?)`, now, now);
  // Same-country writes still work.
  db.prepare(`INSERT INTO conversation_participants (conversation_id,user_id,role,joined_at)
    VALUES ('c-eg','buyer-eg','buyer',?)`).run(now);
  db.prepare(`INSERT INTO push_subscriptions (id,user_id,country_code,platform,endpoint,keys_json,created_at,last_seen_at)
    VALUES ('p2','buyer-eg','EG','web','https://push.invalid/2','{}',?,?)`).run(now, now);
});
