// Malformed-input regression tests for phase6-notifications (2026-12-22).
// Fake D1-shaped DB: handlers matched by SQL substring, binds recorded.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  notifyUser, pushToUser, pushChatMessage, flushDeferredPushes,
  enqueueBroadcastJob, processBroadcastJobChunk, runPhase6Cron,
  isAllowedWebPushEndpoint, isQuietHours, localHour, renderTemplateText,
} from '../src/phase6-notifications.ts';

const BIDI = '\u202e';
function fakeDb(handlers = []) {
  const binds = [];
  const db = {
    binds,
    prepare(sql) {
      const stmt = {
        args: [],
        bind(...a) { stmt.args = a; binds.push([sql, a]); return stmt; },
        async run() {
          const h = handlers.find((x) => sql.includes(x.m) && 'run' in x);
          const out = h ? (typeof h.run === 'function' ? h.run(sql, stmt.args) : h.run)
            : { meta: { changes: 1 } };
          if (out instanceof Error) throw out;
          return out;
        },
        async first() {
          const h = handlers.find((x) => sql.includes(x.m) && 'first' in x);
          const out = h ? (typeof h.first === 'function' ? h.first(sql, stmt.args) : h.first) : null;
          if (out instanceof Error) throw out;
          return out;
        },
        async all() {
          const h = handlers.find((x) => sql.includes(x.m) && 'all' in x);
          const out = h ? (typeof h.all === 'function' ? h.all(sql, stmt.args) : h.all)
            : { results: [] };
          if (out instanceof Error) throw out;
          return out;
        },
      };
      return stmt;
    },
  };
  return db;
}
const env = (db) => ({ DB: db });
const userHandler = { m: 'FROM users WHERE id = ?',
  first: { id: 'user-1', country_code: 'EG', status: 'active', deleted_at: null } };

test('notifyUser: malformed input contained, caps fail closed', async () => {
  const db = fakeDb([userHandler,
    { m: 'COUNT(*) AS n FROM notifications', first: { n: 'garbage' } }]);
  assert.equal((await notifyUser(env(db), db, null)).status, 'skipped_pref');
  assert.equal((await notifyUser(env(db), db,
    { userId: 'user-1', country: 'EG', kind: 'promo', category: 'Marketing' })).status,
    'skipped_cap');
  assert.equal((await notifyUser(env(db), db,
    { userId: 'user-1', country: 'EG', kind: 'x'.repeat(5000), category: 'chat' })).status,
    'skipped_pref');
});

test('notifyUser: circular/BigInt params and javascript deep link sanitized', async () => {
  const db = fakeDb([userHandler]);
  const params = { n: 1n, title: `Hi${BIDI}` };
  params.self = params;
  const r = await notifyUser(env(db), db, { userId: 'user-1', country: 'EG',
    kind: 'chat_message', category: 'chat', params,
    deepLink: 'javascript:alert(1)', push: false });
  assert.equal(r.status, 'sent');
  const insert = db.binds.find(([sql]) => sql.includes('INSERT OR IGNORE INTO notifications'));
  assert.ok(insert);
  assert.ok(!JSON.stringify(insert[1]).includes(BIDI));
  assert.ok(!insert[1].some((v) => typeof v === 'string' && v.startsWith('javascript:')));
});

test('notifyUser: string-zero changes is duplicate, push failure keeps inbox', async () => {
  const dupDb = fakeDb([userHandler,
    { m: 'INSERT OR IGNORE INTO notifications', run: { meta: { changes: '0' } } }]);
  assert.equal((await notifyUser(env(dupDb), dupDb, { userId: 'user-1', country: 'EG',
    kind: 'chat_message', category: 'chat', push: false })).status, 'duplicate');
  const pushDb = fakeDb([userHandler,
    { m: 'FROM push_subscriptions', all: new Error('subs boom') }]);
  assert.equal((await notifyUser(env(pushDb), pushDb, { userId: 'user-1', country: 'EG',
    kind: 'chat_message', category: 'chat' })).status, 'sent');
});

