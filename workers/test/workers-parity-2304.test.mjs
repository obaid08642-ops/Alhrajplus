// Workers parity 2026-12-24 23:04 lane B: the 5 truly-missing routes of
// 611 (GET/HEAD /, GET /api/, GET /{key}.txt, GET admin market-gap) +
// the phase6 seller_demand syntax break that stopped the router importing.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { handleRequest } from '../src/index.ts';
import { BUILTIN_TEMPLATES } from '../src/phase6-notifications.ts';
import { scoreGaps } from '../src/market-gap.mjs';
import { signSessionJwt, sha256Hex } from '../src/auth.mjs';
import { normalizeArabic } from '../src/logic.mjs';

const KEY = 'parity-2304-signing-key-at-least-32-chars';
const req = (path, init) => new Request(`https://api.invalid${path}`, init);

test('seller_demand template parses with all 6 locales (syntax regression)', () => {
  assert.deepEqual(Object.keys(BUILTIN_TEMPLATES.seller_demand).sort(),
    ['ar', 'bn', 'en', 'fr', 'hi', 'ur']);
  for (const pair of Object.values(BUILTIN_TEMPLATES.seller_demand)) {
    assert.equal(pair.length, 2);
    assert.ok(pair[1].includes('{count}') && pair[1].includes('{term}'));
  }
});

test('GET/HEAD / and GET /api/ root parity, no-store, 405 otherwise', async () => {
  const root = await handleRequest(req('/'), {});
  assert.equal(root.status, 200);
  assert.equal(root.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await root.json(),
    { status: 'ok', service: 'alhrajplus-workers', docs: '/docs/api' });
  const head = await handleRequest(req('/', { method: 'HEAD' }), {});
  assert.equal(head.status, 200);
  assert.equal(await head.text(), '');
  const api = await handleRequest(req('/api/'), {});
  assert.equal(api.status, 200);
  assert.deepEqual(await api.json(), { app: 'haraj_plus', status: 'ok',
    version: '1.0', client_contract_version: '2026.08.19.1' });
  const post = await handleRequest(req('/', { method: 'POST' }), {});
  assert.equal(post.status, 405);
});

test('GET /{key}.txt serves only the configured IndexNow key', async () => {
  const env = { INDEXNOW_KEY: 'abcdef0123456789', DEFAULT_COUNTRY: 'EG' };
  const ok = await handleRequest(req('/abcdef0123456789.txt'), env);
  assert.equal(ok.status, 200);
  assert.equal(await ok.text(), 'abcdef0123456789');
  const guess = await handleRequest(req('/0000000000000000.txt'), env);
  assert.equal(guess.status, 404);
  assert.equal(guess.headers.get('cache-control'), 'no-store');
  const unconfigured = await handleRequest(req('/abcdef0123456789.txt'),
    { DEFAULT_COUNTRY: 'EG' });
  assert.equal(unconfigured.status, 404);
  const robots = await handleRequest(req('/robots.txt?country=EG'), env);
  assert.equal(robots.status, 200);
  assert.ok((await robots.text()).toLowerCase().includes('user-agent'));
});

test('scoreGaps ports backend scoring, suppresses small samples', () => {
  const rows = scoreGaps([
    { country_code: 'EG', category: 'cars', city: 'cairo', zero_searches: 9, buy_requests: 2 },
    { country_code: 'EG', category: 'phones', city: '', zero_searches: 2, buy_requests: 0 },
    { country_code: 'EG', category: 'bad', city: '', zero_searches: 'x', buy_requests: null },
  ], [{ country_code: 'EG', category: 'cars', city: 'cairo', active_listings: 0 }], 5, 50);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].demand, 15);
  assert.equal(rows[0].action, 'seed_supply');
  assert.equal(rows[0].gap_score, Math.round(Math.log1p(15) * 1000) / 100);
});

function shim(db) {
  return { prepare(sql) { const s = db.prepare(sql);
    const w = (v) => ({ bind: (...m) => w([...v, ...m]),
      async all() { return { results: s.all(...v.map((x) => x ?? null)).map((r) => ({ ...r })) }; },
      async first() { const r = s.get(...v.map((x) => x ?? null)); return r ? { ...r } : null; },
      async run() { const i = s.run(...v.map((x) => x ?? null)); return { meta: { changes: Number(i.changes) } }; } });
    return w([]); },
    async batch(a) { const o = []; for (const s of a) o.push(await s.run()); return o; } };
}

