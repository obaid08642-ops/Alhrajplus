// Independent gap/security review regressions (2026-12-21). Real SQLite
// + real migrations + D1 shim, same harness style as listings.test.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { handleRequest, handleScheduled } from '../src/index.ts';
import { normalizeArabic } from '../src/logic.mjs';
import { signSessionJwt, sha256Hex, createOtpChallenge } from '../src/auth.mjs';
import { beginMfaEnrollment, confirmMfaEnrollment, totp } from '../src/mfa.mjs';

const KEY = 'test-session-signing-key-at-least-32-chars';
const ENC_KEY = Buffer.alloc(32, 7).toString('base64');
let currentDb = null;

async function mint(sub, country, role = 'user') {
  const sid = crypto.randomUUID();
  const now = Date.now();
  const tok = await signSessionJwt({ sub, country, role, sid }, KEY, { nowMs: now });
  currentDb.prepare(
    'INSERT INTO sessions (id,user_id,token_hash,refresh_hash,created_at,last_used_at,expires_at) VALUES (?,?,?,?,?,?,?)',
  ).run(sid, sub, await sha256Hex(tok), await sha256Hex(tok + ':r'), now, now, now + 86400000);
  return { tok, sid };
}
const req = (path, init) => new Request(`https://api.invalid${path}`, init);
const auth = (tok) => ({ authorization: `Bearer ${tok}`, 'content-type': 'application/json' });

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
  currentDb = db;
  db.exec('PRAGMA foreign_keys = ON');
  for (const f of ['0001_core.sql', '0002_country_isolation.sql', '0002_mfa.sql',
    '0004_phase2_listings.sql', '0005_phase2_engagement.sql', '0012_gap_review.sql', '0026_locations_completeness.sql',
    // 0036: detail/browse select availability_confirmed_at etc.
    '0009_phase2_groupa.sql', '0010_phase2_groupb.sql', '0036_listing_detail_stamps.sql',
    '0031_boost_rank_scale.sql', '0037_listing_trust_snapshot.sql',
    '0038_saved_search_alerts_risk_signal.sql',
    '0039_car_doc_custom_fields_risk.sql',
    '0041_listing_risk_score.sql', '0042_listing_moderation_flags.sql',
    '0011_phase2_groupc.sql', '0018_phase5_coins.sql',
    '0051_referral_coins.sql']) {
    db.exec(readFileSync(new URL(`../migrations/${f}`, import.meta.url), 'utf8'));
  }
  const now = Date.now();
  const ins = (sql, ...v) => db.prepare(sql).run(...v);
  ins("INSERT OR IGNORE INTO countries VALUES ('EG','مصر','Egypt','EGP','+20',1,1,?,?)", now, now);
  ins("INSERT OR IGNORE INTO countries VALUES ('SA','السعودية','Saudi Arabia','SAR','+966',1,0,?,?)", now, now);
  for (const [id, cc] of [['cat-eg', 'EG'], ['cat-sa', 'SA']]) {
    ins('INSERT INTO categories (id,country_code,parent_id,slug,name_ar,created_at,updated_at) VALUES (?,?,NULL,?,?,?,?)',
      id, cc, 'vehicles', 'مركبات', now, now);
  }
  for (const [id, cc] of [['city-eg', 'EG'], ['city-sa', 'SA']]) {
    ins("INSERT INTO locations (id,country_code,parent_id,level,slug,name_ar,created_at,updated_at) VALUES (?,?,NULL,'adm1',?,?,?,?)",
      `region-${id}`, cc, `region-${id}`, `region-${id}`, now, now);
    ins("INSERT INTO locations (id,country_code,parent_id,level,slug,name_ar,created_at,updated_at) VALUES (?,?,?,'adm2',?,?,?,?)",
      id, cc, `region-${id}`, id, id, now, now);
  }
  for (const [id, cc, phone, role, status] of [
    ['seller', 'EG', '+201000000001', 'user', 'active'],
    ['buyer', 'EG', '+201000000002', 'user', 'active'],
    ['banned', 'EG', '+201000000003', 'user', 'banned'],
    ['mod-eg', 'EG', null, 'moderator', 'active'],
    ['mod-sa', 'SA', null, 'moderator', 'active'],
  ]) {
    ins('INSERT INTO users (id,country_code,display_name,phone_e164,role,status,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)',
      id, cc, id, phone, role, status, now, now);
  }
  return db;
}

