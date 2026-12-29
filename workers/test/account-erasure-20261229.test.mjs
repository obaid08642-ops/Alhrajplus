// Account hard-delete finalization: real SQLite, all real
// migrations (incl. 0049), FK on. The deletion request only
// soft-deletes; these tests pin the second half -- admin queue,
// admin erase, 48h cron sweep, media bytes first (fail-closed),
// PII gone, counterpart thread + coins ledger + audit integrity
// kept, country isolation.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import {
  eraseAccount, listPendingErasures, runAccountErasureSweep,
  erasureEligibility, ERASURE_GRACE_MS,
} from '../src/account-erasure.mjs';
import { handlePhase5AdminRoute } from '../src/phase5-admin.ts';
import { normalizeArabic } from '../src/logic.mjs';
import { signSessionJwt, sha256Hex } from '../src/auth.mjs';

const KEY = 'test-signing-key-account-erasure';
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
    async batch(stmts) {
      db.exec('BEGIN');
      try {
        const out = [];
        for (const s of stmts) out.push(await s.run());
        db.exec('COMMIT');
        return out;
      } catch (err) { db.exec('ROLLBACK'); throw err; }
    },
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
    ins('INSERT INTO categories (id,country_code,slug,name_ar,created_at,updated_at) VALUES (?,?,?,?,?,?)',
      `cat-${cc.toLowerCase()}`, cc, 'vehicles', 'مركبات', now, now);
    ins("INSERT INTO locations (id,country_code,parent_id,level,slug,name_ar,created_at,updated_at) VALUES (?,?,NULL,'adm1',?,?,?,?)",
      `region-${cc}`, cc, 'region', 'المنطقة', now, now);
    ins("INSERT INTO locations (id,country_code,parent_id,level,slug,name_ar,created_at,updated_at) VALUES (?,?,?,'adm2',?,?,?,?)",
      `city-${cc.toLowerCase()}`, cc, `region-${cc}`, 'capital', 'العاصمة', now, now);
  }
  let seq = 0;
  for (const [id, cc, role] of [
    ['admin-eg', 'EG', 'admin'], ['mod-eg', 'EG', 'moderator'],
    ['victim-eg', 'EG', 'user'], ['peer-eg', 'EG', 'user'],
    ['victim-sa', 'SA', 'user'],
  ]) {
    ins('INSERT INTO users (id,country_code,display_name,email,phone_e164,role,profile_json,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?)',
      id, cc, `Name ${id}`, `${id}@test.example`, `+2010000001${seq++}`, role,
      JSON.stringify({ bio: `bio of ${id}`, city: 'Cairo' }), now, now);
  }
  return db;
}

