// Phase 5 Group C gate tests: admin/cron/meta/health against real SQLite
// with every real migration applied in order and a thin D1-shaped shim.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { handlePhase6Route, notifyUser, runPhase6Cron, pushChatMessage, isQuietHours, localHour, BROADCAST_CHUNK_SIZE, BROADCAST_MAX_AUDIENCE, BUILTIN_TEMPLATES, LOCALES } from '../src/phase6-notifications.ts';
import { normalizeArabic } from '../src/logic.mjs';
import { signSessionJwt, sha256Hex } from '../src/auth.mjs';

const KEY = 'test-signing-key-phase6-notifications';
let currentDb = null;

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
  db.exec('PRAGMA foreign_keys = ON');
  const files = readdirSync(new URL('../migrations/', import.meta.url))
    .filter((f) => f.endsWith('.sql'))
    .sort();
  for (const file of files) {
    db.exec(readFileSync(new URL(`../migrations/${file}`, import.meta.url), 'utf8'));
  }
  const now = Date.now();
  const ins = (sql, ...v) => db.prepare(sql).run(...v);
  ins("INSERT OR IGNORE INTO countries VALUES ('EG','مصر','Egypt','EGP','+20',1,1,?,?)", now, now);
  ins("INSERT OR IGNORE INTO countries VALUES ('SA','السعودية','Saudi Arabia','SAR','+966',1,0,?,?)", now, now);
  for (const cc of ['EG', 'SA']) {
    ins('INSERT INTO categories (id,country_code,slug,name_ar,created_at,updated_at) VALUES (?,?,?, ?,?,?)',
      `cat-${cc.toLowerCase()}`, cc, 'vehicles', 'مركبات', now, now);
    ins("INSERT INTO locations (id,country_code,parent_id,level,slug,name_ar,created_at,updated_at) VALUES (?,?,NULL,'adm1',?,?,?,?)",
      `region-${cc}`, cc, 'region', 'المنطقة', now, now);
    ins("INSERT INTO locations (id,country_code,parent_id,level,slug,name_ar,created_at,updated_at) VALUES (?,?,?,'adm2',?,?,?,?)",
      `city-${cc.toLowerCase()}`, cc, `region-${cc}`, 'capital', 'العاصمة', now, now);
  }
  let phoneSeq = 0;
  for (const [id, cc, email, role] of [
    ['admin-eg', 'EG', 'admin@eg.test', 'admin'],
    ['mod-eg', 'EG', 'mod@eg.test', 'moderator'],
    ['u-eg', 'EG', 'user@eg.test', 'user'],
    ['u-eg2', 'EG', 'user2@eg.test', 'user'],
    ['u-eg3', 'EG', 'user3@eg.test', 'user'],
    ['u-eg4', 'EG', 'user4@eg.test', 'user'],
    ['u-sa', 'SA', 'user@sa.test', 'user'],
  ]) {
    ins('INSERT INTO users (id,country_code,display_name,email,phone_e164,role,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)',
      id, cc, id, email, `+2010000000${phoneSeq++}`, role, now, now);
  }
  return db;
}

function seedListing(db, over = {}) {
  const now = Date.now();
  const row = {
    id: 'l-eg-1', country_code: 'EG', seller_id: 'u-eg', status: 'active',
    expires_at: now + 3_600_000, boosted_until: null, is_demo: 0, ...over,
  };
  const cc = row.country_code.toLowerCase();
  db.prepare(
    'INSERT INTO listings (id,country_code,seller_id,category_id,city_id,slug,title,description,title_norm,desc_norm,' +
    'price_minor,currency_code,status,sort_at,published_at,expires_at,boosted_until,is_demo,created_at,updated_at) ' +
    'VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
  ).run(row.id, row.country_code, row.seller_id, `cat-${cc}`, `city-${cc}`, row.id,
    'سيارة للبيع', 'وصف كافٍ للإعلان هنا', normalizeArabic('سيارة للبيع'), normalizeArabic('وصف'),
    100000, row.country_code === 'EG' ? 'EGP' : 'SAR', row.status, now, now,
    row.expires_at, row.boosted_until, row.is_demo, now, now);
  return row;
}

