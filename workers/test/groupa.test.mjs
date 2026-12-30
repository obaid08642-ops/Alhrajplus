// Phase 2 remainder group A gate tests: users/me cars (9),
// listing-drafts (6), possession-renewals / price-drop-schedules /
// search-event / storefront (4), vacation (3) = 22 routes. Real
// SQLite + real migrations (incl. 0009) + D1 shim; routes called via
// handleGroupARoute, last test proves the index.ts wiring.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { handleGroupARoute } from '../src/groupa-routes.ts';
import { handleRequest } from '../src/index.ts';
import { normalizeArabic } from '../src/logic.mjs';
import { signSessionJwt, sha256Hex } from '../src/auth.mjs';
import {
  carSummaryView,
  draftExpired,
  possessionRenewalState,
  sanitizeCar,
  sanitizeDraftPayload,
  sellDraftPayload,
  storefrontSlug,
  validateVacationInput,
} from '../src/groupa.mjs';

const KEY = 'test-signing-key-phase2-groupa-groupa';
const req = (path, init) => new Request(`https://api.invalid${path}`, init);
const call = (db, path, init) =>
  handleGroupARoute(req(path, init), envWith(db),
    new URL(`https://api.invalid${path}`));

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
  };
}
const envWith = (db) => ({
  DB: d1Shim(db), SESSION_SIGNING_KEY: KEY, DEFAULT_COUNTRY: 'EG',
  // S17: listing media must be platform media under this base.
  R2_PUBLIC_BASE_URL: 'https://media.example.invalid',
});
// Real sessions only (#337): phase-2 routes require a sid claim backed
// by a live, unrevoked sessions row — sid-less tokens are rejected.
// Harness tokens therefore insert the row, exactly like login does;
// ghost users (no users row) fail closed with no session row.
let currentDb = null;
async function mintSession(sub, country, role = 'user') {
  const sid = crypto.randomUUID();
  const now = Date.now();
  const tok = await signSessionJwt({ sub, country, role, sid }, KEY, { nowMs: now });
  try {
    currentDb?.prepare(
      'INSERT INTO sessions (id,user_id,token_hash,refresh_hash,created_at,last_used_at,expires_at) VALUES (?,?,?,?,?,?,?)',
    ).run(sid, sub, await sha256Hex(tok), await sha256Hex(tok + ':refresh'), now, now, now + 86400000);
  } catch { /* ghost user: no session row, auth must fail closed */ }
  return tok;
}
const auth = async (sub, country) => ({
  authorization: `Bearer ${await mintSession(sub, country)}`,
  'content-type': 'application/json',
});
const body = (value) => JSON.stringify(value);

function makeDb() {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  for (const file of [
    '0001_core.sql', '0002_country_isolation.sql', '0002_mfa.sql',
    '0003_apple_native_replay.sql', '0004_phase2_listings.sql',
    '0005_phase2_engagement.sql', '0006_phase2_discovery.sql',
    '0007_phase2_social.sql', '0008_phase2_jobs.sql',
    '0009_phase2_groupa.sql', '0010_phase2_groupb.sql',
    '0011_phase2_groupc.sql', '0012_gap_review.sql', '0026_locations_completeness.sql',
    // 0036/0037: draft-publish writes price_updated_at +
    // identifiers_json.
    '0036_listing_detail_stamps.sql', '0037_listing_trust_snapshot.sql',
    '0038_saved_search_alerts_risk_signal.sql',
    '0039_car_doc_custom_fields_risk.sql',
    // 0041: draft-publish writes risk_score/level/reasons.
    '0041_listing_risk_score.sql',
    // 0042: draft-publish writes moderation_flags_json.
    '0042_listing_moderation_flags.sql',
    '0070_phase3_review_car_share_expiry.sql',
  ]) {
    db.exec(readFileSync(new URL(`../migrations/${file}`, import.meta.url),
      'utf8'));
  }
  const now = Date.now();
  const ins = (sql, ...v) => db.prepare(sql).run(...v);
  ins("INSERT OR IGNORE INTO countries VALUES ('EG','مصر','Egypt','EGP','+20',1,1,?,?)",
    now, now);
  ins("INSERT OR IGNORE INTO countries VALUES ('SA','السعودية','Saudi Arabia','SAR','+966',1,0,?,?)",
    now, now);
  for (const [id, cc, slug] of [
    ['cat-eg-cars', 'EG', 'cars'], ['cat-sa-cars', 'SA', 'cars'],
    ['cat-eg-cars-used', 'EG', 'cars_used'],
    ['cat-sa-cars-used', 'SA', 'cars_used'],
  ]) {
    ins('INSERT INTO categories (id,country_code,slug,name_ar,created_at,updated_at) VALUES (?,?,?,?,?,?)',
      id, cc, slug, slug, now, now);
  }
  for (const [id, cc, slug] of [
    ['city-cairo', 'EG', 'cairo'], ['city-riyadh', 'SA', 'riyadh'],
  ]) {
    ins("INSERT INTO locations (id,country_code,parent_id,level,slug,name_ar,created_at,updated_at) VALUES (?,?,NULL,'adm1',?,?,?,?)",
      `region-${id}`, cc, `region-${id}`, `region-${id}`, now, now);
    ins("INSERT INTO locations (id,country_code,parent_id,level,slug,name_ar,created_at,updated_at) VALUES (?,?,?,'adm2',?,?,?,?)",
      id, cc, `region-${id}`, slug, slug, now, now);
  }
  [['user-eg', 'EG', 'أحمد المصري'], ['user-eg2', 'EG', 'سارة'],
   ['user-sa', 'SA', 'خالد السعودي']].forEach(([id, cc, name], i) => {
    ins('INSERT INTO users (id,country_code,display_name,email,phone_e164,created_at,updated_at) VALUES (?,?,?,?,?,?,?)',
      id, cc, name, `${id}@example.invalid`, `+20100000010${i}`, now, now);
  });
  ins('INSERT INTO media_assets (id,country_code,owner_id,kind,r2_key,mime_type,size_bytes,status,created_at) VALUES (?,?,?,?,?,?,?,?,?)',
    'media-eg-1', 'EG', 'user-eg', 'image',
    'eg/media/listing/user-eg/media-eg-1-main.jpg',
    'image/jpeg', 1234, 'ready', now);
  currentDb = db;
  return db;
}

