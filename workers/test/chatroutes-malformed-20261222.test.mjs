// Malformed-input regression tests for chat-routes (2026-12-22).
// Fake D1-shaped DB + DO namespaces: handlers matched by SQL substring,
// binds/DO calls recorded. Country isolation is structural: no foreign
// row is ever relabelled, no garbage row/count/write-result/DO reply
// fakes a success, and no internal error message leaves the handler.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { handlePhase4Route } from '../src/chat-routes.ts';
import { signSessionJwt, sha256Hex } from '../src/auth.mjs';

const NOW = Date.now();
const KEY = 'test-signing-key-chat-routes-0123456789abcdef';
const BIDI = 'x\u202ey';
const userRow = (p = {}) => ({ id: 'u-eg', country_code: 'EG',
  display_name: 'مستخدم مصري', role: 'user', status: 'active', deleted_at: null,
  presence_visibility: 'everyone', read_receipts_enabled: 1,
  last_seen_at: NOW - 1000, ...p });
const messageRow = (p = {}) => ({ id: 'm-1', conversation_id: 'cv-1',
  country_code: 'EG', sender_id: 'u-eg-2', client_msg_id: 'client-msg-1',
  seq: 3, kind: 'text', body: 'سلام عليكم', media_id: null, reply_to_id: null,
  forwarded_from_id: null, payload_json: '{}', safety_warnings_json: '[]',
  edited_at: null, deleted_for_all_at: null, created_at: NOW - 1000, ...p });
const auctionRow = (p = {}) => ({ id: 'a-1', listing_id: 'l-eg-1',
  country_code: 'EG', seller_id: 'u-eg', start_price_minor: 10000,
  min_increment_minor: 100, buy_now_price_minor: 50000,
  reserve_price_minor: null, currency_code: 'EGP', current_price_minor: 12000,
  current_winner_id: 'u-eg-2', bid_count: 2, status: 'live',
  starts_at: NOW - 3600000, ends_at: NOW + 86400000, extended_until: null,
  extension_count: 0, room_live: 1, last_room_seq: 5,
  created_at: NOW - 3600000, updated_at: NOW - 1000, ...p });

let sessionToken = null;
async function mint() {
  if (sessionToken) return sessionToken;
  sessionToken = await signSessionJwt(
    { sub: 'u-eg', country: 'EG', role: 'user', sid: 'sess-1' }, KEY,
    { nowMs: NOW });
  return sessionToken;
}

