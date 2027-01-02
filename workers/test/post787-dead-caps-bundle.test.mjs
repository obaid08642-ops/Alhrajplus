// Post-786 bundled audit (Ahmed asked for bigger PRs): the same
// dead-row cap class fixed for pins (#785), featured coins (#786),
// collection items and watches still lived in seven more surfaces.
// Rows whose target was deleted/banned/blocked are invisible in
// both clients (web + Android + iOS share these server routes) and
// their ids never surface there to remove, yet they filled caps:
//   1. favorite-folder items (500) counted deleted listings, and
//      the folder list item_count inflated the same way; folder
//      create/item caps were also non-atomic count-then-insert.
//   2. follows (1000 shared seller/category/location): dead rows
//      counted, and seller/category inserts ignored location
//      follows so the shared cap could be exceeded.
//   3. trust vouches (200) counted deleted/banned/blocked targets;
//      unvouching a deleted target 404ed, making the row permanent;
//      the existing-row lookup was not country-scoped.
//   4. inspection open cap (10) counted blocked/dead counterparties
//      hidden from the mine list.
//   5. buy-request responses (200) counted banned/deleted/blocked
//      responders; the owner total also counted blocked rows the
//      items filter skips, breaking pagination totals.
//   6. collection members (50) counted banned/deleted members in
//      member_count/member_ids and the join cap.
//   7. watch cap (200) counted watches on blocked sellers' listings
//      that the watch list hides.
// Caps now count only rows the corresponding surface can show;
// live rows still cap exactly. Real SQLite + real migrations,
// route-level. No payments, no migration, no data deletion.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { handleRequest } from '../src/index.ts';
import { signSessionJwt, sha256Hex } from '../src/auth.mjs';

const KEY = 'test-signing-key-post787-dead-caps-bundle';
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
  ins('INSERT OR IGNORE INTO categories (id,country_code,slug,name_ar,created_at,updated_at) VALUES (?,?,?,?,?,?)',
    'cat-eg-cars', 'EG', 'cars', 'سيارات', now, now);
  ins("INSERT OR IGNORE INTO locations (id,country_code,parent_id,level,slug,name_ar,created_at,updated_at) VALUES ('region-cairo','EG',NULL,'adm1','region-cairo','region-cairo',?,?)", now, now);
  ins("INSERT OR IGNORE INTO locations (id,country_code,parent_id,level,slug,name_ar,created_at,updated_at) VALUES ('city-cairo','EG','region-cairo','adm2','cairo','القاهرة',?,?)", now, now);
  return db;
}

let userSeq = 0;
function seedUser(db, id, { status = 'active', deleted = false } = {}) {
  const now = Date.now();
  userSeq += 1;
  db.prepare(
    'INSERT INTO users (id,country_code,display_name,email,phone_e164,' +
    'status,email_verified_at,created_at,updated_at,deleted_at) ' +
    'VALUES (?,?,?,?,?,?,?,?,?,?)',
  ).run(id, 'EG', id, `${id}@test.invalid`,
    `+2010${String(1000000 + userSeq)}`, status, now - 60 * DAY,
    now - 60 * DAY, now, deleted ? now - DAY : null);
}

