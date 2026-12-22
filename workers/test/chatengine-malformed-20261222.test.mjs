// Malformed-input regression tests for workers/src/chat-engine.ts
// (2026-12-22). Malformed ctx/inputs/rows fail closed and never
// throw, bind garbage, or echo it; valid chat/call/auction flows
// keep working. Direct classifieds only: no payment/escrow/
// shipping/guarantee.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  advanceReceipts, auctionView, callView, messageView, openConversation,
  placeBid, reactToMessage, roomMessage, roomPresence, sendMessage,
  signalCall, startCall, sweepAuction, sweepCall, syncMessages,
  typingEvent, updateLocationShare,
} from '../src/chat-engine.ts';

const NOW = 1766400000000;
const HUGE = 'x'.repeat(5000);
const BIDI = '\u202e';
const convoRow = (patch = {}) => ({
  id: 'conv-1', country_code: 'EG', listing_id: 'lst-1', kind: 'direct',
  last_seq: 3, last_message_at: NOW - 1000, safety_warnings_json: '[]',
  safety_warning_count: 0, created_at: NOW - 100000,
  updated_at: NOW - 1000, dedupe_key: 'dk-1', ...patch });
const participantRow = (userId, patch = {}) => ({
  conversation_id: 'conv-1', user_id: userId, role: 'buyer',
  last_delivered_seq: 3, last_read_seq: 2, muted_until: null,
  archived_at: null, pinned_at: null, cleared_before_seq: 0,
  joined_at: NOW - 100000, left_at: null, ...patch });
const messageRow = (patch = {}) => ({
  id: 'msg-1', conversation_id: 'conv-1', country_code: 'EG',
  sender_id: 'user-1', client_msg_id: 'client-msg-1', seq: 3,
  kind: 'text', body: 'hello', media_id: null, reply_to_id: null,
  forwarded_from_id: null, payload_json: '{}',
  safety_warnings_json: '[]', edited_at: null,
  deleted_for_all_at: null, created_at: NOW - 1000, ...patch });
const callRow = (patch = {}) => ({
  id: 'call-1', country_code: 'EG', conversation_id: 'conv-1',
  listing_id: 'lst-1', caller_id: 'user-1', callee_id: 'user-2',
  kind: 'audio', state: 'ringing', client_call_id: 'client-call-1',
  last_signal_seq: 0, end_reason: null, created_at: NOW - 1000,
  answered_at: null, ended_at: null, ...patch });
const auctionRow = (patch = {}) => ({
  id: 'auc-1', listing_id: 'lst-1', country_code: 'EG',
  seller_id: 'seller-1', start_price_minor: 10000,
  min_increment_minor: 500, buy_now_price_minor: 50000,
  reserve_price_minor: null, currency_code: 'EGP',
  current_price_minor: 12000, current_winner_id: 'user-2',
  bid_count: 2, status: 'live', starts_at: NOW - 100000,
  ends_at: NOW + 3600000, extended_until: null, extension_count: 0,
  room_live: 1, last_room_seq: 4, created_at: NOW - 100000,
  updated_at: NOW - 1000, ...patch });
const sendValue = (patch = {}) => ({
  client_msg_id: 'client-msg-9', kind: 'text', text: 'hi there',
  media_id: null, reply_to_id: null, forwarded_from_id: null,
  payload: {}, ...patch });

