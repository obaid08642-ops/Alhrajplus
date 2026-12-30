// Matrix 2026-12-25 watch-2157: admin moderation_flagged
// notification. Backend law: create route to review pings
// role=admin (limit 10) with template/ntype
// moderation_flagged, params title[:50] + flags summary
// (first 3), url /admin?tab=moderation, extra listing_id +
// flags (server.py 14062-14078); edit pings only when the
// flag set changed (27236-27252); template copy verbatim
// notification_i18n.py 346-353 (6 locales); type is
// critical-lane and mute-exempt (notification_engine.py
// 58-62, server.py _MUTE_EXEMPT_TYPES 15357-15359).
// Workers: BUILTIN_TEMPLATES gains the template; a newly
// risk_high-held listing pings same-country admins via
// notifyUser (kind moderation_flagged, category system,
// priority high); unchanged flags never re-ping.
// Real SQLite + every real migration + D1 shim.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { handleRequest } from '../src/index.ts';
import { normalizeArabic } from '../src/logic.mjs';
import {
  notifyAdminsModerationFlagged,
} from '../src/listings-routes.ts';
import {
  BUILTIN_TEMPLATES, renderTemplateText,
} from '../src/phase6-notifications.ts';
import { signSessionJwt, sha256Hex } from '../src/auth.mjs';

const KEY = 'test-signing-key-moderation-flagged-2157';
const DAY = 86_400_000;
let currentDb = null;

function d1Shim(db) {
  return {
    prepare(sql) {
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
    },
    async batch(stmts) {
      const out = [];
      for (const s of stmts) out.push(await s.run());
      return out;
    },
  };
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
  ins("INSERT OR IGNORE INTO countries VALUES ('SA','السعودية','Saudi Arabia','SAR','+966',1,1,?,?)", now, now);
  ins('INSERT INTO categories (id,country_code,parent_id,slug,name_ar,created_at,updated_at) VALUES (?,?,NULL,?,?,?,?)',
    'eg-cat-furniture', 'EG', 'furniture', 'أثاث', now, now);
  ins("INSERT INTO locations (id,country_code,parent_id,level,slug,name_ar,created_at,updated_at) VALUES (?,?,NULL,'adm1',?,?,?,?)",
    'region-eg', 'EG', 'region-eg', 'region-eg', now, now);
  ins("INSERT INTO locations (id,country_code,parent_id,level,slug,name_ar,created_at,updated_at) VALUES (?,?,?,'adm2',?,?,?,?)",
    'city-cairo', 'EG', 'region-eg', 'cairo', 'القاهرة', now, now);
  return db;
}

let userSeq = 0;
function seedUser(db, id, role, country = 'EG') {
  const now = Date.now();
  db.prepare('INSERT INTO users (id,country_code,display_name,phone_e164,role,created_at,updated_at) VALUES (?,?,?,?,?,?,?)')
    .run(id, country, id, `+2011000005${userSeq++}`, role,
      now - 90 * DAY + userSeq, now);
}

function env(db) {
  return { DB: d1Shim(db), SESSION_SIGNING_KEY: KEY,
    DEFAULT_COUNTRY: 'EG', MEDIA: null };
}

async function token(sub, role = 'user') {
  const sid = crypto.randomUUID();
  const now = Date.now();
  const tok = await signSessionJwt(
    { sub, country: 'EG', role, sid }, KEY, { nowMs: now });
  currentDb.prepare(
    'INSERT INTO sessions (id,user_id,token_hash,refresh_hash,created_at,last_used_at,expires_at) VALUES (?,?,?,?,?,?,?)',
  ).run(sid, sub, await sha256Hex(tok), await sha256Hex(tok + ':r'),
    now, now, now + DAY);
  return tok;
}

async function call(db, path, { method = 'GET', tok = null, body = null } = {}) {
  const req = new Request(`https://api.invalid${path}`, {
    method,
    headers: {
      'content-type': 'application/json',
      'x-country-code': 'EG',
      ...(tok ? { authorization: `Bearer ${tok}` } : {}),
    },
    ...(body !== null ? { body: JSON.stringify(body) } : {}),
  });
  const res = await handleRequest(req, env(db));
  return { status: res.status, json: await res.json().catch(() => null) };
}

function seedListing(db, id, seller, createdAt, status = 'active') {
  db.prepare(
    'INSERT INTO listings (id,country_code,seller_id,category_id,city_id,slug,title,description,' +
    'title_norm,desc_norm,price_minor,currency_code,price_type,status,sort_at,' +
    'expires_at,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
  ).run(id, 'EG', seller, 'eg-cat-furniture', 'city-cairo', id,
    'كنبة للبيع', 'وصف كافٍ للإعلان', normalizeArabic('كنبة للبيع'),
    normalizeArabic('وصف كافٍ للإعلان'), 1_000_000, 'EGP', 'fixed',
    status, createdAt, createdAt + DAY, createdAt, createdAt);
}

