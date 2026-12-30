// S14 smart Arabic search + saved search + target price alert.
// Real SQLite + every real migration (incl. 0059) + real route
// handlers. Pins: parent category includes children, subcategory
// never zeroes, meta index (category/city/attrs/synonyms, sensitive
// attrs excluded), fuzzy/did-you-mean country-fenced + cursor,
// relevance before earned featuring with transparent badge, saved
// search full filters from web + mobile payloads, country synonyms
// in saved matching/dispatch, one-shot target price alert on manual
// and scheduled drops.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { handleRequest } from '../src/index.ts';
import { handleListingsRoute, dispatchSavedSearchAlerts }
  from '../src/listings-routes.ts';
import { notifyUser } from '../src/phase6-notifications.ts';
import { runPriceDropSweep, notifyPriceDrop }
  from '../src/price-drop-sweep.mjs';
import { normalizeArabic } from '../src/logic.mjs';
import { signSessionJwt, sha256Hex } from '../src/auth.mjs';
import { fuzzyCandidates } from '../src/search-expand.mjs';
import { validateSavedSearchInput } from '../src/engagement.mjs';
import { savedSearchMatches } from '../src/listings.mjs';

const KEY = 'test-signing-key-s14-arabic-search';
const NOW = Date.now();
const DAY = 86_400_000;
let currentDb = null;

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
      for (const s of stmts) out.push(await s.run());
      return out;
    },
  };
}
const envFor = (db) => ({
  DB: d1Shim(db), SESSION_SIGNING_KEY: KEY, DEFAULT_COUNTRY: 'EG',
});

async function mint(sub, country) {
  const sid = crypto.randomUUID();
  const tok = await signSessionJwt(
    { sub, country, role: 'user', sid }, KEY, { nowMs: NOW });
  currentDb.prepare(
    'INSERT INTO sessions (id,user_id,token_hash,refresh_hash,' +
    'created_at,last_used_at,expires_at) VALUES (?,?,?,?,?,?,?)',
  ).run(sid, sub, await sha256Hex(tok),
    await sha256Hex(tok + ':refresh'), NOW, NOW, NOW + DAY);
  return { authorization: `Bearer ${tok}` };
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
  const ins = (sql, ...v) => db.prepare(sql).run(...v);
  ins("INSERT OR IGNORE INTO countries VALUES ('EG','مصر','Egypt','EGP','+20',1,1,?,?)", NOW, NOW);
  ins("INSERT OR IGNORE INTO countries VALUES ('SA','السعودية','Saudi','SAR','+966',1,1,?,?)", NOW, NOW);
  for (const cc of ['EG', 'SA']) {
    const p = cc.toLowerCase();
    ins('INSERT INTO categories (id,country_code,slug,name_ar,created_at,updated_at) VALUES (?,?,?,?,?,?)',
      `cat-${p}-cars`, cc, 'cars', 'عربيات', NOW, NOW);
    ins('INSERT INTO categories (id,country_code,parent_id,slug,name_ar,created_at,updated_at) VALUES (?,?,?,?,?,?,?)',
      `cat-${p}-suv`, cc, `cat-${p}-cars`, 'suv', 'دفع رباعي', NOW, NOW);
    ins('INSERT INTO categories (id,country_code,slug,name_ar,created_at,updated_at) VALUES (?,?,?,?,?,?)',
      `cat-${p}-phones`, cc, 'phones', 'موبايلات', NOW, NOW);
    ins("INSERT INTO locations (id,country_code,parent_id,level,slug,name_ar,created_at,updated_at) VALUES (?,?,NULL,'adm1',?,?,?,?)",
      `region-${p}`, cc, 'region', 'المنطقة', NOW, NOW);
    ins("INSERT INTO locations (id,country_code,parent_id,level,slug,name_ar,created_at,updated_at) VALUES (?,?,?,'adm2',?,?,?,?)",
      `city-${p}`, cc, `region-${p}`, 'capital', 'العاصمة', NOW, NOW);
  }
  let seq = 0;
  for (const [id, cc] of [
    ['u-seller', 'EG'], ['u-buyer', 'EG'], ['u-fan', 'EG'],
    ['u-sa-seller', 'SA'], ['u-sa-buyer', 'SA'],
  ]) {
    ins('INSERT INTO users (id,country_code,display_name,email,phone_e164,role,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)',
      id, cc, id, `${id}@test`, `+201000000${seq += 1}`, 'user', NOW, NOW);
  }
  return db;
}

