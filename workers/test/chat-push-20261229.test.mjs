// missed_call / auction_outbid through the unified Phase 6 path
// (2026-12-29 gaps lane): chat-engine used to INSERT both inbox rows
// directly, so a missed call or an outbid never produced a phone/web
// push and ignored preferences, mutes, quiet hours and delivery
// logging. Real SQLite, all real migrations, real engine, Expo
// fetch stubbed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { placeBid, sweepCall } from '../src/chat-engine.ts';
import { normalizeArabic } from '../src/logic.mjs';

function d1Shim(db) {
  return {
    prepare(sql) {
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
      db.exec('BEGIN');
      try {
        for (const s of stmts) out.push(await s.run());
        db.exec('COMMIT');
      } catch (err) { db.exec('ROLLBACK'); throw err; }
      return out;
    },
  };
}

function makeDb() {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  for (const file of readdirSync(new URL('../migrations/', import.meta.url))
    .filter((f) => f.endsWith('.sql')).sort()) {
    db.exec(readFileSync(
      new URL(`../migrations/${file}`, import.meta.url), 'utf8'));
  }
  const now = Date.now();
  const ins = (sql, ...v) => db.prepare(sql).run(...v);
  ins("INSERT OR IGNORE INTO countries VALUES ('EG','مصر','Egypt','EGP','+20',1,1,?,?)",
    now, now);
  ins('INSERT INTO categories (id,country_code,slug,name_ar,created_at,updated_at) VALUES (?,?,?,?,?,?)',
    'cat-eg', 'EG', 'vehicles', 'مركبات', now, now);
  ins('INSERT INTO locations (id,country_code,parent_id,level,slug,name_ar,created_at,updated_at) VALUES (?,?,NULL,?,?,?,?,?)',
    'region-eg', 'EG', 'adm1', 'region', 'المنطقة', now, now);
  ins('INSERT INTO locations (id,country_code,parent_id,level,slug,name_ar,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)',
    'city-eg', 'EG', 'region-eg', 'adm2', 'cairo', 'القاهرة', now, now);
  let seq = 0;
  for (const id of ['seller-eg', 'buyer-eg', 'buyer-eg2']) {
    ins('INSERT INTO users (id,country_code,display_name,email,phone_e164,created_at,updated_at) VALUES (?,?,?,?,?,?,?)',
      id, 'EG', id, `${id}@eg.test`, `+2010000002${seq++}`, now, now);
    ins('INSERT INTO push_subscriptions (id,user_id,country_code,platform,endpoint,created_at,last_seen_at) VALUES (?,?,?,?,?,?,?)',
      `sub-${id}`, id, 'EG', 'android',
      `ExponentPushToken[token-${id}-abcdefghij]`, now, now);
  }
  ins('INSERT INTO listings (id,country_code,seller_id,category_id,city_id,slug,title,' +
    'description,title_norm,desc_norm,price_minor,currency_code,status,sort_at,' +
    'published_at,expires_at,created_at,updated_at) ' +
    'VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
    'lst-eg-1', 'EG', 'seller-eg', 'cat-eg', 'city-eg', 'lst-eg-1',
    'سيارة lst-eg-1', 'وصف كافٍ للإعلان هنا',
    normalizeArabic('سيارة'), normalizeArabic('وصف'), 50000000, 'EGP',
    'active', now, now, now + 86_400_000, now, now);
  ins('INSERT INTO conversations (id,country_code,listing_id,kind,created_at,updated_at,dedupe_key) VALUES (?,?,?,?,?,?,?)',
    'conv-eg-1', 'EG', 'lst-eg-1', 'direct', now, now, 'lst-eg-1:buyer-eg');
  ins('INSERT INTO calls (id,country_code,conversation_id,listing_id,caller_id,callee_id,kind,state,client_call_id,created_at) VALUES (?,?,?,?,?,?,?,?,?,?)',
    'call-eg-1', 'EG', 'conv-eg-1', 'lst-eg-1', 'buyer-eg', 'seller-eg',
    'audio', 'ringing', 'client-call-0001', now - 120_000);
  ins('INSERT INTO auctions (id,listing_id,country_code,seller_id,start_price_minor,' +
    'min_increment_minor,currency_code,current_price_minor,current_winner_id,' +
    'bid_count,status,starts_at,ends_at,created_at,updated_at) ' +
    'VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
    'auc-eg-1', 'lst-eg-1', 'EG', 'seller-eg', 1000000, 10000, 'EGP',
    1200000, 'buyer-eg', 1, 'live', now - 60_000, now + 3_600_000, now, now);
  return db;
}