function seed(db, over = {}) {
  const now = Date.now();
  const r = { id: 'l1', country_code: 'EG', seller_id: 'seller', category_id: 'cat-eg',
    city_id: 'city-eg', title: 'سيارة للبيع', status: 'active', ...over };
  db.prepare(
    'INSERT INTO listings (id,country_code,seller_id,category_id,city_id,slug,title,description,' +
    'title_norm,desc_norm,price_minor,currency_code,price_type,status,contact_hidden,show_phone,' +
    'sort_at,published_at,expires_at,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
  ).run(r.id, r.country_code, r.seller_id, r.category_id, r.city_id, r.id, r.title, 'وصف',
    normalizeArabic(r.title), normalizeArabic('وصف'), 1000, 'EGP', 'fixed', r.status,
    0, 1, now, now, now + 3600000, now, now);
  return r;
}
const envWith = (db, extra = {}) => ({ DB: d1Shim(db), SESSION_SIGNING_KEY: KEY, MFA_ENCRYPTION_KEY: ENC_KEY, ...extra });

test('revoked session and sid-less token are rejected on phase2 routes', async () => {
  const db = makeDb(); seed(db);
  const { tok, sid } = await mint('buyer', 'EG');
  const ok = await handleRequest(req('/api/listings/l1/reveal-contact?country=EG', {
    method: 'POST', headers: auth(tok), body: '{}',
  }), envWith(db));
  assert.equal(ok.status, 200);
  db.prepare('UPDATE sessions SET revoked_at = ? WHERE id = ?').run(Date.now(), sid);
  const revoked = await handleRequest(req('/api/listings/l1/reveal-contact?country=EG', {
    method: 'POST', headers: auth(tok), body: '{}',
  }), envWith(db));
  assert.equal(revoked.status, 401);
  const sidless = await signSessionJwt({ sub: 'buyer', country: 'EG', role: 'user' }, KEY, { nowMs: Date.now() });
  const res2 = await handleRequest(req('/api/listings/l1/reveal-contact?country=EG', {
    method: 'POST', headers: auth(sidless), body: '{}',
  }), envWith(db));
  assert.equal(res2.status, 401);
});

test('non-public preview is private no-store; banned seller not public', async () => {
  const db = makeDb();
  seed(db, { id: 'pending1', status: 'pending_review' });
  seed(db, { id: 'banned1', seller_id: 'banned' });
  const { tok } = await mint('seller', 'EG');
  const preview = await handleRequest(req('/api/listings/pending1?country=EG', {
    headers: auth(tok),
  }), envWith(db));
  assert.equal(preview.status, 200);
  assert.match(preview.headers.get('cache-control') ?? '', /private, no-store/);
  const guest = await handleRequest(req('/api/listings/banned1?country=EG'), envWith(db));
  assert.equal(guest.status, 404);
  const browse = await handleRequest(req('/api/listings?country=EG'), envWith(db));
  const body = await browse.json();
  assert.ok(!JSON.stringify(body).includes('banned1'));
});

test('moderation: cross-country and self-moderation rejected', async () => {
  const db = makeDb(); seed(db, { id: 'pend', status: 'pending_review' });
  const sa = await mint('mod-sa', 'SA', 'moderator');
  const cross = await handleRequest(req('/api/listings/pend/moderate', {
    method: 'POST', headers: auth(sa.tok), body: JSON.stringify({ decision: 'approve' }),
  }), envWith(db));
  assert.equal(cross.status, 404);
  db.prepare("UPDATE users SET role = 'moderator' WHERE id = 'seller'").run();
  const self = await mint('seller', 'EG', 'moderator');
  const own = await handleRequest(req('/api/listings/pend/moderate', {
    method: 'POST', headers: auth(self.tok), body: JSON.stringify({ decision: 'approve' }),
  }), envWith(db));
  assert.equal(own.status, 404);
  assert.equal(db.prepare("SELECT status FROM listings WHERE id = 'pend'").get().status, 'pending_review');
});

test('reveal blocked pair gets 404', async () => {
  const db = makeDb(); seed(db);
  const now = Date.now();
  db.prepare('INSERT INTO blocks (country_code,blocker_id,blocked_id,created_at) VALUES (?,?,?,?)')
    .run('EG', 'seller', 'buyer', now);
  const { tok } = await mint('buyer', 'EG');
  const res = await handleRequest(req('/api/listings/l1/reveal-contact?country=EG', {
    method: 'POST', headers: auth(tok), body: '{}',
  }), envWith(db));
  assert.equal(res.status, 404);
});

test('create listing client_id dedupe + q cap', async () => {
  const db = makeDb();
  const { tok } = await mint('seller', 'EG');
  const payload = { title: 'هاتف جديد للبيع', description: 'وصف كامل للهاتف',
    category_id: 'cat-eg', city_id: 'city-eg', price_minor: 5000,
    client_id: 'retry-key-12345678' };
  const first = await handleRequest(req('/api/listings', {
    method: 'POST', headers: auth(tok), body: JSON.stringify(payload),
  }), envWith(db));
  assert.ok([200, 201].includes(first.status), String(first.status));
  const second = await handleRequest(req('/api/listings', {
    method: 'POST', headers: auth(tok), body: JSON.stringify(payload),
  }), envWith(db));
  assert.equal(second.status, 200);
  assert.equal((await second.json()).deduped, true);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM listings').get().n, 1);
  const longQ = await handleRequest(req(`/api/listings?country=EG&q=${'x'.repeat(201)}`), envWith(db));
  assert.equal(longQ.status, 400);
});