function fakeDb(extra = []) {
  const binds = []; const runs = []; const doCalls = [];
  const handlers = [...extra];
  const on = (m, patch) => handlers.unshift({ m, ...patch });
  on('FROM users WHERE id = ?', { first: (sql, a) => userRow({ id: a[0] }) });
  on('FROM users WHERE id = ? AND country_code',
    { first: (sql, a) => ({ id: a[0], country_code: 'EG', status: 'active', deleted_at: null }) });
  on('FROM listings', { first: (sql, a) => ({ id: a[0], seller_id: 'u-eg-2',
    currency_code: 'EGP', status: 'active', expires_at: NOW + 86400000,
    contact_hidden: 0, show_phone: 1, country_code: 'EG', deleted_at: null }) });
  on('FROM conversations WHERE id = ?',
    { first: (sql, a) => ({ id: a[0], listing_id: 'l-eg-1', country_code: 'EG' }) });
  on('SELECT user_id FROM conversation_participants',
    { all: { results: [{ user_id: 'u-eg' }, { user_id: 'u-eg-2' }] } });
  on('c.last_seq FROM conversations',
    { first: (sql, a) => ({ id: a[1], country_code: 'EG', last_seq: 3 }) });
  on('FROM conversations c', { all: { results: [{ id: 'cv-1', country_code: 'EG',
    listing_id: 'l-eg-1', last_seq: 3, last_message_at: NOW - 1000,
    safety_warnings_json: '[]', last_read_seq: 1, last_delivered_seq: 2,
    muted_until: null, archived_at: null, pinned_at: null, other_id: 'u-eg-2',
    other_name: 'الطرف الثاني', listing_title: 'دراجة', last_body: 'سلام',
    last_kind: 'text', last_sender_id: 'u-eg-2' }] } });
  on('FROM messages WHERE conversation_id = ?', { all: { results: [messageRow()] } });
  on('FROM messages m',
    { first: (sql, a) => ({ id: a[1], conversation_id: 'cv-1', country_code: 'EG', sender_id: 'u-eg-2' }) });
  on('FROM auctions WHERE listing_id = ?',
    { first: (sql, a) => auctionRow({ listing_id: a[0] }) });
  on('SELECT id, listing_id, country_code FROM auctions',
    { first: (sql, a) => ({ id: 'a-1', listing_id: a[0], country_code: 'EG' }) });
  const db = {
    prepare(sql) {
      const stmt = { a: [], sql,
        bind(...a) { stmt.a = a; binds.push([sql, a]); return stmt; },
        async run() {
          runs.push(sql);
          const h = handlers.find((x) => sql.includes(x.m) && 'run' in x);
          const out = h ? (typeof h.run === 'function' ? h.run(sql, stmt.a) : h.run)
            : { meta: { changes: 1 } };
          if (out instanceof Error) throw out;
          return out;
        },
        async first() {
          if (sql.includes('FROM sessions')) {
            return { user_id: 'u-eg', token_hash: await sha256Hex(sessionToken),
              expires_at: NOW + 86400000, revoked_at: null };
          }
          const h = handlers.find((x) => sql.includes(x.m) && 'first' in x);
          const out = h ? (typeof h.first === 'function' ? h.first(sql, stmt.a) : h.first) : null;
          if (out instanceof Error) throw out;
          return out;
        },
        async all() {
          const h = handlers.find((x) => sql.includes(x.m) && 'all' in x);
          const out = h ? (typeof h.all === 'function' ? h.all(sql, stmt.a) : h.all)
            : { results: [] };
          if (out instanceof Error) throw out;
          return out;
        } };
      return stmt;
    },
    async batch(stmts) {
      const out = [];
      for (const s of stmts) out.push(await s.run());
      return out;
    },
  };
  const doNs = (kind) => ({ idFromName: (n) => n, get: (name) => ({
    fetch: async (req) => {
      doCalls.push([kind, name, await req.clone().text().catch(() => '')]);
      return new Response(JSON.stringify({ ok: true }),
        { status: 200, headers: { 'content-type': 'application/json' } });
    } }) });
  const env = { DB: db, DEFAULT_COUNTRY: 'EG', SESSION_SIGNING_KEY: KEY,
    PUBLIC_SITE_URL: 'https://example.test',
    CHAT_DO: doNs('chat'), AUCTION_DO: doNs('auction') };
  return { env, binds, runs, doCalls, on };
}

async function call(fake, method, path, body, headers = {}) {
  const url = new URL(`https://example.test${path}`);
  const init = { method, headers: { 'content-type': 'application/json',
    authorization: `Bearer ${await mint()}`, ...headers } };
  if (body !== undefined) {
    init.body = typeof body === 'string' || body instanceof Uint8Array
      ? body : JSON.stringify(body);
  }
  const res = await handlePhase4Route(new Request(url, init), fake.env, url);
  if (res === null) return { status: null, body: null, text: '' };
  const text = await res.text();
  let parsed = null;
  try { parsed = JSON.parse(text); } catch { /* keep null */ }
  return { status: res.status, body: parsed, text };
}
const sendBody = (p = {}) => ({ client_msg_id: 'client-msg-9', kind: 'text',
  text: 'سلام', receiver_id: 'u-eg-2', ...p });

