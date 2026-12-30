// S08-B contract tests: literal web/mobile/admin-panel payloads
// against the unified report/appeal contract. Real SQLite + every
// real migration (incl. 0051) + D1/DO shims, production handlers.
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
let messageId = null;
let listingReportId = null;

test('S08-B reports: every client reason accepted, stored canonical', async () => {
  H = {
    admin: await auth('admin-eg', 'admin'),
    seller: await auth('seller-eg'),
    buyer: await auth('buyer-eg'),
    buyer2: await auth('buyer2-eg'),
    outsider: await auth('outsider-eg'),
    bad: await auth('bad-eg'),
  };
  // Web listing detail: {target_type:'listing', reason:'fraud'|'prohibited'|...}
  const fraud = await trust(env, '/api/reports', H.buyer,
    { target_type: 'listing', target_id: 'l1', reason: 'fraud' });
  assert.equal(fraud.status, 200, JSON.stringify(fraud.body));
  assert.equal(fraud.body.reason, 'scam');
  assert.equal(fraud.body.severity, 'high');
  assert.ok(fraud.body.sla_due_at);
  listingReportId = fraud.body.id;
  const prohibited = await trust(env, '/api/reports', H.buyer2,
    { target_type: 'listing', target_id: 'l1', reason: 'prohibited' });
  assert.equal(prohibited.body.reason, 'prohibited_item');
  // Mobile seller profile / chat header: user + 'inappropriate'
  const userRep = await trust(env, '/api/reports', H.buyer,
    { target_type: 'user', target_id: 'seller-eg', reason: 'inappropriate' });
  assert.equal(userRep.status, 200);
  assert.equal(userRep.body.reason, 'offensive');
  // Web comment prompt: free text
  const comment = await trust(env, '/api/listing-comments/c1/report', H.buyer,
    { reason: 'التعليق فيه شتائم واضحة' });
  assert.equal(comment.status, 200, JSON.stringify(comment.body));
  assert.equal(comment.body.reason, 'other');
  assert.ok(comment.body.details.includes('شتائم'));
  // Mobile comment: inappropriate_content (dedupe returns first)
  const comment2 = await trust(env, '/api/listing-comments/c1/report', H.outsider,
    { reason: 'inappropriate_content' });
  assert.equal(comment2.body.reason, 'offensive');
  // Question answer report: asker accuses the seller's answer
  const answer = await trust(env, '/api/listing-questions/q1/report', H.buyer2,
    { reason: 'inappropriate_content', target: 'answer' });
  assert.equal(answer.status, 200, JSON.stringify(answer.body));
  assert.equal(answer.body.reason, 'offensive');
  assert.ok(answer.body.details.includes('[target:answer]'));
  // Auction mobile: fraud + details:'' ; web: scam/spam/other + details
  const auction = await chat(env, '/api/auctions/l-auc/report', H.buyer,
    { reason: 'fraud', details: '' });
  assert.equal(auction.status, 201, JSON.stringify(auction.body));
  assert.equal(auction.body.reason, 'scam');
  // Unknown code on /reports still rejected (not free text there)
  const badReason = await trust(env, '/api/reports', H.outsider,
    { target_type: 'listing', target_id: 'l1', reason: 'nope' });
  assert.equal(badReason.status, 422);
  // Message report: participant ok, non-participant 404
  const sent = await chat(env, '/api/chat/send', H.buyer, {
    receiver_id: 'seller-eg', listing_id: 'l1',
    client_msg_id: 'cm-s08b-0001', text: 'حول لي عربون بره المنصة',
  });
  assert.equal(sent.status, 201, JSON.stringify(sent.body));
  messageId = sent.body.message.id;
  const msgRep = await chat(env, `/api/chat/messages/${messageId}/report`, H.seller,
    { reason: 'scam_safety_warning:advance_payment,qr_code' });
  assert.equal(msgRep.status, 200, JSON.stringify(msgRep.body));
  assert.equal(msgRep.body.reason, 'scam');
  assert.equal(msgRep.body.severity, 'high');
  const stored = db.prepare(
    "SELECT details FROM reports WHERE target_type='message' AND target_id=?",
  ).get(messageId);
  assert.ok(stored.details.includes('scam_safety_warning:advance_payment'));
  const outsider = await chat(env, `/api/chat/messages/${messageId}/report`, H.outsider,
    { reason: 'inappropriate_content' });
  assert.equal(outsider.status, 404);
  const outsider2 = await trust(env, '/api/reports', H.outsider,
    { target_type: 'message', target_id: messageId, reason: 'inappropriate_content' });
  assert.equal(outsider2.status, 404);
});

