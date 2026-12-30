// U-017 report context snapshot: server-captured, immutable,
// masked, shown to reviewer + reporter. Real SQLite + migrations.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { handlePhase5TrustRoute } from '../src/phase5-trust.ts';
import { handlePhase5AdminRoute } from '../src/phase5-admin.ts';
import { handlePhase4Route } from '../src/chat-routes.ts';
import { ChatDO, AuctionDO } from '../src/chat-do.ts';
import { normalizeArabic } from '../src/logic.mjs';
import { signSessionJwt, sha256Hex } from '../src/auth.mjs';

const KEY = 'test-signing-key-s08b-contract-suite';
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
  ins("INSERT OR IGNORE INTO countries VALUES ('SA','السعودية','Saudi Arabia','SAR','+966',1,0,?,?)", now, now);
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
    ['outsider-eg', 'user', old], ['bad-eg', 'user', now],
  ];
  users.forEach(([id, role, created], i) => {
    ins('INSERT INTO users (id,country_code,display_name,email,phone_e164,role,email_verified_at,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?)',
      id, 'EG', id, `${id}@example.invalid`, `+20100000060${i}`, role, now, created, now);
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
  listing('l-rej', 'seller-eg', 'إعلان مرفوض', 'rejected');
  listing('l-pend', 'seller-eg', 'إعلان معلق', 'pending_review');
  for (let i = 0; i < 6; i += 1) listing(`l-bad-${i}`, 'bad-eg', 'ايفون رخيص جدا', 'active', now);
  ins('INSERT INTO listing_comments (id,listing_id,country_code,author_id,body,status,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)',
    'c1', 'l1', 'EG', 'buyer2-eg', 'تعليق مسيء', 'visible', now, now);
  ins('INSERT INTO listing_questions (id,listing_id,country_code,asker_id,question,answer,status,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?)',
    'q1', 'l1', 'EG', 'buyer2-eg', 'متاح؟', 'حول عربون أولا', 'visible', now, now);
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
const trust = (env, path, h, b, m) => call(handlePhase5TrustRoute, env, path, h, b, m);
const admin = (env, path, h, b, m) => call(handlePhase5AdminRoute, env, path, h, b, m);
const chat = (env, path, h, b, m) => call(handlePhase4Route, env, path, h, b, m);

const db = makeDb();
const env = makeEnv(db);
let H = {};


test('U-017 setup', async () => {
  H = {
    admin: await auth('admin-eg', 'admin'),
    seller: await auth('seller-eg'),
    buyer: await auth('buyer-eg'),
    buyer2: await auth('buyer2-eg'),
    outsider: await auth('outsider-eg'),
  };
});

test('U-017 listing snapshot survives later edit; mine + admin see it', async () => {
  const rep = await trust(env, '/api/reports', H.buyer,
    { target_type: 'listing', target_id: 'l1', reason: 'scam',
      details: 'طلب عربون' });
  assert.equal(rep.status, 200, JSON.stringify(rep.body));
  assert.equal(rep.body.context_snapshot.kind, 'listing');
  assert.equal(rep.body.context_snapshot.title, 'النترا مصرية');
  assert.equal(rep.body.context_snapshot.listing_title, 'النترا مصرية');
  assert.ok(rep.body.context_snapshot.captured_at > 0);
  // Target edited + hidden after the report: snapshot unchanged.
  db.prepare("UPDATE listings SET title='عنوان معدل', status='hidden' WHERE id='l1'").run();
  const mine = await trust(env, '/api/reports/mine', H.buyer, undefined, 'GET');
  assert.equal(mine.status, 200);
  const mineRow = mine.body.items.find((r) => r.id === rep.body.id);
  assert.equal(mineRow.context_snapshot.title, 'النترا مصرية');
  const adminList = await admin(env, '/api/admin/reports?limit=50', H.admin, undefined, 'GET');
  const adminRow = adminList.body.items.find((r) => r.id === rep.body.id);
  assert.equal(adminRow.context_snapshot.title, 'النترا مصرية');
  assert.equal(adminRow.context_snapshot_json, undefined);
  // Dedupe returns the ORIGINAL snapshot, never recaptures.
  const again = await trust(env, '/api/reports', H.buyer,
    { target_type: 'listing', target_id: 'l1', reason: 'spam' });
  assert.equal(again.body.deduplicated, true);
  assert.equal(again.body.context_snapshot.title, 'النترا مصرية');
  // No auto-ban from a report/snapshot.
  assert.equal(db.prepare("SELECT status FROM users WHERE id='seller-eg'")
    .get().status, 'active');
});

test('U-017 message snapshot masks phone/email, keeps URL host only', async () => {
  // Direct row: chat guard would block phone/link at send time, but
  // legacy/other-lane rows can still carry them into a report.
  const now = Date.now();
  db.prepare('INSERT INTO conversations (id,country_code,listing_id,kind,last_seq,created_at,updated_at) VALUES (?,?,?,?,?,?,?)')
    .run('conv-u017', 'EG', 'l1', 'direct', 1, now, now);
  for (const uid of ['buyer-eg', 'seller-eg']) {
    db.prepare('INSERT INTO conversation_participants (conversation_id,user_id,role,joined_at) VALUES (?,?,?,?)')
      .run('conv-u017', uid, 'member', now);
  }
  db.prepare('INSERT INTO messages (id,conversation_id,country_code,sender_id,client_msg_id,seq,kind,body,created_at) VALUES (?,?,?,?,?,?,?,?,?)')
    .run('msg-u017', 'conv-u017', 'EG', 'buyer-eg', 'cm-u017-0001', 1, 'text',
      'كلمني 01001234567 أو a@b.com وادفع https://evil.example/pay?token=secret123', now);
  const mid = 'msg-u017';
  const rep = await chat(env, `/api/chat/messages/${mid}/report`, H.seller,
    { reason: 'scam', details: 'رابط دفع' });
  assert.equal(rep.status, 200, JSON.stringify(rep.body));
  const snap = rep.body.context_snapshot;
  assert.equal(snap.kind, 'message');
  assert.ok(!snap.text.includes('01001234567'), snap.text);
  assert.ok(!snap.text.includes('a@b.com'), snap.text);
  assert.ok(!snap.text.includes('secret123'), snap.text);
  assert.ok(snap.text.includes('evil.example'), snap.text);
  // Non-participant still 404, no snapshot leak.
  const out = await chat(env, `/api/chat/messages/${mid}/report`,
    H.outsider, { reason: 'scam' });
  assert.equal(out.status, 404);
});

test('U-017 comment/question-answer/user/auction snapshots', async () => {
  const comment = await trust(env, '/api/listing-comments/c1/report',
    H.buyer, { reason: 'offensive' });
  assert.equal(comment.body.context_snapshot.kind, 'comment');
  assert.equal(comment.body.context_snapshot.text, 'تعليق مسيء');
  const answer = await trust(env, '/api/listing-questions/q1/report',
    H.buyer2, { reason: 'scam', target: 'answer' });
  assert.equal(answer.body.context_snapshot.kind, 'answer');
  assert.equal(answer.body.context_snapshot.answer, 'حول عربون أولا');
  assert.equal(answer.body.context_snapshot.question, 'متاح؟');
  const user = await trust(env, '/api/reports', H.buyer,
    { target_type: 'user', target_id: 'seller-eg', reason: 'scam' });
  assert.equal(user.body.context_snapshot.kind, 'user');
  assert.equal(user.body.context_snapshot.author_name, 'seller-eg');
  const auction = await chat(env, '/api/auctions/l-auc/report', H.buyer,
    { reason: 'scam', details: '' });
  assert.equal(auction.status, 201, JSON.stringify(auction.body));
  assert.equal(auction.body.context_snapshot.kind, 'auction');
  assert.equal(auction.body.context_snapshot.listing_title, 'مزاد سيارة');
  assert.equal(auction.body.context_snapshot.auction_id, 'auc1');
});

test('U-017 pre-0071 DB: report still lands, snapshot honestly null', async () => {
  const db2 = makeDb();
  db2.exec('ALTER TABLE reports DROP COLUMN context_snapshot_json');
  const env2 = makeEnv(db2);
  const buyer = await auth('buyer-eg');
  const rep = await trust(env2, '/api/reports', buyer,
    { target_type: 'listing', target_id: 'l1', reason: 'scam' });
  assert.equal(rep.status, 200, JSON.stringify(rep.body));
  assert.equal(rep.body.context_snapshot, null);
  const mine = await trust(env2, '/api/reports/mine', buyer, undefined, 'GET');
  assert.equal(mine.status, 200);
  assert.equal(mine.body.items[0].context_snapshot, null);
});
