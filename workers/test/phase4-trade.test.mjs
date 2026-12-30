// Phase 4 remainder group B gate tests: inspections, buy-requests,
// barter, bundle + seller offers, rental + reservations. Real SQLite
// + real migrations (0001 -> 0015, incl. group A 0014 seller_offers
// rebuild) + D1 shim. Adversarial EG+SA isolation, client-id
// dedupe, one-open guards and atomic accept claims throughout.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import {
  handlePhase4TradeRoute, PHASE4_TRADE_ROUTES,
} from '../src/phase4-trade.ts';
import { normalizeArabic } from '../src/logic.mjs';
import { signSessionJwt, sha256Hex } from '../src/auth.mjs';

const KEY = 'test-signing-key-phase4-trade-trade-suite';
const req = (path, init) => new Request(`https://api.invalid${path}`, init);

function d1Shim(db) {
  const wrapStmt = (sql) => {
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
      _sql: sql,
      _values: values,
    });
    return wrap([]);
  };
  return {
    prepare: wrapStmt,
    async batch(statements) {
      const out = [];
      db.exec('BEGIN');
      try {
        for (const stmt of statements) out.push(await stmt.run());
        db.exec('COMMIT');
      } catch (err) {
        db.exec('ROLLBACK');
        throw err;
      }
      return out;
    },
  };
}

const DAY = 86400_000;
const dateOnly = (offsetDays) =>
  new Date(Date.now() + offsetDays * DAY).toISOString().slice(0, 10);

function makeDb() {
  const db = new DatabaseSync(':memory:');
  currentDb = db;
  db.exec('PRAGMA foreign_keys = ON');
  const files = readdirSync(new URL('../migrations/', import.meta.url))
    .filter((f) => f.endsWith('.sql') && (f <= '0016_phase4_trade.sql' || f === '0021_phase6_notifications.sql'))
    .sort();
  for (const file of files) {
    db.exec(readFileSync(new URL(`../migrations/${file}`, import.meta.url), 'utf8'));
  }
  const now = Date.now();
  const ins = (sql, ...v) => db.prepare(sql).run(...v);
  ins("INSERT OR IGNORE INTO countries VALUES ('EG','مصر','Egypt','EGP','+20',1,1,?,?)", now, now);
  ins("INSERT OR IGNORE INTO countries VALUES ('SA','السعودية','Saudi Arabia','SAR','+966',1,0,?,?)", now, now);
  for (const cc of ['EG', 'SA']) {
    for (const slug of ['cars', 'phones', 'electronics', 'furniture']) {
      ins('INSERT INTO categories (id,country_code,slug,name_ar,created_at,updated_at) VALUES (?,?,?,?,?,?)',
        `cat-${cc.toLowerCase()}-${slug}`, cc, slug, slug, now, now);
    }
    ins('INSERT INTO categories (id,country_code,parent_id,slug,name_ar,created_at,updated_at) VALUES (?,?,?,?,?,?,?)',
      `cat-${cc.toLowerCase()}-sedan`, cc, `cat-${cc.toLowerCase()}-cars`, 'sedan', 'سيدان', now, now);
  }
  ins("INSERT INTO locations (id,country_code,parent_id,level,slug,name_ar,created_at,updated_at) VALUES ('region-city-cairo','EG',NULL,'adm1','region-city-cairo','القاهرة',?,?)", now, now);
  ins("INSERT INTO locations (id,country_code,parent_id,level,slug,name_ar,created_at,updated_at) VALUES ('city-cairo','EG','region-city-cairo','adm2','cairo','القاهرة',?,?)", now, now);
  ins("INSERT INTO locations (id,country_code,parent_id,level,slug,name_ar,created_at,updated_at) VALUES ('region-city-riyadh','SA',NULL,'adm1','region-city-riyadh','الرياض',?,?)", now, now);
  ins("INSERT INTO locations (id,country_code,parent_id,level,slug,name_ar,created_at,updated_at) VALUES ('city-riyadh','SA','region-city-riyadh','adm2','riyadh','الرياض',?,?)", now, now);
  const users = [
    ['seller-eg', 'EG'], ['buyer-eg', 'EG'], ['buyer-eg2', 'EG'],
    ['seller-eg2', 'EG'], ['seller-sa', 'SA'], ['buyer-sa', 'SA'],
  ];
  users.forEach(([id, cc], i) => {
    ins('INSERT INTO users (id,country_code,display_name,email,phone_e164,email_verified_at,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)',
      id, cc, id, `${id}@example.invalid`, `+20100000040${i}`, now, now, now);
  });
  const listing = (id, cc, seller, cat, city, title, currency, priceMinor, attrs = {}) => {
    ins(
      'INSERT INTO listings (id,country_code,seller_id,category_id,city_id,slug,title,' +
      'description,title_norm,desc_norm,price_minor,currency_code,price_type,status,' +
      'attrs_json,condition,sort_at,published_at,expires_at,created_at,updated_at) ' +
      'VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
      id, cc, seller, cat, city, id, title, 'وصف الإعلان',
      normalizeArabic(title), normalizeArabic('وصف الإعلان'),
      priceMinor, currency, 'fixed', 'active', JSON.stringify(attrs),
      'used', now, now, now + 30 * DAY, now, now,
    );
  };
  // Standard EG listings (bundle / inspection / buy-match fodder).
  listing('lst-eg-1', 'EG', 'seller-eg', 'cat-eg-cars', 'city-cairo', 'النترا ممتازة', 'EGP', 50000000);
  listing('lst-eg-2', 'EG', 'seller-eg', 'cat-eg-cars', 'city-cairo', 'سيراتو ممتازة', 'EGP', 40000000);
  listing('lst-eg-3', 'EG', 'seller-eg2', 'cat-eg-cars', 'city-cairo', 'كورولا ممتازة', 'EGP', 60000000);
  listing('lst-sa-1', 'SA', 'seller-sa', 'cat-sa-cars', 'city-riyadh', 'كامري سعودية', 'SAR', 9000000);
  listing('lst-sa-2', 'SA', 'seller-sa', 'cat-sa-cars', 'city-riyadh', 'سوناتا سعودية', 'SAR', 8000000);
  // Barter: buyer-eg has phones wants cars; seller-eg has cars wants
  // furniture; seller-eg2 has furniture wants phones (3-chain), and
  // a direct cars-wants-phones match for buyer-eg.
  listing('bar-eg-mine', 'EG', 'buyer-eg', 'cat-eg-phones', 'city-cairo', 'ايفون للمقايضة', 'EGP', 3000000,
    { listing_mode: 'barter', barter: { want_category: 'cars' } });
  listing('bar-eg-b', 'EG', 'seller-eg', 'cat-eg-cars', 'city-cairo', 'عربية للمقايضة', 'EGP', 45000000,
    { listing_mode: 'barter', barter: { want_category: 'furniture' } });
  listing('bar-eg-c', 'EG', 'seller-eg2', 'cat-eg-furniture', 'city-cairo', 'كنبة للمقايضة', 'EGP', 2000000,
    { listing_mode: 'barter', barter: { want_category: 'phones' } });
  listing('bar-eg-direct', 'EG', 'seller-eg2', 'cat-eg-cars', 'city-cairo', 'عربية مباشرة', 'EGP', 47000000,
    { listing_mode: 'barter', barter: { want_category: 'phones' } });
  listing('bar-sa-1', 'SA', 'seller-sa', 'cat-sa-cars', 'city-riyadh', 'عربية سعودية للمقايضة', 'SAR', 9000000,
    { listing_mode: 'barter', barter: { want_category: 'phones' } });
  // Rental EG listing with terms.
  listing('rent-eg-1', 'EG', 'seller-eg', 'cat-eg-cars', 'city-cairo', 'عربية للإيجار اليومي', 'EGP', 150000,
    {
      listing_mode: 'rental',
      rental_terms: {
        price_per_day: 1500, min_days: 1, max_days: 30,
        deposit_amount: 10000, require_handover_photos: true,
        require_return_photos: true, min_condition_photos: 2,
      },
    });
  // Ready image media owned by buyer-eg / seller-eg (rental photos).
  for (const [id, owner] of [['med-b1', 'buyer-eg'], ['med-b2', 'buyer-eg'],
    ['med-s1', 'seller-eg'], ['med-s2', 'seller-eg']]) {
    ins('INSERT INTO media_assets (id,country_code,owner_id,kind,scope,r2_key,mime_type,size_bytes,status,created_at) VALUES (?,?,?,?,?,?,?,?,?,?)',
      id, 'EG', owner, 'image', 'listing', `eg/media/listing/${owner}/${id}.jpg`,
      'image/jpeg', 12345, 'ready', now);
  }
  return db;
}

