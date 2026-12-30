// Gap routes (2026-12-22): real SQLite + ALL migrations + D1 shim,
// routes exercised through index.ts wiring exactly as clients call
// them. Covers the 23 re-audit routes + import/cache-stats siblings,
// country isolation, auth/admin gates, and malformed bodies.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { handleRequest } from '../src/index.ts';
import { GAP_ROUTES } from '../src/gap-routes.ts';
import { normalizeArabic } from '../src/logic.mjs';
import { signSessionJwt, sha256Hex } from '../src/auth.mjs';

const KEY = 'test-signing-key-gap-routes-20261222-xx';
let currentDb = null;

function d1Shim(db) {
  const wrapStmt = (sql) => {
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
  };
  return { prepare: wrapStmt };
}
const envWith = (db) => ({
  DB: d1Shim(db), SESSION_SIGNING_KEY: KEY, DEFAULT_COUNTRY: 'EG',
});

async function mint(sub, country, role = 'user') {
  const sid = crypto.randomUUID();
  const now = Date.now();
  const tok = await signSessionJwt({ sub, country, role, sid }, KEY,
    { nowMs: now });
  currentDb.prepare(
    'INSERT INTO sessions (id,user_id,token_hash,refresh_hash,created_at,last_used_at,expires_at) VALUES (?,?,?,?,?,?,?)',
  ).run(sid, sub, await sha256Hex(tok), await sha256Hex(`${tok}:r`),
    now, now, now + 86_400_000);
  return { authorization: `Bearer ${tok}`, 'content-type': 'application/json' };
}

function makeDb() {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  const files = readdirSync(new URL('../migrations/', import.meta.url))
    .filter((f) => f.endsWith('.sql')).sort();
  for (const file of files) {
    db.exec(readFileSync(new URL(`../migrations/${file}`, import.meta.url), 'utf8'));
  }
  const now = Date.now();
  const ins = (sql, ...v) => db.prepare(sql).run(...v);
  for (const [cc, ar, en, cur, dial] of [
    ['EG', 'مصر', 'Egypt', 'EGP', '+20'], ['SA', 'السعودية', 'Saudi', 'SAR', '+966'],
    ['AE', 'الإمارات', 'UAE', 'AED', '+971'], ['KW', 'الكويت', 'Kuwait', 'KWD', '+965'],
    ['QA', 'قطر', 'Qatar', 'QAR', '+974'], ['BH', 'البحرين', 'Bahrain', 'BHD', '+973'],
    ['OM', 'عمان', 'Oman', 'OMR', '+968'],
  ]) {
    ins('INSERT OR IGNORE INTO countries VALUES (?,?,?,?,?,1,0,?,?)',
      cc, ar, en, cur, dial, now, now);
  }
  ins("INSERT INTO categories (id,country_code,slug,name_ar,created_at,updated_at) VALUES ('cat-eg-cars','EG','cars','سيارات',?,?)", now, now);
  ins("INSERT INTO locations (id,country_code,parent_id,level,slug,name_ar,name_en,created_at,updated_at) VALUES ('eg-gov','EG',NULL,'adm1','eg-gov','القاهرة','Cairo Gov',?,?)", now, now);
  ins("INSERT INTO locations (id,country_code,parent_id,level,slug,name_ar,name_en,created_at,updated_at) VALUES ('city-cairo','EG','eg-gov','adm2','cairo','مدينة القاهرة','Cairo',?,?)", now, now);
  ins("INSERT INTO locations (id,country_code,parent_id,level,slug,name_ar,name_en,created_at,updated_at) VALUES ('sa-gov','SA',NULL,'adm1','sa-gov','الرياض','Riyadh Gov',?,?)", now, now);
  const users = [
    ['seller-eg', 'EG', 'user', now], ['buyer-eg', 'EG', 'user', null],
    ['admin-eg', 'EG', 'admin', now], ['buyer-sa', 'SA', 'user', null],
  ];
  users.forEach(([id, cc, role, verified], i) => {
    ins('INSERT INTO users (id,country_code,display_name,email,phone_e164,role,email_verified_at,phone_verified_at,phone_proof_method,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)',
      id, cc, id, `${id}@example.invalid`, `+20100000030${i}`, role,
      verified, verified, verified ? 'sms_otp' : null, now - 400 * 86_400_000, now);
  });
  ins(`INSERT INTO listings (id,country_code,seller_id,category_id,city_id,slug,title,description,title_norm,desc_norm,price_minor,currency_code,status,attrs_json,created_at,updated_at)
       VALUES ('lst-1','EG','seller-eg','cat-eg-cars','city-cairo','lst-1','هيونداي النترا 2020','وصف كامل للسيارة بحالة ممتازة',?,?,50000000,'EGP','active','{}',?,?)`,
    normalizeArabic('هيونداي النترا 2020'), normalizeArabic('وصف'), now, now);
  currentDb = db;
  return db;
}