async function token(sub, country, role) {
  const sid = crypto.randomUUID();
  const now = Date.now();
  const tok = await signSessionJwt({ sub, country, role, sid }, KEY, { nowMs: now });
  currentDb.prepare(
    'INSERT INTO sessions (id,user_id,token_hash,refresh_hash,created_at,last_used_at,expires_at) VALUES (?,?,?,?,?,?,?)',
  ).run(sid, sub, await sha256Hex(tok), await sha256Hex(tok + ':r'), now, now, now + 86_400_000);
  return tok;
}
const adminTok = () => token('admin-eg', 'EG', 'admin');
const modTok = () => token('mod-eg', 'EG', 'moderator');
const userTok = () => token('u-eg', 'EG', 'user');

function envWith(db, extra = {}) {
  return { DB: d1Shim(db), SESSION_SIGNING_KEY: KEY, DEFAULT_COUNTRY: 'EG', ...extra };
}
async function call(db, path, { method = 'GET', tok = null, body = null, headers = {}, envExtra = {} } = {}) {
  const req = new Request(`https://api.invalid${path}`, {
    method,
    headers: {
      'content-type': 'application/json',
      ...(tok ? { authorization: `Bearer ${tok}` } : {}),
      ...headers,
    },
    ...(body !== null ? { body: JSON.stringify(body) } : {}),
  });
  const res = await handlePhase6Route(req, envWith(db, envExtra), new URL(req.url));
  if (res === null) return { status: null, json: null };
  return { status: res.status, json: await res.json().catch(() => null) };
}

test('inbox: notify, list, unread, read, read-all, isolation', async () => {
  const db = makeDb();
  const env = envWith(db);
  const r = await notifyUser(env, d1Shim(db), { userId: 'u-eg', country: 'EG', kind: 'chat_message', category: 'chat', dedupeKey: 'm1', params: { conversation_id: 'c1' } });
  assert.equal(r.status, 'sent');
  const dup = await notifyUser(env, d1Shim(db), { userId: 'u-eg', country: 'EG', kind: 'chat_message', category: 'chat', dedupeKey: 'm1' });
  assert.equal(dup.status, 'duplicate');
  const cross = await notifyUser(env, d1Shim(db), { userId: 'u-sa', country: 'EG', kind: 'chat_message', category: 'chat' });
  assert.equal(cross.status, 'skipped_pref');
  const tok = await userTok();
  let res = await call(db, '/api/notifications', { tok });
  assert.equal(res.status, 200); assert.equal(res.json.count, 1);
  res = await call(db, '/api/notifications/unread-count', { tok });
  assert.equal(res.json.unread_count, 1);
  const saTok = await token('u-sa', 'SA', 'user');
  res = await call(db, '/api/notifications', { tok: saTok });
  assert.equal(res.json.count, 0);
  res = await call(db, `/api/notifications/${r.id}/read`, { method: 'POST', tok: saTok });
  assert.equal(res.status, 404);
  res = await call(db, `/api/notifications/${r.id}/read`, { method: 'POST', tok });
  assert.equal(res.status, 200);
  res = await call(db, '/api/notifications/unread-count', { tok });
  assert.equal(res.json.unread_count, 0);
  assert.equal((await call(db, '/api/notifications')).status, 401);
});

test('caps 2/day 5/week marketing, transactional exempt', async () => {
  const db = makeDb(); const env = envWith(db); const shim = d1Shim(db);
  for (let i = 0; i < 2; i++) {
    assert.equal((await notifyUser(env, shim, { userId: 'u-eg', country: 'EG', kind: 'broadcast', category: 'broadcast', dedupeKey: `b${i}` })).status, 'sent');
  }
  assert.equal((await notifyUser(env, shim, { userId: 'u-eg', country: 'EG', kind: 'broadcast', category: 'broadcast', dedupeKey: 'b3' })).status, 'skipped_cap');
  assert.equal((await notifyUser(env, shim, { userId: 'u-eg', country: 'EG', kind: 'missed_call', category: 'call', dedupeKey: 'call1' })).status, 'sent');
  const deliveries = db.prepare("SELECT status FROM notification_deliveries WHERE status='skipped_cap'").all();
  assert.equal(deliveries.length, 1);
});

