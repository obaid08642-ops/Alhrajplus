// Post-768 audit (2027-01-02): dead controls round -- notification
// locale nobody wrote, digest opt-out with no client switch and a
// gap endpoint that ignored it, broadcast/schedule url+image+
// recurrence+idempotency_key silently dropped, category-targeted
// schedules always rejected, ai-suggest rows the panel cannot
// apply, and SEO settings storing dead/over-cap values.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { handlePhase6Route, notifyUser, runPhase6Cron } from '../src/phase6-notifications.ts';
import { handleGapRoute } from '../src/gap-routes.ts';
import { handlePhase7Route } from '../src/phase7-seo.ts';
import { normalizeArabic } from '../src/logic.mjs';
import { signSessionJwt, sha256Hex } from '../src/auth.mjs';

const KEY = 'test-signing-key-post768-dead-controls';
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
  for (const file of readdirSync(new URL('../migrations/', import.meta.url))
    .filter((f) => f.endsWith('.sql')).sort()) {
    db.exec(readFileSync(new URL(`../migrations/${file}`, import.meta.url), 'utf8'));
  }
  const now = Date.now();
  const ins = (sql, ...v) => db.prepare(sql).run(...v);
  ins("INSERT OR IGNORE INTO countries VALUES ('EG','مصر','Egypt','EGP','+20',1,1,?,?)", now, now);
  ins('INSERT INTO categories (id,country_code,slug,name_ar,created_at,updated_at) VALUES (?,?,?,?,?,?)',
    'cat-eg', 'EG', 'vehicles', 'مركبات', now, now);
  ins("INSERT INTO locations (id,country_code,parent_id,level,slug,name_ar,created_at,updated_at) VALUES (?,?,NULL,'adm1',?,?,?,?)",
    'region-eg', 'EG', 'region', 'المنطقة', now, now);
  ins("INSERT INTO locations (id,country_code,parent_id,level,slug,name_ar,created_at,updated_at) VALUES (?,?,?,'adm2',?,?,?,?)",
    'city-eg', 'EG', 'region-eg', 'capital', 'العاصمة', now, now);
  let seq = 0;
  for (const [id, role, locale] of [
    ['admin-eg', 'admin', 'ar'],
    ['u-eg', 'user', 'en'],
    ['u-eg2', 'user', 'ar'],
  ]) {
    ins('INSERT INTO users (id,country_code,display_name,email,phone_e164,role,locale,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?)',
      id, 'EG', id, `${id}@eg.test`, `+2010000000${seq++}`, role, locale, now, now);
  }
  ins('INSERT INTO listings (id,country_code,seller_id,category_id,city_id,slug,title,description,title_norm,desc_norm,price_minor,currency_code,status,sort_at,published_at,expires_at,is_demo,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
    'l-eg-1', 'EG', 'u-eg', 'cat-eg', 'city-eg', 'car-1', 'سيارة',
    'وصف كافٍ للإعلان هنا', normalizeArabic('سيارة'), normalizeArabic('وصف'),
    100000, 'EGP', 'active', now, now, now + 86_400_000, 0, now, now);
  return db;
}

async function token(sub, role) {
  const sid = crypto.randomUUID();
  const now = Date.now();
  const tok = await signSessionJwt({ sub, country: 'EG', role, sid }, KEY, { nowMs: now });
  currentDb.prepare(
    'INSERT INTO sessions (id,user_id,token_hash,refresh_hash,created_at,last_used_at,expires_at) VALUES (?,?,?,?,?,?,?)',
  ).run(sid, sub, await sha256Hex(tok), await sha256Hex(tok + ':r'), now, now, now + 86_400_000);
  return tok;
}
const envWith = (db) => ({ DB: d1Shim(db), SESSION_SIGNING_KEY: KEY, DEFAULT_COUNTRY: 'EG' });
async function call(db, handler, path, { method = 'GET', tok = null, body = null } = {}) {
  const req = new Request(`https://api.invalid${path}`, {
    method,
    headers: {
      'content-type': 'application/json',
      ...(tok ? { authorization: `Bearer ${tok}` } : {}),
    },
    ...(body !== null ? { body: JSON.stringify(body) } : {}),
  });
  const res = await handler(req, envWith(db), new URL(req.url));
  if (res === null) return { status: null, json: null };
  return { status: res.status, json: await res.json().catch(() => null) };
}

