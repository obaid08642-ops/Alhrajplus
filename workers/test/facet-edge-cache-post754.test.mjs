// Post-754 audit: cold-isolate facet tier. The in-isolate facet
// cache dies with the isolate, so the first credentialed browse per
// key in a fresh isolate paid the aggregate scan synchronously.
// The public variant (viewer without hidden/blocked rows) now also
// rides caches.default; viewer-scoped variants never enter the
// shared cache, and a malformed entry is ignored, never served.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { handleRequest, resetSemiStaticCache } from '../src/index.ts';
import { normalizeArabic } from '../src/logic.mjs';
import { signSessionJwt, sha256Hex } from '../src/auth.mjs';

const KEY = 'test-signing-key-facet-edge-post754';
let currentDb = null;
let facetScans = 0;

function d1Shim(db) {
  return {
    prepare(sql) {
      if (sql.includes('GROUP BY l.category_id')) facetScans += 1;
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
  currentDb = db;
  db.exec('PRAGMA foreign_keys = ON');
  const migDir = new URL('../migrations/', import.meta.url);
  for (const file of readdirSync(migDir)
    .filter((f) => f.endsWith('.sql')).sort()) {
    db.exec(readFileSync(
      new URL(`../migrations/${file}`, import.meta.url), 'utf8'));
  }
  const now = Date.now();
  const ins = (sql, ...v) => db.prepare(sql).run(...v);
  ins("INSERT OR IGNORE INTO countries VALUES "
    + "('EG','مصر','Egypt','EGP','+20',1,1,?,?)", now, now);
  ins('INSERT INTO categories (id,country_code,parent_id,slug,'
    + 'name_ar,created_at,updated_at) VALUES (?,?,?,?,?,?,?)',
  'cat-eg-cars', 'EG', null, 'cars', 'سيارات', now, now);
  ins('INSERT INTO locations (id,country_code,parent_id,level,slug,'
    + 'name_ar,name_en,created_at,updated_at) '
    + 'VALUES (?,?,?,?,?,?,?,?,?)',
  'city-cairo', 'EG', null, 'adm2', 'cairo', 'القاهرة', 'Cairo',
  now, now);
  for (const id of ['seller-eg', 'buyer-eg', 'buyer2-eg']) {
    ins('INSERT INTO users (id,country_code,display_name,role,status,'
      + 'created_at,updated_at) VALUES (?,?,?,?,?,?,?)',
    id, 'EG', id, 'user', 'active', now, now);
  }
  for (const id of ['eg-1', 'eg-2']) {
    ins('INSERT INTO listings (id,country_code,seller_id,category_id,'
      + 'city_id,slug,title,description,title_norm,desc_norm,'
      + 'price_minor,currency_code,price_type,condition,status,'
      + 'attrs_json,sort_at,published_at,expires_at,created_at,'
      + 'updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
    id, 'EG', 'seller-eg', 'cat-eg-cars', 'city-cairo', id,
    'هيونداي النترا 2020', 'وصف تفصيلي للحالة والمواصفات',
    normalizeArabic('هيونداي النترا 2020'), normalizeArabic('وصف'),
    50000000, 'EGP', 'fixed', 'used', 'active', '{}',
    now - 1000, now - 1000, now + 86400000, now - 1000, now - 1000);
  }
  return db;
}
const envWith = (db) => ({
  DB: d1Shim(db), SESSION_SIGNING_KEY: KEY, DEFAULT_COUNTRY: 'EG',
});
async function authHeaders(sub) {
  const sid = crypto.randomUUID();
  const now = Date.now();
  const tok = await signSessionJwt(
    { sub, country: 'EG', role: 'user', sid }, KEY, { nowMs: now });
  currentDb.prepare(
    'INSERT INTO sessions (id,user_id,token_hash,refresh_hash,'
    + 'created_at,last_used_at,expires_at) VALUES (?,?,?,?,?,?,?)',
  ).run(sid, sub, await sha256Hex(tok),
    await sha256Hex(tok + ':refresh'), now, now, now + 86400000);
  return { authorization: `Bearer ${tok}` };
}
const get = (env, path, headers = {}) => handleRequest(
  new Request(`https://api.invalid${path}`, { headers }), env);

function installEdgeCache() {
  const store = new Map();
  const previous = globalThis.caches;
  globalThis.caches = {
    default: {
      async match(request) {
        const hit = store.get(request.url);
        return hit ? hit.clone() : undefined;
      },
      async put(request, response) {
        store.set(request.url, response.clone());
      },
    },
  };
  return { store, restore: () => { globalThis.caches = previous; } };
}

test('cold isolate serves public facets from edge tier, no scan',
  async () => {
    resetSemiStaticCache();
    const edge = installEdgeCache();
    try {
      const db = makeDb();
      facetScans = 0;
      const headers = await authHeaders('buyer-eg');
      let res = await get(envWith(db),
        '/api/listings?country_code=EG&facets=1', headers);
      assert.equal(res.status, 200, await res.clone().text());
      let body = await res.json();
      assert.equal(body.facets.price.total, 2);
      assert.equal(facetScans, 1, 'first browse computes facets');
      await new Promise((r) => setTimeout(r, 25));
      assert.equal(edge.store.size, 1,
        'public variant written to the shared edge tier');
      const [edgeUrl] = [...edge.store.keys()];
      assert.ok(edgeUrl.includes('/__facet-cache/v1/'),
        'edge key is the hashed never-routed path');
      assert.ok(!edgeUrl.includes('buyer'),
        'no viewer identity in the edge key');

      // Cold isolate: a fresh DB binding object has an empty
      // in-isolate facet map (WeakMap key), same underlying data.
      res = await get(envWith(db),
        '/api/listings?country_code=EG&facets=1', headers);
      assert.equal(res.status, 200);
      body = await res.json();
      assert.equal(body.facets.price.total, 2);
      assert.equal(facetScans, 1,
        'cold isolate served facets from edge tier, no new scan');
    } finally { edge.restore(); }
  });

test('viewer-scoped facets never read or write the shared tier',
  async () => {
    resetSemiStaticCache();
    const edge = installEdgeCache();
    try {
      const db = makeDb();
      const now = Date.now();
      db.prepare('INSERT INTO hidden_listings '
        + '(user_id,listing_id,country_code,created_at) '
        + 'VALUES (?,?,?,?)').run('buyer2-eg', 'eg-2', 'EG', now);
      facetScans = 0;
      // Public variant first, so the edge tier holds total=2.
      const pub = await authHeaders('buyer-eg');
      let res = await get(envWith(db),
        '/api/listings?country_code=EG&facets=1', pub);
      assert.equal((await res.json()).facets.price.total, 2);
      await new Promise((r) => setTimeout(r, 25));
      assert.equal(edge.store.size, 1);
      const scansAfterPublic = facetScans;

      // Cold isolate + viewer with a hidden listing: must compute
      // its own facets (total excludes the hidden listing), not
      // read the public edge entry, and not write a scoped entry.
      const scoped = await authHeaders('buyer2-eg');
      res = await get(envWith(db),
        '/api/listings?country_code=EG&facets=1', scoped);
      assert.equal(res.status, 200);
      const body = await res.json();
      assert.equal(body.facets.price.total, 1,
        'scoped facets exclude the hidden listing');
      assert.ok(facetScans > scansAfterPublic,
        'scoped variant computed, not served from edge tier');
      await new Promise((r) => setTimeout(r, 25));
      assert.equal(edge.store.size, 1,
        'scoped variant wrote nothing to the shared tier');
    } finally { edge.restore(); }
  });

test('malformed edge entry is ignored, facets recomputed',
  async () => {
    resetSemiStaticCache();
    const edge = installEdgeCache();
    try {
      const db = makeDb();
      facetScans = 0;
      const headers = await authHeaders('buyer-eg');
      let res = await get(envWith(db),
        '/api/listings?country_code=EG&facets=1', headers);
      assert.equal((await res.json()).facets.price.total, 2);
      await new Promise((r) => setTimeout(r, 25));
      assert.equal(edge.store.size, 1);
      // Poison the entry: fresh timestamp, garbage payload.
      const [edgeUrl] = [...edge.store.keys()];
      edge.store.set(edgeUrl, new Response(JSON.stringify({
        storedAt: Date.now(), facets: { categories: 'nope' },
      }), { headers: { 'content-type': 'application/json' } }));
      const scansBefore = facetScans;
      res = await get(envWith(db),
        '/api/listings?country_code=EG&facets=1', headers);
      assert.equal(res.status, 200);
      assert.equal((await res.json()).facets.price.total, 2,
        'real facets served, poisoned entry never served');
      assert.ok(facetScans > scansBefore,
        'poisoned entry fell through to computation');
    } finally { edge.restore(); }
  });
