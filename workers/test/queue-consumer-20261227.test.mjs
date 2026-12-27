// shaary-jobs queue consumer + producer contract (2026-12-27).
// Messages are wake-ups only; the consumer must settle every message
// exactly once (ack on success/poison, retry with backoff on drain
// failure), chain broadcast chunks, and never throw on garbage input.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseJobWake, enqueueJobWake } from '../src/queue-messages.ts';
import { handleQueueBatch } from '../src/queue-consumer.ts';
import worker from '../src/index.ts';

function fakeMessage(body, attempts = 1) {
  return {
    id: crypto.randomUUID(), timestamp: new Date(), body, attempts,
    acked: 0, retries: [],
    ack() { this.acked += 1; },
    retry(opts) { this.retries.push(opts); },
  };
}
const batchOf = (messages) => ({
  queue: 'shaary-jobs', messages,
  ackAll() {}, retryAll() {},
});
const deps = (over = {}) => ({
  broadcastDrain: async () => ({ processed: 0 }),
  indexnowDrain: async () => ({ configured: true, submitted: 0 }),
  wake: async () => true,
  ...over,
});

test('parseJobWake accepts only the v1 kind+country contract', () => {
  assert.deepEqual(parseJobWake({ kind: 'broadcast_drain', country: 'EG', v: 1 }),
    { kind: 'broadcast_drain', country: 'EG', v: 1 });
  assert.deepEqual(parseJobWake({ kind: 'indexnow_drain', country: 'SA', v: 1 }),
    { kind: 'indexnow_drain', country: 'SA', v: 1 });
  for (const bad of [null, undefined, 'x', 42, [], {},
    { kind: 'broadcast_drain', country: 'EG' },
    { kind: 'broadcast_drain', country: 'EG', v: 2 },
    { kind: 'other', country: 'EG', v: 1 },
    { kind: 'broadcast_drain', country: 'eg', v: 1 },
    { kind: 'broadcast_drain', country: 'XX', v: 1 },
    { kind: 'broadcast_drain', country: 'EG;DROP', v: 1 }]) {
    assert.equal(parseJobWake(bad), null, JSON.stringify(bad));
  }
});

test('enqueueJobWake is fail-soft without a binding, sends with one', async () => {
  assert.equal(await enqueueJobWake({}, 'broadcast_drain', 'EG'), false);
  assert.equal(await enqueueJobWake({ JOBS: {} }, 'broadcast_drain', 'EG'), false);
  assert.equal(await enqueueJobWake(
    { JOBS: { send: async () => { throw new Error('down'); } } },
    'broadcast_drain', 'EG'), false);
  const sent = [];
  const env = { JOBS: { send: async (m, o) => { sent.push([m, o]); } } };
  assert.equal(await enqueueJobWake(env, 'indexnow_drain', 'SA',
    { delaySeconds: 120 }), true);
  assert.deepEqual(sent, [[{ kind: 'indexnow_drain', country: 'SA', v: 1 },
    { delaySeconds: 120 }]]);
  assert.equal(await enqueueJobWake(env, 'broadcast_drain', 'XX'), false);
  assert.equal(sent.length, 1);
});

test('consumer acks drains, drops poison, chains broadcast chunks', async () => {
  const calls = [];
  const msgs = [
    fakeMessage({ kind: 'broadcast_drain', country: 'EG', v: 1 }),
    fakeMessage({ kind: 'indexnow_drain', country: 'SA', v: 1 }),
    fakeMessage({ kind: 'nope', country: 'EG', v: 1 }),
    fakeMessage('garbage'),
  ];
  const summary = await handleQueueBatch(batchOf(msgs), {}, deps({
    broadcastDrain: async (env, cc) => { calls.push(['b', cc]); return { processed: 50 }; },
    indexnowDrain: async (env, cc) => { calls.push(['i', cc]); return { configured: true, submitted: 3 }; },
    wake: async (env, m) => { calls.push(['w', m.kind, m.country]); return true; },
  }));
  assert.deepEqual(calls, [['b', 'EG'], ['w', 'broadcast_drain', 'EG'], ['i', 'SA']]);
  assert.deepEqual(summary, { acked: 4, retried: 0, dropped: 2, requeued: 1 });
  for (const m of msgs) { assert.equal(m.acked, 1); assert.equal(m.retries.length, 0); }
});

test('consumer does not chain when a chunk processed nothing', async () => {
  let wakes = 0;
  const msg = fakeMessage({ kind: 'broadcast_drain', country: 'KW', v: 1 });
  const summary = await handleQueueBatch(batchOf([msg]), {}, deps({
    wake: async () => { wakes += 1; return true; },
  }));
  assert.equal(wakes, 0);
  assert.deepEqual(summary, { acked: 1, retried: 0, dropped: 0, requeued: 0 });
});

test('drain failure retries with capped backoff, never acks', async () => {
  const m1 = fakeMessage({ kind: 'broadcast_drain', country: 'EG', v: 1 }, 1);
  const m2 = fakeMessage({ kind: 'indexnow_drain', country: 'EG', v: 1 }, 10);
  const summary = await handleQueueBatch(batchOf([m1, m2]), {}, deps({
    broadcastDrain: async () => { throw new Error('d1 down'); },
    indexnowDrain: async () => { throw new Error('net down'); },
  }));
  assert.deepEqual(summary, { acked: 0, retried: 2, dropped: 0, requeued: 0 });
  assert.deepEqual(m1.retries, [{ delaySeconds: 30 }]);
  assert.deepEqual(m2.retries, [{ delaySeconds: 900 }]);
  assert.equal(m1.acked + m2.acked, 0);
});

test('consumer survives malformed batches and real drains without DB', async () => {
  for (const bad of [null, undefined, {}, { messages: 'x' }, { messages: [null, 42] }]) {
    const s = await handleQueueBatch(bad, {});
    assert.equal(typeof s.acked, 'number');
  }
  // Default deps, no DB binding: broadcast drain is a no-op ack, and
  // IndexNow without key/base reports unconfigured without throwing.
  const msgs = [fakeMessage({ kind: 'broadcast_drain', country: 'EG', v: 1 }),
    fakeMessage({ kind: 'indexnow_drain', country: 'EG', v: 1 })];
  const s = await handleQueueBatch(batchOf(msgs), {});
  assert.deepEqual(s, { acked: 2, retried: 0, dropped: 0, requeued: 0 });
});

test('worker exports a queue handler; wrangler binds consumer + DLQ', async () => {
  assert.equal(typeof worker.queue, 'function');
  const msg = fakeMessage({ kind: 'broadcast_drain', country: 'EG', v: 1 });
  await worker.queue(batchOf([msg]), {});
  assert.equal(msg.acked, 1);
  const toml = readFileSync(new URL('../wrangler.toml', import.meta.url), 'utf8');
  assert.match(toml, /\[\[queues\.producers\]\][\s\S]*?binding = "JOBS"[\s\S]*?queue = "shaary-jobs"/);
  assert.match(toml, /\[\[queues\.consumers\]\][\s\S]*?queue = "shaary-jobs"[\s\S]*?dead_letter_queue = "shaary-jobs-dlq"/);
});
