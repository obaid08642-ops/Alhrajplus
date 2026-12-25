// Matrix parity 2026-12-25: GET /api/_metrics 21 keys +
// GET /api/admin/analytics/overview 10 keys (phase5-admin.ts).
// Backend: _metrics_endpoint/_METRICS + admin_analytics_overview.
// Workers-native keys kept alongside; values from real D1 tables
// (analytics_events, phase5_visitor_events, sessions,
// listing_counter_events, auth_rate_events) + in-isolate counters.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { handlePhase5AdminRoute } from '../src/phase5-admin.ts';
import { signSessionJwt, sha256Hex } from '../src/auth.mjs';

const KEY = 'test-signing-key-matrix-admin-metrics-analytics';
const DAY = 86_400_000;
let currentDb = null;

function d1Shim(db) {
  return {
    prepare(sql) {
      const stmt = db.prepare(sql);
      const wrap = (values) => ({
        bind: (...more) => wrap([...values, ...more]),
        async all() { return { results: stmt.all(...values.map((v) => v ?? null)).map((r) => ({ ...r })) }; },
        async first() { const row = stmt.get(...values.map((v) => v ?? null)); return row ? { ...row } : null; },
        async run() { const info = stmt.run(...values.map((v) => v ?? null)); return { meta: { changes: Number(info.changes) } }; },
      });
      return wrap([]);
    },
    async batch(stmts) { const out = []; for (const s of stmts) out.push(await s.run()); return out; },
  };
}

function makeDb() {
  const db = new DatabaseSync(':memory:');
  currentDb = db;
  const files = readdirSync(new URL('../migrations/', import.meta.url))
    .filter((f) => f.endsWith('.sql')).sort();
  for (const file of files) {
    db.exec(readFileSync(new URL(`../migrations/${file}`, import.meta.url), 'utf8'));
  }
  const now = Date.now();
  const ins = (sql, ...v) => db.prepare(sql).run(...v);
  ins("INSERT OR IGNORE INTO countries VALUES ('EG','Egypt','Egypt','EGP','+20',1,1,?,?)", now, now);
  ins('INSERT INTO categories (id,country_code,slug,name_ar,created_at,updated_at) VALUES (?,?,?,?,?,?)',
    'cat-eg', 'EG', 'vehicles', 'vehicles', now, now);
  ins("INSERT INTO locations (id,country_code,parent_id,level,slug,name_ar,created_at,updated_at) VALUES (?,?,NULL,'adm1',?,?,?,?)",
    'region-EG', 'EG', 'region', 'region', now, now);
  ins("INSERT INTO locations (id,country_code,parent_id,level,slug,name_ar,created_at,updated_at) VALUES (?,?,?,'adm2',?,?,?,?)",
    'city-eg', 'EG', 'region-EG', 'capital', 'capital', now, now);
  ins('INSERT INTO users (id,country_code,display_name,email,phone_e164,role,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)',
    'admin-eg', 'EG', 'admin-eg', 'admin@eg.test', '+20100000000', 'admin', now, now);
  ins('INSERT INTO users (id,country_code,display_name,email,phone_e164,role,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)',
    'u1', 'EG', 'u1', 'u1@eg.test', '+20100000001', 'user', now, now);
  ins('INSERT INTO users (id,country_code,display_name,email,phone_e164,role,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)',
    'u2', 'EG', 'u2', 'u2@eg.test', '+20100000002', 'user', now - 10 * DAY, now);
  const listing = (id, title) => ins(
    'INSERT INTO listings (id,country_code,seller_id,category_id,city_id,slug,title,description,title_norm,desc_norm,' +
    'price_minor,currency_code,status,sort_at,created_at,updated_at) ' +
    'VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
    id, 'EG', 'u1', 'cat-eg', 'city-eg', id, title,
    'a long enough description here', 'car', 'desc', 10000, 'EGP', 'active',
    now, now, now);
  listing('l1', 'car for sale');
  listing('l2', 'phone for sale');
  // Real view/click ledger: l1 viewed 3x, l2 viewed 1x, l1 clicked 1x.
  let ce = 0;
  const counter = (listingId, kind) => {
    ins('INSERT INTO listing_counter_events (id,country_code,listing_id,kind,actor_hash,window_bucket,created_at) VALUES (?,?,?,?,?,?,?)',
      `ce${ce}`, 'EG', listingId, kind, `actor-hash-${ce}-padding`, ce, now);
    ce++;
  };
  counter('l1', 'view'); counter('l1', 'view'); counter('l1', 'view');
  counter('l2', 'view'); counter('l1', 'click');
  let ev = 0;
  const event = (name, created) => ins(
    'INSERT INTO analytics_events (id,country_code,event_name,created_at) VALUES (?,?,?,?)',
    `ev${ev++}`, 'EG', name, created);
  for (let i = 0; i < 3; i++) event('page_view', now);
  for (let i = 0; i < 2; i++) event('search', now);
  for (let i = 0; i < 2; i++) event('listing_view', now);
  event('chat_started', now);
  for (let i = 0; i < 5; i++) event('search', now - 10 * DAY);
  const visitor = (id, hash, created) => ins(
    'INSERT INTO phase5_visitor_events (id,country_code,visitor_hash,event,path,created_at) VALUES (?,?,?,?,?,?)',
    id, 'EG', hash, 'page_view', '/', created);
  visitor('v1', 'a'.repeat(32), now);
  visitor('v2', 'a'.repeat(32), now);
  visitor('v3', 'b'.repeat(32), now);
  visitor('v4', 'c'.repeat(32), now - 10 * DAY);
  ins('INSERT INTO search_events (id,country_code,q_norm,actor_hash,bucket_hour,created_at) VALUES (?,?,?,?,?,?)',
    'se1', 'EG', 'car', 'actor-hash-search-pad', 1, now);
  // Extra auth sessions: u1 active now, u2 last active 10d ago.
  ins('INSERT INTO sessions (id,user_id,token_hash,refresh_hash,created_at,last_used_at,expires_at) VALUES (?,?,?,?,?,?,?)',
    'sess-u1', 'u1', 'hash-u1', 'refresh-u1', now, now, now + DAY);
  ins('INSERT INTO sessions (id,user_id,token_hash,refresh_hash,created_at,last_used_at,expires_at) VALUES (?,?,?,?,?,?,?)',
    'sess-u2', 'u2', 'hash-u2', 'refresh-u2', now - 10 * DAY, now - 10 * DAY, now + DAY);
  // Auth rate-limit buckets: 2 live buckets, 1 stale (>1h).
  const rate = (id, kind, keyHash, created) => ins(
    'INSERT INTO auth_rate_events (id,kind,key_hash,country_code,created_at) VALUES (?,?,?,?,?)',
    id, kind, keyHash, 'EG', created);
  rate('ar1', 'login_fail', 'key-one', now);
  rate('ar2', 'login_fail', 'key-one', now);
  rate('ar3', 'forgot', 'key-two', now);
  rate('ar4', 'login_fail', 'key-three', now - 2 * 3_600_000);
  return db;
}

