// Listing expiry seller notifications + inbox client contract.
// Regression: listings expired silently after 24h (no warn/expired
// notification was ever emitted), and GET /api/notifications returned
// kind/title_key/body_key while web+mobile render type/title/body —
// every inbox row showed blank. Real SQLite, all real migrations.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import {
  handlePhase6Route, notifyUser, sweepListingExpiryNotifications,
  renderNotificationText, BUILTIN_TEMPLATES, LOCALES,
} from '../src/phase6-notifications.ts';
import { normalizeArabic } from '../src/logic.mjs';
import { signSessionJwt, sha256Hex } from '../src/auth.mjs';

const KEY = 'test-signing-key-expiry-notifications';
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
    .filter((f) => f.endsWith('.sql')).sort();
  for (const file of files) {
    db.exec(readFileSync(new URL(`../migrations/${file}`, import.meta.url), 'utf8'));
  }
  const now = Date.now();
  const ins = (sql, ...v) => db.prepare(sql).run(...v);
  ins("INSERT OR IGNORE INTO countries VALUES ('EG','مصر','Egypt','EGP','+20',1,1,?,?)", now, now);
  ins("INSERT OR IGNORE INTO countries VALUES ('SA','السعودية','Saudi Arabia','SAR','+966',1,0,?,?)", now, now);
  for (const cc of ['EG', 'SA']) {
    ins('INSERT INTO categories (id,country_code,slug,name_ar,created_at,updated_at) VALUES (?,?,?,?,?,?)',
      `cat-${cc.toLowerCase()}`, cc, 'vehicles', 'مركبات', now, now);
    ins("INSERT INTO locations (id,country_code,parent_id,level,slug,name_ar,created_at,updated_at) VALUES (?,?,NULL,'adm1',?,?,?,?)",
      `region-${cc}`, cc, 'region', 'المنطقة', now, now);
    ins("INSERT INTO locations (id,country_code,parent_id,level,slug,name_ar,created_at,updated_at) VALUES (?,?,?,'adm2',?,?,?,?)",
      `city-${cc.toLowerCase()}`, cc, `region-${cc}`, 'capital', 'العاصمة', now, now);
  }
  let seq = 0;
  for (const [id, cc] of [['u-eg', 'EG'], ['u-sa', 'SA']]) {
    ins('INSERT INTO users (id,country_code,display_name,email,phone_e164,role,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)',
      id, cc, id, `${id}@test`, `+2010000001${seq++}`, 'user', now, now);
  }
  return db;
}

function seedListing(db, over = {}) {
  const now = Date.now();
  const row = {
    id: 'l-1', country_code: 'EG', seller_id: 'u-eg', status: 'active',
    expires_at: now + 3_600_000, title: 'سيارة للبيع', ...over,
  };
  const cc = row.country_code.toLowerCase();
  db.prepare(
    'INSERT INTO listings (id,country_code,seller_id,category_id,city_id,slug,title,description,title_norm,desc_norm,' +
    'price_minor,currency_code,status,sort_at,published_at,expires_at,created_at,updated_at) ' +
    'VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
  ).run(row.id, row.country_code, row.seller_id, `cat-${cc}`, `city-${cc}`, row.id,
    row.title, 'وصف كافٍ للإعلان هنا', normalizeArabic(row.title), normalizeArabic('وصف'),
    100000, row.country_code === 'EG' ? 'EGP' : 'SAR', row.status, now, now,
    row.expires_at, now, now);
  return row;
}

const envWith = (db) => ({ DB: d1Shim(db), SESSION_SIGNING_KEY: KEY, DEFAULT_COUNTRY: 'EG' });

async function token(sub, country) {
  const sid = crypto.randomUUID();
  const now = Date.now();
  const tok = await signSessionJwt({ sub, country, role: 'user', sid }, KEY, { nowMs: now });
  currentDb.prepare(
    'INSERT INTO sessions (id,user_id,token_hash,refresh_hash,created_at,last_used_at,expires_at) VALUES (?,?,?,?,?,?,?)',
  ).run(sid, sub, await sha256Hex(tok), await sha256Hex(tok + ':r'), now, now, now + 86_400_000);
  return tok;
}