test('preferences + mutes honored', async () => {
  const db = makeDb(); const tok = await userTok();
  let res = await call(db, '/api/push/preferences', { method: 'PUT', tok, body: { categories: { marketing: false }, locale: 'en', digest_enabled: false } });
  assert.equal(res.status, 200);
  res = await call(db, '/api/push/preferences', { tok });
  assert.equal(res.json.categories.marketing, false);
  assert.equal(res.json.digest_enabled, false);
  assert.equal(res.json.caps.per_day, 2); assert.equal(res.json.caps.per_week, 5);
  const env = envWith(db);
  assert.equal((await notifyUser(env, d1Shim(db), { userId: 'u-eg', country: 'EG', kind: 'promo', category: 'marketing' })).status, 'skipped_pref');
  res = await call(db, '/api/notification-mutes', { method: 'POST', tok, body: { scope: 'user', target_id: 'u-eg2' } });
  assert.equal(res.status, 200);
  res = await call(db, '/api/notification-mutes/user/u-eg2', { tok });
  assert.equal(res.json.muted, true);
  assert.equal((await notifyUser(env, d1Shim(db), { userId: 'u-eg', country: 'EG', kind: 'chat_message', category: 'chat', params: { from_user_id: 'u-eg2' } })).status, 'skipped_mute');
  res = await call(db, '/api/notification-mutes/user/u-eg2', { method: 'DELETE', tok });
  assert.equal(res.json.muted, false);
  res = await call(db, '/api/notification-mutes', { tok });
  assert.equal(res.json.items.length, 0);
  assert.equal((await call(db, '/api/push/preferences', { method: 'PUT', tok, body: { locale: 'xx' } })).status, 400);
});

test('push web subscribe/unsubscribe/vapid honest unconfigured, mobile token', async () => {
  const db = makeDb(); const tok = await userTok();
  let res = await call(db, '/api/push/web/vapid-public-key');
  assert.equal(res.json.configured, false); assert.equal(res.json.public_key, null);
  res = await call(db, '/api/push/web/subscribe', { method: 'POST', tok, body: { subscription: { endpoint: 'https://push.example/abc', keys: { p256dh: 'k', auth: 'a' } } } });
  assert.equal(res.status, 200); assert.equal(res.json.push_configured, false);
  res = await call(db, '/api/push/test', { method: 'POST', tok });
  assert.equal(res.status, 200); assert.equal(res.json.web_configured, false);
  const unconf = db.prepare("SELECT COUNT(*) n FROM notification_deliveries WHERE status='unconfigured'").get();
  assert.ok(unconf.n >= 1);
  res = await call(db, '/api/push/web/unsubscribe', { method: 'POST', tok, body: { endpoint: 'https://push.example/abc' } });
  assert.equal(res.json.subscribed, false);
  res = await call(db, '/api/push/preferences', { method: 'PUT', tok, body: { expo_push_token: 'ExponentPushToken[xyz]', platform: 'ios' } });
  assert.equal(res.status, 200);
  const sub = db.prepare("SELECT platform FROM push_subscriptions WHERE endpoint LIKE 'Exponent%'").get();
  assert.equal(sub.platform, 'ios');
  assert.equal((await call(db, '/api/push/web/subscribe', { method: 'POST', tok, body: { endpoint: 'http://insecure/x' } })).status, 400);
});

test('admin broadcast segment isolation + audience preview + caps', async () => {
  const db = makeDb(); const tok = await adminTok();
  let res = await call(db, '/api/admin/notifications/audience-preview', { method: 'POST', tok, body: { segment: {} } });
  assert.equal(res.status, 200); assert.equal(res.json.audience, 4); // EG users only
  res = await call(db, '/api/admin/notifications/broadcast', { method: 'POST', tok, body: { title: 'عرض', body: 'خصم', client_key: 'k1' } });
  assert.equal(res.json.recipients, 4);
  res = await call(db, '/api/admin/notifications/broadcast', { method: 'POST', tok, body: { title: 'عرض', body: 'خصم', client_key: 'k1' } });
  assert.equal(res.json.recipients, 0); // dedupe
  const sa = db.prepare("SELECT COUNT(*) n FROM notifications WHERE country_code='SA'").get();
  assert.equal(sa.n, 0);
  assert.equal((await call(db, '/api/admin/notifications/broadcast', { method: 'POST', tok: await userTok(), body: { title: 'x' } })).status, 403);
  res = await call(db, '/api/admin/notifications/broadcast?country=SA', { method: 'POST', tok, body: { title: 'عرض', client_key: 'ksa' } });
  assert.equal(res.json.recipients, 1);
  assert.equal((await call(db, '/api/admin/notifications/broadcast?country=XX', { method: 'POST', tok, body: { title: 'x' } })).status, 400);
});