async function withExpoStub(fn) {
  const sent = [];
  const origFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    sent.push({ url: String(url), body: init?.body ?? null });
    return new Response(JSON.stringify({ data: { status: 'ok' } }),
      { status: 200, headers: { 'content-type': 'application/json' } });
  };
  try { return await fn(sent); } finally { globalThis.fetch = origFetch; }
}

const notifRows = (db, kind) => db.prepare(
  'SELECT * FROM notifications WHERE kind = ?').all(kind);
const deliveryRows = (db, notifId) => db.prepare(
  'SELECT * FROM notification_deliveries WHERE notification_id = ?')
  .all(notifId);

test('missed call sweep pushes callee once (inbox + Expo + delivery)', async () => {
  const db = makeDb();
  const shim = d1Shim(db);
  const env = { DB: shim, DEFAULT_COUNTRY: 'EG' };
  const call = { ...db.prepare('SELECT * FROM calls WHERE id = ?')
    .get('call-eg-1') };
  await withExpoStub(async (sent) => {
    const swept = await sweepCall(shim, call, Date.now(), env);
    assert.equal(swept.state, 'missed');
    const rows = notifRows(db, 'missed_call');
    assert.equal(rows.length, 1);
    assert.equal(rows[0].user_id, 'seller-eg');
    assert.equal(rows[0].category, 'call');
    assert.equal(rows[0].deep_link, '/chat?convo=conv-eg-1');
    assert.ok(sent.some((s) => s.url.includes('exp.host')
      && String(s.body).includes('token-seller-eg')));
    // Quota audit 2027-01-02: transport row only, no inbox row.
    assert.ok(deliveryRows(db, rows[0].id).length >= 1);
    // Second sweep of the same call never re-notifies.
    await sweepCall(shim, { ...call, state: 'ringing' }, Date.now(), env);
    assert.equal(notifRows(db, 'missed_call').length, 1);
  });
});

test('outbid pushes previous winner; bid still lands', async () => {
  const db = makeDb();
  const shim = d1Shim(db);
  const env = { DB: shim, DEFAULT_COUNTRY: 'EG' };
  await withExpoStub(async (sent) => {
    const res = await placeBid(
      { db: shim, country: 'EG', actorId: 'buyer-eg2',
        listingId: 'lst-eg-1', now: Date.now(), allowedHosts: [], env },
      { amountMinor: 1300000, clientBidId: 'client-bid-0001' });
    assert.equal(res.status, 201);
    const rows = notifRows(db, 'auction_outbid');
    assert.equal(rows.length, 1);
    assert.equal(rows[0].user_id, 'buyer-eg');
    assert.equal(rows[0].category, 'offer');
    assert.equal(rows[0].deep_link, '/listing/lst-eg-1');
    assert.ok(sent.some((s) => s.url.includes('exp.host')
      && String(s.body).includes('token-buyer-eg')));
    // Quota audit 2027-01-02: transport row only, no inbox row.
    assert.ok(deliveryRows(db, rows[0].id).length >= 1);
  });
});

test('without env the durable inbox row still lands (no push)', async () => {
  const db = makeDb();
  const shim = d1Shim(db);
  const call = { ...db.prepare('SELECT * FROM calls WHERE id = ?')
    .get('call-eg-1') };
  const swept = await sweepCall(shim, call, Date.now());
  assert.equal(swept.state, 'missed');
  const rows = notifRows(db, 'missed_call');
  assert.equal(rows.length, 1);
  assert.equal(rows[0].user_id, 'seller-eg');
});