function seedVictim(db, now) {
  const ins = (sql, ...v) => db.prepare(sql).run(...v);
  // Soft-deleted 49h ago: past the promised 48h review window.
  ins("UPDATE users SET status = 'deleted', deleted_at = ? WHERE id = 'victim-eg'",
    now - ERASURE_GRACE_MS - 3_600_000);
  ins("UPDATE users SET status = 'deleted', deleted_at = ? WHERE id = 'victim-sa'",
    now - ERASURE_GRACE_MS - 3_600_000);
  ins('INSERT INTO listings (id,country_code,seller_id,category_id,city_id,slug,title,description,title_norm,desc_norm,price_minor,currency_code,status,lat,lng,sort_at,published_at,expires_at,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
    'l-victim', 'EG', 'victim-eg', 'cat-eg', 'city-eg', 'l-victim',
    'سيارة الضحية', 'وصف خاص', normalizeArabic('سيارة الضحية'), normalizeArabic('وصف خاص'),
    100000, 'EGP', 'active', 30.05, 31.25, now, now, now + 3_600_000, now, now);
  ins('INSERT INTO media_assets (id,country_code,owner_id,listing_id,kind,r2_key,thumb_r2_key,mime_type,size_bytes,status,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)',
    'm-1', 'EG', 'victim-eg', 'l-victim', 'image', 'eg/media/victim-eg/m-1.jpg',
    'eg/media/victim-eg/m-1-thumb.jpg', 'image/jpeg', 1234, 'ready', now);
  ins('INSERT INTO identities (id,user_id,provider,provider_subject,email,password_hash,linked_at) VALUES (?,?,?,?,?,?,?)',
    'id-1', 'victim-eg', 'google', 'google-sub-123', 'victim-eg@test.example', 'hash', now);
  ins('INSERT INTO sessions (id,user_id,token_hash,refresh_hash,device_label,created_at,last_used_at,expires_at,revoked_at) VALUES (?,?,?,?,?,?,?,?,?)',
    's-1', 'victim-eg', 'th', 'rh', 'phone', now, now, now + 1000, now);
  ins('INSERT INTO push_subscriptions (id,user_id,country_code,platform,endpoint,keys_json,created_at,last_seen_at) VALUES (?,?,?,?,?,?,?,?)',
    'p-1', 'victim-eg', 'EG', 'web', 'https://push.example/abc', '{}', now, now);
  ins('INSERT INTO saved_searches (id,user_id,country_code,name,q,signature,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)',
    'ss-1', 'victim-eg', 'EG', 'بحثي', 'سيارة', 'sig-1', now, now);
  ins('INSERT INTO favorites (user_id,listing_id,country_code,created_at) VALUES (?,?,?,?)',
    'peer-eg', 'l-victim', 'EG', now);
  ins('INSERT INTO kyc_submissions (id,user_id,country_code,document_type,front_key,selfie_key,status,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?)',
    'k-1', 'victim-eg', 'EG', 'national_id', 'eg/kyc/front.jpg', 'eg/kyc/selfie.jpg', 'approved', now, now);
  ins('INSERT INTO conversations (id,country_code,listing_id,kind,last_seq,created_at,updated_at) VALUES (?,?,?,?,?,?,?)',
    'c-1', 'EG', 'l-victim', 'direct', 2, now, now);
  ins('INSERT INTO conversation_participants (conversation_id,user_id,joined_at) VALUES (?,?,?)', 'c-1', 'victim-eg', now);
  ins('INSERT INTO conversation_participants (conversation_id,user_id,joined_at) VALUES (?,?,?)', 'c-1', 'peer-eg', now);
  ins('INSERT INTO messages (id,conversation_id,country_code,sender_id,client_msg_id,seq,kind,body,media_id,payload_json,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)',
    'msg-1', 'c-1', 'EG', 'victim-eg', 'client-msg-1', 1, 'text', 'رقمي 01000000000', 'm-1', '{"x":1}', now);
  ins('INSERT INTO messages (id,conversation_id,country_code,sender_id,client_msg_id,seq,kind,body,created_at) VALUES (?,?,?,?,?,?,?,?,?)',
    'msg-2', 'c-1', 'EG', 'peer-eg', 'client-msg-2', 2, 'text', 'تمام شكرا', now);
  ins('INSERT INTO coins_ledger (id,user_id,country_code,delta,balance_after,reason,idempotency_key,created_at) VALUES (?,?,?,?,?,?,?,?)',
    'coin-1', 'victim-eg', 'EG', 50, 50, 'publish_listing', 'coin-key-1', now);
  ins('INSERT INTO audit_log (id,country_code,actor_id,actor_kind,action,target_type,target_id,details_json,ip_hash,created_at) VALUES (?,?,?,?,?,?,?,?,?,?)',
    'audit-1', 'EG', 'victim-eg', 'user', 'listing.create', 'listing', 'l-victim',
    '{"email":"victim-eg@test.example"}', 'iphash', now);
  ins('INSERT INTO otp_challenges (id,channel,destination,code_hash,purpose,expires_at,created_at) VALUES (?,?,?,?,?,?,?)',
    'otp-1', 'email', 'victim-eg@test.example', 'ch', 'login', now + 1000, now);
}

const one = (db, sql, ...v) => db.prepare(sql).get(...v);
const count = (db, sql, ...v) => one(db, sql, ...v).n;

test('eligibility: 48h window, force, already erased, not deleted', () => {
  const now = 1_000_000_000_000;
  const deleted = { status: 'deleted', deleted_at: now - 1000, erased_at: null };
  assert.equal(erasureEligibility(deleted, now).code, 'not_eligible');
  assert.equal(erasureEligibility(deleted, now, true).ok, true);
  assert.equal(
    erasureEligibility({ ...deleted, deleted_at: now - ERASURE_GRACE_MS }, now).ok, true);
  assert.equal(erasureEligibility({ status: 'active', deleted_at: null }, now).code, 'not_deleted');
  assert.equal(erasureEligibility({ ...deleted, erased_at: now }, now).code, 'already_erased');
  assert.equal(erasureEligibility(null, now).code, 'not_found');
});