test('templates: expiry kinds exist in all 6 locales and render params', () => {
  for (const kind of ['listing_expiring', 'listing_expired',
    'car_document_expiring', 'car_document_expired']) {
    for (const loc of LOCALES) {
      assert.ok(BUILTIN_TEMPLATES[kind][loc][0].length > 0, `${kind}/${loc} title`);
      assert.ok(BUILTIN_TEMPLATES[kind][loc][1].length > 0, `${kind}/${loc} body`);
    }
  }
  const ar = renderNotificationText('listing_expired',
    'notifications.listing_expired.title', { title: 'سيارة' }, 'ar');
  assert.match(ar.body, /سيارة/);
  assert.doesNotMatch(ar.body, /\{title\}/);
  const en = renderNotificationText('listing_expiring', undefined,
    { title: 'Car' }, 'en');
  assert.match(en.title, /expire/);
  // car_document_expiry kind resolves via its title_key template.
  const car = renderNotificationText('car_document_expiry',
    'notifications.car_document_expiring.title',
    { car: 'Kia', document: 'licence', days: 3 }, 'en');
  assert.match(car.body, /Kia/);
  // Unknown kind/locale never renders blank or a raw token.
  const generic = renderNotificationText('some_future_kind', undefined, {}, 'xx');
  assert.ok(generic.title.length > 0);
  assert.doesNotMatch(generic.title, /some_future_kind/);
});

test('sweep: warns before expiry, notifies after, dedupes per cycle', async () => {
  const db = makeDb();
  const env = envWith(db);
  const now = Date.now();
  seedListing(db, { id: 'l-soon', expires_at: now + 2 * 3_600_000 });
  seedListing(db, { id: 'l-later', expires_at: now + 20 * 3_600_000 });
  seedListing(db, { id: 'l-gone', status: 'expired', expires_at: now - 3_600_000 });
  seedListing(db, { id: 'l-ancient', status: 'expired', expires_at: now - 30 * 86_400_000 });
  seedListing(db, { id: 'l-paused', status: 'paused', expires_at: now + 3_600_000 });
  seedListing(db, { id: 'l-sa', country_code: 'SA', seller_id: 'u-sa', expires_at: now + 3_600_000 });

  const first = await sweepListingExpiryNotifications(env, d1Shim(db), now);
  assert.equal(first.expiring_sent, 2); // l-soon (EG) + l-sa (SA)
  assert.equal(first.expired_sent, 1); // l-gone only, not ancient/paused/later

  const rows = db.prepare(
    'SELECT user_id, country_code, kind, deep_link, dedupe_key, params_json FROM notifications ORDER BY dedupe_key',
  ).all().map((r) => ({ ...r }));
  assert.equal(rows.length, 3);
  assert.ok(rows.every((r) => r.deep_link === '/my-listings'));
  assert.ok(rows.some((r) => r.kind === 'listing_expired' && r.user_id === 'u-eg'));
  assert.ok(rows.some((r) => r.kind === 'listing_expiring' && r.user_id === 'u-sa' && r.country_code === 'SA'));
  assert.match(rows.find((r) => r.kind === 'listing_expired').params_json, /l-gone/);

  // Hourly rerun: nothing new, no duplicates inserted.
  const second = await sweepListingExpiryNotifications(env, d1Shim(db), now + 3_600_000);
  assert.equal(second.expiring_sent, 0);
  assert.equal(second.expired_sent, 0);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM notifications').get().n, 3);

  // Renewal starts a new cycle: new expires_at warns again.
  db.prepare("UPDATE listings SET expires_at = ? WHERE id = 'l-soon'")
    .run(now + 25 * 3_600_000);
  const third = await sweepListingExpiryNotifications(env, d1Shim(db), now + 23 * 3_600_000);
  assert.equal(third.expiring_sent, 1);
});

test('inbox contract: list returns type/title/body/data/url for clients', async () => {
  const db = makeDb();
  const env = envWith(db);
  await notifyUser(env, d1Shim(db), {
    userId: 'u-eg', country: 'EG', kind: 'listing_expired',
    category: 'transactional', params: { listing_id: 'l-9', title: 'سيارة للبيع' },
    deepLink: '/my-listings', dedupeKey: 'listing_expired:l-9:1',
  });
  await notifyUser(env, d1Shim(db), {
    userId: 'u-eg', country: 'EG', kind: 'chat_message', category: 'chat',
    params: { conversation_id: 'c1' }, dedupeKey: 'm1',
  });
  const tok = await token('u-eg', 'EG');
  const req = new Request('https://api.invalid/api/notifications', {
    headers: { authorization: `Bearer ${tok}` },
  });
  const res = await handlePhase6Route(req, env, new URL(req.url));
  assert.equal(res.status, 200);
  const json = await res.json();
  assert.equal(json.count, 2);
  const expired = json.items.find((i) => i.kind === 'listing_expired');
  assert.equal(expired.type, 'listing_expired');
  assert.ok(expired.title.length > 0);
  assert.match(expired.body, /سيارة للبيع/);
  assert.equal(expired.url, '/my-listings');
  assert.equal(expired.data.listing_id, 'l-9');
  assert.equal(expired.data.deep_link, '/my-listings');
  // Legacy fields stay for existing consumers.
  assert.equal(expired.title_key, 'notifications.listing_expired.title');
  const chat = json.items.find((i) => i.kind === 'chat_message');
  assert.equal(chat.type, 'new_message'); // client KNOWN_TYPES name
  assert.ok(chat.title.length > 0 && chat.body.length > 0);
});
