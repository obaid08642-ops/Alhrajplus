// Gap-fix batch 2026-12-22 regressions: country seed, OTP race, legacy
// auth + optional password, meta/catalog, coins country balance, KYC,
// well-known, session-verify honesty.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { handleRequest } from '../src/index.ts';
import { hashPassword, verifyPassword } from '../src/auth.mjs';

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
  const files = readdirSync(new URL('../migrations/', import.meta.url))
    .filter((f) => f.endsWith('.sql')).sort();
  for (const f of files) db.exec(readFileSync(new URL(`../migrations/${f}`, import.meta.url), 'utf8'));
  return db;
}
const envWith = (db, extra = {}) => ({ DB: d1Shim(db), SESSION_SIGNING_KEY: KEY, PASSWORD_AUTH_MODE: 'local_pbkdf2', ...extra });

test('fresh D1 seeds 7 countries; register+login with optional password works', async () => {
  const db = makeDb();
  assert.equal(db.prepare('SELECT COUNT(*) n FROM countries WHERE is_active=1').get().n, 7);
  const env = envWith(db);
  const noPw = await handleRequest(post('/api/auth/register',
    { email: 'a@example.com', country: 'EG' }), env);
  assert.equal(noPw.status, 422);
  assert.equal((await noPw.json()).code, 'password_optional_use_otp');
  const reg = await handleRequest(post('/api/auth/register',
    { email: 'a@example.com', password: 'correct horse 9', country: 'EG', name: 'A' }), env);
  assert.equal(reg.status, 200);
  const regBody = await reg.json();
  assert.ok(regBody.access_token); assert.equal(regBody.user.country_code, 'EG');
  assert.equal(regBody.verification_sent, false); // no email provider: honest
  const bad = await handleRequest(post('/api/auth/login',
    { email: 'a@example.com', password: 'wrong password' }), env);
  assert.equal(bad.status, 401);
  const login = await handleRequest(post('/api/auth/login',
    { email: 'a@example.com', password: 'correct horse 9' }), env);
  assert.equal(login.status, 200);
  const dup = await handleRequest(post('/api/auth/register',
    { email: 'a@example.com', password: 'correct horse 9', country: 'SA' }), env);
  assert.equal(dup.status, 409);
  const badCountry = await handleRequest(post('/api/auth/register',
    { email: 'b@example.com', password: 'correct horse 9', country: 'XX' }), env);
  assert.equal(badCountry.status, 400);
});

test('password hash is strong-format and verifies; weak stored rejected', async () => {
  const h = await hashPassword('correct horse 9', 100000);
  assert.match(h, /^pbkdf2-sha256\$100000\$/);
  assert.equal(await verifyPassword('correct horse 9', h), true);
  assert.equal(await verifyPassword('nope nope nope', h), false);
  assert.equal(await verifyPassword('x', 'pbkdf2-sha256$1000$AAAA$AAAA'), false);
});