test('templates CRUD + builtin 6 locales', async () => {
  const db = makeDb(); const tok = await adminTok();
  for (const key of Object.keys(BUILTIN_TEMPLATES)) {
    for (const loc of LOCALES) assert.ok(BUILTIN_TEMPLATES[key][loc], `${key}/${loc}`);
  }
  let res = await call(db, '/api/admin/notifications/templates', { method: 'POST', tok, body: { key: 'promo', locale: 'ar', title: 'عرض', body: 'نص' } });
  assert.equal(res.status, 200);
  const tid = res.json.template.id;
  res = await call(db, '/api/admin/notifications/templates', { tok });
  assert.equal(res.json.items.length, 1); assert.equal(res.json.locales.length, 6);
  res = await call(db, `/api/admin/notifications/templates/${tid}`, { method: 'PUT', tok, body: { title: 'عرض جديد' } });
  assert.equal(res.json.template.title, 'عرض جديد');
  res = await call(db, `/api/admin/notifications/templates/${tid}?country=SA`, { method: 'DELETE', tok });
  assert.equal(res.status, 404);
  res = await call(db, `/api/admin/notifications/templates/${tid}`, { method: 'DELETE', tok });
  assert.equal(res.status, 200);
  res = await call(db, '/api/admin/notifications/ai-suggest', { tok });
  assert.equal(res.json.configured, false);
});

test('schedule CRUD + cron sends due once', async () => {
  const db = makeDb(); const tok = await adminTok();
  let res = await call(db, '/api/admin/notifications/schedule', { method: 'POST', tok, body: { title: 'مجدول', body: 'نص', send_at: Date.now() - 1000 } });
  assert.equal(res.status, 200);
  const sid = res.json.id;
  res = await call(db, '/api/admin/notifications/schedule', { tok });
  assert.equal(res.json.items.length, 1);
  res = await call(db, `/api/admin/notifications/schedule/${sid}`, { method: 'PATCH', tok, body: { title: 'مجدول ٢' } });
  assert.equal(res.status, 200);
  await runPhase6Cron(envWith(db), Date.now());
  const row = db.prepare('SELECT status, recipients FROM notification_schedules WHERE id = ?').get(sid);
  assert.equal(row.status, 'sent'); assert.equal(row.recipients, 4);
  await runPhase6Cron(envWith(db), Date.now());
  const n = db.prepare("SELECT COUNT(*) n FROM notifications WHERE kind='broadcast'").get();
  assert.equal(n.n, 4);
  res = await call(db, `/api/admin/notifications/schedule/${sid}`, { method: 'DELETE', tok });
  assert.equal(res.status, 409);
});

test('digest cron secret + dedupe + admin test routes + intents', async () => {
  const db = makeDb(); seedListing(db);
  let res = await call(db, '/api/cron/daily-digest?country=EG', { method: 'POST' });
  assert.equal(res.status, 503);
  res = await call(db, '/api/cron/daily-digest?country=EG', { method: 'POST', headers: { 'x-cron-secret': 's3cret' }, envExtra: { CRON_SECRET: 's3cret' } });
  assert.equal(res.status, 200);
  assert.ok(res.json.results.EG.sent >= 1);
  res = await call(db, '/api/cron/daily-digest?country=EG', { method: 'POST', headers: { 'x-cron-secret': 's3cret' }, envExtra: { CRON_SECRET: 's3cret' } });
  assert.equal(res.json.results.EG.sent, 0);
  const tok = await adminTok();
  res = await call(db, '/api/admin/notifications/test', { method: 'POST', tok, body: { user_id: 'u-sa' } });
  assert.equal(res.status, 404);
  res = await call(db, '/api/admin/digest/test', { method: 'POST', tok, body: { user_id: 'u-eg' } });
  assert.ok([200].includes(res.status));
  db.prepare("INSERT INTO inbox_intents (id,user_id,country_code,kind,title_key,created_at) VALUES ('i1','u-eg','EG','complete_profile','intents.profile.title',?)").run(Date.now());
  res = await call(db, '/api/inbox/intents', { tok: await userTok() });
  assert.equal(res.json.count, 1);
});