function seedListing(db, over = {}) {
  const now = Date.now();
  const row = {
    id: 'lst-eg-1', country_code: 'EG', seller_id: 'user-eg',
    category_id: 'cat-eg-cars', city_id: 'city-cairo',
    title: 'هيونداي النترا ٢٠٢٠', description: 'حالة ممتازة',
    price_minor: 85000000, currency_code: 'EGP', status: 'active',
    attrs: {}, badge: null, expires_at: now + 86400_000,
    created_at: now, updated_at: now, ...over,
  };
  db.prepare(
    'INSERT INTO listings (id,country_code,seller_id,category_id,city_id,' +
    'slug,title,description,title_norm,desc_norm,price_minor,currency_code,' +
    'price_type,status,attrs_json,sort_at,published_at,expires_at,' +
    'possession_badge_expires_at,created_at,updated_at) ' +
    'VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
  ).run(
    row.id, row.country_code, row.seller_id, row.category_id, row.city_id,
    row.id, row.title, row.description, normalizeArabic(row.title),
    normalizeArabic(row.description), row.price_minor, row.currency_code,
    'fixed', row.status, JSON.stringify(row.attrs), row.created_at,
    row.created_at, row.expires_at, row.badge, row.created_at, row.updated_at,
  );
  return row;
}

// --- pure logic --------------------------------------------------------------

test('pure: car sanitize rejects bool/huge/bad enums, keeps owner fields', () => {
  assert.equal(sanitizeCar({ brand: 'هيونداي', model: 'النترا', year: true }).ok, false);
  assert.equal(sanitizeCar({ brand: 'x'.repeat(500), model: 'm', year: 2020 }).ok, false);
  assert.equal(sanitizeCar({ brand: 'b', model: 'm', year: 2020, fuel_type: 'steam' }).ok, false);
  assert.equal(sanitizeCar({ brand: 'b', model: 'm', year: 2020, photo_url: 'javascript:alert(1)' }).ok, false);
  assert.equal(sanitizeCar(null).ok, false);
  const ok = sanitizeCar({ brand: 'هيونداي', model: 'النترا', year: 2020, plate: 'أ ب ج ١٢٣' });
  assert.equal(ok.ok, true);
  assert.equal(sanitizeCar({ brand: null }, { partial: true }).ok, false);
});

test('pure: draft sanitize strips vin/imei and server fields', () => {
  const clean = sanitizeDraftPayload({
    title: 'سيارة', status: 'active', views: 99,
    custom_fields: { vin: 'FULLVIN123', 'a.b': 1, $set: 2, brand: 'كيا' },
    price: true, lat: 999,
  });
  assert.equal(clean.ok, false); // bool price + bad lat rejected
  const good = sanitizeDraftPayload({
    title: 'سيارة', status: 'active',
    custom_fields: { vin: 'FULLVIN123', brand: 'كيا' },
  });
  assert.equal(good.ok, true);
  assert.equal(good.value.status, undefined);
  assert.equal(good.value.custom_fields.vin, undefined);
  assert.equal(good.value.custom_fields.brand, 'كيا');
});

