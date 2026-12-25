// Matrix parity 2026-12-25 (watch-1627-next): 35 keys / 5 routes in
// phase5-admin.ts traced to backend/server.py (admin_overview,
// admin_keyword_evidence_report, admin_listing_lifecycle,
// admin_finance_summary, admin_data_integrity) and backend/keywords.py.
// Native keys stay alongside; values from real D1 tables (listings,
// users, reports, audit_log, coins_ledger, search_terms, media_assets,
// locations, countries).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { handlePhase5AdminRoute } from '../src/phase5-admin.ts';
import { signSessionJwt, sha256Hex } from '../src/auth.mjs';

const KEY = 'test-signing-key-matrix-admin-overview-etc';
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
  ins("INSERT OR IGNORE INTO countries VALUES ('SA','Saudi','Saudi','SAR','+966',1,2,?,?)", now, now);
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
  const listing = (id, status, created, currency = 'EGP', views = 0, clicks = 0) => ins(
    'INSERT INTO listings (id,country_code,seller_id,category_id,city_id,slug,title,description,title_norm,desc_norm,' +
    'price_minor,currency_code,status,view_count,click_count,sort_at,created_at,updated_at) ' +
    'VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
    id, 'EG', 'u1', 'cat-eg', 'city-eg', id, `title ${id}`,
    'a long enough description here', 'car', 'desc', 10000, currency, status,
    views, clicks, created, created, created);
  listing('l-active', 'active', now - 1000, 'EGP', 30, 4);
  listing('l-pending', 'pending_review', now);
  listing('l-old', 'active', now - 40 * DAY, 'SAR', 5, 1); // currency mismatch
  listing('l-rejected', 'rejected', now - 2000);
  ins("INSERT INTO media_assets (id,country_code,owner_id,listing_id,kind,r2_key,mime_type,size_bytes,sort_order,created_at) VALUES (?,?,?,?,?,?,?,?,?,?)",
    'm-img', 'EG', 'u1', 'l-old', 'image', 'eg/media/l-old.jpg', 'image/jpeg', 100, 0, now);
  ins("INSERT INTO media_assets (id,country_code,owner_id,listing_id,kind,r2_key,mime_type,size_bytes,sort_order,created_at) VALUES (?,?,?,?,?,?,?,?,?,?)",
    'm-vid', 'EG', 'u1', 'l-old', 'video', 'eg/media/l-old.mp4', 'video/mp4', 100, 0, now);
  ins("INSERT INTO reports (id,country_code,reporter_id,target_type,target_id,reason,status,created_at) VALUES (?,?,?,?,?,?,?,?)",
    'r1', 'EG', 'u1', 'listing', 'l-active', 'spam', 'open', now);
  ins("INSERT INTO reports (id,country_code,reporter_id,target_type,target_id,reason,status,created_at) VALUES (?,?,?,?,?,?,?,?)",
    'r2', 'EG', 'admin-eg', 'user', 'u1', 'scam', 'open', now - 1000);
  ins("INSERT INTO audit_log (id,country_code,actor_id,actor_kind,action,target_type,target_id,details_json,created_at) VALUES (?,?,?,?,?,?,?,?,?)",
    'a1', 'EG', 'admin-eg', 'admin', 'admin.listings.approve', 'listing', 'l-active',
    JSON.stringify({ reason: 'ok' }), now);
  const coin = (id, delta, reason, created) => ins(
    'INSERT INTO coins_ledger (id,user_id,country_code,delta,balance_after,reason,idempotency_key,created_at) VALUES (?,?,?,?,?,?,?,?)',
    id, 'u1', 'EG', delta, Math.max(delta, 0), reason, `k-${id}`, created);
  coin('c1', 50, 'welcome_bonus', now);
  coin('c2', -20, 'boost_spend', now);
  coin('c3', 999, 'daily_login', now - 30 * DAY); // outside 7d
  const term = (q, count, zero, hit) => ins(
    'INSERT INTO search_terms (country_code,q_norm,q,count,zero_count,hit_count,last_seen_at) VALUES (?,?,?,?,?,?,?)',
    'EG', q, q, count, zero, hit, now);
  term('car', 10, 2, 8);
  term('phone', 5, 5, 0);
  term('call 01001234567', 20, 0, 20); // PII-shaped: dropped from evidence
  ins("INSERT INTO conversations (id,country_code,listing_id,kind,created_at,updated_at) VALUES (?,?,?,'direct',?,?)",
    'conv1', 'EG', 'l-active', now, now);
  ins('INSERT INTO messages (id,conversation_id,country_code,sender_id,client_msg_id,seq,body,created_at) VALUES (?,?,?,?,?,?,?,?)',
    'msg1', 'conv1', 'EG', 'u1', 'client-msg-1', 1, 'hi', now);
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