test('eraseAccount: PII gone, bytes deleted first, counterpart + ledger kept', async () => {
  const db = makeDb();
  const now = Date.now();
  seedVictim(db, now);
  const deletedKeys = [];
  const bucket = { async delete(keys) { deletedKeys.push(...keys); } };
  const res = await eraseAccount(d1Shim(db), bucket, {
    userId: 'victim-eg', country: 'EG', nowMs: now,
    actorId: 'admin-eg', actorKind: 'admin',
  });
  assert.equal(res.ok, true, JSON.stringify(res));
  assert.equal(res.media_keys, 4); // main + thumb + kyc front + selfie
  assert.deepEqual(deletedKeys.sort(), [
    'eg/kyc/front.jpg', 'eg/kyc/selfie.jpg',
    'eg/media/victim-eg/m-1-thumb.jpg', 'eg/media/victim-eg/m-1.jpg',
  ]);
  const user = one(db, 'SELECT * FROM users WHERE id = ?', 'victim-eg');
  assert.equal(user.display_name, '');
  assert.equal(user.email, null);
  assert.equal(user.phone_e164, null);
  assert.equal(user.profile_json, '{}');
  assert.equal(user.status, 'deleted');
  assert.equal(user.erased_at, now);
  for (const [table, col] of [
    ['identities', 'user_id'], ['sessions', 'user_id'],
    ['push_subscriptions', 'user_id'], ['saved_searches', 'user_id'],
    ['kyc_submissions', 'user_id'], ['media_assets', 'owner_id'],
    ['conversation_participants', 'user_id'],
  ]) {
    assert.equal(count(db, `SELECT COUNT(*) n FROM ${table} WHERE ${col} = ?`, 'victim-eg'), 0, table);
  }
  assert.equal(count(db, "SELECT COUNT(*) n FROM otp_challenges WHERE destination = 'victim-eg@test.example'"), 0);
  const listing = one(db, 'SELECT * FROM listings WHERE id = ?', 'l-victim');
  assert.equal(listing.status, 'deleted');
  assert.equal(listing.title, '...');
  assert.equal(listing.description, '');
  assert.equal(listing.lat, null);
  assert.equal(count(db, "SELECT COUNT(*) n FROM listings_fts WHERE title_norm LIKE '%الضحية%'"), 0);
  const msg = one(db, 'SELECT * FROM messages WHERE id = ?', 'msg-1');
  assert.equal(msg.body, '');
  assert.equal(msg.media_id, null);
  assert.ok(msg.deleted_for_all_at);
  // Counterpart thread and message survive.
  assert.equal(one(db, 'SELECT body FROM messages WHERE id = ?', 'msg-2').body, 'تمام شكرا');
  assert.equal(count(db, "SELECT COUNT(*) n FROM conversation_participants WHERE user_id = 'peer-eg'"), 1);
  // Coins ledger + audit integrity kept, audit details scrubbed.
  assert.equal(count(db, "SELECT COUNT(*) n FROM coins_ledger WHERE user_id = 'victim-eg'"), 1);
  const audit = one(db, 'SELECT * FROM audit_log WHERE id = ?', 'audit-1');
  assert.equal(audit.details_json, '{}');
  assert.equal(audit.ip_hash, null);
  const erased = one(db, "SELECT * FROM audit_log WHERE action = 'account.erased'");
  assert.equal(erased.actor_id, 'admin-eg');
  assert.equal(erased.target_id, 'victim-eg');
  assert.ok(!erased.details_json.includes('@'));
  // Idempotent second run.
  const again = await eraseAccount(d1Shim(db), bucket, {
    userId: 'victim-eg', country: 'EG', nowMs: now, force: true,
  });
  assert.equal(again.code, 'already_erased');
});

test('eraseAccount: country isolation + not-yet-eligible + active refused', async () => {
  const db = makeDb();
  const now = Date.now();
  seedVictim(db, now);
  const bucket = { async delete() {} };
  const cross = await eraseAccount(d1Shim(db), bucket, {
    userId: 'victim-sa', country: 'EG', nowMs: now, force: true,
  });
  assert.equal(cross.code, 'not_found');
  assert.equal(one(db, 'SELECT erased_at FROM users WHERE id = ?', 'victim-sa').erased_at, null);
  const active = await eraseAccount(d1Shim(db), bucket, {
    userId: 'peer-eg', country: 'EG', nowMs: now, force: true,
  });
  assert.equal(active.code, 'not_deleted');
  db.prepare("UPDATE users SET deleted_at = ? WHERE id = 'victim-eg'").run(now - 1000);
  const early = await eraseAccount(d1Shim(db), bucket, {
    userId: 'victim-eg', country: 'EG', nowMs: now,
  });
  assert.equal(early.code, 'not_eligible');
  assert.equal(early.eligible_at, now - 1000 + ERASURE_GRACE_MS);
});

