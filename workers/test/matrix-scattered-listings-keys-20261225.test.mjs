// Matrix parity slice watch-1712-next: scattered listings keys
// regrouped by file, 18 keys / 10 routes (engagement 8/4, discovery
// 5/4, groupa draftView 3/1, groupb reserve 2/1). Real SQLite + real
// migrations + D1 shim, same harness shape as discovery.test.mjs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { handleRequest } from '../src/index.ts';
import { normalizeArabic } from '../src/logic.mjs';
import { signSessionJwt, sha256Hex } from '../src/auth.mjs';
import { draftView } from '../src/groupa.mjs';

const KEY = 'test-signing-key-watch-1712-scattered';
const req = (path, init) => new Request(`https://api.invalid${path}`, init);
let currentDb = null;
async function mintSession(sub, country, role = 'user') {
  const sid = crypto.randomUUID();
  const now = Date.now();
  const tok = await signSessionJwt({ sub, country, role, sid }, KEY, { nowMs: now });
  currentDb.prepare(
    'INSERT INTO sessions (id,user_id,token_hash,refresh_hash,created_at,last_used_at,expires_at) VALUES (?,?,?,?,?,?,?)',
  ).run(sid, sub, await sha256Hex(tok), await sha256Hex(tok + ':refresh'),
    now, now, now + 86400000);
  return tok;
}
const auth = async (sub, country = 'EG') => ({
  authorization: `Bearer ${await mintSession(sub, country)}`,
});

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
    db.exec(readFileSync(new URL(file, migDir), 'utf8'));
  }
  const now = Date.now();
  const ins = (sql, ...v) => db.prepare(sql).run(...v);
  ins("INSERT OR IGNORE INTO countries VALUES ('EG','Egypt','Egypt','EGP','+20',1,1,?,?)", now, now);
  ins("INSERT OR IGNORE INTO countries VALUES ('SA','Saudi','Saudi Arabia','SAR','+966',1,0,?,?)", now, now);
  for (const [id, parent, slug] of [
    ['cat-eg-vehicles', null, 'vehicles'],
    ['cat-eg-bicycles', 'cat-eg-vehicles', 'bicycles'],
  ]) {
    ins('INSERT INTO categories (id,country_code,parent_id,slug,name_ar,created_at,updated_at) VALUES (?,?,?,?,?,?,?)',
      id, 'EG', parent, slug, slug, now, now);
  }
  ins("INSERT INTO locations (id,country_code,parent_id,level,slug,name_ar,created_at,updated_at) VALUES ('region-cairo','EG',NULL,'adm1','region-cairo','region-cairo',?,?)", now, now);
  ins("INSERT INTO locations (id,country_code,parent_id,level,slug,name_ar,created_at,updated_at) VALUES ('city-cairo','EG','region-cairo','adm2','cairo','cairo',?,?)", now, now);
  for (const [id, phone] of [['u-eg1', '+201000000001'], ['u-eg2', '+201000000002']]) {
    ins('INSERT INTO users (id,country_code,display_name,email,phone_e164,created_at,updated_at) VALUES (?,?,?,?,?,?,?)',
      id, 'EG', id, `${id}@example.invalid`, phone, now, now);
  }
  ins('INSERT INTO listings (id,country_code,seller_id,category_id,city_id,slug,title,description,' +
    'title_norm,desc_norm,price_minor,currency_code,price_type,status,lat,lng,' +
    'sort_at,published_at,expires_at,created_at,updated_at) ' +
    'VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
    'l-1', 'EG', 'u-eg1', 'cat-eg-bicycles', 'city-cairo', 'l-1',
    'Bike for sale', 'desc', normalizeArabic('Bike for sale'),
    normalizeArabic('desc'), 500000, 'EGP', 'fixed', 'active',
    30.0444, 31.2357, now, now, now + 3600000, now, now);
  ins("INSERT INTO listing_questions (id,listing_id,country_code,asker_id,question,status,moderation_state,created_at,updated_at) VALUES ('q-1','l-1','EG','u-eg2','Is it available?','visible','approved',?,?)", now, now);
  ins("INSERT INTO hidden_listings (user_id,listing_id,country_code,created_at) VALUES ('u-eg2','l-1','EG',?)", now);
  return db;
}
const envWith = (db, extra = {}) => ({
  DB: d1Shim(db), SESSION_SIGNING_KEY: KEY, DEFAULT_COUNTRY: 'EG',
  PUBLIC_SITE_URL: 'https://example.invalid', ...extra,
});
const get = (env, path, headers = {}) =>
  handleRequest(req(path, { headers }), env);
const post = (env, path, body, headers = {}) => handleRequest(req(path, {
  method: 'POST', headers: { 'content-type': 'application/json', ...headers },
  body: JSON.stringify(body),
}), env);