function seedMedia(db, id, owner, listingId, hash) {
  const now = Date.now();
  db.prepare(
    'INSERT INTO media_assets (id,country_code,owner_id,listing_id,kind,scope,' +
    'r2_key,mime_type,size_bytes,sort_order,status,created_at,content_sha256) ' +
    'VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)',
  ).run(id, 'EG', owner, listingId, 'image', 'listing',
    `eg/media/listing/${owner}/${id}-main.jpg`, 'image/jpeg', 4, 0,
    'ready', now, hash);
}

const notifRows = (db) => db.prepare(
  'SELECT user_id, country_code, kind, title_key, body_key, ' +
  'params_json, deep_link, category, priority FROM notifications ' +
  'ORDER BY user_id').all().map((r) => ({ ...r }));

test('template copy verbatim backend, 6 locales, renders', () => {
  assert.deepEqual(BUILTIN_TEMPLATES.moderation_flagged, {
    ar: ['🚩 إعلان بانتظار المراجعة', 'تم احتجاز إعلان «{title}» — السبب: {flags}'],
    en: ['🚩 Listing awaiting review', 'Listing “{title}” was held — reason: {flags}'],
    ur: ['🚩 اشتہار جائزے کا منتظر ہے', 'اشتہار «{title}» روک دیا گیا — وجہ: {flags}'],
    hi: ['🚩 विज्ञापन समीक्षा की प्रतीक्षा में है', 'विज्ञापन “{title}” रोका गया — कारण: {flags}'],
    bn: ['🚩 বিজ্ঞাপন পর্যালোচনার অপেক্ষায়', 'বিজ্ঞাপন “{title}” আটকানো হয়েছে — কারণ: {flags}'],
    fr: ['🚩 Annonce en attente de révision', "L'annonce « {title} » a été retenue — raison : {flags}"],
  });
  const [title, body] = BUILTIN_TEMPLATES.moderation_flagged.en;
  assert.equal(renderTemplateText(title, {}),
    '🚩 Listing awaiting review');
  assert.equal(renderTemplateText(body,
    { title: 'Sofa', flags: 'risk_high' }),
    'Listing “Sofa” was held — reason: risk_high');
  // Missing params render empty, never the raw placeholder.
  assert.equal(renderTemplateText(body, {}),
    'Listing “” was held — reason: ');
});

test('edit deriving high pings same-country admins once', async () => {
  const db = makeDb();
  const now = Date.now();
  seedUser(db, 'admin-eg-1', 'admin');
  seedUser(db, 'admin-eg-2', 'admin');
  seedUser(db, 'mod-eg', 'moderator');
  seedUser(db, 'admin-sa', 'admin', 'SA');
  seedUser(db, 'u-a', 'user');
  seedUser(db, 'u-b', 'user');
  const H = 'd'.repeat(64);
  seedListing(db, 'lst-orig', 'u-b', now - 2 * DAY);
  seedMedia(db, 'm-orig', 'u-b', 'lst-orig', H);
  seedListing(db, 'lst-subj', 'u-a', now - DAY);
  seedMedia(db, 'm-s1', 'u-a', 'lst-subj', H);
  seedMedia(db, 'm-s2', 'u-a', 'lst-subj', H);
  db.prepare('UPDATE listings SET description = ? WHERE id = ?')
    .run('للتواصل 01001234567 واتساب', 'lst-subj');
  const tokA = await token('u-a');
  const edited = await call(db, '/api/listings/lst-subj',
    { method: 'PUT', tok: tokA, body: { price_minor: 1_100_000 } });
  assert.equal(edited.status, 200, JSON.stringify(edited.json));
  assert.equal(edited.json.risk_summary.score, 70);
  const rows = notifRows(db);
  // Admins of the listing country only: not the moderator,
  // not the other-country admin, not the seller.
  assert.deepEqual(rows.map((r) => r.user_id),
    ['admin-eg-1', 'admin-eg-2']);
  for (const row of rows) {
    assert.equal(row.country_code, 'EG');
    assert.equal(row.kind, 'moderation_flagged');
    assert.equal(row.title_key, 'notifications.moderation_flagged.title');
    assert.equal(row.body_key, 'notifications.moderation_flagged.body');
    assert.equal(row.deep_link, '/admin?tab=moderation');
    assert.equal(row.category, 'system');
    assert.equal(row.priority, 'high');
    const params = JSON.parse(row.params_json);
    assert.equal(params.title, 'كنبة للبيع');
    // S08-A: offsite_contact (WhatsApp/phone) leads the set.
    assert.equal(params.flags,
      'offsite_contact, risk_high, ' +
      'risk:duplicate_photo_other_seller');
    assert.equal(params.listing_id, 'lst-subj');
    assert.deepEqual(params.flag_codes,
      ['offsite_contact', 'risk_high',
       'risk:duplicate_photo_other_seller',
       'risk:contact_in_description',
       'risk:reused_photo_within_listing']);
  }
  // Admin inbox carries it; the seller inbox does not.
  const tokAdmin = await token('admin-eg-1', 'admin');
  const inbox = await call(db, '/api/notifications', { tok: tokAdmin });
  assert.equal(inbox.status, 200, JSON.stringify(inbox.json));
  const item = inbox.json.items.find(
    (i) => i.kind === 'moderation_flagged');
  assert.ok(item, JSON.stringify(inbox.json));
  assert.equal(item.deep_link, '/admin?tab=moderation');
  const sellerInbox = await call(db, '/api/notifications',
    { tok: await token('u-a') });
  assert.equal(sellerInbox.json.items.filter(
    (i) => i.kind === 'moderation_flagged').length, 0);
  // Repeat edit with the identical flag set: no re-ping
  // (backend edit law: ping only when flags changed).
  const again = await call(db, '/api/listings/lst-subj',
    { method: 'PUT', tok: await token('u-a'),
      body: { price_minor: 1_200_000 } });
  assert.equal(again.status, 200, JSON.stringify(again.json));
  assert.equal(notifRows(db).length, 2);
});

