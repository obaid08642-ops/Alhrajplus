// Usage audit 2027-01-02: full meta/categories body (3.4-3.55M
// chars with the real seed) exceeded the 2MiB semi-static cap, so
// it was never stored in memory/KV and every request re-ran the
// taxonomy_options query. Fixes proven here: raised bounded cap
// (second request is a HIT with zero extra D1), category=/parent_id
// scoped option reads, cache-key separation for the new param,
// and per-isolate sqlite_master probe caching. Real SQLite, all
// real migrations (0080 seeds the real taxonomy_options).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { handleRequest, resetSemiStaticCache } from '../src/index.ts';
import { TAXONOMY_SCOPE } from '../src/taxonomy-scope.mjs';
import { normalizeCacheKey, semiStaticCacheKey }
  from '../src/public-cache.mjs';

function makeEnv() {
  const db = new DatabaseSync(':memory:');
  for (const file of readdirSync(new URL('../migrations/', import.meta.url))
    .filter((f) => f.endsWith('.sql')).sort()) {
    db.exec(readFileSync(new URL(`../migrations/${file}`, import.meta.url),
      'utf8'));
  }
  const now = Date.now();
  const ins = (sql, ...v) => db.prepare(sql).run(...v);
  ins("INSERT OR IGNORE INTO countries VALUES " +
    "('EG','مصر','Egypt','EGP','+20',1,1,?,?)", now, now);
  ins("INSERT OR IGNORE INTO countries VALUES " +
    "('SA','السعودية','Saudi','SAR','+966',1,2,?,?)", now, now);
  const cat = (id, cc, parent, slug) => ins(
    'INSERT INTO categories (id,country_code,parent_id,slug,name_ar,' +
    'name_en,sort_order,is_active,attrs_schema_json,created_at,' +
    'updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)',
    id, cc, parent, slug, slug, slug, 1, 1,
    JSON.stringify({ fields: [
      { key: 'year', type: 'year' },
      { key: 'condition', type: 'select' },
      { key: 'compatible_year_from', type: 'year' },
      { key: 'compatible_year_to', type: 'year' },
    ] }), now, now);
  // Real taxonomy shape: every root + its real subcategories.
  // Each node re-enriches the root's option sets, which is how
  // the real 222-node tree reaches >3.4M chars.
  for (const [root, def] of Object.entries(TAXONOMY_SCOPE)) {
    cat(`eg-${root}`, 'EG', null, root);
    for (const sub of def.subcategories ?? []) {
      cat(`eg-${root}-${sub}`, 'EG', `eg-${root}`, sub);
    }
  }
  cat('sa-cars', 'SA', null, 'cars');

  const log = [];
  const shim = {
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
  const kvStore = new Map();
  const kv = {
    puts: 0,
    async get(k) { return kvStore.get(k) ?? null; },
    async put(k, v) { kv.puts += 1; kvStore.set(k, v); },
    async delete(k) { kvStore.delete(k); },
    async list({ prefix } = {}) {
      return { keys: [...kvStore.keys()]
        .filter((k) => !prefix || k.startsWith(prefix))
        .map((name) => ({ name })) };
    },
  };
  const env = { DB: shim, DB_EG: shim, DB_SA: shim, CACHE: kv,
    ENVIRONMENT: 'staging', DEFAULT_COUNTRY: 'EG' };
  return { env, log, kv, db };
}
const ctx = () => {
  const jobs = [];
  return { jobs, waitUntil: (p) => jobs.push(Promise.resolve(p)) };
};
const get = (env, path) => handleRequest(
  new Request(`https://api.shaary.net${path}`,
    { headers: { 'cf-connecting-ip': '1.2.3.4' } }), env, ctx());
const taxonomyQueries = (log) =>
  log.filter((s) => s.includes('FROM taxonomy_options')).length;

test('full categories >2MiB now caches: 2nd request HIT, no new D1', async () => {
  const { env, log, kv } = makeEnv();
  resetSemiStaticCache();
  const r1 = await get(env, '/api/meta/categories?country_code=EG&lang=ar');
  const body1 = await r1.text();
  assert.equal(r1.status, 200);
  assert.ok(body1.length > 2 * 1024 * 1024,
    `fixture must exceed old cap, got ${body1.length}`);
  assert.equal(taxonomyQueries(log), 1);
  const queriesAfterFirst = log.length;
  const r2 = await get(env, '/api/meta/categories?country_code=EG&lang=ar');
  assert.equal(r2.headers.get('x-cache'), 'HIT');
  assert.equal(await r2.text(), body1);
  assert.equal(log.length, queriesAfterFirst, 'HIT must not touch D1');
  assert.ok(kv.puts >= 1, 'full body must reach KV for cold isolates');
});

test('category= scopes tree + option read; junk/foreign 400', async () => {
  const { env, log } = makeEnv();
  resetSemiStaticCache();
  const r = await get(env,
    '/api/meta/categories?country_code=EG&lang=ar&category=cars');
  assert.equal(r.status, 200);
  const payload = await r.json();
  assert.equal(payload.category, 'cars');
  assert.equal(payload.items.length, 1);
  assert.equal(payload.items[0].slug, 'cars');
  assert.equal(payload.options_source, 'db');
  const scoped = log.filter((s) => s.includes('FROM taxonomy_options'));
  assert.equal(scoped.length, 1);
  assert.ok(scoped[0].includes('set_key >= ?'),
    'option read must be prefix-scoped to the root');
  // Enriched options still present from the same DB source.
  const fields = payload.items[0].fields;
  assert.ok(fields.some((f) => f.options_source === 'db'
    && Array.isArray(f.options_detail) && f.options_detail.length));

  for (const bad of ['category=nope', 'category=..%2Fetc',
    'category=CARS', 'category=']) {
    const res = await get(env,
      `/api/meta/categories?country_code=EG&${bad}`);
    assert.equal(res.status, 400, bad);
  }
  // Country isolation: electronics exists in EG only in this fixture.
  const foreign = await get(env,
    '/api/meta/categories?country_code=SA&category=electronics');
  assert.equal(foreign.status, 400);
});

test('parent_id scopes the option read too', async () => {
  const { env, log } = makeEnv();
  resetSemiStaticCache();
  const r = await get(env,
    '/api/meta/categories?country_code=EG&parent_id=eg-cars');
  assert.equal(r.status, 200);
  const payload = await r.json();
  assert.equal(payload.items.length,
    TAXONOMY_SCOPE.cars.subcategories.length);
  const scoped = log.filter((s) => s.includes('FROM taxonomy_options'));
  assert.equal(scoped.length, 1);
  assert.ok(scoped[0].includes('set_key >= ?'));
  const mismatch = await get(env, '/api/meta/categories?country_code=EG' +
    '&parent_id=eg-cars&category=electronics');
  assert.equal(mismatch.status, 400);
});

test('cache key separates category variant from full tree', () => {
  const full = semiStaticCacheKey('/api/meta/categories',
    normalizeCacheKey(
      'https://api.shaary.net/api/meta/categories?country_code=EG', null));
  const scoped = semiStaticCacheKey('/api/meta/categories',
    normalizeCacheKey('https://api.shaary.net/api/meta/categories' +
      '?country_code=EG&category=cars', null));
  assert.ok(full && scoped && full !== scoped);
  assert.ok(scoped.includes('category=cars'));
});

test('sqlite_master probes cached per isolate', async () => {
  const { env, log } = makeEnv();
  for (let i = 0; i < 3; i += 1) {
    const r = await get(env, '/api/health/ready');
    assert.equal(r.status, 200);
    await r.text();
  }
  const probes = log.filter((s) => s.includes('sqlite_master'));
  assert.equal(probes.length, 1,
    `expected 1 schema probe, got ${probes.length}`);
});
