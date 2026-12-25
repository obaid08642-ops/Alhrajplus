// Matrix parity (2026-12-25 watch-1812): scattered non-admin keys:
// mfa enroll expires_in, mfa status recovery_codes_remaining,
// chat presence last_seen, referral/me badge, listings/recent
// country_code. Native keys kept alongside.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { handleRequest } from '../src/index.ts';
import { signSessionJwt, sha256Hex } from '../src/auth.mjs';
import { normalizeArabic } from '../src/logic.mjs';

const KEY = 'test-signing-key-scattered-nonadmin-20261225';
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
async function makeEnv() {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  const migDir = new URL('../migrations/', import.meta.url);
  for (const f of readdirSync(migDir).filter((x) => x.endsWith('.sql')).sort()) {
    db.exec(readFileSync(new URL(f, migDir), 'utf8'));
  }
  const now = Date.now();
  const ins = (sql, ...v) => db.prepare(sql).run(...v);
  ins("INSERT OR IGNORE INTO countries VALUES ('EG','Egypt-ar','Egypt','EGP','+20',1,1,?,?)", now, now);
  ins('INSERT INTO categories (id,country_code,slug,name_ar,created_at,updated_at) VALUES (?,?,?,?,?,?)',
    'cat-eg', 'EG', 'vehicles', 'vehicles-ar', now, now);
  ins("INSERT INTO locations (id,country_code,parent_id,level,slug,name_ar,created_at,updated_at) VALUES (?,?,NULL,'adm1',?,?,?,?)",
    'region-EG', 'EG', 'region', 'region-ar', now, now);
  ins("INSERT INTO locations (id,country_code,parent_id,level,slug,name_ar,created_at,updated_at) VALUES (?,?,?,'adm2',?,?,?,?)",
    'city-eg', 'EG', 'region-EG', 'capital', 'capital-ar', now, now);
  let seq = 0;
  for (const id of ['u-eg', 'peer-eg']) {
    ins('INSERT INTO users (id,country_code,display_name,email,phone_e164,role,created_at,updated_at,last_seen_at) VALUES (?,?,?,?,?,?,?,?,?)',
      id, 'EG', id, `${id}@eg.test`, `+2010000000${seq++}`, 'user', now, now, now - 3600000);
  }
  ins('INSERT INTO listings (id,country_code,seller_id,category_id,city_id,slug,title,description,title_norm,desc_norm,' +
    'price_minor,currency_code,status,sort_at,published_at,expires_at,is_demo,created_at,updated_at) ' +
    'VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
    'l-eg', 'EG', 'peer-eg', 'cat-eg', 'city-eg', 'l-eg', 'car', 'desc here',
    normalizeArabic('car'), normalizeArabic('desc'), 100000, 'EGP', 'active',
    now, now, now + 3600000, 0, now, now);
  const sid = crypto.randomUUID();
  const tok = await signSessionJwt({ sub: 'u-eg', country: 'EG', role: 'user', sid }, KEY, { nowMs: now });
  ins('INSERT INTO sessions (id,user_id,token_hash,refresh_hash,created_at,last_used_at,expires_at) VALUES (?,?,?,?,?,?,?)',
    sid, 'u-eg', await sha256Hex(tok), await sha256Hex(tok + ':r'), now, now, now + 86400000);
  const env = { DB: d1Shim(db), SESSION_SIGNING_KEY: KEY, JWT_SECRET: KEY,
    MFA_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString('base64'),
    DEFAULT_COUNTRY: 'EG', ENVIRONMENT: 'test' };
  return { db, env, tok, now };
}
async function call(env, method, path, tok, body) {
  const headers = { 'content-type': 'application/json' };
  if (tok) headers.authorization = `Bearer ${tok}`;
  const res = await handleRequest(new Request(`https://api.invalid${path}`,
    { method, headers, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) }), env);
  const text = await res.text();
  let json = null; try { json = JSON.parse(text); } catch { /* noop */ }
  return { status: res.status, json, text };
}

test('mfa enroll expires_in + status recovery_codes_remaining', async () => {
  const { db, env, tok, now } = await makeEnv();
  const st0 = await call(env, 'GET', '/api/auth/mfa/status', tok);
  assert.equal(st0.status, 200, st0.text);
  assert.equal(st0.json.enabled, false);
  assert.equal(st0.json.recovery_codes_remaining, 0);
  const en = await call(env, 'POST', '/api/auth/mfa/enroll', tok, {});
  assert.equal(en.status, 200, en.text);
  assert.equal(en.json.expires_in, 600);
  assert.ok(en.json.secret && en.json.otpauth_uri);
  const ins = (sql, ...v) => db.prepare(sql).run(...v);
  ins('INSERT INTO mfa_recovery_codes (id,user_id,code_hash,used_at,created_at) VALUES (?,?,?,?,?)',
    'rc1', 'u-eg', 'hash-one', null, now);
  ins('INSERT INTO mfa_recovery_codes (id,user_id,code_hash,used_at,created_at) VALUES (?,?,?,?,?)',
    'rc2', 'u-eg', 'hash-two', now, now);
  const st1 = await call(env, 'GET', '/api/auth/mfa/status', tok);
  assert.equal(st1.json.pending, true);
  assert.equal(st1.json.recovery_codes_remaining, 1);
});

test('chat presence last_seen + listings/recent country_code', async () => {
  const { env, tok, now } = await makeEnv();
  const self = await call(env, 'GET', '/api/chat/presence/u-eg', tok);
  assert.equal(self.status, 200, self.text);
  assert.equal(self.json.last_seen, new Date(now - 3600000).toISOString());
  assert.equal(self.json.last_seen_at, now - 3600000);
  const recent = await call(env, 'GET', '/api/listings/recent?country=EG', tok);
  assert.equal(recent.status, 200, recent.text);
  assert.equal(recent.json.country_code, 'EG');
  assert.equal(recent.json.country, 'EG');
});

test('referral/me badge tiers on qualified count', async () => {
  const { db, env, tok, now } = await makeEnv();
  const r0 = await call(env, 'GET', '/api/referral/me', tok);
  assert.equal(r0.status, 200, r0.text);
  assert.equal(r0.json.badge, null);
  const ins = (sql, ...v) => db.prepare(sql).run(...v);
  for (let i = 0; i < 5; i += 1) {
    ins('INSERT INTO users (id,country_code,display_name,role,created_at,updated_at) VALUES (?,?,?,?,?,?)',
      `inv-${i}`, 'EG', `inv-${i}`, 'user', now - 86400000 * 30, now);
    ins('INSERT INTO referral_events (id,country_code,referrer_id,invitee_id,code,status,created_at,qualified_at) VALUES (?,?,?,?,?,?,?,?)',
      `re-${i}`, 'EG', 'u-eg', `inv-${i}`, 'CODE1234', 'qualified', now, now);
  }
  const r1 = await call(env, 'GET', '/api/referral/me', tok);
  assert.equal(r1.status, 200, r1.text);
  assert.equal(r1.json.qualified_count, 5);
  assert.ok(typeof r1.json.badge === 'string' && r1.json.badge.length > 0);
});
