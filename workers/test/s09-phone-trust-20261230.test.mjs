// S09 phone/trust truth: proof proves the number itself, defective
// verifications invalidated, one trust formula, grants need
// evidence + second reviewer + expiry cap, ratings need a confirmed
// deal, KYC legally blocked, safe-meeting checklist saved.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { handleRequest } from '../src/index.ts';
import { computeTrust, grantIsValid } from '../src/trust-truth.ts';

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
    async batch(stmts) {
      const out = []; db.exec('BEGIN');
      try { for (const s of stmts) out.push(await s.run()); db.exec('COMMIT'); }
      catch (e) { db.exec('ROLLBACK'); throw e; }
      return out;
    },
  };
}
function makeDb(upto = null) {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  for (const f of readdirSync(new URL('../migrations/', import.meta.url))
    .filter((x) => x.endsWith('.sql')).sort()) {
    if (upto && f > upto) continue;
    db.exec(readFileSync(new URL(`../migrations/${f}`, import.meta.url), 'utf8'));
  }
  return db;
}
const envWith = (db, extra = {}) => ({
  DB: d1Shim(db), SESSION_SIGNING_KEY: KEY,
  PASSWORD_AUTH_MODE: 'local_pbkdf2', ...extra,
});
async function register(env, email, country = 'EG') {
  const res = await handleRequest(post('/api/auth/register',
    { email, password: 'correct horse 9', country, name: 'A' }), env);
  assert.equal(res.status, 200);
  return res.json();
}

test('computeTrust: sold/rating inflation impossible, meanings written', () => {
  const base = {
    accountAgeDays: 400, emailVerified: true, phoneProven: false,
    phoneVerifiedAt: null, identityVerified: true, identityExpiresAt: null,
    licenceVerified: false, licenceExpiresAt: null, confirmedDeals: 0,
    dealRatingAvg: null, dealRatingCount: 0, activeListings: 5,
    vouchesReceived: 0, openReports: 0,
  };
  const noPhone = computeTrust(base);
  assert.equal(noPhone.tier, 'new'); // no proven phone, no tier
  const proven = computeTrust({ ...base, phoneProven: true,
    confirmedDeals: 5, dealRatingAvg: 5, dealRatingCount: 3 });
  assert.equal(proven.tier, 'trusted');
  for (const badge of proven.badges) {
    assert.ok(badge.label_ar.length > 0 && badge.meaning_ar.length > 20,
      badge.key);
  }
  const identity = proven.badges.find((b) => b.key === 'identity_verified');
  assert.match(identity.meaning_ar, /محجوبة قانونيًا/);
});

test('grantIsValid: evidence + distinct second reviewer + expiry cap', () => {
  const now = Date.now();
  const good = { evidence_ref: 'CR-123', reviewer_id: 'a1',
    second_reviewer_id: 'a2', expires_at: now + 86400000 };
  assert.equal(grantIsValid(good, now), true);
  assert.equal(grantIsValid({ ...good, evidence_ref: null }, now), false);
  assert.equal(grantIsValid({ ...good, second_reviewer_id: 'a1' }, now), false);
  assert.equal(grantIsValid({ ...good, expires_at: now - 1 }, now), false);
  assert.equal(grantIsValid(
    { ...good, expires_at: now + 400 * 86400000 }, now), false);
});

test('migration 0055 invalidates defective phone/identity grants', () => {
  const db = makeDb('0051_referral_coins.sql');
  const now = Date.now();
  db.prepare("INSERT OR IGNORE INTO countries VALUES ('EG','مصر','Egypt','EGP','+20',1,1,?,?)").run(now, now);
  db.prepare(`INSERT INTO users (id,country_code,display_name,email,phone_e164,locale,role,status,email_verified_at,phone_verified_at,identity_verified_at,licence_verified_at,created_at,updated_at)
    VALUES ('u1','EG','A','a@x.com','+201001234567','ar','user','active',?,?,?,?,?,?)`)
    .run(now, now, now, now, now, now);
  db.exec(readFileSync(new URL(
    '../migrations/0055_phone_trust_truth.sql', import.meta.url), 'utf8'));
  const row = db.prepare('SELECT phone_verified_at, phone_proof_method, identity_verified_at, licence_verified_at FROM users WHERE id = ?')
    .get('u1');
  assert.equal(row.phone_verified_at, null);
  assert.equal(row.identity_verified_at, null);
  assert.equal(row.licence_verified_at, null);
});