test('containment: DB/DO throws and garbage shapes never leak or fake', async () => {
  let fake = fakeDb();
  fake.on('FROM conversations c', { all: new Error('db boom secret') });
  let r = await call(fake, 'GET', '/api/chat/conversations');
  assert.equal(r.status, 500); assert.equal(r.body.code, 'internal_error');
  assert.ok(!r.text.includes('secret'));
  fake = fakeDb();
  fake.on('FROM conversations c', { all: { results: 'nope' } });
  r = await call(fake, 'GET', '/api/chat/conversations');
  assert.equal(r.status, 500);
  fake = fakeDb();
  fake.env.CHAT_DO = { get: 'x' };
  r = await call(fake, 'POST', '/api/chat/send', sendBody());
  assert.equal(r.status, 503);
  fake = fakeDb();
  fake.env.DB = { prepare: 'x' };
  r = await call(fake, 'GET', '/api/chat/conversations');
  assert.ok(r.status >= 400);
  r = await call(fakeDb(), 'GET', '/api/nope');
  assert.equal(r.status, null);
});

test('actor row must match the session country/role and be well-formed', async () => {
  let fake = fakeDb();
  fake.on('FROM users WHERE id = ?', { first: userRow({ country_code: 'SA' }) });
  assert.equal((await call(fake, 'GET', '/api/chat/conversations')).status, 401);
  fake = fakeDb();
  fake.on('FROM users WHERE id = ?', { first: userRow({ role: 'admin' }) });
  assert.equal((await call(fake, 'GET', '/api/chat/conversations')).status, 401);
  fake = fakeDb();
  fake.on('FROM users WHERE id = ?', { first: userRow({ read_receipts_enabled: 'yes' }) });
  assert.equal((await call(fake, 'GET', '/api/chat/privacy')).status, 401);
});

test('country aliases are never ignored or coerced', async () => {
  assert.equal((await call(fakeDb(), 'POST', '/api/chat/send',
    sendBody({ country: 'SA' }))).status, 409);
  assert.equal((await call(fakeDb(), 'POST', '/api/chat/send',
    sendBody({ cc: 'SA' }))).status, 409);
  assert.equal((await call(fakeDb(), 'POST', '/api/chat/send',
    sendBody({ country_code: ['EG'] }))).status, 400);
  assert.equal((await call(fakeDb(), 'POST', '/api/chat/send',
    sendBody({ country_code: null }))).status, 400);
  assert.equal((await call(fakeDb(), 'GET',
    '/api/chat/conversations?country=SA')).status, 409);
  assert.equal((await call(fakeDb(), 'GET',
    '/api/auctions/active?country=')).status, 400);
  assert.equal((await call(fakeDb(), 'GET',
    '/api/auctions/active?country=EG&country=EG')).status, 400);
  const fake = fakeDb();
  fake.env.DEFAULT_COUNTRY = 'XX';
  assert.equal((await call(fake, 'GET', '/api/auctions/active')).status, 400);
});

test('body strictness: duplicate keys, proto, content-type, byte cap, utf8', async () => {
  assert.equal((await call(fakeDb(), 'POST', '/api/chat/send',
    '{"client_msg_id":"client-msg-9","kind":"text","text":"a","text":"b","receiver_id":"u-eg-2"}')).status, 400);
  assert.equal((await call(fakeDb(), 'POST', '/api/chat/send',
    '{"__proto__":{"x":1},"client_msg_id":"client-msg-9","kind":"text","text":"a","receiver_id":"u-eg-2"}')).status, 400);
  assert.equal((await call(fakeDb(), 'POST', '/api/chat/send',
    JSON.stringify(sendBody()), { 'content-type': 'text/plain' })).status, 400);
  assert.equal((await call(fakeDb(), 'POST', '/api/chat/send',
    JSON.stringify(sendBody({ text: 'س'.repeat(70000) })))).status, 400);
  assert.equal((await call(fakeDb(), 'POST', '/api/chat/send',
    new Uint8Array([0x7b, 0xff, 0x7d]))).status, 400);
});

test('malformed optional bodies never proceed with the action', async () => {
  let fake = fakeDb();
  let r = await call(fake, 'POST', '/api/blocks/u-eg-2', '{oops');
  assert.equal(r.status, 400); assert.equal(fake.runs.length, 0);
  fake = fakeDb();
  r = await call(fake, 'POST', '/api/auctions/l-eg-1/buy-now', '{oops');
  assert.equal(r.status, 400); assert.equal(fake.doCalls.length, 0);
  fake = fakeDb();
  r = await call(fake, 'POST',
    '/api/chat/agreement-summary/confirm?conversation_id=cv-1', '{oops');
  assert.equal(r.status, 400); assert.equal(fake.runs.length, 0);
});