function makeEnv(db) {
  return { DB: d1Shim(db), SESSION_SIGNING_KEY: KEY, DEFAULT_COUNTRY: 'EG' };
}
// Real sessions only (main #337): sid claim backed by a live
// sessions row, exactly like login; ghost users fail closed.
let currentDb = null;
async function mintSession(sub, country) {
  const sid = crypto.randomUUID();
  const now = Date.now();
  const tok = await signSessionJwt(
    { sub, country, role: 'user', sid }, KEY, { nowMs: now });
  try {
    currentDb?.prepare(
      'INSERT INTO sessions (id,user_id,token_hash,refresh_hash,created_at,last_used_at,expires_at) VALUES (?,?,?,?,?,?,?)',
    ).run(sid, sub, await sha256Hex(tok),
      await sha256Hex(tok + ':refresh'), now, now, now + 86400000);
  } catch { /* ghost user: no session row, auth must fail closed */ }
  return tok;
}
const auth = async (sub, country) => ({
  authorization: `Bearer ${await mintSession(sub, country)}`,
  'content-type': 'application/json',
});
const jsonInit = (headers, body, method = 'POST') => ({
  method, headers, body: JSON.stringify(body),
});
const call = (env, path, init) =>
  handlePhase4TradeRoute(req(path, init), env, new URL(`https://api.invalid${path}`));
const bodyOf = async (res) => ({ status: res.status, body: await res.json() });
const CAR_ANSWERS = {
  papers_match: 'pass', engine_start: 'pass', gearbox: 'na',
  body_paint: 'fail', tyres_brakes: 'pass', ac_electrics: 'pass',
};

test('route table: 32 contract routes declared, unknown paths fall through', async () => {
  assert.equal(PHASE4_TRADE_ROUTES.length, 32); // +S15 responses
  const env = makeEnv(makeDb());
  assert.equal(await call(env, '/api/listings/lst-eg-1'), null);
  assert.equal(await call(env, '/api/chat/send', jsonInit({}, {})), null);
  const wrong = await bodyOf(await call(env, '/api/bundle-offers', { headers: {} }));
  assert.equal(wrong.status, 405);
});

