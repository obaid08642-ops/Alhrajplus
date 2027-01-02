// Post-773 audit: the per-conversation "mute notifications" toggle
// (conversation_participants.muted_until, set by both clients) was
// read by no delivery path -- muted threads still produced inbox
// notification rows and pushes for every message, and missed-call
// notifications ignored it too. The message itself and unread
// counts stay; only the notification silences. Real SQLite + real
// migrations, with unmuted/expired-mute positive controls.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { sendMessage } from '../src/chat-engine.ts';
import {
  conversationMuted, notifyUser, pushChatMessage,
} from '../src/phase6-notifications.ts';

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

function makeDb(mutedUntil) {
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
  for (const [id, phone] of [['u-a', '+201000000401'],
    ['u-b', '+201000000402']]) {
    ins('INSERT INTO users (id,country_code,display_name,email,phone_e164,role,status,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?)',
      id, 'EG', id, `${id}@test.invalid`, phone, 'user', 'active',
      now, now);
  }
  ins("INSERT INTO conversations (id,country_code,kind,last_seq,created_at,updated_at) VALUES ('c-1','EG','direct',0,?,?)",
    now, now);
  ins("INSERT INTO conversation_participants (conversation_id,user_id,role,last_delivered_seq,last_read_seq,joined_at) VALUES ('c-1','u-a','buyer',0,0,?)",
    now);
  ins("INSERT INTO conversation_participants (conversation_id,user_id,role,last_delivered_seq,last_read_seq,muted_until,joined_at) VALUES ('c-1','u-b','seller',0,0,?,?)",
    mutedUntil, now);
  return { db, now };
}

const send = (db, now, clientId) => sendMessage({
  db: d1Shim(db), country: 'EG', actorId: 'u-a', conversationId: 'c-1',
  now, allowedHosts: [],
}, {
  client_msg_id: clientId, kind: 'text', text: 'hello there',
  media_id: null, reply_to_id: null, forwarded_from_id: null, payload: {},
}, null);

const notifCount = (db, userId) => db.prepare(
  'SELECT COUNT(*) AS n FROM notifications WHERE user_id = ?',
).get(userId).n;

test('muted conversation: message lands, no inbox notification', async () => {
  const { db, now } = makeDb(Date.now() + 3600_000);
  const res = await send(db, now, 'cm-mute-0001');
  assert.equal(res.status, 201, JSON.stringify(res.body));
  assert.equal(notifCount(db, 'u-b'), 0);
});

test('unmuted conversation: inbox notification lands (control)',
  async () => {
    const { db, now } = makeDb(null);
    const res = await send(db, now, 'cm-mute-0002');
    assert.equal(res.status, 201, JSON.stringify(res.body));
    assert.equal(notifCount(db, 'u-b'), 1);
  });

test('expired mute: inbox notification lands again (control)',
  async () => {
    const { db, now } = makeDb(Date.now() - 1000);
    const res = await send(db, now, 'cm-mute-0003');
    assert.equal(res.status, 201, JSON.stringify(res.body));
    assert.equal(notifCount(db, 'u-b'), 1);
  });

test('conversationMuted reads only a live mute for that participant',
  async () => {
    const { db, now } = makeDb(Date.now() + 3600_000);
    const shim = d1Shim(db);
    assert.equal(await conversationMuted(shim, 'c-1', 'u-b', now), true);
    assert.equal(await conversationMuted(shim, 'c-1', 'u-a', now), false);
    assert.equal(
      await conversationMuted(shim, 'c-1', 'u-b', now + 7200_000), false);
  });

test('pushChatMessage: row landed before mute is not pushed', async () => {
  const { db, now } = makeDb(Date.now() + 3600_000);
  db.prepare(
    'INSERT INTO notifications (id,user_id,country_code,kind,title_key,'
    + 'body_key,params_json,deep_link,dedupe_key,created_at) '
    + "VALUES ('n-1','u-b','EG','chat_message','notifications.chat_message.title',"
    + "'notifications.chat_message.body','{}','/chat?convo=c-1',"
    + "'chat-msg:m-9:u-b',?)",
  ).run(now);
  const res = await pushChatMessage({}, d1Shim(db), {
    messageId: 'm-9', conversationId: 'c-1', fromUserId: 'u-a',
    country: 'EG',
  });
  assert.equal(res.pushed, 0);
  assert.equal(res.skipped, 1);
  const delivery = db.prepare(
    'SELECT status FROM notification_deliveries WHERE notification_id = ?',
  ).get('n-1');
  assert.equal(delivery.status, 'skipped_mute');
});

test('missed_call notification honors the conversation mute', async () => {
  const muted = makeDb(Date.now() + 3600_000);
  const res = await notifyUser({}, d1Shim(muted.db), {
    userId: 'u-b', country: 'EG', kind: 'missed_call', category: 'call',
    params: { call_id: 'call-1', conversation_id: 'c-1', caller_id: 'u-a' },
    deepLink: '/chat?convo=c-1', dedupeKey: 'call:call-1:missed',
  });
  assert.equal(res.status, 'skipped_mute');
  assert.equal(notifCount(muted.db, 'u-b'), 0);

  const open = makeDb(null);
  const res2 = await notifyUser({}, d1Shim(open.db), {
    userId: 'u-b', country: 'EG', kind: 'missed_call', category: 'call',
    params: { call_id: 'call-1', conversation_id: 'c-1', caller_id: 'u-a' },
    deepLink: '/chat?convo=c-1', dedupeKey: 'call:call-1:missed',
  });
  assert.equal(res2.status, 'sent');
  assert.equal(notifCount(open.db, 'u-b'), 1);
});
