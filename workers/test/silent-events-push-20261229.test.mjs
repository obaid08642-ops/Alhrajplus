// Silent events through the unified Phase 6 path (2026-12-29
// next-gap lane; #644 already covered missed_call/auction_outbid
// and #643 offers/trade, so this is the next family):
// 1. Q&A/comments were fully silent both ways (question -> seller,
//    answer -> asker, comment -> seller, reply -> parent author),
//    including moderator release of a pending comment/question.
// 2. Admin decisions were silent: bulk-delete (single delete
//    already notified), appeal decide, report resolve, question
//    moderation, verification decision, unban. (S06: coins grant removed.)
// Real SQLite, all real migrations, real routes, Expo stubbed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { handleRequest } from '../src/index.ts';
import { handlePhase5AdminRoute } from '../src/phase5-admin.ts';
import {
  BUILTIN_TEMPLATES, LOCALES, renderNotificationText,
} from '../src/phase6-notifications.ts';
import { normalizeArabic } from '../src/logic.mjs';
import { signSessionJwt, sha256Hex } from '../src/auth.mjs';

const KEY = 'test-signing-key-silent-events-push';
let currentDb = null;

const NEW_KINDS = [
  'listing_question', 'question_answered', 'question_rejected',
  'listing_comment', 'comment_reply', 'comment_rejected',
  'appeal_approved', 'appeal_rejected', 'report_resolved',
  'verification_rejected', 'verification_rejected',
  'account_unbanned',
];

test('every silent-event kind has a specific template in all locales', () => {
  for (const kind of NEW_KINDS) {
    const tpl = BUILTIN_TEMPLATES[kind];
    assert.ok(tpl, `missing template for ${kind}`);
    for (const loc of LOCALES) {
      assert.ok(tpl[loc]?.[0] && tpl[loc]?.[1], `${kind}/${loc}`);
      const rendered = renderNotificationText(
        kind, `notifications.${kind}.title`, { amount: 50 }, loc);
      assert.ok(rendered.title && rendered.body, `${kind}/${loc} blank`);
      assert.notEqual(rendered.title,
        renderNotificationText('no_such_kind_xyz', null, {}, loc).title,
        `${kind}/${loc} still generic`);
      assert.ok(!/\{\w+\}/.test(rendered.title + rendered.body),
        `${kind}/${loc} leaves a raw placeholder`);
    }
  }
  // S06: no coin template exists; legacy rows render generic text.
  assert.equal(BUILTIN_TEMPLATES.coins_granted, undefined);
});

