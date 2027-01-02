// Offers/trade notifications through the unified Phase 6 path
// (2026-12-29 gaps lane): phase4-offers and phase4-trade used to
// INSERT the inbox row directly, so a buyer offer, bundle offer,
// viewing or deal update never produced a phone/web push and
// ignored preferences, mutes, quiet hours and delivery logging.
// Real SQLite, all real migrations, real routes, Expo fetch stubbed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { handlePhase4OffersRoute } from '../src/phase4-offers.ts';
import { handlePhase4TradeRoute } from '../src/phase4-trade.ts';
import { normalizeArabic } from '../src/logic.mjs';
import { signSessionJwt, sha256Hex } from '../src/auth.mjs';

const KEY = 'test-signing-key-offers-trade-push';
let currentDb = null;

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
  currentDb = db;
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
  for (const id of ['seller-eg', 'buyer-eg', 'buyer-eg2',
    'follower-eg', 'follower-eg2']) {
    ins('INSERT INTO users (id,country_code,display_name,email,phone_e164,created_at,updated_at) VALUES (?,?,?,?,?,?,?)',
      id, 'EG', id, `${id}@eg.test`, `+2010000001${seq++}`, now, now);
    ins('INSERT INTO push_subscriptions (id,user_id,country_code,platform,endpoint,created_at,last_seen_at) VALUES (?,?,?,?,?,?,?)',
      `sub-${id}`, id, 'EG', 'android',
      `ExponentPushToken[token-${id}-abcdefghij]`, now, now);
  }
  for (const [id, price] of [['lst-eg-1', 50000000], ['lst-eg-2', 40000000]]) {
    ins('INSERT INTO listings (id,country_code,seller_id,category_id,city_id,slug,title,' +
      'description,title_norm,desc_norm,price_minor,currency_code,status,sort_at,' +
      'published_at,expires_at,created_at,updated_at) ' +
      'VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
      id, 'EG', 'seller-eg', 'cat-eg', 'city-eg', id, `سيارة ${id}`,
      'وصف كافٍ للإعلان هنا', normalizeArabic(`سيارة ${id}`),
      normalizeArabic('وصف'), price, 'EGP', 'active', now, now,
      now + 86_400_000, now, now);
  }
  for (const follower of ['follower-eg', 'follower-eg2']) {
    ins('INSERT INTO follows (follower_id,target_type,target_id,country_code,created_at) VALUES (?,?,?,?,?)',
      follower, 'seller', 'seller-eg', 'EG', now);
  }
  return db;
}

async function token(sub) {
  const sid = crypto.randomUUID();
  const now = Date.now();
  const tok = await signSessionJwt(
    { sub, country: 'EG', role: 'user', sid }, KEY, { nowMs: now });
  currentDb.prepare(
    'INSERT INTO sessions (id,user_id,token_hash,refresh_hash,created_at,last_used_at,expires_at) VALUES (?,?,?,?,?,?,?)',
  ).run(sid, sub, await sha256Hex(tok), await sha256Hex(tok + ':r'),
    now, now, now + 86_400_000);
  return tok;
}

const makeEnv = (db) => ({
  DB: d1Shim(db), SESSION_SIGNING_KEY: KEY, DEFAULT_COUNTRY: 'EG',
});

