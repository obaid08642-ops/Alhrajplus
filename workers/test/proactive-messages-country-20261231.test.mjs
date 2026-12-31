// Proactive messages diagnosis (2026-12-31): opening Messages showed
// an error + permanent "reconnecting". Root cause chain, pinned here:
// browsing country (hp_country, IP/manual) is independent of account
// country, and the client interceptor attached it as ?country_code=
// to EVERY request. Private surfaces use the ACCOUNT country and
// refuse a differing client country (409 chat / 400 notifications),
// so an EG account browsing SA could never load its inbox. The fix
// is client-side (browseCountry.js: never attach the browsing
// country to account surfaces); this test pins the server contract
// the fixed client now relies on: no country param -> 200 with an
// honest empty shape, never an error for "no conversations yet".
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { handleRequest } from '../src/index.ts';
import { ChatDO, AuctionDO } from '../src/chat-do.ts';
import { signSessionJwt, sha256Hex } from '../src/auth.mjs';

const KEY = 'test-signing-key-proactive-messages';

function d1Shim(db) {
  const wrapStmt = (sql) => {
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
      _sql: sql,
      _values: values,
    });
    return wrap([]);
  };
  return {
    prepare: wrapStmt,
    async batch(statements) {
      const out = [];
      db.exec('BEGIN');
      try {
        for (const stmt of statements) out.push(await stmt.run());
        db.exec('COMMIT');
      } catch (err) {
        db.exec('ROLLBACK');
        throw err;
      }
      return out;
    },
  };
}

function doNamespace(Klass, envRef) {
  const instances = new Map();
  return {
    idFromName: (name) => name,
    get(name) {
      if (!instances.has(name)) {
        const storage = new Map();
        const tags = new Map();
        const state = {
          storage: {
            get: async (k) => storage.get(k),
            put: async (k, v) => { storage.set(k, v); },
          },
          acceptWebSocket: (ws, wsTags) => { tags.set(ws, wsTags ?? []); },
          getWebSockets: () => [...tags.keys()],
          getTags: (ws) => tags.get(ws) ?? [],
        };
        instances.set(name, new Klass(state, envRef.env));
      }
      const instance = instances.get(name);
      return { fetch: (request) => instance.fetch(request) };
    },
  };
}

function makeDb() {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  const files = readdirSync(new URL('../migrations/', import.meta.url))
    .filter((f) => f.endsWith('.sql')).sort();
  for (const file of files) {
    db.exec(readFileSync(new URL(`../migrations/${file}`, import.meta.url), 'utf8'));
  }
  const now = Date.now();
  const ins = (sql, ...v) => db.prepare(sql).run(...v);
  ins("INSERT OR IGNORE INTO countries VALUES ('EG','مصر','Egypt','EGP','+20',1,1,?,?)", now, now);
  ins("INSERT OR IGNORE INTO countries VALUES ('SA','السعودية','Saudi Arabia','SAR','+966',1,0,?,?)", now, now);
  ins('INSERT INTO users (id,country_code,display_name,email,phone_e164,email_verified_at,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)',
    'buyer-eg', 'EG', 'مشتري مصري', 'buyer-eg@example.invalid', '+201000000300', now, now, now);
  return db;
}

function makeEnv(db) {
  const envRef = { env: null };
  const env = {
    DB: d1Shim(db),
    SESSION_SIGNING_KEY: KEY,
    DEFAULT_COUNTRY: 'EG',
    CORS_ORIGINS: 'https://www.shaary.net',
    CHAT_DO: doNamespace(ChatDO, envRef),
    AUCTION_DO: doNamespace(AuctionDO, envRef),
  };
  envRef.env = env;
  return env;
}

async function authHeaders(db, sub, country) {
  const sid = crypto.randomUUID();
  const now = Date.now();
  const tok = await signSessionJwt({ sub, country, role: 'user', sid }, KEY, { nowMs: now });
  db.prepare(
    'INSERT INTO sessions (id,user_id,token_hash,refresh_hash,created_at,last_used_at,expires_at) VALUES (?,?,?,?,?,?,?)',
  ).run(sid, sub, await sha256Hex(tok), await sha256Hex(tok + ':refresh'),
    now, now, now + 86400000);
  return { authorization: `Bearer ${tok}` };
}

const get = async (env, path, headers = {}) => {
  const res = await handleRequest(
    new Request(`https://api.invalid${path}`, { headers }), env);
  return { status: res.status, body: await res.json() };
};

test('messages: browsing-country param is the 409; account surface without it is 200 empty', async () => {
  const db = makeDb();
  const env = makeEnv(db);
  const buyer = await authHeaders(db, 'buyer-eg', 'EG');

  // The exact request the old interceptor built for an EG account
  // browsing SA (hp_country=SA): hard error, rendered as inbox error.
  const switched = await get(env, '/api/chat/conversations?country_code=SA&lang=ar', buyer);
  assert.equal(switched.status, 409);
  assert.equal(switched.body.code, 'country_switch_required');

  // Fixed client: no browsing country on account surfaces. Empty
  // inbox is a 200 empty list, never an error state.
  const list = await get(env, '/api/chat/conversations?lang=ar', buyer);
  assert.equal(list.status, 200);
  assert.equal(list.body.country_code, 'EG');
  assert.deepEqual(list.body.conversations, []);

  const archived = await get(env, '/api/chat/conversations?archived=1&lang=ar', buyer);
  assert.equal(archived.status, 200);
  assert.deepEqual(archived.body.conversations, []);

  // Guest: honest 401 auth_required (client shows login gate).
  const guest = await get(env, '/api/chat/conversations');
  assert.equal(guest.status, 401);
});

test('notifications: same browsing-country break, same empty-is-200 contract', async () => {
  const db = makeDb();
  const env = makeEnv(db);
  const buyer = await authHeaders(db, 'buyer-eg', 'EG');

  const switched = await get(env, '/api/notifications?limit=20&country_code=SA&lang=ar', buyer);
  assert.equal(switched.status, 400);

  const list = await get(env, '/api/notifications?limit=20&lang=ar', buyer);
  assert.equal(list.status, 200);
  assert.deepEqual(list.body.items, []);

  const unread = await get(env, '/api/notifications/unread-count?lang=ar', buyer);
  assert.equal(unread.status, 200);
  assert.equal(unread.body.unread_count, 0);
});

test('public journeys stay country-scoped and empty-safe for guests', async () => {
  const db = makeDb();
  const env = makeEnv(db);

  const categories = await get(env, '/api/meta/categories?country_code=SA&lang=ar');
  assert.equal(categories.status, 200);

  const listings = await get(env, '/api/listings?country_code=SA&lang=ar');
  assert.equal(listings.status, 200);

  const missing = await get(env, '/api/listings/nope-not-real?country_code=SA&lang=ar');
  assert.equal(missing.status, 404);

  // Login journey: provider capabilities answer for guests, and a
  // guest publish attempt is an honest 401, never a 500.
  const providers = await get(env, '/api/auth/providers?lang=ar');
  assert.equal(providers.status, 200);

  const publish = await handleRequest(new Request('https://api.invalid/api/listings', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ title: 'x' }),
  }), env);
  assert.equal(publish.status, 401);
});
