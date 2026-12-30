// S25 U-102 branch proof: every cron value routes to its documented
// branch set (workers/docs/cron-queue-inventory-s25.md), unknown
// values fail closed, minute tick drains without cleanup, hourly
// tick runs cleanup+erasure, queue poison/retry/requeue settle
// exactly once. Real SQLite, all real migrations.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { handleScheduled } from '../src/index.ts';
import { handleQueueBatch } from '../src/queue-consumer.ts';

function d1Shim(db) {
  return {
    prepare(sql) {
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
    },
    async batch(stmts) {
      const out = [];
      db.exec('BEGIN');
      try {
        for (const s of stmts) out.push(await s.run());
        db.exec('COMMIT');
      } catch (err) { db.exec('ROLLBACK'); throw err; }
      return out;
    },
  };
}

function makeEnv() {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  for (const file of readdirSync(new URL('../migrations/', import.meta.url))
    .filter((f) => f.endsWith('.sql')).sort()) {
    db.exec(readFileSync(new URL(`../migrations/${file}`, import.meta.url),
      'utf8'));
  }
  const now = Date.now();
  const ins = (sql, ...v) => db.prepare(sql).run(...v);
  ins("INSERT OR IGNORE INTO countries VALUES ('EG','مصر','Egypt','EGP','+20',1,1,?,?)",
    now, now);
  ins('INSERT INTO categories (id,country_code,slug,name_ar,created_at,updated_at) VALUES (?,?,?,?,?,?)',
    'cat-eg', 'EG', 'cars', 'سيارات', now, now);
  ins('INSERT INTO locations (id,country_code,level,slug,name_ar,created_at,updated_at) VALUES (?,?,?,?,?,?,?)',
    'loc-eg', 'EG', 'city', 'cairo', 'القاهرة', now, now);
  ins('INSERT INTO users (id,country_code,display_name,created_at,updated_at) VALUES (?,?,?,?,?)',
    'seller-1', 'EG', 'بائع', now, now);
  // Active listing already past expiry: only cleanup ticks may flip it.
  ins('INSERT INTO listings (id,country_code,seller_id,category_id,city_id,' +
    'slug,title,title_norm,currency_code,status,expires_at,created_at,' +
    'updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)',
    'lst-expired', 'EG', 'seller-1', 'cat-eg', 'loc-eg', 'lst-expired',
    'سيارة منتهية', 'سيارة منتهية', 'EGP', 'active', now - 1000, now, now);
  const deletedKeys = [];
  const env = {
    DB: d1Shim(db),
    ENVIRONMENT: 'test',
    MEDIA: {
      async delete(key) { deletedKeys.push(key); },
      async put() {}, async get() { return null; },
      async list() { return { objects: [] }; },
    },
  };
  return { db, env, deletedKeys };
}

const listingStatus = (db) => db.prepare(
  "SELECT status FROM listings WHERE id='lst-expired'").get().status;

test('unknown cron fails closed: nothing runs, alert evaluated', async () => {
  const { db, env } = makeEnv();
  const summary = await handleScheduled(env, '17 4 * * *');
  assert.deepEqual(summary.errors, ['unknown_cron']);
  assert.equal(summary.dbs, 0);
  assert.notEqual(summary.monitoring_alert, 'not_evaluated');
  assert.equal(listingStatus(db), 'active');
});

test('minute tick drains only: no cleanup, no phase7', async () => {
  const { db, env } = makeEnv();
  const summary = await handleScheduled(env, '* * * * *');
  assert.equal(summary.minute_tick, true);
  assert.equal(summary.phase7, null);
  assert.equal(summary.dbs, 1);
  assert.equal(listingStatus(db), 'active');
});

test('hourly tick runs cleanup: expired listing flips, summary complete',
  async () => {
    const { db, env } = makeEnv();
    const summary = await handleScheduled(env, '0 * * * *');
    assert.equal(summary.minute_tick, false);
    assert.equal(summary.dbs, 1);
    assert.equal(listingStatus(db), 'expired');
    assert.deepEqual(summary.erasures, { due: 0, erased: 0, failed: 0 });
    assert.notEqual(summary.monitoring_alert, 'not_evaluated');
    // Idempotent: a second hourly tick changes nothing further.
    const again = await handleScheduled(env, '0 * * * *');
    assert.equal(again.dbs, 1);
    assert.equal(listingStatus(db), 'expired');
  });

test('daily tick runs the full branch set', async () => {
  const { db, env } = makeEnv();
  const summary = await handleScheduled(env, '0 3 * * *');
  assert.equal(summary.cron, '0 3 * * *');
  assert.equal(listingStatus(db), 'expired');
});

test('malformed env / missing DB never throws', async () => {
  const summary = await handleScheduled(null, '0 * * * *');
  assert.equal(summary.dbs, 0);
  const bad = await handleScheduled({ DB: { nope: true } }, '0 * * * *');
  assert.ok(bad.errors.some((e) => e.startsWith('db_malformed')));
});

function fakeBatch(bodies) {
  const settled = { acked: 0, retried: 0 };
  return {
    settled,
    messages: bodies.map((body) => ({
      body,
      ack() { settled.acked += 1; },
      retry() { settled.retried += 1; },
    })),
    ackAll() { settled.acked += bodies.length; },
    retryAll() { settled.retried += bodies.length; },
  };
}

test('queue: poison acked+dropped, progress requeues, throw retries',
  async () => {
    const wakes = [];
    const deps = {
      broadcastDrain: async () => ({ processed: 3 }),
      indexnowDrain: async () => ({ configured: true, submitted: 0 }),
      wake: async (env, msg) => { wakes.push(msg); return true; },
    };
    const batch = fakeBatch([
      { kind: 'broadcast_drain', country: 'EG', v: 1 },
      { kind: 'indexnow_drain', country: 'SA', v: 1 },
      { kind: 'nope', country: 'EG', v: 1 },
      'garbage',
      { kind: 'broadcast_drain', country: 'XX', v: 1 },
    ]);
    const summary = await handleQueueBatch(batch, {}, deps);
    assert.equal(batch.settled.acked, 5);
    assert.equal(batch.settled.retried, 0);
    assert.equal(summary.dropped, 3);
    assert.equal(wakes.length, 1); // broadcast progress only
    assert.equal(wakes[0].kind, 'broadcast_drain');

    const failing = fakeBatch([
      { kind: 'broadcast_drain', country: 'EG', v: 1 }]);
    const failSummary = await handleQueueBatch(failing, {}, {
      ...deps,
      broadcastDrain: async () => { throw new Error('drain down'); },
    });
    assert.equal(failing.settled.retried, 1);
    assert.equal(failSummary.retried, 1);
  });
