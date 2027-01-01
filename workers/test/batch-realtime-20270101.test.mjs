// Batch-realtime (2027-01-01): GET /api/chat/badge-summary replaces
// three independent badge pollers (full conversation list q15s web /
// q30s mobile + notifications list & unread-count q60s web) with one
// request + one SQL statement; call signals carry the call state so
// the 1s call poll drops its second GET. Real SQLite + real
// migrations + D1 shim, same harness shape as chat.test.mjs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { handlePhase4Route } from '../src/chat-routes.ts';
import { ChatDO, AuctionDO } from '../src/chat-do.ts';
import { signSessionJwt, sha256Hex } from '../src/auth.mjs';

const KEY = 'test-signing-key-batch-realtime-suite';
const req = (path, init) => new Request(`https://api.invalid${path}`, init);

function d1Shim(db) {
  const wrapStmt = (sql) => {
    const stmt = db.prepare(sql);
    const wrap = (values) => ({
      bind: (...more) => wrap([...values, ...more]),
      async all() {
        return { results: stmt.all(...values.map((v) => v ?? null)).map((r) => ({ ...r })) };
      },
      async first() {
        const row = stmt.get(...values.map((v) => v ?? null));
        return row ? { ...row } : null;
      },
      async run() {
        const info = stmt.run(...values.map((v) => v ?? null));
        return { meta: { changes: Number(info.changes) } };
      },
      _sql: sql,
      _values: values,
    });
    return wrap([]);
  };
  return {
    prepare: wrapStmt,
    async batch(statements) {
      const out = [];
      db.exec('BEGIN');
      try {
        for (const stmt of statements) out.push(await stmt.run());
        db.exec('COMMIT');
      } catch (err) {
        db.exec('ROLLBACK');
        throw err;
      }
      return out;
    },
  };
}

function doNamespace(Klass, envRef) {
  const instances = new Map();
  return {
    instances,
    idFromName: (name) => name,
    get(name) {
      if (!instances.has(name)) {
        const storage = new Map();
        const tags = new Map();
        const state = {
          storage: {
            get: async (k) => storage.get(k),
            put: async (k, v) => { storage.set(k, v); },
          },
          acceptWebSocket: (ws, wsTags) => { tags.set(ws, wsTags ?? []); },
          getWebSockets: () => [...tags.keys()],
          getTags: (ws) => tags.get(ws) ?? [],
        };
        instances.set(name, new Klass(state, envRef.env));
      }
      const instance = instances.get(name);
      return { fetch: (request) => instance.fetch(request) };
    },
  };
}

function makeEnv(db) {
  const envRef = { env: null };
  const env = {
    DB: d1Shim(db),
    SESSION_SIGNING_KEY: KEY,
    DEFAULT_COUNTRY: 'EG',
    CHAT_DO: doNamespace(ChatDO, envRef),
    AUCTION_DO: doNamespace(AuctionDO, envRef),
  };
  envRef.env = env;
  return env;
}

let currentDb = null;
async function auth(sub, country) {
  const sid = crypto.randomUUID();
  const now = Date.now();
  const tok = await signSessionJwt(
    { sub, country, role: 'user', sid }, KEY, { nowMs: now });
  currentDb.prepare(
    'INSERT INTO sessions (id,user_id,token_hash,refresh_hash,created_at,last_used_at,expires_at) VALUES (?,?,?,?,?,?,?)',
  ).run(sid, sub, await sha256Hex(tok),
    await sha256Hex(tok + ':refresh'), now, now, now + 86400000);
  return { authorization: `Bearer ${tok}`, 'content-type': 'application/json' };
}
const call = (env, path, init) =>
  handlePhase4Route(req(path, init), env, new URL(`https://api.invalid${path}`));
const bodyOf = async (res) => ({ status: res.status, body: await res.json() });