test('chat target ids are exact and conflicts are rejected', async () => {
  assert.equal((await call(fakeDb(), 'POST', '/api/chat/send',
    sendBody({ conversation_id: 42 }))).status, 400);
  assert.equal((await call(fakeDb(), 'POST', '/api/chat/send',
    sendBody({ conversation_id: ' cv-1 ' }))).status, 400);
  assert.equal((await call(fakeDb(), 'POST', '/api/chat/send',
    sendBody({ conversation_id: 'cv-1', listing_id: 'l-eg-1' }))).status, 400);
  const fake = fakeDb();
  fake.on('SELECT user_id FROM conversation_participants',
    { all: { results: [{ user_id: 'u-eg' }, { user_id: 'u-eg' }] } });
  assert.equal((await call(fake, 'POST', '/api/chat/send',
    { client_msg_id: 'client-msg-9', kind: 'text', text: 'سلام',
      conversation_id: 'cv-1' })).status, 404);
  assert.equal(fake.doCalls.length, 0);
});

test('list/search rows: foreign and garbage rows never surface', async () => {
  assert.equal((await call(fakeDb(), 'GET',
    '/api/chat/conversations?limit=10abc')).status, 400);
  let fake = fakeDb();
  fake.on('FROM conversations c', { all: { results: [{ id: 'cv-1',
    country_code: 'SA', listing_id: null, last_seq: 3,
    last_message_at: NOW, safety_warnings_json: '[]', last_read_seq: 1,
    last_delivered_seq: 2, muted_until: null, archived_at: null,
    pinned_at: null, other_id: 'u-sa', other_name: 'x', listing_title: null,
    last_body: 'x', last_kind: 'text', last_sender_id: 'u-sa' }] } });
  let r = await call(fake, 'GET', '/api/chat/conversations');
  assert.equal(r.body.conversations.length, 0);
  fake = fakeDb();
  fake.on('FROM messages WHERE conversation_id = ?',
    { all: { results: [messageRow({ country_code: 'SA' })] } });
  r = await call(fake, 'GET', '/api/chat/conversations/cv-1/search?q=سلام');
  assert.equal(r.body.messages.length, 0);
  assert.equal((await call(fakeDb(), 'GET',
    '/api/chat/conversations/cv-1/search?q=a&q=b')).status, 400);
});

test('state/privacy writes validate types and never fake success', async () => {
  assert.equal((await call(fakeDb(), 'PUT',
    '/api/chat/conversations/cv-1/state', { muted: 'yes' })).status, 400);
  assert.equal((await call(fakeDb(), 'PUT',
    '/api/chat/conversations/cv-1/state', {})).status, 400);
  assert.equal((await call(fakeDb(), 'PUT', '/api/chat/privacy',
    { read_receipts_enabled: 'true' })).status, 400);
  const fake = fakeDb();
  fake.on('UPDATE conversation_participants SET cleared_before_seq',
    { run: { meta: { changes: 0 } } });
  assert.equal((await call(fake, 'DELETE',
    '/api/chat/conversations/cv-1')).status, 500);
});

test('message actions validate alias conflicts, emoji and report text', async () => {
  assert.equal((await call(fakeDb(), 'PATCH', '/api/chat/messages/m-1',
    { text: 'a', body: 'b' })).status, 400);
  assert.equal((await call(fakeDb(), 'POST', '/api/chat/messages/m-1/react',
    { emoji: 'hello' })).status, 400);
  assert.equal((await call(fakeDb(), 'POST', '/api/chat/messages/m-1/report',
    { reason: 'spam', details: BIDI })).status, 400);
  assert.equal((await call(fakeDb(), 'POST', '/api/chat/messages/m-1/star',
    { starred: 'yes' })).status, 400);
});