test('guest gate: everything private is 401, barter + preset reads are public', async () => {
  const env = makeEnv(makeDb());
  for (const [path, init] of [
    ['/api/inspections/mine', undefined],
    ['/api/buy-requests', undefined],
    ['/api/barter/matches?have_category=phones&want_category=cars', undefined],
    ['/api/bundle-offers/mine', undefined],
    ['/api/seller-offers/mine', undefined],
    ['/api/rental-requests/mine', undefined],
    ['/api/reservations/mine', undefined],
    ['/api/listings/lst-eg-1/inspection-template', undefined],
    ['/api/bundle-offers', jsonInit({ 'content-type': 'application/json' }, {})],
  ]) {
    const res = await bodyOf(await call(env, path, init));
    assert.equal(res.status, 401, path);
    assert.equal(res.body.code, 'auth_required', path);
  }
  const barter = await bodyOf(await call(env, '/api/barter/listings?country=EG'));
  assert.equal(barter.status, 200);
  assert.ok(barter.body.items.length >= 3);
  assert.ok(barter.body.items.every((i) => i.country_code === 'EG'));
  const preset = await bodyOf(await call(env, '/api/sellers/seller-eg/bundle-preset?country=EG&items=3'));
  assert.equal(preset.status, 200);
  assert.deepEqual(preset.body.tiers, {});
  assert.equal(preset.body.applicable_discount_pct, null);
  const badCountry = await bodyOf(await call(env, '/api/barter/listings?country=XX'));
  assert.equal(badCountry.status, 400);
});

test('inspections: template, create+sign, edit resets, sign exact version, isolation', async () => {
  const db = makeDb();
  const env = makeEnv(db);
  const buyer = await auth('buyer-eg', 'EG');
  const seller = await auth('seller-eg', 'EG');
  const stranger = await auth('buyer-eg2', 'EG');
  const saBuyer = await auth('buyer-sa', 'SA');

  const tpl = await bodyOf(await call(env, '/api/listings/lst-eg-1/inspection-template', { headers: buyer }));
  assert.equal(tpl.status, 200);
  assert.equal(tpl.body.template, 'cars');
  assert.equal(tpl.body.items.length, 6);
  // Foreign listing template is an indistinguishable 404.
  assert.equal((await bodyOf(await call(env, '/api/listings/lst-eg-1/inspection-template', { headers: saBuyer }))).status, 404);
  // Country switch attempt is 409, never a silent move.
  assert.equal((await bodyOf(await call(env, '/api/listings/lst-eg-1/inspection-template?country_code=SA', { headers: buyer }))).status, 409);

  const created = await bodyOf(await call(env, '/api/listings/lst-eg-1/inspections',
    jsonInit(buyer, {
      counterparty_id: 'seller-eg', answers: CAR_ANSWERS,
      notes: 'فحص عند المعاينة', client_inspection_id: 'ci-test-0001',
    })));
  assert.equal(created.status, 201);
  assert.equal(created.body.status, 'pending_signatures');
  assert.equal(created.body.my_signed, true);
  assert.deepEqual(created.body.signed_by, ['buyer-eg']);
  assert.equal(created.body.signature_kind, 'in_app_acknowledgement');
  const id = created.body.id;

  // Dedupe: same client id + payload replays; different listing conflicts.
  const replay = await bodyOf(await call(env, '/api/listings/lst-eg-1/inspections',
    jsonInit(buyer, {
      counterparty_id: 'seller-eg', answers: CAR_ANSWERS,
      client_inspection_id: 'ci-test-0001',
    })));
  assert.equal(replay.status, 200);
  assert.equal(replay.body.id, id);
  assert.equal(replay.body.idempotent_replay, true);
  assert.equal((await bodyOf(await call(env, '/api/listings/lst-eg-2/inspections',
    jsonInit(buyer, {
      counterparty_id: 'seller-eg', answers: CAR_ANSWERS,
      client_inspection_id: 'ci-test-0001',
    })))).status, 409);
  // Incomplete answers and cross-country counterparty are rejected.
  assert.equal((await bodyOf(await call(env, '/api/listings/lst-eg-1/inspections',
    jsonInit(buyer, { counterparty_id: 'seller-eg', answers: { papers_match: 'pass' } })))).status, 422);
  assert.equal((await bodyOf(await call(env, '/api/listings/lst-eg-1/inspections',
    jsonInit(seller, { counterparty_id: 'buyer-sa', answers: CAR_ANSWERS })))).status, 404);

  // Non-party and foreign reads are 404.
  assert.equal((await bodyOf(await call(env, `/api/inspections/${id}`, { headers: stranger }))).status, 404);
  assert.equal((await bodyOf(await call(env, `/api/inspections/${id}`, { headers: saBuyer }))).status, 404);
  const mine = await bodyOf(await call(env, '/api/inspections/mine', { headers: seller }));
  assert.equal(mine.body.items.length, 1);

  // Seller edits -> v2, only seller signed; buyer must sign v2 exactly.
  const edited = await bodyOf(await call(env, `/api/inspections/${id}`,
    jsonInit(seller, { answers: { ...CAR_ANSWERS, body_paint: 'pass' }, notes: 'تم الإصلاح' }, 'PUT')));
  assert.equal(edited.status, 200);
  assert.equal(edited.body.version, 2);
  assert.deepEqual(edited.body.signed_by, ['seller-eg']);
  const staleSign = await bodyOf(await call(env, `/api/inspections/${id}/respond`,
    jsonInit(buyer, { action: 'sign', version: 1, content_hash: created.body.content_hash })));
  assert.equal(staleSign.status, 409);
  const signed = await bodyOf(await call(env, `/api/inspections/${id}/respond`,
    jsonInit(buyer, { action: 'sign', version: 2, content_hash: edited.body.content_hash })));
  assert.equal(signed.status, 200);
  assert.equal(signed.body.status, 'completed');
  assert.deepEqual(signed.body.signed_by, ['buyer-eg', 'seller-eg']);
  // Terminal: further responds conflict.
  assert.equal((await bodyOf(await call(env, `/api/inspections/${id}/respond`,
    jsonInit(seller, { action: 'cancel' })))).status, 409);
  // Notification inbox row for the counterparty exists.
  const notes = db.prepare("SELECT COUNT(*) AS n FROM notifications WHERE kind='inspection_checklist'").get();
  assert.ok(notes.n >= 2);
});

