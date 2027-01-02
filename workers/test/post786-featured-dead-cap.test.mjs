// Post-785 audit: the earned-coins concurrent featured cap (3)
// counted every active listing whose boost window was still open,
// including listings whose own expiry had already passed (and demo
// rows marked after a boost). The coins surface's
// concurrent_featured_current and the seller dashboard's
// featured_active both exclude expired/demo rows, and an expired
// listing is invisible in search on web + Android + iOS, so a seller
// who boosted 3 listings shortly before they expired was told
// current=0 yet blocked with 409 concurrent_featured_limit until
// the boost windows ran out. The spend gate now counts only live
// featured listings (same predicate the surfaces report); 3 live
// featured listings still cap exactly and charge nothing. Earned
// coins only -- no payment surface. Real SQLite + real migrations,
// route-level.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { handleRequest } from '../src/index.ts';
import { signSessionJwt, sha256Hex } from '../src/auth.mjs';

const KEY = 'test-signing-key-post786-featured-dead-cap';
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
  ins('INSERT INTO users (id,country_code,display_name,email,phone_e164,email_verified_at,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)',
    'seller-eg', 'EG', 'seller-eg', 'seller-eg@test.invalid',
    '+201000000786', now - 60 * DAY, now - 60 * DAY, now);
  ins('INSERT OR IGNORE INTO categories (id,country_code,slug,name_ar,created_at,updated_at) VALUES (?,?,?,?,?,?)',
    'cat-eg-cars', 'EG', 'cars', 'سيارات', now, now);
  ins("INSERT OR IGNORE INTO locations (id,country_code,parent_id,level,slug,name_ar,created_at,updated_at) VALUES ('region-cairo','EG',NULL,'adm1','region-cairo','region-cairo',?,?)", now, now);
  ins("INSERT OR IGNORE INTO locations (id,country_code,parent_id,level,slug,name_ar,created_at,updated_at) VALUES ('city-cairo','EG','region-cairo','adm2','cairo','القاهرة',?,?)", now, now);
  // Earned referral balance only (never purchasable).
  ins("INSERT INTO coins_ledger (id,user_id,country_code,delta,balance_after,reason,idempotency_key,created_at) VALUES ('earn-1','seller-eg','EG',100,100,'referral','referral:seed-786',?)",
    now);
  return db;
}

function seedListing(db, id, { boosted = false, expired = false, demo = false } = {}) {
  const now = Date.now();
  const cols = db.prepare(
    "SELECT name FROM pragma_table_info('listings')").all()
    .map((r) => r.name);
  const base = {
    id, country_code: 'EG', seller_id: 'seller-eg',
    category_id: 'cat-eg-cars', city_id: 'city-cairo', slug: id, title: `Listing ${id}`,
    description: `Desc ${id}`, title_norm: `listing ${id}`,
    desc_norm: `desc ${id}`, price_minor: 100000, currency_code: 'EGP',
    status: 'active', attrs_json: '{}', sort_at: now,
    published_at: now - DAY,
    expires_at: expired ? now - 3600_000 : now + 30 * DAY,
    boost_kind: boosted ? 'boost' : null,
    boosted_until: boosted ? now + DAY : null,
    is_demo: demo ? 1 : 0,
    created_at: now - DAY, updated_at: now,
  };
  const keys = Object.keys(base).filter((k) => cols.includes(k));
  db.prepare(
    `INSERT INTO listings (${keys.join(',')}) VALUES (${keys.map(() => '?').join(',')})`,
  ).run(...keys.map((k) => base[k]));
}

const makeEnv = (db) => ({
  DB: d1Shim(db), SESSION_SIGNING_KEY: KEY, DEFAULT_COUNTRY: 'EG',
  PUBLIC_SITE_URL: 'https://example.invalid',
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
let spendSeq = 0;
const spend = async (env, headers, listingId) => {
  spendSeq += 1;
  const res = await handleRequest(
    new Request('https://api.invalid/api/coins/spend', {
      method: 'POST', headers,
      body: JSON.stringify({
        product_id: 'boost_24h', listing_id: listingId,
        idempotency_key: `post786-spend-${spendSeq}`,
      }),
    }), env);
  return { status: res.status, body: await res.json() };
};
const balance = (db) => db.prepare(
  'SELECT COALESCE(SUM(delta),0) AS b FROM coins_ledger WHERE user_id = ?',
).get('seller-eg').b;

test('expired featured listings no longer fill the concurrent cap', async () => {
  const db = makeDb(); const env = makeEnv(db);
  const seller = await auth('seller-eg');
  for (let i = 0; i < 3; i++) {
    seedListing(db, `lst-dead-${i}`, { boosted: true, expired: true });
  }
  seedListing(db, 'lst-fresh');
  const res = await spend(env, seller, 'lst-fresh');
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.equal(balance(db), 90);
});

test('demo featured rows do not eat live slots', async () => {
  const db = makeDb(); const env = makeEnv(db);
  const seller = await auth('seller-eg');
  for (let i = 0; i < 2; i++) {
    seedListing(db, `lst-live-${i}`, { boosted: true });
  }
  seedListing(db, 'lst-demo', { boosted: true, demo: true });
  seedListing(db, 'lst-fresh');
  const res = await spend(env, seller, 'lst-fresh');
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.equal(balance(db), 90);
});

test('3 live featured listings still cap and charge nothing', async () => {
  const db = makeDb(); const env = makeEnv(db);
  const seller = await auth('seller-eg');
  for (let i = 0; i < 3; i++) {
    seedListing(db, `lst-live-${i}`, { boosted: true });
  }
  seedListing(db, 'lst-fresh');
  const res = await spend(env, seller, 'lst-fresh');
  assert.equal(res.status, 409, JSON.stringify(res.body));
  assert.equal(balance(db), 100);
});
