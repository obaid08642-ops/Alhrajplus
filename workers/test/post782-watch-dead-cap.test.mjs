// Post-781 audit: the watches create cap counted every watch row,
// including watches on sold/paused/deleted listings. The watches
// list (GET /api/watches, both clients) joins only active,
// non-deleted listings, so those rows are invisible and cannot be
// removed from any client surface -- a user whose 200 watched
// listings sold/expired over time was blocked forever with
// 422 row_cap while their visible watchlist was empty. The cap now
// counts only live watches (same join the list uses); 200 live
// watches still cap exactly as before.
// Real SQLite + real migrations, route-level.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { handleGapRoute } from '../src/gap-routes.ts';
import { normalizeArabic } from '../src/logic.mjs';
import { signSessionJwt, sha256Hex } from '../src/auth.mjs';

const KEY = 'test-signing-key-post782-watch-dead-cap';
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
  for (const [id, phone] of [['seller-eg', '+201000000782'],
    ['buyer-eg', '+201000000783']]) {
    ins('INSERT INTO users (id,country_code,display_name,email,phone_e164,email_verified_at,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)',
      id, 'EG', id, `${id}@test.invalid`, phone, now, now, now);
  }
  return db;
}

function seedListing(db, id, status) {
  const now = Date.now();
  db.prepare(
    'INSERT INTO listings (id,country_code,seller_id,category_id,city_id,slug,title,description,title_norm,desc_norm,price_minor,currency_code,status,attrs_json,expires_at,sort_at,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
  ).run(id, 'EG', 'seller-eg', 'cat-eg', 'city-eg', id,
    'عربية للبيع', 'وصف كافٍ للإعلان هنا',
    normalizeArabic('عربية للبيع'), 'وصف', 500000, 'EGP', status,
    '{}', now + 29 * DAY, now, now, now);
}

function seedWatches(db, count, status, active = 1) {
  const now = Date.now();
  for (let i = 0; i < count; i++) {
    const id = `eg-${status}-${i}`;
    seedListing(db, id, status);
    db.prepare(
      'INSERT INTO watches (id,user_id,listing_id,country_code,' +
      'target_price_minor,last_price_minor,active,created_at,updated_at) ' +
      'VALUES (?,?,?,?,?,?,?,?,?)',
    ).run(`watch-${id}`, 'buyer-eg', id, 'EG', null, 500000, active,
      now - DAY, now - DAY);
  }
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
const watch = async (env, headers, listingId) => {
  const res = await handleGapRoute(
    new Request('https://api.invalid/api/watches', {
      method: 'POST', headers,
      body: JSON.stringify({ listing_id: listingId }),
    }),
    env,
    new URL('https://api.invalid/api/watches'),
  );
  return { status: res.status, body: await res.json() };
};

test('watches on dead listings no longer fill the 200 cap', async () => {
  const db = makeDb(); const env = makeEnv(db);
  const buyer = await auth('buyer-eg');
  // 200 watched listings that have since sold: invisible in the
  // watchlist, unremovable from either client.
  seedWatches(db, 200, 'sold');
  seedListing(db, 'eg-fresh', 'active');
  const fresh = await watch(env, buyer, 'eg-fresh');
  assert.equal(fresh.status, 200, JSON.stringify(fresh.body));
  assert.equal(fresh.body.success, true);
});

test('inactive watch rows no longer fill the 200 cap', async () => {
  const db = makeDb(); const env = makeEnv(db);
  const buyer = await auth('buyer-eg');
  seedWatches(db, 200, 'active', 0);
  seedListing(db, 'eg-fresh', 'active');
  const fresh = await watch(env, buyer, 'eg-fresh');
  assert.equal(fresh.status, 200, JSON.stringify(fresh.body));
  assert.equal(fresh.body.success, true);
});

test('200 live watches still cap', async () => {
  const db = makeDb(); const env = makeEnv(db);
  const buyer = await auth('buyer-eg');
  seedWatches(db, 200, 'active');
  seedListing(db, 'eg-fresh', 'active');
  const fresh = await watch(env, buyer, 'eg-fresh');
  assert.equal(fresh.status, 422, JSON.stringify(fresh.body));
});
