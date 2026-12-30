// S07 gate: ADMIN_MFA_REQUIRED enforced, honest user object, RBAC matrix
// (role x own/foreign country x admin families), team truth, grant
// confirm+reason, audit actor_kind/reason/country, referral review guarded, grant deleted.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { handlePhase5AdminRoute } from '../src/phase5-admin.ts';
import { handleRemainingRoute } from '../src/remaining-routes.ts';
import { signSessionJwt, sha256Hex } from '../src/auth.mjs';
import { presentMe } from '../src/session-account.mjs';

const KEY = 'test-signing-key-s07-admin-mfa-rbac-suite';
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
  ins("INSERT OR IGNORE INTO countries VALUES ('SA','السعودية','Saudi Arabia','SAR','+966',1,0,?,?)", now, now);
  let seq = 0;
  for (const [id, cc, role] of [
    ['admin-eg', 'EG', 'admin'], ['mod-eg', 'EG', 'moderator'],
    ['u-eg', 'EG', 'user'], ['u-sa', 'SA', 'user'],
    ['admin-sa', 'SA', 'admin'],
  ]) {
    ins('INSERT INTO users (id,country_code,display_name,email,phone_e164,role,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)',
      id, cc, id, `${id}@test.dev`, `+2010000000${seq++}`, role, now, now);
  }
  return db;
}

async function token(sub, country, role, { mfaStamp = null } = {}) {
  const sid = crypto.randomUUID();
  const now = Date.now();
  const tok = await signSessionJwt({ sub, country, role, sid }, KEY, { nowMs: now });
  currentDb.prepare(
    'INSERT INTO sessions (id,user_id,token_hash,refresh_hash,created_at,last_used_at,expires_at,mfa_verified_at) VALUES (?,?,?,?,?,?,?,?)',
  ).run(sid, sub, await sha256Hex(tok), await sha256Hex(tok + ':r'), now, now, now + 86_400_000, mfaStamp);
  return tok;
}

function envWith(db, extra = {}) {
  return { DB: d1Shim(db), SESSION_SIGNING_KEY: KEY, DEFAULT_COUNTRY: 'EG', ...extra };
}
async function callAdmin(db, path, { method = 'GET', tok = null, body = null, envExtra = {} } = {}) {
  const req = new Request(`https://api.invalid${path}`, {
    method,
    headers: { 'content-type': 'application/json', ...(tok ? { authorization: `Bearer ${tok}` } : {}) },
    ...(body !== null ? { body: JSON.stringify(body) } : {}),
  });
  const res = await handlePhase5AdminRoute(req, envWith(db, envExtra), new URL(req.url));
  if (res === null) return { status: null, json: null };
  return { status: res.status, json: await res.json().catch(() => null) };
}
async function callRemaining(db, path, { tok = null, envExtra = {} } = {}) {
  const req = new Request(`https://api.invalid${path}`, {
    headers: { ...(tok ? { authorization: `Bearer ${tok}` } : {}) },
  });
  const res = await handleRemainingRoute(req, envWith(db, envExtra), new URL(req.url));
  if (res === null) return { status: null, json: null };
  return { status: res.status, json: await res.json().catch(() => null) };
}

const MFA_ON = { ADMIN_MFA_REQUIRED: 'true' };

test('admin without MFA session is blocked everywhere staff; verified stamp passes; flag off passes', async () => {
  const db = makeDb();
  const plain = await token('admin-eg', 'EG', 'admin');
  const verified = await token('admin-eg', 'EG', 'admin', { mfaStamp: Date.now() });
  for (const path of ['/api/admin/overview', '/api/admin/users', '/api/admin/team',
    '/api/admin/listings', '/api/admin/reports', '/api/admin/referrals']) {
    const r = await callAdmin(db, path, { tok: plain, envExtra: MFA_ON });
    assert.equal(r.status, 403, path);
    assert.equal(r.json.code, 'admin_mfa_required', path);
    const ok = await callAdmin(db, path, { tok: verified, envExtra: MFA_ON });
    assert.notEqual(ok.status, 403, `verified ${path} got ${ok.status}`);
    const off = await callAdmin(db, path, { tok: plain });
    assert.notEqual(off.status, 403, `flag-off ${path} got ${off.status}`);
  }
  // remaining-routes family (logs) same gate
  const logs = await callRemaining(db, '/api/admin/logs', { tok: plain, envExtra: MFA_ON });
  assert.equal(logs.status, 403);
  assert.equal(logs.json.code, 'admin_mfa_required');
});