function seed(db, id, opts = {}) {
  const o = {
    cc: 'EG', seller: 'u-seller', category: 'cat-eg-suv',
    city: 'city-eg', title: 'إعلان مميز للبيع',
    desc: 'وصف كافٍ وواضح للإعلان هنا', price: 100000,
    attrs: {}, sortAt: NOW, boost: false, ...opts,
  };
  db.prepare(
    'INSERT INTO listings (id,country_code,seller_id,category_id,city_id,' +
    'region_id,slug,title,description,title_norm,desc_norm,price_minor,' +
    'currency_code,price_type,status,attrs_json,sort_at,published_at,' +
    'expires_at,created_at,updated_at,boost_kind,boosted_until,' +
    'boost_strength) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
  ).run(id, o.cc, o.seller, o.category, o.city,
    `region-${o.cc.toLowerCase()}`, `slug-${id}`, o.title, o.desc,
    normalizeArabic(o.title), normalizeArabic(o.desc), o.price,
    o.cc === 'EG' ? 'EGP' : 'SAR', 'fixed', 'active',
    JSON.stringify(o.attrs), o.sortAt, o.sortAt, NOW + DAY, NOW, NOW,
    o.boost ? 'feature' : null, o.boost ? NOW + DAY : null,
    o.boost ? 5 : 0);
}

