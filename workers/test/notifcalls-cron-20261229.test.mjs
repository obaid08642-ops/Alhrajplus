// Cron sweeps for missed calls + ended auctions (2026-12-29 audit):
// both were lazy-only, so a closed-app callee and an auction
// winner/seller who never reopened the listing were never notified.
// Real SQLite, all real migrations, Expo fetch stubbed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import {
  BUILTIN_TEMPLATES, sweepEndedAuctions, sweepMissedCalls,
} from '../src/phase6-notifications.ts';
import { buyNow } from '../src/chat-engine.ts';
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
      id, 'EG', id, `${id}@eg.test`, `+2010000003${seq++}`, now, now);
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
  // Ringing for 2 minutes: past the 45s ring window, nobody touched it.
  ins('INSERT INTO calls (id,country_code,conversation_id,listing_id,caller_id,callee_id,kind,state,client_call_id,created_at) VALUES (?,?,?,?,?,?,?,?,?,?)',
    'call-eg-1', 'EG', 'conv-eg-1', 'lst-eg-1', 'buyer-eg', 'seller-eg',
    'video', 'ringing', 'client-call-0001', now - 120_000);
  ins('INSERT INTO conversations (id,country_code,listing_id,kind,created_at,updated_at,dedupe_key) VALUES (?,?,?,?,?,?,?)',
    'conv-eg-2', 'EG', 'lst-eg-1', 'direct', now, now, 'lst-eg-1:buyer-eg2');
  // Fresh ringing call must NOT be swept.
  ins('INSERT INTO calls (id,country_code,conversation_id,listing_id,caller_id,callee_id,kind,state,client_call_id,created_at) VALUES (?,?,?,?,?,?,?,?,?,?)',
    'call-eg-2', 'EG', 'conv-eg-2', 'lst-eg-1', 'buyer-eg2', 'seller-eg',
    'audio', 'ringing', 'client-call-0002', now - 5_000);
  // Ended auction with a winner above reserve.
  ins('INSERT INTO auctions (id,listing_id,country_code,seller_id,start_price_minor,' +
    'min_increment_minor,currency_code,current_price_minor,current_winner_id,' +
    'bid_count,status,starts_at,ends_at,created_at,updated_at,reserve_price_minor,buy_now_price_minor) ' +
    'VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
    'auc-eg-1', 'lst-eg-1', 'EG', 'seller-eg', 1000000,
    10000, 'EGP', 1500000, 'buyer-eg',
    3, 'live', now - 3_600_000, now - 60_000, now, now, 1400000, 2000000);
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
const rows = (db, kind) => db.prepare(
  'SELECT * FROM notifications WHERE kind = ?').all(kind);

test('templates exist in all 6 locales for new auction kinds', () => {
  for (const kind of ['auction_won', 'auction_ended', 'auction_sold',
    'auction_bid']) {
    for (const locale of ['ar', 'en', 'ur', 'hi', 'bn', 'fr']) {
      assert.ok(BUILTIN_TEMPLATES[kind][locale][0].length > 0,
        `${kind}/${locale}`);
    }
  }
});

test('cron sweep marks stale ringing call missed + pushes callee once', async () => {
  const db = makeDb();
  const shim = d1Shim(db);
  const env = { DB: shim, DEFAULT_COUNTRY: 'EG' };
  await withExpoStub(async (sent) => {
    const r = await sweepMissedCalls(env, shim, Date.now());
    assert.equal(r.missed, 1);
    assert.equal(r.notified, 1);
    assert.equal(db.prepare("SELECT state FROM calls WHERE id='call-eg-1'")
      .get().state, 'missed');
    assert.equal(db.prepare("SELECT state FROM calls WHERE id='call-eg-2'")
      .get().state, 'ringing');
    const missed = rows(db, 'missed_call');
    assert.equal(missed.length, 1);
    assert.equal(missed[0].user_id, 'seller-eg');
    assert.ok(sent.some((s) => String(s.body).includes('token-seller-eg')));
    const again = await sweepMissedCalls(env, shim, Date.now());
    assert.equal(again.missed, 0);
    assert.equal(rows(db, 'missed_call').length, 1);
  });
});

test('cron sweep ends auction + notifies seller and winner once', async () => {
  const db = makeDb();
  const shim = d1Shim(db);
  const env = { DB: shim, DEFAULT_COUNTRY: 'EG' };
  await withExpoStub(async (sent) => {
    const r = await sweepEndedAuctions(env, shim, Date.now());
    assert.equal(r.ended, 1);
    assert.equal(r.notified, 2);
    assert.equal(db.prepare("SELECT status FROM auctions WHERE id='auc-eg-1'")
      .get().status, 'ended');
    assert.equal(rows(db, 'auction_ended')[0].user_id, 'seller-eg');
    assert.equal(rows(db, 'auction_won')[0].user_id, 'buyer-eg');
    assert.ok(sent.some((s) => String(s.body).includes('token-buyer-eg')));
    const again = await sweepEndedAuctions(env, shim, Date.now());
    assert.equal(again.ended, 0);
    assert.equal(rows(db, 'auction_won').length, 1);
  });
});

test('buy-now notifies seller (sold) and buyer (won)', async () => {
  const db = makeDb();
  const now = Date.now();
  db.prepare("UPDATE auctions SET ends_at = ? WHERE id = 'auc-eg-1'")
    .run(now + 3_600_000);
  const shim = d1Shim(db);
  const env = { DB: shim, DEFAULT_COUNTRY: 'EG' };
  await withExpoStub(async () => {
    const res = await buyNow(
      { db: shim, country: 'EG', actorId: 'buyer-eg2',
        listingId: 'lst-eg-1', now, allowedHosts: [], env },
      { clientBidId: 'client-buynow-0001' });
    assert.equal(res.status, 201);
    assert.equal(rows(db, 'auction_sold')[0].user_id, 'seller-eg');
    assert.equal(rows(db, 'auction_won')[0].user_id, 'buyer-eg2');
    assert.equal(rows(db, 'auction_outbid')[0].user_id, 'buyer-eg');
  });
});
