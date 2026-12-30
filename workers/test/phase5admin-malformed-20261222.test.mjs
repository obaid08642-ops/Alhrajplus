// Phase 5 admin malformed-input hardening (2026-12-22 audit): admin
// actions fail closed on malformed ids/countries/config, never partially
// apply, and valid flows keep working. Real SQLite + real migrations.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { handlePhase5AdminRoute } from '../src/phase5-admin.ts';
import { normalizeArabic } from '../src/logic.mjs';
import { signSessionJwt, sha256Hex } from '../src/auth.mjs';

const KEY = 'test-signing-key-phase5-admin-malformed';
let currentDb = null;

function d1Shim(db) {
  return {
    prepare(sql) {
      const stmt = db.prepare(sql);
      const wrap = (values) => ({
        bind: (...more) => wrap([...values, ...more]),
        async all() { return { results: stmt.all(...values.map((v) => v ?? null)).map((r) => ({ ...r })) }; },
        async first() { const row = stmt.get(...values.map((v) => v ?? null)); return row ? { ...row } : null; },
        async run() { const info = stmt.run(...values.map((v) => v ?? null)); return { meta: { changes: Number(info.changes) } }; },
      });
      return wrap([]);
    },
    async batch(stmts) { const out = []; for (const s of stmts) out.push(await s.run()); return out; },
  };
}

function makeDb() {
  const db = new DatabaseSync(':memory:');
  currentDb = db;
  db.exec('PRAGMA foreign_keys = ON');
  const files = readdirSync(new URL('../migrations/', import.meta.url))
    .filter((f) => f.endsWith('.sql')).sort();
  for (const file of files) {
    db.exec(readFileSync(new URL(`../migrations/${file}`, import.meta.url), 'utf8'));
  }
  const now = Date.now();
  const ins = (sql, ...v) => db.prepare(sql).run(...v);
  ins("INSERT OR IGNORE INTO countries VALUES ('EG','مصر','Egypt','EGP','+20',1,1,?,?)", now, now);
  ins("INSERT OR IGNORE INTO countries VALUES ('SA','السعودية','Saudi Arabia','SAR','+966',1,0,?,?)", now, now);
  for (const cc of ['EG', 'SA']) {
    ins('INSERT INTO categories (id,country_code,slug,name_ar,created_at,updated_at) VALUES (?,?,?, ?,?,?)',
      `cat-${cc.toLowerCase()}`, cc, 'vehicles', 'مركبات', now, now);
    ins("INSERT INTO locations (id,country_code,level,slug,name_ar,created_at,updated_at) VALUES (?,?,'city',?,?,?,?)",
      `city-${cc.toLowerCase()}`, cc, 'capital', 'العاصمة', now, now);
  }
  let phoneSeq = 0;
  for (const [id, cc, email, role] of [
    ['admin-eg', 'EG', 'admin@eg.test', 'admin'],
    ['mod-eg', 'EG', 'mod@eg.test', 'moderator'],
    ['u-eg', 'EG', 'user@eg.test', 'user'],
    ['u-sa', 'SA', 'user@sa.test', 'user'],
  ]) {
    ins('INSERT INTO users (id,country_code,display_name,email,phone_e164,role,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)',
      id, cc, id, email, `+2010000000${phoneSeq++}`, role, now, now);
  }
  return db;
}

function seedListing(db, over = {}) {
  const now = Date.now();
  const row = { id: 'l-eg-1', country_code: 'EG', seller_id: 'u-eg',
    status: 'pending_review', is_demo: 0, ...over };
  const cc = row.country_code.toLowerCase();
  db.prepare(
    'INSERT INTO listings (id,country_code,seller_id,category_id,city_id,slug,title,description,title_norm,desc_norm,' +
    'price_minor,currency_code,status,sort_at,published_at,expires_at,boosted_until,is_demo,created_at,updated_at) ' +
    'VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
  ).run(row.id, row.country_code, row.seller_id, `cat-${cc}`, `city-${cc}`, row.id,
    'سيارة للبيع', 'وصف كافٍ للإعلان هنا', normalizeArabic('سيارة للبيع'),
    normalizeArabic('وصف'), 100000, row.country_code === 'EG' ? 'EGP' : 'SAR',
    row.status, now, now, now + 3_600_000, null, row.is_demo, now, now);
  return row;
}

async function token(sub, country, role) {
  const sid = crypto.randomUUID();
  const now = Date.now();
  const tok = await signSessionJwt({ sub, country, role, sid }, KEY, { nowMs: now });
  currentDb.prepare(
    'INSERT INTO sessions (id,user_id,token_hash,refresh_hash,created_at,last_used_at,expires_at) VALUES (?,?,?,?,?,?,?)',
  ).run(sid, sub, await sha256Hex(tok), await sha256Hex(tok + ':r'), now, now, now + 86_400_000);
  return tok;
}

async function call(db, path, { method = 'GET', tok = null, body = null, rawBody = null } = {}) {
  const req = new Request(`https://api.invalid${path}`, {
    method,
    headers: { 'content-type': 'application/json',
      ...(tok ? { authorization: `Bearer ${tok}` } : {}) },
    ...(rawBody !== null ? { body: rawBody }
      : body !== null ? { body: JSON.stringify(body) } : {}),
  });
  const res = await handlePhase5AdminRoute(req,
    { DB: d1Shim(db), SESSION_SIGNING_KEY: KEY, DEFAULT_COUNTRY: 'EG' },
    new URL(req.url));
  if (res === null) return { status: null, json: null };
  return { status: res.status, json: await res.json().catch(() => null) };
}
const adminTok = () => token('admin-eg', 'EG', 'admin');
const modTok = () => token('mod-eg', 'EG', 'moderator');

