// Post-787 bundled audit (Ahmed asked for bigger PRs): the same
// dead-row cap class fixed in #785-#787 still lived in the three
// remaining open-row caps whose mine lists hide blocked
// counterparties. A reservation/rental/receipt with a since-blocked
// counterparty is invisible in both clients (web + Android + iOS
// share these server routes), its id never surfaces there to
// cancel it, and the respond routes refuse blocked pairs -- yet it
// filled the cap until expiry:
//   1. reservation open cap (10, groupb create vs phase4-trade mine)
//   2. rental pending cap (10, phase4-trade create vs mine)
//   3. deal-receipt open cap (5, phase4-offers create vs mine); its
//      count also had no country_code, so receipts left behind in a
//      previous account country filled this country's cap.
// Caps now count only rows the mine surface can show, in the
// actor's country; live rows still cap exactly. Real SQLite + real
// migrations, route-level. No payments, no migration, no deletion.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { handleRequest } from '../src/index.ts';
import { signSessionJwt, sha256Hex } from '../src/auth.mjs';

const KEY = 'test-signing-key-post788-blocked-caps';
const DAY = 86_400_000;
let currentDb = null;
const dateOnly = (offsetDays) =>
  new Date(Date.now() + offsetDays * DAY).toISOString().slice(0, 10);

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
        for (const s of statements) out.push(await s.run());
        db.exec('COMMIT');
      } catch (err) {
        db.exec('ROLLBACK');
        throw err;
      }
      return out;
    },
  };
}

function makeDb() {
  const db = new DatabaseSync(':memory:');
  currentDb = db;
  for (const f of readdirSync(new URL('../migrations/', import.meta.url))
    .filter((x) => x.endsWith('.sql')).sort()) {
    db.exec(readFileSync(
      new URL(`../migrations/${f}`, import.meta.url), 'utf8'));
  }
  const now = Date.now();
  const ins = (sql, ...v) => db.prepare(sql).run(...v);
  ins("INSERT OR IGNORE INTO countries VALUES ('EG','Egypt','Egypt','EGP','+20',1,1,?,?)",
    now, now);
  ins("INSERT OR IGNORE INTO countries VALUES ('SA','Saudi','Saudi','SAR','+966',1,1,?,?)",
    now, now);
  for (const cc of ['EG', 'SA']) {
    ins('INSERT OR IGNORE INTO categories (id,country_code,slug,name_ar,created_at,updated_at) VALUES (?,?,?,?,?,?)',
      `cat-${cc.toLowerCase()}-cars`, cc, 'cars', 'سيارات', now, now);
    ins("INSERT OR IGNORE INTO locations (id,country_code,parent_id,level,slug,name_ar,created_at,updated_at) VALUES (?,?,NULL,'adm1',?,?,?,?)",
      `region-${cc.toLowerCase()}`, cc, `region-${cc.toLowerCase()}`,
      `region-${cc.toLowerCase()}`, now, now);
    ins("INSERT OR IGNORE INTO locations (id,country_code,parent_id,level,slug,name_ar,created_at,updated_at) VALUES (?,?,?,'adm2','cairo','القاهرة',?,?)",
      `city-${cc.toLowerCase()}`, cc, `region-${cc.toLowerCase()}`, now, now);
  }
  return db;
}

let userSeq = 0;
function seedUser(db, id, country = 'EG') {
  const now = Date.now();
  userSeq += 1;
  db.prepare(
    'INSERT INTO users (id,country_code,display_name,email,phone_e164,' +
    'status,email_verified_at,created_at,updated_at,deleted_at) ' +
    'VALUES (?,?,?,?,?,?,?,?,?,?)',
  ).run(id, country, id, `${id}@test.invalid`,
    `+2010${String(1000000 + userSeq)}`, 'active', now - 60 * DAY,
    now - 60 * DAY, now, null);
}

function seedListing(db, id, sellerId, { country = 'EG', attrs = {} } = {}) {
  const now = Date.now();
  const cols = db.prepare(
    "SELECT name FROM pragma_table_info('listings')").all()
    .map((r) => r.name);
  const base = {
    id, country_code: country, seller_id: sellerId,
    category_id: `cat-${country.toLowerCase()}-cars`,
    city_id: `city-${country.toLowerCase()}`, slug: id,
    title: `Listing ${id}`, description: `Desc ${id}`,
    title_norm: `listing ${id}`, desc_norm: `desc ${id}`,
    price_minor: 100000, currency_code: country === 'SA' ? 'SAR' : 'EGP',
    status: 'active', attrs_json: JSON.stringify(attrs),
    sort_at: now, published_at: now - DAY,
    expires_at: now + 30 * DAY, created_at: now - DAY, updated_at: now,
    deleted_at: null,
  };
  const keys = Object.keys(base).filter((k) => cols.includes(k));
  db.prepare(
    `INSERT INTO listings (${keys.join(',')}) VALUES (${keys.map(() => '?').join(',')})`,
  ).run(...keys.map((k) => base[k]));
}

