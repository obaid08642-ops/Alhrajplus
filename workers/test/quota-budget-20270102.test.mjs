// Quota budget guards (2027-01-02 second pass): the waste shapes
// removed in this slice must not creep back. Static guards pin
// the SQL shapes; behaviour tests prove the throttles/dedupe.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { handleQueueBatch } from '../src/queue-consumer.ts';
import { generateSnapshots } from '../src/phase7-seo.ts';

const read = (p) => readFileSync(new URL(p, import.meta.url), 'utf8');

test('0085 drops write-only FTS + redundant indexes, adds probe indexes', () => {
  const sql = read('../migrations/0085_quota_budget.sql');
  for (const frag of [
    'DROP TABLE IF EXISTS listings_fts_kw',
    'DROP INDEX IF EXISTS idx_messages_country;',
    'DROP INDEX IF EXISTS idx_notifications_kind_created;',
    'DROP INDEX IF EXISTS idx_listings_map_country_coords;',
    'idx_listings_showcase_until',
    'idx_listings_boosted_until',
    'idx_sessions_expires',
    'idx_otp_challenges_expires',
  ]) assert.ok(sql.includes(frag), frag);
  // No reader of the dropped FTS table may exist in src.
  for (const f of readdirSync(new URL('../src/', import.meta.url))) {
    if (!/\.(ts|mjs)$/.test(f)) continue;
    assert.ok(!read(`../src/${f}`).includes('listings_fts_kw'), f);
  }
});

test('boost clear and chat push probe use indexed shapes, not scans', () => {
  const index = read('../src/index.ts');
  assert.ok(index.includes(
    'UNION SELECT id FROM listings WHERE boosted_until IS NOT NULL'));
  assert.ok(!index.includes(
    'showcase_until IS NOT NULL OR (boosted_until IS NOT NULL'));
  const phase6 = read('../src/phase6-notifications.ts');
  assert.ok(phase6.includes('dedupe_key >= ? AND dedupe_key < ?'));
  assert.ok(!phase6.includes("dedupe_key LIKE ?"));
  // No write-only inbox delivery row.
  assert.ok(!phase6.includes("'inbox', 'sent', 'inbox'"));
});

test('queue batch drains identical wake-ups once, acks all', async () => {
  let drains = 0;
  const msg = (kind, country) => ({
    body: { kind, country, v: 1 }, attempts: 1, acked: 0,
    ack() { this.acked += 1; }, retry() {},
  });
  const messages = [
    msg('broadcast_drain', 'EG'), msg('broadcast_drain', 'EG'),
    msg('broadcast_drain', 'SA'), msg('broadcast_drain', 'EG'),
  ];
  const summary = await handleQueueBatch(
    { queue: 'shaary-jobs', messages, ackAll() {}, retryAll() {} },
    {},
    {
      broadcastDrain: async () => { drains += 1; return { processed: 0 }; },
      indexnowDrain: async () => ({ configured: true, submitted: 0 }),
      wake: async () => true,
    });
  assert.equal(drains, 2);
  assert.equal(summary.acked, 4);
  assert.ok(messages.every((m) => m.acked === 1));
});

function d1Shim(db) {
  return {
    prepare(sql) {
      const stmt = db.prepare(sql);
      const wrap = (v) => ({
        bind: (...m) => wrap([...v, ...m]),
        async all() {
          return { results: stmt.all(...v.map((x) => x ?? null))
            .map((r) => ({ ...r })) };
        },
        async first() {
          const r = stmt.get(...v.map((x) => x ?? null));
          return r ? { ...r } : null;
        },
        async run() {
          const i = stmt.run(...v.map((x) => x ?? null));
          return { meta: { changes: Number(i.changes) } };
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

test('snapshot generation writes only changed bodies', async () => {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  for (const f of readdirSync(new URL('../migrations/', import.meta.url))
    .filter((x) => x.endsWith('.sql')).sort()) {
    db.exec(readFileSync(
      new URL(`../migrations/${f}`, import.meta.url), 'utf8'));
  }
  const now = Date.now();
  const ins = (s, ...v) => db.prepare(s).run(...v);
  ins("INSERT OR IGNORE INTO countries VALUES ('EG','مصر','Egypt','EGP','+20',1,1,?,?)", now, now);
  ins('INSERT INTO categories (id,country_code,slug,name_ar,created_at,updated_at) VALUES (?,?,?,?,?,?)',
    'cat-EG', 'EG', 'vehicles', 'مركبات', now, now);
  ins("INSERT INTO locations (id,country_code,parent_id,level,slug,name_ar,created_at,updated_at) VALUES (?,?,NULL,'adm1',?,?,?,?)",
    'region-EG', 'EG', 'region', 'المنطقة', now, now);
  ins("INSERT INTO locations (id,country_code,parent_id,level,slug,name_ar,created_at,updated_at) VALUES (?,?,?,'adm2',?,?,?,?)",
    'city-EG', 'EG', 'region-EG', 'capital', 'العاصمة', now, now);
  ins('INSERT INTO users (id,country_code,display_name,email,phone_e164,role,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)',
    'u-EG', 'EG', 'EG', 'u@eg.test', '+201000000001', 'user', now, now);
  ins('INSERT INTO listings (id,country_code,seller_id,category_id,city_id,slug,title,description,title_norm,desc_norm,price_minor,currency_code,status,sort_at,published_at,expires_at,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
    'l-EG', 'EG', 'u-EG', 'cat-EG', 'city-EG', 'car-eg', 'سيارة', 'وصف',
    'سياره', 'وصف', 500000, 'EGP', 'active', now, now,
    now + 86400000, now, now);
  let puts = 0;
  const env = {
    DB: d1Shim(db), PUBLIC_SITE_URL: 'https://example.test',
    MEDIA: { async put() { puts += 1; } },
  };
  const first = await generateSnapshots(env, 'EG', 'https://example.test', 200);
  assert.equal(first.generated, 1);
  assert.equal(puts, 1);
  const second = await generateSnapshots(env, 'EG', 'https://example.test', 200);
  assert.equal(second.generated, 0, 'unchanged body must not rewrite');
  assert.equal(puts, 1, 'unchanged body must not R2-PUT');
  db.prepare("UPDATE listings SET title = 'سيارة أخرى' WHERE id = 'l-EG'").run();
  const third = await generateSnapshots(env, 'EG', 'https://example.test', 200);
  assert.equal(third.generated, 1);
  assert.equal(puts, 2);
});
