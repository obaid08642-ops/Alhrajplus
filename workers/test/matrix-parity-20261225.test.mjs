// Workers-vs-FastAPI route matrix 2026-12-25: legacy contract keys
// clients actually read (snapshot fixtures in contracts/snapshots/ +
// frontend/mobile call sites). Additive aliases must not drop the
// Workers-native keys.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { handleRequest } from '../src/index.ts';
import { signSessionJwt, sha256Hex } from '../src/auth.mjs';
import { normalizeArabic } from '../src/logic.mjs';

const KEY = 'taskb-session-signing-key-at-least-32-chars';
const migDir = new URL('../migrations/', import.meta.url);
const migFiles = readdirSync(migDir).filter((f) => f.endsWith('.sql')).sort();
const routes = JSON.parse(
  readFileSync(new URL('../contracts/routes.json', import.meta.url), 'utf8')).routes;

function d1Shim(db) {
  return {
    prepare(sql) {
      const stmt = db.prepare(sql);
      const wrap = (values) => ({
        bind: (...more) => wrap([...values, ...more]),
        async all() { return { results: stmt.all(...values.map((v) => v ?? null)).map((r) => ({ ...r })) }; },
        async first() { const r = stmt.get(...values.map((v) => v ?? null)); return r ? { ...r } : null; },
        async run() { const i = stmt.run(...values.map((v) => v ?? null)); return { meta: { changes: Number(i.changes), last_row_id: Number(i.lastInsertRowid) } }; },
      });
      return wrap([]);
    },
    async batch(stmts) { const out = []; for (const s of stmts) out.push(await s.run()); return out; },
    async exec(sql) { db.exec(sql); return { count: 0, duration: 0 }; },
  };
}
const envFor = (db) => ({
  DB: d1Shim(db), SESSION_SIGNING_KEY: KEY, JWT_SECRET: KEY,
  MFA_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString('base64'),
  KYC_DOC_ENCRYPTION_KEY: Buffer.alloc(32, 9).toString('base64'),
  DEFAULT_COUNTRY: 'EG', ENVIRONMENT: 'test',
  CRON_SECRET: 'taskb-cron-secret-123456',
});

let templateBuf = null;
let templateTokens = null;
async function makeEnv() {
  if (templateBuf) {
    const db = new DatabaseSync(':memory:');
    db.deserialize(templateBuf);
    db.exec('PRAGMA foreign_keys = ON');
    return { db, env: envFor(db), tokens: templateTokens };
  }
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  for (const f of migFiles) db.exec(readFileSync(new URL(f, migDir), 'utf8'));
  const now = Date.now();
  const ins = (sql, ...v) => db.prepare(sql).run(...v);
  for (const cc of ['EG', 'SA']) {
    const lc = cc.toLowerCase();
    ins('INSERT INTO categories (id,country_code,parent_id,slug,name_ar,created_at,updated_at) VALUES (?,?,NULL,?,?,?,?)',
      `cat-${lc}`, cc, 'vehicles', 'مركبات', now, now);
    ins("INSERT INTO locations (id,country_code,parent_id,level,slug,name_ar,created_at,updated_at) VALUES (?,?,NULL,'adm1',?,?,?,?)",
      `region-${lc}`, cc, `region-${lc}`, `region-${lc}`, now, now);
    ins("INSERT INTO locations (id,country_code,parent_id,level,slug,name_ar,created_at,updated_at) VALUES (?,?,?,'adm2',?,?,?,?)",
      `city-${lc}`, cc, `region-${lc}`, `city-${lc}`, `city-${lc}`, now, now);
    for (const [id, role] of [[`seller-${lc}`, 'user'], [`buyer-${lc}`, 'user'],
      [`admin-${lc}`, 'admin'], [`mod-${lc}`, 'moderator']]) {
      ins('INSERT INTO users (id,country_code,display_name,role,status,created_at,updated_at) VALUES (?,?,?,?,?,?,?)',
        id, cc, id, role, 'active', now, now);
    }
    ins('INSERT INTO listings (id,country_code,seller_id,category_id,city_id,slug,title,description,title_norm,desc_norm,price_minor,currency_code,price_type,status,contact_hidden,show_phone,sort_at,published_at,expires_at,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
      `l-${lc}`, cc, `seller-${lc}`, `cat-${lc}`, `city-${lc}`, `l-${lc}`,
      `سيارة ${cc}`, 'وصف', normalizeArabic('سيارة'), normalizeArabic('وصف'),
      1000, cc === 'EG' ? 'EGP' : 'SAR', 'fixed', 'active', 0, 1,
      now, now, now + 86400000, now, now);
  }
  const tokens = {};
  for (const [name, sub, cc, role] of [['user', 'buyer-eg', 'EG', 'user'],
    ['admin', 'admin-eg', 'EG', 'admin'], ['saUser', 'buyer-sa', 'SA', 'user']]) {
    const sid = crypto.randomUUID();
    const tok = await signSessionJwt({ sub, country: cc, role, sid }, KEY, { nowMs: now });
    ins('INSERT INTO sessions (id,user_id,token_hash,refresh_hash,created_at,last_used_at,expires_at) VALUES (?,?,?,?,?,?,?)',
      sid, sub, await sha256Hex(tok), await sha256Hex(tok + ':r'), now, now, now + 86400000);
    tokens[name] = tok;
  }
  templateBuf = db.serialize();
  templateTokens = tokens;
  return { db, env: envFor(db), tokens };
}


