// Matrix parity 2026-12-25 (watch-1612-next): 49 keys / 5 routes in
// phase5-admin.ts traced to backend/server.py (_debug_db_check,
// admin_search_report, get/update_ai_config, admin_ai_usage_report)
// and backend/ai_usage_report.py. Native keys stay alongside; values
// from real D1 tables (listings/users/categories/locations,
// search_terms, ai_usage_events, admin_controls).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { handlePhase5AdminRoute } from '../src/phase5-admin.ts';
import { signSessionJwt, sha256Hex } from '../src/auth.mjs';

const KEY = 'test-signing-key-matrix-admin-debug-search-ai';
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
  const listing = (id, status, created) => ins(
    'INSERT INTO listings (id,country_code,seller_id,category_id,city_id,slug,title,description,title_norm,desc_norm,' +
    'price_minor,currency_code,status,sort_at,created_at,updated_at) ' +
    'VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
    id, 'EG', 'u1', 'cat-eg', 'city-eg', id, `title ${id}`,
    'a long enough description here', 'car', 'desc', 10000, 'EGP', status,
    created, created, created);
  listing('l-active', 'active', now - 1000);
  listing('l-pending', 'pending_review', now);
  listing('l-rejected', 'rejected', now - 2000);
  // search_terms: car 10 (zero 2, hit 8), phone 5 (zero 5, hit 0),
  // sofa 1 (zero 0, hit 1) -> total 16, zero 7, reported 16.
  const term = (q, count, zero, hit) => ins(
    'INSERT INTO search_terms (country_code,q_norm,q,count,zero_count,hit_count,last_seen_at) VALUES (?,?,?,?,?,?,?)',
    'EG', q, q, count, zero, hit, now);
  term('car', 10, 2, 8);
  term('phone', 5, 5, 0);
  term('sofa', 1, 0, 1);
  // ai_usage_events: 3 in window (units 100+0+50), 1 stale.
  const usage = (id, provider, model, feature, units, created) => ins(
    'INSERT INTO ai_usage_events (id,country_code,provider,model,feature,units,created_at) VALUES (?,?,?,?,?,?,?)',
    id, 'EG', provider, model, feature, units, created);
  usage('a1', 'gemini', 'gemini-2', 'describe', 100, now);
  usage('a2', 'gemini', '', '', 0, now);
  usage('a3', 'openai', 'gpt-x', 'describe', 50, now - DAY);
  usage('a4', 'gemini', 'gemini-2', 'describe', 999, now - 40 * DAY);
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

