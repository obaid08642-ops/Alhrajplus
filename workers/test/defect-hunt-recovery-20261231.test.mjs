// Defect-hunt leftovers (2026-12-31):
// 1. A referral event stuck qualified-without-credit (crash between
//    the status flip and the ledger credit in an older/partial write)
//    was never re-scanned: qualifyReferrals only looked at pending.
//    The mirror image (pending-with-credit whose invitee was later
//    banned) also never flipped, so clawback could never see it.
// 2. An ended call could be answered: respondCall's UPDATE had no
//    state guard, so a terminal transition landing between the load
//    and the update was overwritten back to accepted.
// 3. Message idempotency key did not compare the payload / reply /
//    forward target: reusing client_msg_id with different media
//    payload (e.g. other location coords) silently deduped to the
//    first message instead of 409 client_msg_id_conflict.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { sendMessage, respondCall } from '../src/chat-engine.ts';
import { qualifyReferrals } from '../src/phase5-coins.ts';

const NOW = 1767000000000;
const DAY = 86400_000;

function d1Shim(db, onPrepare) {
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
        if (onPrepare) onPrepare(sql);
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
      db.exec('BEGIN');
      try {
        for (const s of stmts) out.push(await s.run());
        db.exec('COMMIT');
      } catch (err) {
        db.exec('ROLLBACK');
        throw err;
      }
      return out;
    },
  };
}

