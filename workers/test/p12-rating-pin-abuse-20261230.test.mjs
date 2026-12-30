// P12 U-021/U-097 abuse gates: delivery PIN (atomic attempt cap under
// parallel guessing, mint cooldown, expiry, one-time), blind rating
// (hidden until both/deadline, author-only edit/delete with aggregate
// sync), public list deadline-reveal + items pagination truth.
// Real SQLite + every real migration + D1 shim, EG/SA isolation.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { handlePhase4OffersRoute } from '../src/phase4-offers.ts';
import { handleEngagementRoute } from '../src/engagement-routes.ts';
import { normalizeArabic } from '../src/logic.mjs';
import { signSessionJwt, sha256Hex } from '../src/auth.mjs';

const KEY = 'test-signing-key-p12-rating-pin-abuse-gate';
let currentDb = null;
async function mintSession(sub, country, role = 'user') {
  const sid = crypto.randomUUID();
  const now = Date.now();
  const tok = await signSessionJwt({ sub, country, role, sid }, KEY, { nowMs: now });
  try {
    currentDb?.prepare(
      'INSERT INTO sessions (id,user_id,token_hash,refresh_hash,created_at,last_used_at,expires_at) VALUES (?,?,?,?,?,?,?)',
    ).run(sid, sub, await sha256Hex(tok), await sha256Hex(tok + ':refresh'),
      now, now, now + 86400000);
  } catch { /* ghost */ }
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
  for (const [id, cc] of [['cat-eg', 'EG'], ['cat-sa', 'SA']]) {
    ins('INSERT INTO categories (id,country_code,parent_id,slug,name_ar,created_at,updated_at) VALUES (?,?,NULL,?,?,?,?)',
      id, cc, 'vehicles', 'مركبات', now, now);
  }
  for (const [id, cc, slug] of [['city-cairo', 'EG', 'cairo'], ['city-riyadh', 'SA', 'riyadh']]) {
    ins("INSERT INTO locations (id,country_code,parent_id,level,slug,name_ar,created_at,updated_at) VALUES (?,?,NULL,'adm1',?,?,?,?)",
      `region-${id}`, cc, `region-${id}`, `region-${id}`, now, now);
    ins("INSERT INTO locations (id,country_code,parent_id,level,slug,name_ar,created_at,updated_at) VALUES (?,?,?,'adm2',?,?,?,?)",
      id, cc, `region-${id}`, slug, slug, now, now);
  }
  for (const [id, cc] of [['u-eg', 'EG'], ['u-eg2', 'EG'], ['u-eg3', 'EG'],
    ['u-sa', 'SA'], ['u-sa2', 'SA']]) {
    ins('INSERT INTO users (id,country_code,display_name,role,created_at,updated_at) VALUES (?,?,?,?,?,?)',
      id, cc, id, 'user', now, now);
  }
  seedListing(db, { id: 'eg-1' });
  seedListing(db, { id: 'eg-2', title: 'سيارة هيونداي للبيع' });
  return db;
}
function seedListing(db, over = {}) {
  const now = Date.now();
  const row = {
    id: 'eg-1', country_code: 'EG', seller_id: 'u-eg', category_id: 'cat-eg',
    city_id: 'city-cairo', title: 'موتوسيكل هوندا للبيع', status: 'active',
    currency_code: 'EGP', expires_at: now + 3600_000, created_at: now, ...over,
  };
  db.prepare(
    'INSERT INTO listings (id,country_code,seller_id,category_id,city_id,slug,title,description,' +
    'title_norm,desc_norm,price_minor,currency_code,price_type,status,sort_at,published_at,' +
    'expires_at,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
  ).run(row.id, row.country_code, row.seller_id, row.category_id, row.city_id, row.id,
    row.title, 'وصف', normalizeArabic(row.title), 'وصف', 100000, row.currency_code,
    'fixed', row.status, row.created_at, row.created_at, row.expires_at,
    row.created_at, row.created_at);
  return row;
}
const envWith = (db) => ({ DB: d1Shim(db), SESSION_SIGNING_KEY: KEY, DEFAULT_COUNTRY: 'EG' });
const auth = async (sub, country) => ({
  authorization: `Bearer ${await mintSession(sub, country)}`,
  'content-type': 'application/json',
});
const call = async (env, path, headers, body, method = 'POST') => {
  const url = new URL(`https://api.invalid${path}`);
  const init = {
    method, headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  };
  const res = await handlePhase4OffersRoute(req(path, init), env, url)
    ?? await handleEngagementRoute(req(path, init), env, url);
  assert.notEqual(res, null, path);
  return { status: res.status, body: await res.json() };
};
async function confirmedDeal(env, seller, buyer, listingId = 'eg-1') {
  const deal = await call(env, `/api/listings/${listingId}/deal-confirmation`,
    seller, { counterparty_id: 'u-eg2', final_price: 1000, consent_public: true });
  assert.equal(deal.status, 200, JSON.stringify(deal.body));
  const ok = await call(env, `/api/deal-confirmations/${deal.body.id}/respond`,
    buyer, { action: 'confirm', final_price: 1000, consent_public: true });
  assert.equal(ok.body.status, 'confirmed', JSON.stringify(ok.body));
  return deal.body.id;
}
async function deliveredDeal(env, db, seller, buyer) {
  const dealId = await confirmedDeal(env, seller, buyer);
  const pin = await call(env, `/api/deal-confirmations/${dealId}/delivery-pin`, seller, {});
  assert.match(pin.body.pin, /^\d{6}$/);
  const done = await call(env, `/api/deal-confirmations/${dealId}/delivery-confirm`,
    buyer, { pin: pin.body.pin });
  assert.equal(done.body.delivered, true, JSON.stringify(done.body));
  return dealId;
}

