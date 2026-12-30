// Matrix 2026-12-25 watch-1927: car-document reminder sweep,
// saved-search custom_fields store/match, observed risk signals
// (migration 0039). Real SQLite + every real migration
// (0036/0037/0038/0039 staged) + D1 shim.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { handleRequest } from '../src/index.ts';
import { sweepCarDocumentReminders } from '../src/groupa-routes.ts';
import { dispatchSavedSearchAlerts } from '../src/listings-routes.ts';
import { savedSearchMatches } from '../src/listings.mjs';
import { normalizeArabic } from '../src/logic.mjs';
import { signSessionJwt, sha256Hex } from '../src/auth.mjs';

const KEY = 'test-signing-key-car-doc-custom-risk';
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

function makeDb(skip = []) {
  const db = new DatabaseSync(':memory:');
  currentDb = db;
  db.exec('PRAGMA foreign_keys = ON');
  const files = readdirSync(new URL('../migrations/', import.meta.url))
    .filter((f) => f.endsWith('.sql') &&
      !skip.some((s) => f.startsWith(s))).sort();
  for (const file of files) {
    db.exec(readFileSync(new URL(`../migrations/${file}`, import.meta.url), 'utf8'));
  }
  const now = Date.now();
  const ins = (sql, ...v) => db.prepare(sql).run(...v);
  ins("INSERT OR IGNORE INTO countries VALUES ('EG','مصر','Egypt','EGP','+20',1,1,?,?)", now, now);
  ins('INSERT INTO categories (id,country_code,parent_id,slug,name_ar,created_at,updated_at) VALUES (?,?,NULL,?,?,?,?)',
    'cat-eg-vehicles', 'EG', 'vehicles', 'مركبات', now, now);
  ins("INSERT INTO locations (id,country_code,parent_id,level,slug,name_ar,created_at,updated_at) VALUES (?,?,NULL,'adm1',?,?,?,?)",
    'region-eg', 'EG', 'region-eg', 'region-eg', now, now);
  ins("INSERT INTO locations (id,country_code,parent_id,level,slug,name_ar,created_at,updated_at) VALUES (?,?,?,'adm2',?,?,?,?)",
    'city-cairo', 'EG', 'region-eg', 'cairo', 'القاهرة', now, now);
  let seq = 0;
  for (const [id, role] of [
    ['admin-eg', 'admin'], ['u-eg', 'user'], ['u-eg2', 'user'],
    ['u-eg3', 'user'], ['u-eg4', 'user'], ['u-eg5', 'user'],
  ]) {
    ins('INSERT INTO users (id,country_code,display_name,phone_e164,role,created_at,updated_at) VALUES (?,?,?,?,?,?,?)',
      id, 'EG', id, `+2010000000${seq++}`, role, now, now);
  }
  return db;
}

