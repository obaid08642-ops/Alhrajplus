// Per-user call busy guard (2026-12-29): busy was enforced only per
// conversation, so a second call from another conversation rang on top
// of a live call (and a caller already in a call could start another).
// Direct classifieds only; masked in-app calling, no phone numbers.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { startCall, respondCall } from '../src/chat-engine.ts';

const NOW = 1767000000000;
const HOUR = 3600_000;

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
  return {
    prepare: wrapStmt,
    async batch(stmts) {
      const out = [];
      for (const s of stmts) out.push(await s.run());
      return out;
    },
  };
}

function makeDb() {
  const db = new DatabaseSync(':memory:');
  db.exec(`
    CREATE TABLE conversations (
      id TEXT PRIMARY KEY, country_code TEXT NOT NULL, listing_id TEXT,
      kind TEXT NOT NULL DEFAULT 'direct', last_seq INTEGER NOT NULL DEFAULT 0,
      last_message_at INTEGER, safety_warnings_json TEXT NOT NULL DEFAULT '[]',
      safety_warning_count INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
      dedupe_key TEXT);
    CREATE TABLE conversation_participants (
      conversation_id TEXT NOT NULL, user_id TEXT NOT NULL, role TEXT NOT NULL,
      last_delivered_seq INTEGER NOT NULL DEFAULT 0,
      last_read_seq INTEGER NOT NULL DEFAULT 0, muted_until INTEGER,
      archived_at INTEGER, pinned_at INTEGER,
      cleared_before_seq INTEGER NOT NULL DEFAULT 0,
      joined_at INTEGER NOT NULL, left_at INTEGER,
      PRIMARY KEY (conversation_id, user_id));
    CREATE TABLE blocks (
      blocker_id TEXT NOT NULL, blocked_id TEXT NOT NULL,
      country_code TEXT NOT NULL, reason TEXT, created_at INTEGER NOT NULL,
      PRIMARY KEY (blocker_id, blocked_id));
    CREATE TABLE calls (
      id TEXT PRIMARY KEY, country_code TEXT NOT NULL,
      conversation_id TEXT NOT NULL, listing_id TEXT,
      caller_id TEXT NOT NULL, callee_id TEXT NOT NULL,
      kind TEXT NOT NULL DEFAULT 'audio', state TEXT NOT NULL DEFAULT 'ringing',
      client_call_id TEXT NOT NULL, last_signal_seq INTEGER NOT NULL DEFAULT 0,
      end_reason TEXT, created_at INTEGER NOT NULL, answered_at INTEGER,
      ended_at INTEGER, UNIQUE (caller_id, client_call_id));
    CREATE UNIQUE INDEX uq_calls_ringing_convo
      ON calls(conversation_id) WHERE state = 'ringing';
  `);
  const convo = db.prepare(
    'INSERT INTO conversations (id, country_code, listing_id, created_at,'
    + ' updated_at, dedupe_key) VALUES (?, ?, NULL, ?, ?, ?)');
  const part = db.prepare(
    'INSERT INTO conversation_participants (conversation_id, user_id, role,'
    + ' joined_at) VALUES (?, ?, ?, ?)');
  // conv-1: user-a <-> user-b ; conv-2: user-c <-> user-b ; conv-3: user-a <-> user-d
  for (const [id, x, y] of [['conv-1', 'user-a', 'user-b'],
    ['conv-2', 'user-c', 'user-b'], ['conv-3', 'user-a', 'user-d']]) {
    convo.run(id, 'EG', NOW - HOUR, NOW - HOUR, `dk-${id}`);
    part.run(id, x, 'buyer', NOW - HOUR);
    part.run(id, y, 'seller', NOW - HOUR);
  }
  return db;
}

const ctx = (db, actorId, conversationId, now = NOW) => ({
  db: d1Shim(db), country: 'EG', actorId, conversationId, now,
  allowedHosts: [],
});
const start = (db, actor, convo, clientCallId, now = NOW) =>
  startCall(ctx(db, actor, convo, now),
    { kind: 'audio', clientCallId, listingId: null }, null);
const seedCall = (db, patch = {}) => {
  const c = {
    id: 'call-seed-1', conversation_id: 'conv-1', caller_id: 'user-a',
    callee_id: 'user-b', state: 'accepted', client_call_id: 'client-seed-1',
    created_at: NOW - 60_000, answered_at: NOW - 55_000, ...patch,
  };
  db.prepare(
    'INSERT INTO calls (id, country_code, conversation_id, listing_id,'
    + ' caller_id, callee_id, kind, state, client_call_id, created_at,'
    + ' answered_at) VALUES (?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, ?)')
    .run(c.id, 'EG', c.conversation_id, c.caller_id, c.callee_id, 'audio',
      c.state, c.client_call_id, c.created_at, c.answered_at);
  return c;
};
const callCount = (db) =>
  db.prepare('SELECT COUNT(*) AS n FROM calls').get().n;

test('peer already in an accepted call elsewhere: busy, no second ring', async () => {
  const db = makeDb();
  seedCall(db); // user-b is talking with user-a in conv-1
  const r = await start(db, 'user-c', 'conv-2', 'client-call-c1');
  assert.equal(r.status, 409);
  assert.equal(r.body.code, 'call_peer_busy');
  // No leak of the peer's other call/conversation.
  assert.equal(r.body.call_id, undefined);
  assert.equal(callCount(db), 1);
});

test('caller already in a call cannot start another (self busy)', async () => {
  const db = makeDb();
  seedCall(db); // user-a is talking with user-b
  const r = await start(db, 'user-a', 'conv-3', 'client-call-a2');
  assert.equal(r.status, 409);
  assert.equal(r.body.code, 'call_self_busy');
  assert.equal(r.body.call_id, 'call-seed-1');
  assert.equal(callCount(db), 1);
});

