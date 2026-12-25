// Matrix parity 2026-12-25: admin stats 11 keys, reports/center 11,
// reports/funnel 3, reports/listing-quality 16 (phase5-admin.ts).
// Backend: admin_stats / admin_reports_center / admin_funnel_report /
// admin_listing_quality_report. Workers-native keys kept alongside.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { handlePhase5AdminRoute } from '../src/phase5-admin.ts';
import { signSessionJwt, sha256Hex } from '../src/auth.mjs';

const KEY = 'test-signing-key-matrix-admin-stats-reports';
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
  ins('INSERT INTO users (id,country_code,display_name,email,phone_e164,role,identity_verified_at,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?)',
    'u1', 'EG', 'u1', 'u1@eg.test', '+20100000001', 'user', now, now, now);
  ins('INSERT INTO users (id,country_code,display_name,email,phone_e164,role,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)',
    'u2', 'EG', 'u2', 'u2@eg.test', '+20100000002', 'user', now - 2 * DAY, now);
  const listing = (id, status, price, views, clicks, created) => ins(
    'INSERT INTO listings (id,country_code,seller_id,category_id,city_id,slug,title,description,title_norm,desc_norm,' +
    'price_minor,currency_code,status,view_count,click_count,sort_at,created_at,updated_at) ' +
    'VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
    id, 'EG', 'u1', 'cat-eg', 'city-eg', id, 'car for sale',
    'a long enough description here', 'car', 'desc', price, 'EGP', status,
    views, clicks, created, created, created);
  listing('l1', 'active', 10000, 10, 3, now);
  listing('l2', 'active', null, 0, 1, now - 70 * DAY);
  listing('l3', 'pending_review', 5000, 5, 0, now);
  listing('l4', 'active', 0, 2, 2, now);
  const media = (id, listingId, kind) => ins(
    'INSERT INTO media_assets (id,country_code,owner_id,listing_id,kind,r2_key,mime_type,size_bytes,created_at) VALUES (?,?,?,?,?,?,?,?,?)',
    id, 'EG', 'u1', listingId, kind, `eg/media/${id}`, kind === 'video' ? 'video/mp4' : 'image/jpeg', 100, now);
  media('m1', 'l1', 'image');
  media('m2', 'l4', 'image');
  media('m3', 'l4', 'image');
  media('m4', 'l4', 'video');
  const report = (id, reporter, targetType, targetId, status) => ins(
    'INSERT INTO reports (id,country_code,reporter_id,target_type,target_id,reason,status,created_at) VALUES (?,?,?,?,?,?,?,?)',
    id, 'EG', reporter, targetType, targetId, 'spam', status, now);
  report('r1', 'u2', 'listing', 'l1', 'open');
  report('r2', 'u1', 'listing', 'l4', 'reviewing');
  report('r3', 'u2', 'question', 'q1', 'open');
  ins('INSERT INTO conversations (id,country_code,listing_id,created_at,updated_at) VALUES (?,?,?,?,?)',
    'c1', 'EG', 'l1', now, now);
  const msg = (id, seq, created) => ins(
    'INSERT INTO messages (id,conversation_id,country_code,sender_id,client_msg_id,seq,kind,body,created_at) VALUES (?,?,?,?,?,?,?,?,?)',
    id, 'c1', 'EG', 'u1', `client-${id}-x`, seq, 'text', 'hi', created);
  msg('msg1', 1, now);
  msg('msg2', 2, now);
  msg('msg3', 3, now - 2 * DAY);
  ins('INSERT INTO ads (id,country_code,title,is_active,created_at,updated_at) VALUES (?,?,?,?,?,?)',
    'ad1', 'EG', 'ad one', 1, now, now);
  ins('INSERT INTO ads (id,country_code,title,is_active,created_at,updated_at) VALUES (?,?,?,?,?,?)',
    'ad2', 'EG', 'ad two', 0, now, now);
  ins('INSERT INTO search_terms (country_code,q_norm,q,count,last_seen_at) VALUES (?,?,?,?,?)',
    'EG', 'car', 'car', 9, now);
  ins('INSERT INTO search_terms (country_code,q_norm,q,count,last_seen_at) VALUES (?,?,?,?,?)',
    'EG', 'phone', 'phone', 4, now);
  let ev = 0;
  for (const [name, n] of [['search', 4], ['listing_view', 2], ['contact_seller', 1]]) {
    for (let i = 0; i < n; i++) {
      ins('INSERT INTO analytics_events (id,country_code,event_name,created_at) VALUES (?,?,?,?)',
        `ev${ev++}`, 'EG', name, now);
    }
  }
  ins("INSERT INTO support_tickets (id,country_code,user_id,subject,status,created_at,updated_at) VALUES (?,?,?,?,?,?,?)",
    'st1', 'EG', 'u1', 'help', 'open', now, now);
  ins('INSERT INTO buy_requests (id,country_code,user_id,title,category_slug,currency_code,status,expires_at,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)',
    'br1', 'EG', 'u1', 'want a car', 'vehicles', 'EGP', 'open', now + DAY, now, now);
  ins('INSERT INTO notifications (id,user_id,country_code,kind,title_key,read_at,created_at) VALUES (?,?,?,?,?,?,?)',
    'n1', 'u1', 'EG', 'info', 'k', now, now);
  ins('INSERT INTO notifications (id,user_id,country_code,kind,title_key,read_at,created_at) VALUES (?,?,?,?,?,?,?)',
    'n2', 'u1', 'EG', 'info', 'k', null, now);
  ins('INSERT INTO audit_log (id,country_code,actor_id,action,target_type,target_id,created_at) VALUES (?,?,?,?,?,?,?)',
    'a1', 'EG', 'admin-eg', 'admin.listings.approve', 'listing', 'l1', now);
  ins('INSERT INTO audit_log (id,country_code,actor_id,action,target_type,target_id,created_at) VALUES (?,?,?,?,?,?,?)',
    'a2', 'EG', 'admin-eg', 'admin.listings.reject', 'listing', 'l3', now);
  ins("INSERT INTO listing_questions (id,listing_id,country_code,asker_id,question,status,moderation_state,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?)",
    'q1', 'l1', 'EG', 'u2', 'still available?', 'visible', 'pending', now, now);
  ins('INSERT INTO listing_offers (id,country_code,listing_id,seller_id,buyer_id,amount_minor,original_amount_minor,currency_code,expires_at,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)',
    'o1', 'EG', 'l1', 'u1', 'u2', 9000, 9000, 'EGP', now + DAY, now, now);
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
    headers: { authorization: `Bearer ${tok}` },
  });
  const env = { DB: d1Shim(db), SESSION_SIGNING_KEY: KEY, DEFAULT_COUNTRY: 'EG' };
  const res = await handlePhase5AdminRoute(req, env, new URL(req.url));
  if (res === null) return { status: null, json: null };
  return { status: res.status, json: await res.json().catch(() => null) };
}