function env(db) {
  return { DB: d1Shim(db), SESSION_SIGNING_KEY: KEY, DEFAULT_COUNTRY: 'EG' };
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

const DAY = 86_400_000;
const isoDay = (ms) => new Date(ms).toISOString().slice(0, 10);

function seedCar(db, id, user, documents) {
  const now = Date.now();
  db.prepare(
    'INSERT INTO user_cars (id,country_code,user_id,brand,model,year,documents_json,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?)',
  ).run(id, 'EG', user, 'Toyota', 'Corolla', 2020,
    JSON.stringify(documents), now, now);
}

test('car sweep: 30/7/expired thresholds once, renew re-arms, banned skipped', async () => {
  const db = makeDb();
  const now = Date.now();
  seedCar(db, 'car-30', 'u-eg', {
    registration: { expiry: isoDay(now + 20 * DAY) },
    inspection: { expiry: isoDay(now + 5 * DAY) },
    insurance: { expiry: isoDay(now - 3 * DAY) },
  });
  seedCar(db, 'car-far', 'u-eg2', {
    registration: { expiry: isoDay(now + 60 * DAY) },
    insurance: { expiry: isoDay(now - 60 * DAY) },
  });
  seedCar(db, 'car-banned', 'u-eg3', {
    registration: { expiry: isoDay(now + 2 * DAY) },
  });
  db.prepare("UPDATE users SET status = 'banned' WHERE id = 'u-eg3'").run();
  const first = await sweepCarDocumentReminders(env(db), d1Shim(db), now);
  assert.equal(first.sent, 3, JSON.stringify(first));
  const keys = db.prepare(
    "SELECT dedupe_key, kind, deep_link FROM notifications WHERE kind = 'car_document_expiry' ORDER BY dedupe_key",
  ).all();
  assert.deepEqual(keys.map((k) => k.dedupe_key), [
    `car_doc:car-30:inspection:${isoDay(now + 5 * DAY)}:7`,
    `car_doc:car-30:insurance:${isoDay(now - 3 * DAY)}:expired`,
    `car_doc:car-30:registration:${isoDay(now + 20 * DAY)}:30`,
  ]);
  assert.ok(keys.every((k) => k.deep_link === '/my-cars'));
  // Second sweep same day: stamp excludes every threshold.
  const second = await sweepCarDocumentReminders(env(db), d1Shim(db), now);
  assert.equal(second.sent, 0, JSON.stringify(second));
  assert.equal(second.duplicates, 0);
  // Renewing registration re-arms: new expiry inside 7-day window.
  const docs = JSON.parse(db.prepare(
    'SELECT documents_json d FROM user_cars WHERE id = ?',
  ).get('car-30').d);
  docs.registration.expiry = isoDay(now + 4 * DAY);
  db.prepare('UPDATE user_cars SET documents_json = ? WHERE id = ?')
    .run(JSON.stringify(docs), 'car-30');
  const third = await sweepCarDocumentReminders(env(db), d1Shim(db), now);
  assert.equal(third.sent, 1, JSON.stringify(third));
  // Stamp lost (race): dedupe_key still prevents a re-send.
  db.prepare(
    "UPDATE user_cars SET document_reminders_sent_json = '{}' WHERE id = 'car-30'",
  ).run();
  const fourth = await sweepCarDocumentReminders(env(db), d1Shim(db), now);
  assert.equal(fourth.sent, 0, JSON.stringify(fourth));
  assert.equal(fourth.duplicates, 3);
});

test('custom_fields: save/list/run/dispatch match; distinct signature; invalid 400', async () => {
  const db = makeDb();
  const tok2 = await token('u-eg2');
  const saved = await call(db, '/api/search/save', {
    method: 'POST', tok: tok2,
    body: {
      q: 'سيارة', category_id: 'cat-eg-vehicles',
      custom_fields: {
        year: { min: 2018, max: 2022 },
        fuel: ['petrol', 'hybrid'],
        transmission: 'automatic',
      },
    },
  });
  assert.equal(saved.status, 201, JSON.stringify(saved.json));
  assert.deepEqual(saved.json.custom_fields, {
    year: { min: 2018, max: 2022 },
    fuel: ['petrol', 'hybrid'],
    transmission: 'automatic',
  });
  // Same q/category without custom fields is a different search.
  const plain = await call(db, '/api/search/save', {
    method: 'POST', tok: tok2,
    body: { q: 'سيارة', category_id: 'cat-eg-vehicles' },
  });
  assert.equal(plain.status, 201, JSON.stringify(plain.json));
  assert.notEqual(plain.json.id, saved.json.id);
  assert.deepEqual(plain.json.custom_fields, {});
  const listed = await call(db, '/api/search/saved', { tok: tok2 });
  assert.equal(listed.json.items.length, 2);
  const bad = await call(db, '/api/search/save', {
    method: 'POST', tok: tok2,
    body: { q: 'دراجة', custom_fields: { 'Bad Key': 1 } },
  });
  assert.equal(bad.status, 400, JSON.stringify(bad.json));
  // Seed matching + non-matching active listings.
  const now = Date.now();
  const seed = (id, attrs) => db.prepare(
    'INSERT INTO listings (id,country_code,seller_id,category_id,city_id,slug,title,description,' +
    'title_norm,desc_norm,price_minor,currency_code,price_type,status,attrs_json,sort_at,' +
    'expires_at,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
  ).run(id, 'EG', 'u-eg', 'cat-eg-vehicles', 'city-cairo', id,
    'سيارة للبيع', 'وصف كافٍ', normalizeArabic('سيارة للبيع'),
    normalizeArabic('وصف كافٍ'), 5_000_000, 'EGP', 'fixed', 'active',
    JSON.stringify(attrs), now, now + 3_600_000, now, now);
  seed('l-match', { year: 2020, fuel: 'hybrid', transmission: 'automatic' });
  seed('l-nomatch', { year: 2015, fuel: 'hybrid', transmission: 'automatic' });
  const run = await call(db, `/api/search/saved/${saved.json.id}/run`,
    { tok: tok2 });
  assert.equal(run.status, 200, JSON.stringify(run.json));
  assert.deepEqual(run.json.items.map((i) => i.id), ['l-match']);
  // Dispatch: custom filter gates the alert (plain search still fires).
  const counts = await dispatchSavedSearchAlerts(env(db), d1Shim(db), {
    id: 'l-nomatch', country_code: 'EG', seller_id: 'u-eg',
    category_id: 'cat-eg-vehicles', city_id: 'city-cairo',
    title: 'سيارة للبيع', price_minor: 5_000_000,
  });
  assert.equal(counts.matched, 1, JSON.stringify(counts));
  const notes = db.prepare(
    "SELECT dedupe_key FROM notifications WHERE kind = 'saved_search'",
  ).all();
  assert.deepEqual(notes.map((n) => n.dedupe_key),
    [`saved_search:${plain.json.id}:l-nomatch`]);
});

test('custom_fields pre-0039: custom save 503, plain save still works', async () => {
  const db = makeDb(['0039']);
  const tok2 = await token('u-eg2');
  const custom = await call(db, '/api/search/save', {
    method: 'POST', tok: tok2,
    body: { q: 'سيارة', custom_fields: { year: { min: 2018 } } },
  });
  assert.equal(custom.status, 503, JSON.stringify(custom.json));
  assert.equal(custom.json.code, 'custom_fields_unavailable');
  const plain = await call(db, '/api/search/save', {
    method: 'POST', tok: tok2, body: { q: 'سيارة' },
  });
  assert.equal(plain.status, 201, JSON.stringify(plain.json));
  assert.deepEqual(plain.json.custom_fields, {});
  // Car sweep pre-0039 sends nothing and reports zeros.
  seedCar(db, 'car-pre', 'u-eg', {
    registration: { expiry: isoDay(Date.now() + 2 * DAY) },
  });
  const swept = await sweepCarDocumentReminders(env(db), d1Shim(db));
  assert.deepEqual(swept,
    { cars: 0, sent: 0, duplicates: 0, skipped: 0 });
});

test('risk signals: contact/repeated/price_ratio observed, admin-only, scored', async () => {
  const db = makeDb();
  const now = Date.now();
  // 9 comparables from 3 sellers at 100,000 EGP for the snapshot.
  const sellers = ['u-eg2', 'u-eg3', 'u-eg4'];
  for (let i = 0; i < 9; i += 1) {
    db.prepare(
      'INSERT INTO listings (id,country_code,seller_id,category_id,city_id,slug,title,description,' +
      'title_norm,desc_norm,price_minor,currency_code,price_type,status,sort_at,' +
      'expires_at,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
    ).run(`cmp-${i}`, 'EG', sellers[i % 3], 'cat-eg-vehicles',
      'city-cairo', `cmp-${i}`, 'سيارة مقارنة', 'وصف',
      normalizeArabic('سيارة مقارنة'), normalizeArabic('وصف'),
      10_000_000, 'EGP', 'fixed', 'active', now, now + 3_600_000,
      now, now);
  }
  // Two own active listings with the same normalized title.
  for (const id of ['own-1', 'own-2']) {
    db.prepare(
      'INSERT INTO listings (id,country_code,seller_id,category_id,city_id,slug,title,description,' +
      'title_norm,desc_norm,price_minor,currency_code,price_type,status,sort_at,' +
      'expires_at,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
    ).run(id, 'EG', 'u-eg', 'cat-eg-vehicles', 'city-cairo', id,
      'هاتف للبيع', 'وصف', normalizeArabic('هاتف للبيع'),
      normalizeArabic('وصف'), 500_000, 'EGP', 'fixed', 'active',
      now, now + 3_600_000, now, now);
  }
  const tok = await token('u-eg');
  const created = await call(db, '/api/listings', {
    method: 'POST', tok,
    body: {
      title: 'هاتف  للبيع', description: 'للتواصل واتساب 01001234567',
      category_id: 'cat-eg-vehicles', city_id: 'city-cairo',
      price_minor: 5_000_000, price_type: 'fixed', attrs: {},
    },
  });
  assert.equal(created.status, 201, JSON.stringify(created.json));
  assert.ok(!('risk_signals' in created.json));
  const stored = JSON.parse(db.prepare(
    'SELECT risk_signals_json s FROM listings WHERE id = ?',
  ).get(created.json.id).s);
  assert.equal(stored.contact_in_description, true);
  assert.equal(stored.repeated_identical_count, 2);
  assert.equal(stored.price_ratio, 0.5);
  // 1942: category slug 'vehicles' is not high-value and needs
  // no defect disclosure -- both signals observed false.
  assert.equal(stored.new_account_high_value, false);
  assert.equal(stored.missing_defect_disclosure, false);
  assert.equal(stored.duplicate_photo_other_seller, false);
  assert.equal(stored.reused_photo_within_listing, false);
  assert.equal(stored.same_seller_photo_reuse, false);
  // S08-A: deterministic content scan rides the signals JSON.
  assert.deepEqual(stored.content_flags, ['offsite_contact']);
  assert.equal(typeof stored.content_checked, 'boolean');
  assert.deepEqual(Object.keys(stored).sort(), [
    'contact_in_description', 'content_checked', 'content_flags',
    'duplicate_photo_other_seller',
    'missing_defect_disclosure', 'new_account_high_value',
    'price_ratio', 'repeated_identical_count',
    'reused_photo_within_listing', 'same_seller_photo_reuse',
  ]);
  const admin = await token('admin-eg', 'admin');
  const list = await call(db, '/api/admin/listings/lifecycle', { tok: admin });
  assert.equal(list.status, 200, JSON.stringify(list.json));
  const item = list.json.items.find((i) => i.id === created.json.id);
  assert.ok(item, 'created listing in admin list');
  assert.equal(item.risk_signals.contact_in_description, true);
  assert.equal(item.risk_signals.repeated_identical_count, 2);
  // Photo gate observed (0043), so the score derives admin-side:
  // price_far_below_market + contact + repeated = 70/high.
  assert.equal(item.risk_score, 70);
  assert.equal(item.risk_level, 'high');
  assert.deepEqual(item.risk_reasons, [
    { code: 'price_far_below_market' },
    { code: 'contact_in_description' },
    { code: 'repeated_identical_listings' },
  ]);
  const seeded = list.json.items.find((i) => i.id === 'own-1');
  assert.equal(seeded.risk_signals, null);
});

test('savedSearchMatches custom: date range, any-of, normalized scalar', () => {
  const saved = {
    custom_fields: {
      event_date: { min: '2026-12-01', max: '2026-12-31' },
      color: ['أحمر', 'أزرق'],
      year: '2020',
    },
  };
  assert.equal(savedSearchMatches(saved, {
    attrs: { event_date: '2026-12-31', color: 'ازرق', year: 2020 },
  }), true);
  assert.equal(savedSearchMatches(saved, {
    attrs: { event_date: '2027-01-01', color: 'أزرق', year: 2020 },
  }), false);
  assert.equal(savedSearchMatches(saved, { attrs: {} }), false);
  assert.equal(savedSearchMatches(
    { custom_fields: { year: { min: 'x' } } },
    { attrs: { year: 2020 } }), false);
});
