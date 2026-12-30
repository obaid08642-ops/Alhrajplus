// S13 notifications/support/deep-links acceptance (2026-12-30).
// Real SQLite + ALL migrations (incl. 0058) + D1 shim. Covers:
// every template kind x 6 locales render; in-app vs email opt-in
// destination matrix; marketing caps; country isolation; quiet/mute/
// global prefs; support lifecycle (create->admin notify->assign->
// reply->support_reply deep link->close/reopen), SLA + escalation
// sweep, admin search, attachments, unified categories/priorities
// (no payment), and the account-ban appeal path with a scoped token.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import {
  BUILTIN_TEMPLATES, LOCALES, renderNotificationText, notifyUser,
  notificationKindCategory, emailEligibleKind, handlePhase6Route,
  CAP_PER_DAY, CAP_PER_WEEK,
} from '../src/phase6-notifications.ts';
import {
  handlePhase5TrustRoute, sweepSupportEscalations, SUPPORT_SLA_MS,
} from '../src/phase5-trust.ts';
import { signSessionJwt, sha256Hex } from '../src/auth.mjs';

const KEY = 'test-signing-key-s13-notifications-support';
let currentDb = null;
const sentMail = [];
const realFetch = globalThis.fetch;
globalThis.fetch = async (url, opts = {}) => {
  if (String(url).startsWith('https://api.resend.com/')) {
    sentMail.push(JSON.parse(opts.body));
    return new Response('{}', { status: 200 });
  }
  return realFetch(url, opts);
};

function d1Shim(db) {
  return {
    prepare(sql) {
      const stmt = db.prepare(sql);
      const wrap = (values) => ({
        bind: (...more) => wrap([...values, ...more]),
        async all() { return { results: stmt.all(...values.map((v) => v ?? null)).map((r) => ({ ...r })) }; },
        async first() { const row = stmt.get(...values.map((v) => v ?? null)); return row ? { ...row } : null; },
        async run() { const info = stmt.run(...values.map((v) => v ?? null)); return { meta: { changes: Number(info.changes) } }; },
      });
      return wrap([]);
    },
    async batch(stmts) { const out = []; for (const s of stmts) out.push(await s.run()); return out; },
  };
}

function makeDb() {
  const db = new DatabaseSync(':memory:');
  currentDb = db;
  sentMail.length = 0;
  db.exec('PRAGMA foreign_keys = ON');
  for (const file of readdirSync(new URL('../migrations/', import.meta.url))
    .filter((f) => f.endsWith('.sql')).sort()) {
    db.exec(readFileSync(new URL(`../migrations/${file}`, import.meta.url), 'utf8'));
  }
  const now = Date.now();
  const ins = (sql, ...v) => db.prepare(sql).run(...v);
  ins("INSERT OR IGNORE INTO countries VALUES ('EG','Egypt','Egypt','EGP','+20',1,1,?,?)", now, now);
  ins("INSERT OR IGNORE INTO countries VALUES ('SA','Saudi','Saudi','SAR','+966',1,0,?,?)", now, now);
  const users = [
    ['user-eg', 'EG', 'user', 'active'], ['user2-eg', 'EG', 'user', 'active'],
    ['admin-eg', 'EG', 'admin', 'active'], ['admin2-eg', 'EG', 'admin', 'active'],
    ['admin-sa', 'SA', 'admin', 'active'], ['user-sa', 'SA', 'user', 'active'],
    ['banned-eg', 'EG', 'user', 'banned'],
  ];
  users.forEach(([id, cc, role, status], i) => {
    ins('INSERT INTO users (id,country_code,display_name,email,email_verified_at,phone_e164,role,status,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)',
      id, cc, id, `${id}@test.invalid`, now, `+2010000002${i}`, role, status, now, now);
  });
  // user-eg opted into email; admin-eg too.
  for (const [id, cc] of [['user-eg', 'EG'], ['admin-eg', 'EG']]) {
    ins('INSERT INTO notification_preferences (user_id,country_code,categories_json,channels_json,digest_enabled,locale,updated_at) VALUES (?,?,?,?,1,?,?)',
      id, cc, '{}', JSON.stringify({ email: true }), 'ar', now);
  }
  return db;
}

const envFor = (db) => ({
  DB: d1Shim(db), SESSION_SIGNING_KEY: KEY, DEFAULT_COUNTRY: 'EG',
  RESEND_API_KEY: 'test-resend-key', EMAIL_OTP_FROM: 'Shaary <n@test.invalid>',
  R2_PUBLIC_BASE_URL: 'https://media.test.invalid',
});

