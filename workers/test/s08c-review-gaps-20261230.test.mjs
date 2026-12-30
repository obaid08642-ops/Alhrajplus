// S08 review-gap fixes: (1) panel approve clears deterministic
// content flags + Arabic banned_word sanitizers + approve-then-
// resume never re-holds; (2) risk-preview routes_to_review
// includes content flags (country words); (4) chat allowlist
// spends once, exact-text only, on edit / forward / auction
// room; (5) my-listings + seller detail read separate
// rejection code/note with moderation_reason fallback;
// (6) proactive evaluateFraud on high publish velocity,
// human queue only, fail-safe; (7) chat-appeals resolve alias.
// Real SQLite + every real migration + D1/DO shims, production
// handlers. (Item 3, FraudPanel lift_ban, is covered by the
// frontend contract test.)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { handlePhase5AdminRoute } from '../src/phase5-admin.ts';
import {
  handleListingsRoute, maybeEvaluateFraudAfterCreate,
} from '../src/listings-routes.ts';
import { handleGapRoute } from '../src/gap-routes.ts';
import { handlePhase4Route } from '../src/chat-routes.ts';
import { ChatDO, AuctionDO } from '../src/chat-do.ts';
import {
  sanitizeModerationFlags, mergeModerationFlags,
  withoutRiskFlags, hasRiskHoldFlag,
} from '../src/listings.mjs';
import { normalizeArabic } from '../src/logic.mjs';
import { signSessionJwt, sha256Hex } from '../src/auth.mjs';