test('pure: possession state, vacation window, slug, sell payload privacy', () => {
  const now = Date.now();
  assert.equal(possessionRenewalState(null, now).state, 'none');
  assert.equal(possessionRenewalState(now - 1000, now).renewal_due, true);
  assert.equal(possessionRenewalState(now + 3 * 86400_000, now).state, 'expiring');
  assert.equal(possessionRenewalState(now + 60 * 86400_000, now).renewal_due, false);
  assert.equal(validateVacationInput({ ends_at: new Date(now + 60000).toISOString() }, now).ok, false);
  assert.equal(validateVacationInput({ ends_at: new Date(now + 200 * 86400_000).toISOString() }, now).ok, false);
  assert.equal(validateVacationInput({ ends_at: 'not-a-date' }, now).ok, false);
  assert.equal(validateVacationInput({
    ends_at: new Date(now + 7 * 86400_000).toISOString(),
    pause_notifications: 'yes',
  }, now).ok, false);
  assert.ok(storefrontSlug('متجر النيل للسيارات', 'user-eg').length > 3);
  const payload = sellDraftPayload({
    id: 'car-1', brand: 'كيا', model: 'سيراتو', year: 2019,
    plate: 'SECRET-PLATE', vin: 'SECRET-VIN', documents: {},
  }, []);
  assert.equal(JSON.stringify(payload).includes('SECRET'), false);
  const summary = carSummaryView({
    id: 'car-1', user_id: 'u', country_code: 'EG', brand: 'كيا',
    model: 'سيراتو', year: 2019, plate: 'P', vin: 'V', documents: {},
    share_enabled: 1, share_token: 'tok', created_at: now, updated_at: now,
  }, []);
  assert.equal(summary.plate, undefined);
  assert.equal(summary.share.token, undefined);
  assert.equal(draftExpired({ status: 'active', expires_at: now - 1 }, now), true);
});

// --- guest gate + method handling -------------------------------------------

test('guest: all 22 group A routes answer 401 auth_required', async () => {
  const db = makeDb();
  const routes = [
    ['POST', '/api/users/me/cars'], ['GET', '/api/users/me/cars'],
    ['GET', '/api/users/me/cars/x'], ['PUT', '/api/users/me/cars/x'],
    ['DELETE', '/api/users/me/cars/x'],
    ['POST', '/api/users/me/cars/x/records'],
    ['DELETE', '/api/users/me/cars/x/records/y'],
    ['POST', '/api/users/me/cars/x/sell-draft'],
    ['PUT', '/api/users/me/cars/x/share'],
    ['POST', '/api/users/me/listing-drafts'],
    ['GET', '/api/users/me/listing-drafts'],
    ['GET', '/api/users/me/listing-drafts/x'],
    ['PUT', '/api/users/me/listing-drafts/x'],
    ['DELETE', '/api/users/me/listing-drafts/x'],
    ['POST', '/api/users/me/listing-drafts/x/publish'],
    ['GET', '/api/users/me/possession-renewals'],
    ['GET', '/api/users/me/price-drop-schedules'],
    ['POST', '/api/users/me/search-event'],
    ['PUT', '/api/users/me/storefront'],
    ['GET', '/api/users/me/vacation'], ['PUT', '/api/users/me/vacation'],
    ['DELETE', '/api/users/me/vacation'],
  ];
  assert.equal(routes.length, 22);
  for (const [method, path] of routes) {
    const res = await call(db, path, { method, body: method === 'GET' || method === 'DELETE' ? undefined : '{}' });
    assert.equal(res.status, 401, `${method} ${path}`);
    assert.equal((await res.json()).code, 'auth_required');
  }
  const wrong = await call(db, '/api/users/me/vacation', { method: 'POST', body: '{}' });
  assert.equal(wrong.status, 405);
  assert.equal(await call(db, '/api/users/me/unknown-thing', { method: 'GET' }), null);
});

// --- cars --------------------------------------------------------------------

