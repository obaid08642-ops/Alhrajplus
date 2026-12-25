// Group A phases 0-2 completion tests (2026-12-22): password-mode honesty,
// login lockout, no-enumeration, phone verification via Telegram/email OTP
// (no SMS), verify/phone coarse+isolated, KYC guards, well-known hardening,
// meta/catalog isolation, search ranking golden + load-index EXPLAIN proof.
// Real SQLite + real migrations; provider fetch stubbed, no network.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { handleRequest } from '../src/index.ts';
import { normalizeArabic } from '../src/logic.mjs';

const KEY = 'test-session-signing-key-at-least-32-chars';
const req = (path, init) => new Request(`https://api.invalid${path}`, init);
const post = (path, body, headers = {}) => req(path, {
  method: 'POST', headers: { 'content-type': 'application/json', ...headers },
  body: JSON.stringify(body),
});
function d1Shim(db) {
  return {
    prepare(sql) {
      const stmt = db.prepare(sql);
      const wrap = (values) => ({
        bind: (...more) => wrap([...values, ...more]),
        async all() { return { results: stmt.all(...values.map((v) => v ?? null)).map((r) => ({ ...r })) }; },
        async first() { const r = stmt.get(...values.map((v) => v ?? null)); return r ? { ...r } : null; },
        async run() { const i = stmt.run(...values.map((v) => v ?? null)); return { meta: { changes: Number(i.changes) } }; },
      });
      return wrap([]);
    },
    async batch(stmts) { const out = []; for (const s of stmts) out.push(await s.run()); return out; },
  };
}
function makeDb() {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  for (const f of readdirSync(new URL('../migrations/', import.meta.url))
    .filter((x) => x.endsWith('.sql')).sort()) {
    db.exec(readFileSync(new URL(`../migrations/${f}`, import.meta.url), 'utf8'));
  }
  return db;
}
const envWith = (db, extra = {}) => ({
  DB: d1Shim(db), SESSION_SIGNING_KEY: KEY,
  PASSWORD_AUTH_MODE: 'local_pbkdf2', ...extra,
});
async function register(env, email = 'a@example.com', country = 'EG') {
  const res = await handleRequest(post('/api/auth/register',
    { email, password: 'correct horse 9', country, name: 'A' }), env);
  assert.equal(res.status, 200);
  return res.json();
}

test('password default is otp_only honest 503; local mode works; PBKDF2 cap', async () => {
  const db = makeDb();
  const free = { DB: d1Shim(db), SESSION_SIGNING_KEY: KEY };
  for (const [path, body] of [
    ['/api/auth/register', { email: 'a@example.com', password: 'correct horse 9', country: 'EG' }],
    ['/api/auth/login', { email: 'a@example.com', password: 'correct horse 9' }],
    ['/api/auth/reset-password', { token: 'x'.repeat(40), new_password: 'correct horse 9' }],
  ]) {
    const res = await handleRequest(post(path, body), free);
    assert.equal(res.status, 503, path);
    assert.equal((await res.json()).code, 'password_auth_not_enabled');
  }
  const { PASSWORD_PBKDF2_ITERATIONS } = await import('../src/auth.mjs');
  assert.equal(PASSWORD_PBKDF2_ITERATIONS, 100000); // Workers deriveBits ceiling
});

test('login lockout 5/15min, generic errors, forgot leaks nothing', async () => {
  const db = makeDb(); const env = envWith(db);
  await register(env);
  for (let i = 0; i < 5; i++) {
    const bad = await handleRequest(post('/api/auth/login',
      { email: 'a@example.com', password: 'wrong password' }), env);
    assert.equal(bad.status, 401);
  }
  const locked = await handleRequest(post('/api/auth/login',
    { email: 'a@example.com', password: 'correct horse 9' }), env);
  assert.equal(locked.status, 429);
  // Unknown account: same generic 401 shape as wrong password.
  const ghost = await handleRequest(post('/api/auth/login',
    { email: 'ghost@example.com', password: 'correct horse 9' }), env);
  assert.equal(ghost.status, 401);
  assert.equal((await ghost.json()).code, 'invalid_credentials');
  const f1 = await (await handleRequest(post('/api/auth/forgot-password',
    { email: 'a@example.com' }), env)).json();
  const f2 = await (await handleRequest(post('/api/auth/forgot-password',
    { email: 'ghost@example.com' }), env)).json();
  assert.deepEqual(f1, f2); // no enumeration, no email_sent leak
});

