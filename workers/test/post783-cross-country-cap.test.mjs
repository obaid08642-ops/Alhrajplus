// Post-782 audit: two create caps counted rows across ALL countries
// while their lists/deletes are country-scoped. Saved searches
// (50) counted `WHERE user_id = ?` and shared collections (50)
// counted `WHERE owner_id = ?`, but GET /api/search/saved and
// GET /api/collections/mine only ever show the account's current
// country. An account that saved 50 searches (or owned 50
// collections) in one country, then switched country, was blocked
// with 429 in the new country while its visible list there was
// empty -- one country's rows filling another country's cap breaks
// the 100% country-isolation law. Both caps now count only the
// current country; 50 in the same country still cap exactly.
// Real SQLite + real migrations, route-level.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { handleRequest } from '../src/index.ts';
import { signSessionJwt, sha256Hex } from '../src/auth.mjs';

const KEY = 'test-signing-key-post783-cross-country-cap';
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

function makeDb(userCountry = 'EG') {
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
  ins("INSERT OR IGNORE INTO countries VALUES ('SA','Saudi Arabia','Saudi Arabia','SAR','+966',1,0,?,?)",
    now, now);
  ins('INSERT INTO users (id,country_code,display_name,email,phone_e164,email_verified_at,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)',
    'user-eg', userCountry, 'user-eg', 'user-eg@test.invalid',
    '+201000000783', now, now, now);
  return db;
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
const post = async (env, headers, path, body) => {
  const res = await handleRequest(
    new Request(`https://api.invalid${path}`, {
      method: 'POST', headers, body: JSON.stringify(body),
    }), env);
  return { status: res.status, body: await res.json() };
};

function seedSaved(db, count, country) {
  const now = Date.now();
  for (let i = 0; i < count; i++) {
    db.prepare(
      'INSERT INTO saved_searches (id,user_id,country_code,q,q_norm,' +
      'signature,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)',
    ).run(`saved-${country}-${i}`, 'user-eg', country, `q${i}`, `q${i}`,
      `sig-${country}-${i}`, now, now);
  }
}
function seedCollections(db, count, country) {
  const now = Date.now();
  for (let i = 0; i < count; i++) {
    db.prepare(
      'INSERT INTO shared_collections (id,country_code,owner_id,title,' +
      'created_at,updated_at) VALUES (?,?,?,?,?,?)',
    ).run(`coll-${country}-${i}`, country, 'user-eg',
      `مجموعة ${i}`, now, now);
  }
}

test('saved searches in another country do not fill the 50 cap', async () => {
  const db = makeDb('SA'); const env = makeEnv(db);
  // 50 saved while the account was in SA, then the account
  // transferred to EG (profile country transfer): the SA rows
  // remain, the EG visible list is empty, creating must not 429.
  seedSaved(db, 50, 'SA');
  db.prepare("UPDATE users SET country_code = 'EG' WHERE id = 'user-eg'").run();
  const headers = await auth('user-eg');
  const fresh = await post(env, headers, '/api/search/save',
    { q: 'عربية جديدة' });
  assert.equal(fresh.status, 201, JSON.stringify(fresh.body));
  assert.equal(fresh.body.country_code, 'EG');
});

test('50 saved searches in the same country still cap', async () => {
  const db = makeDb(); const env = makeEnv(db);
  const headers = await auth('user-eg');
  seedSaved(db, 50, 'EG');
  const fresh = await post(env, headers, '/api/search/save',
    { q: 'عربية جديدة' });
  assert.equal(fresh.status, 429, JSON.stringify(fresh.body));
});

test('collections in another country do not fill the 50 cap', async () => {
  const db = makeDb('SA'); const env = makeEnv(db);
  seedCollections(db, 50, 'SA');
  db.prepare("UPDATE users SET country_code = 'EG' WHERE id = 'user-eg'").run();
  const headers = await auth('user-eg');
  const fresh = await post(env, headers, '/api/collections',
    { title: 'مجموعة مصرية' });
  assert.equal(fresh.status, 201, JSON.stringify(fresh.body));
  assert.equal(fresh.body.country_code, 'EG');
});

test('50 collections in the same country still cap', async () => {
  const db = makeDb(); const env = makeEnv(db);
  const headers = await auth('user-eg');
  seedCollections(db, 50, 'EG');
  const fresh = await post(env, headers, '/api/collections',
    { title: 'مجموعة مصرية' });
  assert.equal(fresh.status, 429, JSON.stringify(fresh.body));
});