function d1Shim(db) {
  return {
    prepare(sql) {
      const stmt = db.prepare(sql);
      const wrap = (values) => ({
        bind: (...more) => wrap([...values, ...more]),
        async all() {
          return { results: stmt.all(...values.map((v) => v ?? null))
            .map((r) => ({ ...r })) };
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
    },
    async batch(stmts) {
      const out = [];
      db.exec('BEGIN');
      try {
        for (const s of stmts) out.push(await s.run());
        db.exec('COMMIT');
      } catch (err) { db.exec('ROLLBACK'); throw err; }
      return out;
    },
  };
}

function makeDb() {
  const db = new DatabaseSync(':memory:');
  currentDb = db;
  db.exec('PRAGMA foreign_keys = ON');
  for (const file of readdirSync(new URL('../migrations/', import.meta.url))
    .filter((f) => f.endsWith('.sql')).sort()) {
    db.exec(readFileSync(
      new URL(`../migrations/${file}`, import.meta.url), 'utf8'));
  }
  const now = Date.now();
  const ins = (sql, ...v) => db.prepare(sql).run(...v);
  ins("INSERT OR IGNORE INTO countries VALUES ('EG','مصر','Egypt','EGP','+20',1,1,?,?)",
    now, now);
  ins('INSERT INTO categories (id,country_code,slug,name_ar,created_at,updated_at) VALUES (?,?,?,?,?,?)',
    'cat-eg', 'EG', 'vehicles', 'مركبات', now, now);
  ins("INSERT INTO locations (id,country_code,parent_id,level,slug,name_ar,created_at,updated_at) VALUES (?,?,NULL,'adm1',?,?,?,?)",
    'region-eg', 'EG', 'region', 'المنطقة', now, now);
  ins("INSERT INTO locations (id,country_code,parent_id,level,slug,name_ar,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)",
    'city-eg', 'EG', 'region-eg', 'adm2', 'cairo', 'القاهرة', now, now);
  let seq = 0;
  for (const [id, role] of [['admin-eg', 'admin'], ['mod-eg', 'moderator'],
    ['seller-eg', 'user'], ['buyer-eg', 'user'], ['buyer2-eg', 'user']]) {
    ins('INSERT INTO users (id,country_code,display_name,email,phone_e164,role,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)',
      id, 'EG', id, `${id}@eg.test`, `+2010000002${seq++}`, role, now, now);
    ins('INSERT INTO push_subscriptions (id,user_id,country_code,platform,endpoint,created_at,last_seen_at) VALUES (?,?,?,?,?,?,?)',
      `sub-${id}`, id, 'EG', 'android',
      `ExponentPushToken[token-${id}-abcdefghij]`, now, now);
  }
  ins('INSERT INTO listings (id,country_code,seller_id,category_id,city_id,slug,title,' +
    'description,title_norm,desc_norm,price_minor,currency_code,status,sort_at,' +
    'published_at,expires_at,created_at,updated_at) ' +
    'VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
    'lst-eg-1', 'EG', 'seller-eg', 'cat-eg', 'city-eg', 'lst-eg-1',
    'سيارة للبيع', 'وصف كافٍ للإعلان هنا', normalizeArabic('سيارة للبيع'),
    normalizeArabic('وصف'), 50000000, 'EGP', 'active', now, now,
    now + 86_400_000, now, now);
  return db;
}

async function token(sub, role = 'user') {
  const sid = crypto.randomUUID();
  const now = Date.now();
  const tok = await signSessionJwt(
    { sub, country: 'EG', role, sid }, KEY, { nowMs: now });
  currentDb.prepare(
    'INSERT INTO sessions (id,user_id,token_hash,refresh_hash,created_at,last_used_at,expires_at) VALUES (?,?,?,?,?,?,?)',
  ).run(sid, sub, await sha256Hex(tok), await sha256Hex(tok + ':r'),
    now, now, now + 86_400_000);
  return tok;
}

const makeEnv = (db) => ({
  DB: d1Shim(db), SESSION_SIGNING_KEY: KEY, DEFAULT_COUNTRY: 'EG',
});

async function call(db, path, tok, body = {}, method = 'POST', admin = false) {
  const req = new Request(`https://api.invalid${path}`, {
    method,
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${tok}`,
    },
    body: JSON.stringify(body),
  });
  const env = makeEnv(db);
  const res = admin
    ? await handlePhase5AdminRoute(req, env, new URL(req.url))
    : await handleRequest(req, env);
  assert.notEqual(res, null, `route not handled: ${path}`);
  return { status: res.status, json: await res.json().catch(() => null) };
}

async function withExpoStub(fn) {
  const sent = [];
  const origFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    sent.push({ url: String(url), body: JSON.parse(init.body) });
    return { ok: true, status: 200 };
  };
  try { await fn(sent); } finally { globalThis.fetch = origFetch; }
  return sent;
}

const notesFor = (db, userId) => db.prepare(
  'SELECT kind, category, deep_link FROM notifications ' +
  'WHERE user_id = ? ORDER BY created_at, kind').all(userId)
  .map((r) => ({ ...r }));
const kindsFor = (db, userId) => notesFor(db, userId).map((n) => n.kind).sort();

test('question/comment/answer/reply notify the other party with push', async () => {
  const db = makeDb();
  const buyer = await token('buyer-eg');
  const seller = await token('seller-eg');
  const sent = await withExpoStub(async () => {
    const q = await call(db, '/api/listings/lst-eg-1/questions', buyer,
      { question: 'هل السيارة متاحة للمعاينة؟', client_id: 'client-q001' });
    assert.equal(q.status, 201, JSON.stringify(q.json));
    const a = await call(db,
      `/api/listing-questions/${q.json.id}/answer`, seller,
      { answer: 'متاحة غدا إن شاء الله' });
    assert.equal(a.status, 200, JSON.stringify(a.json));
    const c = await call(db, '/api/listings/lst-eg-1/comments', buyer,
      { body: 'سعر مناسب جدا', client_id: 'client-c001' });
    assert.equal(c.status, 201, JSON.stringify(c.json));
    const reply = await call(db, '/api/listings/lst-eg-1/comments', seller,
      { body: 'شكرا لك', client_id: 'client-c002', parent_id: c.json.id });
    assert.equal(reply.status, 201, JSON.stringify(reply.json));
    // Seller commenting on own listing (no parent) notifies nobody.
    const own = await call(db, '/api/listings/lst-eg-1/comments', seller,
      { body: 'تحديث من البائع', client_id: 'client-c003' });
    assert.equal(own.status, 201);
  });
  assert.deepEqual(kindsFor(db, 'seller-eg'),
    ['listing_comment', 'listing_question']);
  assert.deepEqual(kindsFor(db, 'buyer-eg'),
    ['comment_reply', 'question_answered']);
  assert.ok(notesFor(db, 'seller-eg')
    .every((n) => n.deep_link === '/listing/lst-eg-1'));
  // Phone push actually attempted for each inbox row.
  assert.ok(sent.length >= 4, `expo calls: ${sent.length}`);
  // Quota audit 2027-01-02: no write-only inbox delivery row;
  // the notifications row itself is the inbox record and push
  // transport rows are the delivery ledger.
  const deliveries = db.prepare(
    "SELECT COUNT(*) n FROM notification_deliveries WHERE channel='inbox'",
  ).get().n;
  assert.equal(deliveries, 0);
});

test('pending comment/question stay silent until moderator release; reject reaches author', async () => {
  const db = makeDb();
  const buyer = await token('buyer-eg');
  const mod = await token('mod-eg', 'moderator');
  await withExpoStub(async () => {
    const c = await call(db, '/api/listings/lst-eg-1/comments', buyer,
      { body: 'كلمني 01001234567', client_id: 'client-p001' });
    assert.equal(c.status, 201);
    assert.equal(c.json.moderation_state, 'pending');
    assert.deepEqual(kindsFor(db, 'seller-eg'), []);
    const ok = await call(db,
      `/api/listing-comments/${c.json.id}/moderate`, mod,
      { decision: 'approve' });
    assert.equal(ok.status, 200, JSON.stringify(ok.json));
    assert.deepEqual(kindsFor(db, 'seller-eg'), ['listing_comment']);
    // Re-approve is not a new release: no second notice.
    await call(db, `/api/listing-comments/${c.json.id}/moderate`, mod,
      { decision: 'approve' });
    assert.deepEqual(kindsFor(db, 'seller-eg'), ['listing_comment']);

    const now = Date.now();
    db.prepare('INSERT INTO listing_questions (id,listing_id,country_code,asker_id,question,moderation_state,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)')
      .run('q-pending', 'lst-eg-1', 'EG', 'buyer-eg', 'متاح؟', 'pending', now, now);
    const rej = await call(db,
      '/api/admin/listing-questions/q-pending/reject', mod, {}, 'POST', true);
    assert.equal(rej.status, 200, JSON.stringify(rej.json));
    assert.deepEqual(kindsFor(db, 'buyer-eg'), ['question_rejected']);
  });
});

test('admin decisions notify: bulk-delete, appeal, report, verification, unban; coins grant 410', async () => {
  const db = makeDb();
  const now = Date.now();
  const admin = await token('admin-eg', 'admin');
  db.prepare('INSERT INTO reports (id,country_code,reporter_id,target_type,target_id,reason,created_at) VALUES (?,?,?,?,?,?,?)')
    .run('r1', 'EG', 'buyer-eg', 'listing', 'lst-eg-1', 'spam', now);
  db.prepare('INSERT INTO admin_appeals (id,country_code,kind,user_id,listing_id,status,reason,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?)')
    .run('ap1', 'EG', 'listing', 'seller-eg', 'lst-eg-1', 'pending',
      'not spam', now, now);
  await withExpoStub(async () => {
    // Dry-run bulk preview notifies nobody.
    const preview = await call(db, '/api/admin/listings/bulk-delete',
      admin, { ids: ['lst-eg-1'], reason: 'wave' }, 'POST', true);
    assert.equal(preview.json.dry_run, true);
    assert.deepEqual(kindsFor(db, 'seller-eg'), []);

    const appeal = await call(db, '/api/admin/listings/appeals/ap1/decide',
      admin, { decision: 'reject', reason: 'evidence clear' }, 'POST', true);
    assert.equal(appeal.status, 200, JSON.stringify(appeal.json));

    const report = await call(db, '/api/admin/reports/r1/status',
      admin, { status: 'actioned', reason: 'handled' }, 'POST', true);
    assert.equal(report.json.status, 'actioned');
    // Closing again is already_closed: no second notice.
    await call(db, '/api/admin/reports/r1/status',
      admin, { status: 'actioned', reason: 'handled' }, 'POST', true);

    const ver = await call(db,
      '/api/admin/users/buyer-eg/identity-verification', admin,
      { status: 'rejected', reason: 'docs' }, 'PUT', true);
    assert.equal(ver.status, 200, JSON.stringify(ver.json));
    // Identity approval is legally blocked (S09): 403, no notice.
    const blocked = await call(db,
      '/api/admin/users/buyer-eg/identity-verification', admin,
      { status: 'approved', reason: 'docs' }, 'PUT', true);
    assert.equal(blocked.status, 403);

    // S06: coin grants are removed — 410 and no notification.
    const grant = await call(db, '/api/admin/coins/grant', admin,
      { user_id: 'buyer-eg', amount: 50, reason: 'promo',
        idempotency_key: 'grant-1' }, 'POST', true);
    assert.equal(grant.status, 410, JSON.stringify(grant.json));

    const bulk = await call(db, '/api/admin/listings/bulk-delete',
      admin, { ids: ['lst-eg-1'], reason: 'wave', confirm: true },
      'POST', true);
    assert.equal(bulk.json.deleted, 1);

    // Ban then unban: only the lift is deliverable (notifyUser
    // skips non-active users), and it must arrive.
    await call(db, '/api/admin/users/buyer2-eg/ban', admin,
      { reason: 'scam' }, 'POST', true);
    assert.deepEqual(kindsFor(db, 'buyer2-eg'), []);
    const unban = await call(db, '/api/admin/users/buyer2-eg/unban',
      admin, {}, 'POST', true);
    assert.equal(unban.json.status, 'active');
  });
  assert.deepEqual(kindsFor(db, 'seller-eg'),
    ['appeal_rejected', 'listing_removed']);
  assert.deepEqual(kindsFor(db, 'buyer-eg'),
    ['report_resolved', 'verification_rejected']);
  assert.deepEqual(kindsFor(db, 'buyer2-eg'), ['account_unbanned']);
  const removed = notesFor(db, 'seller-eg')
    .find((n) => n.kind === 'listing_removed');
  assert.equal(removed.deep_link, '/my-listings');
});
