// Demo/sample listing server guard (2027-01-01 owner law):
// chat messages on a sample are ALLOWED; phone reveal/call, offers
// and bids are refused server-side; samples never enter SEO/sitemap,
// liquidity counts, saved-search alerts or coins. Real listings keep
// working on every one of those paths (positive controls included).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { handleListingsRoute, dispatchSavedSearchAlerts }
  from '../src/listings-routes.ts';
import { handlePhase4OffersRoute } from '../src/phase4-offers.ts';
import { handlePhase4TradeRoute } from '../src/phase4-trade.ts';
import { handlePhase5CoinsRoute } from '../src/phase5-coins.ts';
import { handlePhase5AdminRoute } from '../src/phase5-admin.ts';
import { handlePhase7Route, submitListingIndexNow }
  from '../src/phase7-seo.ts';
import { sendMessage, startCall, placeBid, buyNow }
  from '../src/chat-engine.ts';
import { normalizeArabic } from '../src/logic.mjs';
import { signSessionJwt, sha256Hex } from '../src/auth.mjs';

const KEY = 'test-signing-key-demo-server-guard';
let currentDb = null;

function d1Shim(db) {
  const wrapStmt = (sql) => {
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
  };
  return {
    prepare: wrapStmt,
    async batch(statements) {
      const out = [];
      db.exec('BEGIN');
      try {
        for (const stmt of statements) out.push(await stmt.run());
        db.exec('COMMIT');
      } catch (err) { db.exec('ROLLBACK'); throw err; }
      return out;
    },
  };
}

async function mint(sub, role = 'user') {
  const sid = crypto.randomUUID();
  const now = Date.now();
  const tok = await signSessionJwt(
    { sub, country: 'EG', role, sid }, KEY, { nowMs: now });
  currentDb.prepare(
    'INSERT INTO sessions (id,user_id,token_hash,refresh_hash,' +
    'created_at,last_used_at,expires_at) VALUES (?,?,?,?,?,?,?)',
  ).run(sid, sub, await sha256Hex(tok),
    await sha256Hex(tok + ':refresh'), now, now, now + 86400000);
  return tok;
}
const headers = (tok) => ({
  authorization: `Bearer ${tok}`, 'content-type': 'application/json',
});

function makeEnv() {
  const db = new DatabaseSync(':memory:');
  currentDb = db;
  db.exec('PRAGMA foreign_keys = ON');
  for (const f of readdirSync(new URL('../migrations/', import.meta.url))
    .filter((x) => x.endsWith('.sql')).sort()) {
    db.exec(readFileSync(
      new URL(`../migrations/${f}`, import.meta.url), 'utf8'));
  }
  const now = Date.now();
  const ins = (sql, ...v) => db.prepare(sql).run(...v);
  ins("INSERT OR IGNORE INTO countries VALUES ('EG','مصر','Egypt','EGP','+20',1,1,?,?)",
    now, now);
  ins('INSERT INTO categories (id,country_code,slug,name_ar,created_at,updated_at) VALUES (?,?,?,?,?,?)',
    'cat-eg', 'EG', 'vehicles', 'مركبات', now, now);
  ins("INSERT INTO locations (id,country_code,parent_id,level,slug,name_ar,created_at,updated_at) VALUES (?,?,NULL,'adm1',?,?,?,?)",
    'region-eg', 'EG', 'region', 'المنطقة', now, now);
  ins("INSERT INTO locations (id,country_code,parent_id,level,slug,name_ar,created_at,updated_at) VALUES (?,?,?,'adm2',?,?,?,?)",
    'city-eg', 'EG', 'region-eg', 'capital', 'العاصمة', now, now);
  for (const [id, name, phone, role] of [
    ['seller-eg', 'بائع', '+201000000001', 'user'],
    ['buyer-eg', 'مشتري', '+201000000002', 'user'],
    ['admin-eg', 'مدير', '+201000000009', 'admin'],
  ]) {
    ins('INSERT INTO users (id,country_code,display_name,email,phone_e164,role,email_verified_at,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?)',
      id, 'EG', name, `${id}@eg.test`, phone, role, now, now, now);
  }
  const listing = (id, slug, isDemo) => ins(
    'INSERT INTO listings (id,country_code,seller_id,category_id,city_id,slug,title,description,title_norm,desc_norm,price_minor,currency_code,price_type,status,sort_at,published_at,expires_at,is_demo,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
    id, 'EG', 'seller-eg', 'cat-eg', 'city-eg', slug,
    `سيارة ${slug}`, 'وصف كافٍ للإعلان هنا',
    normalizeArabic('سيارة'), normalizeArabic('وصف'),
    500000, 'EGP', 'fixed', 'active', now, now, now + 86400000,
    isDemo, now, now);
  listing('l-real', 'car-real', 0);
  listing('l-demo', 'car-demo', 1);
  listing('l-demo2', 'car-demo2', 1);
  const env = {
    DB: d1Shim(db), SESSION_SIGNING_KEY: KEY,
    PUBLIC_SITE_URL: 'https://example.test',
    INDEXNOW_KEY: 'testindexnowkey123',
  };
  return { db, env, now };
}
const call = (handler, env, path, init) => handler(
  new Request(`https://example.test${path}`, init), env,
  new URL(`https://example.test${path}`));