function block(db, blocker, blocked, country = 'EG') {
  db.prepare('INSERT INTO blocks VALUES (?,?,?,?,?)')
    .run(blocker, blocked, country, null, Date.now());
}

const makeEnv = (db) => ({
  DB: d1Shim(db), SESSION_SIGNING_KEY: KEY, DEFAULT_COUNTRY: 'EG',
  PUBLIC_SITE_URL: 'https://example.invalid',
});
async function auth(sub, country = 'EG') {
  const sid = crypto.randomUUID();
  const now = Date.now();
  const tok = await signSessionJwt(
    { sub, country, role: 'user', sid }, KEY, { nowMs: now });
  currentDb.prepare(
    'INSERT INTO sessions (id,user_id,token_hash,refresh_hash,created_at,last_used_at,expires_at) VALUES (?,?,?,?,?,?,?)',
  ).run(sid, sub, await sha256Hex(tok),
    await sha256Hex(tok + ':refresh'), now, now, now + DAY);
  return {
    authorization: `Bearer ${tok}`,
    'content-type': 'application/json',
  };
}
const call = async (env, method, path, headers, body) => {
  const res = await handleRequest(new Request(`https://api.invalid${path}`, {
    method, headers,
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  }), env);
  return { status: res.status, body: await res.json().catch(() => null) };
};

// --- reservations (open cap 10) -------------------------------------
function seedReservations(db, buyer, count, blocked) {
  const now = Date.now();
  for (let i = 0; i < count; i++) {
    seedUser(db, `rs-seller-${i}`);
    seedListing(db, `rs-lst-${i}`, `rs-seller-${i}`);
    if (blocked) block(db, buyer, `rs-seller-${i}`);
    db.prepare(
      'INSERT INTO listing_reservations (id,country_code,listing_id,' +
      'buyer_id,seller_id,hold_hours,message,status,expires_at,' +
      'created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)',
    ).run(`rs-${i}`, 'EG', `rs-lst-${i}`, buyer, `rs-seller-${i}`, 48, '',
      'requested', now + DAY, now - DAY, now - DAY);
  }
}

test('reservations: 10 blocked-seller rows do not fill the open cap',
  async () => {
    const db = makeDb(); const env = makeEnv(db);
    seedUser(db, 'buyer-eg'); seedUser(db, 'seller-eg');
    seedListing(db, 'lst-fresh', 'seller-eg');
    seedReservations(db, 'buyer-eg', 10, true);
    const buyer = await auth('buyer-eg');
    const mine = await call(env, 'GET', '/api/reservations/mine', buyer);
    assert.equal(mine.body.items.length, 0, JSON.stringify(mine.body));
    const res = await call(env, 'POST',
      '/api/listings/lst-fresh/reserve-request', buyer, { hold_hours: 48 });
    assert.equal(res.status, 201, JSON.stringify(res.body));
  });

test('reservations: 10 live rows still fill the open cap', async () => {
  const db = makeDb(); const env = makeEnv(db);
  seedUser(db, 'buyer-eg'); seedUser(db, 'seller-eg');
  seedListing(db, 'lst-fresh', 'seller-eg');
  seedReservations(db, 'buyer-eg', 10, false);
  const buyer = await auth('buyer-eg');
  const res = await call(env, 'POST',
    '/api/listings/lst-fresh/reserve-request', buyer, { hold_hours: 48 });
  assert.equal(res.status, 429, JSON.stringify(res.body));
  assert.equal(res.body.code ?? res.body.error, 'reserve_open_limit');
});

// --- rentals (pending cap 10) ---------------------------------------
const RENTAL_ATTRS = {
  listing_mode: 'rental',
  rental_terms: { price_per_day_minor: 150000, min_days: 1, max_days: 30 },
};
function seedRentals(db, renter, count, blocked) {
  const now = Date.now();
  for (let i = 0; i < count; i++) {
    seedUser(db, `rt-owner-${i}`);
    seedListing(db, `rt-lst-${i}`, `rt-owner-${i}`,
      { attrs: RENTAL_ATTRS });
    if (blocked) block(db, `rt-owner-${i}`, renter);
    db.prepare(
      'INSERT INTO rental_requests (id,country_code,listing_id,' +
      'listing_title,renter_id,owner_id,start_date,end_date,days,' +
      'price_per_day_minor,total_estimate_minor,currency_code,status,' +
      'created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
    ).run(`rt-${i}`, 'EG', `rt-lst-${i}`, 'عربية للإيجار', renter,
      `rt-owner-${i}`, dateOnly(10 + i * 2), dateOnly(11 + i * 2), 2,
      150000, 300000, 'EGP', 'requested', now - DAY, now - DAY);
  }
}

