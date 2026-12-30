// S08 remaining review gaps: (1) publish-velocity evaluateFraud
// hook on bulk-import commit (groupc) and draft-publish create
// (groupa), same >5/1h or >20/24h bands, human queue only,
// fail-safe; (2) POST /api/chat/guardian/check honors a valid
// approved-appeal allowlist (peek only, never consumes);
// (3) one allowlist text hash (strip+trim) across send / edit /
// forward / auction room / guardian / appeal-by-text, with
// legacy strip-only hashes still matching at peek and being
// the row consumed. Real SQLite + every real migration +
// D1/DO shims, production handlers.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';
import { handlePhase5AdminRoute } from '../src/phase5-admin.ts';
import { handleGroupARoute } from '../src/groupa-routes.ts';
import { handleGroupCRoute } from '../src/groupc-routes.ts';
import { handlePhase4Route } from '../src/chat-routes.ts';
import { ChatDO, AuctionDO } from '../src/chat-do.ts';
import { normalizeArabic } from '../src/logic.mjs';
import { signSessionJwt, sha256Hex } from '../src/auth.mjs';

const KEY = 'test-signing-key-s08d-review-gaps2';
const sha256 = (t) => createHash('sha256').update(t).digest('hex');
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
      _sql: sql, _values: values,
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
      } catch (err) { db.exec('ROLLBACK'); throw err; }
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
function makeEnv(db) {
  const envRef = { env: null };
  const env = {
    DB: d1Shim(db), SESSION_SIGNING_KEY: KEY, DEFAULT_COUNTRY: 'EG',
    CHAT_DO: doNamespace(ChatDO, envRef),
    AUCTION_DO: doNamespace(AuctionDO, envRef),
  };
  envRef.env = env;
  return env;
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
  ins("INSERT INTO locations (id,country_code,parent_id,level,slug,name_ar,created_at,updated_at) VALUES (?,?,NULL,'adm1',?,?,?,?)",
    'region-eg', 'EG', 'region-eg', 'region-eg', now, now);
  ins("INSERT INTO locations (id,country_code,parent_id,level,slug,name_ar,created_at,updated_at) VALUES (?,?,?,'adm2',?,?,?,?)",
    'city-eg', 'EG', 'region-eg', 'cairo', 'القاهرة', now, now);
  const old = now - 400 * 86400_000;
  const users = [
    ['admin-eg', 'admin', old], ['seller-eg', 'user', old],
    ['buyer-eg', 'user', old], ['buyer2-eg', 'user', old],
    ['bulk-eg', 'user', now], ['draft-eg', 'user', now],
  ];
  users.forEach(([id, role, created], i) => {
    ins('INSERT INTO users (id,country_code,display_name,email,phone_e164,role,email_verified_at,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?)',
      id, 'EG', id, `${id}@example.invalid`, `+20100000080${i}`, role, now, created, now);
  });
  const listing = (id, seller, title, status = 'active', created = old) => {
    ins(
      'INSERT INTO listings (id,country_code,seller_id,category_id,city_id,slug,title,' +
      'description,title_norm,desc_norm,price_minor,currency_code,price_type,status,' +
      'attrs_json,sort_at,published_at,expires_at,created_at,updated_at) ' +
      'VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
      id, 'EG', seller, 'cat-eg', 'city-eg', id, title, 'وصف',
      normalizeArabic(title), 'وصف', 50000000, 'EGP', 'fixed', status,
      '{}', now, now, now + 86400_000, created, now,
    );
  };
  listing('l1', 'seller-eg', 'النترا مصرية');
  listing('l-auc', 'seller-eg', 'مزاد سيارة');
  for (let i = 0; i < 5; i += 1) {
    listing(`l-draftfast-${i}`, 'draft-eg', 'ايفون رخيص جدا', 'pending_review', now);
  }
  ins('INSERT INTO auctions (id,listing_id,country_code,seller_id,start_price_minor,currency_code,status,starts_at,ends_at,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)',
    'auc1', 'l-auc', 'EG', 'seller-eg', 100000, 'EGP', 'live', now - 1000, now + 86400_000, now, now);
  return db;
}