test('cars: CRUD, records, share, dedupe, isolation, malformed', async () => {
  const db = makeDb();
  const eg = await auth('user-eg', 'EG');
  const sa = await auth('user-sa', 'SA');
  const create = await call(db, '/api/users/me/cars', {
    method: 'POST', headers: eg,
    body: body({ client_id: 'car-client-1', payload: {
      brand: 'هيونداي', model: 'النترا', year: 2020, mileage_km: 80000,
      plate: 'أ ب ج ١٢٣', vin: 'VINSECRET123',
      documents: { registration: { expiry: '2020-01-01' } },
    } }),
  });
  assert.equal(create.status, 201);
  const car = await create.json();
  assert.equal(car.plate, 'أ ب ج ١٢٣');
  assert.equal(car.documents_status.registration.status, 'expired');
  assert.ok(car.reminders.length >= 1);

  // Idempotent retry with the same client_id returns the same car.
  const retry = await call(db, '/api/users/me/cars', {
    method: 'POST', headers: eg,
    body: body({ client_id: 'car-client-1', payload: {
      brand: 'هيونداي', model: 'النترا', year: 2020 } }),
  });
  assert.equal(retry.status, 200);
  assert.equal((await retry.json()).id, car.id);

  // List view never carries plate/VIN/token/records.
  const list = await (await call(db, '/api/users/me/cars',
    { method: 'GET', headers: eg })).json();
  assert.equal(list.cars.length, 1);
  assert.equal(list.cars[0].plate, undefined);
  assert.equal(list.cars[0].vin, undefined);
  assert.equal(list.cars[0].records, undefined);
  assert.ok(list.reminders.length >= 1);

  // Foreign-country owner and other user: indistinguishable 404/empty.
  const foreign = await call(db, `/api/users/me/cars/${car.id}`,
    { method: 'GET', headers: sa });
  assert.equal(foreign.status, 404);
  const foreignList = await (await call(db, '/api/users/me/cars',
    { method: 'GET', headers: sa })).json();
  assert.deepEqual(foreignList.cars, []);
  const echo = await call(db, '/api/users/me/cars?country_code=SA',
    { method: 'GET', headers: eg });
  assert.equal(echo.status, 409);

  // Update merges documents per key; blanking brand is rejected.
  const upd = await call(db, `/api/users/me/cars/${car.id}`, {
    method: 'PUT', headers: eg,
    body: body({ payload: { color: 'أبيض',
      documents: { insurance: { expiry: '2099-01-01' } } } }),
  });
  assert.equal(upd.status, 200);
  const updCar = await upd.json();
  assert.equal(updCar.documents.registration.expiry, '2020-01-01');
  assert.equal(updCar.documents.insurance.expiry, '2099-01-01');
  const blank = await call(db, `/api/users/me/cars/${car.id}`, {
    method: 'PUT', headers: eg, body: body({ payload: { brand: null } }),
  });
  assert.equal(blank.status, 422);

  // Records: add (dedupe by client_record_id), odometer advances only.
  const rec = await call(db, `/api/users/me/cars/${car.id}/records`, {
    method: 'POST', headers: eg,
    body: body({ payload: { kind: 'service', title: 'تغيير زيت',
      mileage_km: 85000, client_record_id: 'rec-client-1' } }),
  });
  assert.equal(rec.status, 201);
  const recCar = await rec.json();
  assert.equal(recCar.mileage_km, 85000);
  assert.equal(recCar.records.length, 1);
  const recRetry = await call(db, `/api/users/me/cars/${car.id}/records`, {
    method: 'POST', headers: eg,
    body: body({ payload: { kind: 'service', title: 'تغيير زيت',
      mileage_km: 85000, client_record_id: 'rec-client-1' } }),
  });
  assert.equal((await recRetry.json()).records.length, 1);
  const badRec = await call(db, `/api/users/me/cars/${car.id}/records`, {
    method: 'POST', headers: eg,
    body: body({ payload: { kind: 'service', title: 'x', cost: true } }),
  });
  assert.equal(badRec.status, 422);
  const recordId = recCar.records[0].id;
  const delRec = await call(db,
    `/api/users/me/cars/${car.id}/records/${recordId}`,
    { method: 'DELETE', headers: eg });
  assert.equal((await delRec.json()).records.length, 0);
  const delRecAgain = await call(db,
    `/api/users/me/cars/${car.id}/records/${recordId}`,
    { method: 'DELETE', headers: eg });
  assert.equal(delRecAgain.status, 404);

  // Share toggle: token only in owner view while enabled.
  const shareOn = await (await call(db, `/api/users/me/cars/${car.id}/share`, {
    method: 'PUT', headers: eg, body: body({ enabled: true }),
  })).json();
  assert.equal(shareOn.share.enabled, true);
  assert.ok(shareOn.share.token.length >= 20);
  // U-099: share link always carries an expiry (~30d default).
  assert.ok(Date.parse(shareOn.share.expires_at) > Date.now() + 29 * 86400000);
  const shareBadDays = await call(db, `/api/users/me/cars/${car.id}/share`, {
    method: 'PUT', headers: eg, body: body({ enabled: true, expires_in_days: 999 }),
  });
  assert.equal(shareBadDays.status, 422);
  const shareBad = await call(db, `/api/users/me/cars/${car.id}/share`, {
    method: 'PUT', headers: eg, body: body({ enabled: 'yes' }),
  });
  assert.equal(shareBad.status, 422);
  const shareOff = await (await call(db, `/api/users/me/cars/${car.id}/share`, {
    method: 'PUT', headers: eg, body: body({ enabled: false }),
  })).json();
  assert.equal(shareOff.share.token, null);
  assert.equal(shareOff.share.expires_at, null);

  // Malformed / huge / wrong-country echo never crash.
  for (const badBody of ['{oops', body({ payload: 'x' }),
    body({ payload: { brand: 'b', model: 'm', year: 2020, mileage_km: 1e15 } }),
    body({ country_code: 'SA', payload: { brand: 'b', model: 'm', year: 2020 } }),
    body({ country_code: { evil: true }, payload: {} })]) {
    const res = await call(db, '/api/users/me/cars',
      { method: 'POST', headers: eg, body: badBody });
    assert.ok([400, 409, 422].includes(res.status), badBody);
  }

  const del = await call(db, `/api/users/me/cars/${car.id}`,
    { method: 'DELETE', headers: eg });
  assert.equal(del.status, 200);
  assert.equal((await call(db, `/api/users/me/cars/${car.id}`,
    { method: 'GET', headers: eg })).status, 404);
});