async function adminTok() {
  const sid = crypto.randomUUID();
  const now = Date.now();
  const tok = await signSessionJwt(
    { sub: 'admin-eg', country: 'EG', role: 'admin', sid }, KEY, { nowMs: now });
  currentDb.prepare(
    'INSERT INTO sessions (id,user_id,token_hash,refresh_hash,created_at,last_used_at,expires_at) VALUES (?,?,?,?,?,?,?)',
  ).run(sid, 'admin-eg', await sha256Hex(tok), await sha256Hex(tok + ':r'),
    now, now, now + DAY);
  return tok;
}

async function call(db, path, tok, envExtra = {}) {
  const req = new Request(`https://api.invalid${path}`, {
    headers: { authorization: `Bearer ${tok}` },
  });
  const env = {
    DB: d1Shim(db), SESSION_SIGNING_KEY: KEY, DEFAULT_COUNTRY: 'EG',
    ...envExtra,
  };
  const res = await handlePhase5AdminRoute(req, env, new URL(req.url));
  if (res === null) return { status: null, json: null };
  return { status: res.status, json: await res.json().catch(() => null) };
}

test('analytics/overview parity 10 keys + native kept, days default 7 clamp', async () => {
  const db = makeDb();
  const tok = await adminTok();
  const { status, json } = await call(db, '/api/admin/analytics/overview', tok);
  assert.equal(status, 200);
  // Backend default days=7 (native overview previously defaulted 30).
  assert.equal(json.days, 7);
  assert.ok(Math.abs(Date.parse(json.since) - (Date.now() - 7 * DAY)) < 60_000);
  assert.equal(json.events_total, 8);
  assert.equal(json.unique_visitors, 2);
  // Admin session + u1 session active in window; u2 stale.
  assert.equal(json.unique_sessions, 2);
  assert.deepEqual(json.event_counts, [
    { event: 'page_view', count: 3 },
    { event: 'listing_view', count: 2 },
    { event: 'search', count: 2 },
    { event: 'chat_started', count: 1 },
  ]);
  assert.equal(json.daily.length, 4);
  assert.ok(json.daily.every((r) =>
    r.date === new Date().toISOString().slice(0, 10)));
  assert.deepEqual(json.funnel, {
    page_view: 3, search: 2, listing_view: 2, contact_seller: 0,
    chat_started: 1, listing_created: 0, listing_published: 0,
  });
  assert.deepEqual(json.top_categories, [{ key: 'cat-eg', count: 4 }]);
  assert.deepEqual(json.top_countries, [{ key: 'EG', count: 8 }]);
  assert.deepEqual(json.top_listings, [
    { id: 'l1', views: 3, title: 'car for sale', category: 'cat-eg' },
    { id: 'l2', views: 1, title: 'phone for sale', category: 'cat-eg' },
  ]);
  // Native keys unchanged.
  assert.equal(json.country, 'EG');
  assert.equal(json.new_users, 2);
  assert.equal(json.new_listings, 2);
  assert.equal(json.searches, 1);
  assert.equal(json.listing_views, 4);
  assert.equal(json.listing_clicks, 1);
  assert.ok(Array.isArray(json.daily_listings));
  // Backend clamp 1..90; invalid rejected.
  const clamped = await call(db, '/api/admin/analytics/overview?days=500', tok);
  assert.equal(clamped.json.days, 90);
  assert.equal(clamped.json.events_total, 13);
  const floored = await call(db, '/api/admin/analytics/overview?days=0', tok);
  assert.equal(floored.json.days, 1);
  const invalid = await call(db, '/api/admin/analytics/overview?days=abc', tok);
  assert.equal(invalid.status, 400);
});