async function token(sub, country = 'EG', role = 'user', type = 'access') {
  const sid = crypto.randomUUID();
  const now = Date.now();
  const tok = await signSessionJwt(
    { sub, country, role, sid: type === 'access' ? sid : null, type },
    KEY, { nowMs: now, ttlSeconds: 3600 });
  if (type === 'access') {
    currentDb.prepare(
      'INSERT INTO sessions (id,user_id,token_hash,refresh_hash,created_at,last_used_at,expires_at) VALUES (?,?,?,?,?,?,?)',
    ).run(sid, sub, await sha256Hex(tok), await sha256Hex(tok + ':r'),
      now, now, now + 86_400_000);
  }
  return tok;
}

async function call(handler, db, path, { method = 'GET', tok = null, body = null } = {}) {
  const req = new Request(`https://api.invalid${path}`, {
    method,
    headers: { 'content-type': 'application/json', ...(tok ? { authorization: `Bearer ${tok}` } : {}) },
    ...(body !== null ? { body: JSON.stringify(body) } : {}),
  });
  const res = await handler(req, envFor(db), new URL(req.url));
  if (res === null) return { status: null, json: null };
  return { status: res.status, json: await res.json().catch(() => null) };
}
const trust = (db, path, opts) => call(handlePhase5TrustRoute, db, path, opts);

test('matrix: every kind x 6 locales renders; destination policy explicit', () => {
  const kinds = Object.keys(BUILTIN_TEMPLATES);
  assert.ok(kinds.length >= 100, `kinds=${kinds.length}`);
  for (const kind of kinds) {
    for (const locale of LOCALES) {
      const { title, body } = renderNotificationText(kind, null,
        { subject: 'x', text: 'y', title: 'z', body: 'b', message: 'm', amount: 5, currency: 'EGP', reason: 'r', decision: 'd', place: 'p', when: 'w', status: 's', document: 'doc', count: 3, name: 'n', query: 'q', category: 'c', favorites: 1, offers: 2, messages: 3 }, locale);
      assert.ok(title.length > 0, `${kind}/${locale} title`);
      assert.ok(body.length > 0, `${kind}/${locale} body`);
    }
    const cat = notificationKindCategory(kind);
    assert.ok(typeof cat === 'string' && cat.length > 0, kind);
    // email eligibility is a decidable boolean per kind
    assert.equal(typeof emailEligibleKind(kind), 'boolean', kind);
  }
  // support + transactional email-eligible; marketing/chat/call not
  assert.equal(emailEligibleKind('support_reply'), true);
  assert.equal(emailEligibleKind('listing_approved'), true);
  assert.equal(emailEligibleKind('broadcast'), false);
  assert.equal(emailEligibleKind('chat_message'), false);
  assert.equal(emailEligibleKind('incoming_call'), false);
  assert.equal(emailEligibleKind('reengage'), false);
  assert.equal(CAP_PER_DAY, 2);
  assert.equal(CAP_PER_WEEK, 5);
});

test('in-app always lands; email only on opt-in; marketing cap 2/day', async () => {
  const db = makeDb(); const env = envFor(db);
  // support_reply: in-app + email (opted in)
  let r = await notifyUser(env, env.DB, {
    userId: 'user-eg', country: 'EG', kind: 'support_reply',
    params: { ticket_id: 't-1', subject: 's', text: 'hi' },
    deepLink: '/support/t-1', dedupeKey: 's13-1', push: false,
  });
  assert.equal(r.status, 'sent');
  assert.equal(sentMail.length, 1);
  assert.match(sentMail[0].text, /\/support\/t-1/);
  // user2 not opted in: in-app only
  r = await notifyUser(env, env.DB, {
    userId: 'user2-eg', country: 'EG', kind: 'support_reply',
    params: { ticket_id: 't-1', subject: 's', text: 'hi' },
    deepLink: '/support/t-1', dedupeKey: 's13-2', push: false,
  });
  assert.equal(r.status, 'sent');
  assert.equal(sentMail.length, 1);
  // marketing cap: 2 land, 3rd skipped_cap
  const statuses = [];
  for (let i = 0; i < 3; i += 1) {
    const m = await notifyUser(env, env.DB, {
      userId: 'user2-eg', country: 'EG', kind: 'reengage',
      params: {}, dedupeKey: `s13-mkt-${i}`, push: false,
    });
    statuses.push(m.status);
  }
  assert.deepEqual(statuses, ['sent', 'sent', 'skipped_cap']);
  // weekly cap: 5 marketing rows in last 7d (none today) still caps
  const now = Date.now();
  for (let i = 0; i < 5; i += 1) {
    db.prepare('INSERT INTO notifications (id,user_id,country_code,kind,category,title_key,body_key,params_json,deep_link,dedupe_key,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)')
      .run(`seed-week-${i}`, 'user-sa', 'SA', 'reengage', 'marketing',
        'reengage', 'reengage', '{}', '/notifications',
        `seed-week-${i}`, now - (2 + i) * 86_400_000);
  }
  const weekly = await notifyUser(env, env.DB, {
    userId: 'user-sa', country: 'SA', kind: 'reengage',
    params: {}, dedupeKey: 's13-mkt-week', push: false,
  });
  assert.equal(weekly.status, 'skipped_cap');
  // country isolation: EG user addressed as SA is skipped
  r = await notifyUser(env, env.DB, {
    userId: 'user-eg', country: 'SA', kind: 'support_reply',
    params: { ticket_id: 't-1' }, dedupeKey: 's13-x', push: false,
  });
  assert.equal(r.status, 'skipped_pref');
});