// --- drafts ------------------------------------------------------------------

test('drafts: create/autosave/conflict/publish idempotent + isolation', async () => {
  const db = makeDb();
  const eg = await auth('user-eg', 'EG');
  const sa = await auth('user-sa', 'SA');
  const payload = {
    title: 'كيا سيراتو ٢٠١٩', description: 'فابريكا بالكامل',
    category: 'cars_used', city_id: 'city-cairo', price: 650000,
    currency: 'EGP', custom_fields: { brand: 'كيا', vin: 'FULLVIN999' },
    // S17 safe-media law: external hotlinks are rejected at publish;
    // the draft carries the seller's own ready platform media.
    images: ['https://media.example.invalid/eg/media/listing/user-eg/media-eg-1-main.jpg'],
  };
  const create = await call(db, '/api/users/me/listing-drafts', {
    method: 'POST', headers: eg,
    body: body({ client_draft_id: 'draft-client-1', payload }),
  });
  assert.equal(create.status, 201);
  const draft = await create.json();
  assert.equal(draft.custom_fields.vin, undefined);
  const retry = await call(db, '/api/users/me/listing-drafts', {
    method: 'POST', headers: eg,
    body: body({ client_draft_id: 'draft-client-1', payload }),
  });
  assert.equal((await retry.json()).id, draft.id);

  const list = await (await call(db, '/api/users/me/listing-drafts',
    { method: 'GET', headers: eg })).json();
  assert.equal(list.drafts.length, 1);
  assert.equal(list.max_create_drafts, 5);
  const foreignList = await (await call(db, '/api/users/me/listing-drafts',
    { method: 'GET', headers: sa })).json();
  assert.deepEqual(foreignList.drafts, []);
  assert.equal((await call(db, `/api/users/me/listing-drafts/${draft.id}`,
    { method: 'GET', headers: sa })).status, 404);

  // Autosave with stale base_version -> 409 carrying the server copy.
  const stale = await call(db, `/api/users/me/listing-drafts/${draft.id}`, {
    method: 'PUT', headers: eg,
    body: body({ base_version: 99, payload: { title: 'عنوان آخر' } }),
  });
  assert.equal(stale.status, 409);
  assert.equal((await stale.json()).draft.id, draft.id);
  const save = await call(db, `/api/users/me/listing-drafts/${draft.id}`, {
    method: 'PUT', headers: eg,
    body: body({ base_version: draft.version,
      payload: { description: 'وصف محدث' } }),
  });
  assert.equal(save.status, 200);
  const saved = await save.json();
  assert.equal(saved.version, draft.version + 1);
  assert.equal(saved.title, payload.title); // merge, not replace
  const boolVersion = await call(db,
    `/api/users/me/listing-drafts/${draft.id}`, {
      method: 'PUT', headers: eg,
      body: body({ base_version: true, payload: {} }),
    });
  assert.equal(boolVersion.status, 422);

  // Publish: creates a pending_review listing in EG, tombstones draft.
  const publish = await call(db,
    `/api/users/me/listing-drafts/${draft.id}/publish`, {
      method: 'POST', headers: eg,
      body: body({ idempotency_key: 'publish-key-1', vin: '1HGCM82633A004352' }),
    });
  assert.equal(publish.status, 200);
  const published = await publish.json();
  assert.equal(published.ok, true);
  assert.equal(published.already_published, false);
  assert.equal(published.listing.country_code, 'EG');
  assert.equal(published.listing.status, 'pending_review');
  assert.equal(published.listing.price_minor, 65000000);
  assert.equal(published.listing.attrs.vin_last4, '4352');
  assert.equal(JSON.stringify(published.listing).includes('1HGCM82633A004352'), false);
  const listingCount = db.prepare(
    'SELECT COUNT(*) AS n FROM listings WHERE country_code = ?',
  ).get('EG').n;
  assert.equal(listingCount, 1);

  // Retry with same key: same listing, no duplicate. Other key: 409.
  const again = await (await call(db,
    `/api/users/me/listing-drafts/${draft.id}/publish`, {
      method: 'POST', headers: eg,
      body: body({ idempotency_key: 'publish-key-1' }),
    })).json();
  assert.equal(again.already_published, true);
  assert.equal(again.listing_id, published.listing_id);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM listings').get().n, 1);
  const otherKey = await call(db,
    `/api/users/me/listing-drafts/${draft.id}/publish`, {
      method: 'POST', headers: eg,
      body: body({ idempotency_key: 'publish-key-2' }),
    });
  assert.equal(otherKey.status, 409);

  // Incomplete draft publish fails honestly and returns to active.
  const incomplete = await (await call(db, '/api/users/me/listing-drafts', {
    method: 'POST', headers: eg, body: body({ payload: { title: 'ناقص' } }),
  })).json();
  const badPublish = await call(db,
    `/api/users/me/listing-drafts/${incomplete.id}/publish`, {
      method: 'POST', headers: eg, body: body({}),
    });
  assert.equal(badPublish.status, 422);
  const after = await (await call(db,
    `/api/users/me/listing-drafts/${incomplete.id}`,
    { method: 'GET', headers: eg })).json();
  assert.equal(after.status, 'active');
  assert.ok(after.last_publish_error);

  // Foreign city/category slug cannot publish into EG.
  const foreignDraft = await (await call(db, '/api/users/me/listing-drafts', {
    method: 'POST', headers: eg,
    body: body({ payload: { ...payload, city_id: 'city-riyadh' } }),
  })).json();
  const foreignPublish = await call(db,
    `/api/users/me/listing-drafts/${foreignDraft.id}/publish`, {
      method: 'POST', headers: eg, body: body({}),
    });
  assert.equal(foreignPublish.status, 422);

  const discard = await call(db,
    `/api/users/me/listing-drafts/${incomplete.id}`,
    { method: 'DELETE', headers: eg });
  assert.deepEqual(await discard.json(), { ok: true });
});