test('CORS allowlist, preflight and security headers', async () => {
  const db = makeDb();
  const env = envWith(db, { CORS_ORIGINS: 'https://app.example.com' });
  const ok = await handleRequest(req('/api/health', {
    headers: { origin: 'https://app.example.com' },
  }), env);
  assert.equal(ok.headers.get('access-control-allow-origin'), 'https://app.example.com');
  assert.equal(ok.headers.get('x-content-type-options'), 'nosniff');
  const evil = await handleRequest(req('/api/health', {
    headers: { origin: 'https://evil.example.com' },
  }), env);
  assert.equal(evil.headers.get('access-control-allow-origin'), null);
  const pre = await handleRequest(req('/api/listings', {
    method: 'OPTIONS',
    headers: { origin: 'https://app.example.com', 'access-control-request-method': 'POST' },
  }), env);
  assert.equal(pre.status, 204);
});

test('cron cleanup deletes expired rows and flips expired listings', async () => {
  const db = makeDb(); seed(db);
  const now = Date.now();
  db.prepare('UPDATE listings SET expires_at = ? WHERE id = ?').run(now - 1000, 'l1');
  db.prepare(
    'INSERT INTO otp_challenges (id,channel,destination,purpose,code_hash,attempts,max_attempts,expires_at,created_at) VALUES (?,?,?,?,?,0,5,?,?)',
  ).run('otp-old', 'email', 'a@b.c', 'login', 'v1:x:y', now - 2 * 86400000, now - 2 * 86400000);
  await handleScheduled(envWith(db));
  assert.equal(db.prepare("SELECT status FROM listings WHERE id = 'l1'").get().status, 'expired');
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM otp_challenges').get().n, 0);
});

test('MFA enrolled: OTP gives challenge not session; verify once only', async () => {
  const db = makeDb();
  const now = Date.now();
  db.prepare("UPDATE users SET email = 'mfa@example.com', email_verified_at = ? WHERE id = 'buyer'").run(now);
  db.prepare(
    'INSERT INTO identities (id,user_id,provider,provider_subject,email,linked_at,last_used_at) VALUES (?,?,?,?,?,?,?)',
  ).run('id1', 'buyer', 'email_otp', 'mfa@example.com', 'mfa@example.com', now, now);
  const begin = await beginMfaEnrollment({
    userId: 'buyer', accountLabel: 'mfa@example.com', encryptionKey: ENC_KEY, nowMs: now,
  });
  const confirm = await confirmMfaEnrollment({
    record: begin.record, code: await totp(begin.secretBase32, now),
    encryptionKey: ENC_KEY, nowMs: now,
  });
  assert.equal(confirm.ok, true);
  const r = confirm.record;
  db.prepare(
    'INSERT INTO user_mfa (user_id,secret_encrypted,enabled_at,last_counter,failed_attempts,locked_until,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)',
  ).run(r.user_id, r.secret_encrypted, r.enabled_at, r.last_counter, 0, null, now, now);
  for (const c of confirm.recoveryRecords) {
    db.prepare('INSERT INTO mfa_recovery_codes (id,user_id,code_hash,used_at,created_at) VALUES (?,?,?,NULL,?)')
      .run(c.id, 'buyer', c.code_hash, now);
  }
  const challenge = await createOtpChallenge({
    channel: 'email', destination: 'mfa@example.com', nowMs: Date.now(),
  });
  db.prepare(
    'INSERT INTO otp_challenges (id,channel,destination,purpose,code_hash,attempts,max_attempts,expires_at,created_at) VALUES (?,?,?,?,?,0,5,?,?)',
  ).run(challenge.id, 'email', 'mfa@example.com', 'login', challenge.codeHash,
    challenge.expiresAtMs, challenge.createdAtMs);
  const verify = await handleRequest(req('/api/auth/otp/verify', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ channel: 'email', identifier: 'mfa@example.com', code: challenge.code, country_code: 'EG' }),
  }), envWith(db));
  assert.equal(verify.status, 401);
  const vbody = await verify.json();
  assert.equal(vbody.mfa_required, true);
  assert.ok(vbody.challenge_token);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM sessions').get().n, 0);
  const code = await totp(begin.secretBase32, Date.now() + 30000);
  const login = await handleRequest(req('/api/auth/mfa/login/verify', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ challenge_token: vbody.challenge_token, code }),
  }), envWith(db));
  assert.equal(login.status, 200, JSON.stringify(await login.clone().json()));
  const replay = await handleRequest(req('/api/auth/mfa/login/verify', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ challenge_token: vbody.challenge_token, code }),
  }), envWith(db));
  assert.equal(replay.status, 401);
});