test('global switch silences email, inbox still lands; mute honored', async () => {
  const db = makeDb(); const env = envFor(db);
  const tok = await token('user-eg');
  let res = await call(handlePhase6Route, db, '/api/push/preferences', {
    method: 'PUT', tok, body: { notifications_enabled: false },
  });
  assert.equal(res.status, 200);
  res = await call(handlePhase6Route, db, '/api/push/preferences', { tok });
  assert.equal(res.json.notifications_enabled, false);
  const r = await notifyUser(env, env.DB, {
    userId: 'user-eg', country: 'EG', kind: 'support_reply',
    params: { ticket_id: 't-9', text: 'x' }, deepLink: '/support/t-9',
    dedupeKey: 's13-global', push: false,
  });
  assert.equal(r.status, 'sent'); // inbox lands
  assert.equal(sentMail.length, 0); // email silenced
  // mute kind
  db.prepare('INSERT INTO notification_mutes (user_id,country_code,scope,target_id,created_at) VALUES (?,?,?,?,?)')
    .run('user-eg', 'EG', 'kind', 'listing_approved', Date.now());
  const m = await notifyUser(env, env.DB, {
    userId: 'user-eg', country: 'EG', kind: 'listing_approved',
    params: {}, dedupeKey: 's13-mute', push: false,
  });
  assert.equal(m.status, 'skipped_mute');
});

