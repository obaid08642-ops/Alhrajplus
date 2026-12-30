// Scheduled price drops actually execute + favoriters are told
// (2026-12-29 lane B): the schedule API/UI, price_alerts pref,
// price_drop template/icons and digest all existed, but no sweep
// applied a due schedule and no producer emitted price_drop.
// Real SQLite + real migrations + real notifyUser.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { handleListingsRoute } from '../src/listings-routes.ts';
import { notifyUser, renderNotificationText } from '../src/phase6-notifications.ts';
import {
  runPriceDropSweep, notifyPriceDrop, nextScheduledPrice, priceDropPct,
} from '../src/price-drop-sweep.mjs';
import { normalizeArabic } from '../src/logic.mjs';
import { signSessionJwt, sha256Hex } from '../src/auth.mjs';

const KEY = 'test-signing-key-price-drop-sweep';
const NOW = Date.now();
const DAY = 86_400_000;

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
  db.exec('PRAGMA foreign_keys = ON');
  for (const file of readdirSync(new URL('../migrations/', import.meta.url))
    .filter((f) => f.endsWith('.sql')).sort()) {
    db.exec(readFileSync(new URL(`../migrations/${file}`, import.meta.url), 'utf8'));
  }
  const ins = (sql, ...v) => db.prepare(sql).run(...v);
  ins("INSERT OR IGNORE INTO countries VALUES ('EG','مصر','Egypt','EGP','+20',1,1,?,?)", NOW, NOW);
  ins("INSERT OR IGNORE INTO countries VALUES ('SA','السعودية','Saudi','SAR','+966',1,1,?,?)", NOW, NOW);
  ins('INSERT INTO categories (id,country_code,slug,name_ar,created_at,updated_at) VALUES (?,?,?,?,?,?)',
    'cat-eg-cars', 'EG', 'cars', 'عربيات', NOW, NOW);
  ins("INSERT INTO locations (id,country_code,parent_id,level,slug,name_ar,created_at,updated_at) VALUES (?,?,NULL,'adm1',?,?,?,?)",
    'region-EG', 'EG', 'region', 'المنطقة', NOW, NOW);
  ins("INSERT INTO locations (id,country_code,parent_id,level,slug,name_ar,created_at,updated_at) VALUES (?,?,?,'adm2',?,?,?,?)",
    'city-eg', 'EG', 'region-EG', 'capital', 'العاصمة', NOW, NOW);
  let phoneSeq = 0;
  for (const [id, cc] of [
    ['u-seller', 'EG'], ['u-fan', 'EG'], ['u-hidden', 'EG'],
    ['u-blocked', 'EG'], ['u-muted', 'EG'], ['u-sa', 'SA'],
  ]) {
    ins('INSERT INTO users (id,country_code,display_name,email,phone_e164,role,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)',
      id, cc, id, `${id}@test`, `+201000000${phoneSeq += 1}`, 'user', NOW, NOW);
  }
  return db;
}

function seed(db, id, { price = 100000, status = 'active', expires = NOW + DAY } = {}) {
  db.prepare(
    'INSERT INTO listings (id,country_code,seller_id,category_id,city_id,slug,title,description,title_norm,desc_norm,' +
    'price_minor,currency_code,price_type,status,attrs_json,sort_at,published_at,expires_at,created_at,updated_at) ' +
    'VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
  ).run(id, 'EG', 'u-seller', 'cat-eg-cars', 'city-eg', `slug-${id}`,
    'سيارة للبيع', 'وصف كافٍ للإعلان هنا', normalizeArabic('سيارة للبيع'),
    normalizeArabic('وصف'), price, 'EGP', 'fixed', status,
    '{}', NOW, NOW, expires, NOW, NOW);
}
function schedule(db, id, listing, { pct = 10, floor = 50000, due = NOW - 1000 } = {}) {
  db.prepare(
    'INSERT INTO price_drop_schedules (id,country_code,listing_id,user_id,pct,interval_days,' +
    'floor_price_minor,status,next_drop_at,drops_json,created_at,updated_at) ' +
    "VALUES (?,?,?,?,?,7,?,'active',?,'[]',?,?)",
  ).run(id, 'EG', listing, 'u-seller', pct, floor, due, NOW, NOW);
}
const fav = (db, user, listing, cc = 'EG') => db.prepare(
  'INSERT INTO favorites (user_id,listing_id,country_code,created_at) VALUES (?,?,?,?)',
).run(user, listing, cc, NOW);
const envFor = (db) => ({ DB: d1Shim(db), SESSION_SIGNING_KEY: KEY, DEFAULT_COUNTRY: 'EG' });
const sweep = (db, now = NOW) => runPriceDropSweep(
  d1Shim(db), (i) => notifyUser(envFor(db), d1Shim(db), i), now);
const one = (db, sql, ...v) => db.prepare(sql).get(...v);

test('pure helpers: floor, rounding, >=1% gate', () => {
  assert.equal(nextScheduledPrice(100000, 10, 50000), 90000);
  assert.equal(nextScheduledPrice(52000, 10, 50000), 50000);
  assert.equal(nextScheduledPrice(50000, 10, 50000), null);
  assert.equal(nextScheduledPrice(101, 1, 1), 99);
  assert.equal(nextScheduledPrice('x', 10, 1), null);
  assert.equal(priceDropPct(100000, 90000), 10);
  assert.equal(priceDropPct(100000, 99900), 0);
  assert.equal(priceDropPct(100000, 100000), 0);
});