const call = (db, path, init) =>
  handleRequest(new Request(`https://api.invalid${path}`, init), envWith(db));
const body = async (res) => JSON.parse(await res.text());

test('route inventory is the 22 gap routes (3 stubs deleted final-routes)', () => {
  assert.equal(GAP_ROUTES.length, 22);
  assert.equal(new Set(GAP_ROUTES).size, 22);
});

test('PUT /users/me: city, show_phone, language, country isolation', async () => {
  const db = makeDb();
  const h = await mint('buyer-eg', 'EG');
  let res = await call(db, '/api/users/me', { method: 'PUT', headers: h,
    body: JSON.stringify({ city_id: 'city-cairo', city: '', show_phone: false, language: 'en' }) });
  assert.equal(res.status, 200);
  let data = await body(res);
  assert.equal(data.city_id, 'city-cairo');
  assert.equal(data.show_phone, false);
  assert.equal(data.language, 'en');
  // foreign location id is refused, never stored
  res = await call(db, '/api/users/me', { method: 'PUT', headers: h,
    body: JSON.stringify({ city_id: 'sa-gov' }) });
  assert.equal(res.status, 422);
  // email change without step-up is refused, not silently dropped
  res = await call(db, '/api/users/me', { method: 'PUT', headers: h,
    body: JSON.stringify({ email: 'new@example.invalid' }) });
  assert.equal(res.status, 403);
  // guest gets the machine-readable gate
  res = await call(db, '/api/users/me', { method: 'PUT',
    headers: { 'content-type': 'application/json' }, body: '{}' });
  assert.equal(res.status, 401);
});

test('notification settings round-trip with canonical keys', async () => {
  const db = makeDb();
  const h = await mint('buyer-eg', 'EG');
  let res = await call(db, '/api/users/me/notifications/settings', { headers: h });
  let data = await body(res);
  assert.equal(data.price_alerts, true);
  assert.equal(data.jobs, true);
  res = await call(db, '/api/users/me/notifications/settings',
    { method: 'PUT', headers: h, body: JSON.stringify({ price_alerts: false }) });
  assert.equal(res.status, 200);
  res = await call(db, '/api/users/me/notifications/settings', { headers: h });
  data = await body(res);
  assert.equal(data.price_alerts, false);
  assert.equal(data.messages, true);
});