test('PIN: parallel guessing capped at 5, cooldown, expiry, one-time', async () => {
  const db = makeDb(); const env = envWith(db);
  const seller = await auth('u-eg', 'EG');
  const buyer = await auth('u-eg2', 'EG');
  const dealId = await confirmedDeal(env, seller, buyer);
  const pin = await call(env, `/api/deal-confirmations/${dealId}/delivery-pin`, seller, {});
  assert.equal(pin.status, 200);
  assert.match(pin.body.pin, /^\d{6}$/);
  // Re-mint spam (either party) is cooled down while the pin is active.
  for (const who of [seller, buyer]) {
    const again = await call(env, `/api/deal-confirmations/${dealId}/delivery-pin`, who, {});
    assert.equal(again.status, 429);
    assert.equal(again.body.code, 'delivery_pin_cooldown');
  }
  // Creator cannot confirm own pin, and that consumes no attempt.
  const self = await call(env, `/api/deal-confirmations/${dealId}/delivery-confirm`,
    seller, { pin: pin.body.pin });
  assert.equal(self.status, 403);
  assert.equal(db.prepare('SELECT delivery_attempts AS n FROM deal_confirmations WHERE id=?')
    .get(dealId).n, 0);
  // 12 parallel wrong guesses: exactly 5 comparisons happen.
  const wrong = pin.body.pin === '000000' ? '111111' : '000000';
  const guesses = await Promise.all(Array.from({ length: 12 }, () =>
    call(env, `/api/deal-confirmations/${dealId}/delivery-confirm`, buyer, { pin: wrong })));
  assert.equal(guesses.filter((g) => g.status === 422).length, 5);
  assert.equal(guesses.filter((g) => g.status === 429).length, 7);
  assert.equal(db.prepare('SELECT delivery_attempts AS n FROM deal_confirmations WHERE id=?')
    .get(dealId).n, 5);
  // Even the correct pin is locked out now.
  const locked = await call(env, `/api/deal-confirmations/${dealId}/delivery-confirm`,
    buyer, { pin: pin.body.pin });
  assert.equal(locked.status, 429);
  // Locked pin re-mints instantly (recovery), then expiry bites.
  const pin2 = await call(env, `/api/deal-confirmations/${dealId}/delivery-pin`, seller, {});
  assert.equal(pin2.status, 200);
  db.prepare('UPDATE deal_confirmations SET delivery_pin_expires_at=? WHERE id=?')
    .run(Date.now() - 1000, dealId);
  const expired = await call(env, `/api/deal-confirmations/${dealId}/delivery-confirm`,
    buyer, { pin: pin2.body.pin });
  assert.equal(expired.status, 409);
  assert.equal(expired.body.code, 'delivery_pin_expired');
  // Fresh pin confirms once; replay is already-delivered, mint is closed.
  const pin3 = await call(env, `/api/deal-confirmations/${dealId}/delivery-pin`, seller, {});
  assert.equal(pin3.status, 200);
  const done = await call(env, `/api/deal-confirmations/${dealId}/delivery-confirm`,
    buyer, { pin: pin3.body.pin });
  assert.equal(done.body.delivered, true);
  const replay = await call(env, `/api/deal-confirmations/${dealId}/delivery-confirm`,
    buyer, { pin: pin3.body.pin });
  assert.equal(replay.body.already, true);
  const mintAfter = await call(env, `/api/deal-confirmations/${dealId}/delivery-pin`, seller, {});
  assert.equal(mintAfter.status, 409);
  // Cross-country party cannot touch the deal at all.
  const sa = await auth('u-sa2', 'SA');
  const foreign = await call(env, `/api/deal-confirmations/${dealId}/delivery-pin`, sa, {});
  assert.equal(foreign.status, 404);
});