let binds = [];
let handlers = [];
const on = (m, patch) => handlers.unshift({ m, ...patch });
function fakeDb() {
  binds = []; handlers = [];
  const db = { prepare(sql) {
    const s = { a: [], bind(...a) { s.a = a; binds.push([sql, a]); return s; },
      async run() { const h = handlers.find((x) => sql.includes(x.m) && 'run' in x);
        const out = h ? (typeof h.run === 'function' ? h.run(sql, s.a) : h.run)
          : { meta: { changes: 1 } };
        if (out instanceof Error) throw out; return out; },
      async first() { const h = handlers.find((x) => sql.includes(x.m) && 'first' in x);
        const out = h ? (typeof h.first === 'function' ? h.first(sql, s.a) : h.first) : null;
        if (out instanceof Error) throw out; return out; },
      async all() { const h = handlers.find((x) => sql.includes(x.m) && 'all' in x);
        const out = h ? (typeof h.all === 'function' ? h.all(sql, s.a) : h.all)
          : { results: [] };
        if (out instanceof Error) throw out; return out; } };
    return s; },
    async batch(stmts) { const out = [];
      for (const st of stmts) out.push(await st.run()); return out; } };
  on('FROM conversations WHERE id = ?', { first: convoRow() });
  on('FROM conversation_participants WHERE conversation_id = ?',
    { all: { results: [participantRow('user-1'),
      participantRow('user-2', { role: 'seller' })] } });
  on('FROM blocks', { first: null });
  on('FROM messages WHERE sender_id = ?', { first: null });
  on('SELECT * FROM messages WHERE id = ?',
    { first: (sql, a) => messageRow({ id: a[0], body: 'hi there',
      client_msg_id: 'client-msg-9', seq: 4 }) });
  on('FROM users WHERE id = ?', { first: { read_receipts_enabled: 1 } });
  on('FROM calls WHERE caller_id = ?', { first: null });
  on("state = 'ringing'", { first: null });
  on('SELECT * FROM calls WHERE id = ?',
    { first: (sql, a) => callRow({ id: a[0] }) });
  on('FROM call_signals', { first: null });
  on('FROM auctions WHERE listing_id = ?', { first: auctionRow() });
  on('SELECT id FROM bids', { first: null });
  on('FROM bids WHERE bidder_id = ?', { first: null });
  on('FROM auction_room_messages', { first: null });
  on('COUNT(*) AS n FROM auction_room_presence', { first: { n: 3 } });
  return db;
}
const ctx = (db, patch = {}) => ({ db, country: 'EG', actorId: 'user-1',
  conversationId: 'conv-1', now: NOW, allowedHosts: [], ...patch });
const actx = (db, patch = {}) => ({ db, country: 'EG', actorId: 'user-1',
  listingId: 'lst-1', now: NOW, allowedHosts: [], ...patch });
const noGarbage = (r) => {
  const t = JSON.stringify(r);
  assert.ok(!t.includes(HUGE) && !t.includes(BIDI) && !t.includes('secret'));
  assert.ok(!binds.some(([, a]) => a.some((v) =>
    v === undefined || typeof v === 'bigint'
    || (typeof v === 'number' && !Number.isFinite(v))
    || (typeof v === 'string' && v.length > 4096))));
};

test('views sanitize malformed rows instead of throwing/echoing', () => {
  noGarbage(messageView(null));
  noGarbage(messageView(messageRow({ seq: 10n, body: HUGE,
    payload_json: '[1]', safety_warnings_json: '{"x":1}' }),
    [{ user_id: HUGE, emoji: HUGE }], HUGE));
  assert.equal(messageView(messageRow({ deleted_for_all_at: 'yes' }))
    .deleted_for_all, false);
  noGarbage(callView(callRow({ caller_id: HUGE, state: HUGE }), 'user-1'));
  noGarbage(auctionView(auctionRow({ bid_count: 10n,
    current_price_minor: HUGE }), NOW));
  noGarbage(typingEvent(ctx(fakeDb(), { actorId: HUGE, now: NaN }), 'yes'));
});

test('malformed ctx fails closed before any DB bind', async () => {
  const db = fakeDb();
  assert.equal((await sendMessage(ctx(db, { actorId: HUGE }),
    sendValue(), null)).status, 404);
  assert.equal(binds.length, 0);
  assert.equal((await openConversation(ctx(db, { country: HUGE }),
    null)).status, 404);
  assert.equal((await advanceReceipts(ctx(db, { now: NaN }),
    { readSeq: 1 })).status, 500);
  assert.equal((await openConversation(ctx({}, {}), null)).status, 500);
});

test('malformed send inputs rejected; bidi stripped; valid send works', async () => {
  const db = fakeDb();
  assert.equal((await sendMessage(ctx(db), null, null)).status, 400);
  assert.equal((await sendMessage(ctx(db),
    sendValue({ kind: 'system' }), null)).status, 400);
  assert.equal((await sendMessage(ctx(db),
    sendValue({ text: HUGE }), null)).status, 400);
  assert.equal((await sendMessage(ctx(db),
    sendValue({ client_msg_id: '../etc/passwd' }), null)).status, 400);
  const circular = {}; circular.self = circular;
  assert.equal((await sendMessage(ctx(db),
    sendValue({ payload: circular }), null)).status, 400);
  const okSend = await sendMessage(ctx(db),
    sendValue({ text: `hi${BIDI} there` }), null);
  assert.equal(okSend.status, 201);
  noGarbage(okSend);
});