test('engagement: hidden country_code, questions keys, view/click ok+tracked', async () => {
  const db = makeDb();
  const env = envWith(db);
  const hidden = await get(env, '/api/hidden-listings?country_code=EG',
    await auth('u-eg2'));
  assert.equal(hidden.status, 200);
  const hiddenBody = await hidden.json();
  assert.equal(hiddenBody.country_code, 'EG');
  assert.equal(hiddenBody.country, 'EG');

  const questions = await get(env, '/api/listings/l-1/questions?country_code=EG');
  assert.equal(questions.status, 200);
  const qBody = await questions.json();
  assert.equal(qBody.total_visible, qBody.total);
  assert.equal(qBody.has_more, false);
  assert.equal(qBody.seller_id, 'u-eg1');

  for (const kind of ['view', 'click']) {
    const first = await post(env, `/api/listings/l-1/${kind}?country_code=EG`,
      { client_id: 'client-1712' });
    assert.equal(first.status, 200);
    const firstBody = await first.json();
    assert.equal(firstBody.ok, true);
    assert.equal(firstBody.tracked, true);
    const again = await post(env, `/api/listings/l-1/${kind}?country_code=EG`,
      { client_id: 'client-1712' });
    const againBody = await again.json();
    assert.equal(againBody.ok, true);
    assert.equal(againBody.tracked, false);
  }
  const own = await post(env, '/api/listings/l-1/view?country_code=EG', {},
    await auth('u-eg1'));
  const ownBody = await own.json();
  assert.equal(ownBody.ok, true);
  assert.equal(ownBody.tracked, false);
});

test('discovery: sellers country_code, neighbors category, suggest currency/note, rotation', async () => {
  const db = makeDb();
  const env = envWith(db);
  const sellers = await get(env, '/api/sellers/u-eg1/listings?country_code=EG');
  assert.equal(sellers.status, 200);
  assert.equal((await sellers.json()).country_code, 'EG');

  const neighbors = await get(env, '/api/listings/l-1/neighbors?country_code=EG');
  assert.equal(neighbors.status, 200);
  const nBody = await neighbors.json();
  // Listing sits on the bicycles subcategory; backend category is the
  // top key.
  assert.equal(nBody.category, 'vehicles');
  assert.equal(nBody.category_id, 'cat-eg-bicycles');

  const suggest = await post(env, '/api/listings/suggest-price',
    { country_code: 'EG', category: 'vehicles' });
  assert.equal(suggest.status, 200);
  const sBody = await suggest.json();
  assert.equal(sBody.currency, 'EGP');
  assert.equal(sBody.currency_code, 'EGP');
  assert.equal(typeof sBody.note, 'string');
  assert.ok(sBody.note.length > 0);

  const status = await get(env, '/api/ai/providers/status');
  assert.equal((await status.json()).rotation, 'gemini,emergent');
  const custom = await get(envWith(db, { AI_PROVIDER_ORDER: 'openai,gemini' }),
    '/api/ai/providers/status');
  assert.equal((await custom.json()).rotation, 'gemini');
  const garbage = await get(envWith(db, { AI_PROVIDER_ORDER: 'x'.repeat(500) }),
    '/api/ai/providers/status');
  assert.equal((await garbage.json()).rotation, 'gemini,emergent');
});

test('groupa draftView: title/category defaults + abandoned_reminded_at', () => {
  const now = Date.now();
  const base = {
    id: 'd-1', user_id: 'u-eg1', country_code: 'EG', kind: 'create',
    listing_id: null, client_draft_id: null, status: 'active', version: 1,
    publish_key: null, published_listing_id: null,
    publishing_started_at: null, base_listing_updated_at: null,
    last_publish_error: null, created_at: now, updated_at: now,
    expires_at: now + 86400000,
  };
  const empty = draftView({ ...base, payload_json: '{}' });
  assert.equal(empty.title, null);
  assert.equal(empty.category, null);
  assert.equal(empty.abandoned_reminded_at, null);
  const filled = draftView({
    ...base,
    payload_json: JSON.stringify({
      title: 'Bike', category: 'vehicles',
      abandoned_reminded_at: 'spoofed',
    }),
  });
  assert.equal(filled.title, 'Bike');
  assert.equal(filled.category, 'vehicles');
  assert.equal(filled.abandoned_reminded_at, null);
});

test('groupb reserve-request: history + requested_at persisted', async () => {
  const db = makeDb();
  const env = envWith(db);
  const res = await post(env, '/api/listings/l-1/reserve-request',
    { country_code: 'EG', hold_hours: 24, message: 'please hold' },
    await auth('u-eg2'));
  assert.equal(res.status, 201);
  const body = await res.json();
  assert.equal(body.requested_at, body.created_at);
  assert.equal(body.history.length, 1);
  assert.equal(body.history[0].action, 'request');
  assert.equal(body.history[0].by, 'u-eg2');
  assert.equal(body.history[0].at, body.created_at);
  const row = db.prepare(
    'SELECT history_json, listing_title FROM listing_reservations WHERE id = ?',
  ).get(body.id);
  assert.deepEqual(JSON.parse(row.history_json), body.history);
  assert.equal(row.listing_title, 'Bike for sale');
});
