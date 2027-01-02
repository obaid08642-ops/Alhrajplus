// Site banner end-to-end (post-763 audit): the admin panel saves
// key 'banner' {enabled,text_ar,text_en,url,level}, the legacy
// Workers key is 'site_banner' {text,is_active,link_url}, and the
// web/mobile banners render the flat admin shape. The three never
// met, so an admin maintenance banner could never appear anywhere.
// These tests pin the unified control: either key/shape in, one
// canonical row, flat public shape out, country-isolated.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { handlePhase5AdminRoute } from '../src/phase5-admin.ts';
import { signSessionJwt, sha256Hex } from '../src/auth.mjs';

const KEY = 'test-signing-key-site-banner-suite';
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
  const files = readdirSync(new URL('../migrations/', import.meta.url))
    .filter((f) => f.endsWith('.sql')).sort();
  for (const file of files) {
    db.exec(readFileSync(new URL(`../migrations/${file}`, import.meta.url), 'utf8'));
  }
  const now = Date.now();
  db.prepare("INSERT OR IGNORE INTO countries VALUES ('EG','مصر','Egypt','EGP','+20',1,1,?,?)").run(now, now);
  db.prepare("INSERT OR IGNORE INTO countries VALUES ('SA','السعودية','Saudi Arabia','SAR','+966',1,0,?,?)").run(now, now);
  db.prepare('INSERT INTO users (id,country_code,display_name,email,phone_e164,role,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)')
    .run('admin-eg', 'EG', 'admin-eg', 'admin@eg.test', '+20100000001', 'admin', now, now);
  return db;
}

async function adminTok() {
  const sid = crypto.randomUUID();
  const now = Date.now();
  const tok = await signSessionJwt(
    { sub: 'admin-eg', country: 'EG', role: 'admin', sid }, KEY, { nowMs: now });
  currentDb.prepare(
    'INSERT INTO sessions (id,user_id,token_hash,refresh_hash,created_at,last_used_at,expires_at) VALUES (?,?,?,?,?,?,?)',
  ).run(sid, 'admin-eg', await sha256Hex(tok), await sha256Hex(tok + ':r'),
    now, now, now + 86_400_000);
  return tok;
}

async function call(db, path, { method = 'GET', tok = null, body = null } = {}) {
  const req = new Request(`https://api.invalid${path}`, {
    method,
    headers: {
      'content-type': 'application/json',
      ...(tok ? { authorization: `Bearer ${tok}` } : {}),
    },
    ...(body !== null ? { body: JSON.stringify(body) } : {}),
  });
  const env = { DB: d1Shim(db), SESSION_SIGNING_KEY: KEY, DEFAULT_COUNTRY: 'EG' };
  const res = await handlePhase5AdminRoute(req, env, new URL(req.url));
  if (res === null) return { status: null, json: null, headers: null };
  return { status: res.status, json: await res.json().catch(() => null), headers: res.headers };
}

test('admin panel shape (key banner) reaches the public flat shape', async () => {
  const db = makeDb();
  const tok = await adminTok();
  const put = await call(db, '/api/admin/controls/banner', {
    method: 'PUT', tok,
    body: { value: { enabled: true, text_ar: 'صيانة الليلة', text_en: 'Maintenance tonight', url: '/safety', level: 'warning' } },
  });
  assert.equal(put.status, 200);
  // One canonical row, under site_banner.
  const rows = db.prepare(
    "SELECT key FROM admin_controls WHERE key IN ('banner','site_banner')").all();
  assert.deepEqual(rows.map((r) => r.key), ['site_banner']);
  const pub = await call(db, '/api/site/banner?country_code=EG');
  assert.equal(pub.status, 200);
  assert.equal(pub.json.enabled, true);
  assert.equal(pub.json.text_ar, 'صيانة الليلة');
  assert.equal(pub.json.text_en, 'Maintenance tonight');
  assert.equal(pub.json.level, 'warning');
  assert.equal(pub.json.url, '/safety');
  assert.equal(pub.json.banner.text, 'صيانة الليلة');
  // Explicit country in the URL earns the public cache tier.
  assert.match(pub.headers.get('cache-control') || '', /public/);
  // Country isolation: SA sees no EG banner.
  const sa = await call(db, '/api/site/banner?country_code=SA');
  assert.equal(sa.json.enabled, false);
  assert.equal(sa.json.text_ar, '');
  assert.equal(sa.json.banner, null);
  // Admin read-back returns the panel shape it saved.
  const back = await call(db, '/api/admin/controls/banner', { tok });
  assert.equal(back.json.value.enabled, true);
  assert.equal(back.json.value.text_ar, 'صيانة الليلة');
  assert.equal(back.json.value.url, '/safety');
});

