// S32b contract tests (U-082/U-083): the 11 client contracts that
// existed only in Python now run on Workers/D1 (migration 0067) —
// free entities (directory/mine/page/members/attach), free/giveaway
// section + claim pledge, meetup checklist — plus the giveaway
// create gate on both listing-create paths. Real SQLite + every
// real migration + D1 shim, through the real router.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { handleRequest } from '../src/index.ts';
import { normalizeArabic } from '../src/logic.mjs';
import { signSessionJwt, sha256Hex } from '../src/auth.mjs';
import {
  entityCan, giveawayPublicBlock, inspectionTemplate,
  meetingPointsPayload, relistBlocked, validateEntity,
  validateGiveaway,
} from '../src/s32b-free.mjs';

const KEY = 'test-signing-key-s32b-free-entities-suite';
let currentDb = null;
async function mintSession(sub, country, role = 'user') {
  const sid = crypto.randomUUID();
  const now = Date.now();
  const tok = await signSessionJwt({ sub, country, role, sid }, KEY,
    { nowMs: now });
  try {
    currentDb?.prepare(
      'INSERT INTO sessions (id,user_id,token_hash,refresh_hash,created_at,last_used_at,expires_at) VALUES (?,?,?,?,?,?,?)',
    ).run(sid, sub, await sha256Hex(tok),
      await sha256Hex(tok + ':refresh'), now, now, now + 86400000);
  } catch { /* ghost user */ }
  return tok;
}
const req = (path, init) => new Request(`https://api.invalid${path}`, init);
function d1Shim(db) {
  return {
    prepare(sql) {
      const stmt = db.prepare(sql);
      const wrap = (values) => ({
        bind: (...more) => wrap([...values, ...more]),
        async all() {
          return {
            results: stmt.all(...values.map((v) => v ?? null))
              .map((r) => ({ ...r })),
          };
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
  const migDir = new URL('../migrations/', import.meta.url);
  for (const file of readdirSync(migDir)
    .filter((f) => f.endsWith('.sql')).sort()) {
    db.exec(readFileSync(
      new URL(`../migrations/${file}`, import.meta.url), 'utf8'));
  }
  const now = Date.now();
  const ins = (sql, ...v) => db.prepare(sql).run(...v);
  ins("INSERT OR IGNORE INTO countries VALUES ('EG','مصر','Egypt','EGP','+20',1,1,?,?)", now, now);
  ins("INSERT OR IGNORE INTO countries VALUES ('SA','السعودية','Saudi Arabia','SAR','+966',1,0,?,?)", now, now);
  for (const [id, cc, slug, parent] of [
    ['cat-eg-furniture', 'EG', 'furniture', null],
    ['cat-eg-sofas', 'EG', 'sofas', 'cat-eg-furniture'],
    ['cat-eg-cars', 'EG', 'cars', null],
    ['cat-eg-livestock', 'EG', 'livestock', null],
    ['cat-sa-furniture', 'SA', 'furniture', null],
  ]) {
    ins('INSERT INTO categories (id,country_code,parent_id,slug,name_ar,created_at,updated_at) VALUES (?,?,?,?,?,?,?)',
      id, cc, parent, slug, slug, now, now);
  }
  for (const [id, cc, slug, name] of [
    ['city-cairo', 'EG', 'cairo', 'القاهرة'],
    ['city-giza', 'EG', 'giza', 'الجيزة'],
    ['city-riyadh', 'SA', 'riyadh', 'الرياض'],
  ]) {
    ins("INSERT INTO locations (id,country_code,parent_id,level,slug,name_ar,created_at,updated_at) VALUES (?,?,NULL,'adm1',?,?,?,?)",
      `region-${id}`, cc, `region-${id}`, `region-${id}`, now, now);
    ins("INSERT INTO locations (id,country_code,parent_id,level,slug,name_ar,created_at,updated_at) VALUES (?,?,?,'adm2',?,?,?,?)",
      id, cc, `region-${id}`, slug, name, now, now);
  }
  for (const [id, cc, name] of [
    ['owner-eg', 'EG', 'مالك'], ['member-eg', 'EG', 'عضو'],
    ['manager-eg', 'EG', 'مشرف'], ['invitee-eg', 'EG', 'مدعو'],
    ['claimer-eg', 'EG', 'مستلم'], ['giver-eg', 'EG', 'معطي'],
    ['outsider-eg', 'EG', 'خارجي'], ['owner-sa', 'SA', 'مالك سعودي'],
  ]) {
    ins('INSERT INTO users (id,country_code,display_name,role,created_at,updated_at) VALUES (?,?,?,?,?,?)',
      id, cc, name, 'user', now, now);
  }
  return db;
}
function seedListing(db, over = {}) {
  const now = Date.now();
  const row = {
    id: 'eg-1', country_code: 'EG', seller_id: 'giver-eg',
    category_id: 'cat-eg-sofas', city_id: 'city-cairo',
    region_id: 'region-city-cairo', title: 'كنبة مجانية بحالة جيدة',
    description: 'كنبة نظيفة للاستلام من القاهرة',
    status: 'active', currency_code: 'EGP', price_minor: 0,
    price_type: 'free', condition: 'used',
    giveaway_kind: 'giveaway', giveaway_state: 'available',
    giveaway_condition: 'good', entity_id: null,
    created_at: now - 3600000, ...over,
  };
  db.prepare(
    'INSERT INTO listings (id,country_code,seller_id,category_id,city_id,region_id,slug,title,description,' +
    'title_norm,desc_norm,price_minor,currency_code,price_type,condition,status,attrs_json,sort_at,published_at,' +
    'expires_at,created_at,updated_at,entity_id,giveaway_kind,giveaway_state,giveaway_condition) ' +
    'VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
  ).run(
    row.id, row.country_code, row.seller_id, row.category_id, row.city_id,
    row.region_id, row.id, row.title, row.description,
    normalizeArabic(row.title), normalizeArabic(row.description),
    row.price_minor, row.currency_code, row.price_type, row.condition,
    row.status, '{}', row.created_at, row.created_at,
    now + 86400000, row.created_at, row.created_at,
    row.entity_id, row.giveaway_kind, row.giveaway_state,
    row.giveaway_condition,
  );
  return row;
}
const envWith = (db) => ({
  DB: d1Shim(db), SESSION_SIGNING_KEY: KEY, DEFAULT_COUNTRY: 'EG',
  R2_PUBLIC_BASE_URL: 'https://media.shaary.test',
});
const auth = async (sub, country) => ({
  authorization: `Bearer ${await mintSession(sub, country)}`,
  'content-type': 'application/json',
});
const call = (env, path, init) => handleRequest(req(path, init), env);
const send = async (env, path, sub, cc, body, method = 'POST') =>
  call(env, path, {
    method, headers: await auth(sub, cc),
    body: body === undefined ? undefined : JSON.stringify(body),
  });
const get = async (env, path, sub, cc) => call(env, path, {
  headers: sub ? await auth(sub, cc) : {},
});
const jsonOf = async (res) => JSON.parse(await res.text());

test('pure: entity/giveaway validation, roles, relist, meeting points, checklists', () => {
  assert.equal(validateEntity(
    { kind: 'showroom', name: 'معرض النور', plan: 'pro' }).code,
    'entity_free_only');
  assert.equal(validateEntity({ kind: 'mall', name: 'x y z' }).code,
    'entity_kind_invalid');
  assert.equal(validateEntity(
    { kind: 'store', name: 'متجر', categories: ['nope'] },
    new Set(['furniture'])).code, 'entity_category_invalid');
  assert.equal(validateEntity(
    { kind: 'agency', name: 'وكالة النور', categories: ['furniture'] },
    new Set(['furniture'])).ok, true);
  assert.equal(entityCan('owner', 'delete'), true);
  assert.equal(entityCan('manager', 'invite'), true);
  assert.equal(entityCan('manager', 'delete'), false);
  assert.equal(entityCan('member', 'attach'), true);
  assert.equal(entityCan('member', 'invite'), false);
  assert.equal(entityCan(null, 'attach'), false);

  const gw = { kind: 'reuse', condition: 'good', no_resale_pledge: true };
  assert.equal(validateGiveaway(gw, 'furniture').ok, true);
  assert.equal(validateGiveaway(gw, 'cars').code,
    'giveaway_category_not_allowed');
  assert.equal(validateGiveaway({ ...gw, no_resale_pledge: false },
    'furniture').code, 'giveaway_pledge_required');
  assert.equal(validateGiveaway(gw, 'furniture', 'كنبة',
    'ادفع مبلغ بسيط').code, 'giveaway_money_demand');
  assert.equal(validateGiveaway({ ...gw, condition: '' },
    'furniture').code, 'giveaway_condition_required');
  assert.equal(relistBlocked('كنبة مجانية!', ['كنبه مجانيه']), true);
  assert.equal(relistBlocked('طاولة', ['كنبة']), false);

  const points = meetingPointsPayload('EG');
  assert.equal(points.points.length, 8);
  assert.equal(points.verified_places, false);
  assert.equal(points.protection_claim, false);
  assert.ok(points.disclaimer_ar.length > 20);
  assert.ok(points.disclaimer_en.length > 20);

  // Every real taxonomy category has its own checklist; only
  // auctions/all fall back to generic by design.
  const taxonomy = ['cars', 'realestate', 'phones', 'electronics',
    'jobs', 'services', 'furniture', 'livestock', 'personal',
    'beauty_health', 'kids', 'games', 'sports', 'garden', 'books',
    'food', 'business', 'equipment', 'tickets_events'];
  for (const cat of taxonomy) {
    const t = inspectionTemplate(cat);
    assert.notEqual(t.template, 'generic', cat);
    assert.ok(t.items.length >= 3, cat);
    assert.ok(t.items.every((i) => i.label_ar && i.label_en), cat);
  }
  assert.equal(inspectionTemplate('auctions').template, 'generic');

  // Label only for an intentional zero.
  assert.equal(giveawayPublicBlock({
    giveaway_kind: 'giveaway', giveaway_state: 'available',
    giveaway_condition: 'good', price_type: 'free', price_minor: 0,
  }).intentional_zero_price, true);
  assert.equal(giveawayPublicBlock({
    giveaway_kind: 'giveaway', price_type: 'fixed', price_minor: 100,
  }), null);
  assert.equal(giveawayPublicBlock({ price_type: 'free', price_minor: 0 }),
    null);
});

test('entities: create/directory/mine/page/members/attach/audit + isolation + caps', async () => {
  const db = makeDb(); const env = envWith(db);
  // Guest directory is public and empty; mine needs auth.
  let res = await get(env, '/api/seller-entities?country_code=EG');
  assert.equal(res.status, 200);
  assert.deepEqual((await jsonOf(res)).items, []);
  res = await get(env, '/api/seller-entities/mine?country_code=EG');
  assert.equal(res.status, 401);

  // Forbidden paid fields + contact text are refused.
  res = await send(env, '/api/seller-entities', 'owner-eg', 'EG',
    { kind: 'showroom', name: 'معرض النور', plan: 'pro', country_code: 'EG' });
  assert.equal(res.status, 422);
  assert.equal((await jsonOf(res)).code, 'entity_free_only');
  res = await send(env, '/api/seller-entities', 'owner-eg', 'EG',
    { kind: 'showroom', name: 'معرض 01001234567', country_code: 'EG' });
  assert.equal(res.status, 422);
  // Country echo that disagrees with the account: 409, no write.
  res = await send(env, '/api/seller-entities', 'owner-eg', 'EG',
    { kind: 'showroom', name: 'معرض النور', country_code: 'SA' });
  assert.equal(res.status, 409);

  res = await send(env, '/api/seller-entities', 'owner-eg', 'EG', {
    kind: 'showroom', name: 'Noor Showroom', city: 'القاهرة',
    description: 'معرض أثاث', categories: ['furniture'],
    country_code: 'EG',
  });
  assert.equal(res.status, 201, await res.clone().text());
  const entity = await jsonOf(res);
  assert.equal(entity.free, true);
  assert.equal(entity.subscription, null);
  assert.equal(entity.slug, 'noor-showroom');
  assert.equal(entity.member_count, 1);

  // Directory: EG sees it, SA does not; kind filter honest.
  res = await get(env, '/api/seller-entities?country_code=EG');
  assert.equal((await jsonOf(res)).items.length, 1);
  res = await get(env, '/api/seller-entities?country_code=SA');
  assert.equal((await jsonOf(res)).items.length, 0);
  res = await get(env, '/api/seller-entities?country_code=EG&kind=agency');
  assert.equal((await jsonOf(res)).items.length, 0);
  res = await get(env, '/api/seller-entities?country_code=EG&kind=mall');
  assert.equal(res.status, 422);

  // Page by slug + cross-country 404.
  res = await get(env, '/api/seller-entities/noor-showroom?country_code=EG');
  assert.equal(res.status, 200);
  const page = await jsonOf(res);
  assert.equal(page.members[0].role, 'owner');
  assert.deepEqual(page.listings, []);
  res = await get(env, '/api/seller-entities/noor-showroom?country_code=SA');
  assert.equal(res.status, 404);

  // Invite -> mine shows invited -> accept -> member on page.
  res = await send(env, `/api/seller-entities/${entity.id}/members`,
    'outsider-eg', 'EG', { user_id: 'member-eg', country_code: 'EG' });
  assert.equal(res.status, 403);
  res = await send(env, `/api/seller-entities/${entity.id}/members`,
    'owner-eg', 'EG',
    { user_id: 'member-eg', role: 'member', country_code: 'EG' });
  assert.equal(res.status, 201, await res.clone().text());
  res = await send(env, `/api/seller-entities/${entity.id}/members`,
    'owner-eg', 'EG', { user_id: 'member-eg', country_code: 'EG' });
  assert.equal(res.status, 409);
  res = await send(env, `/api/seller-entities/${entity.id}/members`,
    'owner-eg', 'EG', { user_id: 'owner-sa', country_code: 'EG' });
  assert.equal(res.status, 404); // foreign-country user invisible
  res = await get(env, '/api/seller-entities/mine?country_code=EG',
    'member-eg', 'EG');
  const mine = await jsonOf(res);
  assert.equal(mine.joined[0].my_status, 'invited');
  // A plain member cannot invite.
  res = await send(
    env, `/api/seller-entities/${entity.id}/members/me/respond`,
    'member-eg', 'EG', { action: 'accept', country_code: 'EG' });
  assert.equal(res.status, 200);
  assert.equal((await jsonOf(res)).status, 'active');
  res = await send(env, `/api/seller-entities/${entity.id}/members`,
    'member-eg', 'EG', { user_id: 'invitee-eg', country_code: 'EG' });
  assert.equal(res.status, 403);
  // Responding again: no pending invite.
  res = await send(
    env, `/api/seller-entities/${entity.id}/members/me/respond`,
    'member-eg', 'EG', { action: 'accept', country_code: 'EG' });
  assert.equal(res.status, 404);

  // Manager can invite; invitee declines.
  res = await send(env, `/api/seller-entities/${entity.id}/members`,
    'owner-eg', 'EG',
    { user_id: 'manager-eg', role: 'manager', country_code: 'EG' });
  assert.equal(res.status, 201);
  await send(env, `/api/seller-entities/${entity.id}/members/me/respond`,
    'manager-eg', 'EG', { action: 'accept', country_code: 'EG' });
  res = await send(env, `/api/seller-entities/${entity.id}/members`,
    'manager-eg', 'EG', { user_id: 'invitee-eg', country_code: 'EG' });
  assert.equal(res.status, 201);
  res = await send(
    env, `/api/seller-entities/${entity.id}/members/me/respond`,
    'invitee-eg', 'EG', { action: 'decline', country_code: 'EG' });
  assert.equal((await jsonOf(res)).status, 'declined');

  // Attach: member attaches own listing; outsider cannot; page shows it.
  seedListing(db, {
    id: 'member-listing', seller_id: 'member-eg',
    price_type: 'fixed', price_minor: 500000,
    giveaway_kind: null, giveaway_state: null, giveaway_condition: null,
    title: 'طاولة خشب للبيع',
  });
  res = await send(
    env, `/api/seller-entities/${entity.id}/listings/member-listing?country_code=EG`,
    'outsider-eg', 'EG', undefined);
  assert.equal(res.status, 403);
  res = await send(
    env, `/api/seller-entities/${entity.id}/listings/member-listing?country_code=EG`,
    'member-eg', 'EG', undefined);
  assert.equal(res.status, 200, await res.clone().text());
  res = await get(env, `/api/seller-entities/${entity.id}?country_code=EG`);
  const page2 = await jsonOf(res);
  assert.equal(page2.listing_count, 1);
  assert.equal(page2.listings[0].id, 'member-listing');
  assert.equal(page2.member_count, 3); // owner + member + manager

  // Remove member: listings detach, audit trail complete.
  res = await send(
    env, `/api/seller-entities/${entity.id}/members/member-eg?country_code=EG`,
    'owner-eg', 'EG', undefined, 'DELETE');
  assert.equal(res.status, 200);
  assert.equal(db.prepare(
    'SELECT entity_id FROM listings WHERE id = ?')
    .get('member-listing').entity_id, null);
  res = await send(
    env, `/api/seller-entities/${entity.id}/members/owner-eg?country_code=EG`,
    'manager-eg', 'EG', undefined, 'DELETE');
  assert.equal(res.status, 422); // owner can never be removed
  const audit = db.prepare(
    'SELECT action FROM seller_entity_audit WHERE entity_id = ? ORDER BY created_at, rowid',
  ).all(entity.id).map((r) => r.action);
  assert.deepEqual(audit, [
    'entity_created', 'member_invited', 'member_active',
    'member_invited', 'member_active', 'member_invited',
    'member_declined', 'listing_attached', 'member_removed',
  ]);

  // Per-user cap: 3 entities per country, the 4th is 429.
  for (const name of ['Second Store', 'Third Agency']) {
    res = await send(env, '/api/seller-entities', 'owner-eg', 'EG',
      { kind: 'store', name, country_code: 'EG' });
    assert.equal(res.status, 201);
  }
  res = await send(env, '/api/seller-entities', 'owner-eg', 'EG',
    { kind: 'store', name: 'Fourth Store', country_code: 'EG' });
  assert.equal(res.status, 429);
});

test('free-section + claim: intentional zero, facets, pledge, caps, isolation', async () => {
  const db = makeDb(); const env = envWith(db);
  seedListing(db, { id: 'gw-1' });
  seedListing(db, {
    id: 'gw-2', giveaway_kind: 'reuse', title: 'كرسي إعادة استخدام',
    city_id: 'city-giza', region_id: 'region-city-giza',
  });
  seedListing(db, {
    id: 'free-plain', giveaway_kind: null, giveaway_state: null,
    giveaway_condition: null, title: 'شيء مجاني بلا وسم عطاء',
  });
  seedListing(db, {
    id: 'priced', price_type: 'fixed', price_minor: 100000,
    giveaway_kind: null, giveaway_state: null, giveaway_condition: null,
    title: 'كنبة للبيع',
  });
  seedListing(db, {
    id: 'gw-sa', country_code: 'SA', seller_id: 'owner-sa',
    category_id: 'cat-sa-furniture', city_id: 'city-riyadh',
    region_id: 'region-city-riyadh', currency_code: 'SAR',
    title: 'عطاء سعودي',
  });
  seedListing(db, {
    id: 'gw-claimed', giveaway_state: 'claimed', status: 'paused',
    title: 'عطاء تم استلامه',
  });

  let res = await get(env, '/api/free-section?country_code=EG');
  assert.equal(res.status, 200);
  const section = await jsonOf(res);
  const ids = section.items.map((i) => i.id).sort();
  assert.deepEqual(ids, ['free-plain', 'gw-1', 'gw-2']);
  assert.equal(section.total, 3);
  assert.deepEqual(section.facets, { giveaway: 1, reuse: 1, donation: 0 });
  const gw1 = section.items.find((i) => i.id === 'gw-1');
  assert.equal(gw1.giveaway_block.kind, 'giveaway');
  assert.equal(gw1.giveaway_block.intentional_zero_price, true);
  assert.equal(gw1.price, 0);
  assert.equal(
    section.items.find((i) => i.id === 'free-plain').giveaway_block, null);
  // Kind + city filters.
  res = await get(env, '/api/free-section?country_code=EG&kind=reuse');
  assert.deepEqual((await jsonOf(res)).items.map((i) => i.id), ['gw-2']);
  res = await get(env,
    `/api/free-section?country_code=EG&city=${encodeURIComponent('الجيزة')}`);
  assert.deepEqual((await jsonOf(res)).items.map((i) => i.id), ['gw-2']);
  res = await get(env, '/api/free-section?country_code=EG&kind=bogus');
  assert.equal(res.status, 422);
  res = await get(env, '/api/free-section?country_code=SA');
  assert.deepEqual((await jsonOf(res)).items.map((i) => i.id), ['gw-sa']);

  // Claim: pledge required, own claim refused, success recorded.
  res = await send(env, '/api/listings/gw-1/giveaway/claim',
    'claimer-eg', 'EG', { pledge_no_resale: false, country_code: 'EG' });
  assert.equal(res.status, 422);
  res = await send(env, '/api/listings/gw-1/giveaway/claim',
    'giver-eg', 'EG', { pledge_no_resale: true, country_code: 'EG' });
  assert.equal(res.status, 422);
  res = await send(env, '/api/listings/gw-1/giveaway/claim',
    'claimer-eg', 'EG', {
      pledge_no_resale: true, country_code: 'EG',
      message: 'أحتاجها، رقمي 01001234567',
    });
  assert.equal(res.status, 201, await res.clone().text());
  const claim = await jsonOf(res);
  assert.equal(claim.status, 'pending');
  assert.equal(claim.pledge_no_resale, true);
  assert.equal(claim.giver_id, 'giver-eg');
  assert.ok(!String(claim.message).includes('01001234567'));
  // Duplicate pending claim: 409 (unique partial index).
  res = await send(env, '/api/listings/gw-1/giveaway/claim',
    'claimer-eg', 'EG', { pledge_no_resale: true, country_code: 'EG' });
  assert.equal(res.status, 409);
  // Cross-country claim is invisible; claimed listing not claimable.
  res = await send(env, '/api/listings/gw-1/giveaway/claim',
    'owner-sa', 'SA', { pledge_no_resale: true, country_code: 'SA' });
  assert.equal(res.status, 404);
  res = await send(env, '/api/listings/priced/giveaway/claim',
    'claimer-eg', 'EG', { pledge_no_resale: true, country_code: 'EG' });
  assert.equal(res.status, 404);

  // Monthly accepted cap: 3 accepted in 30d blocks a new claim.
  const now = Date.now();
  for (let i = 0; i < 3; i += 1) {
    seedListing(db, {
      id: `gw-done-${i}`, status: 'paused',
      giveaway_state: 'claimed', title: `عطاء مستلم ${i}`,
    });
    db.prepare(
      'INSERT INTO giveaway_claims (id,country_code,listing_id,listing_title,giver_id,claimer_id,status,pledge_no_resale,message,created_at,decided_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)',
    ).run(`claim-done-${i}`, 'EG', `gw-done-${i}`, `عطاء مستلم ${i}`,
      'giver-eg', 'outsider-eg', 'accepted', 1, null, now, now);
  }
  res = await send(env, '/api/listings/gw-2/giveaway/claim',
    'outsider-eg', 'EG', { pledge_no_resale: true, country_code: 'EG' });
  assert.equal(res.status, 429);
});

test('meetup-checklist: category template + meeting points + auth + isolation', async () => {
  const db = makeDb(); const env = envWith(db);
  seedListing(db, { id: 'gw-1' });
  seedListing(db, {
    id: 'animal-1', category_id: 'cat-eg-livestock',
    price_type: 'fixed', price_minor: 900000,
    giveaway_kind: null, giveaway_state: null, giveaway_condition: null,
    title: 'خروف للبيع',
  });
  let res = await get(env, '/api/listings/gw-1/meetup-checklist?country_code=EG');
  assert.equal(res.status, 401);
  res = await get(env, '/api/listings/gw-1/meetup-checklist?country_code=EG',
    'claimer-eg', 'EG');
  assert.equal(res.status, 200, await res.clone().text());
  const body = await jsonOf(res);
  assert.equal(body.checklist.template, 'furniture'); // parent category
  assert.ok(body.checklist.items.length >= 3);
  assert.equal(body.meeting_points.points.length, 8);
  assert.equal(body.meeting_points.verified_places, false);
  assert.equal(body.meeting_points.protection_claim, false);
  assert.ok(body.meeting_points.disclaimer_ar);
  assert.ok(body.safety.tips.length >= 5);
  res = await get(env,
    '/api/listings/animal-1/meetup-checklist?country_code=EG',
    'claimer-eg', 'EG');
  assert.equal((await jsonOf(res)).checklist.template, 'livestock');
  // Foreign account / country mismatch never leak the listing.
  res = await get(env, '/api/listings/gw-1/meetup-checklist?country_code=SA',
    'owner-sa', 'SA');
  assert.equal(res.status, 404);
  res = await get(env, '/api/listings/gw-1/meetup-checklist?country_code=SA',
    'claimer-eg', 'EG');
  assert.equal(res.status, 409);
});

test('giveaway create gate: direct create + draft publish + relist block + edit lock', async () => {
  const db = makeDb(); const env = envWith(db);
  const base = {
    title: 'طاولة مجانية للاستلام', description: 'طاولة نظيفة',
    category_id: 'cat-eg-sofas', city_id: 'city-cairo',
    price_type: 'free', price_minor: 0,
    attrs: { furniture_type: 'sofa_majlis', condition: 'used' },
  };
  // No pledge / blocked category / money demand: all 422, no row.
  let res = await send(env, '/api/listings', 'giver-eg', 'EG', {
    ...base,
    giveaway: { kind: 'giveaway', condition: 'good', no_resale_pledge: false },
  });
  assert.equal(res.status, 422);
  res = await send(env, '/api/listings', 'giver-eg', 'EG', {
    ...base, category_id: 'cat-eg-cars', title: 'سيارة مجانية',
    giveaway: { kind: 'giveaway', condition: 'good', no_resale_pledge: true },
  });
  assert.equal(res.status, 422);
  assert.equal((await jsonOf(res)).code, 'giveaway_category_not_allowed');
  res = await send(env, '/api/listings', 'giver-eg', 'EG', {
    ...base, description: 'مقابل مبلغ بسيط للاستلام',
    giveaway: { kind: 'giveaway', condition: 'good', no_resale_pledge: true },
  });
  assert.equal(res.status, 422);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM listings').get().n, 0);

  // Valid giveaway create: intentional zero + 0067 columns stored.
  res = await send(env, '/api/listings', 'giver-eg', 'EG', {
    ...base, price_type: 'fixed', price_minor: 5000,
    giveaway: {
      kind: 'donation', condition: 'like_new', pickup_only: true,
      no_resale_pledge: true,
    },
  });
  assert.equal(res.status, 201, await res.clone().text());
  const created = await jsonOf(res);
  assert.equal(created.price_minor, 0);
  assert.equal(created.price_type, 'free');
  assert.equal(created.giveaway_block.kind, 'donation');
  const stored = db.prepare(
    'SELECT giveaway_kind, giveaway_state, giveaway_condition, price_type, price_minor FROM listings WHERE id = ?',
  ).get(created.id);
  assert.deepEqual({ ...stored }, {
    giveaway_kind: 'donation', giveaway_state: 'available',
    giveaway_condition: 'like_new', price_type: 'free', price_minor: 0,
  });

  // Edit lock: pricing a stored giveaway is a clean 422.
  const version = db.prepare('SELECT version FROM listings WHERE id = ?')
    .get(created.id).version;
  res = await send(env, `/api/listings/${created.id}`, 'giver-eg', 'EG',
    { price_type: 'fixed', price_minor: 100000, version }, 'PUT');
  assert.equal(res.status, 422);
  assert.equal((await jsonOf(res)).code, 'giveaway_price_locked');

  // Draft publish path carries the giveaway block end to end.
  res = await send(env, '/api/users/me/listing-drafts', 'giver-eg', 'EG', {
    client_draft_id: 'draft-giveaway-1',
    payload: {
      title: 'كرسي مكتب مجاني', description: 'كرسي بحالة جيدة',
      category: 'furniture', subcategory: 'sofas',
      city_id: 'city-cairo', price: 0,
      currency: 'EGP',
      custom_fields: { price_mode: 'free',
        furniture_type: 'sofa_majlis', condition: 'used' },
      listing_mode: 'standard',
      giveaway: {
        kind: 'reuse', condition: 'good', pickup_only: true,
        no_resale_pledge: true,
      },
    },
  });
  assert.equal(res.status, 201, await res.clone().text());
  const draft = await jsonOf(res);
  assert.equal(draft.giveaway.kind, 'reuse');
  res = await send(env,
    `/api/users/me/listing-drafts/${draft.id}/publish`,
    'giver-eg', 'EG', { idempotency_key: 'publish-giveaway-1' });
  assert.equal(res.status, 200, await res.clone().text());
  const published = await jsonOf(res);
  const draftStored = db.prepare(
    'SELECT giveaway_kind, giveaway_state, price_type, price_minor FROM listings WHERE id = ?',
  ).get(published.listing_id);
  assert.deepEqual({ ...draftStored }, {
    giveaway_kind: 'reuse', giveaway_state: 'available',
    price_type: 'free', price_minor: 0,
  });

  // Relist block: accepted recipient cannot re-list same title priced.
  seedListing(db, {
    id: 'gw-received', status: 'paused', giveaway_state: 'claimed',
    title: 'سرير أطفال مجاني',
  });
  const now = Date.now();
  db.prepare(
    'INSERT INTO giveaway_claims (id,country_code,listing_id,listing_title,giver_id,claimer_id,status,pledge_no_resale,message,created_at,decided_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)',
  ).run('claim-received', 'EG', 'gw-received', 'سرير أطفال مجاني',
    'giver-eg', 'claimer-eg', 'accepted', 1, null, now, now);
  res = await send(env, '/api/listings', 'claimer-eg', 'EG', {
    title: 'سرير اطفال مجاني', description: 'للبيع بسرعة',
    category_id: 'cat-eg-sofas', city_id: 'city-cairo',
    price_type: 'fixed', price_minor: 200000,
    attrs: { furniture_type: 'sofa_majlis', condition: 'used' },
  });
  assert.equal(res.status, 422);
  assert.equal((await jsonOf(res)).code, 'giveaway_relist_blocked');
});

test('entity patch/audit/detach: roles, owner-only status, free-only, isolation', async () => {
  const db = makeDb(); const env = envWith(db);
  let res = await send(env, '/api/seller-entities', 'owner-eg', 'EG', {
    kind: 'showroom', name: 'Noor Showroom', city: 'القاهرة',
    categories: ['furniture'], country_code: 'EG',
  });
  assert.equal(res.status, 201, await res.clone().text());
  const entity = await jsonOf(res);
  for (const [uid, role] of [['manager-eg', 'manager'], ['member-eg', 'member']]) {
    res = await send(env, `/api/seller-entities/${entity.id}/members`,
      'owner-eg', 'EG', { user_id: uid, role, country_code: 'EG' });
    assert.equal(res.status, 201);
    res = await send(env,
      `/api/seller-entities/${entity.id}/members/me/respond`,
      uid, 'EG', { action: 'accept', country_code: 'EG' });
    assert.equal(res.status, 200);
  }

  // Member and outsider cannot edit; manager can (slug stays stable).
  res = await send(env, `/api/seller-entities/${entity.id}`,
    'member-eg', 'EG', { name: 'اسم جديد للمعرض', country_code: 'EG' },
    'PATCH');
  assert.equal(res.status, 403);
  res = await send(env, `/api/seller-entities/${entity.id}`,
    'outsider-eg', 'EG', { name: 'اسم جديد للمعرض', country_code: 'EG' },
    'PATCH');
  assert.equal(res.status, 403);
  res = await send(env, `/api/seller-entities/${entity.id}`,
    'manager-eg', 'EG',
    { name: 'Noor Furniture', city: 'الجيزة', country_code: 'EG' },
    'PATCH');
  assert.equal(res.status, 200, await res.clone().text());
  const patched = await jsonOf(res);
  assert.equal(patched.name, 'Noor Furniture');
  assert.equal(patched.city, 'الجيزة');
  assert.equal(patched.slug, 'noor-showroom');
  assert.equal(patched.free, true);
  assert.equal(patched.my_role, 'manager');

  // Status is owner-only; kind immutable; paid fields refused;
  // contact text refused; country mismatch 409; foreign 404.
  res = await send(env, `/api/seller-entities/${entity.id}`,
    'manager-eg', 'EG', { status: 'paused', country_code: 'EG' }, 'PATCH');
  assert.equal(res.status, 403);
  res = await send(env, `/api/seller-entities/${entity.id}`,
    'owner-eg', 'EG', { kind: 'store', country_code: 'EG' }, 'PATCH');
  assert.equal(res.status, 422);
  assert.equal((await jsonOf(res)).code, 'entity_kind_immutable');
  res = await send(env, `/api/seller-entities/${entity.id}`,
    'owner-eg', 'EG', { plan: 'pro', country_code: 'EG' }, 'PATCH');
  assert.equal(res.status, 422);
  assert.equal((await jsonOf(res)).code, 'entity_free_only');
  res = await send(env, `/api/seller-entities/${entity.id}`,
    'owner-eg', 'EG',
    { description: 'اتصل 01001234567', country_code: 'EG' }, 'PATCH');
  assert.equal(res.status, 422);
  res = await send(env, `/api/seller-entities/${entity.id}`,
    'owner-eg', 'EG', { name: 'Noor Furniture', country_code: 'SA' },
    'PATCH');
  assert.equal(res.status, 409);
  res = await send(env, `/api/seller-entities/${entity.id}`,
    'owner-sa', 'SA', { name: 'Noor Furniture', country_code: 'SA' },
    'PATCH');
  assert.equal(res.status, 404);

  // Owner pauses: directory + public page hide it; owner resumes.
  res = await send(env, `/api/seller-entities/${entity.id}`,
    'owner-eg', 'EG', { status: 'paused', country_code: 'EG' }, 'PATCH');
  assert.equal(res.status, 200);
  assert.equal((await jsonOf(res)).status, 'paused');
  res = await get(env, '/api/seller-entities?country_code=EG');
  assert.deepEqual((await jsonOf(res)).items, []);
  res = await get(env, `/api/seller-entities/${entity.id}?country_code=EG`);
  assert.equal(res.status, 404);
  res = await send(env, `/api/seller-entities/${entity.id}`,
    'owner-eg', 'EG', { status: 'active', country_code: 'EG' }, 'PATCH');
  assert.equal(res.status, 200);

  // Audit read: owner + manager only, newest first, meta parsed.
  res = await get(env, `/api/seller-entities/${entity.id}/audit?country_code=EG`);
  assert.equal(res.status, 401);
  res = await get(env, `/api/seller-entities/${entity.id}/audit?country_code=EG`,
    'member-eg', 'EG');
  assert.equal(res.status, 403);
  res = await get(env, `/api/seller-entities/${entity.id}/audit?country_code=EG`,
    'outsider-eg', 'EG');
  assert.equal(res.status, 403);
  res = await get(env, `/api/seller-entities/${entity.id}/audit?country_code=EG`,
    'manager-eg', 'EG');
  assert.equal(res.status, 200, await res.clone().text());
  const auditBody = await jsonOf(res);
  assert.equal(auditBody.entity_id, entity.id);
  assert.equal(auditBody.items[0].action, 'entity_updated');
  assert.ok(auditBody.items.some((i) => i.action === 'entity_created'));
  assert.ok(auditBody.items.every((i) => i.meta && typeof i.meta === 'object'));

  // Detach: listing owner, then manager; outsider refused; repeat 404.
  seedListing(db, {
    id: 'member-listing', seller_id: 'member-eg',
    price_type: 'fixed', price_minor: 500000,
    giveaway_kind: null, giveaway_state: null, giveaway_condition: null,
    title: 'طاولة خشب للبيع',
  });
  const attach = () => send(env,
    `/api/seller-entities/${entity.id}/listings/member-listing?country_code=EG`,
    'member-eg', 'EG', undefined);
  const detach = (uid) => send(env,
    `/api/seller-entities/${entity.id}/listings/member-listing?country_code=EG`,
    uid, 'EG', undefined, 'DELETE');
  assert.equal((await attach()).status, 200);
  res = await detach('outsider-eg');
  assert.equal(res.status, 403);
  res = await detach('member-eg');
  assert.equal(res.status, 200, await res.clone().text());
  assert.equal(db.prepare('SELECT entity_id FROM listings WHERE id = ?')
    .get('member-listing').entity_id, null);
  assert.equal((await attach()).status, 200);
  res = await detach('manager-eg');
  assert.equal(res.status, 200);
  res = await detach('manager-eg');
  assert.equal(res.status, 404);
  const actions = db.prepare(
    'SELECT action FROM seller_entity_audit WHERE entity_id = ?',
  ).all(entity.id).map((r) => r.action);
  assert.equal(actions.filter((a) => a === 'listing_detached').length, 2);
  assert.ok(actions.filter((a) => a === 'entity_updated').length >= 3);
});

test('claims mine/decide: accept claims listing, decline, cancel, cap, notify, audit', async () => {
  const db = makeDb(); const env = envWith(db);
  seedListing(db, { id: 'gw-1' });
  const claim = (listing, uid) => send(env,
    `/api/listings/${listing}/giveaway/claim`, uid, 'EG',
    { pledge_no_resale: true, country_code: 'EG' });
  const decide = (id, uid, action, cc = 'EG') => send(env,
    `/api/giveaway/claims/${id}/decide`, uid, cc,
    { action, country_code: cc });
  const notifKinds = (uid) => db.prepare(
    'SELECT kind FROM notifications WHERE user_id = ? ORDER BY created_at, rowid',
  ).all(uid).map((r) => r.kind);

  let res = await claim('gw-1', 'claimer-eg');
  assert.equal(res.status, 201, await res.clone().text());
  const claim1 = await jsonOf(res);
  assert.deepEqual(notifKinds('giver-eg'), ['giveaway_claim_received']);
  res = await claim('gw-1', 'member-eg');
  assert.equal(res.status, 201);
  const claim2 = await jsonOf(res);

  // Mine: both roles, filters, outsider sees nothing, guest 401.
  res = await get(env, '/api/giveaway/claims/mine?country_code=EG');
  assert.equal(res.status, 401);
  res = await get(env, '/api/giveaway/claims/mine?country_code=EG',
    'giver-eg', 'EG');
  let body = await jsonOf(res);
  assert.equal(body.items.length, 2);
  assert.ok(body.items.every((i) => i.role === 'giver' && i.free === true));
  assert.equal(body.accepted_cap_30d, 3);
  res = await get(env,
    '/api/giveaway/claims/mine?country_code=EG&role=claimer&status=pending',
    'claimer-eg', 'EG');
  body = await jsonOf(res);
  assert.deepEqual(body.items.map((i) => i.id), [claim1.id]);
  assert.equal(body.items[0].role, 'claimer');
  res = await get(env, '/api/giveaway/claims/mine?country_code=EG',
    'outsider-eg', 'EG');
  assert.deepEqual((await jsonOf(res)).items, []);
  res = await get(env, '/api/giveaway/claims/mine?country_code=EG&status=bogus',
    'giver-eg', 'EG');
  assert.equal(res.status, 422);

  // Role walls: stranger 404, claimer cannot accept, giver cannot cancel.
  res = await decide(claim1.id, 'outsider-eg', 'accept');
  assert.equal(res.status, 404);
  res = await decide(claim1.id, 'claimer-eg', 'accept');
  assert.equal(res.status, 403);
  res = await decide(claim1.id, 'giver-eg', 'cancel');
  assert.equal(res.status, 403);
  res = await decide(claim1.id, 'giver-eg', 'bogus');
  assert.equal(res.status, 422);
  res = await decide(claim1.id, 'owner-sa', 'accept', 'SA');
  assert.equal(res.status, 404); // cross-country invisible

  // Accept: listing claimed+paused+stamped, other claim declined,
  // notifications + audit land, second decision is 409.
  res = await decide(claim1.id, 'giver-eg', 'accept');
  assert.equal(res.status, 200, await res.clone().text());
  body = await jsonOf(res);
  assert.equal(body.status, 'accepted');
  assert.equal(body.declined_others, 1);
  const listing = db.prepare(
    'SELECT status, giveaway_state, giveaway_claimed_by, giveaway_claimed_at FROM listings WHERE id = ?',
  ).get('gw-1');
  assert.equal(listing.status, 'paused');
  assert.equal(listing.giveaway_state, 'claimed');
  assert.equal(listing.giveaway_claimed_by, 'claimer-eg');
  assert.ok(listing.giveaway_claimed_at > 0);
  assert.equal(db.prepare('SELECT status FROM giveaway_claims WHERE id = ?')
    .get(claim2.id).status, 'declined');
  assert.ok(notifKinds('claimer-eg').includes('giveaway_claim_accepted'));
  assert.ok(notifKinds('member-eg').includes('giveaway_claim_declined'));
  assert.equal(db.prepare(
    "SELECT COUNT(*) AS n FROM audit_log WHERE action = 'giveaway_claim_accepted' AND target_id = ?",
  ).get(claim1.id).n, 1);
  res = await decide(claim1.id, 'giver-eg', 'decline');
  assert.equal(res.status, 409);
  res = await get(env, '/api/giveaway/claims/mine?country_code=EG&status=accepted',
    'claimer-eg', 'EG');
  body = await jsonOf(res);
  assert.equal(body.items.length, 1);
  assert.equal(body.accepted_last_30d, 1);

  // Decline path.
  seedListing(db, { id: 'gw-2', title: 'كرسي مجاني' });
  res = await claim('gw-2', 'claimer-eg');
  const claim3 = await jsonOf(res);
  res = await decide(claim3.id, 'giver-eg', 'decline');
  assert.equal(res.status, 200);
  assert.equal((await jsonOf(res)).status, 'declined');
  assert.ok(notifKinds('claimer-eg').includes('giveaway_claim_declined'));
  assert.equal(db.prepare('SELECT giveaway_state FROM listings WHERE id = ?')
    .get('gw-2').giveaway_state, 'available');

  // Cancel path: claimer cancels, giver notified, re-claim allowed.
  seedListing(db, { id: 'gw-3', title: 'مكتب مجاني' });
  res = await claim('gw-3', 'claimer-eg');
  const claim4 = await jsonOf(res);
  res = await decide(claim4.id, 'claimer-eg', 'cancel');
  assert.equal(res.status, 200, await res.clone().text());
  assert.equal((await jsonOf(res)).status, 'cancelled');
  assert.ok(notifKinds('giver-eg').includes('giveaway_claim_cancelled'));
  assert.equal(db.prepare(
    "SELECT COUNT(*) AS n FROM audit_log WHERE action = 'giveaway_claim_cancelled' AND target_id = ?",
  ).get(claim4.id).n, 1);
  res = await claim('gw-3', 'claimer-eg');
  assert.equal(res.status, 201, await res.clone().text());

  // Acceptance cap re-checked at decide time: recipient already at
  // 3 accepted/30d -> 429, claim stays pending, listing available.
  const now = Date.now();
  for (let i = 0; i < 3; i += 1) {
    seedListing(db, {
      id: `gw-done-${i}`, status: 'paused', giveaway_state: 'claimed',
      title: `عطاء مستلم ${i}`,
    });
    db.prepare(
      'INSERT INTO giveaway_claims (id,country_code,listing_id,listing_title,giver_id,claimer_id,status,pledge_no_resale,message,created_at,decided_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)',
    ).run(`claim-done-${i}`, 'EG', `gw-done-${i}`, `عطاء مستلم ${i}`,
      'giver-eg', 'outsider-eg', 'accepted', 1, null, now, now);
  }
  seedListing(db, { id: 'gw-4', title: 'سرير مجاني' });
  db.prepare(
    'INSERT INTO giveaway_claims (id,country_code,listing_id,listing_title,giver_id,claimer_id,status,pledge_no_resale,message,created_at,decided_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)',
  ).run('claim-capped', 'EG', 'gw-4', 'سرير مجاني', 'giver-eg',
    'outsider-eg', 'pending', 1, null, now, null);
  res = await decide('claim-capped', 'giver-eg', 'accept');
  assert.equal(res.status, 429);
  assert.equal((await jsonOf(res)).code, 'giveaway_claim_cap');
  assert.equal(db.prepare('SELECT status FROM giveaway_claims WHERE id = ?')
    .get('claim-capped').status, 'pending');
  assert.equal(db.prepare('SELECT giveaway_state FROM listings WHERE id = ?')
    .get('gw-4').giveaway_state, 'available');
});

test('meeting-points: auth, 8 suggested types, disclaimer, isolation', async () => {
  const db = makeDb(); const env = envWith(db);
  let res = await get(env, '/api/viewings/meeting-points?country_code=EG');
  assert.equal(res.status, 401);
  res = await get(env, '/api/viewings/meeting-points?country_code=EG',
    'claimer-eg', 'EG');
  assert.equal(res.status, 200, await res.clone().text());
  const body = await jsonOf(res);
  assert.equal(body.country_code, 'EG');
  assert.equal(body.points.length, 8);
  assert.equal(body.verified_places, false);
  assert.equal(body.protection_claim, false);
  assert.ok(body.disclaimer_ar.length > 20);
  assert.ok(body.disclaimer_en.length > 20);
  assert.ok(body.tips.length >= 5);
  assert.equal(body.free, true);
  res = await get(env, '/api/viewings/meeting-points?country_code=SA',
    'claimer-eg', 'EG');
  assert.equal(res.status, 409);
  res = await get(env, '/api/viewings/meeting-points?country_code=SA',
    'owner-sa', 'SA');
  assert.equal(res.status, 200);
  assert.equal((await jsonOf(res)).country_code, 'SA');
});

test('migration numbers in S32b surfaces match merged 0067/0068', () => {
  // Renumbered from 0068/0069 at the big-PR3 merge; the owner-facing
  // 503 note must never again name a migration that does not exist.
  const gate = readFileSync(
    new URL('../src/s32b-giveaway-gate.ts', import.meta.url), 'utf8');
  assert.ok(gate.includes('هجرتي 0067 و0068'));
  for (const rel of [
    '../src/s32b-giveaway-gate.ts', '../src/s32b-free-routes.ts',
    '../src/s32b-free.mjs',
    '../migrations/0067_s32b_free_entities_giveaway.sql',
    '../migrations/0068_s32b_giveaway_claim_decide.sql',
  ]) {
    const text = readFileSync(new URL(rel, import.meta.url), 'utf8');
    assert.ok(!/0068 و0069|0068 \+ 0069|0068\/0069|exists from 0069|pre-0068|migration 0068\n/.test(text),
      `${rel} still names pre-renumber migrations`);
  }
});