async function makeEnv() {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  for (const f of readdirSync(new URL('../migrations/', import.meta.url))
      .filter((f) => f.endsWith('.sql')).sort()) {
    db.exec(readFileSync(new URL(`../migrations/${f}`, import.meta.url), 'utf8'));
  }
  const now = Date.now(), ins = (s, ...v) => db.prepare(s).run(...v);
  for (const cc of ['EG', 'SA']) {
    const lc = cc.toLowerCase();
    ins('INSERT INTO categories (id,country_code,slug,name_ar,created_at,updated_at) VALUES (?,?,?,?,?,?)',
      `cat-${lc}`, cc, 'vehicles', 'مركبات', now, now);
    ins("INSERT INTO locations (id,country_code,parent_id,level,slug,name_ar,created_at,updated_at) VALUES (?,?,NULL,'adm2',?,?,?,?)",
      `city-${lc}`, cc, `city-${lc}`, `city-${lc}`, now, now);
    for (const [id, role] of [[`admin-${lc}`, 'admin'], [`mod-${lc}`, 'moderator'], [`buyer-${lc}`, 'user']]) {
      ins('INSERT INTO users (id,country_code,display_name,role,status,created_at,updated_at) VALUES (?,?,?,?,?,?,?)',
        id, cc, id, role, 'active', now, now);
    }
    for (let i = 0; i < 6; i++) {
      ins('INSERT INTO demand_events (id,country_code,category,city,term,searcher_hash,created_at) VALUES (?,?,?,?,?,?,?)',
        `de-${lc}-${i}`, cc, 'vehicles', `city-${lc}`, 'toyota', `hash-${lc}-${i}`, now);
    }
  }
  // EG supply: 1 active vehicle in city-eg (discounts, not seed_supply).
  ins('INSERT INTO listings (id,country_code,seller_id,category_id,city_id,slug,title,description,title_norm,desc_norm,price_minor,currency_code,status,sort_at,published_at,expires_at,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
    'l-eg', 'EG', 'buyer-eg', 'cat-eg', 'city-eg', 'l-eg', 'سيارة', 'وصف',
    normalizeArabic('سيارة'), normalizeArabic('وصف'), 1000, 'EGP', 'active',
    now, now, now + 86400000, now, now);
  const tokens = {};
  for (const [name, sub, cc, role] of [['admin', 'admin-eg', 'EG', 'admin'],
      ['mod', 'mod-eg', 'EG', 'moderator'], ['user', 'buyer-eg', 'EG', 'user']]) {
    const sid = crypto.randomUUID();
    const tok = await signSessionJwt({ sub, country: cc, role, sid }, KEY, { nowMs: now });
    ins('INSERT INTO sessions (id,user_id,token_hash,refresh_hash,created_at,last_used_at,expires_at) VALUES (?,?,?,?,?,?,?)',
      sid, sub, await sha256Hex(tok), await sha256Hex(tok + ':r'), now, now, now + 86400000);
    tokens[name] = tok;
  }
  return { env: { DB: shim(db), SESSION_SIGNING_KEY: KEY, JWT_SECRET: KEY,
    DEFAULT_COUNTRY: 'EG', ENVIRONMENT: 'test' }, tokens };
}

test('market-gap: admin-only, country-isolated, honest scope', async () => {
  const { env, tokens } = await makeEnv();
  const get = (path, tok) => handleRequest(req(path,
    tok ? { headers: { authorization: `Bearer ${tok}` } } : {}), env);
  assert.equal((await get('/api/admin/reports/market-gap?country=EG')).status, 401);
  assert.equal((await get('/api/admin/reports/market-gap?country=EG', tokens.user)).status, 403);
  assert.equal((await get('/api/admin/reports/market-gap?country=EG', tokens.mod)).status, 403);
  const res = await get('/api/admin/reports/market-gap?country=EG', tokens.admin);
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.country_code, 'EG');
  assert.equal(body.scope,
    'demand_events_14d_plus_open_buy_requests_vs_active_listings');
  assert.equal(body.rows.length, 1);
  assert.equal(body.rows[0].category, 'vehicles');
  assert.equal(body.rows[0].zero_searches, 6);
  assert.equal(body.rows[0].active_listings, 1);
  assert.ok(!JSON.stringify(body).includes('SA'));
  const bad = await get('/api/admin/reports/market-gap?country=EG&min_demand=0', tokens.admin);
  assert.equal(bad.status, 400);
  const suppressed = await get(
    '/api/admin/reports/market-gap?country=EG&min_demand=100', tokens.admin);
  assert.deepEqual((await suppressed.json()).rows, []);
});