test('buy-requests: create+backfill, list/mine, respond dedupe, matches, alerts, close, delete, isolation', async () => {
  const db = makeDb();
  const env = makeEnv(db);
  const buyer = await auth('buyer-eg', 'EG');
  const seller = await auth('seller-eg', 'EG');
  const saBuyer = await auth('buyer-sa', 'SA');

  const created = await bodyOf(await call(env, '/api/buy-requests',
    jsonInit(buyer, {
      title: 'مطلوب النترا بحالة ممتازة', category: 'cars',
      keywords: ['النترا'], budget_max: 600000, condition: 'used',
      city_id: 'city-cairo', client_request_id: 'cr-test-0001',
    })));
  assert.equal(created.status, 201);
  assert.equal(created.body.status, 'open');
  assert.equal(created.body.budget_max_minor, 60000000);
  assert.equal(created.body.alerts_enabled, true);
  const id = created.body.id;
  const replay = await bodyOf(await call(env, '/api/buy-requests',
    jsonInit(buyer, {
      title: 'مطلوب النترا بحالة ممتازة', category: 'cars',
      client_request_id: 'cr-test-0001',
    })));
  assert.equal(replay.status, 200);
  assert.equal(replay.body.id, id);
  // Bad category / budget range / foreign city are 422.
  assert.equal((await bodyOf(await call(env, '/api/buy-requests',
    jsonInit(buyer, { title: 'طلب شراء تجريبي', category: 'nope' })))).status, 422);
  assert.equal((await bodyOf(await call(env, '/api/buy-requests',
    jsonInit(buyer, {
      title: 'طلب شراء تجريبي', category: 'cars', budget_min: 10, budget_max: 5,
    })))).status, 422);
  assert.equal((await bodyOf(await call(env, '/api/buy-requests',
    jsonInit(buyer, {
      title: 'طلب شراء تجريبي', category: 'cars', city_id: 'city-riyadh',
    })))).status, 422);

  // Backfill matched the Elantra listing silently.
  const matches = await bodyOf(await call(env, `/api/buy-requests/${id}/matches`, { headers: buyer }));
  assert.equal(matches.status, 200);
  assert.ok(matches.body.items.some((m) => m.listing_id === 'lst-eg-1'));
  // Matches are owner-only.
  assert.equal((await bodyOf(await call(env, `/api/buy-requests/${id}/matches`, { headers: seller }))).status, 404);

  // Same-market list sees it; SA list does not; alerts private.
  const list = await bodyOf(await call(env, '/api/buy-requests?category=cars', { headers: seller }));
  assert.ok(Array.isArray(list.body));
  assert.ok(list.body.some((r) => r.id === id && !('alerts_enabled' in r)));
  const saList = await bodyOf(await call(env, '/api/buy-requests', { headers: saBuyer }));
  assert.ok(!saList.body.some((r) => r.id === id));
  const mine = await bodyOf(await call(env, '/api/buy-requests/mine', { headers: buyer }));
  assert.equal(mine.body.length, 1);

  // Respond: own request 422, foreign 404, duplicate 409, replay 200.
  assert.equal((await bodyOf(await call(env, `/api/buy-requests/${id}/respond`,
    jsonInit(buyer, { message: 'عندي العربية' })))).status, 422);
  assert.equal((await bodyOf(await call(env, `/api/buy-requests/${id}/respond`,
    jsonInit(saBuyer, { message: 'عندي العربية' })))).status, 404);
  const responded = await bodyOf(await call(env, `/api/buy-requests/${id}/respond`,
    jsonInit(seller, {
      message: 'النترا متاحة للمعاينة', listing_id: 'lst-eg-1',
      client_response_id: 'cresp-test-01',
    })));
  assert.equal(responded.status, 201);
  const respReplay = await bodyOf(await call(env, `/api/buy-requests/${id}/respond`,
    jsonInit(seller, {
      message: 'النترا متاحة للمعاينة', listing_id: 'lst-eg-1',
      client_response_id: 'cresp-test-01',
    })));
  assert.equal(respReplay.status, 200);
  assert.equal(respReplay.body.id, responded.body.id);
  assert.equal((await bodyOf(await call(env, `/api/buy-requests/${id}/respond`,
    jsonInit(seller, { message: 'رد ثان' })))).status, 409);
  // Offering someone else's listing is 403.
  const other = await auth('seller-eg2', 'EG');
  assert.equal((await bodyOf(await call(env, `/api/buy-requests/${id}/respond`,
    jsonInit(other, { message: 'عرض', listing_id: 'lst-eg-1' })))).status, 403);

  const alerts = await bodyOf(await call(env, `/api/buy-requests/${id}/alerts`,
    jsonInit(buyer, { alerts_enabled: false }, 'PUT')));
  assert.equal(alerts.status, 200);
  assert.equal(alerts.body.alerts_enabled, false);
  assert.equal((await bodyOf(await call(env, `/api/buy-requests/${id}/alerts`,
    jsonInit(seller, { alerts_enabled: true }, 'PUT')))).status, 404);

  const closed = await bodyOf(await call(env, `/api/buy-requests/${id}/close`,
    jsonInit(buyer, {})));
  assert.equal(closed.body.status, 'closed');
  assert.equal((await bodyOf(await call(env, `/api/buy-requests/${id}/close`,
    jsonInit(buyer, {})))).status, 404);
  const deleted = await bodyOf(await call(env, `/api/buy-requests/${id}`,
    { method: 'DELETE', headers: buyer }));
  assert.equal(deleted.body.success, true);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM buy_request_responses').get().n, 0);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM buy_request_matches').get().n, 0);
});

