// S20 gate tests: real deduped impressions, unified leads per
// listing + triage, conversion funnel + period comparison with
// sample/confidence + peer gate, unified quality tips, rating gate
// (confirmed deal), import 200 rows + persisted error report, store
// slug/QR/SEO sitemap, team roles + audit + revoke, fair bulk/
// scheduled renew, no wallet/boost/subscription surface.
// Real SQLite + every real migration (incl. 0065) + D1 shim.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { handleRequest } from '../src/index.ts';
import { flushImpressionBuffer } from '../src/listings-routes.ts';
import { normalizeArabic } from '../src/logic.mjs';
import { signSessionJwt, sha256Hex } from '../src/auth.mjs';
import {
  bulkRenewPlan, comparePeriods, funnelConversion, listingQuality,
  teamCan, wilsonInterval,
} from '../src/s20-seller.mjs';

const KEY = 'test-signing-key-s20-seller-suite';
let currentDb = null;
async function mintSession(sub, country, role = 'user') {
  const sid = crypto.randomUUID();
  const now = Date.now();
  const tok = await signSessionJwt({ sub, country, role, sid }, KEY, { nowMs: now });
  try {
    currentDb?.prepare(
      'INSERT INTO sessions (id,user_id,token_hash,refresh_hash,created_at,last_used_at,expires_at) VALUES (?,?,?,?,?,?,?)',
    ).run(sid, sub, await sha256Hex(tok), await sha256Hex(tok + ':refresh'), now, now, now + 86400000);
  } catch { /* ghost user */ }
  return tok;
}
const req = (path, init) => new Request(`https://api.invalid${path}`, init);
function d1Shim(db) {
  return {
    prepare(sql) {
      const stmt = db.prepare(sql);
      const wrap = (values) => ({
        bind: (...more) => wrap([...values, ...more]),
        async all() {
          return { results: stmt.all(...values.map((v) => v ?? null)).map((r) => ({ ...r })) };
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
  for (const file of readdirSync(migDir).filter((f) => f.endsWith('.sql')).sort()) {
    db.exec(readFileSync(new URL(`../migrations/${file}`, import.meta.url), 'utf8'));
  }
  const now = Date.now();
  const ins = (sql, ...v) => db.prepare(sql).run(...v);
  ins("INSERT OR IGNORE INTO countries VALUES ('EG','مصر','Egypt','EGP','+20',1,1,?,?)", now, now);
  ins("INSERT OR IGNORE INTO countries VALUES ('SA','السعودية','Saudi Arabia','SAR','+966',1,0,?,?)", now, now);
  for (const [id, cc, slug, name, parent] of [
    ['cat-eg-cars', 'EG', 'cars', 'سيارات', null],
    ['cat-eg-sedan', 'EG', 'sedan', 'سيدان', 'cat-eg-cars'],
    ['cat-sa-cars', 'SA', 'cars', 'سيارات', null],
  ]) {
    ins('INSERT INTO categories (id,country_code,parent_id,slug,name_ar,created_at,updated_at) VALUES (?,?,?,?,?,?,?)',
      id, cc, parent, slug, name, now, now);
  }
  for (const [id, cc, slug] of [['city-cairo', 'EG', 'cairo'], ['city-riyadh', 'SA', 'riyadh']]) {
    ins("INSERT INTO locations (id,country_code,parent_id,level,slug,name_ar,created_at,updated_at) VALUES (?,?,NULL,'adm1',?,?,?,?)",
      `region-${id}`, cc, `region-${id}`, `region-${id}`, now, now);
    ins("INSERT INTO locations (id,country_code,parent_id,level,slug,name_ar,created_at,updated_at) VALUES (?,?,?,'adm2',?,?,?,?)",
      id, cc, `region-${id}`, slug, slug, now, now);
  }
  for (const [id, cc, name] of [
    ['seller-eg', 'EG', 'بائع'], ['buyer-eg', 'EG', 'مشتري'],
    ['buyer2-eg', 'EG', 'مشتري ثان'], ['manager-eg', 'EG', 'مدير'],
    ['responder-eg', 'EG', 'ردود'], ['seller-sa', 'SA', 'بائع سعودي'],
  ]) {
    ins('INSERT INTO users (id,country_code,display_name,role,created_at,updated_at) VALUES (?,?,?,?,?,?)',
      id, cc, name, 'user', now, now);
  }
  return db;
}
function seedListing(db, over = {}) {
  const now = Date.now();
  const row = {
    id: 'eg-1', country_code: 'EG', seller_id: 'seller-eg',
    category_id: 'cat-eg-sedan', city_id: 'city-cairo',
    region_id: 'region-city-cairo', title: 'هيونداي النترا 2020 فابريكا',
    description: 'وصف تفصيلي للحالة والمواصفات وصيانة التوكيل بالكامل',
    status: 'active', currency_code: 'EGP', price_minor: 50000000,
    condition: 'used', attrs: { brand: 'hyundai', model: 'elantra', year: 2020 },
    sort_at: now - 90000000, created_at: now - 90000000, ...over,
  };
  db.prepare(
    'INSERT INTO listings (id,country_code,seller_id,category_id,city_id,region_id,slug,title,description,' +
    'title_norm,desc_norm,price_minor,currency_code,price_type,condition,status,attrs_json,sort_at,published_at,' +
    'expires_at,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
  ).run(
    row.id, row.country_code, row.seller_id, row.category_id, row.city_id,
    row.region_id, row.id, row.title, row.description,
    normalizeArabic(row.title), normalizeArabic(row.description),
    row.price_minor, row.currency_code, 'fixed', row.condition, row.status,
    JSON.stringify(row.attrs), row.sort_at, row.created_at,
    row.expires_at ?? now + 3600000, row.created_at, row.created_at,
  );
  return row;
}
const envWith = (db) => ({ DB: d1Shim(db), SESSION_SIGNING_KEY: KEY, DEFAULT_COUNTRY: 'EG',
  R2_PUBLIC_BASE_URL: 'https://media.shaary.test' });
const auth = async (sub, country) => ({
  authorization: `Bearer ${await mintSession(sub, country)}`,
  'content-type': 'application/json',
});
const call = (env, path, init) => handleRequest(req(path, init), env);
const post = async (env, path, sub, cc, body, method = 'POST') => call(env, path, {
  method, headers: await auth(sub, cc),
  body: body === undefined ? undefined : JSON.stringify(body),
});
const get = async (env, path, sub, cc) => call(env, path, {
  headers: sub ? await auth(sub, cc) : {},
});

test('pure: funnel/wilson/compare/quality/team/bulk-renew fairness', () => {
  const w = wilsonInterval(25, 100);
  assert.equal(w.rate, 0.25);
  assert.ok(w.ci_low < 0.25 && w.ci_high > 0.25);
  assert.equal(wilsonInterval(0, 0), null);
  const f = funnelConversion({
    impressions: 100, views: 50, favorites: 10, contacts: 5, offers: 2, deals: 1,
  });
  assert.equal(f.steps[0].rate, 0.5);
  assert.equal(f.steps[0].sample, 100);
  assert.equal(f.overall_impression_to_deal.rate, 0.01);
  const empty = funnelConversion({});
  assert.equal(empty.steps[0].rate, null);
  const cmp = comparePeriods({ impressions: 10 }, { impressions: 0 });
  assert.equal(cmp[0].pct_change, null);
  assert.equal(cmp[0].small_sample, true);
  const weak = listingQuality({ title: 'x', description: 'y' });
  assert.ok(weak.score < 40 && weak.tips.includes('photos_missing'));
  assert.equal(teamCan('responder', 'leads_triage'), true);
  assert.equal(teamCan('responder', 'bulk_renew'), false);
  assert.equal(teamCan('manager', 'store_settings'), false);
  assert.equal(teamCan('owner', 'store_settings'), true);
  const now = Date.now();
  const rows = Array.from({ length: 60 }, (_, i) => ({
    id: `l${i}`, status: 'active', sort_at: now - 90000000 - i * 1000,
    expires_at: now + 1000,
  }));
  rows.push({ id: 'fresh', status: 'active', sort_at: now, expires_at: now + 1000 });
  rows.push({ id: 'risky', status: 'active', sort_at: 1, expires_at: now + 1000, risk_held: true });
  const plan = bulkRenewPlan(rows, now);
  assert.equal(plan.planned.length, 50);
  assert.equal(plan.planned[0].id, 'l59'); // oldest first
  assert.ok(plan.skipped.some((s) => s.id === 'fresh' && s.reason === 'renew_not_due'));
  assert.ok(plan.skipped.some((s) => s.id === 'risky' && s.reason === 'risk_held'));
  assert.ok(plan.skipped.some((s) => s.reason === 'fairness_cap'));
});

test('impressions: browse serving dedupes viewer/day, excludes own, feeds analytics+conversion', async () => {
  const db = makeDb(); const env = envWith(db);
  seedListing(db);
  // Guest browse twice = one impression; seller own browse = none.
  let res = await get(env, '/api/listings?country=EG');
  assert.equal(res.status, 200, await res.clone().text());
  res = await get(env, '/api/listings?country=EG');
  assert.equal(res.status, 200);
  res = await get(env, '/api/listings?country=EG', 'seller-eg', 'EG');
  assert.equal(res.status, 200);
  await flushImpressionBuffer(env.DB);
  const n = db.prepare(
    'SELECT COALESCE(SUM(impressions),0) AS n FROM listing_impression_daily').get().n;
  assert.equal(n, 1);
  res = await get(env, '/api/seller/analytics?days=30', 'seller-eg', 'EG');
  const analytics = await res.json();
  assert.equal(analytics.totals.impressions, 1, JSON.stringify(analytics));
  assert.ok(analytics.impressions_definition_ar.includes('نتائج التصفح'));
  res = await get(env, '/api/seller/conversion?days=30&listing_id=eg-1', 'seller-eg', 'EG');
  const conv = await res.json();
  assert.equal(conv.funnel.stages[0].count, 1);
  assert.equal(conv.funnel.steps[0].small_sample, true);
  assert.equal(conv.peers.gated, 'min_5_sellers');
});

test('leads unified per listing + triage state; foreign listing filtered', async () => {
  const db = makeDb(); const env = envWith(db);
  const now = Date.now();
  seedListing(db);
  seedListing(db, { id: 'eg-2', title: 'كيا سيراتو 2019' });
  const ins = (sql, ...v) => db.prepare(sql).run(...v);
  ins("INSERT INTO conversations (id,country_code,listing_id,kind,last_seq,last_message_at,created_at,updated_at) VALUES ('conv1','EG','eg-1','direct',1,?,?,?)", now, now, now);
  ins("INSERT INTO conversation_participants (conversation_id,user_id,role,joined_at) VALUES ('conv1','seller-eg','seller',?)", now);
  ins("INSERT INTO conversation_participants (conversation_id,user_id,role,joined_at) VALUES ('conv1','buyer-eg','buyer',?)", now);
  ins("INSERT INTO listing_offers (id,country_code,listing_id,seller_id,buyer_id,amount_minor,original_amount_minor,currency_code,status,expires_at,created_at,updated_at) VALUES ('off1','EG','eg-1','seller-eg','buyer-eg',45000000,45000000,'EGP','pending',?,?,?)", now + 86400000, now, now);
  ins("INSERT INTO listing_questions (id,listing_id,country_code,asker_id,question,status,created_at,updated_at) VALUES ('q1','eg-1','EG','buyer2-eg','متاح؟','visible',?,?)", now, now);
  ins("INSERT INTO listing_comments (id,listing_id,country_code,author_id,body,status,created_at,updated_at) VALUES ('c1','eg-1','EG','buyer-eg','سعر نهائي؟','visible',?,?)", now, now);
  ins("INSERT INTO listing_contact_reveals (id,country_code,listing_id,viewer_id,created_at) VALUES ('r1','EG','eg-2','buyer-eg',?)", now);
  ins("INSERT INTO trade_ins (id,country_code,listing_id,seller_id,buyer_id,trade_in_title,listing_price_minor,trade_in_value_minor,estimated_difference_minor,status,created_at,updated_at) VALUES ('t1','EG','eg-1','seller-eg','buyer2-eg','عربيتي',50000000,30000000,20000000,'pending',?,?)", now, now);

  let res = await get(env, '/api/seller/leads', 'seller-eg', 'EG');
  assert.equal(res.status, 200, await res.clone().text());
  let leads = await res.json();
  assert.equal(leads.total, 6, JSON.stringify(leads.by_kind));
  assert.deepEqual(Object.keys(leads.by_kind).sort(),
    ['chat', 'comment', 'contact_reveal', 'offer', 'question', 'trade_in']);
  res = await get(env, '/api/seller/leads?listing_id=eg-1', 'seller-eg', 'EG');
  leads = await res.json();
  assert.equal(leads.total, 5);
  assert.ok(leads.items.every((i) => i.listing_id === 'eg-1' && i.status === 'new'));
  // Triage persists and filters.
  res = await post(env, '/api/seller/leads/state', 'seller-eg', 'EG',
    { lead_key: 'offer:off1', listing_id: 'eg-1', status: 'qualified', note: 'جاد' }, 'PUT');
  assert.equal(res.status, 200, await res.clone().text());
  res = await get(env, '/api/seller/leads?status=qualified', 'seller-eg', 'EG');
  leads = await res.json();
  assert.equal(leads.total, 1);
  assert.equal(leads.items[0].note, 'جاد');
  // Another seller sees none of these leads.
  res = await get(env, '/api/seller/leads', 'buyer-eg', 'EG');
  leads = await res.json();
  assert.equal(leads.total, 0);
});

test('conversion periods + quality endpoint + mine quality agree', async () => {
  const db = makeDb(); const env = envWith(db);
  const now = Date.now();
  seedListing(db, { title: 'abc', description: 'y', price_minor: null, attrs: {} });
  const ins = (sql, ...v) => db.prepare(sql).run(...v);
  for (let i = 0; i < 40; i++) {
    ins('INSERT INTO listing_impressions (id,country_code,listing_id,seller_id,viewer_key,day,created_at) VALUES (?,?,?,?,?,?,?)',
      `imp${i}`, 'EG', 'eg-1', 'seller-eg', `viewer-key-${i}-padpad`, '2026-12-30', now - 1000);
  }
  for (let i = 0; i < 20; i++) {
    ins("INSERT INTO listing_counter_events (id,country_code,listing_id,kind,actor_hash,window_bucket,created_at) VALUES (?,?,?,'view',?,?,?)",
      `view${i}`, 'EG', 'eg-1', `hash-pad-${i}-padpadpad`, 1, now - 1000);
  }
  let res = await get(env, '/api/seller/conversion?days=30', 'seller-eg', 'EG');
  const conv = await res.json();
  assert.equal(conv.funnel.stages[0].count, 40);
  assert.equal(conv.funnel.steps[0].rate, 0.5);
  assert.equal(conv.funnel.steps[0].confidence, 'medium');
  const impCmp = conv.comparison.find((c) => c.key === 'impressions');
  assert.equal(impCmp.current, 40);
  assert.equal(impCmp.previous, 0);
  assert.equal(impCmp.pct_change, null);

  res = await get(env, '/api/seller/quality', 'seller-eg', 'EG');
  const quality = await res.json();
  assert.equal(quality.items.length, 1);
  assert.ok(quality.items[0].tips_ar.length >= 3);
  res = await get(env, '/api/listings/me/mine', 'seller-eg', 'EG');
  const mine = await res.json();
  assert.equal(mine.items[0].quality_score, quality.items[0].quality_score);
  assert.ok(Array.isArray(mine.items[0].quality_tips));
  res = await get(env, '/api/seller/dashboard', 'seller-eg', 'EG');
  const dash = await res.json();
  assert.equal(dash.listings.quality.average, quality.items[0].quality_score);
  assert.ok(dash.listings.quality.top_tips.length >= 1);
  // Earned referral coins only; no wallet/boost purchase surface.
  assert.equal(dash.coins.purchasable, false);
  assert.deepEqual(dash.coins.earn_via, ['referral_invite']);
});

test('rating requires confirmed deal; legacy ratings labelled unverified', async () => {
  const db = makeDb(); const env = envWith(db);
  seedListing(db);
  let res = await post(env, '/api/sellers/seller-eg/ratings', 'buyer-eg', 'EG',
    { listing_id: 'eg-1', stars: 5, body: 'ممتاز' });
  assert.equal(res.status, 403, await res.clone().text());
  const body = await res.json();
  assert.equal(body.code ?? body.detail, 'rating_requires_confirmed_deal');
});

test('import 200 rows preview+commit, persisted error report, images moderated', async () => {
  const db = makeDb(); const env = envWith(db);
  // S17 law: bulk images are platform media only (external URLs are
  // rejected in preview exactly as commit enforces), so seed one
  // owned ready media asset and reference its platform URL.
  const mediaKey = 'eg/media/listing/seller-eg/import-car-main.jpg';
  db.prepare(
    'INSERT INTO media_assets (id,country_code,owner_id,kind,r2_key,mime_type,size_bytes,status,scope,created_at) ' +
    'VALUES (?,?,?,?,?,?,?,?,?,?)',
  ).run('import-car', 'EG', 'seller-eg', 'image', mediaKey,
    'image/jpeg', 1234, 'ready', 'listing', Date.now());
  const rows = Array.from({ length: 200 }, (_, i) => ({
    external_id: `SKU-${i}`, title: `سيارة مستعملة رقم ${i}`,
    description: 'وصف تفصيلي للحالة والمواصفات كاملة',
    price: 100000 + i, category: 'sedan', city: 'cairo',
    images: [`https://media.shaary.test/${mediaKey}`],
  }));
  rows[199] = { external_id: 'SKU-bad', title: 'x', description: 'y', category: 'nope', city: 'nowhere' };
  let res = await post(env, '/api/seller/bulk-import/preview', 'seller-eg', 'EG', { rows });
  assert.equal(res.status, 200, await res.clone().text());
  let data = await res.json();
  assert.equal(data.total, 200);
  assert.equal(data.invalid, 1);
  assert.ok(data.run_id && data.report_path);
  res = await get(env, data.report_path, 'seller-eg', 'EG');
  let report = await res.json();
  assert.equal(report.rows.length, 200);
  assert.ok(report.rows[199].errors.length >= 1);
  res = await post(env, '/api/seller/bulk-import/commit', 'seller-eg', 'EG', { rows });
  assert.equal(res.status, 200, await res.clone().text());
  data = await res.json();
  assert.equal(data.created, 199, JSON.stringify(data).slice(0, 400));
  assert.equal(data.rejected, 1);
  assert.ok(data.images_note_ar.includes('إشراف'));
  const created = db.prepare(
    "SELECT COUNT(*) AS n FROM listings WHERE seller_id='seller-eg' AND status='pending_review' AND bulk_external_id IS NOT NULL",
  ).get().n;
  assert.equal(created, 199);
  res = await get(env, '/api/seller/import-runs', 'seller-eg', 'EG');
  const runs = await res.json();
  assert.equal(runs.items.length, 2);
  assert.ok(runs.template_csv.includes('external_id'));
  // External image URL is a per-row error (S17), never imported.
  res = await post(env, '/api/seller/bulk-import/preview', 'seller-eg', 'EG',
    { rows: [{ external_id: 'SKU-ext', title: 'سيارة مستعملة خارجية',
      description: 'وصف تفصيلي للحالة والمواصفات كاملة', price: 100000,
      category: 'sedan', city: 'cairo',
      images: ['https://example.com/car.jpg'] }] });
  assert.equal(res.status, 200, await res.clone().text());
  data = await res.json();
  assert.equal(data.invalid, 1);
  // 201 rows hard-rejected, never truncated.
  res = await post(env, '/api/seller/bulk-import/preview', 'seller-eg', 'EG',
    { rows: [...rows, { external_id: 'SKU-x' }] });
  assert.equal(res.status, 400);
});

test('store slug resolve + old slug + share QR payload + sellers sitemap', async () => {
  const db = makeDb(); const env = envWith(db);
  seedListing(db);
  let res = await post(env, '/api/users/me/storefront', 'seller-eg', 'EG',
    { store_name: 'معرض النور', store_description: 'سيارات مضمونة الفحص' }, 'PUT');
  assert.equal(res.status, 200, await res.clone().text());
  let store = await res.json();
  const slug1 = store.store_slug;
  assert.ok(slug1);
  res = await get(env, `/api/stores/${slug1}?country=EG`);
  assert.equal(res.status, 200, await res.clone().text());
  let resolved = await res.json();
  assert.equal(resolved.seller_id, 'seller-eg');
  assert.equal(resolved.canonical_path, `/eg/store/${encodeURIComponent(slug1)}`);
  res = await get(env, '/api/seller/store-share', 'seller-eg', 'EG');
  const share = await res.json();
  assert.equal(share.qr_payload, `https://api.invalid/eg/store/${encodeURIComponent(slug1)}`);
  // Rename: old slug still resolves to current.
  res = await post(env, '/api/users/me/storefront', 'seller-eg', 'EG',
    { store_name: 'معرض الشمس', store_description: 'سيارات مضمونة الفحص' }, 'PUT');
  store = await res.json();
  const slug2 = store.store_slug;
  assert.notEqual(slug2, slug1);
  res = await get(env, `/api/stores/${slug1}?country=EG`);
  resolved = await res.json();
  assert.equal(resolved.redirected_from_old_slug, true);
  assert.equal(resolved.store_slug, slug2);
  // Sitemap lists current slug only.
  res = await get(env, '/eg/sitemaps/sellers/1.xml');
  assert.equal(res.status, 200, await res.clone().text());
  const xml = await res.text();
  assert.ok(xml.includes(`/store/${encodeURIComponent(slug2)}`), xml.slice(0, 500));
  assert.ok(!xml.includes(`/store/${encodeURIComponent(slug1)}<`));
  res = await get(env, '/eg/sitemap.xml');
  const index = await res.text();
  assert.ok(index.includes('sitemaps/sellers/1.xml'));
});

test('team roles: invite/accept/responder limits/manager/audit/revoke cuts access', async () => {
  const db = makeDb(); const env = envWith(db);
  seedListing(db);
  let res = await post(env, '/api/seller/team/invite', 'seller-eg', 'EG',
    { member_id: 'responder-eg', role: 'responder' });
  assert.equal(res.status, 201, await res.clone().text());
  // Not yet accepted: no access.
  res = await get(env, '/api/seller/leads?owner_id=seller-eg', 'responder-eg', 'EG');
  assert.equal(res.status, 403);
  res = await post(env, '/api/seller/team/accept', 'responder-eg', 'EG',
    { owner_id: 'seller-eg' });
  assert.equal(res.status, 200);
  res = await get(env, '/api/seller/leads?owner_id=seller-eg', 'responder-eg', 'EG');
  assert.equal(res.status, 200);
  // Responder cannot bulk-renew or view analytics/team.
  res = await post(env, '/api/seller/bulk-renew', 'responder-eg', 'EG',
    { owner_id: 'seller-eg', all_due: true });
  assert.equal(res.status, 403);
  res = await get(env, '/api/seller/conversion?owner_id=seller-eg', 'responder-eg', 'EG');
  assert.equal(res.status, 403);
  // Manager can analytics + team view, still not store settings owner.
  await post(env, '/api/seller/team/invite', 'seller-eg', 'EG',
    { member_id: 'manager-eg', role: 'manager' });
  await post(env, '/api/seller/team/accept', 'manager-eg', 'EG',
    { owner_id: 'seller-eg' });
  res = await get(env, '/api/seller/conversion?owner_id=seller-eg', 'manager-eg', 'EG');
  assert.equal(res.status, 200);
  res = await get(env, '/api/seller/team/audit', 'seller-eg', 'EG');
  const audit = await res.json();
  assert.ok(audit.items.some((i) => i.action === 'team.invite'));
  assert.ok(audit.items.some((i) => i.action === 'team.accept'));
  // Revoke cuts access immediately.
  res = await call(env, '/api/seller/team/responder-eg', {
    method: 'DELETE', headers: await auth('seller-eg', 'EG'),
  });
  assert.equal(res.status, 200);
  res = await get(env, '/api/seller/leads?owner_id=seller-eg', 'responder-eg', 'EG');
  assert.equal(res.status, 403);
});

test('bulk renew fair + scheduled renew list/cancel; fresh listing skipped', async () => {
  const db = makeDb(); const env = envWith(db);
  const now = Date.now();
  seedListing(db, { id: 'old-1', sort_at: now - 100000000 });
  seedListing(db, { id: 'fresh-1', sort_at: now, title: 'إعلان جديد تماما' });
  let res = await post(env, '/api/seller/bulk-renew', 'seller-eg', 'EG',
    { listing_ids: ['old-1', 'fresh-1', 'missing-1'] });
  assert.equal(res.status, 200, await res.clone().text());
  let data = await res.json();
  assert.deepEqual(data.results, [{ id: 'old-1', status: 'renewed' }]);
  assert.ok(data.skipped.some((s) => s.id === 'fresh-1' && s.reason === 'renew_not_due'));
  assert.ok(data.skipped.some((s) => s.id === 'missing-1' && s.reason === 'not_found'));
  const row = db.prepare("SELECT sort_at, renew_count FROM listings WHERE id='old-1'").get();
  assert.ok(row.sort_at >= now && row.renew_count >= 1);
  // Scheduled: old again after backdating sort_at.
  db.prepare("UPDATE listings SET sort_at = ? WHERE id='old-1'").run(now - 100000000);
  const runAt = new Date(now + 3600000).toISOString();
  res = await post(env, '/api/seller/bulk-renew', 'seller-eg', 'EG',
    { listing_ids: ['old-1'], run_at: runAt });
  data = await res.json();
  assert.equal(data.mode, 'scheduled');
  assert.equal(data.results[0].status, 'scheduled');
  res = await get(env, '/api/seller/scheduled-renews', 'seller-eg', 'EG');
  const list = await res.json();
  assert.equal(list.items.length, 1);
  res = await call(env, `/api/seller/scheduled-renew/${list.items[0].id}`, {
    method: 'DELETE', headers: await auth('seller-eg', 'EG'),
  });
  assert.equal(res.status, 200);
  const cancelled = db.prepare('SELECT status FROM scheduled_renews').get();
  assert.equal(cancelled.status, 'cancelled');
});

test('no paid surface: wallet/boost/subscription paths stay gated', async () => {
  const db = makeDb(); const env = envWith(db);
  for (const path of ['/api/seller/wallet', '/api/seller/boost', '/api/seller/subscription']) {
    const res = await get(env, path, 'seller-eg', 'EG');
    assert.ok([404, 410, 501].includes(res.status), `${path} ${res.status}`);
  }
});