async function call(handler, db, path, tok, body = {}, method = 'POST') {
  const req = new Request(`https://api.invalid${path}`, {
    method,
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${tok}`,
    },
    body: JSON.stringify(body),
  });
  const res = await handler(req, makeEnv(db), new URL(req.url));
  assert.notEqual(res, null, `route not handled: ${path}`);
  return { status: res.status, json: await res.json().catch(() => null) };
}

/** Run fn with the Expo push endpoint stubbed; returns captured calls. */
async function withExpoStub(fn) {
  const sent = [];
  const origFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    sent.push({ url: String(url), body: JSON.parse(init.body) });
    return { ok: true, status: 200 };
  };
  try { await fn(sent); } finally { globalThis.fetch = origFetch; }
  return sent;
}

const notesFor = (db, userId) => db.prepare(
  'SELECT kind, category, deep_link, params_json FROM notifications ' +
  'WHERE user_id = ? ORDER BY created_at, kind',
).all(userId).map((r) => ({ ...r }));

test('buyer offer pushes the seller (inbox + Expo, category offer)', async () => {
  const db = makeDb();
  const buyer = await token('buyer-eg');
  const sent = await withExpoStub(async () => {
    const res = await call(handlePhase4OffersRoute, db,
      '/api/listings/lst-eg-1/offers', buyer,
      { amount: 300000, client_offer_id: 'offer-push-1' });
    assert.equal(res.status, 200, JSON.stringify(res.json));
  });
  const notes = notesFor(db, 'seller-eg');
  assert.equal(notes.length, 1);
  assert.equal(notes[0].kind, 'listing_offer');
  assert.equal(notes[0].category, 'offer');
  assert.equal(notes[0].deep_link, '/listing/lst-eg-1');
  assert.equal(JSON.parse(notes[0].params_json).from_user_id, 'buyer-eg');
  assert.equal(sent.length, 1);
  assert.match(sent[0].url, /exp\.host/);
  assert.equal(sent[0].body.to,
    'ExponentPushToken[token-seller-eg-abcdefghij]');
  assert.equal(sent[0].body.title, 'عرض سعر جديد');
  assert.equal(sent[0].body.data.type, 'listing_offer');
  assert.equal(sent[0].body.data.deep_link, '/listing/lst-eg-1');
  const deliveries = db.prepare(
    'SELECT channel, status FROM notification_deliveries ' +
    "WHERE user_id = 'seller-eg' ORDER BY channel",
  ).all().map((r) => ({ ...r }));
  // Quota audit 2027-01-02: inbox delivery row removed
  // (write-only); transport rows remain the delivery ledger.
  assert.deepEqual(deliveries, [
    { channel: 'expo_push', status: 'sent' },
  ]);
});

test('bundle offer pushes the seller (category transactional)', async () => {
  const db = makeDb();
  const buyer = await token('buyer-eg');
  const sent = await withExpoStub(async () => {
    const res = await call(handlePhase4TradeRoute, db, '/api/bundle-offers',
      buyer, {
        listing_ids: ['lst-eg-1', 'lst-eg-2'], discount_percent: 10,
        client_bundle_id: 'bundle-push-1',
      });
    assert.equal(res.status, 201, JSON.stringify(res.json));
  });
  const notes = notesFor(db, 'seller-eg');
  assert.equal(notes.length, 1);
  assert.equal(notes[0].kind, 'bundle_offer');
  assert.equal(notes[0].category, 'transactional');
  assert.equal(JSON.parse(notes[0].params_json).from_user_id, 'buyer-eg');
  assert.equal(sent.length, 1);
  assert.equal(sent[0].body.title, 'عرض حزمة جديد');
  assert.equal(sent[0].body.data.type, 'bundle_offer');
});

test('muted kind and push-off preference are honored, writes still land', async () => {
  const db = makeDb();
  const now = Date.now();
  // Seller muted listing_offer entirely; buyer turned the push
  // channel off (inbox still allowed).
  db.prepare('INSERT INTO notification_mutes (user_id,country_code,scope,target_id,created_at) VALUES (?,?,?,?,?)')
    .run('seller-eg', 'EG', 'kind', 'listing_offer', now);
  db.prepare('INSERT INTO notification_preferences (user_id,country_code,categories_json,channels_json,updated_at) VALUES (?,?,?,?,?)')
    .run('buyer-eg', 'EG', '{}', '{"push":false}', now);
  const buyer = await token('buyer-eg');
  const seller = await token('seller-eg');
  let offerId = null;
  const sent = await withExpoStub(async () => {
    const offer = await call(handlePhase4OffersRoute, db,
      '/api/listings/lst-eg-1/offers', buyer,
      { amount: 300000, client_offer_id: 'offer-push-mute' });
    assert.equal(offer.status, 200, JSON.stringify(offer.json));
    offerId = offer.json.id;
    const decided = await call(handlePhase4OffersRoute, db,
      `/api/listing-offers/${offerId}`, seller,
      { action: 'accept' }, 'PATCH');
    assert.equal(decided.status, 200, JSON.stringify(decided.json));
  });
  // Muted: no inbox row, no push for the seller.
  assert.equal(notesFor(db, 'seller-eg').length, 0);
  // Push channel off: buyer still gets the inbox update, no Expo call.
  const buyerNotes = notesFor(db, 'buyer-eg');
  assert.equal(buyerNotes.length, 1);
  assert.equal(buyerNotes[0].kind, 'listing_offer_update');
  assert.equal(sent.length, 0);
});

test('follower offer is capped promo: over-cap follower skipped, other pushed', async () => {
  const db = makeDb();
  const now = Date.now();
  // follower-eg already received the daily promo cap (2/day).
  for (const n of [1, 2]) {
    db.prepare('INSERT INTO notifications (id,user_id,country_code,kind,title_key,body_key,params_json,deep_link,dedupe_key,category,priority,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)')
      .run(`promo-seed-${n}`, 'follower-eg', 'EG', 'follower_offer',
        'notifications.follower_offer.title',
        'notifications.follower_offer.body', '{}', '/listing/lst-eg-1',
        `promo-seed:${n}`, 'promo', 'normal', now - n * 1000);
  }
  const seller = await token('seller-eg');
  const sent = await withExpoStub(async () => {
    const res = await call(handlePhase4OffersRoute, db,
      '/api/listings/lst-eg-1/follower-offer', seller,
      { discount_pct: 10, hours: 24, client_offer_id: 'follower-push-1' });
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.json.followers_notified, 2);
  });
  // Over-cap follower: only the two seed rows, no new inbox/push.
  assert.equal(notesFor(db, 'follower-eg').length, 2);
  const capped = db.prepare(
    "SELECT COUNT(*) AS n FROM notification_deliveries WHERE user_id = 'follower-eg' AND status = 'skipped_cap'",
  ).get().n;
  assert.equal(capped, 1);
  // Under-cap follower: inbox row (category promo) + one Expo push.
  const notes = notesFor(db, 'follower-eg2');
  assert.equal(notes.length, 1);
  assert.equal(notes[0].kind, 'follower_offer');
  assert.equal(notes[0].category, 'promo');
  assert.equal(sent.length, 1);
  assert.equal(sent[0].body.to,
    'ExponentPushToken[token-follower-eg2-abcdefghij]');
  assert.equal(sent[0].body.data.type, 'follower_offer');
});
