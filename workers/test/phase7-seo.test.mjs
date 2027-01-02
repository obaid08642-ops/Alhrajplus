// Phase 7 gate: SEO/snapshots/cache, country isolation adversarial.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { handlePhase7Route, generateSnapshots, PHASE7_ROUTES } from '../src/phase7-seo.ts';
import { normalizeArabic } from '../src/logic.mjs';
import { signSessionJwt, sha256Hex } from '../src/auth.mjs';
const KEY = 'test-signing-key-phase7-seo-suite';
let currentDb = null;
function d1Shim(db) {
  return { prepare(sql) { const stmt = db.prepare(sql);
    const wrap = (v) => ({ bind: (...m) => wrap([...v, ...m]),
      async all() { return { results: stmt.all(...v.map((x) => x ?? null)).map((r) => ({ ...r })) }; },
      async first() { const r = stmt.get(...v.map((x) => x ?? null)); return r ? { ...r } : null; },
      async run() { const i = stmt.run(...v.map((x) => x ?? null)); return { meta: { changes: Number(i.changes) } }; } });
    return wrap([]); },
    async batch(s) { const o = []; for (const x of s) o.push(await x.run()); return o; } };
}
function makeEnv() {
  const db = new DatabaseSync(':memory:'); currentDb = db;
  db.exec('PRAGMA foreign_keys = ON');
  for (const f of readdirSync(new URL('../migrations/', import.meta.url)).filter((x) => x.endsWith('.sql')).sort())
    db.exec(readFileSync(new URL(`../migrations/${f}`, import.meta.url), 'utf8'));
  const now = Date.now(); const ins = (s, ...v) => db.prepare(s).run(...v);
  ins("INSERT OR IGNORE INTO countries VALUES ('EG','مصر','Egypt','EGP','+20',1,1,?,?)", now, now);
  ins("INSERT OR IGNORE INTO countries VALUES ('SA','السعودية','Saudi','SAR','+966',1,0,?,?)", now, now);
  for (const cc of ['EG', 'SA']) {
    ins('INSERT INTO categories (id,country_code,slug,name_ar,created_at,updated_at) VALUES (?,?,?,?,?,?)',
      `cat-${cc}`, cc, 'vehicles', 'مركبات', now, now);
    ins("INSERT INTO locations (id,country_code,parent_id,level,slug,name_ar,created_at,updated_at) VALUES (?,?,NULL,'adm1',?,?,?,?)",
      `region-${cc}`, cc, 'region', 'المنطقة', now, now);
    ins("INSERT INTO locations (id,country_code,parent_id,level,slug,name_ar,created_at,updated_at) VALUES (?,?,?,'adm2',?,?,?,?)",
      `city-${cc}`, cc, `region-${cc}`, 'capital', 'العاصمة', now, now);
    ins('INSERT INTO users (id,country_code,display_name,email,phone_e164,role,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)',
      `u-${cc}`, cc, cc, `u@${cc}.test`, cc === 'EG' ? '+201000000001' : '+966500000001', 'user', now, now);
    ins('INSERT INTO listings (id,country_code,seller_id,category_id,city_id,slug,title,description,title_norm,desc_norm,price_minor,currency_code,status,sort_at,published_at,expires_at,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
      `l-${cc}`, cc, `u-${cc}`, `cat-${cc}`, `city-${cc}`, `car-${cc.toLowerCase()}`,
      cc === 'EG' ? 'سيارة مصرية' : 'سيارة سعودية', 'وصف', normalizeArabic('سيارة'), normalizeArabic('وصف'),
      500000, cc === 'EG' ? 'EGP' : 'SAR', 'active', now, now, now + 86400000, now, now);
  }
  ins('INSERT INTO users (id,country_code,display_name,email,phone_e164,role,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)',
    'admin-EG', 'EG', 'a', 'a@eg.test', '+201000000009', 'admin', now, now);
  ins('INSERT INTO seo_guides (country_code,slug,title,body,updated_at) VALUES (?,?,?,?,?)', 'EG', 'buy-car', 'دليل مصر', 'نص', now);
  const r2 = new Map();
  const env = { DB: d1Shim(db), SESSION_SIGNING_KEY: KEY, PUBLIC_SITE_URL: 'https://example.test',
    MEDIA: { async put(k, v) { r2.set(k, v); }, async get(k) { return r2.get(k) ?? null; } } };
  return { db, env, r2 };
}
const call = (env, path, opts = {}) => {
  const req = new Request(`https://example.test${path}`, opts);
  return handlePhase7Route(req, env, new URL(req.url));
};
async function adminToken(db) {
  const sid = crypto.randomUUID(); const now = Date.now();
  const tok = await signSessionJwt({ sub: 'admin-EG', country: 'EG', role: 'admin', sid }, KEY, { nowMs: now });
  db.prepare('INSERT INTO sessions (id,user_id,token_hash,refresh_hash,created_at,last_used_at,expires_at) VALUES (?,?,?,?,?,?,?)')
    .run(sid, 'admin-EG', await sha256Hex(tok), await sha256Hex(tok + ':r'), now, now, now + 86400000);
  return tok;
}