test('_metrics parity 21 keys + native kept, real isolate counters', async () => {
  const db = makeDb();
  const tok = await adminTok();
  // Serve real requests through the dispatcher first so the counters
  // have something true to report (incl. an ID-bearing path).
  await call(db, '/api/admin/analytics/overview', tok);
  await call(db, '/api/admin/users/abcdef0123456789abcdef01', tok);
  const { status, json } = await call(db, '/api/_metrics', tok, {
    GIT_SHA: 'abc123def4567890', SLOW_REQUEST_MS: '10',
  });
  assert.equal(status, 200);
  for (const key of [
    'version', 'started_at', 'in_flight', 'status_classes', 'methods',
    'latency_histogram_ms', 'uptime_s', 'memory_mb', 'requests_total',
    'requests_per_min', 'errors_total', 'slow_total',
    'slow_total_gt_500ms', 'slow_threshold_ms', 'error_rate', 'avg_ms',
    'latency_ms', 'cache', 'rate_limit', 'top_paths', 'security_indexes',
  ]) assert.ok(key in json, `missing ${key}`);
  assert.equal(json.version, 'abc123def456');
  assert.match(json.started_at, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
  assert.equal(json.in_flight, 1);
  assert.ok(json.requests_total >= 2);
  assert.ok(json.methods.GET >= 2);
  assert.ok(json.status_classes['2xx'] >= 1);
  const histSum = Object.values(json.latency_histogram_ms)
    .reduce((a, b) => a + b, 0);
  assert.equal(histSum, json.requests_total);
  assert.equal(json.latency_ms.samples,
    Math.min(json.requests_total, 500));
  assert.ok(json.uptime_s >= 0);
  assert.equal(json.memory_mb, 0);
  assert.ok(json.requests_per_min >= 0);
  assert.equal(json.errors_total, 0);
  assert.equal(json.error_rate, 0);
  assert.equal(json.slow_total_gt_500ms, json.slow_total);
  // SLOW_REQUEST_MS floor is 50 (backend rule).
  assert.equal(json.slow_threshold_ms, 50);
  assert.ok(json.avg_ms >= 0);
  assert.deepEqual(json.cache, {
    redis: 'off', cache_layer: 'memory', listings_entries: 0,
    hits: 0, misses: 0, hit_rate: 0, async_cache: {},
    edge_purge: { configured: false }, counters: {}, dedupe: {},
  });
  assert.deepEqual(json.rate_limit, { active_buckets: 2 });
  const overviewPath = json.top_paths
    .find((p) => p.path === '/api/admin/analytics/overview');
  assert.ok(overviewPath && overviewPath.n >= 1 && overviewPath.errs === 0);
  // ID-bearing segment collapsed, never echoed raw.
  assert.ok(json.top_paths.some((p) => p.path === '/api/admin/users/{id}'));
  assert.ok(!JSON.stringify(json.top_paths)
    .includes('abcdef0123456789abcdef01'));
  assert.equal(json.security_indexes.source, 'd1_sqlite_master');
  assert.ok(json.security_indexes.indexes > 0);
  // Native keys unchanged.
  assert.equal(json.country, 'EG');
  assert.equal(json.users, 3);
  assert.equal(json.listings_active, 2);
  assert.equal(json.audit_events_24h, 0);
  assert.equal(json.last_monitoring_at, null);
});