test('pushToUser: foreign/garbage subscription rows never fetched', async () => {
  let fetched = false;
  const origFetch = globalThis.fetch;
  globalThis.fetch = async () => { fetched = true; return new Response('{}', { status: 200 }); };
  try {
    const db = fakeDb([{ m: 'FROM push_subscriptions', all: { results: [
      { id: 's1', user_id: 'other', country_code: 'SA', platform: 'android',
        endpoint: 'ExponentPushToken[xyz]', revoked_at: null },
      { id: 's2', user_id: 'user-1', country_code: 'EG', platform: 'windows',
        endpoint: 'ExponentPushToken[xyz]', revoked_at: null },
      { id: 's3', user_id: 'user-1', country_code: 'EG', platform: 'android',
        endpoint: `ExponentPushToken[a b${BIDI}]`, revoked_at: null },
    ] } }]);
    const r = await pushToUser(env(db), db, 'user-1', 'EG', 'n-1',
      { userId: 'user-1', country: 'EG', kind: 'chat_message' });
    assert.equal(fetched, false);
    assert.equal(r.sent, 0);
    assert.equal(r.failed, 2);
  } finally { globalThis.fetch = origFetch; }
});

test('pushChatMessage: LIKE wildcard message id runs nothing', async () => {
  const db = fakeDb([]);
  const r = await pushChatMessage(env(db), db,
    { messageId: '%', conversationId: 'c1', fromUserId: 'u2', country: 'EG' });
  assert.deepEqual(r, { pushed: 0, skipped: 0, deferred: 0 });
  assert.equal(db.binds.length, 0);
});

test('flushDeferredPushes: one bad row does not block the rest', async () => {
  const now = Date.now();
  const db = fakeDb([
    { m: 'FROM notification_deliveries WHERE channel', all: { results: [
      { id: 'd-bad', notification_id: 'n-bad', user_id: 'user-1', country_code: 'EG',
        channel: 'push', status: 'deferred_quiet', created_at: now },
      { id: 'd-1', notification_id: 'n-1', user_id: 'user-1', country_code: 'EG',
        channel: 'push', status: 'deferred_quiet', created_at: now },
    ] } },
    { m: 'FROM notifications WHERE id', first: (sql, a) => {
      if (a[0] === 'n-bad') throw new Error('row boom');
      return { id: 'n-1', user_id: 'user-1', country_code: 'EG', kind: 'chat_message',
        category: 'chat', params_json: '{}', deep_link: '/chat/c1', priority: 'normal' };
    } },
  ]);
  const r = await flushDeferredPushes(env(db), db, now);
  assert.equal(r.flushed, 1);
});

test('broadcast jobs: uncapped category / array segment rejected, malformed job fails', async () => {
  const db = fakeDb([]);
  assert.ok('error' in await enqueueBroadcastJob(db, 'EG',
    { title: 'x', body: 'b', category: 'system', segment: {}, dedupePrefix: 'k1' }));
  assert.ok('error' in await enqueueBroadcastJob(db, 'EG',
    { title: 'x', body: 'b', category: 'broadcast', segment: [], dedupePrefix: 'k1' }));
  const jobDb = fakeDb([{ m: 'SELECT * FROM notification_broadcast_jobs WHERE id',
    first: { id: 'job-1', country_code: 'EG', dedupe_prefix: 'broadcast:EG:k1',
      kind: 'broadcast', template_key: null, category: 'system', title: 'Hi',
      body: 'B', segment_json: '{}', schedule_id: null, status: 'running',
      audience_cap: 5000, processed: 0, recipients: 0, skipped: 0,
      audience_capped: 0, cursor_created_at: null, cursor_user_id: null } }]);
  const r = await processBroadcastJobChunk(env(jobDb), jobDb, 'job-1', Date.now());
  assert.equal(r.status, 'failed');
  assert.ok(!jobDb.binds.some(([sql]) => sql.includes('INSERT OR IGNORE INTO notifications')));
});

test('pure helpers + cron containment', async () => {
  assert.equal(isAllowedWebPushEndpoint(' https://fcm.googleapis.com/x '), false);
  assert.equal(isAllowedWebPushEndpoint('https://fcm.googleapis.com/x#frag'), false);
  assert.equal(isAllowedWebPushEndpoint('https://fcm.googleapis.com/x'), true);
  assert.equal(isQuietHours({ quiet_start: 0.5, quiet_end: 23.5 }, 'EG', Date.now()), false);
  assert.ok(Number.isInteger(localHour('__proto__', NaN)));
  assert.equal(renderTemplateText('Hi {name} {n}', null), 'Hi  ');
  await runPhase6Cron({ DB: {} }, Date.now());
});