test('mute-exempt; bogus flags never ping; cap 10 admins', async () => {
  const db = makeDb();
  seedUser(db, 'admin-eg', 'admin');
  seedUser(db, 'u-a', 'user');
  const now = Date.now();
  // Kind + listing mutes must not silence a moderation flag
  // (backend _MUTE_EXEMPT_TYPES).
  for (const [scope, target] of [
      ['kind', 'moderation_flagged'], ['listing', 'lst-x']]) {
    db.prepare('INSERT INTO notification_mutes (user_id,country_code,scope,target_id,created_at) VALUES (?,?,?,?,?)')
      .run('admin-eg', 'EG', scope, target, now);
  }
  const sent = await notifyAdminsModerationFlagged(
    env(db), d1Shim(db), {
      country: 'EG', listingId: 'lst-x', title: 'Sofa',
      flagsJson: '["risk_high","risk:contact_in_description"]',
      priorFlagsJson: null,
    });
  assert.deepEqual(sent, { sent: 1, duplicates: 0, skipped: 0 });
  assert.equal(notifRows(db).length, 1);
  // Bogus / corrupt / empty / non-routing / unchanged flag
  // sets and bogus ids send nothing, never widen.
  for (const input of [
      { flagsJson: 'corrupt', priorFlagsJson: null },
      { flagsJson: '[]', priorFlagsJson: null },
      { flagsJson: '["phone_spam"]', priorFlagsJson: null },
      { flagsJson: '["risk_high"]', priorFlagsJson: '["risk_high"]' },
      { flagsJson: null, priorFlagsJson: null },
    ]) {
    const r = await notifyAdminsModerationFlagged(
      env(db), d1Shim(db), {
        country: 'EG', listingId: 'lst-y', title: 'Sofa', ...input,
      });
    assert.equal(r.sent, 0, JSON.stringify(input));
  }
  for (const input of [
      { country: 'XX', listingId: 'lst-y' },
      { country: 'EG', listingId: 'bad id' },
      { country: 'EG', listingId: '' },
    ]) {
    const r = await notifyAdminsModerationFlagged(
      env(db), d1Shim(db), {
        title: 'Sofa', flagsJson: '["risk_high"]',
        priorFlagsJson: null, ...input,
      });
    assert.equal(r.sent, 0, JSON.stringify(input));
  }
  assert.equal(notifRows(db).length, 1);
  // Backend fan-out cap: limit 10 admins.
  for (let i = 0; i < 11; i += 1) {
    seedUser(db, `admin-cap-${i}`, 'admin');
  }
  const capped = await notifyAdminsModerationFlagged(
    env(db), d1Shim(db), {
      country: 'EG', listingId: 'lst-z', title: 'Sofa',
      flagsJson: '["risk_high"]', priorFlagsJson: null,
    });
  assert.equal(capped.sent, 10);
  assert.equal(notifRows(db).filter(
    (r) => JSON.parse(r.params_json).listing_id === 'lst-z')
    .length, 10);
});

test('clean edit sends no admin notification', async () => {
  const db = makeDb();
  const now = Date.now();
  seedUser(db, 'admin-eg', 'admin');
  seedUser(db, 'u-a', 'user');
  seedListing(db, 'lst-clean', 'u-a', now - DAY);
  seedMedia(db, 'm-c1', 'u-a', 'lst-clean', 'a'.repeat(64));
  const edited = await call(db, '/api/listings/lst-clean',
    { method: 'PUT', tok: await token('u-a'),
      body: { price_minor: 900_000 } });
  assert.equal(edited.status, 200, JSON.stringify(edited.json));
  assert.equal(notifRows(db).length, 0);
});