test('S08-B admin reports: severity/SLA/status, closed filter, panel transitions notify reporter', async () => {
  const list = await admin(env, '/api/admin/reports?limit=50&skip=0', H.admin, undefined, 'GET');
  assert.equal(list.status, 200);
  const row = list.body.items.find((r) => r.id === listingReportId);
  assert.ok(row, 'listing report in admin list');
  assert.equal(row.severity, 'high');
  assert.ok(row.sla_due_at);
  assert.equal(row.review_status, 'received');
  assert.equal(row.category, 'fraud');
  // Panel transition payloads verbatim
  const under = await admin(env, `/api/admin/reports/${listingReportId}/status`, H.admin,
    { status: 'under_review', outcome_code: undefined, severity: undefined, note: undefined });
  assert.equal(under.status, 200, JSON.stringify(under.body));
  assert.equal(under.body.status, 'reviewing');
  assert.equal(under.body.review_status, 'under_review');
  const badOutcome = await admin(env, `/api/admin/reports/${listingReportId}/status`, H.admin,
    { status: 'no_violation', outcome_code: 'listing_removed' });
  assert.equal(badOutcome.status, 400);
  const done = await admin(env, `/api/admin/reports/${listingReportId}/status`, H.admin,
    { status: 'action_taken', outcome_code: 'seller_warned', severity: 'critical', note: 'تم التحذير' });
  assert.equal(done.status, 200, JSON.stringify(done.body));
  assert.equal(done.body.status, 'actioned');
  assert.equal(done.body.outcome_code, 'seller_warned');
  const closed = await admin(env, '/api/admin/reports?status=closed', H.admin, undefined, 'GET');
  assert.ok(closed.body.items.some((r) => r.id === listingReportId));
  assert.ok(closed.body.items.every((r) => ['actioned', 'dismissed'].includes(r.status)));
  const open = await admin(env, '/api/admin/reports?status=open', H.admin, undefined, 'GET');
  assert.ok(!open.body.items.some((r) => r.id === listingReportId));
  // Reporter notified with the outcome; audit carries actor/reason/country
  const notif = db.prepare(
    "SELECT * FROM notifications WHERE user_id='buyer-eg' AND kind='report_resolved'",
  ).get();
  assert.ok(notif, 'reporter notification');
  assert.ok(notif.params_json.includes('action_taken'));
  const auditRow = db.prepare(
    "SELECT * FROM audit_log WHERE action='admin.reports.status' AND target_id=? ORDER BY created_at DESC",
  ).get(listingReportId);
  assert.equal(auditRow.actor_id, 'admin-eg');
  assert.equal(auditRow.country_code, 'EG');
  assert.ok(auditRow.details_json.includes('seller_warned'));
});