test('drafts: edit draft conflict + sell-from-car dedupe', async () => {
  const db = makeDb();
  const eg = await auth('user-eg', 'EG');
  const listing = seedListing(db);
  const edit = await (await call(db, '/api/users/me/listing-drafts', {
    method: 'POST', headers: eg,
    body: body({ kind: 'edit', listing_id: listing.id,
      payload: { title: 'عنوان معدل جديد' } }),
  })).json();
  // Listing changes underneath the draft -> publish 409 unless force.
  db.prepare('UPDATE listings SET updated_at = ? WHERE id = ?')
    .run(Date.now() + 60000, listing.id);
  const conflict = await call(db,
    `/api/users/me/listing-drafts/${edit.id}/publish`, {
      method: 'POST', headers: eg, body: body({}),
    });
  assert.equal(conflict.status, 409);
  const forced = await call(db,
    `/api/users/me/listing-drafts/${edit.id}/publish`, {
      method: 'POST', headers: eg, body: body({ force: true }),
    });
  assert.equal(forced.status, 200);
  assert.equal((await forced.json()).listing.title, 'عنوان معدل جديد');

  // Sell from car: prefilled draft, no plate/VIN, double-tap dedupes.
  const car = await (await call(db, '/api/users/me/cars', {
    method: 'POST', headers: eg,
    body: body({ payload: { brand: 'تويوتا', model: 'كورولا', year: 2021,
      plate: 'PLATE-SECRET', vin: 'VIN-SECRET' } }),
  })).json();
  const sell = await call(db, `/api/users/me/cars/${car.id}/sell-draft`, {
    method: 'POST', headers: eg, body: '{}',
  });
  assert.equal(sell.status, 201);
  const sellBody = await sell.json();
  assert.equal(JSON.stringify(sellBody).includes('SECRET'), false);
  assert.equal(sellBody.payload.category, 'cars');
  const sellAgain = await call(db, `/api/users/me/cars/${car.id}/sell-draft`, {
    method: 'POST', headers: eg, body: '{}',
  });
  assert.equal((await sellAgain.json()).draft.id, sellBody.draft.id);
});