test('auctions: garbage rows, terms and counts fail closed', async () => {
  let fake = fakeDb();
  fake.on('FROM auctions WHERE listing_id = ?',
    { first: auctionRow({ country_code: 'SA' }) });
  assert.equal((await call(fake, 'GET',
    '/api/auctions/l-eg-1/state?country=EG')).status, 404);
  assert.equal((await call(fakeDb(), 'POST', '/api/auctions/l-eg-1/bid',
    { amount_minor: 100.5 })).status, 400);
  assert.equal((await call(fakeDb(), 'POST', '/api/auctions/l-eg-1/room/live',
    { live: 'false' })).status, 400);
  fake = fakeDb();
  fake.on('FROM listings', { first: { id: 'l-eg-1', seller_id: 'u-eg',
    currency_code: 'EGP', status: 'active', expires_at: 'never',
    country_code: 'EG', deleted_at: null } });
  const r = await call(fake, 'POST', '/api/auctions/l-eg-1',
    { start_price_minor: 1000 });
  assert.ok(r.status >= 400);
});

test('calls/ws/sync validate kind, ids and seq params', async () => {
  assert.equal((await call(fakeDb(), 'POST', '/api/voice/calls',
    { client_call_id: 'client-call-9', receiver_id: 'u-eg-2',
      kind: 'hologram' })).status, 400);
  assert.equal((await call(fakeDb(), 'GET',
    '/api/ws/chat?conversation_id=cv-1&conversation_id=cv-1')).status, 400);
  assert.equal((await call(fakeDb(), 'GET',
    '/api/chat/messages/cv-1?limit=10abc')).status, 400);
  assert.equal((await call(fakeDb(), 'POST',
    '/api/chat/conversations/cv-1/typing', { typing: 'no' })).status, 400);
});

test('valid send still reaches the DO exactly once', async () => {
  const fake = fakeDb();
  const r = await call(fake, 'POST', '/api/chat/send', sendBody());
  assert.equal(r.status, 200);
  assert.equal(fake.doCalls.length, 1);
  assert.equal(fake.doCalls[0][0], 'chat');
});

test('pin (merged #391) hardened: body/country/changes/rows fail closed', async () => {
  const msgOk = (fake) => fake.on('deleted_for_all_at FROM messages',
    { first: { id: 'm-1', conversation_id: 'cv-1', country_code: 'EG',
      deleted_for_all_at: null } });
  assert.equal((await call(fakeDb(), 'POST', '/api/chat/messages/m-1/pin',
    { pinned: 'yes' })).status, 400);
  assert.equal((await call(fakeDb(), 'POST', '/api/chat/messages/m-1/pin',
    { pinned: true, country: 'SA' })).status, 409);
  assert.equal((await call(fakeDb(), 'POST', '/api/chat/messages/m-1/pin',
    '{bad json')).status, 400);
  let fake = fakeDb(); msgOk(fake);
  let r = await call(fake, 'POST', '/api/chat/messages/m-1/pin', { pinned: true });
  assert.equal(r.status, 200); assert.equal(r.body.pinned, true);
  fake = fakeDb(); msgOk(fake);
  fake.on('INSERT OR IGNORE INTO message_pins', { run: { meta: { changes: '1' } } });
  assert.equal((await call(fake, 'POST', '/api/chat/messages/m-1/pin',
    { pinned: true })).status, 500);
  fake = fakeDb(); msgOk(fake);
  fake.on('INSERT OR IGNORE INTO message_pins', { run: { meta: { changes: 0 } } });
  assert.equal((await call(fake, 'POST', '/api/chat/messages/m-1/pin',
    { pinned: true })).status, 409);
  fake = fakeDb();
  fake.on('FROM message_pins p JOIN messages m',
    { all: { results: [messageRow({ id: 'm-sa', country_code: 'SA' }),
      messageRow(), messageRow({ id: 'm-x', conversation_id: 'cv-9' })] } });
  r = await call(fake, 'GET', '/api/chat/conversations/cv-1/pinned');
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.pinned_message_ids, ['m-1']);
  assert.equal((await call(fakeDb(), 'GET',
    '/api/chat/conversations/cv-1/pinned?country=SA')).status, 409);
});