test('peer ringing elsewhere is busy; same-conversation glare unchanged', async () => {
  const db = makeDb();
  seedCall(db, { state: 'ringing', answered_at: null,
    created_at: NOW - 5_000 });
  const cross = await start(db, 'user-c', 'conv-2', 'client-call-c2');
  assert.equal(cross.status, 409);
  assert.equal(cross.body.code, 'call_peer_busy');
  const glare = await start(db, 'user-b', 'conv-1', 'client-call-b1');
  assert.equal(glare.status, 409);
  assert.equal(glare.body.code, 'call_already_ringing');
  assert.equal(callCount(db), 1);
});

test('accepted call in same conversation blocks a second start', async () => {
  const db = makeDb();
  seedCall(db);
  const r = await start(db, 'user-b', 'conv-1', 'client-call-b2');
  assert.equal(r.status, 409);
  assert.equal(r.body.code, 'call_self_busy');
  assert.equal(callCount(db), 1);
});

test('stale accepted call (>12h, crashed client) never locks users out', async () => {
  const db = makeDb();
  seedCall(db, { created_at: NOW - 13 * HOUR, answered_at: NOW - 13 * HOUR });
  const r = await start(db, 'user-c', 'conv-2', 'client-call-c3');
  assert.equal(r.status, 201);
  const stale = db.prepare('SELECT state, end_reason FROM calls WHERE id = ?')
    .get('call-seed-1');
  assert.equal(stale.state, 'ended');
  assert.equal(stale.end_reason, 'stale_accepted');
});

test('timed-out ringing elsewhere does not block; it sweeps to missed', async () => {
  const db = makeDb();
  seedCall(db, { state: 'ringing', answered_at: null,
    created_at: NOW - 60_000 });
  const r = await start(db, 'user-c', 'conv-2', 'client-call-c4');
  assert.equal(r.status, 201);
  assert.equal(db.prepare('SELECT state FROM calls WHERE id = ?')
    .get('call-seed-1').state, 'missed');
});

test('accepting while already in another accepted call is refused', async () => {
  const db = makeDb();
  seedCall(db); // user-b accepted with user-a
  seedCall(db, { id: 'call-seed-2', conversation_id: 'conv-2',
    caller_id: 'user-c', callee_id: 'user-b', state: 'ringing',
    client_call_id: 'client-seed-2', created_at: NOW - 5_000,
    answered_at: null });
  const r = await respondCall(ctx(db, 'user-b', 'conv-2'),
    'call-seed-2', 'accept');
  assert.equal(r.status, 409);
  assert.equal(r.body.code, 'call_self_busy');
  assert.equal(db.prepare('SELECT state FROM calls WHERE id = ?')
    .get('call-seed-2').state, 'ringing');
  // Rejecting the second call still works while busy.
  const rej = await respondCall(ctx(db, 'user-b', 'conv-2'),
    'call-seed-2', 'reject');
  assert.equal(rej.status, 200);
});

test('free peer still rings normally (no false busy)', async () => {
  const db = makeDb();
  seedCall(db, { state: 'ended', answered_at: NOW - 50_000 });
  const r = await start(db, 'user-c', 'conv-2', 'client-call-c5');
  assert.equal(r.status, 201);
  assert.equal(r.body.call.state, 'ringing');
});

test('migration 0050 triggers are the atomic race backstop', async () => {
  const { readFileSync } = await import('node:fs');
  const sql = readFileSync(new URL(
    '../migrations/0050_call_busy_per_user.sql', import.meta.url), 'utf8');
  const db = makeDb();
  db.exec(sql);
  const realNow = Date.now();
  // user-b accepted with user-a right now (wall clock: trigger time).
  seedCall(db, { created_at: realNow - 60_000,
    answered_at: realNow - 55_000 });
  // A racing direct insert ringing user-b from another conversation
  // aborts instead of double-ringing.
  assert.throws(() => seedCall(db, { id: 'call-race-1',
    conversation_id: 'conv-2', caller_id: 'user-c', callee_id: 'user-b',
    state: 'ringing', client_call_id: 'client-race-1',
    created_at: realNow, answered_at: null }), /call_busy/);
  // Accepting a second call for a busy party aborts too (legacy
  // ringing row seeded before the triggers existed).
  const db3 = makeDb();
  seedCall(db3, { created_at: realNow - 60_000,
    answered_at: realNow - 55_000 });
  seedCall(db3, { id: 'call-race-2', conversation_id: 'conv-2',
    caller_id: 'user-c', callee_id: 'user-b', state: 'ringing',
    client_call_id: 'client-race-2', created_at: realNow - 5_000,
    answered_at: null });
  db3.exec(sql);
  assert.throws(() => db3.prepare(
    "UPDATE calls SET state = 'accepted', answered_at = ? WHERE id = ?")
    .run(realNow, 'call-race-2'), /call_busy/);
  assert.equal(db3.prepare('SELECT state FROM calls WHERE id = ?')
    .get('call-race-2').state, 'ringing');
  // Stale accepted (>12h) never blocks an insert.
  const db2 = makeDb();
  db2.exec(sql);
  seedCall(db2, { created_at: realNow - 13 * HOUR,
    answered_at: realNow - 13 * HOUR });
  seedCall(db2, { id: 'call-race-3', conversation_id: 'conv-2',
    caller_id: 'user-c', callee_id: 'user-b', state: 'ringing',
    client_call_id: 'client-race-3', created_at: realNow,
    answered_at: null });
  assert.equal(callCount(db2), 2);
});