test('price-alerts + watches lifecycle and isolation', async () => {
  const db = makeDb();
  const buyer = await mint('buyer-eg', 'EG');
  const seller = await mint('seller-eg', 'EG');
  const saudi = await mint('buyer-sa', 'SA');
  // own listing + foreign country + bad target
  let res = await call(db, '/api/price-alerts/lst-1', { method: 'POST',
    headers: seller, body: JSON.stringify({ target_price: 400000 }) });
  assert.equal(res.status, 400);
  res = await call(db, '/api/price-alerts/lst-1', { method: 'POST',
    headers: saudi, body: JSON.stringify({ target_price: 400000 }) });
  assert.equal(res.status, 404);
  res = await call(db, '/api/price-alerts/lst-1', { method: 'POST',
    headers: buyer, body: JSON.stringify({ target_price: -5 }) });
  assert.equal(res.status, 422);
  // stored below current price (500000), triggered at/above it
  res = await call(db, '/api/price-alerts/lst-1', { method: 'POST',
    headers: buyer, body: JSON.stringify({ target_price: 400000 }) });
  let data = await body(res);
  assert.equal(data.stored, true);
  assert.equal(data.alert.target_price, 400000);
  res = await call(db, '/api/price-alerts', { headers: buyer });
  data = await body(res);
  assert.equal(data.length, 1);
  // S14: target at/above current price is an any-drop alert and is
  // stored (never a false success that silently deletes the alert).
  res = await call(db, '/api/price-alerts/lst-1', { method: 'POST',
    headers: buyer, body: JSON.stringify({ target_price: 600000 }) });
  data = await body(res);
  assert.equal(data.stored, true);
  assert.equal(data.any_drop, true);
  res = await call(db, '/api/price-alerts/lst-1',
    { method: 'DELETE', headers: buyer });
  assert.equal((await body(res)).ok, true);
  // watches
  res = await call(db, '/api/watches', { method: 'POST', headers: buyer,
    body: JSON.stringify({ listing_id: 'lst-1', target_price: 450000 }) });
  data = await body(res);
  assert.equal(data.success, true);
  assert.equal(data.watch.target_price, 450000);
  res = await call(db, '/api/watches', { headers: buyer });
  data = await body(res);
  assert.equal(data.length, 1);
  assert.equal(data[0].listing.id, 'lst-1');
  res = await call(db, '/api/watches?country_code=SA', { headers: buyer });
  assert.equal(res.status, 409);
  res = await call(db, '/api/watches/lst-1', { method: 'DELETE', headers: buyer });
  assert.equal((await body(res)).deleted, 1);
});

test('licence declaration is masked, declared not verified; trust/verification', async () => {
  const db = makeDb();
  const h = await mint('seller-eg', 'EG');
  let res = await call(db, '/api/users/me/licence-declaration',
    { method: 'POST', headers: h,
      body: JSON.stringify({ licence_type: 'commercial', licence_number: '1010-123456' }) });
  assert.equal(res.status, 200);
  let data = await body(res);
  const licence = data.levels.find((l) => l.key === 'licence');
  assert.equal(licence.status, 'declared');
  assert.equal(licence.number_masked, '***456');
  assert.ok(!JSON.stringify(data).includes('1010123456'));
  res = await call(db, '/api/users/me/verification', { headers: h });
  data = await body(res);
  assert.equal(data.phone_verified, true);
  res = await call(db, '/api/users/me/trust', { headers: h });
  data = await body(res);
  assert.ok(data.score > 0 && data.criteria.length >= 6);
  assert.equal(data.signals_available, true);
  res = await call(db, '/api/users/me/licence-declaration',
    { method: 'DELETE', headers: h });
  data = await body(res);
  assert.equal(data.levels.find((l) => l.key === 'licence').status, 'missing');
  res = await call(db, '/api/users/me/licence-declaration',
    { method: 'POST', headers: h,
      body: JSON.stringify({ licence_type: 'bogus', licence_number: '12345' }) });
  assert.equal(res.status, 422);
});

test('seriousness: insufficient data is honest; appeal needs a real event', async () => {
  const db = makeDb();
  const h = await mint('seller-eg', 'EG');
  let res = await call(db, '/api/users/me/seriousness', { headers: h });
  let data = await body(res);
  assert.equal(data.available, false);
  assert.equal(data.score, null);
  assert.equal(data.reason, 'insufficient_outcomes');
  res = await call(db, '/api/sellers/seller-eg/seriousness', {});
  assert.equal(res.status, 200);
  data = await body(res);
  assert.equal(data.country_code, 'EG');
  res = await call(db, '/api/sellers/seller-eg/seriousness?country_code=SA', {});
  data = await body(res);
  assert.equal(data.available, false);
  res = await call(db, '/api/sellers/nope/seriousness', {});
  assert.equal(res.status, 404);
  res = await call(db, '/api/users/me/seriousness/appeals',
    { method: 'POST', headers: h,
      body: JSON.stringify({ event_key: 'deal:x:confirmed', reason: 'هذا الحدث غير صحيح إطلاقا' }) });
  assert.equal(res.status, 404);
});