function chatDb() {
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
    CREATE TABLE user_vacation_modes (
      user_id TEXT NOT NULL, country_code TEXT NOT NULL,
      active INTEGER NOT NULL DEFAULT 0, ends_at INTEGER,
      pause_notifications INTEGER NOT NULL DEFAULT 1,
      PRIMARY KEY (user_id, country_code));
    CREATE TABLE messages (
      id TEXT PRIMARY KEY, conversation_id TEXT NOT NULL,
      country_code TEXT NOT NULL, sender_id TEXT NOT NULL,
      client_msg_id TEXT NOT NULL, seq INTEGER NOT NULL, kind TEXT NOT NULL,
      body TEXT NOT NULL DEFAULT '', media_id TEXT, reply_to_id TEXT,
      forwarded_from_id TEXT, payload_json TEXT NOT NULL DEFAULT '{}',
      safety_warnings_json TEXT NOT NULL DEFAULT '[]',
      edited_at INTEGER, deleted_for_all_at INTEGER,
      created_at INTEGER NOT NULL,
      UNIQUE (sender_id, client_msg_id));
    CREATE TABLE notifications (
      id TEXT PRIMARY KEY, user_id TEXT NOT NULL, country_code TEXT NOT NULL,
      kind TEXT NOT NULL, title_key TEXT, body_key TEXT, params_json TEXT,
      deep_link TEXT, dedupe_key TEXT UNIQUE, created_at INTEGER NOT NULL);
    CREATE TABLE media_assets (
      id TEXT PRIMARY KEY, country_code TEXT, owner_id TEXT, kind TEXT,
      scope TEXT, status TEXT, mime_type TEXT, size_bytes INTEGER,
      width INTEGER, height INTEGER, duration_ms INTEGER,
      r2_key TEXT, thumb_r2_key TEXT, deleted_at INTEGER);
    CREATE TABLE calls (
      id TEXT PRIMARY KEY, country_code TEXT NOT NULL,
      conversation_id TEXT NOT NULL, listing_id TEXT,
      caller_id TEXT NOT NULL, callee_id TEXT NOT NULL,
      kind TEXT NOT NULL DEFAULT 'audio', state TEXT NOT NULL DEFAULT 'ringing',
      client_call_id TEXT NOT NULL, last_signal_seq INTEGER NOT NULL DEFAULT 0,
      end_reason TEXT, created_at INTEGER NOT NULL, answered_at INTEGER,
      ended_at INTEGER, UNIQUE (caller_id, client_call_id));
    INSERT INTO conversations (id, country_code, created_at, updated_at, dedupe_key)
      VALUES ('conv-1', 'EG', ${NOW - DAY}, ${NOW - DAY}, 'dk-1');
    INSERT INTO conversation_participants (conversation_id, user_id, role, joined_at)
      VALUES ('conv-1', 'user-a', 'buyer', ${NOW - DAY}),
             ('conv-1', 'user-b', 'seller', ${NOW - DAY});
  `);
  return db;
}
const ctx = (db, actorId, onPrepare) => ({
  db: d1Shim(db, onPrepare), country: 'EG', actorId,
  conversationId: 'conv-1', now: NOW, allowedHosts: [],
});

test('message key reuse with different payload conflicts, identical retry dedupes', async () => {
  const db = chatDb();
  const send = {
    client_msg_id: 'cm-loc-0001', kind: 'location', text: '',
    media_id: null, reply_to_id: null, forwarded_from_id: null,
    payload: { lat: 30.05, lng: 31.25 },
  };
  const first = await sendMessage(ctx(db, 'user-a'), send, null);
  assert.equal(first.status, 201, JSON.stringify(first.body));
  const retry = await sendMessage(ctx(db, 'user-a'), { ...send }, null);
  assert.equal(retry.status, 200);
  assert.equal(retry.body.deduped, true);
  // Same key, same kind/body/media, DIFFERENT coordinates: the media
  // payload differs, so this is a conflict, never a silent dedupe.
  const moved = await sendMessage(ctx(db, 'user-a'),
    { ...send, payload: { lat: 29.9, lng: 31.1 } }, null);
  assert.equal(moved.status, 409, JSON.stringify(moved.body));
  assert.equal(moved.body.code, 'client_msg_id_conflict');
  const n = db.prepare('SELECT COUNT(*) AS n FROM messages').get().n;
  assert.equal(n, 1);
});

test('message key reuse with different reply target conflicts', async () => {
  const db = chatDb();
  const base = {
    client_msg_id: 'cm-txt-0001', kind: 'text', text: 'hello',
    media_id: null, reply_to_id: null, forwarded_from_id: null,
    payload: {},
  };
  const first = await sendMessage(ctx(db, 'user-a'), base, null);
  assert.equal(first.status, 201, JSON.stringify(first.body));
  const other = await sendMessage(ctx(db, 'user-b'), {
    ...base, client_msg_id: 'cm-txt-0002', text: 'target',
  }, null);
  assert.equal(other.status, 201, JSON.stringify(other.body));
  const reused = await sendMessage(ctx(db, 'user-a'),
    { ...base, reply_to_id: other.body.message.id }, null);
  assert.equal(reused.status, 409, JSON.stringify(reused.body));
  assert.equal(reused.body.code, 'client_msg_id_conflict');
});

test('ended call cannot be answered when terminal transition lands mid-respond', async () => {
  const db = chatDb();
  db.prepare(
    'INSERT INTO calls (id, country_code, conversation_id, caller_id,'
    + ' callee_id, kind, state, client_call_id, created_at)'
    + " VALUES ('call-1', 'EG', 'conv-1', 'user-a', 'user-b', 'audio',"
    + " 'ringing', 'client-call-1', ?)").run(NOW - 5000);
  // Simulate the caller cancelling (terminal) after respondCall loaded
  // the ringing row but before its UPDATE executes.
  let flipped = false;
  const onPrepare = (sql) => {
    if (!flipped && sql.startsWith('UPDATE calls SET state')) {
      flipped = true;
      db.prepare("UPDATE calls SET state = 'cancelled', ended_at = ?,"
        + " end_reason = 'cancel' WHERE id = 'call-1'").run(NOW - 1000);
    }
  };
  const r = await respondCall(ctx(db, 'user-b', onPrepare), 'call-1', 'accept');
  assert.equal(r.status, 409, JSON.stringify(r.body));
  const row = db.prepare('SELECT state FROM calls WHERE id = ?')
    .get('call-1');
  assert.equal(row.state, 'cancelled');
});

// --- referral recovery -------------------------------------------------------

const CFG = {
  referral_coins: 20, referral_qualify_days: 7,
  referral_link_window_days: 30, referral_monthly_cap: 200,
  referral_monthly_qualified_cap: 10, monthly_earn_cap: 600,
  referral_lifetime_cap: 600, coins_expiry_days: 180,
  coins_expiry_warning_days: 14, referral_enabled: true,
  concurrent_featured_limit: 3, boost_products: [], epoch_ms: 0,
};

function coinsDb() {
  const db = new DatabaseSync(':memory:');
  db.exec(`
    CREATE TABLE users (
      id TEXT PRIMARY KEY, country_code TEXT NOT NULL, status TEXT NOT NULL,
      deleted_at INTEGER, email_verified_at INTEGER,
      phone_verified_at INTEGER, phone_proof_method TEXT,
      created_at INTEGER NOT NULL, email TEXT);
    CREATE TABLE listings (
      id TEXT PRIMARY KEY, seller_id TEXT NOT NULL,
      country_code TEXT NOT NULL, status TEXT NOT NULL,
      published_at INTEGER, deleted_at INTEGER,
      is_demo INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE referral_events (
      id TEXT PRIMARY KEY, country_code TEXT NOT NULL,
      referrer_id TEXT NOT NULL, invitee_id TEXT NOT NULL, code TEXT,
      status TEXT NOT NULL DEFAULT 'pending',
      review_status TEXT NOT NULL DEFAULT 'none',
      risk_score INTEGER, risk_reasons_json TEXT,
      created_at INTEGER NOT NULL, qualified_at INTEGER,
      clawed_back_at INTEGER, clawback_reason TEXT);
    CREATE TABLE coins_ledger (
      id TEXT PRIMARY KEY, user_id TEXT NOT NULL,
      country_code TEXT NOT NULL, delta INTEGER NOT NULL,
      balance_after INTEGER NOT NULL, reason TEXT NOT NULL,
      ref_type TEXT, ref_id TEXT, idempotency_key TEXT UNIQUE,
      created_at INTEGER NOT NULL, expires_at INTEGER, meta_json TEXT);
    CREATE TABLE audit_log (
      id TEXT PRIMARY KEY, country_code TEXT, actor_id TEXT,
      actor_kind TEXT, action TEXT, target_type TEXT, target_id TEXT,
      details_json TEXT, created_at INTEGER);
    CREATE TABLE notifications (
      id TEXT PRIMARY KEY, user_id TEXT NOT NULL, country_code TEXT NOT NULL,
      kind TEXT NOT NULL, title_key TEXT, body_key TEXT, params_json TEXT,
      deep_link TEXT, dedupe_key TEXT UNIQUE, created_at INTEGER NOT NULL);
    CREATE TABLE user_vacation_modes (
      user_id TEXT NOT NULL, country_code TEXT NOT NULL,
      active INTEGER NOT NULL DEFAULT 0, ends_at INTEGER,
      pause_notifications INTEGER NOT NULL DEFAULT 1,
      PRIMARY KEY (user_id, country_code));
  `);
  const user = db.prepare(
    'INSERT INTO users (id, country_code, status, email_verified_at,'
    + ' created_at) VALUES (?, ?, ?, ?, ?)');
  user.run('ref-1', 'EG', 'active', NOW - 30 * DAY, NOW - 30 * DAY);
  user.run('inv-1', 'EG', 'active', NOW - 30 * DAY, NOW - 30 * DAY);
  user.run('inv-2', 'EG', 'banned', NOW - 30 * DAY, NOW - 30 * DAY);
  return db;
}

test('qualified referral without credit is recovered exactly once', async () => {
  const db = coinsDb();
  // Crash leftover: status flipped qualified, ledger credit missing.
  db.prepare(
    'INSERT INTO referral_events (id, country_code, referrer_id,'
    + ' invitee_id, status, created_at, qualified_at)'
    + " VALUES ('ev-stuck', 'EG', 'ref-1', 'inv-1', 'qualified', ?, ?)")
    .run(NOW - 10 * DAY, NOW - 3 * DAY);
  const n = await qualifyReferrals(d1Shim(db), 'EG', CFG, NOW);
  assert.equal(n, 1);
  const ledger = db.prepare(
    "SELECT delta, user_id FROM coins_ledger WHERE idempotency_key = ?")
    .all('referral:ev-stuck:referrer');
  assert.equal(ledger.length, 1);
  assert.equal(ledger[0].delta, 20);
  assert.equal(ledger[0].user_id, 'ref-1');
  // Second pass: no double credit.
  const again = await qualifyReferrals(d1Shim(db), 'EG', CFG, NOW);
  assert.equal(again, 0);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM coins_ledger')
    .get().n, 1);
});

test('pending referral with credit flips qualified even if invitee later banned', async () => {
  const db = coinsDb();
  db.prepare(
    'INSERT INTO referral_events (id, country_code, referrer_id,'
    + ' invitee_id, status, created_at)'
    + " VALUES ('ev-half', 'EG', 'ref-1', 'inv-2', 'pending', ?)")
    .run(NOW - 10 * DAY);
  db.prepare(
    'INSERT INTO coins_ledger (id, user_id, country_code, delta,'
    + ' balance_after, reason, ref_type, ref_id, idempotency_key,'
    + ' created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .run('led-1', 'ref-1', 'EG', 20, 20, 'referral', 'referral_event',
      'ev-half', 'referral:ev-half:referrer', NOW - 3 * DAY,
      NOW + 177 * DAY);
  await qualifyReferrals(d1Shim(db), 'EG', CFG, NOW);
  const ev = db.prepare(
    'SELECT status, qualified_at FROM referral_events WHERE id = ?')
    .get('ev-half');
  assert.equal(ev.status, 'qualified');
  assert.equal(ev.qualified_at, NOW - 3 * DAY);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM coins_ledger')
    .get().n, 1);
});