function makeDb() {
  const db = new DatabaseSync(':memory:');
  currentDb = db;
  db.exec('PRAGMA foreign_keys = ON');
  for (const file of [
    '0001_core.sql', '0002_country_isolation.sql', '0002_mfa.sql',
    '0003_apple_native_replay.sql', '0004_phase2_listings.sql',
    '0005_phase2_engagement.sql', '0006_phase2_discovery.sql',
    '0007_phase2_social.sql', '0008_phase2_jobs.sql',
    '0009_phase2_groupa.sql', '0010_phase2_groupb.sql',
    '0011_phase2_groupc.sql', '0012_gap_review.sql',
    '0026_locations_completeness.sql', '0013_phase3_media.sql',
    '0014_phase4_chat_auctions_calls.sql',
    '0021_phase6_notifications.sql',
  ]) {
    db.exec(readFileSync(new URL(`../migrations/${file}`, import.meta.url), 'utf8'));
  }
  const now = Date.now();
  const ins = (sql, ...v) => db.prepare(sql).run(...v);
  ins("INSERT OR IGNORE INTO countries VALUES ('EG','مصر','Egypt','EGP','+20',1,1,?,?)", now, now);
  ins("INSERT OR IGNORE INTO countries VALUES ('SA','السعودية','Saudi Arabia','SAR','+966',1,0,?,?)", now, now);
  [['seller-eg', 'EG', 'بائع'], ['buyer-eg', 'EG', 'مشتري'],
    ['buyer-sa', 'SA', 'مشتري سعودي']].forEach(([id, cc, name], i) => {
    ins('INSERT INTO users (id,country_code,display_name,email,phone_e164,email_verified_at,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)',
      id, cc, name, `${id}@example.invalid`, `+20100000030${i}`, now, now, now);
  });
  // buyer-eg: convo A unread 3 (seq 5, read 2), convo B unread 0,
  // convo C archived unread 9 (excluded, mirrors list default),
  // convo D left unread 7 (excluded). SA trap convo for buyer-sa.
  const convo = (id, cc, lastSeq) => ins(
    'INSERT INTO conversations (id,country_code,last_seq,last_message_at,created_at,updated_at) VALUES (?,?,?,?,?,?)',
    id, cc, lastSeq, now, now, now);
  const part = (cid, uid, read, archived = null, left = null) => ins(
    'INSERT INTO conversation_participants (conversation_id,user_id,last_read_seq,archived_at,left_at,joined_at) VALUES (?,?,?,?,?,?)',
    cid, uid, read, archived, left, now);
  convo('cv-a', 'EG', 5); part('cv-a', 'buyer-eg', 2); part('cv-a', 'seller-eg', 5);
  convo('cv-b', 'EG', 4); part('cv-b', 'buyer-eg', 4); part('cv-b', 'seller-eg', 4);
  convo('cv-c', 'EG', 9); part('cv-c', 'buyer-eg', 0, now); part('cv-c', 'seller-eg', 9);
  convo('cv-d', 'EG', 7); part('cv-d', 'buyer-eg', 0, null, now); part('cv-d', 'seller-eg', 7);
  convo('cv-sa', 'SA', 6); part('cv-sa', 'buyer-sa', 0);
  // Notifications: buyer-eg 2 unread EG + 1 read; SA trap row.
  const notif = (id, uid, cc, readAt) => ins(
    'INSERT INTO notifications (id,user_id,country_code,kind,title_key,read_at,created_at) VALUES (?,?,?,?,?,?,?)',
    id, uid, cc, 'new_message', 'k', readAt, now);
  notif('n1', 'buyer-eg', 'EG', null);
  notif('n2', 'buyer-eg', 'EG', null);
  notif('n3', 'buyer-eg', 'EG', now);
  notif('n4', 'buyer-sa', 'SA', null);
  return { db, now, ins };
}