test('rentals: 10 blocked-owner rows do not fill the pending cap',
  async () => {
    const db = makeDb(); const env = makeEnv(db);
    seedUser(db, 'renter-eg'); seedUser(db, 'owner-eg');
    seedListing(db, 'rent-fresh', 'owner-eg', { attrs: RENTAL_ATTRS });
    seedRentals(db, 'renter-eg', 10, true);
    const renter = await auth('renter-eg');
    const mine = await call(env, 'GET', '/api/rental-requests/mine', renter);
    assert.equal(mine.body.items.length, 0, JSON.stringify(mine.body));
    const res = await call(env, 'POST',
      '/api/listings/rent-fresh/rental-requests', renter,
      { start_date: dateOnly(2), end_date: dateOnly(3) });
    assert.equal(res.status, 201, JSON.stringify(res.body));
  });

test('rentals: 10 live rows still fill the pending cap', async () => {
  const db = makeDb(); const env = makeEnv(db);
  seedUser(db, 'renter-eg'); seedUser(db, 'owner-eg');
  seedListing(db, 'rent-fresh', 'owner-eg', { attrs: RENTAL_ATTRS });
  seedRentals(db, 'renter-eg', 10, false);
  const renter = await auth('renter-eg');
  const res = await call(env, 'POST',
    '/api/listings/rent-fresh/rental-requests', renter,
    { start_date: dateOnly(2), end_date: dateOnly(3) });
  assert.equal(res.status, 429, JSON.stringify(res.body));
  assert.equal(res.body.code ?? res.body.error, 'rental_pending_limit');
});

// --- deal receipts (open cap 5) -------------------------------------
function seedReceipts(db, buyer, count, { blocked = false } = {}) {
  const now = Date.now();
  for (let i = 0; i < count; i++) {
    seedUser(db, `rc-seller-${i}`);
    seedListing(db, `rc-lst-${i}`, `rc-seller-${i}`);
    if (blocked) block(db, buyer, `rc-seller-${i}`);
    db.prepare(
      'INSERT INTO deal_receipts (id,country_code,listing_id,' +
      'listing_title,seller_id,buyer_id,initiator_id,asking_price_minor,' +
      'final_price_minor,condition,currency_code,status,code_hash,' +
      'expires_at,created_at,updated_at) ' +
      'VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
    ).run(`rc-${i}`, 'EG', `rc-lst-${i}`, `Listing rc-lst-${i}`,
      `rc-seller-${i}`, buyer, buyer, 100000, 90000, 'good', 'EGP',
      'pending', 'x'.repeat(64), now + 7 * DAY, now - DAY, now - DAY);
  }
}
const createReceipt = (env, headers) => call(env, 'POST',
  '/api/listings/lst-fresh/deal-receipt', headers,
  { counterparty_id: 'seller-eg', final_price: 900, condition: 'good' });

test('receipts: 5 blocked-counterparty rows do not fill the open cap',
  async () => {
    const db = makeDb(); const env = makeEnv(db);
    seedUser(db, 'buyer-eg'); seedUser(db, 'seller-eg');
    seedListing(db, 'lst-fresh', 'seller-eg');
    seedReceipts(db, 'buyer-eg', 5, { blocked: true });
    const buyer = await auth('buyer-eg');
    const mine = await call(env, 'GET', '/api/deal-receipts/mine', buyer);
    assert.equal(mine.body.items.length, 0, JSON.stringify(mine.body));
    const res = await createReceipt(env, buyer);
    assert.equal(res.status, 200, JSON.stringify(res.body));
  });

test('receipts: 5 live rows still fill the open cap', async () => {
  const db = makeDb(); const env = makeEnv(db);
  seedUser(db, 'buyer-eg'); seedUser(db, 'seller-eg');
  seedListing(db, 'lst-fresh', 'seller-eg');
  seedReceipts(db, 'buyer-eg', 5);
  const buyer = await auth('buyer-eg');
  const res = await createReceipt(env, buyer);
  assert.equal(res.status, 422, JSON.stringify(res.body));
  assert.equal(res.body.code ?? res.body.error, 'receipt_too_many_open');
});

test('receipts: previous-country rows do not fill this country cap',
  async () => {
    const db = makeDb(); const env = makeEnv(db);
    seedUser(db, 'buyer-eg');
    seedReceipts(db, 'buyer-eg', 5);
    // Account country transfer EG -> SA: the EG receipts stay behind
    // invisible, exactly like collections before an account transfer.
    db.prepare("UPDATE users SET country_code = 'SA' WHERE id = 'buyer-eg'")
      .run();
    seedUser(db, 'seller-sa', 'SA');
    seedListing(db, 'lst-sa', 'seller-sa', { country: 'SA' });
    const buyer = await auth('buyer-eg', 'SA');
    const res = await call(env, 'POST',
      '/api/listings/lst-sa/deal-receipt', buyer,
      { counterparty_id: 'seller-sa', final_price: 900, condition: 'good' });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(res.body.country_code, 'SA');
  });