test('RBAC matrix: user 403, moderator subset only, foreign country moderator 404, admin explicit country', async () => {
  const db = makeDb();
  const user = await token('u-eg', 'EG', 'user');
  const mod = await token('mod-eg', 'EG', 'moderator');
  const admin = await token('admin-eg', 'EG', 'admin', { mfaStamp: Date.now() });
  for (const path of ['/api/admin/listings', '/api/admin/reports', '/api/admin/users', '/api/admin/overview']) {
    assert.equal((await callAdmin(db, path, { tok: user, envExtra: MFA_ON })).status, 403, `user ${path}`);
  }
  assert.equal((await callAdmin(db, '/api/admin/listings', { tok: mod, envExtra: MFA_ON })).status, 200);
  assert.equal((await callAdmin(db, '/api/admin/reports', { tok: mod, envExtra: MFA_ON })).status, 200);
  assert.equal((await callAdmin(db, '/api/admin/users', { tok: mod, envExtra: MFA_ON })).status, 403);
  assert.equal((await callAdmin(db, '/api/admin/overview', { tok: mod, envExtra: MFA_ON })).status, 403);
  assert.equal((await callAdmin(db, '/api/admin/listings?country_code=SA', { tok: mod, envExtra: MFA_ON })).status, 404);
  assert.equal((await callAdmin(db, '/api/admin/listings?country_code=SA', { tok: admin, envExtra: MFA_ON })).status, 200);
  // moderator mutation audits as moderator with country + reason
  const decide = await callAdmin(db, '/api/admin/reports/nope/status', {
    method: 'POST', tok: mod, envExtra: MFA_ON, body: { status: 'dismissed', reason: 'x' },
  });
  assert.equal(decide.status, 404); // missing row, no false audit
});

test('team truth: email + real mfa_enabled; grant needs confirm + reason and audits', async () => {
  const db = makeDb();
  const now = Date.now();
  db.prepare('INSERT INTO user_mfa (user_id, secret_encrypted, enabled_at, created_at, updated_at) VALUES (?,?,?,?,?)')
    .run('admin-eg', 'enc', now, now, now);
  const admin = await token('admin-eg', 'EG', 'admin', { mfaStamp: now });
  const team = await callAdmin(db, '/api/admin/team', { tok: admin, envExtra: MFA_ON });
  assert.equal(team.status, 200);
  const me = team.json.admins.find((a) => a.id === 'admin-eg');
  assert.equal(me.email, 'admin-eg@test.dev');
  assert.equal(me.mfa_enabled, true);
  const mod = team.json.items.find((a) => a.id === 'mod-eg');
  assert.equal(mod.mfa_enabled, false);

  const noConfirm = await callAdmin(db, '/api/admin/team/u-eg/role', {
    method: 'POST', tok: admin, envExtra: MFA_ON, body: { role: 'moderator', reason: 'trust' },
  });
  assert.equal(noConfirm.status, 400);
  assert.equal(noConfirm.json.code, 'confirmation_required');
  const noReason = await callAdmin(db, '/api/admin/team/u-eg/role', {
    method: 'POST', tok: admin, envExtra: MFA_ON, body: { role: 'moderator', confirm: true },
  });
  assert.equal(noReason.status, 400);
  assert.equal(noReason.json.code, 'reason_required');
  const ok = await callAdmin(db, '/api/admin/team/u-eg/role', {
    method: 'POST', tok: admin, envExtra: MFA_ON,
    body: { role: 'moderator', confirm: true, reason: 'trusted reviewer' },
  });
  assert.equal(ok.status, 200);
  const row = db.prepare(
    "SELECT actor_id, actor_kind, country_code, details_json FROM audit_log WHERE action = 'admin.team.role'",
  ).get();
  assert.equal(row.actor_id, 'admin-eg');
  assert.equal(row.actor_kind, 'admin');
  assert.equal(row.country_code, 'EG');
  assert.match(row.details_json, /trusted reviewer/);
});