test('notification locale follows users.locale; prefs PUT locale writes it', async () => {
  const db = makeDb();
  const env = envWith(db);
  await notifyUser(env, d1Shim(db), {
    userId: 'u-eg', country: 'EG', kind: 'chat_message',
    category: 'chat', dedupeKey: 'loc1', params: { conversation_id: 'c1' },
  });
  const tok = await token('u-eg', 'user');
  let res = await call(db, handlePhase6Route, '/api/notifications', { tok });
  assert.equal(res.json.items[0].title, 'New message');

  res = await call(db, handlePhase6Route, '/api/push/preferences',
    { method: 'PUT', tok, body: { locale: 'fr' } });
  assert.equal(res.status, 200);
  assert.equal(
    db.prepare('SELECT locale FROM users WHERE id = ?').get('u-eg').locale, 'fr');
  res = await call(db, handlePhase6Route, '/api/notifications', { tok });
  assert.equal(res.json.items[0].title, 'Nouveau message');
  res = await call(db, handlePhase6Route, '/api/push/preferences', { tok });
  assert.equal(res.json.locale, 'fr');

  // UI language change (web+mobile syncProfileLanguage) must move
  // the notification locale with it.
  res = await call(db, handleGapRoute, '/api/users/me',
    { method: 'PUT', tok, body: { language: 'ur' } });
  assert.equal(res.status, 200);
  assert.equal(
    db.prepare('SELECT locale FROM notification_preferences WHERE user_id = ?')
      .get('u-eg').locale, 'ur');
  res = await call(db, handlePhase6Route, '/api/notifications', { tok });
  assert.equal(res.json.items[0].title, 'نیا پیغام');
});

test('digest_enabled round-trips on push/preferences and gap settings', async () => {
  const db = makeDb();
  const tok = await token('u-eg', 'user');
  let res = await call(db, handlePhase6Route, '/api/push/preferences',
    { method: 'PUT', tok, body: { digest_enabled: false } });
  assert.equal(res.status, 200);
  res = await call(db, handlePhase6Route, '/api/push/preferences', { tok });
  assert.equal(res.json.digest_enabled, false);
  res = await call(db, handleGapRoute, '/api/users/me/notifications/settings', { tok });
  assert.equal(res.json.digest_enabled, false);
  // A gap PUT of another key must not reset the digest opt-out.
  res = await call(db, handleGapRoute, '/api/users/me/notifications/settings',
    { method: 'PUT', tok, body: { messages: false } });
  assert.equal(res.status, 200);
  res = await call(db, handleGapRoute, '/api/users/me/notifications/settings', { tok });
  assert.equal(res.json.digest_enabled, false);
  assert.equal(res.json.messages, false);
  res = await call(db, handleGapRoute, '/api/users/me/notifications/settings',
    { method: 'PUT', tok, body: { digest_enabled: true } });
  assert.equal(res.json.prefs.digest_enabled, true);
  res = await call(db, handleGapRoute, '/api/users/me/notifications/settings', { tok });
  assert.equal(res.json.digest_enabled, true);
});

test('broadcast url/image/idempotency_key are honored, invalid url rejected', async () => {
  const db = makeDb();
  const tok = await token('admin-eg', 'admin');
  const body = {
    title: 'عرض', body: 'نص', target: 'user', user_id: 'u-eg2',
    url: '/auctions', image: 'https://cdn.example.test/x.jpg',
    idempotency_key: 'bcast-test-1',
  };
  let res = await call(db, handlePhase6Route, '/api/admin/notifications/broadcast',
    { method: 'POST', tok, body });
  assert.equal(res.status, 200);
  assert.equal(res.json.recipients, 1);
  res = await call(db, handlePhase6Route, '/api/admin/notifications/broadcast',
    { method: 'POST', tok, body });
  assert.equal(res.status, 200);
  const rows = db.prepare(
    "SELECT deep_link, params_json FROM notifications WHERE user_id = 'u-eg2' AND kind = 'broadcast'",
  ).all();
  assert.equal(rows.length, 1);
  assert.equal(rows[0].deep_link, '/auctions');
  assert.equal(JSON.parse(rows[0].params_json).image, 'https://cdn.example.test/x.jpg');

  res = await call(db, handlePhase6Route, '/api/admin/notifications/broadcast',
    { method: 'POST', tok, body: { ...body, url: 'https://evil.example.test/x', idempotency_key: 'bcast-test-2' } });
  assert.equal(res.status, 400);
});