test('due schedule drops price once, advances, notifies eligible favoriters only', async () => {
  const db = makeDb();
  seed(db, 'l-1'); schedule(db, 's-1', 'l-1');
  fav(db, 'u-fan', 'l-1'); fav(db, 'u-hidden', 'l-1');
  fav(db, 'u-blocked', 'l-1'); fav(db, 'u-muted', 'l-1');
  fav(db, 'u-seller', 'l-1');
  db.prepare('INSERT INTO hidden_listings (user_id,listing_id,country_code,created_at) VALUES (?,?,?,?)')
    .run('u-hidden', 'l-1', 'EG', NOW);
  db.prepare('INSERT INTO blocks (blocker_id,blocked_id,country_code,created_at) VALUES (?,?,?,?)')
    .run('u-blocked', 'u-seller', 'EG', NOW);
  db.prepare(
    'INSERT INTO notification_mutes (user_id,country_code,scope,target_id,created_at) VALUES (?,?,?,?,?)',
  ).run('u-muted', 'EG', 'listing', 'l-1', NOW);

  const r = await sweep(db);
  assert.deepEqual(
    { due: r.due, dropped: r.dropped, notified: r.notified },
    { due: 1, dropped: 1, notified: 1 });
  assert.equal(one(db, 'SELECT price_minor FROM listings WHERE id=?', 'l-1').price_minor, 90000);
  const s = one(db, 'SELECT status,next_drop_at,drops_json FROM price_drop_schedules WHERE id=?', 's-1');
  assert.equal(s.status, 'active');
  assert.equal(s.next_drop_at, NOW + 7 * DAY);
  assert.equal(JSON.parse(s.drops_json).length, 1);
  const notes = db.prepare(
    "SELECT user_id,kind,category,params_json,deep_link FROM notifications WHERE kind='price_drop'",
  ).all();
  assert.equal(notes.length, 1);
  assert.equal(notes[0].user_id, 'u-fan');
  assert.equal(notes[0].category, 'price_alerts');
  assert.equal(notes[0].deep_link, '/listing/l-1');
  const params = JSON.parse(notes[0].params_json);
  assert.equal(params.pct, 10);
  assert.equal(params.old_price, 1000);
  assert.equal(params.new_price, 900);
  const text = renderNotificationText('price_drop', null, params, 'en');
  assert.match(text.body, /10%/);

  // Second sweep same tick: nothing due, no double drop/notify.
  const r2 = await sweep(db);
  assert.equal(r2.due, 0);
  assert.equal(one(db, 'SELECT price_minor FROM listings WHERE id=?', 'l-1').price_minor, 90000);
});

test('floor completes, expired defers, sold pauses', async () => {
  const db = makeDb();
  seed(db, 'l-floor', { price: 52000 }); schedule(db, 's-floor', 'l-floor');
  seed(db, 'l-exp', { expires: NOW - 1000 }); schedule(db, 's-exp', 'l-exp');
  seed(db, 'l-sold', { status: 'sold' }); schedule(db, 's-sold', 'l-sold');
  const r = await sweep(db);
  assert.equal(r.dropped, 1);
  assert.equal(r.completed, 1);
  assert.equal(r.deferred, 1);
  assert.equal(r.paused, 1);
  assert.equal(one(db, 'SELECT price_minor FROM listings WHERE id=?', 'l-floor').price_minor, 50000);
  assert.equal(one(db, 'SELECT status FROM price_drop_schedules WHERE id=?', 's-floor').status, 'completed');
  const exp = one(db, 'SELECT status,next_drop_at FROM price_drop_schedules WHERE id=?', 's-exp');
  assert.equal(exp.status, 'active');
  assert.ok(exp.next_drop_at > NOW);
  assert.equal(one(db, 'SELECT price_minor FROM listings WHERE id=?', 'l-exp').price_minor, 100000);
  assert.equal(one(db, 'SELECT status FROM price_drop_schedules WHERE id=?', 's-sold').status, 'paused');
});

test('manual >=1% price edit notifies favoriters; tiny edit does not', async () => {
  const db = makeDb();
  seed(db, 'l-1'); fav(db, 'u-fan', 'l-1');
  const sid = crypto.randomUUID();
  const tok = await signSessionJwt(
    { sub: 'u-seller', country: 'EG', role: 'user', sid }, KEY, { nowMs: NOW });
  db.prepare(
    'INSERT INTO sessions (id,user_id,token_hash,refresh_hash,created_at,last_used_at,expires_at) VALUES (?,?,?,?,?,?,?)',
  ).run(sid, 'u-seller', await sha256Hex(tok), await sha256Hex(`${tok}:r`),
    NOW, NOW, NOW + DAY);
  const put = async (price_minor) => {
    const req = new Request('https://api.invalid/api/listings/l-1', {
      method: 'PUT',
      headers: { authorization: `Bearer ${tok}`, 'content-type': 'application/json' },
      body: JSON.stringify({ price_minor }),
    });
    const res = await handleListingsRoute(req, envFor(db), new URL(req.url));
    assert.equal(res.status, 200, await res.clone().text());
  };
  await put(99900); // 0.1% noise
  assert.equal(one(db, "SELECT COUNT(*) AS n FROM notifications WHERE kind='price_drop'").n, 0);
  await put(80000); // real drop
  const notes = db.prepare(
    "SELECT user_id,params_json FROM notifications WHERE kind='price_drop'",
  ).all();
  assert.equal(notes.length, 1);
  assert.equal(notes[0].user_id, 'u-fan');
  assert.equal(JSON.parse(notes[0].params_json).pct, 20);
});

test('notifyPriceDrop is fail-soft on malformed input', async () => {
  const db = makeDb();
  const r = await notifyPriceDrop(d1Shim(db), async () => ({ status: 'sent' }),
    { listingId: '', sellerId: 'u-seller', country: 'EG', oldMinor: 100, newMinor: 50 });
  assert.deepEqual(r, { sent: 0, duplicates: 0, skipped: 0,
    target_sent: 0, target_duplicates: 0, target_skipped: 0 });
});