test('route inventory: 70 owned (incl. S20 sellers sitemap x2) + 6 phase2-owned = 76', () => {
  assert.equal(PHASE7_ROUTES.length, 70);
});
test('listing HTML: price in initial HTML, canonical country, foreign 404', async () => {
  const { env } = makeEnv();
  const res = await call(env, '/eg/listing/car-eg');
  assert.equal(res.status, 200);
  const body = await res.text();
  assert.match(body, /سيارة مصرية/); assert.match(body, /EGP/);
  assert.match(body, /https:\/\/example\.test\/eg\/listing\/car-eg/);
  assert.equal(res.headers.get('cache-control').includes('public'), true);
  assert.equal((await call(env, '/eg/listing/car-sa')).status, 404);
  assert.equal((await call(env, '/sa/listing/car-eg')).status, 404);
  const conflict = await call(env, '/eg/listing/car-eg?country=SA');
  assert.equal(conflict.status, 400);
});
test('category/city/sitemap/feed/robots/llms per country, no cross leak', async () => {
  const { env } = makeEnv();
  const cat = await (await call(env, '/eg/category/vehicles')).text();
  assert.match(cat, /car-eg/); assert.doesNotMatch(cat, /car-sa/);
  const sm = await (await call(env, '/eg/sitemap.xml')).text();
  assert.match(sm, /\/eg\/sitemaps\/listings\/1\.xml/); assert.doesNotMatch(sm, /\/sa\/sitemaps/);
  const part = await (await call(env, '/eg/sitemaps/listings/1.xml')).text();
  assert.match(part, /car-eg/); assert.doesNotMatch(part, /car-sa/);
  const robots = await (await call(env, '/robots.txt')).text();
  assert.match(robots, /Sitemap: https:\/\/example\.test\/eg\/sitemap\.xml/);
  assert.match(robots, /Sitemap: https:\/\/example\.test\/sa\/sitemap\.xml/);
  const feed = await (await call(env, '/eg/feed.xml')).text();
  assert.match(feed, /car-eg/); assert.doesNotMatch(feed, /car-sa/);
  // Country-home canonical has no trailing slash (/{cc}/ redirects):
  // feed channel link and llms country links must use /{cc} exactly.
  assert.match(feed, /<link>https:\/\/example\.test\/eg<\/link>/);
  assert.doesNotMatch(feed, /example\.test\/eg\/</);
  const llms = await (await call(env, '/llms.txt')).text();
  assert.match(llms, /country isolation/i);
  assert.match(llms, /\[EG\]\(https:\/\/example\.test\/eg\)/);
  assert.doesNotMatch(llms, /example\.test\/(?:eg|sa)\/\)/);
  const guide = await call(env, '/sa/guides/buy-car');
  assert.equal(guide.status, 404);
});
test('etag 304 + private cache when country not explicit', async () => {
  const { env } = makeEnv();
  const first = await call(env, '/eg/category/vehicles');
  const etag = first.headers.get('etag'); assert.ok(etag);
  const second = await call(env, '/eg/category/vehicles', { headers: { 'if-none-match': etag } });
  assert.equal(second.status, 304);
  const implicit = await call(env, '/category/vehicles');
  assert.match(implicit.headers.get('cache-control'), /private/);
});
test('agent search + mcp country scoped; unsupported country rejected', async () => {
  const { env } = makeEnv();
  const res = await (await call(env, '/api/agent/search?country=EG&q=سيارة')).json();
  assert.equal(res.listings.length, 1); assert.equal(res.listings[0].country_code, 'EG');
  assert.equal((await call(env, '/api/agent/search?country=XX')).status, 400);
  const mcp = await (await call(env, '/api/mcp', { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call',
      params: { name: 'search_listings', arguments: { country: 'SA', q: 'سيارة' } } }) })).json();
  assert.equal(mcp.result.listings[0].country_code, 'SA');
});
test('indexnow honest unconfigured, then submitted with key (mocked fetch)', async () => {
  const { db, env } = makeEnv();
  const tok = await adminToken(db);
  const head = { authorization: `Bearer ${tok}`, 'content-type': 'application/json' };
  const keyRes = await (await call(env, '/api/seo/indexnow/key?country=EG')).json();
  assert.equal(keyRes.configured, false);
  const un = await (await call(env, '/api/seo/indexnow/resubmit-all',
    { method: 'POST', headers: head, body: JSON.stringify({ country: 'EG' }) })).json();
  assert.equal(un.configured, false); assert.equal(un.submitted, 0); assert.ok(un.queued >= 1);
  env.INDEXNOW_KEY = 'testindexnowkey123';
  const orig = globalThis.fetch;
  globalThis.fetch = async () => new Response('', { status: 202 });
  try {
    const done = await (await call(env, '/api/seo/indexnow/resubmit-all',
      { method: 'POST', headers: head, body: JSON.stringify({ country: 'EG' }) })).json();
    assert.equal(done.configured, true); assert.ok(done.submitted >= 1);
  } finally { globalThis.fetch = orig; }
  const rows = db.prepare("SELECT status FROM indexnow_submissions WHERE country_code='EG'").all();
  assert.ok(rows.every((r) => r.status === 'submitted'));
  assert.equal(db.prepare("SELECT COUNT(*) n FROM indexnow_submissions WHERE country_code='SA'").get().n, 0);
});
test('snapshots to R2 country-prefixed + admin settings', async () => {
  const { db, env, r2 } = makeEnv();
  const out = await generateSnapshots(env, 'EG', 'https://example.test');
  assert.equal(out.generated, 1);
  assert.ok([...r2.keys()].every((k) => k.startsWith('snapshots/eg/')));
  assert.match([...r2.values()][0], /EGP/);
  const tok = await adminToken(db);
  const head = { authorization: `Bearer ${tok}`, 'content-type': 'application/json' };
  const saved = await call(env, '/api/admin/seo', { method: 'POST', headers: head,
    body: JSON.stringify({ settings: { site_title: 'شاري مصر' } }) });
  assert.equal(saved.status, 200);
  const got = await (await call(env, '/api/admin/seo', { headers: head })).json();
  assert.equal(got.settings.site_title, 'شاري مصر'); assert.equal(got.snapshots.count, 1);
  assert.equal((await call(env, '/api/admin/seo')).status, 401);
});
test('well-known honest unconfigured + openapi + owned-elsewhere null', async () => {
  const { env } = makeEnv();
  assert.deepEqual(await (await call(env, '/.well-known/assetlinks.json')).json(), []);
  const aasa = await (await call(env, '/.well-known/apple-app-site-association')).json();
  assert.equal(aasa.configured, false);
  assert.match(JSON.stringify(await (await call(env, '/openapi.json')).json()), /search/);
  assert.equal(await call(env, '/api/follow/category/vehicles', { method: 'POST' }), null);
  assert.equal(await call(env, '/api/ai/suggest-category', { method: 'POST' }), null);
});