// --- possession / price-drop / search-event / storefront ---------------------

test('possession-renewals + price-drop-schedules: own country only', async () => {
  const db = makeDb();
  const eg = await auth('user-eg', 'EG');
  const now = Date.now();
  seedListing(db, { id: 'lst-none', badge: null });
  seedListing(db, { id: 'lst-expired', badge: now - 86400_000 });
  seedListing(db, { id: 'lst-fresh', badge: now + 60 * 86400_000 });
  seedListing(db, { id: 'lst-sa', country_code: 'SA', seller_id: 'user-sa',
    category_id: 'cat-sa-cars', city_id: 'city-riyadh',
    currency_code: 'SAR', badge: null });
  seedListing(db, { id: 'lst-other', seller_id: 'user-eg2', badge: null });
  const res = await (await call(db, '/api/users/me/possession-renewals',
    { method: 'GET', headers: eg })).json();
  assert.deepEqual(res.items.map((i) => i.listing_id).sort(),
    ['lst-expired', 'lst-none']);
  assert.equal(res.renew_via, '/listings/{id}/possession-challenge');

  db.prepare(
    'INSERT INTO price_drop_schedules (id,country_code,listing_id,user_id,' +
    'pct,interval_days,floor_price_minor,status,next_drop_at,created_at,' +
    'updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)',
  ).run('pds-1', 'EG', 'lst-none', 'user-eg', 5, 7, 70000000, 'active',
    now + 86400_000, now, now);
  db.prepare(
    'INSERT INTO price_drop_schedules (id,country_code,listing_id,user_id,' +
    'pct,interval_days,floor_price_minor,status,next_drop_at,created_at,' +
    'updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)',
  ).run('pds-sa', 'SA', 'lst-sa', 'user-sa', 5, 7, 9000000, 'active',
    now + 86400_000, now, now);
  const drops = await (await call(db, '/api/users/me/price-drop-schedules',
    { method: 'GET', headers: eg })).json();
  assert.equal(drops.items.length, 1);
  assert.equal(drops.items[0].id, 'pds-1');
  assert.equal(drops.items[0].floor_price, 700000);
  const badLimit = await call(db,
    '/api/users/me/price-drop-schedules?limit=100000',
    { method: 'GET', headers: eg });
  assert.equal(badLimit.status, 422);
});

test('search-event upsert + storefront partial/slug/contact guard', async () => {
  const db = makeDb();
  const eg = await auth('user-eg', 'EG');
  const eg2 = await auth('user-eg2', 'EG');
  const skipped = await (await call(db, '/api/users/me/search-event', {
    method: 'POST', headers: eg, body: body({ query: '  ' }),
  })).json();
  assert.equal(skipped.skipped, true);
  const saved = await call(db, '/api/users/me/search-event', {
    method: 'POST', headers: eg,
    body: body({ query: 'النترا', category: 'cars', results_count: 42 }),
  });
  assert.equal(saved.status, 200);
  await call(db, '/api/users/me/search-event', {
    method: 'POST', headers: eg,
    body: body({ query: 'كورولا', category: 'cars', results_count: 7 }),
  });
  const rows = db.prepare(
    'SELECT * FROM user_last_search WHERE user_id = ? AND country_code = ?',
  ).all('user-eg', 'EG');
  assert.equal(rows.length, 1);
  assert.equal(rows[0].query, 'كورولا');
  for (const bad of [{ query: 5 }, { results_count: true },
    { results_count: -1 }, { query: 'x'.repeat(201) },
    { country_code: 'SA', query: 'x' }]) {
    const res = await call(db, '/api/users/me/search-event', {
      method: 'POST', headers: eg, body: body(bad),
    });
    assert.ok([409, 422].includes(res.status), JSON.stringify(bad));
  }

  const store = await call(db, '/api/users/me/storefront', {
    method: 'PUT', headers: eg,
    body: body({ store_name: 'متجر النيل', store_description: 'سيارات مستعملة',
      store_logo: 'https://cdn.example.invalid/logo.png',
      business_hours: { sat: { open: '09:00', close: '22:00' } } }),
  });
  assert.equal(store.status, 200);
  const storeBody = await store.json();
  assert.equal(storeBody.success, true);
  assert.ok(storeBody.store_slug.length > 0);
  // Partial update keeps logo/hours.
  const partial = await (await call(db, '/api/users/me/storefront', {
    method: 'PUT', headers: eg, body: body({ store_description: 'وصف جديد' }),
  })).json();
  assert.equal(partial.store_logo, 'https://cdn.example.invalid/logo.png');
  assert.equal(partial.business_hours.sat.open, '09:00');
  // Same name for another EG seller gets a distinct slug in-country.
  const clash = await (await call(db, '/api/users/me/storefront', {
    method: 'PUT', headers: eg2, body: body({ store_name: 'متجر النيل' }),
  })).json();
  assert.notEqual(clash.store_slug, storeBody.store_slug);
  // Contact bypass + non-https logo rejected.
  for (const bad of [
    { store_description: 'اتصل 01001234567' },
    { store_logo: 'http://cdn.example.invalid/x.png' },
    { store_name: 42 }, { business_hours: 'always' },
  ]) {
    const res = await call(db, '/api/users/me/storefront', {
      method: 'PUT', headers: eg, body: body(bad),
    });
    assert.equal(res.status, 422, JSON.stringify(bad));
  }
});