test('malformed DB rows are not trusted or acted on', async () => {
  let db = fakeDb();
  on('FROM conversations WHERE id = ?',
    { first: convoRow({ id: 'conv-9' }) });
  assert.equal((await openConversation(ctx(db), null)).status, 404);
  db = fakeDb();
  on('FROM messages WHERE sender_id = ?', { first: messageRow({
    sender_id: 'user-9', client_msg_id: 'client-msg-9',
    body: 'hi there' }) });
  assert.equal((await sendMessage(ctx(db), sendValue(), null)).status, 409);
  db = fakeDb();
  on('FROM conversations WHERE id = ?',
    { first: new Error('db secret') });
  const contained = await openConversation(ctx(db), null);
  assert.equal(contained.status, 500);
  noGarbage(contained);
});

test('sync skips wrong-conversation rows and malformed reactions', async () => {
  const db = fakeDb();
  on('FROM messages WHERE conversation_id = ?', { all: { results: [
    messageRow({ id: 'msg-9', conversation_id: 'conv-9' }),
    messageRow()] } });
  on('FROM message_reactions', { all: { results: [
    { message_id: 'msg-1', user_id: HUGE, emoji: HUGE }, null] } });
  const r = await syncMessages(ctx(db),
    { afterSeq: 0, beforeSeq: null, limit: Infinity }, [HUGE, 'user-2']);
  assert.equal(r.status, 200);
  assert.equal(r.body.messages.length, 1);
  assert.deepEqual(r.body.typing_user_ids, ['user-2']);
  noGarbage(r);
});

test('location update never binds 0,0 for missing coordinates', async () => {
  const db = fakeDb();
  on('FROM location_shares WHERE id = ?', { first: {
    id: 'share-1', country_code: 'EG', conversation_id: 'conv-1',
    message_id: 'msg-1', sender_id: 'user-1', lat: 30, lng: 31,
    label: null, live: 1, expires_at: NOW + 3600000, stopped_at: null,
    created_at: NOW - 1000, updated_at: NOW - 1000 } });
  assert.equal((await updateLocationShare(ctx(db), 'share-1', {}))
    .status, 400);
  assert.equal((await updateLocationShare(ctx(db), 'share-1',
    { lat: 999, lng: 31 })).status, 400);
  const okUpdate = await updateLocationShare(ctx(db), 'share-1',
    { lat: 30.1, lng: 31.1 });
  assert.equal(okUpdate.status, 200);
  noGarbage(okUpdate);
});

test('calls: invalid kind/action/signal rejected; valid flow works', async () => {
  const db = fakeDb();
  assert.equal((await startCall(ctx(db), { kind: 'hologram',
    clientCallId: 'client-call-9', listingId: null }, null)).status, 400);
  const started = await startCall(ctx(db), { kind: 'audio',
    clientCallId: 'client-call-9', listingId: null }, null);
  assert.equal(started.status, 201);
  const circular = {}; circular.self = circular;
  assert.equal((await signalCall(ctx(db), 'call-1', { type: 'ice',
    client_signal_id: 'client-sig-1', payload: circular })).status, 400);
  noGarbage(await sweepCall(db,
    callRow({ callee_id: HUGE, created_at: 'x' }), NOW));
});

test('auctions: malformed rows/amounts fail closed; valid bid works', async () => {
  let db = fakeDb();
  on('FROM auctions WHERE listing_id = ?',
    { first: auctionRow({ listing_id: 'lst-9' }) });
  assert.equal((await placeBid(actx(db),
    { amountMinor: 13000, clientBidId: 'client-bid-1' })).status, 404);
  db = fakeDb();
  assert.equal((await placeBid(actx(db),
    { amountMinor: 13000, clientBidId: '../etc' })).status, 400);
  let aucLoads = 0;
  on('FROM auctions WHERE listing_id = ?', { first: () =>
    (++aucLoads === 1 ? auctionRow() : auctionRow({
      current_price_minor: 13000, current_winner_id: 'user-1',
      bid_count: 3 })) });
  const bid = await placeBid(actx(db),
    { amountMinor: 13000, clientBidId: 'client-bid-1' });
  assert.equal(bid.status, 201);
  noGarbage(bid);
  assert.equal((await roomMessage(actx(db),
    { clientMsgId: 'client-room-1', body: HUGE })).status, 400);
  on('COUNT(*) AS n FROM auction_room_presence', { first: { n: 10n } });
  const presence = await roomPresence(actx(db));
  assert.equal(presence.status, 200);
  assert.ok(Number.isInteger(presence.body.online_count));
  noGarbage(await sweepAuction(db,
    auctionRow({ ends_at: 'x', seller_id: HUGE }), NOW));
  assert.equal((await reactToMessage(ctx(db), 'msg-1', HUGE)).status, 400);
});