test('body country mismatch never applies to staff scope', async () => {
  const db = makeDb();
  seedListing(db);
  const admin = await adminTok();
  // S06: coin grant is 410 before any country/body handling.
  const grant = await call(db, '/api/admin/coins/grant', { method: 'POST', tok: admin,
    body: { user_id: 'u-eg', amount: 5, reason: 'bonus',
      idempotency_key: 'k-mismatch', country_code: 'SA' } });
  assert.equal(grant.status, 410);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM coins_ledger').get().n, 0);
  const ban = await call(db, '/api/admin/users/u-eg/ban', { method: 'POST', tok: admin,
    body: { reason: 'spam', country: 123 } });
  assert.equal(ban.status, 400);
  assert.equal(db.prepare("SELECT status FROM users WHERE id='u-eg'").get().status, 'active');
  const mod = await modTok();
  const approve = await call(db, '/api/admin/listings/l-eg-1/approve',
    { method: 'POST', tok: mod, body: { reason: 'ok', country_code: 'SA' } });
  assert.equal(approve.status, 404);
  assert.equal(db.prepare("SELECT status FROM listings WHERE id='l-eg-1'").get().status,
    'pending_review');
  // Even a perfectly-formed grant is 410; nothing is credited.
  const ok = await call(db, '/api/admin/coins/grant', { method: 'POST', tok: admin,
    body: { user_id: 'u-eg', amount: 5, reason: 'bonus',
      idempotency_key: 'k-ok', country_code: 'EG' } });
  assert.equal(ok.status, 410);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM coins_ledger').get().n, 0);
});

test('malformed path ids and paging fail closed', async () => {
  const db = makeDb();
  const admin = await adminTok();
  assert.equal((await call(db, '/api/admin/users/%20u-eg', { tok: admin })).status, 404);
  assert.equal((await call(db, '/api/admin/users/ab%00cd', { tok: admin })).status, 404);
  assert.equal((await call(db, `/api/admin/users/${'a'.repeat(500)}`, { tok: admin })).status, 404);
  assert.equal((await call(db, '/api/admin/users?limit=0x10', { tok: admin })).status, 400);
  assert.equal((await call(db, '/api/admin/users?limit=10&limit=20', { tok: admin })).status, 400);
  assert.equal((await call(db, '/api/admin/overview?country=%20', { tok: admin })).status, 400);
  assert.equal((await call(db, '/api/admin/users?limit=10', { tok: admin })).status, 200);
});

test('malformed config rejects without partial writes', async () => {
  const db = makeDb();
  const admin = await adminTok();
  const economy = await call(db, '/api/admin/economy/config', { method: 'PUT', tok: admin,
    body: { config: { welcome_coins: 5,
      boost_products: [{ id: 'boost_x', kind: 'boost', cost: 10,
        duration_hours: 24, strength: 1, price: 99 }] } } });
  assert.ok([400, 422].includes(economy.status),
    'welcome/money keys rejected');
  assert.equal(db.prepare(
    "SELECT COUNT(*) n FROM economy_config WHERE key IN " +
    "('welcome_coins','boost_products')").get().n, 0,
    'no partial writes');
  assert.equal((await call(db, '/api/admin/ai/config', { method: 'PUT', tok: admin,
    body: { config: 'evil' } })).status, 400);
  assert.equal((await call(db, '/api/admin/theme', { method: 'POST', tok: admin,
    body: { theme: { logo_url: 'javascript:alert(1)' } } })).status, 400);
  assert.equal((await call(db, '/api/admin/controls/site_banner', { method: 'PUT', tok: admin,
    body: { value: { text: 'hi', is_active: 'false' } } })).status, 400);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM admin_controls').get().n, 0);
  // Removed-reward keys never apply; free config still does.
  assert.ok([400, 422].includes((await call(db, '/api/admin/economy/config',
    { method: 'PUT', tok: admin,
      body: { config: { welcome_coins: 30 } } })).status));
  assert.equal(db.prepare(
    "SELECT COUNT(*) n FROM economy_config WHERE key='welcome_coins'")
    .get().n, 0);
  assert.equal((await call(db, '/api/admin/controls/site_banner', { method: 'PUT', tok: admin,
    body: { value: { text: 'مرحباً', is_active: true } } })).status, 200);
  const banner = await call(db, '/api/site/banner?country=EG');
  assert.equal(banner.json.banner.text, 'مرحباً');
});

test('ads removed (410); malformed bulk/demo actions do not apply', async () => {
  const db = makeDb();
  seedListing(db, { id: 'l-demo', status: 'active', is_demo: 1 });
  const admin = await adminTok();
  assert.equal((await call(db, '/api/admin/ads', { method: 'POST', tok: admin,
    body: { title: 'Ad', placement: 'home', image_url: '//evil.test/x.png' } })).status, 410);
  assert.equal((await call(db, '/api/admin/ads', { method: 'POST', tok: admin,
    body: { title: 'Ad', placement: 'home', is_active: 'false' } })).status, 410);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM ads').get().n, 0);
  assert.equal((await call(db, '/api/admin/listings/bulk-delete', { method: 'POST', tok: admin,
    body: { ids: ['', 'l-demo'], confirm: true, reason: 'cleanup' } })).status, 400);
  const demo = await call(db, '/api/admin/demo-listings?confirm=true',
    { method: 'DELETE', tok: admin, rawBody: '{bad json' });
  assert.equal(demo.status, 400);
  assert.equal(db.prepare("SELECT status FROM listings WHERE id='l-demo'").get().status, 'active');
  // Valid demo cleanup still works.
  const ok = await call(db, '/api/admin/demo-listings',
    { method: 'DELETE', tok: admin, body: { confirm: true, reason: 'cleanup' } });
  assert.equal(ok.status, 200);
  assert.equal(ok.json.deleted, 1);
});
