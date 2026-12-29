// Chat/calls audit 2026-12-28: incoming-call push (closed app rings)
// + conversation search beyond the newest 200 messages.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { handlePhase4Route } from '../src/chat-routes.ts';
import { ChatDO, AuctionDO } from '../src/chat-do.ts';
import { pushIncomingCall, notifyUser, BUILTIN_TEMPLATES } from '../src/phase6-notifications.ts';
import { doName, normalizeArabic } from '../src/logic.mjs';
import { signSessionJwt, sha256Hex } from '../src/auth.mjs';

const KEY = 'test-signing-key-chatcalls-20261228';
let currentDb = null;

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
    });
    return wrap([]);
  };
  return {
    prepare: wrapStmt,
    async batch(stmts) { const out = []; for (const s of stmts) out.push(await s.run()); return out; },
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

function makeEnv(db) {
  const envRef = {};
  const env = {
    DB: d1Shim(db),
    SESSION_SIGNING_KEY: KEY,
    DEFAULT_COUNTRY: 'EG',
    CHAT_DO: doNamespace(ChatDO, envRef),
    AUCTION_DO: doNamespace(AuctionDO, envRef),
  };
  envRef.env = env;
  return env;
}

async function auth(sub, country) {
  const sid = crypto.randomUUID();
  const now = Date.now();
  const tok = await signSessionJwt({ sub, country, role: 'user', sid }, KEY, { nowMs: now });
  currentDb.prepare(
    'INSERT INTO sessions (id,user_id,token_hash,refresh_hash,created_at,last_used_at,expires_at) VALUES (?,?,?,?,?,?,?)',
  ).run(sid, sub, await sha256Hex(tok), await sha256Hex(tok + ':refresh'), now, now, now + 86400000);
  return { authorization: `Bearer ${tok}`, 'content-type': 'application/json' };
}

function makeDb() {
  const db = new DatabaseSync(':memory:');
  currentDb = db;
  db.exec('PRAGMA foreign_keys = ON');
  const files = readdirSync(new URL('../migrations/', import.meta.url))
    .filter((f) => f.endsWith('.sql')).sort();
  for (const file of files) {
    db.exec(readFileSync(new URL(`../migrations/${file}`, import.meta.url), 'utf8'));
  }
  const now = Date.now();
  const ins = (sql, ...v) => db.prepare(sql).run(...v);
  ins("INSERT OR IGNORE INTO countries VALUES ('EG','مصر','Egypt','EGP','+20',1,1,?,?)", now, now);
  ins('INSERT INTO categories (id,country_code,slug,name_ar,created_at,updated_at) VALUES (?,?,?,?,?,?)',
    'cat-eg', 'EG', 'cars', 'سيارات', now, now);
  ins('INSERT INTO locations (id,country_code,parent_id,level,slug,name_ar,created_at,updated_at) VALUES (?,?,NULL,?,?,?,?,?)',
    'region-eg', 'EG', 'adm1', 'region', 'المنطقة', now, now);
  ins('INSERT INTO locations (id,country_code,parent_id,level,slug,name_ar,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)',
    'city-eg', 'EG', 'region-eg', 'adm2', 'capital', 'العاصمة', now, now);
  ['seller-eg', 'buyer-eg'].forEach((id, i) => {
    ins('INSERT INTO users (id,country_code,display_name,email,phone_e164,email_verified_at,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)',
      id, 'EG', id, `${id}@example.invalid`, `+20100000040${i}`, now, now, now);
  });
  ins('INSERT INTO listings (id,country_code,seller_id,category_id,city_id,slug,title,description,title_norm,desc_norm,price_minor,currency_code,status,sort_at,published_at,expires_at,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
    'lst-1', 'EG', 'seller-eg', 'cat-eg', 'city-eg', 'lst-1', 'سيارة', 'وصف',
    normalizeArabic('سيارة'), 'وصف', 100000, 'EGP', 'active', now, now, now + 86400000, now, now);
  return { db, now };
}

test('incoming_call template exists in all 6 locales', () => {
  for (const loc of ['ar', 'en', 'ur', 'hi', 'bn', 'fr']) {
    assert.ok(BUILTIN_TEMPLATES.incoming_call[loc][0].length > 0, loc);
  }
});

test('pushIncomingCall: high-priority Expo payload with call ids, invalid input fails closed', async () => {
  const { db, now } = makeDb();
  const env = makeEnv(db);
  db.prepare('INSERT INTO push_subscriptions (id,user_id,country_code,platform,endpoint,created_at,last_seen_at) VALUES (?,?,?,?,?,?,?)')
    .run('sub-1', 'seller-eg', 'EG', 'android', 'ExponentPushToken[abcdefghijklmnopqrstuv]', now, now);
  const sent = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    sent.push({ url: String(url), body: JSON.parse(init.body) });
    return { ok: true, status: 200 };
  };
  try {
    const r = await pushIncomingCall(env, env.DB, {
      callId: 'call-123', conversationId: 'convo-1', callerId: 'buyer-eg',
      calleeId: 'seller-eg', country: 'EG', kind: 'video',
    });
    assert.equal(r.sent, 1);
    assert.equal(sent.length, 1);
    assert.equal(sent[0].body.priority, 'high');
    assert.equal(sent[0].body.channelId, 'shaary_calls');
    assert.equal(sent[0].body.ttl, 45);
    assert.equal(sent[0].body.data.type, 'incoming_call');
    assert.equal(sent[0].body.data.call_id, 'call-123');
    assert.equal(sent[0].body.data.conversation_id, 'convo-1');
    assert.equal(sent[0].body.data.caller_id, 'buyer-eg');
    assert.equal(sent[0].body.data.call_kind, 'video');
    // Self-call and garbage ids never push.
    const bad = await pushIncomingCall(env, env.DB, {
      callId: 'call-124', conversationId: 'convo-1', callerId: 'seller-eg',
      calleeId: 'seller-eg', country: 'EG', kind: 'audio',
    });
    assert.equal(bad.sent, 0);
    assert.equal(sent.length, 1);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test('search finds a message older than the newest 200', async () => {
  const { db, now } = makeDb();
  const env = makeEnv(db);
  const buyer = await auth('buyer-eg', 'EG');
  const call = (path, init) => handlePhase4Route(
    new Request(`https://api.invalid${path}`, init), env,
    new URL(`https://api.invalid${path}`));
  const send = await call('/api/chat/send', {
    method: 'POST', headers: buyer,
    body: JSON.stringify({
      receiver_id: 'seller-eg', listing_id: 'lst-1',
      client_msg_id: 'cm-seed-0001', text: 'أول رسالة عن الفتيس الأوتوماتيك',
    }),
  });
  assert.equal(send.status, 201);
  const sentBody = await send.json();
  const convoId = sentBody.message?.conversation_id || sentBody.conversation_id;
  assert.ok(convoId, JSON.stringify(sentBody).slice(0, 300));
  // 250 newer filler messages push the seed out of the newest 200.
  const ins = db.prepare(
    'INSERT INTO messages (id,conversation_id,country_code,sender_id,client_msg_id,seq,kind,body,created_at) VALUES (?,?,?,?,?,?,?,?,?)');
  for (let i = 0; i < 250; i += 1) {
    ins.run(`fill-${i}`, convoId, 'EG', 'buyer-eg', `cm-fill-${String(i).padStart(4, '0')}`,
      100 + i, 'text', `رسالة عادية رقم ${i}`, now + i);
  }
  const res = await call(
    `/api/chat/conversations/${convoId}/search?q=${encodeURIComponent('الفتيس')}`,
    { headers: buyer });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.messages.length, 1);
  assert.ok(body.messages[0].text.includes('الفتيس'));
  assert.ok(body.scanned > 200, `scanned=${body.scanned}`);
  assert.equal(body.truncated, false);
});

test('normal Expo push rings: default channel + sound (not silent on iOS)', async () => {
  const { db, now } = makeDb();
  const env = makeEnv(db);
  db.prepare('INSERT INTO push_subscriptions (id,user_id,country_code,platform,endpoint,created_at,last_seen_at) VALUES (?,?,?,?,?,?,?)')
    .run('sub-2', 'seller-eg', 'EG', 'ios', 'ExponentPushToken[abcdefghijklmnopqrstuv]', now, now);
  const sent = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    sent.push({ url: String(url), body: JSON.parse(init.body) });
    return { ok: true, status: 200, json: async () => ({ data: [{ status: 'ok' }] }) };
  };
  try {
    const r = await notifyUser(env, env.DB, {
      userId: 'seller-eg', country: 'EG', kind: 'listing_offer',
      category: 'offer', deepLink: '/listing/lst-1',
      dedupeKey: 'expo-sound-test-1', params: { from_user_id: 'buyer-eg' },
    });
    assert.equal(r.status, 'sent');
    assert.equal(sent.length, 1);
    assert.equal(sent[0].body.priority, 'default');
    assert.equal(sent[0].body.channelId, 'default');
    assert.equal(sent[0].body.sound, 'default');
    assert.equal(sent[0].body.data.type, 'listing_offer');
  } finally {
    globalThis.fetch = realFetch;
  }
});