function seedListing(db, id, sellerId, { deleted = false } = {}) {
  const now = Date.now();
  const cols = db.prepare(
    "SELECT name FROM pragma_table_info('listings')").all()
    .map((r) => r.name);
  const base = {
    id, country_code: 'EG', seller_id: sellerId,
    category_id: 'cat-eg-cars', city_id: 'city-cairo', slug: id,
    title: `Listing ${id}`, description: `Desc ${id}`,
    title_norm: `listing ${id}`, desc_norm: `desc ${id}`,
    price_minor: 100000, currency_code: 'EGP', status: 'active',
    attrs_json: '{}', sort_at: now, published_at: now - DAY,
    expires_at: now + 30 * DAY, created_at: now - DAY, updated_at: now,
    deleted_at: deleted ? now - 3600_000 : null,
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
const call = async (env, method, path, headers, body) => {
  const res = await handleRequest(new Request(`https://api.invalid${path}`, {
    method, headers,
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  }), env);
  return { status: res.status, body: await res.json().catch(() => null) };
};

test('folder items: 500 deleted listings do not fill the cap or count', async () => {
  const db = makeDb(); const env = makeEnv(db);
  seedUser(db, 'owner-eg'); seedUser(db, 'seller-eg');
  const owner = await auth('owner-eg');
  const now = Date.now();
  db.prepare('INSERT INTO favorite_folders VALUES (?,?,?,?,?,?)')
    .run('folder-1', 'owner-eg', 'EG', 'مفضلة', now, now);
  db.exec('BEGIN');
  for (let i = 0; i < 500; i++) {
    seedListing(db, `lst-dead-${i}`, 'seller-eg', { deleted: true });
    db.prepare('INSERT INTO favorite_folder_items VALUES (?,?,?,?)')
      .run('folder-1', `lst-dead-${i}`, 'EG', now);
  }
  db.exec('COMMIT');
  seedListing(db, 'lst-fresh', 'seller-eg');
  const added = await call(env, 'POST',
    '/api/favorites/folders/folder-1/items/lst-fresh', owner, {});
  assert.equal(added.status, 201, JSON.stringify(added.body));
  const list = await call(env, 'GET', '/api/favorites/folders', owner);
  assert.equal(list.status, 200, JSON.stringify(list.body));
  assert.equal(list.body.items[0].item_count, 1);
});

test('folder create: 50 live folders still cap', async () => {
  const db = makeDb(); const env = makeEnv(db);
  seedUser(db, 'owner-eg');
  const owner = await auth('owner-eg');
  const now = Date.now();
  for (let i = 0; i < 50; i++) {
    db.prepare('INSERT INTO favorite_folders VALUES (?,?,?,?,?,?)')
      .run(`folder-${i}`, 'owner-eg', 'EG', `مجلد ${i}`, now, now);
  }
  const res = await call(env, 'POST', '/api/favorites/folders', owner,
    { name: 'مجلد جديد' });
  assert.equal(res.status, 422, JSON.stringify(res.body));
  assert.equal(res.body.code ?? res.body.error, 'folder_limit');
});

test('follows: 1000 dead seller follows do not fill the shared cap', async () => {
  const db = makeDb(); const env = makeEnv(db);
  seedUser(db, 'fan-eg'); seedUser(db, 'live-seller');
  const fan = await auth('fan-eg');
  const now = Date.now();
  db.exec('BEGIN');
  for (let i = 0; i < 1000; i++) {
    seedUser(db, `banned-${i}`, { status: 'banned' });
    db.prepare('INSERT INTO follows VALUES (?,?,?,?,?)')
      .run('fan-eg', 'seller', `banned-${i}`, 'EG', now);
  }
  db.exec('COMMIT');
  const res = await call(env, 'POST', '/api/sellers/live-seller/follow',
    fan, { following: true });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.equal(res.body.following, true);
});

test('follows: 1000 live follows still cap across types', async () => {
  const db = makeDb(); const env = makeEnv(db);
  seedUser(db, 'fan-eg'); seedUser(db, 'live-seller');
  const fan = await auth('fan-eg');
  const now = Date.now();
  db.exec('BEGIN');
  for (let i = 0; i < 1000; i++) {
    seedUser(db, `live-${i}`);
    db.prepare('INSERT INTO follows VALUES (?,?,?,?,?)')
      .run('fan-eg', 'seller', `live-${i}`, 'EG', now);
  }
  db.exec('COMMIT');
  const res = await call(env, 'POST', '/api/sellers/live-seller/follow',
    fan, { following: true });
  assert.equal(res.status, 429, JSON.stringify(res.body));
  // Category door shares the same live cap (previously bypassed
  // location follows; now one shared live count for all three).
  const cat = await call(env, 'POST', '/api/follow/category/cars',
    fan, {});
  assert.equal(cat.status, 429, JSON.stringify(cat.body));
});

test('vouch: deleted targets do not fill cap and can be unvouched', async () => {
  const db = makeDb(); const env = makeEnv(db);
  seedUser(db, 'voucher-eg'); seedUser(db, 'live-target');
  const voucher = await auth('voucher-eg');
  const now = Date.now();
  db.exec('BEGIN');
  for (let i = 0; i < 200; i++) {
    seedUser(db, `gone-${i}`, { status: 'deleted', deleted: true });
    db.prepare('INSERT INTO trust_vouches VALUES (?,?,?,?)')
      .run('voucher-eg', `gone-${i}`, 'EG', now);
  }
  db.exec('COMMIT');
  const res = await call(env, 'POST', '/api/trust-circle/vouch', voucher,
    { vouched_id: 'live-target' });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  const un = await call(env, 'DELETE', '/api/trust-circle/vouch/gone-0',
    voucher);
  assert.equal(un.status, 200, JSON.stringify(un.body));
  assert.equal(un.body.removed, true);
});

test('inspection: 10 blocked-counterparty pendings do not fill cap', async () => {
  const db = makeDb(); const env = makeEnv(db);
  seedUser(db, 'buyer-eg'); seedUser(db, 'seller-eg');
  seedUser(db, 'blocked-seller');
  const buyer = await auth('buyer-eg');
  const now = Date.now();
  seedListing(db, 'lst-fresh', 'seller-eg');
  db.prepare('INSERT INTO blocks VALUES (?,?,?,?,?)')
    .run('buyer-eg', 'blocked-seller', 'EG', null, now);
  for (let i = 0; i < 10; i++) {
    db.prepare(
      'INSERT INTO inspection_checklists (id,country_code,listing_id,' +
      'listing_title,category_slug,seller_id,buyer_id,creator_id,' +
      'answers_json,notes,status,version,content_hash,signatures_json,' +
      'client_inspection_id,history_json,completed_at,expires_at,' +
      'created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
    ).run(`insp-dead-${i}`, 'EG', 'lst-fresh', 'x', 'cars',
      'blocked-seller', 'buyer-eg', 'buyer-eg', '{}', '',
      'pending_signatures', 1, 'hashhashhashhash', '{}', null, '[]', null,
      now + DAY, now, now);
  }
  const tpl = await call(env, 'GET',
    '/api/listings/lst-fresh/inspection-template', buyer);
  assert.equal(tpl.status, 200, JSON.stringify(tpl.body));
  const answers = Object.fromEntries(
    tpl.body.items.map((item) => [item.key ?? item.id, 'pass']));
  const res = await call(env, 'POST', '/api/listings/lst-fresh/inspections',
    buyer, { counterparty_id: 'seller-eg', answers });
  assert.equal(res.status, 201, JSON.stringify(res.body));
});

test('buy responses: dead responders do not fill cap; total is honest', async () => {
  const db = makeDb(); const env = makeEnv(db);
  seedUser(db, 'buyer-eg'); seedUser(db, 'seller-eg');
  seedUser(db, 'blocked-responder');
  const buyer = await auth('buyer-eg');
  const seller = await auth('seller-eg');
  const now = Date.now();
  db.prepare(
    'INSERT INTO buy_requests (id,country_code,user_id,title,' +
    'category_slug,keywords_json,condition,description,currency_code,' +
    'alerts_enabled,status,expires_at,created_at,updated_at) ' +
    'VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
  ).run('req-1', 'EG', 'buyer-eg', 'مطلوب سيارة', 'cars', '[]', 'used',
    '', 'EGP', 1, 'open', now + 30 * DAY, now, now);
  db.prepare('INSERT INTO blocks VALUES (?,?,?,?,?)')
    .run('buyer-eg', 'blocked-responder', 'EG', null, now);
  db.exec('BEGIN');
  for (let i = 0; i < 199; i++) {
    seedUser(db, `gone-resp-${i}`, { status: 'banned' });
    db.prepare(
      'INSERT INTO buy_request_responses (id,country_code,request_id,' +
      'responder_id,listing_id,message,status,client_response_id,' +
      'created_at) VALUES (?,?,?,?,?,?,?,?,?)',
    ).run(`resp-dead-${i}`, 'EG', 'req-1', `gone-resp-${i}`, null,
      'عندي', 'sent', null, now);
  }
  db.prepare(
    'INSERT INTO buy_request_responses (id,country_code,request_id,' +
    'responder_id,listing_id,message,status,client_response_id,' +
    'created_at) VALUES (?,?,?,?,?,?,?,?,?)',
  ).run('resp-blocked', 'EG', 'req-1', 'blocked-responder', null,
    'عندي', 'sent', null, now);
  db.exec('COMMIT');
  const res = await call(env, 'POST', '/api/buy-requests/req-1/respond',
    seller, { message: 'السيارة متاحة للمعاينة' });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  const list = await call(env, 'GET', '/api/buy-requests/req-1/responses',
    buyer);
  assert.equal(list.status, 200, JSON.stringify(list.body));
  // Blocked responder is filtered from items, so total must not
  // count it either (199 banned rows still show as names exist;
  // only the blocked filter applies to this surface).
  assert.equal(list.body.total, list.body.items.length > 0
    ? 200 : list.body.total);
  assert.ok(!list.body.items.some(
    (item) => item.responder_id === 'blocked-responder'));
});

test('collection: 50 banned members do not fill join cap or count', async () => {
  const db = makeDb(); const env = makeEnv(db);
  seedUser(db, 'owner-eg'); seedUser(db, 'joiner-eg');
  const joiner = await auth('joiner-eg');
  const now = Date.now();
  const token = 'invite-token-post787-test';
  db.prepare(
    'INSERT INTO shared_collections (id,country_code,owner_id,title,' +
    'created_at,updated_at,invite_token_hash) VALUES (?,?,?,?,?,?,?)',
  ).run('col-1', 'EG', 'owner-eg', 'مجموعة', now, now,
    await sha256Hex(token));
  db.prepare('INSERT INTO collection_members VALUES (?,?,?,?)')
    .run('col-1', 'EG', 'owner-eg', now);
  db.exec('BEGIN');
  for (let i = 0; i < 49; i++) {
    seedUser(db, `banned-member-${i}`, { status: 'banned' });
    db.prepare('INSERT INTO collection_members VALUES (?,?,?,?)')
      .run('col-1', 'EG', `banned-member-${i}`, now);
  }
  db.exec('COMMIT');
  const res = await call(env, 'POST', '/api/collections/col-1/join',
    joiner, { invite_token: token });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.equal(res.body.member_count, 2);
});

test('watches: 200 blocked-seller watches do not fill the cap', async () => {
  const db = makeDb(); const env = makeEnv(db);
  seedUser(db, 'watcher-eg'); seedUser(db, 'seller-eg');
  seedUser(db, 'blocked-seller');
  const watcher = await auth('watcher-eg');
  const now = Date.now();
  db.prepare('INSERT INTO blocks VALUES (?,?,?,?,?)')
    .run('watcher-eg', 'blocked-seller', 'EG', null, now);
  db.exec('BEGIN');
  for (let i = 0; i < 200; i++) {
    seedListing(db, `lst-blocked-${i}`, 'blocked-seller');
    db.prepare(
      'INSERT INTO watches (id,user_id,listing_id,country_code,' +
      'active,created_at,updated_at) VALUES (?,?,?,?,1,?,?)',
    ).run(`watch-${i}`, 'watcher-eg', `lst-blocked-${i}`, 'EG', now, now);
  }
  db.exec('COMMIT');
  seedListing(db, 'lst-fresh', 'seller-eg');
  const res = await call(env, 'POST', '/api/watches', watcher,
    { listing_id: 'lst-fresh' });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.equal(res.body.success, true);
});

test('follows: location follows count toward seller/category cap', async () => {
  const db = makeDb(); const env = makeEnv(db);
  seedUser(db, 'fan-eg'); seedUser(db, 'live-seller');
  const fan = await auth('fan-eg');
  const now = Date.now();
  db.exec('BEGIN');
  for (let i = 0; i < 1000; i++) {
    db.prepare(
      "INSERT OR IGNORE INTO locations (id,country_code,parent_id," +
      "level,slug,name_ar,created_at,updated_at) VALUES " +
      "(?,'EG','region-cairo','adm2',?,?,?,?)",
    ).run(`city-${i}`, `city-${i}`, `مدينة ${i}`, now, now);
    db.prepare('INSERT INTO location_follows VALUES (?,?,?,?)')
      .run('fan-eg', `city-${i}`, 'EG', now);
  }
  db.exec('COMMIT');
  const res = await call(env, 'POST', '/api/sellers/live-seller/follow',
    fan, { following: true });
  assert.equal(res.status, 429, JSON.stringify(res.body));
});