test('barter: public browse filters, matches scoring, swap chains, isolation', async () => {
  const env = makeEnv(makeDb());
  const buyer = await auth('buyer-eg', 'EG');
  const browse = await bodyOf(await call(env, '/api/barter/listings?country=EG&want_category=phones'));
  assert.equal(browse.status, 200);
  assert.ok(browse.body.items.every((i) => i.barter?.want_category === 'phones'));
  assert.ok(!browse.body.items.some((i) => i.id === 'bar-sa-1'));
  assert.equal((await bodyOf(await call(env, '/api/barter/listings?country=EG&have_category=nope'))).status, 422);

  const matches = await bodyOf(await call(env,
    '/api/barter/matches?listing_id=bar-eg-mine', { headers: buyer }));
  assert.equal(matches.status, 200);
  assert.equal(matches.body.have_category, 'phones');
  assert.equal(matches.body.want_category, 'cars');
  assert.ok(matches.body.items.some((i) => i.id === 'bar-eg-direct'));
  assert.ok(!matches.body.items.some((i) => i.id === 'bar-sa-1'));
  assert.ok(matches.body.items.every((i) => i.match_score >= 1));
  // Someone else's listing as the match base is 404.
  const seller = await auth('seller-eg', 'EG');
  assert.equal((await bodyOf(await call(env,
    '/api/barter/matches?listing_id=bar-eg-mine', { headers: seller }))).status, 404);
  assert.equal((await bodyOf(await call(env,
    '/api/barter/matches?have_category=phones', { headers: buyer }))).status, 422);

  const chains = await bodyOf(await call(env,
    '/api/barter/swap-chains?listing_id=bar-eg-mine', { headers: buyer }));
  assert.equal(chains.status, 200);
  assert.ok(chains.body.chains.some((c) =>
    c.listing_ids.join(',') === 'bar-eg-b,bar-eg-c'));
  // Direct 2-swap is not a chain leg.
  assert.ok(!chains.body.chains.some((c) => c.listing_ids.includes('bar-eg-direct')));
});