test('category schedule + daily recurrence + idempotent create + view round-trip', async () => {
  const db = makeDb();
  const tok = await token('admin-eg', 'admin');
  const body = {
    title: 'مجدول', body: 'نص', target: 'category', category: 'vehicles',
    country_code: 'EG', url: '/deals', recurrence: 'daily',
    send_at: Date.now() - 1000, idempotency_key: 'sched-test-1',
  };
  let res = await call(db, handlePhase6Route, '/api/admin/notifications/schedule',
    { method: 'POST', tok, body });
  assert.equal(res.status, 200);
  const sid = res.json.id;
  res = await call(db, handlePhase6Route, '/api/admin/notifications/schedule',
    { method: 'POST', tok, body });
  assert.equal(res.json.id, sid);
  assert.equal(res.json.duplicate, true);

  res = await call(db, handlePhase6Route, '/api/admin/notifications/schedule', { tok });
  const view = res.json.items.find((i) => i.id === sid);
  assert.equal(view.target, 'category');
  assert.equal(view.category_slug, 'vehicles');
  assert.equal(view.url, '/deals');
  assert.equal(view.recurrence, 'daily');

  await runPhase6Cron(envWith(db), Date.now());
  const next = db.prepare(
    "SELECT * FROM notification_schedules WHERE status = 'pending'",
  ).all();
  assert.equal(next.length, 1);
  assert.ok(next[0].send_at > Date.now());
  const sent = db.prepare(
    "SELECT deep_link FROM notifications WHERE kind = 'broadcast'",
  ).all();
  assert.ok(sent.length >= 1);
  assert.equal(sent[0].deep_link, '/deals');
});

test('ai-suggest returns applicable title/body rows', async () => {
  const db = makeDb();
  const tok = await token('admin-eg', 'admin');
  const res = await call(db, handlePhase6Route, '/api/admin/notifications/ai-suggest', { tok });
  assert.equal(res.status, 200);
  assert.ok(res.json.suggestions.length > 0);
  assert.ok(res.json.suggestions.every(
    (s) => typeof s.title === 'string' && s.title && typeof s.body === 'string' && s.body));
});

test('SEO settings write gate: dead keys and over-cap rejected, partial merge', async () => {
  const db = makeDb();
  const tok = await token('admin-eg', 'admin');
  let res = await call(db, handlePhase7Route, '/api/admin/seo?country=EG',
    { method: 'POST', tok, body: { settings: { site_title: 'عنوان' } } });
  assert.equal(res.status, 200);
  res = await call(db, handlePhase7Route, '/api/admin/seo?country=EG',
    { method: 'POST', tok, body: { settings: { robots_txt: 'User-agent: *' } } });
  assert.equal(res.status, 400);
  res = await call(db, handlePhase7Route, '/api/admin/seo?country=EG',
    { method: 'POST', tok, body: { settings: { site_title: 'x'.repeat(201) } } });
  assert.equal(res.status, 400);
  res = await call(db, handlePhase7Route, '/api/admin/seo?country=EG',
    { method: 'POST', tok, body: { settings: { og_image: 'javascript:alert(1)' } } });
  assert.equal(res.status, 400);
  res = await call(db, handlePhase7Route, '/api/admin/seo?country=EG',
    { method: 'POST', tok, body: { settings: { site_description: 'وصف' } } });
  assert.equal(res.status, 200);
  res = await call(db, handlePhase7Route, '/api/seo/public-settings?country=EG');
  assert.equal(res.json.settings.site_title, 'عنوان');
  assert.equal(res.json.settings.site_description, 'وصف');
});
