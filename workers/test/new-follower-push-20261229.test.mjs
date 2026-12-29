// New-follower notification (2026-12-29 lane C): web bell/page/links
// already knew kind new_follower but the backend never emitted it —
// following a seller was silent. Real SQLite, real migrations/routes,
// Expo stubbed.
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

const NEW_KINDS = ['new_follower',
  'listing_question', 'question_answered', 'question_rejected',
  'listing_comment', 'comment_reply', 'comment_rejected',
  'appeal_approved', 'appeal_rejected', 'report_resolved',
  'verification_approved', 'verification_rejected',
  'coins_granted', 'account_unbanned',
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
  assert.match(renderNotificationText(
    'coins_granted', 'notifications.coins_granted.title',
    { amount: 50 }, 'en').body, /50/);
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


test('new follower notifies seller once (inbox + Expo push, deep link), toggle cannot spam', async () => {
  const db = makeDb();
  const buyer = await token('buyer-eg');
  const sent = await withExpoStub(async () => {
    const f = await call(db, '/api/sellers/seller-eg/follow', buyer, { following: true });
    assert.equal(f.status, 200, JSON.stringify(f.json));
    assert.equal(f.json.following, true);
    // Idempotent re-follow: no second notification.
    const again = await call(db, '/api/sellers/seller-eg/follow', buyer, { following: true });
    assert.equal(again.status, 200);
    // Unfollow + refollow same day: dedupe blocks spam.
    const un = await call(db, '/api/sellers/seller-eg/follow', buyer, { following: false });
    assert.equal(un.status, 200);
    const re = await call(db, '/api/sellers/seller-eg/follow', buyer, { following: true });
    assert.equal(re.status, 200);
  });
  const notes = notesFor(db, 'seller-eg');
  assert.deepEqual(notes.map((n) => n.kind), ['new_follower']);
  assert.equal(notes[0].deep_link, '/seller/buyer-eg');
  assert.equal(sent.length, 1, `expo calls: ${sent.length}`);
  assert.equal(sent[0].body.data.type, 'new_follower');
  assert.equal(sent[0].body.channelId, 'default');
  assert.equal(sent[0].body.sound, 'default');
  // Follower themselves gets nothing.
  assert.deepEqual(kindsFor(db, 'buyer-eg'), []);
});