test('blind: hidden until both, author edit/delete syncs aggregate', async () => {
  const db = makeDb(); const env = envWith(db);
  const seller = await auth('u-eg', 'EG');
  const buyer = await auth('u-eg2', 'EG');
  const stranger = await auth('u-eg3', 'EG');
  const dealId = await deliveredDeal(env, db, seller, buyer);
  const r1 = await call(env, `/api/deal-confirmations/${dealId}/blind-rating`,
    buyer, { stars: 2, comment: 'تأخر' });
  assert.equal(r1.body.status, 'hidden');
  // Public list: nothing counts or shows before reveal.
  let list = await call(env, '/api/sellers/u-eg/ratings?country=EG', {}, undefined, 'GET');
  assert.equal(list.body.aggregate.count, 0);
  assert.equal(list.body.items.length, 0);
  assert.equal(list.body.has_more, false);
  // Seller sees existence only, never stars/comment.
  const mine = await call(env, '/api/deal-ratings/mine', seller, undefined, 'GET');
  assert.equal('stars' in mine.body.items[0], false);
  assert.equal('comment' in mine.body.items[0], false);
  // Author edits own hidden rating; nobody else can edit/delete it.
  const edited = await call(env, `/api/deal-ratings/${r1.body.id}`, buyer,
    { stars: 3, comment: 'مقبول' }, 'PATCH');
  assert.equal(edited.status, 200);
  assert.equal(edited.body.stars, 3);
  assert.equal(edited.body.edited, true);
  for (const who of [seller, stranger]) {
    assert.equal((await call(env, `/api/deal-ratings/${r1.body.id}`, who,
      { stars: 5 }, 'PATCH')).status, 404);
    assert.equal((await call(env, `/api/deal-ratings/${r1.body.id}`, who,
      undefined, 'DELETE')).status, 404);
  }
  const sa = await auth('u-sa2', 'SA');
  assert.equal((await call(env, `/api/deal-ratings/${r1.body.id}`, sa,
    { stars: 5 }, 'PATCH')).status, 404);
  // Second side submits: both reveal, public copy + aggregate appear.
  const r2 = await call(env, `/api/deal-confirmations/${dealId}/blind-rating`,
    seller, { stars: 5, comment: 'مشتري جاد' });
  assert.equal(r2.body.revealed_now, true);
  list = await call(env, '/api/sellers/u-eg/ratings?country=EG', {}, undefined, 'GET');
  assert.equal(list.body.aggregate.count, 1);
  assert.equal(list.body.aggregate.average, 3);
  assert.equal(list.body.aggregate.distribution[3], 1);
  assert.equal(list.body.items_total, 1);
  assert.equal(list.body.items[0].stars, 3);
  // Author edits revealed rating: list, distribution and average move.
  const re = await call(env, `/api/deal-ratings/${r1.body.id}`, buyer,
    { stars: 1, comment: 'غيّرت رأيي' }, 'PATCH');
  assert.equal(re.status, 200);
  list = await call(env, '/api/sellers/u-eg/ratings?country=EG', {}, undefined, 'GET');
  assert.equal(list.body.aggregate.average, 1);
  assert.equal(list.body.aggregate.distribution[1], 1);
  assert.equal(list.body.aggregate.distribution[3], 0);
  assert.equal(list.body.items[0].stars, 1);
  // Legacy re-rate path edits the same row and stays in sync.
  const legacy = await call(env, '/api/sellers/u-eg/ratings', buyer,
    { listing_id: 'eg-1', stars: 4, body: 'أفضل' });
  assert.equal(legacy.status, 200);
  list = await call(env, '/api/sellers/u-eg/ratings?country=EG', {}, undefined, 'GET');
  assert.equal(list.body.aggregate.average, 4);
  assert.equal(list.body.items[0].stars, 4);
  // Author deletes: aggregate and list both drop it.
  const del = await call(env, `/api/deal-ratings/${r1.body.id}`, buyer, undefined, 'DELETE');
  assert.equal(del.status, 200);
  list = await call(env, '/api/sellers/u-eg/ratings?country=EG', {}, undefined, 'GET');
  assert.equal(list.body.aggregate.count, 0);
  assert.equal(list.body.aggregate.average, null);
  assert.equal(list.body.items.length, 0);
  // Seller-authored rating about the buyer is equally author-owned.
  assert.equal((await call(env, `/api/deal-ratings/${r2.body.id}`, buyer,
    undefined, 'DELETE')).status, 404);
  assert.equal((await call(env, `/api/deal-ratings/${r2.body.id}`, seller,
    undefined, 'DELETE')).status, 200);
});

