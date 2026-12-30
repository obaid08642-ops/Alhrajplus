// S32a (U-081) free growth, gaps only: explicit trust filters
// (proven phone / reviewed-licence seller / >=1 confirmed deal),
// one-switch saved-search mute (PATCH alerts_enabled clears the
// legacy mute row; queued alerts re-qualify at drain), saved
// filters honoured at run + dispatch matcher. Hide/undo/manage,
// chat flag banner and phone-reveal warning already existed.
// Real SQLite + real migrations.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import {
  handleListingsRoute, dispatchSavedSearchAlerts,
} from '../src/listings-routes.ts';
import { handleEngagementRoute } from '../src/engagement-routes.ts';
import { drainS15AlertQueue } from '../src/s15-engagement.ts';
import { savedSearchMatches } from '../src/listings.mjs';
import { cleanSavedSearchFilters } from '../src/engagement.mjs';
import { normalizeArabic } from '../src/logic.mjs';
import { signSessionJwt, sha256Hex } from '../src/auth.mjs';

const KEY = 'test-signing-key-s32a-discovery-trust-0123456789';
const NOW = Date.now();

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
const envFor = (db) => ({
  DB: d1Shim(db), SESSION_SIGNING_KEY: KEY, DEFAULT_COUNTRY: 'EG',
});

function makeDb() {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  for (const file of readdirSync(new URL('../migrations/', import.meta.url))
    .filter((f) => f.endsWith('.sql')).sort()) {
    db.exec(readFileSync(new URL(`../migrations/${file}`, import.meta.url), 'utf8'));
  }
  const ins = (sql, ...v) => db.prepare(sql).run(...v);
  ins("INSERT OR IGNORE INTO countries VALUES ('EG','مصر','Egypt','EGP','+20',1,1,?,?)", NOW, NOW);
  ins('INSERT INTO categories (id,country_code,slug,name_ar,created_at,updated_at) VALUES (?,?,?,?,?,?)',
    'cat-eg-cars', 'EG', 'cars', 'عربيات', NOW, NOW);
  ins("INSERT INTO locations (id,country_code,parent_id,level,slug,name_ar,created_at,updated_at) VALUES (?,?,NULL,'adm1',?,?,?,?)",
    'region-EG', 'EG', 'region', 'المنطقة', NOW, NOW);
  ins("INSERT INTO locations (id,country_code,parent_id,level,slug,name_ar,created_at,updated_at) VALUES (?,?,?,'adm2',?,?,?,?)",
    'city-eg', 'EG', 'region-EG', 'capital', 'العاصمة', NOW, NOW);
  let phoneSeq = 0;
  const user = (id, extra = '', vals = []) => ins(
    `INSERT INTO users (id,country_code,display_name,email,phone_e164,role${extra},created_at,updated_at) VALUES (?,?,?,?,?,?${vals.map(() => ',?').join('')},?,?)`,
    id, 'EG', id, `${id}@eg.test`, `+2010000010${phoneSeq++}`, 'user', ...vals, NOW, NOW);
  user('u-buyer');
  user('u-phone', ',phone_verified_at,phone_proof_method', [NOW, 'sms_otp']);
  // Verified-at stamp without a proof method is NOT proven phone.
  user('u-phone-weak', ',phone_verified_at', [NOW]);
  user('u-licence', ',licence_verified_at', [NOW]);
  user('u-deals');
  user('u-pending');
  user('u-plain');
  return db;
}

function seed(db, id, seller) {
  db.prepare(
    'INSERT INTO listings (id,country_code,seller_id,category_id,city_id,slug,title,description,title_norm,desc_norm,' +
    'price_minor,currency_code,price_type,status,attrs_json,sort_at,published_at,expires_at,created_at,updated_at) ' +
    'VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
  ).run(id, 'EG', seller, 'cat-eg-cars', 'city-eg', `slug-${id}`,
    'سيارة للبيع', 'وصف كافٍ للإعلان هنا', normalizeArabic('سيارة للبيع'),
    normalizeArabic('وصف'), 100000, 'EGP', 'fixed', 'active',
    '{}', NOW, NOW, NOW + 86400000, NOW, NOW);
}