test('bundle offers: create/dedupe/one-open, counter, accept reverify, preset', async () => {
  const db = makeDb();
  const env = makeEnv(db);
  const buyer = await auth('buyer-eg', 'EG');
  const seller = await auth('seller-eg', 'EG');
  const saBuyer = await auth('buyer-sa', 'SA');

  const created = await bodyOf(await call(env, '/api/bundle-offers',
    jsonInit(buyer, {
      listing_ids: ['lst-eg-1', 'lst-eg-2'], discount_percent: 10,
      client_bundle_id: 'cb-test-0001',
    })));
  assert.equal(created.status, 201);
  assert.equal(created.body.subtotal_minor, 90000000);
  assert.equal(created.body.total_minor, 81000000);
  assert.equal(created.body.payment, 'offline_between_parties');
  const id = created.body.id;
  const replay = await bodyOf(await call(env, '/api/bundle-offers',
    jsonInit(buyer, {
      listing_ids: ['lst-eg-2', 'lst-eg-1'], discount_percent: 10,
      client_bundle_id: 'cb-test-0001',
    })));
  assert.equal(replay.status, 200);
  assert.equal(replay.body.id, id);
  // One open bundle on the same set (new client id) conflicts.
  assert.equal((await bodyOf(await call(env, '/api/bundle-offers',
    jsonInit(buyer, {
      listing_ids: ['lst-eg-1', 'lst-eg-2'], discount_percent: 15,
    })))).status, 409);
  // Mixed sellers / foreign listing / own listings rejected.
  assert.equal((await bodyOf(await call(env, '/api/bundle-offers',
    jsonInit(buyer, { listing_ids: ['lst-eg-1', 'lst-eg-3'], discount_percent: 10 })))).status, 422);
  assert.equal((await bodyOf(await call(env, '/api/bundle-offers',
    jsonInit(saBuyer, { listing_ids: ['lst-eg-1', 'lst-eg-2'], discount_percent: 10 })))).status, 404);
  assert.equal((await bodyOf(await call(env, '/api/bundle-offers',
    jsonInit(seller, { listing_ids: ['lst-eg-1', 'lst-eg-2'], discount_percent: 10 })))).status, 422);

  const mineSeller = await bodyOf(await call(env, '/api/bundle-offers/mine?role=seller', { headers: seller }));
  assert.equal(mineSeller.body.items.length, 1);
  // Buyer cannot accept own pending offer; seller counters at 5%.
  assert.equal((await bodyOf(await call(env, `/api/bundle-offers/${id}/respond`,
    jsonInit(buyer, { action: 'accept' })))).status, 403);
  const countered = await bodyOf(await call(env, `/api/bundle-offers/${id}/respond`,
    jsonInit(seller, { action: 'counter', counter_discount_percent: 5 })));
  assert.equal(countered.body.status, 'countered');
  assert.equal(countered.body.total_minor, 85500000);
  const accepted = await bodyOf(await call(env, `/api/bundle-offers/${id}/respond`,
    jsonInit(buyer, { action: 'accept' })));
  assert.equal(accepted.body.status, 'accepted');
  assert.equal(accepted.body.agreed_total_minor, 85500000);

  // Reprice voids a later acceptance.
  const second = await bodyOf(await call(env, '/api/bundle-offers',
    jsonInit(buyer, { listing_ids: ['lst-eg-1', 'lst-eg-2'], discount_percent: 20 })));
  assert.equal(second.status, 201);
  db.prepare("UPDATE listings SET price_minor = price_minor + 100 WHERE id = 'lst-eg-1'").run();
  assert.equal((await bodyOf(await call(env, `/api/bundle-offers/${second.body.id}/respond`,
    jsonInit(seller, { action: 'accept' })))).status, 409);
  const cancelled = await bodyOf(await call(env, `/api/bundle-offers/${second.body.id}/respond`,
    jsonInit(buyer, { action: 'cancel' })));
  assert.equal(cancelled.body.status, 'cancelled');

  // Preset tiers: non-decreasing 2/3/5 only; public read applies.
  assert.equal((await bodyOf(await call(env, '/api/seller/bundle-preset',
    jsonInit(seller, { tiers: { 2: 10, 3: 5 } }, 'PUT')))).status, 422);
  const preset = await bodyOf(await call(env, '/api/seller/bundle-preset',
    jsonInit(seller, { tiers: { 2: 5, 3: 10, 5: 15 } }, 'PUT')));
  assert.equal(preset.status, 200);
  const read = await bodyOf(await call(env, '/api/sellers/seller-eg/bundle-preset?country=EG&items=4'));
  assert.equal(read.body.applicable_discount_pct, 10);
  const foreign = await bodyOf(await call(env, '/api/sellers/seller-eg/bundle-preset?country=SA&items=4'));
  assert.deepEqual(foreign.body.tiers, {});
});

test('seller offers: mine/respond roles, accept folds to offer ledger, expiry', async () => {
  const db = makeDb();
  const env = makeEnv(db);
  const buyer = await auth('buyer-eg', 'EG');
  const seller = await auth('seller-eg', 'EG');
  const now = Date.now();
  const insertOffer = (id, expiresAt) => db.prepare(
    'INSERT INTO seller_offers (id,country_code,listing_id,listing_title,seller_id,buyer_id,amount_minor,asking_price_minor,discount_percent,currency_code,message,status,source,history_json,expires_at,created_at,updated_at) ' +
    "VALUES (?, 'EG', 'lst-eg-1', 'النترا', 'seller-eg', 'buyer-eg', 45000000, 50000000, 10, 'EGP', '', 'pending', 'interested', '[]', ?, ?, ?)",
  ).run(id, expiresAt, now, now);
  insertOffer('so-1', now + DAY);
  const mine = await bodyOf(await call(env, '/api/seller-offers/mine?role=buyer', { headers: buyer }));
  assert.equal(mine.body.items.length, 1);
  assert.equal(mine.body.items[0].amount, 450000);
  // Seller cannot accept own offer; buyer accepts -> ledger fold.
  assert.equal((await bodyOf(await call(env, '/api/seller-offers/so-1/respond',
    jsonInit(seller, { action: 'accept' })))).status, 403);
  const accepted = await bodyOf(await call(env, '/api/seller-offers/so-1/respond',
    jsonInit(buyer, { action: 'accept' })));
  assert.equal(accepted.body.status, 'accepted');
  const ledger = db.prepare(
    "SELECT COUNT(*) AS n FROM listing_offers WHERE status='accepted' AND buyer_id='buyer-eg'",
  ).get();
  assert.equal(ledger.n, 1);
  // Expired pending offer lazily expires and cannot be answered.
  insertOffer('so-2', now - 1000);
  const mine2 = await bodyOf(await call(env, '/api/seller-offers/mine', { headers: buyer }));
  assert.equal(mine2.body.items.find((i) => i.id === 'so-2').status, 'expired');
  assert.equal((await bodyOf(await call(env, '/api/seller-offers/so-2/respond',
    jsonInit(buyer, { action: 'accept' })))).status, 409);
  // Seller cancel works on a fresh offer (cancelled status exists).
  insertOffer('so-3', now + DAY);
  const cancelled = await bodyOf(await call(env, '/api/seller-offers/so-3/respond',
    jsonInit(seller, { action: 'cancel' })));
  assert.equal(cancelled.body.status, 'cancelled');
});