test('support lifecycle: create, admin queue/search/assign/reply, deep link, close/reopen', async () => {
  const db = makeDb();
  const userTok = await token('user-eg');
  const adminTok = await token('admin-eg', 'EG', 'admin');
  const admin2Tok = await token('admin2-eg', 'EG', 'admin');
  const saAdminTok = await token('admin-sa', 'SA', 'admin');

  // payment category rejected; urgent stored as high
  let res = await trust(db, '/api/support/tickets', {
    method: 'POST', tok: userTok,
    body: { subject: 'pay', message: 'help me please', category: 'payment' },
  });
  assert.equal(res.status, 422);
  res = await trust(db, '/api/support/tickets', {
    method: 'POST', tok: userTok,
    body: { subject: 'لا أستطيع النشر', message: 'يظهر خطأ عند نشر إعلان',
      category: 'technical', priority: 'urgent' },
  });
  assert.equal(res.status, 200, JSON.stringify(res.json));
  const ticket = res.json;
  assert.equal(ticket.priority, 'high');
  assert.equal(ticket.status, 'open');
  assert.equal(ticket.deep_link, `/support/${ticket.id}`);
  assert.ok(ticket.sla.first_response_due_at);
  const slaMs = new Date(ticket.sla.first_response_due_at).getTime()
    - new Date(ticket.created_at).getTime();
  assert.equal(slaMs, SUPPORT_SLA_MS.high.first);

  // admin notified in-app with admin deep link; SA admin not (isolation)
  const adminNotifs = db.prepare(
    "SELECT kind, deep_link FROM notifications WHERE user_id='admin-eg'").all();
  assert.ok(adminNotifs.some((n) => n.kind === 'support_ticket_new'
    && n.deep_link.includes(`ticket=${ticket.id}`)));
  assert.equal(db.prepare(
    "SELECT COUNT(*) n FROM notifications WHERE user_id='admin-sa'").get().n, 0);

  // non-admin cannot read admin queue; SA admin sees empty queue
  res = await trust(db, '/api/admin/support/tickets', { tok: userTok });
  assert.equal(res.status, 403);
  res = await trust(db, '/api/admin/support/tickets', { tok: saAdminTok });
  assert.equal(res.status, 200);
  assert.equal(res.json.items.length, 0);

  // search finds it; wrong status filter rejected
  res = await trust(db, '/api/admin/support/tickets?q=' +
    encodeURIComponent('النشر'), { tok: adminTok });
  assert.equal(res.json.items.length, 1);
  res = await trust(db, '/api/admin/support/tickets?status=pending_user',
    { tok: adminTok });
  assert.equal(res.status, 422);

  // assign to admin2 -> assignee notified
  res = await trust(db, `/api/admin/support/tickets/${ticket.id}`, {
    method: 'PATCH', tok: adminTok, body: { assigned_to: 'admin2-eg' },
  });
  assert.equal(res.status, 200, JSON.stringify(res.json));
  assert.equal(res.json.assigned_to, 'admin2-eg');
  assert.ok(db.prepare(
    "SELECT COUNT(*) n FROM notifications WHERE user_id='admin2-eg' AND kind='support_ticket_assigned'").get().n >= 1);
  // assigning a non-admin is rejected
  res = await trust(db, `/api/admin/support/tickets/${ticket.id}`, {
    method: 'PATCH', tok: adminTok, body: { assigned_to: 'user-eg' },
  });
  assert.equal(res.status, 422);

  // admin reply -> waiting_user + support_reply notification deep-linked
  res = await trust(db, `/api/admin/support/tickets/${ticket.id}/replies`, {
    method: 'POST', tok: admin2Tok, body: { message: 'جرّب الآن من فضلك' },
  });
  assert.equal(res.status, 200);
  assert.equal(res.json.status, 'waiting_user');
  const replyNotif = db.prepare(
    "SELECT deep_link FROM notifications WHERE user_id='user-eg' AND kind='support_reply' ORDER BY created_at DESC").get();
  assert.equal(replyNotif.deep_link, `/support/${ticket.id}`);

  // owner list shape + thread; other user cannot read it
  res = await trust(db, '/api/support/tickets', { tok: userTok });
  assert.ok(Array.isArray(res.json.items));
  const otherTok = await token('user2-eg');
  res = await trust(db, `/api/support/tickets/${ticket.id}`, { tok: otherTok });
  assert.equal(res.status, 404);

  // owner reply -> waiting_support; close -> reply 409; reopen works
  res = await trust(db, `/api/support/tickets/${ticket.id}/replies`, {
    method: 'POST', tok: userTok, body: { message: 'ما زال الخطأ ظاهرًا' },
  });
  assert.equal(res.json.status, 'waiting_support');
  res = await trust(db, `/api/support/tickets/${ticket.id}/close`, {
    method: 'POST', tok: userTok, body: {},
  });
  assert.equal(res.json.status, 'closed');
  res = await trust(db, `/api/support/tickets/${ticket.id}/replies`, {
    method: 'POST', tok: userTok, body: { message: 'hello again' },
  });
  assert.equal(res.status, 409);
  res = await trust(db, `/api/support/tickets/${ticket.id}/reopen`, {
    method: 'POST', tok: userTok, body: {},
  });
  assert.equal(res.json.status, 'waiting_support');
});

test('attachments: owned ready private media only, ticket-scoped download', async () => {
  const db = makeDb();
  const now = Date.now();
  const ins = (sql, ...v) => db.prepare(sql).run(...v);
  ins('INSERT INTO media_assets (id,country_code,owner_id,kind,r2_key,mime_type,size_bytes,status,scope,created_at) VALUES (?,?,?,?,?,?,?,?,?,?)',
    'media-1', 'EG', 'user-eg', 'image', 'eg/media/chat/user-eg/media-1-main.jpg',
    'image/jpeg', 1234, 'ready', 'chat', now);
  ins('INSERT INTO media_assets (id,country_code,owner_id,kind,r2_key,mime_type,size_bytes,status,scope,created_at) VALUES (?,?,?,?,?,?,?,?,?,?)',
    'media-2', 'EG', 'user2-eg', 'image', 'eg/media/chat/user2-eg/media-2-main.jpg',
    'image/jpeg', 1234, 'ready', 'chat', now);
  const userTok = await token('user-eg');
  // someone else's media rejected
  let res = await trust(db, '/api/support/tickets', {
    method: 'POST', tok: userTok,
    body: { subject: 'with shot', message: 'see attached screenshot',
      attachments: [{ media_id: 'media-2', file_name: 'x.jpg' }] },
  });
  assert.equal(res.status, 422);
  res = await trust(db, '/api/support/tickets', {
    method: 'POST', tok: userTok,
    body: { subject: 'with shot', message: 'see attached screenshot',
      attachments: [{ media_id: 'media-1', file_name: 'shot.jpg' }] },
  });
  assert.equal(res.status, 200, JSON.stringify(res.json));
  assert.equal(res.json.attachments.length, 1);
  const att = res.json.attachments[0];
  assert.equal(att.file_name, 'shot.jpg');
  assert.ok(!('url' in att), 'raw url never in ticket view');
  const otherTok = await token('user2-eg');
  res = await trust(db, att.download_path.replace('/support/', '/api/support/'),
    { tok: otherTok });
  assert.equal(res.status, 404);
  res = await trust(db, att.download_path.replace('/support/', '/api/support/'),
    { tok: userTok });
  assert.equal(res.status, 200);
  assert.match(res.json.url, /media-1-main\.jpg$/);
});