test('S08-B appeals: listing deny/approve, seriousness accepted, fraud deny panel payloads', async () => {
  // Listing appeal (seller) -> admin list -> deny {decision,reason_code,note}
  const appeal = await trust(env, '/api/listings/l-rej/appeal', H.seller,
    { reason: 'الإعلان سليم وأرفقت الفاتورة' });
  assert.equal(appeal.status, 200, JSON.stringify(appeal.body));
  const list = await admin(env, '/api/admin/listings/appeals?limit=100&status=pending', H.admin, undefined, 'GET');
  const row = list.body.items.find((a) => a.id === appeal.body.id);
  assert.ok(row, 'appeal in admin list');
  assert.ok(row.message.includes('الفاتورة'));
  assert.equal(row.listing.title, 'إعلان مرفوض');
  const deny = await admin(env, `/api/admin/listings/appeals/${appeal.body.id}/decide`, H.admin,
    { decision: 'deny', reason_code: 'rejection_upheld', note: 'الفاتورة غير واضحة' });
  assert.equal(deny.status, 200, JSON.stringify(deny.body));
  assert.equal(deny.body.status, 'rejected');
  assert.equal(db.prepare('SELECT status FROM listings WHERE id=?').get('l-rej').status, 'rejected');
  // Re-appeal -> approve {decision:'approve', note} -> pending_review + notify
  const appeal2 = await trust(env, '/api/listings/l-rej/appeal', H.seller,
    { reason: 'فاتورة أوضح مرفقة الآن' });
  assert.equal(appeal2.status, 200);
  const approve = await admin(env, `/api/admin/listings/appeals/${appeal2.body.id}/decide`, H.admin,
    { decision: 'approve', note: 'مقبول' });
  assert.equal(approve.status, 200, JSON.stringify(approve.body));
  assert.equal(approve.body.side_effect, 'listing_pending_review');
  assert.equal(db.prepare('SELECT status FROM listings WHERE id=?').get('l-rej').status, 'pending_review');
  assert.ok(db.prepare(
    "SELECT 1 x FROM notifications WHERE user_id='seller-eg' AND kind='appeal_approved'",
  ).get());
  const deniedList = await admin(env, '/api/admin/listings/appeals?status=denied', H.admin, undefined, 'GET');
  assert.equal(deniedList.status, 200);
  assert.ok(deniedList.body.items.some((a) => a.id === appeal.body.id));
  // Seriousness: creation table is the queue table; PUT accepted+note
  const now = Date.now();
  db.prepare('INSERT INTO seriousness_appeals (id,user_id,country_code,event_key,reason,status,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)')
    .run('ser1', 'buyer-eg', 'EG', 'no_show:viewing-1', 'حضرت في الموعد', 'pending', now, now);
  const serList = await admin(env, '/api/admin/seriousness-appeals?status=pending&limit=50&offset=0', H.admin, undefined, 'GET');
  assert.ok(serList.body.items.some((a) => a.id === 'ser1'), JSON.stringify(serList.body));
  const serDecide = await admin(env, '/api/admin/seriousness-appeals/ser1', H.admin,
    { decision: 'accepted', note: 'ثبت الحضور' }, 'PUT');
  assert.equal(serDecide.status, 200, JSON.stringify(serDecide.body));
  assert.equal(serDecide.body.status, 'accepted');
  assert.equal(db.prepare('SELECT status FROM seriousness_appeals WHERE id=?').get('ser1').status, 'accepted');
  // Fraud appeal: panel {decision:'rejected', reason}
  db.prepare("UPDATE users SET status='banned', banned_reason='fraud' WHERE id='bad-eg'").run();
  db.prepare('INSERT INTO admin_appeals (id,country_code,kind,user_id,status,reason,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)')
    .run('fraud-ap1', 'EG', 'fraud', 'bad-eg', 'pending', 'مش أنا', now, now);
  const fraudDecide = await admin(env, '/api/admin/fraud/appeals/fraud-ap1/decide', H.admin,
    { decision: 'rejected', reason: 'مراجعة احتيال موثقة' });
  assert.equal(fraudDecide.status, 200, JSON.stringify(fraudDecide.body));
  assert.equal(db.prepare('SELECT status FROM users WHERE id=?').get('bad-eg').status, 'banned');
  db.prepare("UPDATE users SET status='active', banned_reason=NULL WHERE id='bad-eg'").run();
});

test('S08-B reject listing: reason_code/reason_note reach seller', async () => {
  const rej = await admin(env, '/api/admin/listings/l-pend/reject', H.admin,
    { reason_code: 'misleading_info', reason_note: 'السعر في العنوان مختلف عن الوصف' });
  assert.equal(rej.status, 200, JSON.stringify(rej.body));
  assert.equal(rej.body.reason_code, 'misleading_info');
  const row = db.prepare(
    'SELECT status, moderation_reason, rejection_reason_code, rejection_reason_note FROM listings WHERE id=?',
  ).get('l-pend');
  assert.equal(row.status, 'rejected');
  assert.equal(row.rejection_reason_code, 'misleading_info');
  assert.ok(row.rejection_reason_note.includes('السعر'));
  assert.ok(row.moderation_reason.includes('misleading_info'));
  const notif = db.prepare(
    "SELECT * FROM notifications WHERE user_id='seller-eg' AND kind='listing_rejected' ORDER BY created_at DESC",
  ).get();
  assert.ok(notif.params_json.includes('misleading_info'));
  const badCode = await admin(env, '/api/admin/listings/l1/reject', H.admin,
    { reason_code: 'bogus_code', reason_note: 'ملاحظة كافية' });
  assert.equal(badCode.status, 400);
  assert.equal(db.prepare('SELECT status FROM listings WHERE id=?').get('l1').status, 'active');
});