test('blind: deadline reveal on public list + items pagination truth', async () => {
  const db = makeDb(); const env = envWith(db);
  const now = Date.now();
  const past = now - 15 * 86400000;
  db.prepare(`INSERT INTO deal_confirmations (id,country_code,listing_id,seller_id,buyer_id,
    initiator_id,final_price_minor,status,confirmed_at,delivered_at,created_at,updated_at)
    VALUES ('deal-old','EG','eg-1','u-eg','u-eg2','u-eg',100000,'confirmed',?,?,?,?)`)
    .run(past, past, past, past);
  db.prepare(`INSERT INTO deal_ratings (id,country_code,deal_id,listing_id,author_id,
    subject_id,role,stars,comment,status,window_closes_at,created_at,updated_at)
    VALUES ('dr-old','EG','deal-old','eg-1','u-eg2','u-eg','buyer',5,'ممتاز','hidden',?,?,?)`)
    .run(past + 14 * 86400000, past, past);
  // Before any party visits, the public list reveals the due rating.
  let list = await call(env, '/api/sellers/u-eg/ratings?country=EG', {}, undefined, 'GET');
  assert.equal(list.body.aggregate.count, 1);
  assert.equal(list.body.aggregate.average, 5);
  assert.equal(list.body.items.length, 1);
  assert.equal(db.prepare("SELECT status FROM deal_ratings WHERE id='dr-old'").get().status,
    'revealed');
  // 25 more visible legacy rows: has_more keys off items, not aggregate.
  for (let i = 0; i < 25; i += 1) {
    seedListing(db, { id: `eg-x${i}`, title: `إعلان ${i}` });
    db.prepare(`INSERT INTO seller_ratings (id,country_code,seller_id,buyer_id,listing_id,
      stars,body,status,created_at,updated_at)
      VALUES (?,'EG','u-eg','u-eg3',?,4,'','visible',?,?)`)
      .run(`sr-x${i}`, `eg-x${i}`, now - i * 1000, now - i * 1000);
  }
  list = await call(env, '/api/sellers/u-eg/ratings?country=EG&limit=20', {}, undefined, 'GET');
  assert.equal(list.body.items.length, 20);
  assert.equal(list.body.items_total, 26);
  assert.equal(list.body.has_more, true);
  assert.equal(list.body.aggregate.count, 1);
  const page2 = await call(env,
    '/api/sellers/u-eg/ratings?country=EG&limit=20&offset=20', {}, undefined, 'GET');
  assert.equal(page2.body.items.length, 6);
  assert.equal(page2.body.has_more, false);
});