test('quiet hours: country-local wrap, push deferred then cron flush, high bypass', async () => {
  // Wrap-midnight window unit check (EG = Africa/Cairo).
  const at = (utcHour) => Date.UTC(2026, 0, 15, utcHour, 0, 0);
  const cairoAtUtc0 = localHour('EG', at(0));
  assert.equal(isQuietHours({ quiet_start: cairoAtUtc0, quiet_end: (cairoAtUtc0 + 2) % 24 }, 'EG', at(0)), true);
  assert.equal(isQuietHours({ quiet_start: 22, quiet_end: 7 }, 'EG', at(21)), localHour('EG', at(21)) >= 22 || localHour('EG', at(21)) < 7);
  assert.equal(isQuietHours({ quiet_start: 5, quiet_end: 5 }, 'EG', at(0)), false); // equal = disabled
  assert.equal(isQuietHours(null, 'EG', at(0)), false);

  const db = makeDb(); const tok = await userTok(); const env = envWith(db);
  const hour = localHour('EG', Date.now());
  let res = await call(db, '/api/push/preferences', { method: 'PUT', tok, body: { locale: 'ar', quiet_start: hour, quiet_end: (hour + 1) % 24 } });
  assert.equal(res.status, 200);
  res = await call(db, '/api/push/web/subscribe', { method: 'POST', tok, body: { subscription: { endpoint: 'https://push.example/quiet', keys: { p256dh: 'k', auth: 'a' } } } });
  assert.equal(res.status, 200);
  const r = await notifyUser(env, d1Shim(db), { userId: 'u-eg', country: 'EG', kind: 'broadcast', category: 'broadcast', dedupeKey: 'quiet1' });
  assert.equal(r.status, 'sent'); // inbox lands during quiet hours
  let rows = db.prepare("SELECT channel, status FROM notification_deliveries WHERE notification_id = ? ORDER BY channel").all(r.id);
  // Quota audit 2027-01-02: no write-only inbox delivery row.
  assert.deepEqual(rows.map((x) => `${x.channel}:${x.status}`), ['push:deferred_quiet']);
  // High priority bypasses quiet (attempted: unconfigured without VAPID).
  const hi = await notifyUser(env, d1Shim(db), { userId: 'u-eg', country: 'EG', kind: 'missed_call', category: 'call', priority: 'high', dedupeKey: 'quiet-hi' });
  rows = db.prepare("SELECT channel, status FROM notification_deliveries WHERE notification_id = ?").all(hi.id);
  assert.ok(rows.some((x) => x.channel === 'web_push' && x.status === 'unconfigured'));
  // Still quiet: cron flush must not send the deferred push.
  await runPhase6Cron(env, Date.now());
  let d = db.prepare("SELECT status FROM notification_deliveries WHERE notification_id = ? AND channel = 'push'").get(r.id);
  assert.equal(d.status, 'deferred_quiet');
  // Quiet window moved away: flush sends (unconfigured, never fake sent).
  res = await call(db, '/api/push/preferences', { method: 'PUT', tok, body: { locale: 'ar', quiet_start: (hour + 2) % 24, quiet_end: (hour + 3) % 24 } });
  assert.equal(res.status, 200);
  await runPhase6Cron(env, Date.now());
  d = db.prepare("SELECT status FROM notification_deliveries WHERE notification_id = ? AND channel = 'push'").get(r.id);
  assert.equal(d.status, 'sent');
  rows = db.prepare("SELECT channel, status FROM notification_deliveries WHERE notification_id = ?").all(r.id);
  assert.ok(rows.some((x) => x.channel === 'web_push' && x.status === 'unconfigured'));
});

test('broadcast chunking: 50/invocation cap, cron drains, dedupe, max audience', async () => {
  assert.equal(BROADCAST_CHUNK_SIZE, 50);
  assert.equal(BROADCAST_MAX_AUDIENCE, 5000);
  const db = makeDb(); const tok = await adminTok(); const now = Date.now();
  for (let i = 0; i < 60; i++) {
    db.prepare('INSERT INTO users (id,country_code,display_name,email,phone_e164,role,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)')
      .run(`bulk-${i}`, 'EG', `bulk-${i}`, `bulk${i}@eg.test`, `+20110000${String(i).padStart(4, '0')}`, 'user', now + i + 1, now);
  }
  // 4 seeded EG users + 60 bulk = 64 audience; first chunk inline = 50.
  let res = await call(db, '/api/admin/notifications/broadcast', { method: 'POST', tok, body: { title: 'عرض', body: 'خصم', client_key: 'chunk1' } });
  assert.equal(res.status, 200);
  assert.equal(res.json.recipients, 50);
  assert.equal(res.json.processed, 50);
  assert.equal(res.json.queued, true);
  assert.equal(res.json.chunk_size, 50);
  assert.equal(res.json.max_audience, 5000);
  assert.ok(res.json.job_id);
  let n = db.prepare("SELECT COUNT(*) n FROM notifications WHERE kind='broadcast'").get();
  assert.equal(n.n, 50);
  // One cron tick drains the remaining 14 and completes the job.
  await runPhase6Cron(envWith(db), Date.now());
  n = db.prepare("SELECT COUNT(*) n FROM notifications WHERE kind='broadcast'").get();
  assert.equal(n.n, 64);
  const job = db.prepare('SELECT status, processed, recipients FROM notification_broadcast_jobs WHERE id = ?').get(res.json.job_id);
  assert.equal(job.status, 'done'); assert.equal(job.processed, 64); assert.equal(job.recipients, 64);
  // Re-run cron + same client_key: no duplicates, delta recipients 0.
  await runPhase6Cron(envWith(db), Date.now());
  res = await call(db, '/api/admin/notifications/broadcast', { method: 'POST', tok, body: { title: 'عرض', body: 'خصم', client_key: 'chunk1' } });
  assert.equal(res.json.recipients, 0);
  assert.equal(res.json.total_recipients, 64);
  n = db.prepare("SELECT COUNT(*) n FROM notifications WHERE kind='broadcast'").get();
  assert.equal(n.n, 64);
  const sa = db.prepare("SELECT COUNT(*) n FROM notifications WHERE country_code='SA'").get();
  assert.equal(sa.n, 0);
});

