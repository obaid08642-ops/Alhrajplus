// Post-783 audit: the collection items cap (100) counted every
// collection_items row, including items whose listing has since
// sold/paused/expired/been deleted. The collection view (both
// clients) joins only active, non-deleted, non-expired listings,
// so those items are invisible and their ids never reach a client
// surface to remove -- a collection whose 100 listings sold over
// time was blocked forever with 409 collection_full while its
// visible listings were empty. The cap now counts only live items
// (same join the view uses); 100 live items still cap exactly.
// Real SQLite + real migrations, route-level.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { handleRequest } from '../src/index.ts';
import { normalizeArabic } from '../src/logic.mjs';
import { signSessionJwt, sha256Hex } from '../src/auth.mjs';

const KEY = 'test-signing-key-post784-collection-dead-cap';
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
  for (const [id, phone] of [['seller-eg', '+201000000784'],
    ['owner-eg', '+201000000785']]) {
    ins('INSERT INTO users (id,country_code,display_name,email,phone_e164,email_verified_at,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)',
      id, 'EG', id, `${id}@test.invalid`, phone, now, now, now);
  }
  ins('INSERT INTO shared_collections (id,country_code,owner_id,title,created_at,updated_at) VALUES (?,?,?,?,?,?)',
    'coll-eg', 'EG', 'owner-eg', 'مجموعة العربيات', now, now);
  ins('INSERT INTO collection_members (collection_id,country_code,user_id,joined_at) VALUES (?,?,?,?)',
    'coll-eg', 'EG', 'owner-eg', now);
  return db;
}

function seedListing(db, id, status, over = {}) {
  const now = Date.now();
  db.prepare(
    'INSERT INTO listings (id,country_code,seller_id,category_id,city_id,slug,title,description,title_norm,desc_norm,price_minor,currency_code,status,attrs_json,expires_at,deleted_at,sort_at,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
  ).run(id, 'EG', 'seller-eg', 'cat-eg', 'city-eg', id,
    'عربية للبيع', 'وصف كافٍ للإعلان هنا',
    normalizeArabic('عربية للبيع'), 'وصف', 500000, 'EGP', status,
    '{}', over.expires_at ?? now + 29 * DAY, over.deleted_at ?? null,
    now, now, now);
}

function seedItems(db, count, status, over = {}) {
  const now = Date.now();
  for (let i = 0; i < count; i++) {
    const id = `eg-${status}-${i}`;
    seedListing(db, id, status, over);
    db.prepare(
      'INSERT INTO collection_items (collection_id,country_code,' +
      'listing_id,added_by,added_at) VALUES (?,?,?,?,?)',
    ).run('coll-eg', 'EG', id, 'owner-eg', now - DAY);
  }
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
const addItem = async (env, headers, listingId) => {
  const res = await handleRequest(
    new Request('https://api.invalid/api/collections/coll-eg/items', {
      method: 'POST', headers,
      body: JSON.stringify({ listing_id: listingId }),
    }), env);
  return { status: res.status, body: await res.json() };
};

test('items on sold listings no longer fill the 100 cap', async () => {
  const db = makeDb(); const env = makeEnv(db);
  const owner = await auth('owner-eg');
  // 100 collected listings that have since sold: invisible in the
  // collection view, unremovable from either client.
  seedItems(db, 100, 'sold');
  seedListing(db, 'eg-fresh', 'active');
  const fresh = await addItem(env, owner, 'eg-fresh');
  assert.equal(fresh.status, 200, JSON.stringify(fresh.body));
  assert.equal(fresh.body.listings.length, 1);
});

test('items on expired/deleted listings no longer fill the cap', async () => {
  const db = makeDb(); const env = makeEnv(db);
  const owner = await auth('owner-eg');
  const now = Date.now();
  seedItems(db, 50, 'active', { expires_at: now - DAY });
  for (let i = 0; i < 50; i++) {
    const id = `eg-deleted-${i}`;
    seedListing(db, id, 'active', { deleted_at: now - DAY });
    db.prepare(
      'INSERT INTO collection_items (collection_id,country_code,' +
      'listing_id,added_by,added_at) VALUES (?,?,?,?,?)',
    ).run('coll-eg', 'EG', id, 'owner-eg', now - DAY);
  }
  seedListing(db, 'eg-fresh', 'active');
  const fresh = await addItem(env, owner, 'eg-fresh');
  assert.equal(fresh.status, 200, JSON.stringify(fresh.body));
  assert.equal(fresh.body.listings.length, 1);
});

test('100 live items still cap', async () => {
  const db = makeDb(); const env = makeEnv(db);
  const owner = await auth('owner-eg');
  seedItems(db, 100, 'active');
  seedListing(db, 'eg-fresh', 'active');
  const fresh = await addItem(env, owner, 'eg-fresh');
  assert.equal(fresh.status, 409, JSON.stringify(fresh.body));
});