test('rental: create/dedupe, accept overlap claim, handover+return photos private, isolation', async () => {
  const db = makeDb();
  const env = makeEnv(db);
  const renter = await auth('buyer-eg', 'EG');
  const renter2 = await auth('buyer-eg2', 'EG');
  const owner = await auth('seller-eg', 'EG');
  const saBuyer = await auth('buyer-sa', 'SA');
  const start = dateOnly(2);
  const end = dateOnly(4);

  const created = await bodyOf(await call(env, '/api/listings/rent-eg-1/rental-requests',
    jsonInit(renter, { start_date: start, end_date: end, client_rental_id: 'crent-test-01' })));
  assert.equal(created.status, 201);
  assert.equal(created.body.days, 3);
  assert.equal(created.body.total_estimate_minor, 450000);
  assert.equal(created.body.deposit_held_by_platform, false);
  const id = created.body.id;
  const replay = await bodyOf(await call(env, '/api/listings/rent-eg-1/rental-requests',
    jsonInit(renter, { start_date: start, end_date: end, client_rental_id: 'crent-test-01' })));
  assert.equal(replay.body.id, id);
  // Duplicate open period without client id conflicts; past dates 422;
  // standard listing is 404; foreign renter 404.
  assert.equal((await bodyOf(await call(env, '/api/listings/rent-eg-1/rental-requests',
    jsonInit(renter, { start_date: start, end_date: end })))).status, 409);
  assert.equal((await bodyOf(await call(env, '/api/listings/rent-eg-1/rental-requests',
    jsonInit(renter2, { start_date: dateOnly(-1), end_date: end })))).status, 422);
  assert.equal((await bodyOf(await call(env, '/api/listings/lst-eg-1/rental-requests',
    jsonInit(renter, { start_date: start, end_date: end })))).status, 404);
  assert.equal((await bodyOf(await call(env, '/api/listings/rent-eg-1/rental-requests',
    jsonInit(saBuyer, { start_date: start, end_date: end })))).status, 404);

  // Second renter overlaps; owner accepts first, second accept 409s
  // inside the atomic claim.
  const second = await bodyOf(await call(env, '/api/listings/rent-eg-1/rental-requests',
    jsonInit(renter2, { start_date: dateOnly(3), end_date: dateOnly(5) })));
  assert.equal(second.status, 201);
  assert.equal((await bodyOf(await call(env, `/api/rental-requests/${id}/respond`,
    jsonInit(renter, { action: 'accept' })))).status, 403);
  const accepted = await bodyOf(await call(env, `/api/rental-requests/${id}/respond`,
    jsonInit(owner, { action: 'accept' })));
  assert.equal(accepted.body.status, 'accepted');
  assert.equal((await bodyOf(await call(env, `/api/rental-requests/${second.body.id}/respond`,
    jsonInit(owner, { action: 'accept' })))).status, 409);

  // Handover: min 2 photos; renter media verified, owner urls;
  // photos private to taker (other side sees count only).
  assert.equal((await bodyOf(await call(env, `/api/rental-requests/${id}/handover`,
    jsonInit(renter, { photo_media_ids: ['med-b1'] })))).status, 422);
  assert.equal((await bodyOf(await call(env, `/api/rental-requests/${id}/handover`,
    jsonInit(renter, { photo_media_ids: ['med-s1', 'med-s2'] })))).status, 422);
  const hand1 = await bodyOf(await call(env, `/api/rental-requests/${id}/handover`,
    jsonInit(renter, { photo_media_ids: ['med-b1', 'med-b2'] })));
  assert.equal(hand1.body.status, 'handover_pending');
  assert.deepEqual(hand1.body.handover.my_photo_urls, ['media:med-b1', 'media:med-b2']);
  const handReplay = await bodyOf(await call(env, `/api/rental-requests/${id}/handover`,
    jsonInit(renter, { photo_media_ids: ['med-b1', 'med-b2'] })));
  assert.equal(handReplay.body.idempotent_replay, true);
  const hand2 = await bodyOf(await call(env, `/api/rental-requests/${id}/handover`,
    jsonInit(owner, { photo_media_ids: ['med-s1', 'med-s2'] })));
  assert.equal(hand2.body.status, 'active');
  assert.equal(hand2.body.handover.other_photo_count, 2);
  assert.ok(!JSON.stringify(hand2.body).includes('med-b1'));

  const ret1 = await bodyOf(await call(env, `/api/rental-requests/${id}/return`,
    jsonInit(owner, { photo_urls: ['https://cdn.example.invalid/a.jpg', 'https://cdn.example.invalid/b.jpg'] })));
  assert.equal(ret1.body.status, 'return_pending');
  const ret2 = await bodyOf(await call(env, `/api/rental-requests/${id}/return`,
    jsonInit(renter, { photo_media_ids: ['med-b1', 'med-b2'] })));
  assert.equal(ret2.body.status, 'completed');
  const mine = await bodyOf(await call(env, '/api/rental-requests/mine', { headers: owner }));
  assert.equal(mine.body.items.length, 2);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM notifications WHERE kind='rental_update'").get().n >= 4, true);
});

