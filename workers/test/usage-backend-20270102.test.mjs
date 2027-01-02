// Backend consumption reduction (2027-01-02): cron cadence tiers,
// digest window + inserted-only queue wakes, counter-flush write
// guard, snapshot etag skip, queue batch dedupe, synonym empty
// cache, monitoring KV skip, bare-SEO/HEAD cache, view-counter
// query shape, notify mute/cap single-probe. Real SQLite, all
// real migrations.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { handleScheduled, handleRequest, resetSemiStaticCache }
  from '../src/index.ts';
import { runPhase5Cron } from '../src/phase5-admin.ts';
import { runPhase6Cron, notifyUser } from '../src/phase6-notifications.ts';
import { generateSnapshots } from '../src/phase7-seo.ts';
import { handleQueueBatch } from '../src/queue-consumer.ts';
import { loadSynonymMap } from '../src/search-expand.mjs';
import { dispatchMonitoringAlert } from '../src/monitoring-alerts.mjs';

function countingShim(db, log) {
  return {
    prepare(sql) {
      log.push(sql);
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
      for (const s of stmts) out.push(await s.run());
      return out;
    },
  };
}

function makeDb() {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  for (const file of readdirSync(new URL('../migrations/', import.meta.url))
    .filter((f) => f.endsWith('.sql')).sort()) {
    db.exec(readFileSync(new URL(`../migrations/${file}`, import.meta.url),
      'utf8'));
  }
  const now = Date.now();
  const ins = (sql, ...v) => db.prepare(sql).run(...v);
  ins("INSERT OR IGNORE INTO countries VALUES " +
    "('EG','مصر','Egypt','EGP','+20',1,1,?,?)", now, now);
  ins('INSERT INTO categories (id,country_code,slug,name_ar,created_at,' +
    'updated_at) VALUES (?,?,?,?,?,?)',
    'cat-eg', 'EG', 'cars', 'سيارات', now, now);
  ins('INSERT INTO locations (id,country_code,level,slug,name_ar,' +
    'created_at,updated_at) VALUES (?,?,?,?,?,?,?)',
    'loc-eg', 'EG', 'city', 'cairo', 'القاهرة', now, now);
  ins('INSERT INTO users (id,country_code,display_name,created_at,' +
    'updated_at) VALUES (?,?,?,?,?)', 'seller-1', 'EG', 'بائع', now, now);
  ins('INSERT INTO listings (id,country_code,seller_id,category_id,' +
    'city_id,slug,title,title_norm,description,currency_code,status,' +
    'attrs_json,sort_at,created_at,updated_at) VALUES ' +
    '(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
    'lst-1', 'EG', 'seller-1', 'cat-eg', 'loc-eg', 'lst-1', 'سيارة',
    'سيارة', 'وصف', 'EGP', 'active', '{}', now, now, now);
  return { db, now };
}

function makeEnv(db, log, extra = {}) {
  return {
    DB: countingShim(db, log),
    ENVIRONMENT: 'test',
    PUBLIC_SITE_URL: 'https://www.shaary.net',
    MEDIA: {
      puts: 0,
      async put() { this.puts += 1; },
      async delete() {}, async get() { return null; },
      async list() { return { objects: [] }; },
    },
    ...extra,
  };
}
const countSql = (log, needle) =>
  log.filter((s) => s.includes(needle)).length;

test('cron tiers: hourly skips daily work, daily runs it once', async () => {
  const { db } = makeDb();
  const log = [];
  const env = makeEnv(db, log);
  await handleScheduled(env, '0 * * * *');
  assert.equal(countSql(log, 'DELETE FROM otp_challenges'), 0,
    'long-window retention deletes are daily, not hourly');
  assert.ok(countSql(log, 'DELETE FROM call_signals') >= 1,
    'short-window SDP/ICE privacy delete stays hourly');
  assert.equal(countSql(log, 'FROM demand_events'), 0,
    'demand sweep is daily');
  assert.equal(countSql(log, 'INSERT OR IGNORE INTO monitoring_snapshots'),
    0, 'monitoring snapshot is daily');
  assert.equal(env.MEDIA.puts, 0, 'snapshot regeneration is daily');
  log.length = 0;
  await handleScheduled(env, '0 3 * * *');
  assert.ok(countSql(log, 'DELETE FROM otp_challenges') >= 1,
    'daily tick runs retention');
  assert.ok(countSql(log, 'FROM demand_events') >= 1,
    'daily tick runs demand sweep');
  assert.ok(countSql(log,
    'INSERT OR IGNORE INTO monitoring_snapshots') >= 1,
    'daily tick writes monitoring snapshots');
  assert.ok(env.MEDIA.puts >= 1, 'daily tick regenerates snapshots');
  // Daily tick must not repeat hourly-only work (the 03:00 hourly
  // tick already ran it in the same minute).
  assert.equal(countSql(log, 'FROM saved_searches'), 0,
    'saved-search sweep stays hourly-only');
});