function deal(db, id, listing, seller, status) {
  db.prepare(
    'INSERT INTO deal_confirmations (id,country_code,listing_id,seller_id,buyer_id,initiator_id,final_price_minor,status,confirmed_at,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)',
  ).run(id, 'EG', listing, seller, 'u-buyer', seller, 100000, status,
    status === 'confirmed' ? NOW : null, NOW, NOW);
}

function seedAll(db) {
  seed(db, 'l-phone', 'u-phone');
  seed(db, 'l-phone-weak', 'u-phone-weak');
  seed(db, 'l-licence', 'u-licence');
  seed(db, 'l-deals', 'u-deals');
  seed(db, 'l-pending', 'u-pending');
  seed(db, 'l-plain', 'u-plain');
  seed(db, 'l-sold-deal', 'u-deals');
  deal(db, 'd-1', 'l-sold-deal', 'u-deals', 'confirmed');
  deal(db, 'd-2', 'l-pending', 'u-pending', 'pending');
}

async function token(db, sub) {
  const sid = crypto.randomUUID();
  const tok = await signSessionJwt(
    { sub, country: 'EG', role: 'user', sid }, KEY, { nowMs: NOW });
  db.prepare(
    'INSERT INTO sessions (id,user_id,token_hash,refresh_hash,created_at,last_used_at,expires_at) VALUES (?,?,?,?,?,?,?)',
  ).run(sid, sub, await sha256Hex(tok), await sha256Hex(tok + ':r'),
    NOW, NOW, NOW + 86_400_000);
  return tok;
}