test('phone reveal: demo refused for buyer and owner, real works', async () => {
  const { env } = makeEnv();
  const buyer = await mint('buyer-eg');
  const seller = await mint('seller-eg');
  for (const tok of [buyer, seller]) {
    const res = await call(handleListingsRoute, env,
      '/api/listings/l-demo/reveal-contact?country=EG',
      { method: 'POST', headers: headers(tok), body: '{}' });
    assert.equal(res.status, 403);
    assert.equal((await res.json()).code, 'demo_listing_not_for_sale');
  }
  const ok = await call(handleListingsRoute, env,
    '/api/listings/l-real/reveal-contact?country=EG',
    { method: 'POST', headers: headers(buyer), body: '{}' });
  assert.equal(ok.status, 200);
  assert.equal((await ok.json()).phone, '+201000000001');
});

test('chat allowed on demo; call refused (engine, covers WS)', async () => {
  const { db, env, now } = makeEnv();
  db.prepare(
    'INSERT INTO conversations (id,country_code,listing_id,kind,last_seq,created_at,updated_at,dedupe_key) VALUES (?,?,?,?,0,?,?,?)',
  ).run('cv-demo', 'EG', 'l-demo', 'direct', now, now, 'EG:l-demo:buyer-eg');
  for (const [uid, role] of [['buyer-eg', 'buyer'], ['seller-eg', 'seller']]) {
    db.prepare(
      'INSERT INTO conversation_participants (conversation_id,user_id,role,joined_at) VALUES (?,?,?,?)',
    ).run('cv-demo', uid, role, now);
  }
  const ctx = {
    db: env.DB, country: 'EG', actorId: 'buyer-eg',
    conversationId: 'cv-demo', now, allowedHosts: [],
  };
  const sent = await sendMessage(ctx, {
    client_msg_id: 'msg-demo-1', kind: 'text',
    text: 'هل السيارة متاحة؟', media_id: null,
    reply_to_id: null, forwarded_from_id: null, payload: {},
  }, null);
  assert.equal(sent.status, 201, JSON.stringify(sent.body));
  const callRes = await startCall(ctx,
    { kind: 'audio', clientCallId: 'call-demo-1', listingId: 'l-demo' },
    null);
  assert.equal(callRes.status, 403);
  assert.equal(callRes.body.code, 'demo_listing_not_for_sale');
});

test('offers: create on demo refused, real accepted; bundle with demo refused', async () => {
  const { db, env } = makeEnv();
  const buyer = await mint('buyer-eg');
  const demo = await call(handlePhase4OffersRoute, env,
    '/api/listings/l-demo/offers',
    { method: 'POST', headers: headers(buyer),
      body: JSON.stringify({ amount_minor: 450000 }) });
  assert.equal(demo.status, 403);
  assert.equal((await demo.json()).code, 'demo_listing_not_for_sale');
  assert.equal(db.prepare(
    'SELECT COUNT(*) n FROM listing_offers').get().n, 0);
  const real = await call(handlePhase4OffersRoute, env,
    '/api/listings/l-real/offers',
    { method: 'POST', headers: headers(buyer),
      body: JSON.stringify({ amount_minor: 450000 }) });
  assert.equal(real.status, 200, await real.clone().text());
  const bundle = await call(handlePhase4TradeRoute, env,
    '/api/bundle-offers',
    { method: 'POST', headers: headers(buyer),
      body: JSON.stringify({
        listing_ids: ['l-real', 'l-demo'], discount_percent: 10 }) });
  assert.equal(bundle.status, 403);
  assert.equal((await bundle.json()).code, 'demo_listing_not_for_sale');
});

test('bids: placeBid and buyNow on demo auction refused', async () => {
  const { db, env, now } = makeEnv();
  db.prepare(
    'INSERT INTO auctions (id,listing_id,country_code,seller_id,start_price_minor,min_increment_minor,buy_now_price_minor,currency_code,status,starts_at,ends_at,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)',
  ).run('auc-demo', 'l-demo', 'EG', 'seller-eg', 100000, 1000, 600000,
    'EGP', 'live', now - 1000, now + 86400000, now, now);
  const ctx = {
    db: env.DB, country: 'EG', actorId: 'buyer-eg',
    listingId: 'l-demo', now, allowedHosts: [],
  };
  const bid = await placeBid(ctx,
    { amountMinor: 200000, clientBidId: 'bid-demo-1' });
  assert.equal(bid.status, 403);
  assert.equal(bid.body.code, 'demo_listing_not_for_sale');
  const buy = await buyNow(ctx, { clientBidId: 'buy-demo-1' });
  assert.equal(buy.status, 403);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM bids').get().n, 0);
});