test('admin/stats parity 11 keys + native kept', async () => {
  const db = makeDb();
  const tok = await adminTok();
  const { status, json } = await call(db, '/api/admin/stats', tok);
  assert.equal(status, 200);
  assert.equal(json.active_listings, 3);
  assert.equal(json.pending_moderation, 1);
  assert.equal(json.open_reports, 2);
  assert.equal(json.messages_24h, 2);
  assert.equal(json.new_users_24h, 2);
  assert.equal(json.ads, 1);
  assert.equal(json.total_views, 17);
  assert.equal(json.total_clicks, 6);
  assert.deepEqual(json.top_categories, [{ category: 'cat-eg', count: 3 }]);
  assert.deepEqual(json.top_keywords, [{ q: 'car', count: 9 }, { q: 'phone', count: 4 }]);
  assert.equal(json.daily_7d.length, 7);
  const today = json.daily_7d[6];
  assert.equal(today.date, new Date().toISOString().slice(0, 10));
  assert.equal(today.users, 2);
  assert.equal(today.listings, 3);
  assert.equal(today.views, 17);
  // Native keys unchanged.
  assert.equal(json.listings_active, 3);
  assert.equal(json.reports_open, 3);
  assert.equal(json.country, 'EG');
  assert.equal(typeof json.generated_at, 'number');
});