test('badge-summary: counts mirror list semantics, country-isolated', async () => {
  const { db } = makeDb();
  const env = makeEnv(db);
  const buyer = await auth('buyer-eg', 'EG');
  const res = await bodyOf(await call(env, '/api/chat/badge-summary',
    { headers: buyer }));
  assert.equal(res.status, 200);
  assert.equal(res.body.country_code, 'EG');
  assert.equal(res.body.chat_unread, 3);
  assert.equal(res.body.notifications_unread, 2);
  assert.equal(res.body.incoming_call, null);
  assert.equal(typeof res.body.server_time, 'number');
  // SA user sees only SA counts.
  const sa = await auth('buyer-sa', 'SA');
  const resSa = await bodyOf(await call(env, '/api/chat/badge-summary',
    { headers: sa }));
  assert.equal(resSa.body.chat_unread, 6);
  assert.equal(resSa.body.notifications_unread, 1);
  // Cross-country query param is the standard 409, never a leak.
  const cross = await bodyOf(await call(env,
    '/api/chat/badge-summary?country=SA', { headers: buyer }));
  assert.equal(cross.status, 409);
  assert.equal(cross.body.code, 'country_switch_required');
});

test('badge-summary: guest 401, wrong method 405, ringing call surfaced fresh only', async () => {
  const { db, now, ins } = makeDb();
  const env = makeEnv(db);
  const guest = await bodyOf(await call(env, '/api/chat/badge-summary'));
  assert.equal(guest.status, 401);
  const buyer = await auth('buyer-eg', 'EG');
  const post = await bodyOf(await call(env, '/api/chat/badge-summary',
    { method: 'POST', headers: buyer, body: '{}' }));
  assert.equal(post.status, 405);
  // Fresh ringing call to buyer-eg appears; stale (>45s) does not.
  ins('INSERT INTO calls (id,country_code,conversation_id,caller_id,callee_id,kind,state,client_call_id,created_at) VALUES (?,?,?,?,?,?,?,?,?)',
    'call-1', 'EG', 'cv-a', 'seller-eg', 'buyer-eg', 'video',
    'ringing', 'cc-12345678', now);
  const ringing = await bodyOf(await call(env, '/api/chat/badge-summary',
    { headers: buyer }));
  assert.equal(ringing.body.incoming_call.call_id, 'call-1');
  assert.equal(ringing.body.incoming_call.conversation_id, 'cv-a');
  assert.equal(ringing.body.incoming_call.caller_id, 'seller-eg');
  assert.equal(ringing.body.incoming_call.kind, 'video');
  db.prepare('UPDATE calls SET created_at = ? WHERE id = ?')
    .run(now - 46000, 'call-1');
  const stale = await bodyOf(await call(env, '/api/chat/badge-summary',
    { headers: buyer }));
  assert.equal(stale.body.incoming_call, null);
  // Caller does not see own outgoing call as incoming.
  const seller = await auth('seller-eg', 'EG');
  db.prepare('UPDATE calls SET created_at = ? WHERE id = ?').run(now, 'call-1');
  const outgoing = await bodyOf(await call(env, '/api/chat/badge-summary',
    { headers: seller }));
  assert.equal(outgoing.body.incoming_call, null);
});

test('signals response carries call state (one request per poll tick)', async () => {
  const { db, now, ins } = makeDb();
  const env = makeEnv(db);
  ins('INSERT INTO calls (id,country_code,conversation_id,caller_id,callee_id,kind,state,client_call_id,created_at) VALUES (?,?,?,?,?,?,?,?,?)',
    'call-2', 'EG', 'cv-a', 'seller-eg', 'buyer-eg', 'audio',
    'ringing', 'cc-87654321', now);
  const buyer = await auth('buyer-eg', 'EG');
  const res = await bodyOf(await call(env,
    '/api/voice/calls/call-2/signals?after_seq=0', { headers: buyer }));
  assert.equal(res.status, 200);
  assert.deepEqual(res.body.signals, []);
  assert.equal(res.body.call.id, 'call-2');
  assert.equal(res.body.call.state, 'ringing');
  assert.equal(res.body.call.caller_id, 'seller-eg');
  // Non-participant still 404 (state never leaks).
  const sa = await auth('buyer-sa', 'SA');
  const foreign = await bodyOf(await call(env,
    '/api/voice/calls/call-2/signals?after_seq=0', { headers: sa }));
  assert.equal(foreign.status, 404);
});