// --- vacation ------------------------------------------------------------------

test('vacation: pause own active (auction skipped), resume flag-owned only', async () => {
  const db = makeDb();
  const eg = await auth('user-eg', 'EG');
  seedListing(db, { id: 'lst-a' });
  seedListing(db, { id: 'lst-b' });
  seedListing(db, { id: 'lst-auction', attrs: { listing_format: 'auction' } });
  seedListing(db, { id: 'lst-hand-paused', status: 'paused' });
  seedListing(db, { id: 'lst-sa', country_code: 'SA', seller_id: 'user-sa',
    category_id: 'cat-sa-cars', city_id: 'city-riyadh',
    currency_code: 'SAR' });

  const before = await (await call(db, '/api/users/me/vacation',
    { method: 'GET', headers: eg })).json();
  assert.equal(before.active, false);

  const ends = new Date(Date.now() + 7 * 86400_000).toISOString();
  const set = await call(db, '/api/users/me/vacation', {
    method: 'PUT', headers: eg,
    body: body({ ends_at: ends, message: 'إجازة، اتصل 01001234567',
      pause_notifications: true }),
  });
  assert.equal(set.status, 200);
  const setBody = await set.json();
  assert.equal(setBody.active, true);
  assert.equal(setBody.paused_listings, 2);
  assert.equal(setBody.skipped_live_auctions, 1);
  assert.equal(setBody.message.includes('01001234567'), false);
  const statusOf = (id) => db.prepare(
    'SELECT status FROM listings WHERE id = ?').get(id).status;
  assert.equal(statusOf('lst-a'), 'paused');
  assert.equal(statusOf('lst-auction'), 'active');
  assert.equal(statusOf('lst-sa'), 'active');

  // Re-PUT while active keeps the original paused count.
  const again = await (await call(db, '/api/users/me/vacation', {
    method: 'PUT', headers: eg, body: body({ ends_at: ends }),
  })).json();
  assert.equal(again.paused_listings, 2);
  assert.equal(again.skipped_live_auctions, 0);

  const end = await (await call(db, '/api/users/me/vacation',
    { method: 'DELETE', headers: eg })).json();
  assert.equal(end.active, false);
  assert.equal(end.resumed_listings, 2);
  assert.equal(statusOf('lst-a'), 'active');
  assert.equal(statusOf('lst-hand-paused'), 'paused'); // never touched

  for (const bad of [
    { ends_at: new Date(Date.now() - 1000).toISOString() },
    { ends_at: 'garbage' }, { ends_at: 123 },
    { ends_at: ends, pause_notifications: 'yes' },
    { ends_at: ends, country_code: 'SA' },
  ]) {
    const res = await call(db, '/api/users/me/vacation', {
      method: 'PUT', headers: eg, body: body(bad),
    });
    assert.ok([409, 422].includes(res.status), JSON.stringify(bad));
  }
});

// --- wiring --------------------------------------------------------------------

test('index wiring: group A reachable through handleRequest', async () => {
  const db = makeDb();
  const eg = await auth('user-eg', 'EG');
  const guest = await handleRequest(
    req('/api/users/me/vacation', { method: 'GET' }), envWith(db));
  assert.equal(guest.status, 401);
  const mine = await handleRequest(
    req('/api/users/me/cars', { method: 'GET', headers: eg }), envWith(db));
  assert.equal(mine.status, 200);
  assert.deepEqual((await mine.json()).cars, []);
});