async function auth(sub, role = 'user') {
  const sid = crypto.randomUUID();
  const now = Date.now();
  const tok = await signSessionJwt({ sub, country: 'EG', role, sid }, KEY, { nowMs: now });
  currentDb.prepare(
    'INSERT INTO sessions (id,user_id,token_hash,refresh_hash,created_at,last_used_at,expires_at) VALUES (?,?,?,?,?,?,?)',
  ).run(sid, sub, await sha256Hex(tok), await sha256Hex(tok + ':r'), now, now, now + 86400_000);
  return { authorization: `Bearer ${tok}`, 'content-type': 'application/json' };
}
const call = async (handler, env, path, headers, body, method = 'POST') => {
  const req = new Request(`https://api.invalid${path}`, {
    method, headers,
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const res = await handler(req, env, new URL(req.url));
  assert.notEqual(res, null, `${method} ${path} unrouted`);
  return { status: res.status, body: await res.json().catch(() => null) };
};
const admin = (env, path, h, b, m) => call(handlePhase5AdminRoute, env, path, h, b, m);
const groupa = (env, path, h, b, m) => call(handleGroupARoute, env, path, h, b, m);
const groupc = (env, path, h, b, m) => call(handleGroupCRoute, env, path, h, b, m);
const chat = (env, path, h, b, m) => call(handlePhase4Route, env, path, h, b, m);

const db = makeDb();
const env = makeEnv(db);
let H = {};
const alertOf = (uid) => db.prepare(
  "SELECT * FROM fraud_alerts WHERE user_id = ? AND status IN ('open','reviewing')",
).get(uid);
const usesOf = (id) => db.prepare(
  'SELECT uses FROM chat_block_allowlist WHERE id = ?',
).get(id)?.uses;

test('S08-D setup: auth headers', async () => {
  H = {
    admin: await auth('admin-eg', 'admin'),
    seller: await auth('seller-eg'),
    buyer: await auth('buyer-eg'),
    buyer2: await auth('buyer2-eg'),
    bulk: await auth('bulk-eg'),
    draft: await auth('draft-eg'),
  };
});

test('S08-D 1a: bulk-import velocity queues human fraud review; below band and update-only do not', async () => {
  // Below band: old seller imports one row, no alert.
  const one = await groupc(env, '/api/seller/bulk-import/commit', H.seller, {
    rows: [{ external_id: 'slow-1', title: 'كنبة جلد طبيعي', description: 'وصف كامل للكنبة', price: 5000, category: 'cars', city: 'cairo' }],
  });
  assert.equal(one.status, 200, JSON.stringify(one.body));
  assert.equal(one.body.created, 1);
  assert.equal(alertOf('seller-eg'), undefined);
  // New account imports 6 same-title rows in one commit:
  // crosses >5/1h (and >5/24h) in a single publish burst.
  const rows = Array.from({ length: 6 }, (_, i) => ({
    external_id: `burst-${i}`, title: 'ايفون رخيص جدا',
    description: 'سعر نهائي للبيع السريع', price: 1000,
    category: 'cars', city: 'cairo',
  }));
  const burst = await groupc(env, '/api/seller/bulk-import/commit', H.bulk, { rows });
  assert.equal(burst.status, 200, JSON.stringify(burst.body));
  assert.equal(burst.body.created, 6, JSON.stringify(burst.body));
  const alert = alertOf('bulk-eg');
  assert.ok(alert, 'proactive fraud alert queued on bulk velocity');
  assert.ok(alert.score >= 60, `score=${alert.score}`);
  // Human queue only: account active, rows pending_review, none hidden.
  assert.equal(db.prepare('SELECT status FROM users WHERE id = ?')
    .get('bulk-eg').status, 'active');
  assert.equal(db.prepare(
    "SELECT COUNT(*) n FROM listings WHERE seller_id = 'bulk-eg' AND status = 'hidden'",
  ).get().n, 0);
  assert.equal(db.prepare(
    "SELECT COUNT(*) n FROM listings WHERE seller_id = 'bulk-eg' AND status = 'pending_review'",
  ).get().n, 6);
  // Update-only commit creates nothing: no re-evaluation.
  const upd = await groupc(env, '/api/seller/bulk-import/commit', H.bulk, {
    rows: [{ external_id: 'burst-0', title: 'ايفون رخيص جدا محدث', description: 'وصف محدث كامل', price: 900, category: 'cars', city: 'cairo' }],
  });
  assert.equal(upd.body.updated, 1, JSON.stringify(upd.body));
  assert.equal(alertOf('bulk-eg').occurrences, alert.occurrences);
});

test('S08-D 1b: draft-publish create velocity queues human fraud review; below band does not', async () => {
  const publishDraft = async (headers, title) => {
    const created = await groupa(env, '/api/users/me/listing-drafts', headers, {
      payload: {
        title, description: 'وصف كامل للإعلان', category_id: 'cat-eg',
        city_id: 'city-eg', price: 1000, currency: 'EGP',
      },
    });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    return groupa(env,
      `/api/users/me/listing-drafts/${created.body.id}/publish`,
      headers, { idempotency_key: `pub-${created.body.id}` });
  };
  // Below band: old seller (2 recent listings) publishes one draft.
  const slow = await publishDraft(H.seller, 'طاولة خشب طبيعي');
  assert.equal(slow.status, 200, JSON.stringify(slow.body));
  assert.equal(alertOf('seller-eg'), undefined);
  // draft-eg: new account + 5 seeded in the last hour; the
  // draft-publish create is the 6th, crossing >5/1h.
  const fast = await publishDraft(H.draft, 'ايفون رخيص جدا');
  assert.equal(fast.status, 200, JSON.stringify(fast.body));
  assert.equal(fast.body.already_published, false);
  const alert = alertOf('draft-eg');
  assert.ok(alert, 'proactive fraud alert queued on draft-publish velocity');
  assert.ok(alert.score >= 60, `score=${alert.score}`);
  assert.equal(db.prepare('SELECT status FROM users WHERE id = ?')
    .get('draft-eg').status, 'active');
  assert.equal(db.prepare(
    "SELECT COUNT(*) n FROM listings WHERE seller_id = 'draft-eg' AND status = 'hidden'",
  ).get().n, 0);
});

test('S08-D 2+3: guardian peek honors allowlist without consuming; unified hash spends across surfaces', async () => {
  const t1 = 'كلمني على 01012345678 ضروري';
  // Blocked send with padding; event stores the unified hash.
  const blocked = await chat(env, '/api/chat/send', H.buyer, {
    receiver_id: 'seller-eg', listing_id: 'l1',
    client_msg_id: 'cm-s08d-block1', text: `  ${t1}  `,
  });
  assert.equal(blocked.status, 422, JSON.stringify(blocked.body));
  const eventId = blocked.body.block_event_id;
  assert.ok(eventId);
  assert.equal(db.prepare('SELECT text_hash FROM chat_block_events WHERE id = ?')
    .get(eventId).text_hash, sha256(t1));
  // Appeal by padded draft text finds the event.
  const appeal = await chat(env, '/api/chat/safety/appeal', H.buyer,
    { text: `  ${t1}\n`, receiver_id: 'seller-eg' });
  assert.equal(appeal.status, 200, JSON.stringify(appeal.body));
  assert.equal(appeal.body.block_event_id, eventId);
  const decide = await admin(env,
    `/api/admin/chat-appeals/${eventId}/decide`, H.admin,
    { decision: 'approve', note: 'خطأ إيجابي موثق' });
  assert.equal(decide.status, 200, JSON.stringify(decide.body));
  const row = db.prepare(
    'SELECT id, uses FROM chat_block_allowlist WHERE user_id = ? AND text_hash = ?',
  ).get('buyer-eg', sha256(t1));
  assert.ok(row, 'allowlist row carries unified hash');
  // Guardian: padded exact text is NOT reported blocked, twice,
  // and the allowance is untouched (peek only).
  for (const text of [`  ${t1}  `, t1]) {
    const g = await chat(env, '/api/chat/guardian/check', H.buyer, { text });
    assert.equal(g.status, 200, JSON.stringify(g.body));
    assert.equal(g.body.block.blocked, false, JSON.stringify(g.body));
    assert.equal(g.body.block.allowlisted, true);
    assert.deepEqual(g.body.block.codes, []);
  }
  assert.equal(usesOf(row.id), 0);
  // A different blocked text still reports blocked.
  const other = await chat(env, '/api/chat/guardian/check', H.buyer,
    { text: 'كلمني على 01099999999 ضروري' });
  assert.equal(other.body.block.blocked, true);
  // Spend the same allowance on a DIFFERENT surface (auction
  // room, padded body): unified hash matches there too.
  const room = await chat(env, '/api/auctions/l-auc/room/messages',
    H.buyer, { client_msg_id: 'cm-s08d-room1', body: `  ${t1}  ` });
  assert.equal(room.status, 201, JSON.stringify(room.body));
  assert.equal(usesOf(row.id), 1);
  // Spent: guardian reports blocked again, room blocks again.
  const gAfter = await chat(env, '/api/chat/guardian/check', H.buyer,
    { text: t1 });
  assert.equal(gAfter.body.block.blocked, true);
  const roomAgain = await chat(env, '/api/auctions/l-auc/room/messages',
    H.buyer, { client_msg_id: 'cm-s08d-room2', body: t1 });
  assert.equal(roomAgain.status, 422);
});

test('S08-D 3b: legacy strip-only allowlist hash matches guardian peek and is the row consumed on edit/forward; unified hash on edit', async () => {
  const now = Date.now();
  const legacyRow = (id, text) => {
    // Pre-unification send/edit rows hashed strip-only text:
    // padding included, exactly as stored here.
    db.prepare(
      'INSERT INTO chat_block_events (id, country_code, sender_id, ' +
      'codes_json, text_hash, appeal_status, created_at) ' +
      "VALUES (?, 'EG', 'buyer-eg', '[\"phone_number\"]', ?, 'approved', ?)",
    ).run(`ev-${id}`, sha256(text), now);
    db.prepare(
      'INSERT INTO chat_block_allowlist (id, country_code, user_id, ' +
      'block_event_id, text_hash, max_uses, uses, created_at, expires_at) ' +
      'VALUES (?, ?, ?, ?, ?, 1, 0, ?, ?)',
    ).run(id, 'EG', 'buyer-eg', `ev-${id}`, sha256(text), now, now + 86400_000);
  };
  // Legacy row for the padded form: guardian peek and the edit
  // spend present the same padded text, so the strip-only
  // candidate form matches and that row is consumed. (A legacy
  // padded hash cannot match a trimmed presentation -- the
  // padding is unrecoverable from the hash; new rows are
  // unified, see S08-D 2+3.)
  const t2 = 'ادفع هنا pay.example.com بسرعة';
  legacyRow('legacy-edit', `  ${t2}  `);
  const g = await chat(env, '/api/chat/guardian/check', H.buyer,
    { text: `  ${t2}  ` });
  assert.equal(g.body.block.blocked, false, JSON.stringify(g.body));
  assert.equal(usesOf('legacy-edit'), 0);
  const sent = await chat(env, '/api/chat/send', H.buyer, {
    receiver_id: 'seller-eg', listing_id: 'l1',
    client_msg_id: 'cm-s08d-legacy-clean', text: 'تمام، شكرا لك',
  });
  assert.equal(sent.status, 201, JSON.stringify(sent.body));
  const legacyEdit = await chat(env,
    `/api/chat/messages/${sent.body.message.id}`, H.buyer,
    { text: `  ${t2}  ` }, 'PATCH');
  assert.equal(legacyEdit.status, 200, JSON.stringify(legacyEdit.body));
  assert.equal(usesOf('legacy-edit'), 1);
  // Forward spend: source body stored padded, legacy row hashes
  // that padded stored form.
  const t3 = 'تواصل واتساب 01012345678 للاتفاق';
  const convoId = sent.body.message.conversation_id;
  db.prepare(
    'INSERT INTO messages (id, conversation_id, country_code, sender_id, ' +
    'client_msg_id, seq, kind, body, payload_json, safety_warnings_json, created_at) ' +
    'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
  ).run('src-padded', convoId, 'EG', 'seller-eg', 'src-padded-1', 901,
    'text', `  ${t3}  `, '{}', '[]', now);
  legacyRow('legacy-fwd', `  ${t3}  `);
  const fwd = await chat(env, '/api/chat/send', H.buyer, {
    receiver_id: 'buyer2-eg', client_msg_id: 'cm-s08d-legacy-fwd',
    text: '', forwarded_from_id: 'src-padded',
  });
  assert.equal(fwd.status, 201, JSON.stringify(fwd.body));
  assert.equal(usesOf('legacy-fwd'), 1);
  // Edit spend under the unified hash: approve via blocked send,
  // then edit a clean message to the padded form.
  const clean = await chat(env, '/api/chat/send', H.buyer, {
    receiver_id: 'seller-eg', listing_id: 'l1',
    client_msg_id: 'cm-s08d-clean1', text: 'هل الإعلان متاح؟',
  });
  assert.equal(clean.status, 201, JSON.stringify(clean.body));
  const t4 = 'رقمي 01055555555 اتصل بي';
  const blocked = await chat(env, '/api/chat/send', H.buyer, {
    receiver_id: 'seller-eg', listing_id: 'l1',
    client_msg_id: 'cm-s08d-block4', text: t4,
  });
  assert.equal(blocked.status, 422);
  const appeal = await chat(env, '/api/chat/safety/appeal', H.buyer,
    { block_event_id: blocked.body.block_event_id });
  assert.equal(appeal.status, 200, JSON.stringify(appeal.body));
  const decide = await admin(env,
    `/api/admin/chat-appeals/${blocked.body.block_event_id}/decide`,
    H.admin, { decision: 'approve', note: 'خطأ إيجابي موثق' });
  assert.equal(decide.status, 200, JSON.stringify(decide.body));
  const edit = await chat(env,
    `/api/chat/messages/${clean.body.message.id}`, H.buyer,
    { text: `  ${t4}  ` }, 'PATCH');
  assert.equal(edit.status, 200, JSON.stringify(edit.body));
  assert.equal(db.prepare('SELECT body FROM messages WHERE id = ?')
    .get(clean.body.message.id).body, t4);
  const row4 = db.prepare(
    'SELECT uses FROM chat_block_allowlist WHERE user_id = ? AND text_hash = ?',
  ).get('buyer-eg', sha256(t4));
  assert.equal(row4.uses, 1);
});