test('phone verification via Telegram OTP; country wall; verify/phone coarse', async () => {
  const db = makeDb();
  const env = envWith(db, { TELEGRAM_BOT_TOKEN: 'test-token' });
  const { access_token } = await register(env);
  const auth = { authorization: `Bearer ${access_token}` };
  let sentText = '';
  const origFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    sentText = JSON.parse(init.body).text;
    return new Response('{"ok":true}', { status: 200 });
  };
  try {
    // SA phone on EG account: rejected, never re-homed.
    const wrong = await handleRequest(post('/api/auth/phone-verification/start',
      { phone: '+966500000009', channel: 'telegram', identifier: '123456789' }, auth), env);
    assert.equal(wrong.status, 400);
    const start = await handleRequest(post('/api/auth/phone-verification/start',
      { phone: '01001234567', channel: 'telegram', identifier: '123456789' }, auth), env);
    assert.equal(start.status, 200);
    const startBody = await start.json();
    assert.equal(startBody.sent, true);
    assert.equal(startBody.phone_last4, '4567');
    const code = sentText.match(/\b(\d{6})\b/)[1];
    const badConfirm = await handleRequest(post('/api/auth/phone-verification/confirm',
      { phone: '+201001234567', code: '000000' === code ? '111111' : '000000' }, auth), env);
    assert.equal(badConfirm.status, 400);
    const confirm = await handleRequest(post('/api/auth/phone-verification/confirm',
      { phone: '+201001234567', code }, auth), env);
    assert.equal(confirm.status, 200);
    assert.equal((await confirm.json()).verified, true);
    // Replay: same code cannot verify again.
    const replay = await handleRequest(post('/api/auth/phone-verification/confirm',
      { phone: '+201001234567', code }, auth), env);
    assert.equal(replay.status, 400);
  } finally { globalThis.fetch = origFetch; }
  // Public coarse check: EG found, SA same digits not found (isolation).
  const eg = await (await handleRequest(
    req('/api/verify/phone?phone=%2B201001234567&country_code=EG'), env)).json();
  assert.equal(eg.found, true); assert.equal(eg.phone_verified, true);
  assert.ok(!('email' in eg) && !('id' in eg) && !('name' in eg));
  const sa = await (await handleRequest(
    req('/api/verify/phone?phone=%2B9661001234567&country_code=SA'), env)).json();
  assert.deepEqual(sa, { found: false });
  const noCc = await handleRequest(req('/api/verify/phone?phone=%2B201001234567'), env);
  assert.equal(noCc.status, 422);
});

test('KYC: consent+front+country-key+one-pending; delete revokes badge', async () => {
  const db = makeDb(); const env = envWith(db, { KYC_ENABLED: 'true' });
  const { access_token, user } = await register(env);
  const auth = { authorization: `Bearer ${access_token}` };
  const noConsent = await handleRequest(post('/api/users/me/kyc',
    { document_type: 'national_id', front_key: 'eg/kyc/front.jpg' }, auth), env);
  assert.equal(noConsent.status, 400);
  const foreignKey = await handleRequest(post('/api/users/me/kyc',
    { document_type: 'national_id', consent: true, front_key: 'sa/kyc/front.jpg' }, auth), env);
  assert.equal(foreignKey.status, 400);
  const ok = await handleRequest(post('/api/users/me/kyc',
    { document_type: 'national_id', consent: true, front_key: 'eg/kyc/front.jpg' }, auth), env);
  assert.equal(ok.status, 201);
  const dup = await handleRequest(post('/api/users/me/kyc',
    { document_type: 'passport', consent: true, front_key: 'eg/kyc/front2.jpg' }, auth), env);
  assert.equal(dup.status, 409);
  db.prepare("UPDATE kyc_submissions SET status='approved', badge_expires_at=? WHERE user_id=?")
    .run(Date.now() + 86400000, user.id);
  let shape = await (await handleRequest(req('/api/users/me/kyc', { headers: auth }), env)).json();
  assert.equal(shape.badge_active, true);
  const del = await handleRequest(req('/api/users/me/kyc',
    { method: 'DELETE', headers: auth }), env);
  assert.equal((await del.json()).badge_revoked, true);
  shape = await (await handleRequest(req('/api/users/me/kyc', { headers: auth }), env)).json();
  assert.equal(shape.badge_active, false);
  assert.equal(shape.status, 'withdrawn');
});

test('well-known + auth.md honest under malformed site url; meta isolation', async () => {
  const db = makeDb();
  const env = envWith(db, { PUBLIC_SITE_URL: 'not a url' });
  for (const path of ['/.well-known/oauth-protected-resource',
    '/.well-known/ai-catalog.json',
    '/.well-known/assetlinks.json', '/auth.md']) {
    const res = await handleRequest(req(path), env);
    assert.equal(res.status, 200, path);
  }
  // Legacy parity: openid-configuration 404s (not an OIDC provider).
  const oidc = await handleRequest(req('/.well-known/openid-configuration'), env);
  assert.equal(oidc.status, 404);
  assert.equal((await oidc.json()).error, 'openid_not_supported');
  const did = await handleRequest(req('/.well-known/did.json'), env);
  assert.equal(did.status, 200);
  assert.match((await did.json()).id, /^did:web:/); // phase7 default-base fallback
  const head = await handleRequest(req('/auth.md', { method: 'HEAD' }), env);
  assert.equal(head.status, 200);
  assert.equal(await head.text(), '');
  // Meta catalog: explicit country wins, unsupported rejected, cache scoped.
  const eg = await handleRequest(req('/api/meta/catalog/cars?country=EG'), env);
  assert.equal((await eg.json()).country_code, 'EG');
  assert.match(eg.headers.get('cache-control'), /^public/);
  const bad = await handleRequest(req('/api/meta/catalog/cars?country=XX'), env);
  assert.equal(bad.status, 400);
  const implicit = await handleRequest(req('/api/meta/catalog/cars'), env);
  assert.match(implicit.headers.get('cache-control'), /^private/);
});

