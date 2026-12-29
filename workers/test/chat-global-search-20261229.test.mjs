// Global chat search 2026-12-29: cross-conversation search UI slice.
// Real SQLite + every real migration. Proves isolation (A never finds
// B/C-only messages), left/hidden/deleted exclusion, empty-query 400,
// and bounded cursor pagination without repeats or skips.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { handlePhase4Route } from '../src/chat-routes.ts';
import { ChatDO, AuctionDO } from '../src/chat-do.ts';
import { normalizeArabic } from '../src/logic.mjs';
import { signSessionJwt, sha256Hex } from '../src/auth.mjs';

const KEY = 'test-signing-key-chatsearch-20261229';
let currentDb = null;

function d1Shim(db) {
  const wrapStmt = (sql) => {
    const stmt = db.prepare(sql);
    const wrap = (values) => ({
      bind: (...more) => wrap([...values, ...more]),
      async all() {
        return { results: stmt.all(
          ...values.map((v) => v ?? null)).map((r) => ({ ...r })) };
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
    async batch(stmts) {
      const out = [];
      for (const s of stmts) out.push(await s.run());
      return out;
    },
  };
}

function doNamespace(Cls, envRef) {
  const instances = new Map();
  return {
    idFromName: (name) => name,
    get(id) {
      if (!instances.has(id)) {
        const storage = new Map();
        instances.set(id, new Cls({
          storage: {
            async get(k) { return storage.get(k); },
            async put(k, v) { storage.set(k, v); },
            async delete(k) { storage.delete(k); },
          },
          getWebSockets: () => [],
          acceptWebSocket: () => {},
        }, envRef.env));
      }
      const inst = instances.get(id);
      return { fetch: (req) => inst.fetch(req) };
    },
  };
}

function makeWorld() {
  const db = new DatabaseSync(':memory:');
  currentDb = db;
  db.exec('PRAGMA foreign_keys = ON');
  const files = readdirSync(new URL('../migrations/', import.meta.url))
    .filter((f) => f.endsWith('.sql')).sort();
  for (const file of files) {
    db.exec(readFileSync(
      new URL(`../migrations/${file}`, import.meta.url), 'utf8'));
  }
  const now = Date.now();
  const ins = (sql, ...v) => db.prepare(sql).run(...v);
  ins("INSERT OR IGNORE INTO countries VALUES ('EG','مصر','Egypt','EGP','+20',1,1,?,?)", now, now);
  ins('INSERT INTO categories (id,country_code,slug,name_ar,created_at,updated_at) VALUES (?,?,?,?,?,?)',
    'cat-eg', 'EG', 'furniture', 'أثاث', now, now);
  ins("INSERT INTO locations (id,country_code,parent_id,level,slug,name_ar,created_at,updated_at) VALUES (?,?,NULL,'adm1',?,?,?,?)",
    'region-eg', 'EG', 'region', 'المنطقة', now, now);
  ins("INSERT INTO locations (id,country_code,parent_id,level,slug,name_ar,created_at,updated_at) VALUES (?,?,?,'adm2',?,?,?,?)",
    'city-eg', 'EG', 'region-eg', 'capital', 'العاصمة', now, now);
  ['user-a', 'user-b', 'user-c', 'user-d'].forEach((id, i) => {
    ins('INSERT INTO users (id,country_code,display_name,email,phone_e164,email_verified_at,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)',
      id, 'EG', `Name ${id}`, `${id}@example.invalid`,
      `+20100000060${i}`, now, now, now);
  });
  ins('INSERT INTO listings (id,country_code,seller_id,category_id,city_id,slug,title,description,title_norm,desc_norm,price_minor,currency_code,status,sort_at,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
    'lst-1', 'EG', 'user-b', 'cat-eg', 'city-eg', 'lst-1',
    'كنبة', 'وصف كافٍ', normalizeArabic('كنبة'), 'وصف',
    100000, 'EGP', 'active', now, now, now);
  const convo = (cid, a, b, leftForA = false) => {
    ins('INSERT INTO conversations (id,country_code,listing_id,created_at,updated_at) VALUES (?,?,?,?,?)',
      cid, 'EG', 'lst-1', now, now);
    ins('INSERT INTO conversation_participants (conversation_id,user_id,joined_at,left_at) VALUES (?,?,?,?)',
      cid, a, now, leftForA ? now + 500 : null);
    ins('INSERT INTO conversation_participants (conversation_id,user_id,joined_at) VALUES (?,?,?)',
      cid, b, now);
  };
  convo('conv-ab', 'user-a', 'user-b');
  convo('conv-ac', 'user-a', 'user-c');
  convo('conv-bc', 'user-b', 'user-c'); // A is not a participant
  convo('conv-ad', 'user-a', 'user-d', true); // A left this one
  const msg = (id, cid, sender, seq, body, at, deletedAt = null) => ins(
    'INSERT INTO messages (id,conversation_id,country_code,sender_id,client_msg_id,seq,kind,body,created_at,deleted_for_all_at) VALUES (?,?,?,?,?,?,?,?,?,?)',
    id, cid, 'EG', sender, `client-${id}-padding`, seq, 'text',
    body, at, deletedAt);
  // Five visible matches for A, newest first: m5..m1 across two convos.
  msg('m-1', 'conv-ab', 'user-b', 1, 'الكنبة الأولى', now + 1);
  msg('m-2', 'conv-ac', 'user-c', 1, 'الكنبة الثانية', now + 2);
  msg('m-3', 'conv-ab', 'user-a', 2, 'الكنبة الثالثة', now + 3);
  msg('m-4', 'conv-ac', 'user-a', 2, 'الكنبة الرابعة', now + 4);
  msg('m-5', 'conv-ab', 'user-b', 3, 'الكنبة الخامسة', now + 5);
  // Must never surface for A:
  msg('m-x1', 'conv-bc', 'user-b', 1, 'الكنبة سرية بين ب وج', now + 6);
  msg('m-x2', 'conv-ad', 'user-d', 1, 'الكنبة في محادثة تركتها', now + 7);
  msg('m-x3', 'conv-ab', 'user-b', 4, 'الكنبة محذوفة للجميع', now + 8,
    now + 9);
  msg('m-x4', 'conv-ac', 'user-c', 3, 'الكنبة مخفية عني', now + 10);
  ins('INSERT INTO message_hidden (message_id,user_id,country_code,created_at) VALUES (?,?,?,?)',
    'm-x4', 'user-a', 'EG', now + 11);
  const envRef = {};
  const env = { DB: d1Shim(db), SESSION_SIGNING_KEY: KEY,
    DEFAULT_COUNTRY: 'EG',
    CHAT_DO: doNamespace(ChatDO, envRef),
    AUCTION_DO: doNamespace(AuctionDO, envRef) };
  envRef.env = env;
  return { db, now, env };
}

async function auth(sub) {
  const sid = crypto.randomUUID();
  const now = Date.now();
  const tok = await signSessionJwt(
    { sub, country: 'EG', role: 'user', sid }, KEY, { nowMs: now });
  currentDb.prepare(
    'INSERT INTO sessions (id,user_id,token_hash,refresh_hash,created_at,last_used_at,expires_at) VALUES (?,?,?,?,?,?,?)',
  ).run(sid, sub, await sha256Hex(tok),
    await sha256Hex(tok + ':refresh'), now, now, now + 86400000);
  return { authorization: `Bearer ${tok}` };
}

async function search(env, headers, params) {
  const url = new URL('https://api.shaary.net/api/chat/search');
  for (const [k, v] of Object.entries(params)) {
    url.searchParams.set(k, String(v));
  }
  const res = await handlePhase4Route(
    new Request(url, { headers }), env, url);
  return { status: res.status, body: await res.json() };
}

test('global search: isolation, left/hidden/deleted excluded', async () => {
  const { env } = makeWorld();
  const a = await search(env, await auth('user-a'), { q: 'الكنبه' });
  assert.equal(a.status, 200);
  assert.deepEqual(a.body.messages.map((m) => m.id),
    ['m-5', 'm-4', 'm-3', 'm-2', 'm-1']);
  assert.equal(a.body.truncated, false);
  assert.equal(a.body.next_cursor, null);
  // Other participant is named so clients can open the thread even
  // when the conversation is not in the loaded inbox page.
  assert.equal(a.body.messages[0].other_id, 'user-b');
  assert.equal(a.body.messages[0].other_name, 'Name user-b');
  assert.equal(a.body.messages[1].other_id, 'user-c');
  // B sees the B/C secret, never A's A/C messages.
  const b = await search(env, await auth('user-b'), { q: 'الكنبه' });
  assert.equal(b.status, 200);
  assert.ok(b.body.messages.some((m) => m.id === 'm-x1'));
  assert.ok(!b.body.messages.some((m) => m.id === 'm-2'));
  assert.ok(!b.body.messages.some((m) => m.id === 'm-4'));
});

test('global search: empty/invalid query and cursor are 400', async () => {
  const { env } = makeWorld();
  const headers = await auth('user-a');
  assert.equal((await search(env, headers, { q: '   ' })).status, 400);
  assert.equal((await search(env, headers, {})).status, 400);
  assert.equal((await search(env, headers,
    { q: 'كنبة', before_at: '123' })).status, 400);
  assert.equal((await search(env, headers,
    { q: 'كنبة', before_at: 'abc', before_id: 'm-1' })).status, 400);
  assert.equal((await search(env, headers,
    { q: 'كنبة', limit: '0' })).status, 400);
  const unauth = await search(env, {}, { q: 'كنبة' });
  assert.equal(unauth.status, 401);
});

test('global search: cursor pagination has no repeats or skips', async () => {
  const { env } = makeWorld();
  const headers = await auth('user-a');
  const seen = [];
  let cursor = null;
  for (let page = 0; page < 5; page += 1) {
    const params = { q: 'الكنبه', limit: 2 };
    if (cursor) {
      params.before_at = cursor.before_at;
      params.before_id = cursor.before_id;
    }
    const r = await search(env, headers, params);
    assert.equal(r.status, 200);
    seen.push(...r.body.messages.map((m) => m.id));
    cursor = r.body.next_cursor;
    assert.equal(r.body.truncated, cursor !== null);
    if (!cursor) break;
  }
  assert.deepEqual(seen, ['m-5', 'm-4', 'm-3', 'm-2', 'm-1']);
  // Oversized limit clamps to the 50-hit ceiling, never errors open.
  const big = await search(env, headers, { q: 'الكنبه', limit: 9999 });
  assert.equal(big.status, 200);
  assert.equal(big.body.messages.length, 5);
});