test('snapshot etag skip: unchanged body writes nothing', async () => {
  const { db } = makeDb();
  const log = [];
  const env = makeEnv(db, log);
  const first = await generateSnapshots(env, 'EG',
    'https://www.shaary.net', 200);
  assert.equal(first.generated, 1);
  assert.equal(env.MEDIA.puts, 1);
  const second = await generateSnapshots(env, 'EG',
    'https://www.shaary.net', 200);
  assert.equal(second.generated, 0, 'unchanged snapshot not rewritten');
  assert.equal(env.MEDIA.puts, 1, 'no second R2 put');
});

test('counter flush: writes only on drift, never bumps updated_at',
  async () => {
    const { db, now } = makeDb();
    db.prepare('UPDATE listings SET favorite_count = 5, ' +
      'comment_count = 3, updated_at = ? WHERE id = ?')
      .run(now - 5000, 'lst-1');
    db.prepare('INSERT INTO listing_counter_events (id,country_code,' +
      'listing_id,kind,actor_hash,window_bucket,created_at) ' +
      'VALUES (?,?,?,?,?,?,?)')
      .run('ev-1', 'EG', 'lst-1', 'view', 'hashhashhashhash1', 1, now);
    const log = [];
    const env = makeEnv(db, log);
    const first = await runPhase5Cron(env, now, { tier: 'hourly' });
    assert.equal(first.countries.EG.counters_flushed, 1);
    const row = db.prepare('SELECT favorite_count, comment_count, ' +
      'updated_at FROM listings WHERE id = ?').get('lst-1');
    assert.equal(row.favorite_count, 0);
    assert.equal(row.comment_count, 0);
    assert.equal(row.updated_at, now - 5000,
      'counter reconcile is not a seller edit');
    const second = await runPhase5Cron(env, now, { tier: 'hourly' });
    assert.equal(second.countries.EG.counters_flushed, 0,
      'second hourly flush rewrites nothing');
  });

test('digest window gate + wake only on inserted job', async () => {
  const { db } = makeDb();
  const log = [];
  let wakes = 0;
  const env = makeEnv(db, log, {
    JOBS: { async send() { wakes += 1; } },
  });
  // 12:00 UTC = 14:00-16:00 in every supported country: no local
  // midnight window, so the hourly tick enqueues nothing.
  const noon = Date.UTC(2027, 0, 2, 12, 0, 0);
  await runPhase6Cron(env, noon, { digest: 'window' });
  assert.equal(db.prepare('SELECT COUNT(*) n FROM ' +
    'notification_broadcast_jobs').get().n, 0);
  assert.equal(wakes, 0);
  await runPhase6Cron(env, noon, { digest: 'force' });
  const jobs = db.prepare('SELECT COUNT(*) n FROM ' +
    'notification_broadcast_jobs').get().n;
  assert.equal(jobs, 7, 'one digest job per country');
  assert.equal(wakes, 7, 'one wake per inserted job');
  await runPhase6Cron(env, noon, { digest: 'force' });
  assert.equal(wakes, 7, 're-enqueue of existing jobs wakes nothing');
});

test('queue batch dedupes identical wake-ups', async () => {
  let drains = 0;
  const deps = {
    async broadcastDrain() { drains += 1; return { processed: 0 }; },
    async indexnowDrain() { return { configured: true, submitted: 0 }; },
    async wake() { return true; },
  };
  const mk = (country) => ({
    body: { kind: 'broadcast_drain', country, v: 1 },
    ack() {}, retry() {},
  });
  const summary = await handleQueueBatch(
    { messages: [mk('EG'), mk('EG'), mk('EG'), mk('SA')] }, {}, deps);
  assert.equal(drains, 2, 'EG drained once, SA once');
  assert.equal(summary.acked, 4);
  assert.equal(summary.dropped, 2);
});

test('synonym empty table caches briefly instead of probing per search',
  async () => {
    let probes = 0;
    const db = {
      prepare() {
        probes += 1;
        return { bind: () => ({ async all() { return { results: [] }; } }) };
      },
    };
    await loadSynonymMap(db, 'EG');
    await loadSynonymMap(db, 'EG');
    await loadSynonymMap(db, 'EG');
    assert.equal(probes, 1);
  });