async function callRaw(method, path, tok, body) {
  const { env } = await makeEnv();
  const headers = { 'content-type': 'application/json' };
  if (tok) headers.authorization = `Bearer ${tok}`;
  const init = { method, headers };
  if (body !== undefined) init.body = JSON.stringify(body);
  const res = await handleRequest(new Request(`https://api.invalid${path}`, init), env);
  const text = await res.text();
  let json = null; try { json = JSON.parse(text); } catch { /* html/text */ }
  return { status: res.status, json, text };
}
// NOTE: makeEnv() deserializes a fresh DB per call, so stateful
// sequences use one env via callIn below.
async function callIn(env, method, path, tok, body) {
  const headers = { 'content-type': 'application/json' };
  if (tok) headers.authorization = `Bearer ${tok}`;
  const init = { method, headers };
  if (body !== undefined) init.body = JSON.stringify(body);
  const res = await handleRequest(new Request(`https://api.invalid${path}`, init), env);
  const text = await res.text();
  let json = null; try { json = JSON.parse(text); } catch { /* html/text */ }
  return { status: res.status, json, text };
}

test('favorites/hidden carry legacy favorited/ok keys', async () => {
  const { env, tokens } = await makeEnv();
  const add = await callIn(env, 'POST', '/api/favorites/l-eg?country=EG', tokens.user, {});
  assert.ok([200, 201].includes(add.status), add.text);
  assert.equal(add.json.favorited, true);
  assert.equal(add.json.favorite, true);
  const check = await callIn(env, 'GET', '/api/favorites/l-eg/check?country=EG', tokens.user);
  assert.equal(check.json.favorited, true);
  const del = await callIn(env, 'DELETE', '/api/favorites/l-eg?country=EG', tokens.user);
  assert.equal(del.json.favorited, false);
  const hide = await callIn(env, 'POST', '/api/hidden-listings/l-eg?country=EG', tokens.user, {});
  assert.equal(hide.json.ok, true);
  const unhide = await callIn(env, 'DELETE', '/api/hidden-listings/l-eg?country=EG', tokens.user);
  assert.equal(unhide.json.ok, true);
  assert.equal(unhide.json.deleted, true);
});

test('listings browse carries page/total_approx/fuzzy', async () => {
  const { tokens } = await makeEnv();
  const r = await callRaw('GET', '/api/listings?country=EG', tokens.user);
  assert.equal(r.status, 200, r.text);
  assert.equal(r.json.page, 1);
  assert.equal(typeof r.json.total_approx, 'boolean');
  assert.equal(r.json.fuzzy, false);
  const p2 = await callRaw('GET', '/api/listings?country=EG&page=2&limit=1', tokens.user);
  assert.equal(p2.json.page, 2);
});

test('ice-servers carries legacy ice_servers keys', async () => {
  const { tokens } = await makeEnv();
  const r = await callRaw('GET', '/api/voice/ice-servers?country=EG', tokens.user);
  assert.equal(r.status, 200, r.text);
  assert.ok(Array.isArray(r.json.ice_servers));
  assert.deepEqual(r.json.ice_servers, r.json.iceServers);
  assert.equal(typeof r.json.relay_configured, 'boolean');
  assert.equal(r.json.turn_config_error, null);
});

test('chat privacy legacy shape round-trips', async () => {
  const { env, tokens } = await makeEnv();
  const get = await callIn(env, 'GET', '/api/chat/privacy?country=EG', tokens.user);
  assert.equal(get.status, 200, get.text);
  assert.ok(['everyone', 'partners', 'nobody'].includes(get.json.last_seen));
  assert.equal(typeof get.json.online, 'boolean');
  assert.equal(typeof get.json.read_receipts, 'boolean');
  assert.equal(typeof get.json.typing, 'boolean');
  const put = await callIn(env, 'PUT', '/api/chat/privacy?country=EG', tokens.user,
    { last_seen: 'partners', online: false, read_receipts: false, typing: false });
  assert.equal(put.status, 200, put.text);
  assert.equal(put.json.last_seen, 'partners');
  assert.equal(put.json.presence_visibility, 'contacts');
  assert.equal(put.json.online, false);
  assert.equal(put.json.read_receipts, false);
  assert.equal(put.json.typing, false);
  const again = await callIn(env, 'GET', '/api/chat/privacy?country=EG', tokens.user);
  assert.equal(again.json.typing, false);
  const conflict = await callIn(env, 'PUT', '/api/chat/privacy?country=EG', tokens.user,
    { last_seen: 'everyone', presence_visibility: 'nobody' });
  assert.equal(conflict.status, 400);
});

test('openid-configuration is honest 404, oauth stub stays 200', async () => {
  const oidc = await callRaw('GET', '/.well-known/openid-configuration', null);
  assert.equal(oidc.status, 404);
  assert.equal(oidc.json.error, 'openid_not_supported');
  const oauth = await callRaw('GET', '/.well-known/oauth-authorization-server', null);
  assert.equal(oauth.status, 200);
});