test('forgot/reset + verify-email token flow, no enumeration', async () => {
  const db = makeDb(); const env = envWith(db);
  await handleRequest(post('/api/auth/register',
    { email: 'c@example.com', password: 'correct horse 9', country: 'SA' }), env);
  const ghost = await handleRequest(post('/api/auth/forgot-password',
    { email: 'ghost@example.com' }), env);
  assert.equal(ghost.status, 200);
  const forgot = await handleRequest(post('/api/auth/forgot-password',
    { email: 'c@example.com' }), env);
  assert.equal(forgot.status, 200);
  // Token only in email; test reads hash row existence, then mints via DB
  // by replacing hash with a known token hash (disposable local only).
  const { sha256Hex } = await import('../src/auth.mjs');
  db.prepare("UPDATE auth_tokens SET token_hash = ? WHERE purpose = 'reset_password'")
    .run(await sha256Hex('known-reset-token-0123456789abcdef'));
  const reset = await handleRequest(post('/api/auth/reset-password',
    { token: 'known-reset-token-0123456789abcdef', new_password: 'new password 42' }), env);
  assert.equal(reset.status, 200);
  const again = await handleRequest(post('/api/auth/reset-password',
    { token: 'known-reset-token-0123456789abcdef', new_password: 'new password 42' }), env);
  assert.equal(again.status, 410); // single-use, consumed is explicit (S10)
  assert.equal((await again.json()).code, 'token_consumed');
  const login = await handleRequest(post('/api/auth/login',
    { email: 'c@example.com', password: 'new password 42' }), env);
  assert.equal(login.status, 200);
  db.prepare("UPDATE auth_tokens SET token_hash = ? WHERE purpose = 'verify_email'")
    .run(await sha256Hex('known-verify-token-0123456789abcde'));
  // S10: GET is a non-consuming status probe (link previews cannot
  // burn the token); POST confirms.
  const probe = await handleRequest(
    req('/api/auth/verify-email?token=known-verify-token-0123456789abcde'), env);
  assert.equal(probe.status, 200);
  assert.equal((await probe.json()).requires_confirmation, true);
  assert.equal(db.prepare('SELECT email_verified_at FROM users').get().email_verified_at, null);
  const verify = await handleRequest(post('/api/auth/verify-email',
    { token: 'known-verify-token-0123456789abcde' }), env);
  assert.equal(verify.status, 200);
  assert.ok(db.prepare('SELECT email_verified_at FROM users').get().email_verified_at);
  // Phone verification is authenticated (legacy contract); guest = 401.
  const phone = await handleRequest(post('/api/auth/phone-verification/start',
    { phone: '+201000000000' }), env);
  assert.equal(phone.status, 401);
});

test('OTP concurrent requests mint exactly one code', async () => {
  const db = makeDb();
  const env = envWith(db, { RESEND_API_KEY: 'x', EMAIL_OTP_FROM: 'a@b.co' });
  const origFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response('{}', { status: 200 });
  try {
    const [r1, r2] = await Promise.all([
      handleRequest(post('/api/auth/otp/request',
        { channel: 'email', identifier: 'd@example.com', country: 'EG' }), env),
      handleRequest(post('/api/auth/otp/request',
        { channel: 'email', identifier: 'd@example.com', country: 'EG' }), env),
    ]);
    const statuses = [r1.status, r2.status].sort();
    assert.deepEqual(statuses, [200, 429]);
    assert.equal(db.prepare(
      'SELECT COUNT(*) n FROM otp_challenges WHERE consumed_at IS NULL').get().n, 1);
  } finally { globalThis.fetch = origFetch; }
});

test('meta/catalog, well-known, kyc disabled shape, session honesty', async () => {
  const db = makeDb(); const env = envWith(db);
  const cat = await handleRequest(req('/api/meta/catalog/cars?country=EG'), env);
  assert.equal(cat.status, 200);
  const catBody = await cat.json();
  assert.equal(catBody.country_code, 'EG'); assert.ok(catBody.entries.length > 0);
  const links = await handleRequest(req('/.well-known/assetlinks.json'), env);
  assert.deepEqual(await links.json(), []);
  const oidc = await handleRequest(req('/.well-known/openid-configuration'), env);
  assert.equal(oidc.status, 404); // legacy parity: not an OIDC provider
  assert.equal((await oidc.json()).error, 'openid_not_supported');
  const reg = await handleRequest(post('/api/auth/register',
    { email: 'e@example.com', password: 'correct horse 9', country: 'EG' }), env);
  const { access_token } = await reg.json();
  const kyc = await handleRequest(req('/api/users/me/kyc',
    { headers: { authorization: `Bearer ${access_token}` } }), env);
  assert.equal(kyc.status, 200);
  assert.equal((await kyc.json()).enabled, false);
  const kycPost = await handleRequest(post('/api/users/me/kyc',
    { document_type: 'national_id' }, { authorization: `Bearer ${access_token}` }), env);
  assert.equal(kycPost.status, 403);
  const stats = await handleRequest(req('/api/auth/me/stats',
    { headers: { authorization: `Bearer ${access_token}` } }), env);
  assert.equal(stats.status, 200);
  assert.equal((await stats.json()).total_listings, 0);
  // Unverifiable session (no signing key) is 503, not 501.
  const gated = await handleRequest(req('/api/favorites',
    { headers: { authorization: 'Bearer x.y.z' } }), { DB: d1Shim(db) });
  assert.notEqual(gated.status, 501);
});