test('user PII view audited; logs country-exact with reason + actor_kind + search', async () => {
  const db = makeDb();
  const admin = await token('admin-eg', 'EG', 'admin', { mfaStamp: Date.now() });
  const view = await callAdmin(db, '/api/admin/users/u-eg', { tok: admin, envExtra: MFA_ON });
  assert.equal(view.status, 200);
  assert.equal(view.json.email, 'u-eg@test.dev');
  const now = Date.now();
  db.prepare('INSERT INTO audit_log (id,country_code,actor_id,actor_kind,action,target_type,target_id,details_json,created_at) VALUES (?,?,?,?,?,?,?,?,?)')
    .run('a-sa', 'SA', 'admin-sa', 'admin', 'admin.users.ban', 'user', 'u-sa', '{"reason":"sa only"}', now);
  db.prepare('INSERT INTO audit_log (id,country_code,actor_id,actor_kind,action,target_type,target_id,details_json,created_at) VALUES (?,?,?,?,?,?,?,?,?)')
    .run('a-null', null, 'admin-sa', 'admin', 'admin.users.ban', 'user', 'u-sa', '{"reason":"null country"}', now);
  const logs = await callRemaining(db, '/api/admin/logs', { tok: admin, envExtra: MFA_ON });
  assert.equal(logs.status, 200);
  assert.ok(Array.isArray(logs.json));
  assert.ok(logs.json.every((r) => r.country_code === 'EG'));
  const pii = logs.json.find((r) => r.action === 'admin.users.view_pii');
  assert.ok(pii, 'pii view in logs');
  assert.equal(pii.actor_kind, 'admin');
  assert.equal(pii.reason, 'admin.users.view_pii');
  const searched = await callRemaining(db, '/api/admin/logs?q=view_pii', { tok: admin, envExtra: MFA_ON });
  assert.ok(searched.json.length >= 1 && searched.json.every((r) => r.action.includes('view_pii')));
});

test('coins grant deleted (S06); referral review stays MFA-guarded', async () => {
  const db = makeDb();
  const plain = await token('admin-eg', 'EG', 'admin');
  const admin = await token('admin-eg', 'EG', 'admin', { mfaStamp: Date.now() });
  const body = { user_id: 'u-eg', amount: 50, reason: 'referral correction', idempotency_key: 'k1' };
  // No arbitrary grant for anyone, MFA-verified or not: coins are
  // earned by referral only (owner law 2026-12-30).
  for (const tok of [plain, admin]) {
    assert.equal((await callAdmin(db, '/api/admin/coins/grant', {
      method: 'POST', tok, envExtra: MFA_ON, body,
    })).status, 410);
  }
  // The earned-coins admin surface that remains is the referral
  // review queue, behind the same MFA gate as every admin family.
  const blocked = await callAdmin(db, '/api/admin/referrals', { tok: plain, envExtra: MFA_ON });
  assert.equal(blocked.status, 403);
  assert.equal(blocked.json.code, 'admin_mfa_required');
  const ok = await callAdmin(db, '/api/admin/referrals', { tok: admin, envExtra: MFA_ON });
  assert.notEqual(ok.status, 403, `verified referrals got ${ok.status}`);
});

test('presentMe honest MFA fields, never hard-coded', () => {
  const user = { id: 'a1', country_code: 'EG', display_name: 'A', role: 'admin', status: 'active' };
  const on = presentMe(user, { admin_mfa_required: true, mfa_enabled: true, mfa_session_verified: false });
  assert.equal(on.admin_mfa_required, true);
  assert.equal(on.mfa_enabled, true);
  assert.equal(on.mfa_session_verified, false);
  const off = presentMe(user, {});
  assert.equal(off.admin_mfa_required, false);
  assert.equal(off.mfa_enabled, false);
});