async function call(db, path, tok) {
  const req = new Request(`https://api.invalid${path}`, {
    method: 'GET',
    headers: { authorization: `Bearer ${tok}` },
  });
  const env = { DB: d1Shim(db), SESSION_SIGNING_KEY: KEY, DEFAULT_COUNTRY: 'EG' };
  const res = await handlePhase5AdminRoute(req, env, new URL(req.url));
  if (res === null) return { status: null, json: null };
  return { status: res.status, json: await res.json().catch(() => null) };
}

test('overview parity 7 keys + native kept', async () => {
  const db = makeDb();
  const tok = await adminTok();
  const { status, json } = await call(db, '/api/admin/overview', tok);
  assert.equal(status, 200);
  assert.equal(json.country, 'EG'); // native
  assert.equal(json.users, 2); // native
  assert.deepEqual(json.kpis, {
    users: 2, new_users_24h: 2, active_listings: 2,
    pending_moderation: 1, open_reports: 2, messages_24h: 1,
    total_views: 35, total_clicks: 5,
    coins_issued_7d: 50, coins_spent_7d: 20,
  });
  assert.equal(json.daily_7d.length, 7);
  assert.equal(json.daily_7d[6].users, 2);
  assert.deepEqual(json.top_categories, [{ category: 'cat-eg', count: 2 }]);
  assert.equal(json.top_keywords[0].q, 'call 01001234567'); // stats parity
  assert.equal(json.queues.pending_listings.length, 1);
  assert.equal(json.queues.pending_listings[0].id, 'l-pending');
  assert.equal(json.queues.pending_listings[0].user_id, 'u1');
  assert.equal(json.queues.open_reports.length, 2);
  assert.equal(json.queues.open_reports[0].listing_id, 'l-active');
  assert.equal(json.queues.open_reports[0].reported_user_id, null);
  assert.equal(json.queues.open_reports[1].reported_user_id, 'u1');
  assert.equal(json.recent_actions.length, 1);
  assert.equal(json.recent_actions[0].admin_id, 'admin-eg');
  assert.equal(json.recent_actions[0].ip, null);
  assert.deepEqual(json.recent_actions[0].meta, { reason: 'ok' });
  assert.ok(json.security_indexes.attempted > 0);
  assert.equal(json.security_indexes.ok, json.security_indexes.attempted);
  assert.equal(json.security_indexes.failed, 0);
  assert.ok(json.security_indexes.collections > 0);
  assert.deepEqual(json.security_indexes.failures, []);
});

test('keyword-evidence parity 7 keys + native kept, PII dropped', async () => {
  const db = makeDb();
  const tok = await adminTok();
  const { status, json } = await call(db, '/api/admin/reports/keyword-evidence', tok);
  assert.equal(status, 200);
  assert.ok(Array.isArray(json.banned_word_hits)); // native
  assert.equal(json.evidence_class, 'internal-search');
  assert.equal(json.country_code, 'EG');
  assert.equal(json.limit, 100);
  assert.equal(json.sample_truncated, false);
  assert.equal(json.distinct_terms_scope, 'returned_page');
  assert.equal(json.distinct_terms, 2); // PII term dropped
  assert.equal(json.terms.length, 2);
  assert.equal(json.terms[0].keyword_ar, 'car');
  assert.equal(json.terms[0].count, 10);
  assert.equal(json.terms[0].zero_count, 2);
  assert.equal(json.terms[0].hit_count, 8);
  assert.equal(json.terms[0].evidence_source, 'search_terms:count=10');
  assert.equal(json.terms[0].needs_mapping, true);
  assert.equal(json.terms[0].target_page, null);
  assert.equal(json.terms[0].country, 'EG');
  const badLimit = await call(db, '/api/admin/reports/keyword-evidence?limit=0', tok);
  assert.equal(badLimit.status, 400);
  const min = await call(db, '/api/admin/reports/keyword-evidence?min_count=6', tok);
  assert.equal(min.json.distinct_terms, 1);
});

