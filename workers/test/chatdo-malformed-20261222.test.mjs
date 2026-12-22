// Malformed-input regression tests for workers/src/chat-do.ts
// (2026-12-22). Direct DO instantiation with a counting fake D1:
// malformed ops must be rejected before any engine/DB work.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ChatDO, AuctionDO } from '../src/chat-do.ts';

function harness(meta) {
  let prepares = 0;
  const db = { prepare() { prepares++; const s = {
    bind() { return s; }, async first() { return null; },
    async all() { return { results: [] }; }, async run() { return {}; },
  }; return s; } };
  const store = new Map(meta ? [['meta', meta]] : []);
  const state = {
    storage: { async get(k) { return store.get(k); },
      async put(k, v) { store.set(k, v); } },
    getWebSockets: () => [], getTags: (ws) => ws.__tags ?? [],
  };
  return { chat: new ChatDO(state, { DB: db }),
    auction: new AuctionDO(state, { DB: db }),
    prepares: () => prepares };
}
const req = (body, heads = {}) => new Request('https://do/__op', {
  method: 'POST',
  headers: { 'x-actor-id': 'user-1', 'x-country': 'EG',
    'x-conversation-id': 'cv_1', 'x-listing-id': 'lst-1',
    'content-type': 'application/json', ...heads },
  body: typeof body === 'string' ? body : JSON.stringify(body),
});

test('malformed internal context rejected before DB', async () => {
  for (const heads of [{ 'x-actor-id': ' user 1 ' },
    { 'x-actor-id': 'u'.repeat(5000) },
    { 'x-conversation-id': 'cv ' + 'x'.repeat(5000) }]) {
    const h = harness();
    const r = await h.chat.fetch(req({ op: 'sync' }, heads));
    assert.equal(r.status, 400);
    assert.equal(h.prepares(), 0);
  }
});

test('oversized frame and malformed ops rejected', async () => {
  const h = harness();
  assert.equal((await h.chat.fetch(req(
    { op: 'edit', message_id: 'm1', text: 'x'.repeat(200000) }))).status, 400);
  assert.equal((await h.chat.fetch(req(
    { op: 'edit', message_id: 'm1', text: 'x'.repeat(20000) }))).status, 400);
  assert.equal((await h.chat.fetch(req(
    { op: 'typing', typing: 'false' }))).status, 400);
  assert.equal((await h.chat.fetch(req(
    { op: 'call_start', client_call_id: 'call-12345', kind: 'hologram' }
  ))).status, 400);
  assert.equal((await h.chat.fetch(req(
    { op: 'update_location_share', share_id: 's1', lat: 999, lng: 0 }
  ))).status, 400);
});

test('valid typing still works', async () => {
  const h = harness();
  const r = await h.chat.fetch(req({ op: 'typing', typing: true }));
  assert.equal(r.status, 200);
  assert.equal((await r.json()).typing, true);
});

test('auction malformed bid rejected before DB engine work', async () => {
  const h = harness();
  for (const amount of [10.5, -5, 0]) {
    const r = await h.auction.fetch(req(
      { op: 'bid', client_bid_id: 'bid-12345', amount_minor: amount }));
    assert.equal(r.status, 400);
  }
  const r = await h.auction.fetch(req(
    '{"op":"bid","client_bid_id":"bid-12345","amount_minor":1e999}'));
  assert.equal(r.status, 400);
});

test('websocket: documented ops only, malformed meta acked 400', async () => {
  const h = harness({ country: 'EG', conversationId: 'cv_1', allowedHosts: [] });
  let sent = null;
  const ws = { __tags: ['user-1'], send(s) { sent = JSON.parse(s); } };
  await h.chat.webSocketMessage(ws,
    JSON.stringify({ op: 'delete_for_all', message_id: 'm1' }));
  assert.equal(sent.status, 400);
  const bad = harness({ country: 'XX', conversationId: 123, allowedHosts: 'x' });
  sent = null;
  await bad.chat.webSocketMessage(ws, JSON.stringify({ op: 'typing', typing: true }));
  assert.equal(sent.status, 400);
});