test('chat push hook: pushChatMessage idempotent, mute honored', async () => {
  const db = makeDb(); const tok = await userTok(); const env = envWith(db);
  let res = await call(db, '/api/push/web/subscribe', { method: 'POST', tok, body: { subscription: { endpoint: 'https://push.example/chat', keys: { p256dh: 'k', auth: 'a' } } } });
  assert.equal(res.status, 200);
  const now = Date.now();
  db.prepare('INSERT INTO notifications (id,user_id,country_code,kind,title_key,body_key,params_json,deep_link,dedupe_key,created_at) VALUES (?,?,?,?,?,?,?,?,?,?)')
    .run('n-chat-1', 'u-eg', 'EG', 'chat_message', 'notifications.chat_message.title', 'notifications.chat_message.body',
      JSON.stringify({ conversation_id: 'c1', from_user_id: 'u-eg2', message_id: 'm99' }), '/chat/c1', 'chat-msg:m99:u-eg', now);
  let r = await pushChatMessage(env, d1Shim(db), { messageId: 'm99', conversationId: 'c1', fromUserId: 'u-eg2', country: 'EG' });
  assert.equal(r.pushed, 1); assert.equal(r.deferred, 0);
  let rows = db.prepare("SELECT channel, status FROM notification_deliveries WHERE notification_id = 'n-chat-1'").all();
  assert.deepEqual(rows.map((x) => `${x.channel}:${x.status}`), ['web_push:unconfigured']);
  r = await pushChatMessage(env, d1Shim(db), { messageId: 'm99', conversationId: 'c1', fromUserId: 'u-eg2', country: 'EG' });
  assert.equal(r.pushed, 0); assert.equal(r.skipped, 1);
  rows = db.prepare("SELECT channel, status FROM notification_deliveries WHERE notification_id = 'n-chat-1'").all();
  assert.equal(rows.length, 1);
  // Muted conversation: no push attempt, skipped_mute recorded.
  res = await call(db, '/api/notification-mutes', { method: 'POST', tok, body: { scope: 'conversation', target_id: 'c2' } });
  assert.equal(res.status, 200);
  db.prepare('INSERT INTO notifications (id,user_id,country_code,kind,title_key,body_key,params_json,deep_link,dedupe_key,created_at) VALUES (?,?,?,?,?,?,?,?,?,?)')
    .run('n-chat-2', 'u-eg', 'EG', 'chat_message', 'notifications.chat_message.title', 'notifications.chat_message.body',
      JSON.stringify({ conversation_id: 'c2', from_user_id: 'u-eg2', message_id: 'm100' }), '/chat/c2', 'chat-msg:m100:u-eg', now);
  r = await pushChatMessage(env, d1Shim(db), { messageId: 'm100', conversationId: 'c2', fromUserId: 'u-eg2', country: 'EG' });
  assert.equal(r.pushed, 0); assert.equal(r.skipped, 1);
  rows = db.prepare("SELECT channel, status FROM notification_deliveries WHERE notification_id = 'n-chat-2'").all();
  assert.deepEqual(rows.map((x) => `${x.channel}:${x.status}`), ['push:skipped_mute']);
  // Inbox view maps chat_message to category chat.
  res = await call(db, '/api/notifications', { tok });
  assert.ok(res.json.items.every((x) => x.category === 'chat'));
});