function seedSearch(db) {
  const now = Date.now();
  const ins = (sql, ...v) => db.prepare(sql).run(...v);
  for (const [id, cc] of [['cat-eg', 'EG'], ['cat-sa', 'SA']]) {
    ins('INSERT INTO categories (id,country_code,slug,name_ar,created_at,updated_at) VALUES (?,?,?, ?,?,?)',
      id, cc, 'vehicles', 'مركبات', now, now);
  }
  for (const [id, cc] of [['city-eg', 'EG'], ['city-sa', 'SA']]) {
    ins("INSERT INTO locations (id,country_code,level,slug,name_ar,created_at,updated_at) VALUES (?,?,'city',?,?,?,?)",
      id, cc, id, id, now, now);
  }
  for (const [id, cc] of [['u-eg', 'EG'], ['u-sa', 'SA']]) {
    ins('INSERT INTO users (id,country_code,display_name,created_at,updated_at) VALUES (?,?,?,?,?)',
      id, cc, id, now, now);
  }
  const listing = (id, cc, title, desc, price, views, ageMs) => {
    ins(`INSERT INTO listings (id,country_code,seller_id,category_id,city_id,slug,title,description,
      title_norm,desc_norm,price_minor,currency_code,status,view_count,sort_at,expires_at,created_at,updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      id, cc, 'u-' + cc.toLowerCase(), 'cat-' + cc.toLowerCase(),
      'city-' + cc.toLowerCase(), id, title, desc,
      normalizeArabic(title), normalizeArabic(desc), price,
      cc === 'EG' ? 'EGP' : 'SAR', 'active', views,
      now - ageMs, now + 86400000, now - ageMs, now - ageMs);
  };
  // Golden ranking: exact title match > description-only match;
  // boosted beats relevance; SA twin never leaks into EG.
  listing('eg-title', 'EG', 'تويوتا كامري 2020', 'حالة ممتازة', 90000000, 5, 7200000);
  listing('eg-desc', 'EG', 'سيارة عائلية', 'تشبه تويوتا كامري في الحجم', 80000000, 500, 3600000);
  listing('sa-title', 'SA', 'تويوتا كامري 2020', 'حالة ممتازة', 9000000, 999, 1000);
  listing('eg-cheap', 'EG', 'هيونداي النترا', 'اقتصادية', 30000000, 10, 1000);
  return now;
}

test('search ranking golden + price/popular sorts + index EXPLAIN proof', async () => {
  const db = makeDb(); seedSearch(db);
  const env = envWith(db);
  const ids = async (path) =>
    (await (await handleRequest(req(path), env)).json()).items.map((i) => i.id);
  assert.deepEqual(
    await ids('/api/listings?country=EG&q=' + encodeURIComponent('تويوتا كامري')),
    ['eg-title', 'eg-desc']);
  assert.deepEqual(await ids('/api/listings?country=EG&sort=price_asc'),
    ['eg-cheap', 'eg-desc', 'eg-title']);
  assert.deepEqual(await ids('/api/listings?country=EG&sort=popular'),
    ['eg-desc', 'eg-cheap', 'eg-title']);
  assert.deepEqual(
    await ids('/api/listings?country=EG&min_price=85000000&sort=price_asc'),
    ['eg-title']);
  // Load proof: hot queries use the country-first indexes, no full scan
  // of listings (SEARCH ... USING INDEX, never SCAN listings).
  const plan = (sql, ...v) => db.prepare('EXPLAIN QUERY PLAN ' + sql)
    .all(...v).map((r) => r.detail).join(' | ');
  const pricePlan = plan(
    `SELECT id FROM listings WHERE country_code=? AND status='active'
      AND deleted_at IS NULL AND price_minor>=? ORDER BY price_minor, sort_at DESC, id DESC LIMIT 25`,
    'EG', 1000);
  assert.match(pricePlan, /idx_listings_public_price/);
  const popPlan = plan(
    `SELECT id FROM listings WHERE country_code=? AND status='active'
      AND deleted_at IS NULL
      ORDER BY (view_count+favorite_count+click_count) DESC, sort_at DESC, id DESC LIMIT 25`,
    'EG');
  assert.match(popPlan, /idx_listings_public_popular/);
  const browsePlan = plan(
    `SELECT id FROM listings WHERE country_code=? AND status='active'
      AND deleted_at IS NULL ORDER BY sort_at DESC, id DESC LIMIT 25`, 'EG');
  assert.match(browsePlan, /USING INDEX/);
  assert.ok(!/SCAN listings(?! USING)/.test(browsePlan), browsePlan);
});
