// Post-780 audit: reserve-request create excluded expired rows
// from the held check and the open cap (expires_at > now), but
// never expired the buyer's own stale 'requested'/'reserved' row
// on the same listing. The partial unique index uq_reservation_open
// (buyer_id, listing_id) WHERE status IN ('requested','reserved')
// has no expiry, so the insert conflicted forever with
// 409 reserve_already_open until the buyer happened to open the
// reservations list (the lazy-expire path in phase4-trade).
// Create now expires the buyer's own stale row on this listing
// first (same condition); a live open row still conflicts.
// Real SQLite + real migrations, route-level.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { handleGroupBRoute } from '../src/groupb-routes.ts';
import { normalizeArabic } from '../src/logic.mjs';
import { signSessionJwt, sha256Hex } from '../src/auth.mjs';

const KEY = 'test-signing-key-post781-reserve-stale';
const DAY = 86_400_000;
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
      for (const s of statements) out.push(await s.run());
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
  ins('INSERT INTO categories (id,country_code,slug,name_ar,created_at,updated_at) VALUES (?,?,?,?,?,?)',
    'cat-eg', 'EG', 'vehicles', 'مركبات', now, now);
  ins('INSERT INTO locations (id,country_code,parent_id,level,slug,name_ar,created_at,updated_at) VALUES (?,?,NULL,?,?,?,?,?)',
    'region-eg', 'EG', 'adm1', 'region', 'المنطقة', now, now);
  ins('INSERT INTO locations (id,country_code,parent_id,level,slug,name_ar,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)',
    'city-eg', 'EG', 'region-eg', 'adm2', 'cairo', 'القاهرة', now, now);
  for (const [id, phone] of [['seller-eg', '+201000000781'],
    ['buyer-eg', '+201000000782']]) {
    ins('INSERT INTO users (id,country_code,display_name,email,phone_e164,email_verified_at,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)',
      id, 'EG', id, `${id}@test.invalid`, phone, now, now, now);
  }
  ins('INSERT INTO listings (id,country_code,seller_id,category_id,city_id,slug,title,description,title_norm,desc_norm,price_minor,currency_code,status,attrs_json,expires_at,sort_at,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
    'eg-1', 'EG', 'seller-eg', 'cat-eg', 'city-eg', 'eg-1',
    'عربية للبيع', 'وصف كافٍ للإعلان هنا',
    normalizeArabic('عربية للبيع'), 'وصف', 500000, 'EGP', 'active',
    '{}', now + 29 * DAY, now, now, now);
  return db;
}

const makeEnv = (db) => ({
  DB: d1Shim(db), SESSION_SIGNING_KEY: KEY, DEFAULT_COUNTRY: 'EG',
});
async function auth(sub) {
  const sid = crypto.randomUUID();
  const now = Date.now();
  const tok = await signSessionJwt(
    { sub, country: 'EG', role: 'user', sid }, KEY, { nowMs: now });
  currentDb.prepare(
    'INSERT INTO sessions (id,user_id,token_hash,refresh_hash,created_at,last_used_at,expires_at) VALUES (?,?,?,?,?,?,?)',
  ).run(sid, sub, await sha256Hex(tok),
    await sha256Hex(tok + ':refresh'), now, now, now + DAY);
  return {
    authorization: `Bearer ${tok}`,
    'content-type': 'application/json',
  };
}
const create = async (env, headers) => {
  const res = await handleGroupBRoute(
    new Request('https://api.invalid/api/listings/eg-1/reserve-request', {
      method: 'POST', headers,
      body: JSON.stringify({ hold_hours: 48 }),
    }),
    env,
    new URL('https://api.invalid/api/listings/eg-1/reserve-request'),
  );
  return { status: res.status, body: await res.json() };
};

function seedReservation(db, id, status, expiresAt) {
  const now = Date.now();
  db.prepare(
    'INSERT INTO listing_reservations (id,country_code,listing_id,' +
    'buyer_id,seller_id,hold_hours,message,status,expires_at,' +
    'created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)',
  ).run(id, 'EG', 'eg-1', 'buyer-eg', 'seller-eg', 48, '', status,
    expiresAt, now - 3 * DAY, now - 3 * DAY);
}

test('stale requested reservation no longer blocks a fresh request',
  async () => {
    const db = makeDb(); const env = makeEnv(db);
    const buyer = await auth('buyer-eg');
    // Unanswered request whose 48h window passed, list never opened.
    seedReservation(db, 'stale-req', 'requested', Date.now() - DAY);
    const fresh = await create(env, buyer);
    assert.equal(fresh.status, 201, JSON.stringify(fresh.body));
    assert.equal(fresh.body.status, 'requested');
    const stale = db.prepare(
      "SELECT status FROM listing_reservations WHERE id = 'stale-req'")
      .get();
    assert.equal(stale.status, 'expired');
  });

test('stale reserved hold no longer blocks a fresh request',
  async () => {
    const db = makeDb(); const env = makeEnv(db);
    const buyer = await auth('buyer-eg');
    seedReservation(db, 'stale-held', 'reserved', Date.now() - DAY);
    const fresh = await create(env, buyer);
    assert.equal(fresh.status, 201, JSON.stringify(fresh.body));
    const stale = db.prepare(
      "SELECT status FROM listing_reservations WHERE id = 'stale-held'")
      .get();
    assert.equal(stale.status, 'expired');
  });

test('live open reservation still conflicts', async () => {
  const db = makeDb(); const env = makeEnv(db);
  const buyer = await auth('buyer-eg');
  seedReservation(db, 'live-req', 'requested', Date.now() + DAY);
  const fresh = await create(env, buyer);
  assert.equal(fresh.status, 409, JSON.stringify(fresh.body));
  const live = db.prepare(
    "SELECT status FROM listing_reservations WHERE id = 'live-req'").get();
  assert.equal(live.status, 'requested');
});