async function browse(db, path) {
  const req = new Request(`https://api.invalid${path}`);
  const res = await handleListingsRoute(req, envFor(db), new URL(req.url));
  return { status: res.status, json: await res.json() };
}
const ids = (json) => json.items.map((i) => i.id).sort();
async function call(db, path, { method = 'GET', headers = {}, body } = {}) {
  const req = new Request(`https://api.invalid${path}`, {
    method,
    headers: { 'content-type': 'application/json', ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const res = await handleRequest(req, envFor(db));
  return { status: res.status, json: await res.json().catch(() => ({})) };
}
const notifCount = (db, user, kind) => db.prepare(
  'SELECT COUNT(*) AS n FROM notifications WHERE user_id=? AND kind=?',
).get(user, kind).n;

test('0059: columns, vocab, country-isolated dialect seeds', () => {
  const db = makeDb();
  const cols = (t) => db.prepare(`PRAGMA table_info(${t})`).all()
    .map((r) => r.name);
  assert.ok(cols('saved_searches').includes('filters_json'));
  assert.ok(cols('price_alerts').includes('triggered_at'));
  assert.ok(cols('watches').includes('triggered_at'));
  const ftsCols = db.prepare(
    "SELECT sql FROM sqlite_master WHERE name='listings_fts'").get().sql;
  assert.match(ftsCols, /meta_norm/);
  const seedRows = db.prepare(
    "SELECT country_code, COUNT(*) AS n FROM search_synonyms " +
    "WHERE source='s14_dialect_seed' GROUP BY country_code").all();
  assert.ok(seedRows.length >= 7);
  for (const r of seedRows) assert.ok(r.n >= 100, r.country_code);
  // EG dialect never seeds Gulf rows and vice versa.
  const egOnly = db.prepare(
    "SELECT COUNT(*) AS n FROM search_synonyms WHERE source='s14_dialect_seed' " +
    "AND country_code='SA' AND term_norm='عربيه'").get().n;
  const saOnly = db.prepare(
    "SELECT COUNT(*) AS n FROM search_synonyms WHERE source='s14_dialect_seed' " +
    "AND country_code='EG' AND term_norm='موتر'").get().n;
  assert.equal(egOnly, 0);
  assert.equal(saOnly, 0);
});

test('parent category includes children; subcategory never zeroes', async () => {
  const db = makeDb();
  seed(db, 'l-suv');
  seed(db, 'l-car', { category: 'cat-eg-cars' });
  seed(db, 'l-phone', { category: 'cat-eg-phones' });
  let r = await browse(db, '/api/listings?country=EG&category=cars');
  assert.deepEqual(ids(r.json), ['l-car', 'l-suv']);
  r = await browse(db, '/api/listings?country=EG&category=cars&subcategory=suv');
  assert.deepEqual(ids(r.json), ['l-suv']);
  r = await browse(db, '/api/listings?country=EG&subcategory=suv');
  assert.deepEqual(ids(r.json), ['l-suv']);
  // Subcategory outside the chosen parent: honest empty.
  r = await browse(db, '/api/listings?country=EG&category=phones&subcategory=suv');
  assert.deepEqual(r.json.items, []);
  r = await browse(db, '/api/listings?country=EG&category=nope');
  assert.equal(r.json.total, 0);
  // SA tree never leaks into EG.
  seed(db, 'l-sa', { cc: 'SA', seller: 'u-sa-seller', category: 'cat-sa-suv', city: 'city-sa' });
  r = await browse(db, '/api/listings?country=EG&category=cars');
  assert.deepEqual(ids(r.json), ['l-car', 'l-suv']);
});

test('meta index: category/city/attrs/synonym find neutral titles; sensitive attrs excluded', async () => {
  const db = makeDb();
  seed(db, 'l-meta', {
    attrs: { fuel: 'بنزين', phone: 'zxphone123', vin: 'zxvin456' },
  });
  for (const q of ['دفع', 'العاصمة', 'بنزين', 'عربيات']) {
    const r = await browse(db,
      `/api/listings?country=EG&q=${encodeURIComponent(q)}`);
    assert.deepEqual(ids(r.json), ['l-meta'], q);
  }
  for (const q of ['zxphone123', 'zxvin456']) {
    const r = await browse(db,
      `/api/listings?country=EG&q=${encodeURIComponent(q)}`);
    assert.deepEqual(r.json.items, [], q);
    assert.equal(r.json.fuzzy, false, q);
  }
  // Category rename refreshes meta via trigger.
  seed(db, 'l-phone', { category: 'cat-eg-phones' });
  db.prepare("UPDATE categories SET name_ar='هواتف ذكية' WHERE id='cat-eg-phones'").run();
  const r = await browse(db,
    `/api/listings?country=EG&q=${encodeURIComponent('هواتف')}`);
  assert.deepEqual(ids(r.json), ['l-phone']);
});

test('fuzzy: did-you-mean, cursor pages corrected set, no cross-country suggestion', async () => {
  const db = makeDb();
  seed(db, 'l-car1', { title: 'سيارة للبيع', sortAt: NOW });
  seed(db, 'l-car2', { title: 'سيارة أخرى', sortAt: NOW - 1000 });
  seed(db, 'l-car3', { title: 'سيارة ثالثة', sortAt: NOW - 2000 });
  const typo = encodeURIComponent('سيايرة');
  let r = await browse(db, `/api/listings?country=EG&q=${typo}&limit=1`);
  assert.equal(r.json.fuzzy, true);
  assert.ok(r.json.did_you_mean, 'did_you_mean present');
  assert.equal(r.json.items.length, 1);
  assert.ok(r.json.next_cursor);
  const page2 = await browse(db,
    `/api/listings?country=EG&q=${typo}&limit=1&cursor=${encodeURIComponent(r.json.next_cursor)}`);
  assert.equal(page2.status, 200);
  assert.equal(page2.json.items.length, 1);
  assert.notEqual(page2.json.items[0].id, r.json.items[0].id);
  // Term existing only in SA is never suggested in EG.
  seed(db, 'l-sa-merc', {
    cc: 'SA', seller: 'u-sa-seller', category: 'cat-sa-cars',
    city: 'city-sa', title: 'مرسيدس للبيع',
  });
  r = await browse(db,
    `/api/listings?country=EG&q=${encodeURIComponent('مرسيديس')}`);
  assert.deepEqual(r.json.items, []);
  assert.equal(r.json.fuzzy, false);
  assert.equal(r.json.did_you_mean, null);
  // Pure candidate ranking.
  assert.equal(
    fuzzyCandidates('ايفوم', [{ term: 'ايفون', doc: 3 }])[0].term, 'ايفون');
  assert.deepEqual(fuzzyCandidates('ab', [{ term: 'abc', doc: 9 }]), []);
});

test('relevance before earned featuring; badge stays transparent', async () => {
  const db = makeDb();
  seed(db, 'l-exact', {
    category: 'cat-eg-phones', title: 'ايفون ايفون ايفون',
    desc: 'ايفون بحالة ممتازة',
  });
  seed(db, 'l-boosted', {
    category: 'cat-eg-phones', title: 'هاتف مستعمل',
    desc: `وصف طويل جدا عن الهاتف والحالة والبطارية والشاشة والكاميرا والذاكرة والمعالج والشاحن والعلبة ايفون ${'كلام '.repeat(40)}`,
    boost: true,
  });
  const r = await browse(db,
    `/api/listings?country=EG&q=${encodeURIComponent('ايفون')}`);
  assert.equal(r.json.items[0].id, 'l-exact');
  const boosted = r.json.items.find((i) => i.id === 'l-boosted');
  assert.ok(boosted, 'boosted still present');
  assert.equal(boosted.is_boosted, true);
  assert.ok(boosted.boost_badge, 'transparent badge');
});

test('saved search: web payload keeps every filter; list + run honor them', async () => {
  const db = makeDb();
  seed(db, 'l-match', { price: 50000 });
  seed(db, 'l-pricey', { price: 900000 });
  seed(db, 'l-phone', { category: 'cat-eg-phones', price: 50000 });
  const h = await mint('u-buyer', 'EG');
  const saved = await call(db, '/api/search/save', {
    method: 'POST', headers: h,
    body: {
      q: '', category: 'cars', subcategory: 'suv', city_id: 'city-eg',
      region_id: 'region-eg', location_id: 'city-eg',
      min_price: 100, max_price: 1000, seller_type: 'individual',
      verified_only: false, has_real_price: true, photo_only: false,
      has_video: false, sort: 'price_asc', custom_fields: {},
    },
  });
  assert.equal(saved.status, 201, JSON.stringify(saved.json));
  assert.equal(saved.json.category, 'عربيات');
  assert.equal(saved.json.subcategory, 'دفع رباعي');
  assert.equal(saved.json.min_price, 100);
  assert.equal(saved.json.max_price, 1000);
  assert.equal(saved.json.filters.sort, 'price_asc');
  const list = await call(db, '/api/search/saved', { headers: h });
  assert.equal(list.json.items.length, 1);
  assert.equal(list.json.items[0].subcategory, 'دفع رباعي');
  const run = await call(db,
    `/api/search/saved/${saved.json.id}/run`, { headers: h });
  assert.equal(run.status, 200, JSON.stringify(run.json));
  assert.deepEqual(run.json.items.map((i) => i.id), ['l-match']);
  assert.equal(run.json.total, 1);
});

test('saved search: mobile payload + legacy names convert, unknown slug rejects', async () => {
  const db = makeDb();
  seed(db, 'l-m', { price: 50000 });
  const h = await mint('u-buyer', 'EG');
  const saved = await call(db, '/api/search/save', {
    method: 'POST', headers: h,
    body: {
      q: 'إعلان', category: 'cars', subcategory: 'suv',
      country_code: 'EG', region_id: 'region-eg', city_id: 'city-eg',
      district_id: null, location_id: 'city-eg', city: 'العاصمة',
      min_price: 100, max_price: 1000, seller_type: 'individual',
      verified_only: false, min_trust: null, has_real_price: true,
      photo_only: false, has_video: false, min_rating: null,
      sort: 'newest', custom_fields: {},
    },
  });
  assert.equal(saved.status, 201, JSON.stringify(saved.json));
  assert.equal(saved.json.filters.subcategory_id, 'cat-eg-suv');
  const bad = await call(db, '/api/search/save', {
    method: 'POST', headers: h,
    body: { q: 'x', category: 'no-such-cat' },
  });
  assert.ok(bad.status >= 400, `unknown slug rejected: ${bad.status}`);
  // Malformed known filter never saves partially.
  const malformed = validateSavedSearchInput(
    { q: 'بحث', filters: { seller_type: 'alien' } });
  assert.equal(malformed.ok, false);
  const conflict = validateSavedSearchInput(
    { q: 'بحث', sort: 'price_asc', filters: { sort: 'oldest' } });
  assert.equal(conflict.ok, false, JSON.stringify(conflict));
});

test('saved matching: country synonyms + parent category + filters', () => {
  const listing = {
    id: 'l-bike', country_code: 'EG', seller_id: 'u-seller',
    category_id: 'cat-eg-bikes', category_ids: ['cat-eg-bikes', 'cat-eg-vehicles'],
    city_id: 'city-eg', price_minor: 50000, price_type: 'fixed',
    title: 'دراجة هوائية', search_text: normalizeArabic('دراجة هوائية للبيع'),
    has_photo: true, has_video: false,
  };
  assert.equal(savedSearchMatches(
    { q: 'سياكل', category_id: 'cat-eg-vehicles' }, listing,
    { country: 'EG' }), true);
  assert.equal(savedSearchMatches(
    { q: 'سياكل', filters: { photo_only: true } }, listing,
    { country: 'EG' }), true);
  assert.equal(savedSearchMatches(
    { q: 'سياكل', filters: { has_video: true } }, listing,
    { country: 'EG' }), false);
  assert.equal(savedSearchMatches(
    { q: 'موتر' }, { ...listing, search_text: normalizeArabic('سيارة') },
    { country: 'EG' }), false);
});

test('dispatch: synonym saved search alerts once on publish', async () => {
  const db = makeDb();
  const h = await mint('u-buyer', 'EG');
  const saved = await call(db, '/api/search/save', {
    method: 'POST', headers: h, body: { q: 'سياكل' },
  });
  assert.equal(saved.status, 201, JSON.stringify(saved.json));
  seed(db, 'l-bike', { title: 'دراجة هوائية للبيع' });
  const listing = {
    id: 'l-bike', country_code: 'EG', seller_id: 'u-seller',
    category_id: 'cat-eg-suv', city_id: 'city-eg',
    title: 'دراجة هوائية للبيع', price_minor: 100000,
  };
  const first = await dispatchSavedSearchAlerts(envFor(db), db && d1Shim(db), listing);
  assert.ok(first.sent >= 1, JSON.stringify(first));
  const afterFirst = notifCount(db, 'u-buyer', 'saved_search');
  assert.ok(afterFirst >= 1);
  await dispatchSavedSearchAlerts(envFor(db), d1Shim(db), listing);
  assert.equal(notifCount(db, 'u-buyer', 'saved_search'), afterFirst);
});

test('target price alert: scheduled drop fires once, second drop silent', async () => {
  const db = makeDb();
  seed(db, 'l-p', { price: 100000 });
  const h = await mint('u-buyer', 'EG');
  const created = await call(db, '/api/price-alerts/l-p', {
    method: 'POST', headers: h, body: { target_price: 950 },
  });
  assert.equal(created.json.stored, true, JSON.stringify(created.json));
  db.prepare(
    'INSERT INTO price_drop_schedules (id,country_code,listing_id,user_id,pct,interval_days,floor_price_minor,status,next_drop_at,drops_json,created_at,updated_at) VALUES (?,?,?,?,?,7,?,\'active\',?,\'[]\',?,?)',
  ).run('sched-1', 'EG', 'l-p', 'u-seller', 10, 50000, NOW - 1000, NOW, NOW);
  const sweep = () => runPriceDropSweep(
    d1Shim(db), (i) => notifyUser(envFor(db), d1Shim(db), i), NOW);
  const r1 = await sweep();
  assert.equal(r1.dropped, 1);
  assert.equal(notifCount(db, 'u-buyer', 'price_alert'), 1);
  // Second crossing attempt: already triggered, never re-fires.
  const again = await notifyPriceDrop(d1Shim(db),
    (i) => notifyUser(envFor(db), d1Shim(db), i), {
      listingId: 'l-p', country: 'EG', sellerId: 'u-seller',
      title: 'إعلان', oldMinor: 90000, newMinor: 80000, now: NOW,
    });
  assert.equal(notifCount(db, 'u-buyer', 'price_alert'), 1);
  assert.ok(again);
});

test('target price alert: manual sub-1% crossing fires target only; any-drop stored; re-arm', async () => {
  const db = makeDb();
  seed(db, 'l-q', { price: 100000 });
  db.prepare(
    'INSERT INTO favorites (user_id,listing_id,country_code,created_at) VALUES (?,?,?,?)',
  ).run('u-fan', 'l-q', 'EG', NOW);
  const h = await mint('u-buyer', 'EG');
  // Target at current price = any drop, stored honestly.
  const created = await call(db, '/api/price-alerts/l-q', {
    method: 'POST', headers: h, body: { target_price: 1000 },
  });
  assert.equal(created.json.stored, true, JSON.stringify(created.json));
  assert.equal(created.json.any_drop, true);
  const notify = (i) => notifyUser(envFor(db), d1Shim(db), i);
  await notifyPriceDrop(d1Shim(db), notify, {
    listingId: 'l-q', country: 'EG', sellerId: 'u-seller',
    title: 'إعلان', oldMinor: 100000, newMinor: 99900, now: NOW,
  });
  assert.equal(notifCount(db, 'u-buyer', 'price_alert'), 1);
  assert.equal(notifCount(db, 'u-fan', 'price_drop'), 0,
    'favoriter price_drop still needs >=1%');
  // Re-setting a target re-arms.
  const rearmed = await call(db, '/api/price-alerts/l-q', {
    method: 'POST', headers: h, body: { target_price: 900 },
  });
  assert.equal(rearmed.json.stored, true);
  await notifyPriceDrop(d1Shim(db), notify, {
    listingId: 'l-q', country: 'EG', sellerId: 'u-seller',
    title: 'إعلان', oldMinor: 99900, newMinor: 89000, now: NOW,
  });
  assert.equal(notifCount(db, 'u-buyer', 'price_alert'), 2);
});
