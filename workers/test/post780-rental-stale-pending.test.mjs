// Post-779 audit: rental create counted every 'requested' row
// toward the 10-pending cap, including rows whose start_date had
// already passed -- rows the mine/respond paths lazily expire.
// A renter with 10 such stale requests got 429 rental_pending_limit
// on a fresh future request until they happened to open the list.
// Create now expires the renter's own stale requested rows first
// (same condition as expireRental); live pending rows still cap.
// Real SQLite + real migrations, route-level.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { handlePhase4TradeRoute } from '../src/phase4-trade.ts';
import { normalizeArabic } from '../src/logic.mjs';
import { signSessionJwt, sha256Hex } from '../src/auth.mjs';

const KEY = 'test-signing-key-post780-rental-stale';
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
  for (const [id, phone] of [['seller-eg', '+201000000780'],
    ['buyer-eg', '+201000000781']]) {
    ins('INSERT INTO users (id,country_code,display_name,email,phone_e164,email_verified_at,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)',
      id, 'EG', id, `${id}@test.invalid`, phone, now, now, now);
  }
  ins('INSERT INTO listings (id,country_code,seller_id,category_id,city_id,slug,title,description,title_norm,desc_norm,price_minor,currency_code,status,attrs_json,expires_at,sort_at,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
    'rent-eg-1', 'EG', 'seller-eg', 'cat-eg', 'city-eg', 'rent-eg-1',
    'عربية للإيجار', 'وصف كافٍ للإعلان هنا',
    normalizeArabic('عربية للإيجار'), 'وصف', 150000, 'EGP', 'active',
    JSON.stringify({
      listing_mode: 'rental',
      rental_terms: { price_per_day_minor: 150000, min_days: 1, max_days: 30 },
    }),
    now + 29 * DAY, now, now, now);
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
const bodyOf = async (res) => ({ status: res.status, body: await res.json() });
const create = async (env, headers, start, end) => bodyOf(
  await handlePhase4TradeRoute(
    new Request('https://api.invalid/api/listings/rent-eg-1/rental-requests', {
      method: 'POST', headers,
      body: JSON.stringify({ start_date: start, end_date: end }),
    }),
    env,
    new URL('https://api.invalid/api/listings/rent-eg-1/rental-requests'),
  ));

function seedRequested(db, prefix, startOffset) {
  const now = Date.now();
  for (let i = 0; i < 10; i += 1) {
    const start = dateOnly(startOffset + i * 2);
    const end = dateOnly(startOffset + i * 2 + 1);
    db.prepare(
      'INSERT INTO rental_requests (id,country_code,listing_id,' +
      'listing_title,renter_id,owner_id,start_date,end_date,days,' +
      'price_per_day_minor,total_estimate_minor,currency_code,status,' +
      'created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
    ).run(`${prefix}-${i}`, 'EG', 'rent-eg-1', 'عربية للإيجار',
      'buyer-eg', 'seller-eg', start, end, 2, 150000, 300000, 'EGP',
      'requested', now - DAY, now - DAY);
  }
}

test('stale requested rentals no longer fill the pending cap',
  async () => {
    const db = makeDb(); const env = makeEnv(db);
    const renter = await auth('buyer-eg');
    // 10 requested rows whose start dates all passed, never listed.
    seedRequested(db, 'stale', -30);
    const fresh = await create(env, renter, dateOnly(2), dateOnly(3));
    assert.equal(fresh.status, 201, JSON.stringify(fresh.body));
    assert.equal(fresh.body.status, 'requested');
    const stale = db.prepare(
      "SELECT COUNT(*) AS n FROM rental_requests WHERE id LIKE 'stale-%' " +
      "AND status = 'expired'").get();
    assert.equal(stale.n, 10);
  });

test('live requested rentals still fill the pending cap', async () => {
  const db = makeDb(); const env = makeEnv(db);
  const renter = await auth('buyer-eg');
  seedRequested(db, 'live', 10);
  const fresh = await create(env, renter, dateOnly(2), dateOnly(3));
  assert.equal(fresh.status, 429, JSON.stringify(fresh.body));
  const live = db.prepare(
    "SELECT COUNT(*) AS n FROM rental_requests WHERE id LIKE 'live-%' " +
    "AND status = 'requested'").get();
  assert.equal(live.n, 10);
});