test('S08-B chat appeal: bound to event, exact-text allowlist once, different text blocked', async () => {
  const text = 'كلمني على 01012345678 ضروري';
  const blocked = await chat(env, '/api/chat/send', H.buyer, {
    receiver_id: 'seller-eg', listing_id: 'l1',
    client_msg_id: 'cm-s08b-block1', text,
  });
  assert.equal(blocked.status, 422, JSON.stringify(blocked.body));
  assert.ok(blocked.body.block_event_id, 'block_event_id in blocked body');
  // A second, different block must not steal the first appeal.
  const blocked2 = await chat(env, '/api/chat/send', H.buyer, {
    receiver_id: 'seller-eg', listing_id: 'l1',
    client_msg_id: 'cm-s08b-block2', text: 'ادفع هنا pay.example.com',
  });
  assert.equal(blocked2.status, 422);
  assert.notEqual(blocked2.body.block_event_id, blocked.body.block_event_id);
  // Client payload verbatim: {text, receiver_id}
  const appeal = await chat(env, '/api/chat/safety/appeal', H.buyer,
    { text, receiver_id: 'seller-eg' });
  assert.equal(appeal.status, 200, JSON.stringify(appeal.body));
  assert.equal(appeal.body.block_event_id, blocked.body.block_event_id);
  // Admin queue + decide approve
  const queue = await admin(env, '/api/admin/chat-appeals?status=pending', H.admin, undefined, 'GET');
  assert.ok(queue.body.items.some((a) => a.id === blocked.body.block_event_id));
  const decide = await admin(env,
    `/api/admin/chat-appeals/${blocked.body.block_event_id}/decide`, H.admin,
    { decision: 'approve', note: 'رقم الإعلان نفسه' });
  assert.equal(decide.status, 200, JSON.stringify(decide.body));
  assert.equal(decide.body.allowlist.max_uses, 1);
  assert.ok(db.prepare(
    "SELECT 1 x FROM notifications WHERE user_id='buyer-eg' AND kind='chat_appeal_approved'",
  ).get());
  // Exact same text passes once...
  const resend = await chat(env, '/api/chat/send', H.buyer, {
    receiver_id: 'seller-eg', listing_id: 'l1',
    client_msg_id: 'cm-s08b-resend1', text,
  });
  assert.equal(resend.status, 201, JSON.stringify(resend.body));
  // ...a second send of it is blocked again (allowance spent)...
  const resend2 = await chat(env, '/api/chat/send', H.buyer, {
    receiver_id: 'seller-eg', listing_id: 'l1',
    client_msg_id: 'cm-s08b-resend2', text,
  });
  assert.equal(resend2.status, 422);
  // ...and a different blocked text was never allowed.
  const different = await chat(env, '/api/chat/send', H.buyer, {
    receiver_id: 'seller-eg', listing_id: 'l1',
    client_msg_id: 'cm-s08b-diff1', text: 'كلمني على 01099999999 ضروري',
  });
  assert.equal(different.status, 422);
  const auditRow = db.prepare(
    "SELECT * FROM audit_log WHERE action='admin.chat_appeals.decide' AND target_id=?",
  ).get(blocked.body.block_event_id);
  assert.equal(auditRow.actor_id, 'admin-eg');
  assert.equal(auditRow.country_code, 'EG');
});

test('S08-B fraud: repeated chat blocks queue human review, never auto-ban', async () => {
  for (let i = 0; i < 3; i += 1) {
    const res = await chat(env, '/api/chat/send', H.bad, {
      receiver_id: 'seller-eg', listing_id: 'l1',
      client_msg_id: `cm-s08b-bad-${i}`, text: `كلمني 0101234567${i}`,
    });
    assert.equal(res.status, 422);
  }
  const alert = db.prepare(
    "SELECT * FROM fraud_alerts WHERE user_id='bad-eg' AND status IN ('open','reviewing')",
  ).get();
  assert.ok(alert, 'proactive fraud alert queued');
  assert.ok(alert.score >= 60, `score=${alert.score}`);
  assert.equal(db.prepare('SELECT status FROM users WHERE id=?').get('bad-eg').status, 'active');
  assert.equal(db.prepare(
    "SELECT COUNT(*) n FROM listings WHERE seller_id='bad-eg' AND status='active'",
  ).get().n, 6);
});

test('P12 matrix: moderator chat-appeals fenced to own country, admin panels 403', async () => {
  const now = Date.now();
  db.prepare(
    'INSERT INTO users (id,country_code,display_name,email,phone_e164,role,email_verified_at,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?)',
  ).run('mod-eg', 'EG', 'mod-eg', 'mod-eg@example.invalid',
    '+201000000699', 'moderator', now, now, now);
  const mod = await auth('mod-eg', 'moderator');
  // Appeals tab is moderator-visible and calls chat-appeals: the
  // server fence must include it (was admin-only 403 behind the tab).
  const queue = await admin(env,
    '/api/admin/chat-appeals?status=pending', mod, undefined, 'GET');
  assert.equal(queue.status, 200, JSON.stringify(queue.body));
  assert.equal(queue.body.country_code, 'EG');
  // Naming another country is indistinguishable from missing.
  const foreign = await admin(env,
    '/api/admin/chat-appeals?status=pending&country_code=SA',
    mod, undefined, 'GET');
  assert.equal(foreign.status, 404);
  // Admin-only panels stay admin-only for the same moderator.
  for (const path of ['/api/admin/users', '/api/admin/overview',
    '/api/admin/team', '/api/admin/kyc/queue']) {
    const denied = await admin(env, path, mod, undefined, 'GET');
    assert.equal(denied.status, 403, `${path} -> ${denied.status}`);
  }
});