async function call(db, path, tok, { method = 'GET', body = null, envExtra = {} } = {}) {
  const req = new Request(`https://api.invalid${path}`, {
    method,
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${tok}`,
    },
    ...(body !== null ? { body: JSON.stringify(body) } : {}),
  });
  const env = {
    DB: d1Shim(db), SESSION_SIGNING_KEY: KEY, DEFAULT_COUNTRY: 'EG',
    ...envExtra,
  };
  const res = await handlePhase5AdminRoute(req, env, new URL(req.url));
  if (res === null) return { status: null, json: null };
  return { status: res.status, json: await res.json().catch(() => null) };
}

test('debug/db-check parity 11 keys + native kept', async () => {
  const db = makeDb();
  const tok = await adminTok();
  const { status, json } = await call(db, '/api/debug/db-check', tok);
  assert.equal(status, 200);
  assert.equal(json.ok, true);
  assert.equal(json.mongo_url_masked, null); // no Mongo in Workers
  assert.equal(json.db_name, 'DB');
  assert.deepEqual(json.ping, { ok: 1 });
  assert.ok(json.collections.includes('listings'));
  assert.deepEqual(json.collections, json.tables); // native kept
  assert.equal(json.counts.listings, 3);
  assert.equal(json.counts.users, 2);
  assert.equal(json.counts.messages, 0);
  assert.equal(json.counts.conversations, 0);
  assert.equal('ads' in json.counts, false); // S06: no ads board
  assert.equal(json.counts.categories, 1);
  assert.equal(json.counts.cities, 1);
  assert.equal(json.counts.meta_categories, -1); // no D1 table
  assert.deepEqual(json.filters, {
    listings_total: 3, listings_active: 1,
    listings_approved: 1, listings_visible: 1,
  });
  assert.deepEqual(json.distinct_status_values,
    ['active', 'pending_review', 'rejected']);
  assert.deepEqual(json.distinct_moderation_values,
    ['approved', 'pending', 'rejected']);
  assert.equal(json.sample_listing.id, 'l-pending'); // newest
  assert.equal(json.sample_listing.moderation, 'pending');
  assert.equal(json.sample_listing.category, 'cat-eg');
  assert.equal(json.sample_listing.country_code, 'EG');
  assert.equal(typeof json.note, 'string');
  assert.equal(json.country, 'EG'); // native
});

test('reports/search parity 11 keys + native kept', async () => {
  const db = makeDb();
  const tok = await adminTok();
  const { status, json } = await call(db, '/api/admin/reports/search', tok);
  assert.equal(status, 200);
  assert.equal(json.total_searches, 16);
  assert.equal(json.distinct_terms, 3);
  assert.equal(json.sampled_terms, 3);
  assert.equal(json.sample_limit, 500);
  assert.equal(json.sample_truncated, false);
  assert.equal(json.top_terms_scope, 'top_500_by_count_sample');
  assert.equal(json.zero_terms_scope, 'top_500_by_count_sample');
  assert.equal(json.zero_result_searches, 7);
  assert.equal(json.zero_share_pct, 43.8); // 7 / (7+9)
  assert.deepEqual(json.top_terms, [
    { q: 'car', count: 10 }, { q: 'phone', count: 5 },
    { q: 'sofa', count: 1 },
  ]);
  assert.deepEqual(json.zero_terms, [
    { q: 'phone', zero_count: 5, count: 5 },
    { q: 'car', zero_count: 2, count: 10 },
  ]);
  assert.equal(json.country, 'EG'); // native
  assert.ok(Array.isArray(json.top_searches)); // native
  // keyword-evidence must not gain the search-report keys.
  const kw = await call(db, '/api/admin/reports/keyword-evidence', tok);
  assert.equal(kw.status, 200);
  assert.equal(kw.json.total_searches, undefined);
});

test('ai/config GET defaults + PUT partial merge parity 9+9 keys', async () => {
  const db = makeDb();
  const tok = await adminTok();
  let res = await call(db, '/api/admin/ai/config', tok);
  assert.equal(res.status, 200);
  assert.equal(res.json.mode, 'automatic');
  assert.equal(res.json.primary, '');
  assert.equal(res.json.rotation_enabled, true);
  assert.equal(res.json.fallback_enabled, true);
  assert.equal(res.json.max_attempts, 3);
  assert.equal(res.json.quota_threshold_pct, 90);
  assert.equal(res.json.cooldown_seconds, 60);
  assert.deepEqual(res.json.order, ['gemini']);
  assert.deepEqual(res.json.providers, {});
  assert.equal(res.json.configured, false); // native
  assert.equal(res.json.enabled, true); // native
  assert.deepEqual(res.json.provider_order, ['gemini']); // native sync

  // Env order is honoured before any stored value exists.
  res = await call(db, '/api/admin/ai/config', tok,
    { envExtra: { AI_PROVIDER_ORDER: 'openai, gemini' } });
  assert.deepEqual(res.json.order, ['openai', 'gemini']);

  res = await call(db, '/api/admin/ai/config', tok, {
    method: 'PUT',
    body: {
      mode: 'priority', primary: 'OpenAI', max_attempts: 99,
      quota_threshold_pct: 150, cooldown_seconds: -5,
      order: ['openai', 'gemini', 'openai', 'bad name!'],
      providers: {
        openai: { enabled: false, weight: 250, daily_limit: 1000,
          rpm_limit: 'junk' },
      },
    },
  });
  assert.equal(res.status, 200);
  assert.equal(res.json.mode, 'priority');
  assert.equal(res.json.primary, 'openai');
  assert.equal(res.json.max_attempts, 20); // backend clamp
  assert.equal(res.json.quota_threshold_pct, 100); // backend clamp
  assert.equal(res.json.cooldown_seconds, 0); // backend clamp
  assert.deepEqual(res.json.order, ['openai', 'gemini']);
  assert.deepEqual(res.json.provider_order, ['openai', 'gemini']);
  assert.deepEqual(res.json.providers.openai,
    { enabled: false, weight: 100, daily_limit: 1000 });

  // Partial merge: a native-only save must not reset backend fields,
  // and a provider patch merges per provider.
  res = await call(db, '/api/admin/ai/config', tok, {
    method: 'PUT',
    body: { config: { enabled: false, provider_order: ['gemini'] } },
  });
  assert.equal(res.status, 200);
  assert.equal(res.json.enabled, false);
  assert.deepEqual(res.json.order, ['gemini']);
  assert.equal(res.json.mode, 'priority'); // preserved
  assert.equal(res.json.max_attempts, 20); // preserved
  assert.deepEqual(res.json.providers.openai,
    { enabled: false, weight: 100, daily_limit: 1000 }); // preserved

  res = await call(db, '/api/admin/ai/config', tok, {
    method: 'PUT',
    body: { providers: { openai: { weight: 5 }, gemini: { enabled: true } } },
  });
  assert.deepEqual(res.json.providers.openai,
    { enabled: false, weight: 5, daily_limit: 1000 }); // merged
  assert.deepEqual(res.json.providers.gemini, { enabled: true });

  // Invalid mode coerces to automatic (backend); non-object still 400.
  res = await call(db, '/api/admin/ai/config', tok, {
    method: 'PUT', body: { mode: 'bogus' },
  });
  assert.equal(res.json.mode, 'automatic');
  res = await call(db, '/api/admin/ai/config', tok, {
    method: 'PUT', body: { config: 'evil' },
  });
  assert.equal(res.status, 400);

  // GET after writes serves the stored view.
  res = await call(db, '/api/admin/ai/config', tok);
  assert.equal(res.json.configured, true);
  assert.equal(res.json.enabled, false);
  assert.deepEqual(res.json.order, ['gemini']);
  assert.equal(res.json.value.mode, 'automatic'); // native value = view
});

test('ai/usage-report parity 9 keys + native kept, honest nulls', async () => {
  const db = makeDb();
  const tok = await adminTok();
  const { status, json } = await call(db, '/api/admin/ai/usage-report', tok);
  assert.equal(status, 200);
  assert.equal(json.days, 30); // native + backend default
  assert.ok(json.generated_at.endsWith('+00:00'));
  assert.equal(json.events_scanned, 3); // stale event excluded
  assert.equal(json.truncated, false);
  assert.equal(json.pricing_configured, false);
  assert.equal(json.prices_configured, false); // native agrees
  assert.equal(json.estimated_cost, null); // native
  assert.equal(json.totals.requests, 3);
  assert.equal(json.totals.units, 150);
  assert.equal(json.totals.success, null); // no status column in D1
  assert.equal(json.totals.total_tokens, null); // units are not tokens
  assert.equal(json.totals.cost_usd, null); // never invented
  assert.equal(json.totals.unique_requests, null);
  assert.equal(json.totals.p95_duration_ms, null);
  assert.equal(json.totals.zero_token_events, 1); // units = 0 row
  assert.equal(json.totals.malformed_events, 0);
  assert.equal(json.totals.unpriced_requests, 3);
  const ops = Object.fromEntries(json.by_operation.map((r) => [r.operation, r]));
  assert.equal(ops.describe.requests, 2);
  assert.equal(ops.describe.units, 150);
  assert.equal(ops.unknown.requests, 1); // empty feature label
  assert.equal(json.by_day.length, 2);
  assert.ok(json.by_day[0].day < json.by_day[1].day); // sorted by day
  const models = Object.fromEntries(
    json.by_model.map((r) => [r.provider_model, r]));
  assert.equal(models['gemini/gemini-2'].requests, 1);
  assert.equal(models['gemini/unknown'].requests, 1); // empty model
  assert.equal(models['openai/gpt-x'].units, 50);
  assert.deepEqual(json.error_types, []); // no error_type column
  assert.ok(Array.isArray(json.by_provider)); // native

  // Configured prices flip the flags; cost still null (no token split).
  const priced = await call(db, '/api/admin/ai/usage-report', tok, {
    envExtra: {
      AI_USAGE_PRICES_JSON: '{"gemini":{"input_per_1m":0.3,"output_per_1m":2.5}}',
    },
  });
  assert.equal(priced.json.pricing_configured, true);
  assert.equal(priced.json.prices_configured, true);
  assert.equal(priced.json.totals.cost_usd, null);
  // Junk prices do not count as configured (backend load_prices).
  const junk = await call(db, '/api/admin/ai/usage-report', tok, {
    envExtra: { AI_USAGE_PRICES_JSON: '{"gemini":"cheap"}' },
  });
  assert.equal(junk.json.pricing_configured, false);
});