test('risk-preview: empty draft derives observed score', async () => {
  const db = makeDb();
  const h = await mint('seller-eg', 'EG');
  const res = await call(db, '/api/listings/risk-preview',
    { method: 'POST', headers: h, body: JSON.stringify({
      title: 'سيارة للبيع اتصل 01001234567', description: 'قصير',
      category: 'cars', price: 500000, images: [],
    }) });
  assert.equal(res.status, 200);
  const data = await body(res);
  // watch-2227 parity: no divergent codes/weights; an empty
  // draft observes photo signals false (backend fingerprints
  // []), so the score derives -- missing car disclosure (15).
  assert.equal(data.score, 15);
  assert.equal(data.level, 'low');
  // S08 review-gap fix: the phone in the title is a
  // deterministic offsite_contact flag, so the preview routes
  // to review even though the risk score itself is low --
  // never a false-clean preview.
  assert.equal(data.routes_to_review, true);
  assert.deepEqual(data.content_flags, ['offsite_contact']);
  assert.equal(data.content_checked, true);
  assert.deepEqual(data.reasons.map((r) => r.code),
    ['missing_defect_disclosure']);
  assert.equal(data.same_seller_photo_reuse, false);
  assert.equal(data.disclosure.required, true);
  assert.equal(data.country_code, 'EG');
  const bad = await call(db, '/api/listings/risk-preview',
    { method: 'POST', headers: h,
      body: JSON.stringify({ category: 'no-such-cat' }) });
  assert.equal(bad.status, 422);
});

test('locations admin: admin-only CRUD, overview, honest import refusal', async () => {
  const db = makeDb();
  const buyer = await mint('buyer-eg', 'EG');
  const admin = await mint('admin-eg', 'EG', 'admin');
  let res = await call(db, '/api/locations/admin/overview', { headers: buyer });
  assert.equal(res.status, 403);
  res = await call(db, '/api/locations/admin/overview', { headers: admin });
  let data = await body(res);
  assert.equal(data.EG.total, 2);
  res = await call(db, '/api/locations/admin/nodes?country=EG', { headers: admin });
  data = await body(res);
  assert.equal(data.items.length, 1); // roots only by default
  res = await call(db, '/api/locations/admin/nodes', { method: 'POST',
    headers: admin, body: JSON.stringify({
      country: 'EG', level: 'adm3', parent_id: 'city-cairo',
      name_ar: 'المعادي', name_en: 'Maadi', aliases: ['Maadi', 'المعادي'],
    }) });
  assert.equal(res.status, 200);
  data = await body(res);
  assert.equal(data.name_ar, 'المعادي');
  assert.equal(data.active, true);
  const id = data.id;
  // wrong-level parent is refused
  res = await call(db, '/api/locations/admin/nodes', { method: 'POST',
    headers: admin, body: JSON.stringify({
      country: 'EG', level: 'adm3', parent_id: 'eg-gov', name_ar: 'x',
    }) });
  assert.equal(res.status, 422);
  res = await call(db, `/api/locations/admin/nodes/${id}`,
    { method: 'PATCH', headers: admin,
      body: JSON.stringify({ name_en: 'Maadi District' }) });
  assert.equal((await body(res)).name_en, 'Maadi District');
  res = await call(db, `/api/locations/admin/nodes/${id}`,
    { method: 'DELETE', headers: admin });
  assert.equal((await body(res)).active, false);
  res = await call(db, `/api/locations/admin/nodes/${id}`,
    { method: 'DELETE', headers: admin });
  assert.equal(res.status, 409);
  // final-routes: import/import-seed/cache-stats stubs deleted.
  res = await call(db, '/api/locations/admin/import-seed?country=EG',
    { method: 'POST', headers: admin, body: '{}' });
  assert.ok([404, 501].includes(res.status), `status ${res.status}`);
  res = await call(db, '/api/locations/cache/stats', { headers: admin });
  assert.ok([404, 501].includes(res.status), `status ${res.status}`);
  res = await call(db, '/api/locations/admin/nodes?country=XX', { headers: admin });
  assert.equal(res.status, 422);
});

test('malformed bodies never 500', async () => {
  const db = makeDb();
  const h = await mint('buyer-eg', 'EG');
  for (const [path, method] of [
    ['/api/users/me', 'PUT'], ['/api/watches', 'POST'],
    ['/api/users/me/licence-declaration', 'POST'],
    ['/api/listings/risk-preview', 'POST'],
  ]) {
    const res = await call(db, path, { method, headers: h, body: '{broken' });
    assert.ok(res.status < 500, `${path} -> ${res.status}`);
  }
});
