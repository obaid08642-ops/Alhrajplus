// Post-784 audit: the message-pin cap (5 per conversation) counted
// every message_pins row, including pins whose message was later
// deleted for everyone. Both pin views (pinnedMessageIds and the
// pinned-messages list, web + Android + iOS) join only messages
// with deleted_for_all_at IS NULL, so those pins are invisible and
// their ids never reach a client surface to unpin -- a conversation
// whose 5 pinned messages were deleted for everyone was blocked
// forever with 409 pin_limit while its visible pin list was empty.
// The cap now counts only live pins (same join the views use);
// 5 live pins still cap exactly. Real SQLite + real migrations,
// route-level.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { handleRequest } from '../src/index.ts';
import { signSessionJwt, sha256Hex } from '../src/auth.mjs';

const KEY = 'test-signing-key-post785-pin-dead-cap';
const DAY = 86_400_000;
let currentDb = null;
let seq = 0;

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
      for (const s of statements) out.push(await s.run());
      return out;
    },
  };
}

function makeDb() {
  const db = new DatabaseSync(':memory:');
  currentDb = db;
  seq = 0;
  for (const f of readdirSync(new URL('../migrations/', import.meta.url))
    .filter((x) => x.endsWith('.sql')).sort()) {
    db.exec(readFileSync(
      new URL(`../migrations/${f}`, import.meta.url), 'utf8'));
  }
  const now = Date.now();
  const ins = (sql, ...v) => db.prepare(sql).run(...v);
  ins("INSERT OR IGNORE INTO countries VALUES ('EG','Egypt','Egypt','EGP','+20',1,1,?,?)",
    now, now);
  for (const [id, phone] of [['buyer-eg', '+201000000785'],
    ['seller-eg', '+201000000786']]) {
    ins('INSERT INTO users (id,country_code,display_name,email,phone_e164,email_verified_at,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)',
      id, 'EG', id, `${id}@test.invalid`, phone, now, now, now);
  }
  ins('INSERT INTO conversations (id,country_code,kind,last_seq,created_at,updated_at) VALUES (?,?,?,?,?,?)',
    'conv-eg', 'EG', 'direct', 0, now, now);
  for (const uid of ['buyer-eg', 'seller-eg']) {
    ins('INSERT INTO conversation_participants (conversation_id,user_id,role,joined_at) VALUES (?,?,?,?)',
      'conv-eg', uid, 'member', now);
  }
  return db;
}

function seedMessage(db, id, deletedForAll) {
  const now = Date.now();
  seq += 1;
  db.prepare(
    'INSERT INTO messages (id,conversation_id,country_code,sender_id,client_msg_id,seq,kind,body,deleted_for_all_at,created_at) VALUES (?,?,?,?,?,?,?,?,?,?)',
  ).run(id, 'conv-eg', 'EG', 'seller-eg', `client-${id}`, seq, 'text',
    'رسالة', deletedForAll ? now - DAY : null, now - DAY);
}

function seedPins(db, count, deletedForAll, tag) {
  const now = Date.now();
  for (let i = 0; i < count; i++) {
    const id = `msg-${tag}-${i}`;
    seedMessage(db, id, deletedForAll);
    db.prepare(
      'INSERT INTO message_pins (message_id,conversation_id,country_code,pinned_by,created_at) VALUES (?,?,?,?,?)',
    ).run(id, 'conv-eg', 'EG', 'buyer-eg', now - DAY + i);
  }
}

const makeEnv = (db) => ({
  DB: d1Shim(db), SESSION_SIGNING_KEY: KEY, DEFAULT_COUNTRY: 'EG',
  PUBLIC_SITE_URL: 'https://example.invalid',
});
async function auth(sub) {
  const sid = crypto.randomUUID();
  const now = Date.now();
  const tok = await signSessionJwt(
    { sub, country: 'EG', role: 'user', sid }, KEY, { nowMs: now });
  currentDb.prepare(
    'INSERT INTO sessions (id,user_id,token_hash,refresh_hash,created_at,last_used_at,expires_at) VALUES (?,?,?,?,?,?,?)',
  ).run(sid, sub, await sha256Hex(tok),
    await sha256Hex(tok + ':refresh'), now, now, now + DAY);
  return {
    authorization: `Bearer ${tok}`,
    'content-type': 'application/json',
  };
}
const pin = async (env, headers, messageId) => {
  const res = await handleRequest(
    new Request(`https://api.invalid/api/chat/messages/${messageId}/pin`, {
      method: 'POST', headers,
      body: JSON.stringify({ pinned: true }),
    }), env);
  return { status: res.status, body: await res.json() };
};

test('pins on deleted-for-all messages no longer fill the 5 cap', async () => {
  const db = makeDb(); const env = makeEnv(db);
  const buyer = await auth('buyer-eg');
  // 5 pinned messages since deleted for everyone: invisible in both
  // pin views, unpinnable from either client.
  seedPins(db, 5, true, 'dead');
  seedMessage(db, 'msg-fresh', false);
  const fresh = await pin(env, buyer, 'msg-fresh');
  assert.equal(fresh.status, 200, JSON.stringify(fresh.body));
  assert.deepEqual(fresh.body.pinned_message_ids, ['msg-fresh']);
});

test('dead pins do not eat live slots; the 5th live pin still fits', async () => {
  const db = makeDb(); const env = makeEnv(db);
  const buyer = await auth('buyer-eg');
  seedPins(db, 4, false, 'live');
  seedPins(db, 5, true, 'dead');
  seedMessage(db, 'msg-fresh', false);
  const fresh = await pin(env, buyer, 'msg-fresh');
  assert.equal(fresh.status, 200, JSON.stringify(fresh.body));
  assert.equal(fresh.body.pinned_message_ids.length, 5);
  seedMessage(db, 'msg-extra', false);
  const extra = await pin(env, buyer, 'msg-extra');
  assert.equal(extra.status, 409, JSON.stringify(extra.body));
});

test('5 live pins still cap', async () => {
  const db = makeDb(); const env = makeEnv(db);
  const buyer = await auth('buyer-eg');
  seedPins(db, 5, false, 'live');
  seedMessage(db, 'msg-fresh', false);
  const fresh = await pin(env, buyer, 'msg-fresh');
  assert.equal(fresh.status, 409, JSON.stringify(fresh.body));
});