test('reservations: mine/respond lifecycle, one live hold claim, complete sells', async () => {
  const db = makeDb();
  const env = makeEnv(db);
  const buyer = await auth('buyer-eg', 'EG');
  const buyer2 = await auth('buyer-eg2', 'EG');
  const seller = await auth('seller-eg', 'EG');
  const saBuyer = await auth('buyer-sa', 'SA');
  const now = Date.now();
  const insertRes = (id, buyerId, listingId) => db.prepare(
    'INSERT INTO listing_reservations (id,country_code,listing_id,buyer_id,seller_id,hold_hours,message,status,expires_at,created_at,updated_at,listing_title,history_json) ' +
    "VALUES (?, 'EG', ?, ?, 'seller-eg', 24, '', 'requested', ?, ?, ?, '', '[]')",
  ).run(id, listingId, buyerId, now + 48 * 3600_000, now, now);
  insertRes('res-1', 'buyer-eg', 'lst-eg-1');
  insertRes('res-2', 'buyer-eg2', 'lst-eg-1');

  const mine = await bodyOf(await call(env, '/api/reservations/mine', { headers: seller }));
  assert.equal(mine.body.items.length, 2);
  assert.equal(mine.body.items[0].listing_title, 'النترا ممتازة');
  // Buyer cannot accept; foreign party 404.
  assert.equal((await bodyOf(await call(env, '/api/reservations/res-1/respond',
    jsonInit(buyer, { action: 'accept' })))).status, 403);
  assert.equal((await bodyOf(await call(env, '/api/reservations/res-1/respond',
    jsonInit(saBuyer, { action: 'accept' })))).status, 404);
  const accepted = await bodyOf(await call(env, '/api/reservations/res-1/respond',
    jsonInit(seller, { action: 'accept' })));
  assert.equal(accepted.body.status, 'reserved');
  // Second accept for the same listing loses the atomic claim.
  assert.equal((await bodyOf(await call(env, '/api/reservations/res-2/respond',
    jsonInit(seller, { action: 'accept' })))).status, 409);
  const rejected = await bodyOf(await call(env, '/api/reservations/res-2/respond',
    jsonInit(seller, { action: 'reject' })));
  assert.equal(rejected.body.status, 'rejected');
  // Complete marks the listing sold.
  const completed = await bodyOf(await call(env, '/api/reservations/res-1/respond',
    jsonInit(seller, { action: 'complete' })));
  assert.equal(completed.body.status, 'completed');
  assert.equal(db.prepare("SELECT status FROM listings WHERE id='lst-eg-1'").get().status, 'sold');
  // Buyer cancel path on a fresh hold.
  insertRes('res-3', 'buyer-eg', 'lst-eg-2');
  await call(env, '/api/reservations/res-3/respond', jsonInit(seller, { action: 'accept' }));
  const cancelled = await bodyOf(await call(env, '/api/reservations/res-3/respond',
    jsonInit(buyer, { action: 'cancel' })));
  assert.equal(cancelled.body.status, 'cancelled');
  void buyer2;
});

test('country isolation triggers: cross-country rows cannot be written directly', () => {
  const db = makeDb();
  const now = Date.now();
  assert.throws(() => db.prepare(
    'INSERT INTO buy_requests (id,country_code,user_id,title,category_slug,currency_code,status,expires_at,created_at,updated_at) ' +
    "VALUES ('x1','SA','buyer-eg','طلب عابر للدول','cars','SAR','open',?,?,?)",
  ).run(now + DAY, now, now), /country_isolation/);
  assert.throws(() => db.prepare(
    'INSERT INTO bundle_offers (id,country_code,buyer_id,seller_id,listing_ids_json,currency_code,subtotal_minor,discount_percent,discount_amount_minor,total_minor,status,open_key,expires_at,created_at,updated_at) ' +
    "VALUES ('x2','EG','buyer-eg','seller-sa','[]','EGP',1000,10,100,900,'pending','k',?,?,?)",
  ).run(now + DAY, now, now), /country_isolation/);
  assert.throws(() => db.prepare(
    'INSERT INTO rental_requests (id,country_code,listing_id,renter_id,owner_id,start_date,end_date,days,price_per_day_minor,total_estimate_minor,currency_code,status,created_at,updated_at) ' +
    "VALUES ('x3','EG','lst-sa-1','buyer-eg','seller-sa','2027-01-01','2027-01-02',2,100,200,'SAR','requested',?,?)",
  ).run(now, now), /country_isolation/);
});

test('buy-requests: exact duplicate open request returns existing, differing budget creates new', async () => {
  const db = makeDb();
  const env = makeEnv(db);
  const buyer = await auth('buyer-eg', 'EG');
  const payload = {
    title: 'مطلوب كامري 2020', category: 'cars', condition: 'used',
    budget_max: 900000, city_id: 'city-cairo',
  };
  const first = await bodyOf(await call(env, '/api/buy-requests',
    jsonInit(buyer, payload)));
  assert.equal(first.status, 201);
  // Zero-result CTA re-tap (web or mobile, no client id): same words,
  // same everything -> the existing open request, no twin row.
  const again = await bodyOf(await call(env, '/api/buy-requests',
    jsonInit(buyer, { ...payload, title: ' مطلوب كامري 2020 ' })));
  assert.equal(again.status, 200);
  assert.equal(again.body.id, first.body.id);
  assert.equal(again.body.duplicate, true);
  const rows = db.prepare(
    "SELECT COUNT(*) AS n FROM buy_requests WHERE user_id = 'buyer-eg'",
  ).get();
  assert.equal(rows.n, 1);
  // A differing budget is a genuinely different demand: new request.
  const different = await bodyOf(await call(env, '/api/buy-requests',
    jsonInit(buyer, { ...payload, budget_max: 700000 })));
  assert.equal(different.status, 201);
  assert.notEqual(different.body.id, first.body.id);
});