async function call(db, handler, path, tok, method = 'GET', body) {
  const req = new Request(`https://api.invalid${path}`, {
    method,
    headers: {
      ...(tok ? { authorization: `Bearer ${tok}` } : {}),
      ...(body ? { 'content-type': 'application/json' } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const res = await handler(req, envFor(db), new URL(req.url));
  return { status: res.status, json: await res.json() };
}
const ids = (json) => (json.items || []).map((i) => i.id).sort();

test('browse explicit trust filters mean exactly what they say', async () => {
  const db = makeDb(); seedAll(db);
  const cases = [
    ['phone_verified_only=true', ['l-phone']],
    ['seller_verified_only=true', ['l-licence']],
    // Legacy verified_only stays the licence filter.
    ['verified_only=true', ['l-licence']],
    // Confirmed deal only: pending does not count; the deal's own
    // listing is still active in this fixture, so both u-deals rows.
    ['confirmed_deals_only=true', ['l-deals', 'l-sold-deal']],
    ['phone_verified_only=true&confirmed_deals_only=true', []],
    ['phone_verified_only=maybe', null],
    ['confirmed_deals_only=2', null],
  ];
  for (const [q, want] of cases) {
    const r = await call(db, handleListingsRoute,
      `/api/listings?country=EG&${q}`);
    if (want === null) assert.equal(r.status, 400, q);
    else {
      assert.equal(r.status, 200, q);
      assert.deepEqual(ids(r.json), want, q);
    }
  }
});

test('saved trust filters clean, run, and match at dispatch', async () => {
  const errors = [];
  const cleaned = cleanSavedSearchFilters({
    phone_verified_only: true, seller_verified_only: true,
    confirmed_deals_only: true,
  }, errors);
  assert.deepEqual(errors, []);
  assert.deepEqual(cleaned, {
    phone_verified_only: true, seller_verified_only: true,
    confirmed_deals_only: true,
  });
  const bad = [];
  cleanSavedSearchFilters({ confirmed_deals_only: 'yes' }, bad);
  assert.deepEqual(bad, ['confirmed_deals_only_invalid']);

  // Matcher fails closed on unobserved facts.
  const saved = { filters: { confirmed_deals_only: true } };
  assert.equal(savedSearchMatches(saved,
    { seller_confirmed_deals: 1 }), true);
  assert.equal(savedSearchMatches(saved,
    { seller_confirmed_deals: 0 }), false);
  assert.equal(savedSearchMatches(saved, {}), false);

  const db = makeDb(); seedAll(db);
  db.prepare(
    'INSERT INTO saved_searches (id,user_id,country_code,name,q,q_norm,signature,filters_json,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)',
  ).run('ss-deals', 'u-buyer', 'EG', 'deals', '', '', 'sig-deals',
    JSON.stringify({ confirmed_deals_only: true }), NOW, NOW);
  const tok = await token(db, 'u-buyer');
  const r = await call(db, handleEngagementRoute,
    '/api/search/saved/ss-deals/run?country_code=EG', tok);
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.deepEqual(ids(r.json), ['l-deals', 'l-sold-deal']);
});

test('PATCH mute is one switch: resume clears legacy mute, search kept', async () => {
  const db = makeDb(); seed(db, 'l-1', 'u-plain');
  db.prepare(
    'INSERT INTO saved_searches (id,user_id,country_code,name,q,q_norm,signature,alerts_enabled,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)',
  ).run('ss-1', 'u-buyer', 'EG', 'cars', '', '', 'sig-1', 0, NOW, NOW);
  db.prepare(
    'INSERT INTO notification_mutes (user_id,country_code,scope,target_id,created_at) VALUES (?,?,?,?,?)',
  ).run('u-buyer', 'EG', 'search', 'ss-1', NOW);
  const tok = await token(db, 'u-buyer');
  // Saved with alerts off + legacy mute: resume must truly resume.
  let r = await call(db, handleEngagementRoute,
    '/api/search/saved/ss-1?country_code=EG', tok, 'PATCH',
    { alerts_enabled: true, country_code: 'EG' });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.equal(r.json.alerts_enabled, true);
  assert.equal(r.json.muted, false);
  assert.equal(db.prepare(
    'SELECT COUNT(*) AS n FROM notification_mutes WHERE scope = ?',
  ).get('search').n, 0);
  // Mute again without deleting the search.
  r = await call(db, handleEngagementRoute,
    '/api/search/saved/ss-1?country_code=EG', tok, 'PATCH',
    { alerts_enabled: false, country_code: 'EG' });
  assert.equal(r.status, 200);
  assert.equal(r.json.muted, true);
  const row = db.prepare(
    'SELECT alerts_enabled FROM saved_searches WHERE id = ?').get('ss-1');
  assert.equal(row.alerts_enabled, 0);
  // Invalid + other user's search.
  r = await call(db, handleEngagementRoute,
    '/api/search/saved/ss-1?country_code=EG', tok, 'PATCH',
    { alerts_enabled: 'no' });
  assert.equal(r.status, 400);
  const other = await token(db, 'u-plain');
  r = await call(db, handleEngagementRoute,
    '/api/search/saved/ss-1?country_code=EG', other, 'PATCH',
    { alerts_enabled: true, country_code: 'EG' });
  assert.equal(r.status, 404);
});

test('muted saved search gets no dispatch and no queued alert', async () => {
  const db = makeDb(); seed(db, 'l-alert', 'u-plain');
  db.prepare(
    'INSERT INTO saved_searches (id,user_id,country_code,name,q,q_norm,signature,alerts_enabled,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)',
  ).run('ss-off', 'u-buyer', 'EG', 'cars', '', '', 'sig-off', 0, NOW, NOW);
  const counts = await dispatchSavedSearchAlerts(envFor(db), d1Shim(db), {
    id: 'l-alert', country_code: 'EG', seller_id: 'u-plain',
    category_id: 'cat-eg-cars', city_id: 'city-eg',
    title: 'سيارة للبيع', price_minor: 100000,
  });
  assert.equal(counts.sent, 0);
  // Queued while on, muted before drain: must not alert late.
  db.prepare(
    'INSERT INTO s15_alert_queue (id,country_code,kind,recipient_id,listing_id,ref_id,dedupe_key,deep_link,title,status,attempts,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)',
  ).run('q-1', 'EG', 'saved_search', 'u-buyer', 'l-alert', 'ss-off',
    'saved_search:ss-off:l-alert', '/listing/l-alert', 'x',
    'pending', 0, NOW);
  const drained = await drainS15AlertQueue(envFor(db), d1Shim(db), 'EG');
  assert.equal(drained.sent, 0);
  assert.equal(drained.skipped, 1);
  assert.equal(db.prepare(
    'SELECT COUNT(*) AS n FROM notifications').get().n, 0);
  assert.equal(db.prepare(
    'SELECT status FROM s15_alert_queue WHERE id = ?').get('q-1').status,
  'skipped');
});