test('phone: email/telegram code cannot verify a number; honest 422', async () => {
  const db = makeDb(); const env = envWith(db);
  const { access_token } = await register(env, 'p@example.com');
  const auth = { authorization: `Bearer ${access_token}` };
  const viaEmail = await handleRequest(post(
    '/api/auth/phone-verification/start',
    { phone: '01001234567', channel: 'email', identifier: 'p@example.com' },
    auth), env);
  assert.equal(viaEmail.status, 422);
  assert.equal((await viaEmail.json()).code, 'phone_proof_channel_invalid');
  const noChannel = await handleRequest(post(
    '/api/auth/phone-verification/start', { phone: '01001234567' }, auth), env);
  assert.equal(noChannel.status, 422);
  const body = await noChannel.json();
  assert.equal(body.code, 'phone_proof_unavailable');
  assert.equal(body.phone_saved_unverified, true);
  const user = db.prepare('SELECT phone_e164, phone_verified_at FROM users').get();
  assert.equal(user.phone_e164, '+201001234567');
  assert.equal(user.phone_verified_at, null);
});

test('phone: SMS code delivered to the number itself verifies it', async () => {
  const db = makeDb();
  const env = envWith(db, {
    PHONE_OTP_WEBHOOK_URL: 'https://sms.invalid/send',
    PHONE_OTP_WEBHOOK_KEY: 'test-sms-key-at-least-16-chars',
  });
  const { access_token } = await register(env, 'sms@example.com');
  const auth = { authorization: `Bearer ${access_token}` };
  let sent = null;
  const orig = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    sent = JSON.parse(init.body);
    return new Response('{"ok":true}', { status: 200 });
  };
  try {
    const start = await handleRequest(post(
      '/api/auth/phone-verification/start',
      { phone: '01001234567', channel: 'sms_otp' }, auth), env);
    assert.equal(start.status, 200);
    assert.equal(sent.phone_e164, '+201001234567');
    const bad = await handleRequest(post(
      '/api/auth/phone-verification/confirm',
      { phone: '+201001234567', code: '000000' === sent.code ? '111111' : '000000' },
      auth), env);
    assert.equal(bad.status, 400);
    const ok = await handleRequest(post(
      '/api/auth/phone-verification/confirm',
      { phone: '+201001234567', code: sent.code }, auth), env);
    assert.equal(ok.status, 200);
    assert.equal((await ok.json()).verified, true);
    const user = db.prepare(
      'SELECT phone_verified_at, phone_proof_method FROM users').get();
    assert.ok(user.phone_verified_at > 0);
    assert.equal(user.phone_proof_method, 'sms_otp');
  } finally { globalThis.fetch = orig; }
});

test('KYC POST legally blocked even with KYC_ENABLED=true', async () => {
  const db = makeDb(); const env = envWith(db, { KYC_ENABLED: 'true' });
  const { access_token } = await register(env, 'k@example.com');
  const auth = { authorization: `Bearer ${access_token}` };
  const get = await handleRequest(req('/api/users/me/kyc',
    { headers: auth }), env);
  const shape = await get.json();
  assert.equal(shape.enabled, false);
  assert.equal(shape.legally_blocked, true);
  assert.deepEqual(shape.document_types, []);
  const postRes = await handleRequest(post('/api/users/me/kyc',
    { document_type: 'national_id', consent: true,
      front_key: 'eg/kyc/x.jpg' }, auth), env);
  assert.equal(postRes.status, 403);
  assert.equal((await postRes.json()).code, 'kyc_legally_blocked');
});

test('safe meeting checklist saves and reads back with meanings', async () => {
  const db = makeDb(); const env = envWith(db);
  const { access_token } = await register(env, 'm@example.com');
  const auth = { authorization: `Bearer ${access_token}` };
  const put = await handleRequest(req('/api/trust/safe-meeting-checklist', {
    method: 'PUT',
    headers: { 'content-type': 'application/json', ...auth },
    body: JSON.stringify({
      items: { meet_public_place: true, no_advance_transfer: true, bogus: true },
      meeting_place: 'مول عام', shared_with_name: 'أخي',
    }),
  }), env);
  assert.equal(put.status, 200);
  const saved = await put.json();
  assert.equal(saved.completed, 2);
  assert.equal(saved.items.bogus, undefined);
  const get = await handleRequest(req('/api/trust/safe-meeting-checklist',
    { headers: auth }), env);
  const read = await get.json();
  assert.equal(read.completed, 2);
  assert.match(read.meanings_ar.meet_public_place, /مكان عام/);
  const badges = await handleRequest(req('/api/trust/badges/me',
    { headers: auth }), env);
  assert.equal(badges.status, 200);
  assert.equal((await badges.json()).identity_legally_blocked, true);
});