test('reports/center parity 11 keys + funnel 3 keys', async () => {
  const db = makeDb();
  const tok = await adminTok();
  const center = await call(db, '/api/admin/reports/center', tok);
  assert.equal(center.status, 200);
  const j = center.json;
  assert.equal(j.country_code, 'EG');
  assert.equal(j.days, 14);
  assert.equal(j.activity.total_events, 7);
  assert.equal(j.activity.by_event.search, 4);
  assert.equal(j.activity.daily.length, 1);
  assert.equal(j.activity.daily[0].events, 7);
  assert.deepEqual(j.messaging, {
    messages_total: 3, messages_in_period: 3, conversations_total: 1 });
  assert.deepEqual(j.support, { by_status: { open: 1 }, total: 1 });
  assert.deepEqual(j.buy_requests, { by_status: { open: 1 }, total: 1 });
  assert.deepEqual(j.notifications, { sent: 2, read: 1, read_rate: 50 });
  assert.deepEqual(j.moderation.by_status, { approved: 3, pending: 1 });
  assert.equal(j.moderation.approvals_in_period, 1);
  assert.equal(j.moderation.rejections_in_period, 1);
  assert.deepEqual(j.public_replies, {
    pending_questions: 1, pending_answers: 0, open_reports: 1 });
  assert.equal(j.reports.open, 2);
  assert.deepEqual(j.reports.by_status, { open: 2, reviewing: 1 });
  assert.deepEqual(j.reports.by_target_type, { listing: 1, question: 1 });
  assert.deepEqual(j.users, { new_in_period: 3, verified: 1 });
  // Native keys unchanged.
  assert.equal(j.total, 3);
  assert.ok(Array.isArray(j.by_status));

  const funnel = await call(db, '/api/admin/reports/funnel', tok);
  assert.equal(funnel.status, 200);
  assert.equal(funnel.json.country_code, 'EG');
  assert.equal(funnel.json.days, 30);
  const steps = Object.fromEntries(funnel.json.steps.map((s) => [s.key, s]));
  assert.equal(steps.searches.count, 4);
  assert.equal(steps.searches.pct_of_searches, 100);
  assert.equal(steps.searches.pct_of_previous, undefined);
  assert.equal(steps.listing_views.count, 2);
  assert.equal(steps.listing_views.pct_of_searches, 50);
  assert.equal(steps.listing_views.pct_of_previous, 50);
  assert.equal(steps.contact_seller.count, 1);
  assert.equal(steps.chats_started.count, 0);
  assert.equal(steps.favorites.count, 0);
  assert.equal(steps.offers.count, 1);
  // Native keys kept on funnel too; days clamp like backend.
  assert.equal(funnel.json.total, 3);
  const clamped = await call(db, '/api/admin/reports/center?days=500', tok);
  assert.equal(clamped.json.days, 90);
});

test('reports/listing-quality parity 16 keys + native kept', async () => {
  const db = makeDb();
  const tok = await adminTok();
  const { status, json } = await call(db, '/api/admin/reports/listing-quality', tok);
  assert.equal(status, 200);
  assert.equal(json.country_code, 'EG');
  assert.equal(json.active_listings, 3);
  assert.equal(json.no_images, 1);
  assert.equal(json.no_images_pct, 33.3);
  assert.equal(json.no_price, 2);
  assert.equal(json.no_price_pct, 66.7);
  assert.equal(json.never_viewed, 1);
  assert.equal(json.never_viewed_pct, 33.3);
  assert.equal(json.with_video, 1);
  assert.equal(json.with_video_pct, 33.3);
  assert.equal(json.stale_60d_low_views, 1);
  assert.equal(json.stale_pct, 33.3);
  assert.equal(json.avg_images, 1);
  assert.equal(json.avg_images_sample_size, 3);
  assert.equal(json.avg_images_sample_truncated, false);
  assert.equal(json.avg_images_scope, 'newest_1000_sample');
  // Native keys unchanged.
  assert.equal(json.active_total, 3);
  assert.equal(json.missing_photo, 1);
  assert.equal(json.missing_price, 1);
  assert.ok(Array.isArray(json.sample));
});