test('SLA escalation sweep + manual escalate', async () => {
  const db = makeDb(); const env = envFor(db);
  const userTok = await token('user-eg');
  const adminTok = await token('admin-eg', 'EG', 'admin');
  let res = await trust(db, '/api/support/tickets', {
    method: 'POST', tok: userTok,
    body: { subject: 'slow', message: 'waiting for a reply here',
      priority: 'high' },
  });
  const id = res.json.id;
  // backdate SLA clocks past deadline
  const past = Date.now() - 1000;
  db.prepare('UPDATE support_tickets SET first_response_due_at=?, resolution_due_at=? WHERE id=?')
    .run(past, past, id);
  res = await trust(db, '/api/admin/support/tickets?overdue=1', { tok: adminTok });
  assert.equal(res.json.items.length, 1);
  assert.equal(res.json.items[0].sla.first_response_breached, true);
  const swept = await sweepSupportEscalations(env, env.DB, 'EG');
  assert.equal(swept.escalated, 1);
  const row = db.prepare('SELECT escalation_level, priority FROM support_tickets WHERE id=?').get(id);
  assert.equal(row.escalation_level, 1);
  // cooldown: immediate second sweep does not re-escalate
  assert.equal((await sweepSupportEscalations(env, env.DB, 'EG')).escalated, 0);
  // manual escalate raises level + priority at level>=2
  res = await trust(db, `/api/admin/support/tickets/${id}/escalate`, {
    method: 'POST', tok: adminTok, body: {},
  });
  assert.equal(res.json.escalation_level, 2);
  assert.ok(db.prepare(
    "SELECT COUNT(*) n FROM notifications WHERE kind='support_ticket_escalated'").get().n >= 1);
});

test('ban appeal: scoped token files, admin approves, account active', async () => {
  const db = makeDb();
  const appealTok = await token('banned-eg', 'EG', 'user', 'ban_appeal');
  const adminTok = await token('admin-eg', 'EG', 'admin');
  // appeal token is NOT an access token elsewhere
  let res = await trust(db, '/api/support/tickets', { tok: appealTok });
  assert.equal(res.status, 401);
  res = await trust(db, '/api/account/ban-appeal', {
    method: 'POST', tok: appealTok,
    body: { reason: 'I believe this ban was a mistake, please review' },
  });
  assert.equal(res.status, 200, JSON.stringify(res.json));
  const appealId = res.json.id;
  // duplicate pending rejected
  res = await trust(db, '/api/account/ban-appeal', {
    method: 'POST', tok: appealTok,
    body: { reason: 'second appeal attempt here please' },
  });
  assert.equal(res.status, 409);
  // admin queue + decision
  res = await trust(db, '/api/admin/ban-appeals', { tok: adminTok });
  assert.equal(res.json.items.length, 1);
  res = await trust(db, `/api/admin/ban-appeals/${appealId}/decision`, {
    method: 'POST', tok: adminTok,
    body: { decision: 'approved', decision_note: 'reviewed' },
  });
  assert.equal(res.status, 200);
  assert.equal(db.prepare("SELECT status FROM users WHERE id='banned-eg'").get().status, 'active');
  // decided appeal cannot be re-decided
  res = await trust(db, `/api/admin/ban-appeals/${appealId}/decision`, {
    method: 'POST', tok: adminTok, body: { decision: 'rejected' },
  });
  assert.equal(res.status, 409);
  // active account cannot file a ban appeal
  const userTok = await token('user-eg');
  res = await trust(db, '/api/account/ban-appeal', {
    method: 'POST', tok: userTok,
    body: { reason: 'I am not banned but filing anyway' },
  });
  assert.equal(res.status, 409);
});