test('monitoring: healthy minute tick spends no KV read', async () => {
  let gets = 0;
  const kv = {
    async get() { gets += 1; return null; },
    async put() {}, async delete() {},
  };
  const minute = await dispatchMonitoringAlert({}, {
    cron: '* * * * *', minute_tick: true, dbs: 1,
    errors: [], phase5_errors: [], phase6_errors: [], phase7: null,
  }, { kv });
  assert.equal(minute.status, 'healthy');
  assert.equal(gets, 0);
  const hourly = await dispatchMonitoringAlert({}, {
    cron: '0 * * * *', minute_tick: false, dbs: 1,
    errors: [], phase5_errors: [], phase6_errors: [], phase7: null,
  }, { kv });
  assert.equal(hourly.status, 'healthy');
  assert.equal(gets, 1, 'hourly tick still checks for recovery');
});

test('bare robots.txt is shared-cacheable; HEAD serves warm entry',
  async () => {
    resetSemiStaticCache();
    const store = new Map();
    const prevCaches = globalThis.caches;
    globalThis.caches = {
      default: {
        async match(req) {
          const hit = store.get(req.url);
          return hit ? hit.clone() : undefined;
        },
        async put(req, res) { store.set(req.url, res.clone()); },
        async delete(req) { return store.delete(req.url); },
      },
    };
    try {
      const { db } = makeDb();
      const env = makeEnv(db, []);
      const first = await handleRequest(
        new Request('https://api.shaary.net/robots.txt'), env);
      assert.equal(first.status, 200);
      assert.match(await first.text(), /User-agent/);
      const second = await handleRequest(
        new Request('https://api.shaary.net/robots.txt'), env);
      assert.equal(second.headers.get('x-cache'), 'HIT');
      const head = await handleRequest(new Request(
        'https://api.shaary.net/robots.txt', { method: 'HEAD' }), env);
      assert.equal(head.headers.get('x-cache'), 'HIT');
      assert.equal(await head.text(), '');
    } finally {
      if (prevCaches === undefined) delete globalThis.caches;
      else globalThis.caches = prevCaches;
    }
  });

test('view counter: no users JOIN, no recount selects', async () => {
  const { db } = makeDb();
  const log = [];
  const env = makeEnv(db, log);
  const req = () => new Request(
    'https://api.shaary.net/api/listings/lst-1/view?country=EG', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'cf-connecting-ip': '203.0.113.7',
      },
      body: '{}',
    });
  const first = await handleRequest(req(), env);
  assert.equal(first.status, 200, await first.clone().text());
  const body = await first.json();
  assert.equal(body.counted, true);
  assert.equal(body.view_count, 1);
  assert.equal(countSql(log,
    'SELECT view_count, click_count FROM listings'), 0,
    'no recount select');
  const second = await handleRequest(req(), env);
  const body2 = await second.json();
  assert.equal(body2.counted, false, 'window dedupe intact');
  assert.equal(body2.view_count, 1);
});

test('notifyUser: mute and cap checks are single probes', async () => {
  const { db, now } = makeDb();
  db.prepare('INSERT INTO notification_mutes (user_id,country_code,' +
    'scope,target_id,created_at) VALUES (?,?,?,?,?)')
    .run('seller-1', 'EG', 'kind', 'broadcast', now);
  const log = [];
  const env = makeEnv(db, log);
  const muted = await notifyUser(env, env.DB, {
    userId: 'seller-1', country: 'EG', kind: 'broadcast',
    category: 'broadcast',
    params: { from_user_id: 'x', conversation_id: 'c1' },
  });
  assert.equal(muted.status, 'skipped_mute');
  assert.equal(countSql(log, 'FROM notification_mutes'), 1,
    'all mute scopes in one probe');
  db.prepare('DELETE FROM notification_mutes').run();
  for (let i = 0; i < 2; i += 1) {
    db.prepare('INSERT INTO notifications (id,user_id,country_code,' +
      'kind,title_key,body_key,category,created_at) ' +
      'VALUES (?,?,?,?,?,?,?,?)')
      .run(`n-${i}`, 'seller-1', 'EG', 'broadcast', 't', 'b',
        'broadcast', now - 1000);
  }
  log.length = 0;
  const capped = await notifyUser(env, env.DB, {
    userId: 'seller-1', country: 'EG', kind: 'broadcast',
    category: 'broadcast', params: {},
  });
  assert.equal(capped.status, 'skipped_cap');
  assert.equal(countSql(log, 'COUNT(*) AS week_n'), 1,
    'day+week caps in one scan');
});