test('legacy shape (key site_banner) still works and disables cleanly', async () => {
  const db = makeDb();
  const tok = await adminTok();
  assert.equal((await call(db, '/api/admin/controls/site_banner', {
    method: 'PUT', tok, body: { value: { text: 'مرحباً', is_active: true } },
  })).status, 200);
  const pub = await call(db, '/api/site/banner?country_code=EG');
  assert.equal(pub.json.text_ar, 'مرحباً');
  assert.equal(pub.json.banner.text, 'مرحباً');
  // Panel off-switch: disabled + empty copy is a valid save.
  assert.equal((await call(db, '/api/admin/controls/banner', {
    method: 'PUT', tok,
    body: { value: { enabled: false, text_ar: '', text_en: '', url: '', level: 'info' } },
  })).status, 200);
  const off = await call(db, '/api/site/banner?country_code=EG');
  assert.equal(off.json.enabled, false);
  assert.equal(off.json.banner, null);
});

test('legacy stored banner row (pre-unification) is read, not orphaned', async () => {
  const db = makeDb();
  db.prepare(
    'INSERT INTO admin_controls (country_code,key,value_json,updated_by,updated_at) VALUES (?,?,?,?,?)',
  ).run('EG', 'banner', JSON.stringify(
    { enabled: true, text_ar: 'قديم', text_en: 'Old', url: '', level: 'info' }),
  'admin-eg', Date.now());
  const pub = await call(db, '/api/site/banner?country_code=EG');
  assert.equal(pub.json.text_ar, 'قديم');
});

test('malformed banner saves are rejected without writes', async () => {
  const db = makeDb();
  const tok = await adminTok();
  for (const value of [
    { text: 'hi', is_active: 'false' },
    { enabled: 'yes', text_ar: 'x' },
    { enabled: true, text_ar: '', text_en: '' },
    { enabled: true, text_ar: 'x', level: 'critical' },
    { enabled: true, text_ar: 'x', url: 'javascript:alert(1)' },
    { enabled: true, text_ar: 'x', url: 'https://example.com/checkout' },
  ]) {
    const res = await call(db, '/api/admin/controls/banner', {
      method: 'PUT', tok, body: { value },
    });
    assert.equal(res.status, 400, JSON.stringify(value));
  }
  assert.equal(db.prepare('SELECT COUNT(*) n FROM admin_controls').get().n, 0);
});

test('scheduled window round-trips; inverted window is rejected', async () => {
  const db = makeDb();
  const tok = await adminTok();
  const now = Date.now();
  const put = await call(db, '/api/admin/controls/banner', {
    method: 'PUT', tok,
    body: { value: { enabled: true, text_ar: 'صيانة مجدولة', text_en: '', url: '', level: 'danger', starts_at: now - 1000, ends_at: now + 3_600_000 } },
  });
  assert.equal(put.status, 200);
  const pub = await call(db, '/api/site/banner?country_code=EG');
  assert.equal(pub.json.level, 'danger');
  assert.equal(pub.json.text_ar, 'صيانة مجدولة');
  const back = await call(db, '/api/admin/controls/banner', { tok });
  assert.equal(back.json.value.starts_at, now - 1000);
  assert.equal(back.json.value.ends_at, now + 3_600_000);
  // Inverted window can never show: rejected, stored banner untouched.
  const bad = await call(db, '/api/admin/controls/banner', {
    method: 'PUT', tok,
    body: { value: { enabled: true, text_ar: 'x', level: 'info', starts_at: now + 2000, ends_at: now + 1000 } },
  });
  assert.equal(bad.status, 400);
  const still = await call(db, '/api/site/banner?country_code=EG');
  assert.equal(still.json.text_ar, 'صيانة مجدولة');
});
