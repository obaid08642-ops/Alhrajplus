// Malformed-input regression tests, round 2, for
// workers/src/chat-do.ts (2026-12-22): strict op-body reading,
// present-but-invalid create/semantic fields, room-meta binding,
// websocket ack containment, and the valid maximal call_signal
// frame that the 65,536-byte socket cap used to drop silently.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ChatDO, AuctionDO } from '../src/chat-do.ts';

function harness(meta, opts = {}) {
  let prepares = 0;
  const db = { prepare() { prepares++; const s = {
    bind() { return s; }, async first() { return null; },
    async all() { return { results: [] }; }, async run() { return {}; },
  }; return s; } };
  const store = new Map(meta ? [['meta', meta]] : []);
  const state = {
    storage: { async get(k) { return store.get(k); },
      async put(k, v) {
        if (opts.putThrows) throw new Error('storage boom');
        store.set(k, v);
      } },
    getWebSockets: () => [], getTags: (ws) => ws.__tags ?? [],
  };
  return { chat: new ChatDO(state, { DB: db }),
    auction: new AuctionDO(state, { DB: db }),
    store, prepares: () => prepares };
}
const req = (body, heads = {}, path = '/__op', method = 'POST') =>
  new Request(`https://do${path}`, {
    method,
    headers: { 'x-actor-id': 'user-1', 'x-country': 'EG',
      'x-conversation-id': 'cv_1', 'x-listing-id': 'lst-1',
      'content-type': 'application/json', ...heads },
    body: body === undefined ? undefined
      : typeof body === 'string' || body instanceof Uint8Array
        ? body : JSON.stringify(body),
  });
const META = { country: 'EG', conversationId: 'cv_1', allowedHosts: [] };

test('strict op body: dup keys, proto, utf8, content-type, path', async () => {
  const h = harness();
  assert.equal((await h.chat.fetch(
    req('{"op":"sync","op":"typing"}'))).status, 400);
  assert.equal((await h.chat.fetch(req(
    '{"op":"ensure","create":{"__proto__":{"x":1},"otherId":"user-2","dedupeKey":"k1"}}',
  ))).status, 400);
  const bytes = new Uint8Array([
    ...new TextEncoder().encode('{"op":"sync","x":"'), 0xff,
    ...new TextEncoder().encode('"}')]);
  assert.equal((await h.chat.fetch(req(bytes))).status, 400);
  assert.equal((await h.chat.fetch(req({ op: 'sync' },
    { 'content-type': 'text/plain' }))).status, 400);
  assert.equal((await h.chat.fetch(
    req({ op: 'sync' }, {}, '/evil'))).status, 404);
  assert.equal(h.prepares(), 0);
});

test('present-but-invalid create and semantic fields -> 400', async () => {
  const h = harness();
  const cases = [
    { op: 'ensure', create: { otherId: 'user-2', dedupeKey: 'k1', actorRole: 'admin' } },
    { op: 'ensure', create: { otherId: 'user-1', dedupeKey: 'k1' } },
    { op: 'share_location', send: { kind: 'location', client_msg_id: 'msg-12345', lat: 1, lng: 2 }, live: 'true' },
    { op: 'update_location_share', share_id: 's1' },
    { op: 'sync', after_seq: '5' },
    { op: 'receipts' },
    { op: 'receipts', read_seq: -1 },
    { op: 'edit', message_id: 'm1', text: '' },
    { op: 'delete_for_all', message_id: 'a/b' },
  ];
  for (const body of cases) {
    assert.equal((await h.chat.fetch(req(body))).status, 400,
      JSON.stringify(body));
  }
  assert.equal((await h.auction.fetch(
    req({ op: 'room_live', live: 'true' }))).status, 400);
  assert.equal((await h.auction.fetch(req({ op: 'room_message',
    client_msg_id: 'msg-12345', body: '\u200b' }))).status, 400);
});

test('unknown op does not overwrite room meta; upgrade storage failure 503', async () => {
  const h = harness({ country: 'SA', conversationId: 'cv_9', allowedHosts: [] });
  await h.chat.fetch(req({ op: 'nope' }));
  assert.equal(h.store.get('meta').conversationId, 'cv_9');
  const bad = harness(META, { putThrows: true });
  const r = await bad.chat.fetch(
    req(undefined, { upgrade: 'websocket' }, '/__ws', 'GET'));
  assert.equal(r.status, 503);
});

test('websocket acks: malformed, oversized, unknown-op echo cap, tag mismatch', async () => {
  const h = harness(META);
  const sent = [];
  const ws = { __tags: ['user-1'], send(s) { sent.push(JSON.parse(s)); } };
  await h.chat.webSocketMessage(ws, '{not json');
  assert.equal(sent.at(-1).status, 400);
  await h.chat.webSocketMessage(ws,
    JSON.stringify({ op: 'typing', pad: 'x'.repeat(200000) }));
  assert.equal(sent.at(-1).status, 400);
  await h.chat.webSocketMessage(ws,
    JSON.stringify({ op: 'x'.repeat(5000) }));
  assert.equal(sent.at(-1).status, 400);
  assert.ok(String(sent.at(-1).op).length <= 64);
  const mismatched = { __tags: ['user-1', 'SA', 'cv_9'],
    send(s) { sent.push(JSON.parse(s)); } };
  await h.chat.webSocketMessage(mismatched,
    JSON.stringify({ op: 'typing', typing: true }));
  assert.equal(sent.at(-1).status, 400);
});

test('valid maximal call_signal frame is acked, not silently dropped', async () => {
  const h = harness(META);
  const sent = [];
  const ws = { __tags: ['user-1'], send(s) { sent.push(JSON.parse(s)); } };
  const frame = JSON.stringify({ op: 'call_signal', call_id: 'call-1',
    signal: { sdp: 'x'.repeat(66000) } });
  assert.ok(frame.length > 65536);
  await h.chat.webSocketMessage(ws, frame);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].type, 'ack');
  assert.notEqual(sent[0].body?.code, 'frame_too_large');
});

test('valid typing and negative-clamp sync are not 400', async () => {
  const h = harness();
  const r = await h.chat.fetch(req({ op: 'typing', typing: true }));
  assert.equal(r.status, 200);
  const sync = await h.chat.fetch(
    req({ op: 'sync', after_seq: -5, limit: -3 }));
  assert.notEqual(sync.status, 400);
});