test('SEO/sitemap: demo absent, real present; IndexNow skips live demo', async () => {
  const { db, env } = makeEnv();
  const part = await (await call(handlePhase7Route, env,
    '/eg/sitemaps/listings/1.xml')).text();
  assert.match(part, /car-real/);
  assert.doesNotMatch(part, /car-demo/);
  const demoPage = await call(handlePhase7Route, env, '/eg/listing/car-demo');
  assert.equal(demoPage.status, 404);
  const realPage = await call(handlePhase7Route, env, '/eg/listing/car-real');
  assert.equal(realPage.status, 200);
  const agg = await (await call(handlePhase7Route, env,
    '/api/seo/answer?country=EG')).json();
  assert.equal(agg.listings, 1);
  // IndexNow: live demo never queued; after deletion the removal
  // ping still goes out so a stale indexed URL is dropped.
  const seen = [];
  const orig = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    seen.push(JSON.parse(init.body).urlList);
    return new Response('', { status: 202 });
  };
  try {
    const live = await submitListingIndexNow(env, env.DB, 'EG',
      { slug: 'car-demo', id: 'l-demo' });
    assert.equal(live.queued, 0);
    assert.equal(seen.length, 0);
    db.prepare(
      "UPDATE listings SET status='deleted', deleted_at=? WHERE id='l-demo'",
    ).run(Date.now());
    const gone = await submitListingIndexNow(env, env.DB, 'EG',
      { slug: 'car-demo', id: 'l-demo' });
    assert.equal(gone.queued, 1);
    assert.deepEqual(seen.flat(),
      ['https://example.test/eg/listing/car-demo']);
  } finally { globalThis.fetch = orig; }
});

test('saved-search alerts: demo dispatch matches nobody, real alerts', async () => {
  const { db, env, now } = makeEnv();
  db.prepare(
    'INSERT INTO saved_searches (id,user_id,country_code,name,q,q_norm,category_id,city_id,signature,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)',
  ).run('ss-1', 'buyer-eg', 'EG', '', 'سيارة', normalizeArabic('سيارة'),
    'cat-eg', null, 'sig-1', now, now);
  const subject = (id) => ({
    id, country_code: 'EG', seller_id: 'seller-eg',
    category_id: 'cat-eg', city_id: 'city-eg',
    title: 'سيارة للبيع', price_minor: 500000,
  });
  const demo = await dispatchSavedSearchAlerts(env, env.DB, subject('l-demo'));
  assert.equal(demo.matched, 0);
  assert.equal(demo.sent, 0);
  assert.equal(db.prepare(
    'SELECT COUNT(*) n FROM notifications').get().n, 0);
  const real = await dispatchSavedSearchAlerts(env, env.DB, subject('l-real'));
  assert.equal(real.matched, 1);
  assert.ok(real.sent >= 1);
});

test('coins: spend and quote on demo refused, no debit', async () => {
  const { db, env } = makeEnv();
  const seller = await mint('seller-eg');
  const spend = await call(handlePhase5CoinsRoute, env, '/api/coins/spend',
    { method: 'POST', headers: headers(seller),
      body: JSON.stringify({ kind: 'boost', listing_id: 'l-demo',
        idempotency_key: 'spend-demo-1' }) });
  assert.equal(spend.status, 403, await spend.clone().text());
  assert.equal((await spend.json()).code, 'demo_listing_not_for_sale');
  assert.equal(db.prepare(
    "SELECT COUNT(*) n FROM coins_ledger WHERE reason LIKE '%_spend'",
  ).get().n, 0);
  const quote = await call(handlePhase5CoinsRoute, env,
    '/api/listings/l-demo/boost/quote', { headers: headers(seller) });
  assert.equal(quote.status, 403);
});

test('liquidity: admin overview counts real only, demo separate', async () => {
  const { env } = makeEnv();
  const admin = await mint('admin-eg', 'admin');
  const res = await call(handlePhase5AdminRoute, env, '/api/admin/overview',
    { headers: headers(admin) });
  assert.equal(res.status, 200, await res.clone().text());
  const body = await res.json();
  assert.equal(body.listings, 1);
  assert.equal(body.listings_active, 1);
  assert.equal(body.listings_demo, 2);
  assert.equal(body.kpis.active_listings, 1);
});