const KEY = 'test-signing-key-s08c-review-gaps';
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
    ['fast-eg', 'user', now],
  ];
  users.forEach(([id, role, created], i) => {
    ins('INSERT INTO users (id,country_code,display_name,email,phone_e164,role,email_verified_at,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?)',
      id, 'EG', id, `${id}@example.invalid`, `+20100000070${i}`, role, now, created, now);
  });
  ins('INSERT INTO banned_words (country_code, word, word_norm, created_by, created_at) VALUES (?,?,?,?,?)',
    'EG', 'زعفران', 'زعفران', 'admin-eg', now);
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
  listing('l-flag', 'seller-eg', 'إعلان محجوز', 'pending_review');
  db.prepare('UPDATE listings SET moderation_flags_json = ? WHERE id = ?')
    .run(JSON.stringify([
      'banned_word:حشيش', 'external_link', 'bank_request',
      'offsite_contact', 'risk_high', 'risk:contact_in_description',
      'phone_spam',
    ]), 'l-flag');
  listing('l-rej', 'seller-eg', 'مرفوض بأعمدة منفصلة', 'rejected');
  db.prepare(
    'UPDATE listings SET moderation_reason = ?, moderated_at = ?, ' +
    'rejection_reason_code = ?, rejection_reason_note = ? WHERE id = ?',
  ).run('misleading_info: نص مدمج قديم', now, 'spam',
    'ملاحظة منفصلة أحدث', 'l-rej');
  listing('l-rej2', 'seller-eg', 'مرفوض بنص مدمج', 'rejected');
  db.prepare(
    'UPDATE listings SET moderation_reason = ?, moderated_at = ? WHERE id = ?',
  ).run('duplicate_listing: نفس الإعلان مكرر', now, 'l-rej2');
  listing('l-rej3', 'seller-eg', 'مرفوض بنص حر', 'hidden');
  db.prepare(
    'UPDATE listings SET moderation_reason = ?, moderated_at = ? WHERE id = ?',
  ).run('سبب حر تماما من المشرف', now, 'l-rej3');
  for (let i = 0; i < 5; i += 1) {
    listing(`l-fast-${i}`, 'fast-eg', 'ايفون رخيص جدا', 'pending_review', now);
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
const listings = (env, path, h, b, m) => call(handleListingsRoute, env, path, h, b, m);
const gap = (env, path, h, b, m) => call(handleGapRoute, env, path, h, b, m);
const chat = (env, path, h, b, m) => call(handlePhase4Route, env, path, h, b, m);

const db = makeDb();
const env = makeEnv(db);
let H = {};

test('S08-C setup: auth headers', async () => {
  H = {
    admin: await auth('admin-eg', 'admin'),
    seller: await auth('seller-eg'),
    buyer: await auth('buyer-eg'),
    buyer2: await auth('buyer2-eg'),
    fast: await auth('fast-eg'),
  };
});

test('S08-C 1a: flag sanitizers accept banned_word Arabic', () => {
  const json = '["banned_word:حشيش","external_link","risk_high"]';
  assert.deepEqual(sanitizeModerationFlags(json),
    ['banned_word:حشيش', 'external_link', 'risk_high']);
  assert.deepEqual(mergeModerationFlags('["phone_spam"]',
    ['banned_word:زعفران']), ['phone_spam', 'banned_word:زعفران']);
  // withoutRiskFlags keeps its name: risk clears, content stays.
  assert.deepEqual(withoutRiskFlags(json),
    ['banned_word:حشيش', 'external_link']);
  assert.equal(hasRiskHoldFlag(json), true);
  assert.equal(sanitizeModerationFlags('["Bad Flag"]'), null);
  assert.equal(sanitizeModerationFlags('["banned_word:"]'), null);
});

test('S08-C 1b: panel approve clears deterministic+risk flags; pause/resume does not re-hold', async () => {
  // Panel list shows the Arabic flag (not corrupt/null).
  const list = await admin(env, '/api/admin/listings?limit=50', H.admin, undefined, 'GET');
  assert.equal(list.status, 200, JSON.stringify(list.body));
  const flagged = list.body.items.find((r) => r.id === 'l-flag');
  assert.ok(flagged, 'l-flag in admin list');
  assert.ok(flagged.moderation_flags?.includes('banned_word:حشيش'),
    JSON.stringify(flagged.moderation_flags));
  const approve = await admin(env, '/api/admin/listings/l-flag/approve',
    H.admin, { reason: 'راجعت الإعلان وهو سليم' });
  assert.equal(approve.status, 200, JSON.stringify(approve.body));
  const row = db.prepare(
    'SELECT status, moderation_flags_json FROM listings WHERE id = ?',
  ).get('l-flag');
  assert.equal(row.status, 'active');
  assert.deepEqual(JSON.parse(row.moderation_flags_json), ['phone_spam']);
  // Seller pause + resume: no stale deterministic flag re-holds.
  const pause = await listings(env, '/api/listings/l-flag/pause', H.seller, {});
  assert.equal(pause.status, 200, JSON.stringify(pause.body));
  assert.equal(pause.body.status, 'paused');
  const resume = await listings(env, '/api/listings/l-flag/resume', H.seller, {});
  assert.equal(resume.status, 200, JSON.stringify(resume.body));
  assert.equal(resume.body.status, 'active');
  assert.equal(db.prepare('SELECT status FROM listings WHERE id = ?')
    .get('l-flag').status, 'active');
});

test('S08-C 2: risk-preview routes_to_review includes content flags + country words', async () => {
  const flagged = await gap(env, '/api/listings/risk-preview', H.seller, {
    title: 'زعفران أصلي للبيع',
    description: 'التفاصيل على example dot com والدفع تحويل بنكي',
    category: 'cars', price: 1000, images: [],
  });
  assert.equal(flagged.status, 200, JSON.stringify(flagged.body));
  assert.equal(flagged.body.routes_to_review, true);
  assert.ok(flagged.body.content_flags.includes('banned_word:زعفران'),
    JSON.stringify(flagged.body.content_flags));
  assert.ok(flagged.body.content_flags.includes('external_link'));
  assert.ok(flagged.body.content_flags.includes('bank_request'));
  assert.equal(flagged.body.content_checked, true);
  const clean = await gap(env, '/api/listings/risk-preview', H.seller, {
    title: 'كنبة نظيفة للبيع',
    description: 'حالة ممتازة والمعاينة في القاهرة والدفع عند الاستلام',
    category: 'cars', price: 1000, images: [],
  });
  assert.equal(clean.status, 200, JSON.stringify(clean.body));
  assert.deepEqual(clean.body.content_flags, []);
  assert.notEqual(clean.body.routes_to_review, true);
});

test('S08-C 5: my-listings + seller detail read separate rejection code/note with fallback', async () => {
  const mine = await listings(env, '/api/listings/me/mine?limit=60',
    H.seller, undefined, 'GET');
  assert.equal(mine.status, 200, JSON.stringify(mine.body));
  const byId = Object.fromEntries(mine.body.items.map((r) => [r.id, r]));
  // Separate columns win over the combined moderation_reason.
  assert.equal(byId['l-rej'].rejection_reason_code, 'spam');
  assert.equal(byId['l-rej'].rejection_reason_note, 'ملاحظة منفصلة أحدث');
  assert.equal(byId['l-rej'].moderation_reason,
    'misleading_info: نص مدمج قديم');
  // Fallback: combined "<code>: <note>" splits.
  assert.equal(byId['l-rej2'].rejection_reason_code, 'duplicate_listing');
  assert.equal(byId['l-rej2'].rejection_reason_note, 'نفس الإعلان مكرر');
  // Fallback: free text is the note, no invented code.
  assert.equal(byId['l-rej3'].rejection_reason_code, null);
  assert.equal(byId['l-rej3'].rejection_reason_note, 'سبب حر تماما من المشرف');
  // Active listing carries nulls (contract keys unchanged).
  assert.equal(byId.l1.rejection_reason_code, null);
  assert.equal(byId.l1.rejection_reason_note, null);
  // Seller detail preview: same separate fields.
  const detail = await listings(env, '/api/listings/l-rej',
    H.seller, undefined, 'GET');
  assert.equal(detail.status, 200, JSON.stringify(detail.body));
  assert.equal(detail.body.rejection_reason_code, 'spam');
  assert.equal(detail.body.rejection_reason_note, 'ملاحظة منفصلة أحدث');
  const detail2 = await listings(env, '/api/listings/l-rej2',
    H.seller, undefined, 'GET');
  assert.equal(detail2.body.rejection_reason_code, 'duplicate_listing');
  assert.equal(detail2.body.rejection_reason_note, 'نفس الإعلان مكرر');
  // Public buyer never sees a rejected listing or its reason.
  const pub = await listings(env, '/api/listings/l-rej',
    H.buyer, undefined, 'GET');
  assert.equal(pub.status, 404);
});

test('S08-C 4+7: allowlist spends once exact-text on edit (resolve alias), forward, auction room', async () => {
  const sendClean = async (cmid, text) => {
    const res = await chat(env, '/api/chat/send', H.buyer, {
      receiver_id: 'seller-eg', listing_id: 'l1',
      client_msg_id: cmid, text,
    });
    assert.equal(res.status, 201, JSON.stringify(res.body));
    return res.body.message;
  };
  const appealAndApprove = async (eventId, viaResolve) => {
    const appeal = await chat(env, '/api/chat/safety/appeal', H.buyer,
      { block_event_id: eventId });
    assert.equal(appeal.status, 200, JSON.stringify(appeal.body));
    const decide = await admin(env,
      `/api/admin/chat-appeals/${eventId}/${viaResolve ? 'resolve' : 'decide'}`,
      H.admin, { decision: 'approve', note: 'خطأ إيجابي موثق' });
    assert.equal(decide.status, 200, JSON.stringify(decide.body));
    assert.equal(decide.body.allowlist.max_uses, 1);
  };

  // --- edit path (admin decides via the resolve alias, item 7)
  const own = await sendClean('cm-s08c-clean1', 'هل الإعلان متاح؟');
  const t1 = 'كلمني على 01012345678 ضروري';
  const blockedSend = await chat(env, '/api/chat/send', H.buyer, {
    receiver_id: 'seller-eg', listing_id: 'l1',
    client_msg_id: 'cm-s08c-block1', text: t1,
  });
  assert.equal(blockedSend.status, 422);
  await appealAndApprove(blockedSend.body.block_event_id, true);
  const edit = await chat(env, `/api/chat/messages/${own.id}`, H.buyer,
    { text: t1 }, 'PATCH');
  assert.equal(edit.status, 200, JSON.stringify(edit.body));
  assert.equal(db.prepare('SELECT body FROM messages WHERE id = ?')
    .get(own.id).body, t1);
  // Allowance spent: editing another message to the same text blocks.
  const own2 = await sendClean('cm-s08c-clean2', 'تمام شكرا');
  const editAgain = await chat(env, `/api/chat/messages/${own2.id}`,
    H.buyer, { text: t1 }, 'PATCH');
  assert.equal(editAgain.status, 422, JSON.stringify(editAgain.body));
  assert.ok(editAgain.body.block_event_id, 'edit block is appealable');
  // Different blocked text was never allowed.
  const editDiff = await chat(env, `/api/chat/messages/${own2.id}`,
    H.buyer, { text: 'كلمني على 01099999999 ضروري' }, 'PATCH');
  assert.equal(editDiff.status, 422);

  // --- forward path (empty-text forward of a blocked source)
  const convoId = own.conversation_id;
  const t2 = 'ادفع هنا pay.example.com بسرعة';
  db.prepare(
    'INSERT INTO messages (id, conversation_id, country_code, sender_id, ' +
    'client_msg_id, seq, kind, body, payload_json, safety_warnings_json, created_at) ' +
    'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
  ).run('src-blocked', convoId, 'EG', 'seller-eg', 'src-blocked-1', 900,
    'text', t2, '{}', '[]', Date.now());
  const fwdBlocked = await chat(env, '/api/chat/send', H.buyer, {
    receiver_id: 'buyer2-eg', client_msg_id: 'cm-s08c-fwd1',
    text: '', forwarded_from_id: 'src-blocked',
  });
  assert.equal(fwdBlocked.status, 422, JSON.stringify(fwdBlocked.body));
  assert.equal(fwdBlocked.body.code ?? fwdBlocked.body.detail,
    'forward_blocked_content');
  assert.ok(fwdBlocked.body.block_event_id, 'forward block is appealable');
  await appealAndApprove(fwdBlocked.body.block_event_id, false);
  const fwd = await chat(env, '/api/chat/send', H.buyer, {
    receiver_id: 'buyer2-eg', client_msg_id: 'cm-s08c-fwd2',
    text: '', forwarded_from_id: 'src-blocked',
  });
  assert.equal(fwd.status, 201, JSON.stringify(fwd.body));
  const fwdAgain = await chat(env, '/api/chat/send', H.buyer, {
    receiver_id: 'buyer2-eg', client_msg_id: 'cm-s08c-fwd3',
    text: '', forwarded_from_id: 'src-blocked',
  });
  assert.equal(fwdAgain.status, 422);

  // --- auction room path
  const t3 = 'تواصل واتساب 01012345678 للاتفاق';
  const roomBlocked = await chat(env, '/api/auctions/l-auc/room/messages',
    H.buyer, { client_msg_id: 'cm-s08c-room1', body: t3 });
  assert.equal(roomBlocked.status, 422, JSON.stringify(roomBlocked.body));
  assert.ok(roomBlocked.body.block_event_id, 'room block is appealable');
  await appealAndApprove(roomBlocked.body.block_event_id, true);
  const room = await chat(env, '/api/auctions/l-auc/room/messages',
    H.buyer, { client_msg_id: 'cm-s08c-room2', body: t3 });
  assert.equal(room.status, 201, JSON.stringify(room.body));
  const roomAgain = await chat(env, '/api/auctions/l-auc/room/messages',
    H.buyer, { client_msg_id: 'cm-s08c-room3', body: t3 });
  assert.equal(roomAgain.status, 422);
  // Every allowance consumed exactly once.
  const uses = db.prepare(
    'SELECT uses, max_uses FROM chat_block_allowlist WHERE user_id = ?',
  ).all('buyer-eg');
  assert.equal(uses.length, 3);
  assert.ok(uses.every((u) => u.uses === 1 && u.max_uses === 1),
    JSON.stringify(uses));
});

test('S08-C 6: high publish velocity queues human fraud review, never auto-ban, fail-safe', async () => {
  // Below threshold: old seller creates one listing, no alert.
  const normal = await listings(env, '/api/listings', H.seller, {
    title: 'كنبة جلد طبيعي', description: 'حالة ممتازة',
    category_id: 'cat-eg', city_id: 'city-eg',
    price_minor: 100000, attrs: {},
  });
  assert.equal(normal.status, 201, JSON.stringify(normal.body));
  assert.equal(db.prepare(
    "SELECT COUNT(*) n FROM fraud_alerts WHERE user_id = 'seller-eg'",
  ).get().n, 0);
  // fast-eg: new account + 5 seeded in the last hour; the 6th
  // create crosses the score velocity band (>5/1h).
  const sixth = await listings(env, '/api/listings', H.fast, {
    title: 'ايفون رخيص جدا', description: 'سعر نهائي',
    category_id: 'cat-eg', city_id: 'city-eg',
    price_minor: 100000, attrs: {},
  });
  assert.equal(sixth.status, 201, JSON.stringify(sixth.body));
  const alert = db.prepare(
    "SELECT * FROM fraud_alerts WHERE user_id = 'fast-eg' AND status IN ('open','reviewing')",
  ).get();
  assert.ok(alert, 'proactive fraud alert queued on velocity');
  assert.ok(alert.score >= 60, `score=${alert.score}`);
  // Human queue only: account and listings untouched.
  assert.equal(db.prepare('SELECT status FROM users WHERE id = ?')
    .get('fast-eg').status, 'active');
  assert.equal(db.prepare(
    "SELECT COUNT(*) n FROM listings WHERE seller_id = 'fast-eg' AND status = 'hidden'",
  ).get().n, 0);
  // Fail-safe: broken DB never throws into publish.
  assert.equal(await maybeEvaluateFraudAfterCreate(
    {}, 'EG', 'fast-eg', Date.now()), false);
  assert.equal(await maybeEvaluateFraudAfterCreate(
    { prepare() { throw new Error('db down'); } },
    'EG', 'fast-eg', Date.now()), false);
});

test('S08-C 3: fraud appeal approve lifts ban only with explicit lift_ban:true', async () => {
  const now = Date.now();
  db.prepare(
    "UPDATE users SET status = 'banned', banned_reason = 'fraud' WHERE id = 'fast-eg'",
  ).run();
  const mkAppeal = (id) => db.prepare(
    'INSERT INTO admin_appeals (id,country_code,kind,user_id,status,reason,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)',
  ).run(id, 'EG', 'fraud', 'fast-eg', 'pending', 'مش أنا', now, now);
  // Panel payload without the ticked box: no lift_ban field.
  mkAppeal('fraud-s08c-1');
  const noLift = await admin(env,
    '/api/admin/fraud/appeals/fraud-s08c-1/decide', H.admin,
    { decision: 'approve', reason: 'مراجعة احتيال موثقة' });
  assert.equal(noLift.status, 200, JSON.stringify(noLift.body));
  assert.equal(db.prepare('SELECT status FROM users WHERE id = ?')
    .get('fast-eg').status, 'banned');
  // Explicit opt-in payload the checkbox sends.
  mkAppeal('fraud-s08c-2');
  const lift = await admin(env,
    '/api/admin/fraud/appeals/fraud-s08c-2/decide', H.admin,
    { decision: 'approve', reason: 'مراجعة احتيال موثقة', lift_ban: true });
  assert.equal(lift.status, 200, JSON.stringify(lift.body));
  assert.equal(lift.body.side_effect, 'ban_lifted');
  assert.equal(db.prepare('SELECT status FROM users WHERE id = ?')
    .get('fast-eg').status, 'active');
});
