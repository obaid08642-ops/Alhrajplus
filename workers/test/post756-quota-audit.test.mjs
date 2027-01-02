// Post-756 quota audit (2027-01-02): D1 analytics showed the
// remaining row-read burn was repeat scans of slow-changing data:
//   * taxonomy_options full-categories scan ~4,494 rows/render,
//     re-scanned per country/lang variant (26 renders = 116,856
//     rows in 3h on 2027-01-02; 217 renders = 4.62M on 2027-01-01);
//   * sqlite_master schema probe ~1,155 rows/call on every
//     /api/health/ready (139 calls = 158,599 rows on 2027-01-01).
// Both now cache in-isolate per DB binding. These tests reuse ONE
// shim (the production binding identity) and count statements.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { handleRequest } from '../src/index.ts';

function makeEnv() {
  const db = new DatabaseSync(':memory:');
  for (const file of readdirSync(new URL('../migrations/', import.meta.url))
      .filter((f) => f.endsWith('.sql')).sort()) {
    db.exec(readFileSync(new URL(`../migrations/${file}`, import.meta.url),
      'utf8'));
  }
  const now = Date.now();
  db.prepare("INSERT OR IGNORE INTO countries VALUES " +
    "('EG','مصر','Egypt','EGP','+20',1,1,?,?)").run(now, now);
  const schema = JSON.stringify({ fields: [
    { key: 'condition', type: 'select', filterable: true,
      options_detail: [{ key: 'new', label: 'جديد', label_ar: 'جديد' }] },
  ] });
  db.prepare('INSERT INTO categories (id,country_code,parent_id,slug,' +
    'name_ar,attrs_schema_json,created_at,updated_at) ' +
    'VALUES (?,?,NULL,?,?,?,?,?)')
    .run('cat-eg-cars', 'EG', 'cars', 'سيارات', schema, now, now);
  db.prepare('INSERT INTO taxonomy_options (id,country_code,set_key,' +
    'category_key,subcategory_key,field_key,kind,parent_value,' +
    'value_key,label_ar,label_en,sort_order,is_active,created_at,' +
    'updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)')
    .run('opt-1', '*', 'cars.condition', 'cars', '', 'condition',
      'select', '', 'new', 'جديد', 'New', 1, 1, now, now);
  const log = [];
  const shim = {
    prepare(sql) {
      const stmt = db.prepare(sql);
      const wrap = (values) => ({
        bind: (...more) => wrap([...values, ...more]),
        async all() {
          const results = stmt.all(
            ...values.map((v) => v ?? null)).map((r) => ({ ...r }));
          log.push(sql);
          return { results };
        },
        async first() {
          const row = stmt.get(...values.map((v) => v ?? null));
          log.push(sql);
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
  return { env: { DB: shim, DEFAULT_COUNTRY: 'EG' }, log };
}

const count = (log, needle) =>
  log.filter((sql) => sql.includes(needle)).length;

test('full categories: taxonomy_options scanned once per country, ' +
  'lang variants share the isolate cache', async () => {
  const { env, log } = makeEnv();
  for (const lang of ['ar', 'en', 'fr']) {
    const res = await handleRequest(new Request(
      `https://api.invalid/api/meta/categories?country_code=EG&lang=${lang}`),
    env);
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.options_source, 'db');
  }
  assert.equal(count(log, 'FROM taxonomy_options'), 1);
});

test('health/ready: sqlite_master probe cached across calls', async () => {
  const { env, log } = makeEnv();
  for (let i = 0; i < 3; i += 1) {
    const res = await handleRequest(
      new Request('https://api.invalid/api/health/ready'), env);
    assert.equal(res.status, 200);
  }
  assert.equal(count(log, 'sqlite_master'), 1);
});

test('mobile auction rides the DO socket, 4s poll is fallback only', () => {
  const read = (rel) => readFileSync(
    new URL(`../../${rel}`, import.meta.url), 'utf8');
  const hook = read('mobile/src/useAuctionLive.js');
  assert.match(hook, /scope: "auction", listing_id: id/);
  assert.match(hook, /\/api\/ws\/auctions\//);
  for (const rel of ['mobile/src/components/AuctionPanelMobile.js',
    'mobile/src/screens/AuctionsScreen.js']) {
    const src = read(rel);
    assert.match(src, /useAuctionLive/);
    // Poll cadence lives in bidGuard.auctionPollMs (connected 30s,
    // socket-down fallback by time-to-end); panels must route
    // through it instead of a hard-coded interval.
    assert.match(src, /auctionPollMs\(live\.connected,/);
  }
  const guard = read('mobile/src/bidGuard.js');
  assert.match(guard, /export function auctionPollMs\(connected,/);
  assert.match(guard, /if \(connected\) return 30000;/);
});