test('listings/lifecycle parity 7 keys + native kept', async () => {
  const db = makeDb();
  const tok = await adminTok();
  const { status, json } = await call(db, '/api/admin/listings/lifecycle', tok);
  assert.equal(status, 200);
  assert.ok(Array.isArray(json.by_status)); // native
  assert.equal(json.total, 4);
  assert.equal(json.age_days, 0);
  assert.equal(json.status, '');
  assert.equal(json.country_code, 'EG');
  assert.equal(json.limit, 200);
  assert.equal(json.skip, 0);
  assert.equal(json.items[0].id, 'l-old'); // oldest first
  assert.deepEqual(json.items[0].images, ['eg/media/l-old.jpg']);
  assert.deepEqual(json.items[0].videos, ['eg/media/l-old.mp4']);
  assert.equal(json.items[0].user_id, 'u1');
  assert.equal(json.items[0].moderation, 'approved');
  const aged = await call(db, '/api/admin/listings/lifecycle?age_days=30&status=active', tok);
  assert.equal(aged.json.total, 1);
  assert.equal(aged.json.items[0].id, 'l-old');
  const ended = await call(db, '/api/admin/listings/lifecycle?status=ended', tok);
  assert.equal(ended.json.status, 'ended');
  assert.equal(ended.json.total, 0);
  const badStatus = await call(db, '/api/admin/listings/lifecycle?status=nope', tok);
  assert.equal(badStatus.status, 400);
  const page = await call(db, '/api/admin/listings/lifecycle?limit=2&skip=2', tok);
  assert.equal(page.json.items.length, 2);
  assert.equal(page.json.total, 4);
});

test('finance/summary parity 7 keys + native kept, structural zeros', async () => {
  const db = makeDb();
  const tok = await adminTok();
  const { status, json } = await call(db, '/api/admin/finance/summary', tok);
  assert.equal(status, 200);
  assert.equal(json.currency, 'coins'); // native kept, not SAR
  assert.equal(json.money, null); // native
  assert.equal(json.coins_outstanding, 1029);
  assert.equal(json.total_commission, 0);
  assert.equal(json.this_month_count, 0);
  assert.equal(json.paid_listings_total, 0);
  assert.equal(json.total_wallets, 0);
  assert.equal(json.pending_withdrawals, 0);
  assert.equal(json.total_listings, 4);
  assert.equal(json.money_holding, false);
});

test('data-integrity parity 7 keys + native kept', async () => {
  const db = makeDb();
  const tok = await adminTok();
  const { status, json } = await call(db, '/api/admin/data-integrity', tok);
  assert.equal(status, 200);
  assert.ok(json.findings); // native
  assert.equal(json.listings_without_country, 0);
  assert.equal(json.users_without_country, 0);
  assert.equal(json.scanned_listings, 4);
  assert.equal(json.issues_total, 1); // l-old SAR in EG
  assert.deepEqual(json.summary, {
    country_code_missing: 0, country_code_unsupported: 0,
    city_country_mismatch: 0, city_not_in_reference: 0,
    currency_country_mismatch: 1,
  });
  assert.equal(json.sample_issues.length, 1);
  assert.equal(json.sample_issues[0].id, 'l-old');
  assert.deepEqual(json.sample_issues[0].issue_types, ['currency_country_mismatch']);
  assert.equal(json.sample_issues[0].expected_currency_code, 'EGP');
  assert.equal(json.sample_issues[0].user_id, 'u1');
  assert.equal(json.truncated, false);
  const limited = await call(db, '/api/admin/data-integrity?limit=2', tok);
  assert.equal(limited.json.scanned_listings, 2);
  assert.equal(limited.json.truncated, true);
  const badLimit = await call(db, '/api/admin/data-integrity?limit=0', tok);
  assert.equal(badLimit.status, 400);
});
