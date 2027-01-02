// Post-772 audit: a user block was enforced on send + call only.
// The blocked pair still exchanged live contact signals: reactions
// and edits landed and broadcast, typing/presence broadcast, and
// delivered/read receipts showed in events and in sync. One gate
// (blockedWithPeer) now silences all of them; removing your own
// reaction / deleting your own message still works, silently.
// Real SQLite + real migrations.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import {
  advanceReceipts, blockedWithPeer, deleteMessageForAll, editMessage,
  reactToMessage, syncMessages,
} from '../src/chat-engine.ts';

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
    async batch(statements) {
      const out = [];
      for (const stmt of statements) out.push(await stmt.run());
      return out;
    },
  };
}

function makeDb(blocked) {
  const db = new DatabaseSync(':memory:');
  for (const f of readdirSync(new URL('../migrations/', import.meta.url))
    .filter((x) => x.endsWith('.sql')).sort()) {
    db.exec(readFileSync(
      new URL(`../migrations/${f}`, import.meta.url), 'utf8'));
  }
  const now = Date.now();
  const ins = (sql, ...v) => db.prepare(sql).run(...v);
  ins("INSERT OR IGNORE INTO countries VALUES ('EG','Egypt','Egypt','EGP','+20',1,1,?,?)",
    now, now);
  for (const [id, phone] of [['u-a', '+201000000301'],
    ['u-b', '+201000000302']]) {
    ins('INSERT INTO users (id,country_code,display_name,email,phone_e164,role,status,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?)',
      id, 'EG', id, `${id}@test.invalid`, phone, 'user', 'active',
      now, now);
  }
  ins("INSERT INTO conversations (id,country_code,kind,last_seq,created_at,updated_at) VALUES ('c-1','EG','direct',1,?,?)",
    now, now);
  ins("INSERT INTO conversation_participants (conversation_id,user_id,role,last_delivered_seq,last_read_seq,joined_at) VALUES ('c-1','u-a','buyer',1,1,?)",
    now);
  ins("INSERT INTO conversation_participants (conversation_id,user_id,role,last_delivered_seq,last_read_seq,joined_at) VALUES ('c-1','u-b','seller',1,1,?)",
    now);
  ins("INSERT INTO messages (id,conversation_id,country_code,sender_id,client_msg_id,seq,kind,body,created_at) VALUES ('m-1','c-1','EG','u-a','client-msg-1',1,'text','hello there',?)",
    now);
  if (blocked) {
    ins("INSERT INTO blocks (blocker_id,blocked_id,country_code,created_at) VALUES ('u-b','u-a','EG',?)",
      now);
  }
  return { db, now };
}

const ctxFor = (db, actorId, now) => ({
  db: d1Shim(db), country: 'EG', actorId, conversationId: 'c-1',
  now, allowedHosts: [],
});

test('blockedWithPeer sees a block in either direction only', async () => {
  const { db } = makeDb(true);
  const shim = d1Shim(db);
  assert.equal(await blockedWithPeer(shim, 'EG', 'c-1', 'u-a'), true);
  assert.equal(await blockedWithPeer(shim, 'EG', 'c-1', 'u-b'), true);
  assert.equal(await blockedWithPeer(shim, 'SA', 'c-1', 'u-a'), false);
  const clean = makeDb(false);
  assert.equal(
    await blockedWithPeer(d1Shim(clean.db), 'EG', 'c-1', 'u-a'), false);
});

test('blocked pair: reaction and edit are refused', async () => {
  const { db, now } = makeDb(true);
  const react = await reactToMessage(ctxFor(db, 'u-a', now), 'm-1', '👍');
  assert.equal(react.status, 403);
  const edit = await editMessage(
    ctxFor(db, 'u-a', now), 'm-1', 'edited text here');
  assert.equal(edit.status, 403);
  const row = db.prepare('SELECT body FROM messages WHERE id = ?')
    .get('m-1');
  assert.equal(row.body, 'hello there');
});

test('unblocked pair: reaction and edit still work (control)', async () => {
  const { db, now } = makeDb(false);
  const react = await reactToMessage(ctxFor(db, 'u-b', now), 'm-1', '👍');
  assert.equal(react.status, 200);
  assert.equal(react.events.length, 1);
  const edit = await editMessage(
    ctxFor(db, 'u-a', now), 'm-1', 'edited text here');
  assert.equal(edit.status, 200);
  assert.equal(edit.events.length, 1);
});

test('blocked pair: receipts advance silently, sync hides signals',
  async () => {
    const { db, now } = makeDb(true);
    const receipts = await advanceReceipts(
      ctxFor(db, 'u-a', now), { deliveredSeq: 1, readSeq: 1 });
    assert.equal(receipts.status, 200);
    assert.deepEqual(receipts.events, []);
    const sync = await syncMessages(ctxFor(db, 'u-a', now),
      { afterSeq: 0, beforeSeq: null, limit: 100 }, ['u-b']);
    assert.equal(sync.status, 200);
    assert.equal(sync.body.other_delivered_seq, 0);
    assert.equal(sync.body.other_read_seq, 0);
    assert.deepEqual(sync.body.typing_user_ids, []);
  });

test('unblocked pair: receipts and sync signals show (control)',
  async () => {
    const { db, now } = makeDb(false);
    const receipts = await advanceReceipts(
      ctxFor(db, 'u-a', now), { deliveredSeq: 1, readSeq: 1 });
    assert.equal(receipts.events.length, 1);
    const sync = await syncMessages(ctxFor(db, 'u-a', now),
      { afterSeq: 0, beforeSeq: null, limit: 100 }, ['u-b']);
    assert.equal(sync.body.other_read_seq, 1);
    assert.deepEqual(sync.body.typing_user_ids, ['u-b']);
  });

test('blocked pair: own delete and reaction removal stay silent',
  async () => {
    const { db, now } = makeDb(true);
    db.prepare('INSERT INTO message_reactions (message_id,user_id,emoji,created_at) VALUES (?,?,?,?)')
      .run('m-1', 'u-a', '👍', now);
    const unreact = await reactToMessage(ctxFor(db, 'u-a', now), 'm-1', null);
    assert.equal(unreact.status, 200);
    assert.deepEqual(unreact.events, []);
    const del = await deleteMessageForAll(ctxFor(db, 'u-a', now), 'm-1');
    assert.equal(del.status, 200);
    assert.deepEqual(del.events, []);
  });