test('eraseAccount: media bytes fail-closed without bucket / on delete error', async () => {
  const db = makeDb();
  const now = Date.now();
  seedVictim(db, now);
  const noBucket = await eraseAccount(d1Shim(db), null, {
    userId: 'victim-eg', country: 'EG', nowMs: now,
  });
  assert.equal(noBucket.code, 'media_bucket_missing');
  assert.equal(one(db, 'SELECT erased_at FROM users WHERE id = ?', 'victim-eg').erased_at, null);
  assert.equal(count(db, "SELECT COUNT(*) n FROM identities WHERE user_id = 'victim-eg'"), 1);
  const failing = { async delete() { throw new Error('r2 down'); } };
  const failed = await eraseAccount(d1Shim(db), failing, {
    userId: 'victim-eg', country: 'EG', nowMs: now,
  });
  assert.equal(failed.code, 'media_delete_failed');
  assert.equal(one(db, 'SELECT erased_at FROM users WHERE id = ?', 'victim-eg').erased_at, null);
});

test('sweep erases due accounts only; queue is country-scoped and PII-free', async () => {
  const db = makeDb();
  const now = Date.now();
  seedVictim(db, now);
  const queue = await listPendingErasures(d1Shim(db), 'EG', now);
  assert.deepEqual(queue.map((r) => r.id), ['victim-eg']);
  assert.equal(queue[0].eligible, true);
  assert.ok(!JSON.stringify(queue).includes('@'));
  const bucket = { async delete() {} };
  const summary = await runAccountErasureSweep(d1Shim(db), bucket, now);
  assert.equal(summary.due, 2); // EG + SA rows share this test DB
  assert.equal(summary.erased, 2);
  assert.equal(summary.failed, 0);
  const again = await runAccountErasureSweep(d1Shim(db), bucket, now);
  assert.equal(again.due, 0);
});

async function token(sub, country, role) {
  const sid = crypto.randomUUID();
  const now = Date.now();
  const tok = await signSessionJwt({ sub, country, role, sid }, KEY, { nowMs: now });
  currentDb.prepare(
    'INSERT INTO sessions (id,user_id,token_hash,refresh_hash,created_at,last_used_at,expires_at) VALUES (?,?,?,?,?,?,?)',
  ).run(sid, sub, await sha256Hex(tok), await sha256Hex(tok + ':r'), now, now, now + 86_400_000);
  return tok;
}

test('admin routes: queue + erase, moderator refused, confirm+reason required', async () => {
  const db = makeDb();
  const now = Date.now();
  seedVictim(db, now);
  const deletedKeys = [];
  const env = {
    DB: d1Shim(db), SESSION_SIGNING_KEY: KEY, DEFAULT_COUNTRY: 'EG',
    MEDIA: { async delete(keys) { deletedKeys.push(...keys); } },
  };
  const call = async (path, { method = 'GET', tok = null, body = null } = {}) => {
    const req = new Request(`https://api.invalid${path}`, {
      method,
      headers: {
        'content-type': 'application/json',
        ...(tok ? { authorization: `Bearer ${tok}` } : {}),
      },
      ...(body !== null ? { body: JSON.stringify(body) } : {}),
    });
    const res = await handlePhase5AdminRoute(req, env, new URL(req.url));
    return { status: res.status, data: await res.json() };
  };
  const admin = await token('admin-eg', 'EG', 'admin');
  const mod = await token('mod-eg', 'EG', 'moderator');

  const queue = await call('/api/admin/users/deletion-queue', { tok: admin });
  assert.equal(queue.status, 200, JSON.stringify(queue.data));
  assert.deepEqual(queue.data.items.map((r) => r.id), ['victim-eg']);
  assert.ok(!JSON.stringify(queue.data).includes('@test.example'));

  const modQueue = await call('/api/admin/users/deletion-queue', { tok: mod });
  assert.equal(modQueue.status, 403);

  const noConfirm = await call('/api/admin/users/victim-eg/erase', {
    method: 'POST', tok: admin, body: { reason: 'reviewed' },
  });
  assert.equal(noConfirm.status, 400);

  const modErase = await call('/api/admin/users/victim-eg/erase', {
    method: 'POST', tok: mod, body: { confirm: true, reason: 'reviewed' },
  });
  assert.equal(modErase.status, 403);

  const crossCountry = await call('/api/admin/users/victim-sa/erase', {
    method: 'POST', tok: admin, body: { confirm: true, reason: 'reviewed' },
  });
  assert.equal(crossCountry.status, 404);

  const erased = await call('/api/admin/users/victim-eg/erase', {
    method: 'POST', tok: admin, body: { confirm: true, reason: 'reviewed' },
  });
  assert.equal(erased.status, 200, JSON.stringify(erased.data));
  assert.equal(erased.data.erased, true);
  assert.equal(deletedKeys.length, 4);
  assert.equal(one(db, 'SELECT email FROM users WHERE id = ?', 'victim-eg').email, null);

  const again = await call('/api/admin/users/victim-eg/erase', {
    method: 'POST', tok: admin, body: { confirm: true, reason: 'reviewed' },
  });
  assert.equal(again.status, 200);
  assert.equal(again.data.already_erased, true);
});
