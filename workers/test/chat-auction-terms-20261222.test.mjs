// Task C audit: auction creation requires a live listing + bounded schedule.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { handlePhase4Route } from '../src/chat-routes.ts';
import { signSessionJwt, sha256Hex } from '../src/auth.mjs';
import { normalizeArabic } from '../src/logic.mjs';

const KEY = 'test-signing-key-taskc-auction-terms';
function d1Shim(db) {
  const wrapStmt = (sql) => {
    const stmt = db.prepare(sql);
    const wrap = (values) => ({
      bind: (...more) => wrap([...values, ...more]),
      async all() { return { results: stmt.all(...values.map((v) => v ?? null)).map((r) => ({ ...r })) }; },
      async first() { const row = stmt.get(...values.map((v) => v ?? null)); return row ? { ...row } : null; },
      async run() { const info = stmt.run(...values.map((v) => v ?? null)); return { meta: { changes: Number(info.changes) } }; },
    });
    return wrap([]);
  };
  return { prepare: wrapStmt, async batch(stmts) { const out = []; for (const s of stmts) out.push(await s.run()); return out; } };
}

async function setup() {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  for (const f of readdirSync(new URL('../migrations/', import.meta.url)).filter((x) => x.endsWith('.sql')).sort()) {
    db.exec(readFileSync(new URL(`../migrations/${f}`, import.meta.url), 'utf8'));
  }
  const now = Date.now();
  const ins = (sql, ...v) => db.prepare(sql).run(...v);
  ins("INSERT OR IGNORE INTO countries VALUES ('EG','مصر','Egypt','EGP','+20',1,1,?,?)", now, now);
  ins('INSERT INTO categories (id,country_code,slug,name_ar,created_at,updated_at) VALUES (?,?,?,?,?,?)', 'cat-eg', 'EG', 'cars', 'سيارات', now, now);
  ins("INSERT INTO locations (id,country_code,level,slug,name_ar,created_at,updated_at) VALUES ('city-eg','EG','adm2','cairo','القاهرة',?,?)", now, now);
  ins('INSERT INTO users (id,country_code,display_name,email,phone_e164,email_verified_at,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)',
    'seller-eg', 'EG', 'بائع', 's@example.invalid', '+201000000001', now, now, now);
  const listing = (id, status, expires) => ins(
    'INSERT INTO listings (id,country_code,seller_id,category_id,city_id,slug,title,description,title_norm,desc_norm,price_minor,currency_code,price_type,status,attrs_json,sort_at,published_at,expires_at,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
    id, 'EG', 'seller-eg', 'cat-eg', 'city-eg', id, 'عربية للبيع', 'وصف', normalizeArabic('عربية للبيع'), 'وصف',
    100000, 'EGP', 'fixed', status, '{}', now, now, expires, now, now);
  listing('lst-sold', 'sold', now + 86400_000);
  listing('lst-expired', 'active', now - 1000);
  listing('lst-live', 'active', now + 40 * 86400_000);
  const sid = crypto.randomUUID();
  const token = await signSessionJwt({ sub: 'seller-eg', country: 'EG', role: 'user', sid }, KEY, { nowMs: now });
  ins('INSERT INTO sessions (id,user_id,token_hash,refresh_hash,created_at,last_used_at,expires_at) VALUES (?,?,?,?,?,?,?)',
    sid, 'seller-eg', await sha256Hex(token), await sha256Hex(token + ':refresh'), now, now, now + 86400_000);
  const env = { DB: d1Shim(db), SESSION_SIGNING_KEY: KEY };
  const headers = { authorization: `Bearer ${token}`, 'content-type': 'application/json' };
  const create = async (id, body) => {
    const path = `/api/auctions/${id}`;
    const res = await handlePhase4Route(
      new Request(`https://api.invalid${path}`, { method: 'POST', headers, body: JSON.stringify(body) }),
      env, new URL(`https://api.invalid${path}`));
    return { status: res.status, body: await res.json() };
  };
  return { create, now };
}

test('sold/expired listings cannot open an auction', async () => {
  const { create } = await setup();
  assert.equal((await create('lst-sold', { start_price_minor: 1000 })).status, 409);
  assert.equal((await create('lst-expired', { start_price_minor: 1000 })).status, 409);
});

test('unbounded/float schedule rejected, sane schedule accepted', async () => {
  const { create, now } = await setup();
  const far = await create('lst-live', { start_price_minor: 1000, ends_at: now + 365 * 86400_000 });
  assert.equal(far.status, 400);
  const float = await create('lst-live', { start_price_minor: 1000, ends_at: now + 86400_000 + 0.5 });
  assert.equal(float.status, 400);
  const ok = await create('lst-live', { start_price_minor: 1000, ends_at: now + 3 * 86400_000 });
  assert.equal(ok.status, 201, JSON.stringify(ok.body));
});
