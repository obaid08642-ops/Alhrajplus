// Matrix 2026-12-25: GET /api/sellers/{id} missed 12 FastAPI snapshot
// keys (name/avatar_url/bio/city/created_at/business_hours/seller_trust/
// seller_type/seller_type_basis/seriousness/verification/verified).
// Values must trace to real rows (profile_json, user_storefronts,
// seller_ratings, trust_identity_verifications); a bare seller gets
// honest null/individual/new values, never fabricated ones, and contact
// info in bio is masked at this public boundary.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { handleRequest } from '../src/index.ts';
import { normalizeArabic } from '../src/logic.mjs';

const migDir = new URL('../migrations/', import.meta.url);
const migFiles = readdirSync(migDir).filter((f) => f.endsWith('.sql')).sort();

function d1Shim(db) {
  return {
    prepare(sql) {
      const stmt = db.prepare(sql);
      const wrap = (values) => ({
        bind: (...more) => wrap([...values, ...more]),
        async all() { return { results: stmt.all(...values.map((v) => v ?? null)).map((r) => ({ ...r })) }; },
        async first() { const r = stmt.get(...values.map((v) => v ?? null)); return r ? { ...r } : null; },
        async run() { const i = stmt.run(...values.map((v) => v ?? null)); return { meta: { changes: Number(i.changes), last_row_id: Number(i.lastInsertRowid) } }; },
      });
      return wrap([]);
    },
    async batch(stmts) { const out = []; for (const s of stmts) out.push(await s.run()); return out; },
    async exec(sql) { db.exec(sql); return { count: 0, duration: 0 }; },
  };
}

function makeEnv() {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  for (const f of migFiles) db.exec(readFileSync(new URL(f, migDir), 'utf8'));
  const now = Date.now();
  const ins = (sql, ...v) => db.prepare(sql).run(...v);
  ins('INSERT INTO categories (id,country_code,parent_id,slug,name_ar,created_at,updated_at) VALUES (?,?,NULL,?,?,?,?)',
    'cat-eg', 'EG', 'vehicles', 'vehicles-ar', now, now);
  ins("INSERT INTO locations (id,country_code,parent_id,level,slug,name_ar,name_en,created_at,updated_at) VALUES (?,?,NULL,'adm1',?,?,?,?,?)",
    'region-eg', 'EG', 'cairo-region', 'region-ar', 'Cairo Region', now, now);
  ins("INSERT INTO locations (id,country_code,parent_id,level,slug,name_ar,name_en,created_at,updated_at) VALUES (?,?,?,'adm2',?,?,?,?,?)",
    'city-eg', 'EG', 'region-eg', 'cairo', 'city-ar', 'Cairo', now, now);
  const profile = JSON.stringify({
    avatar_url: 'https://cdn.example.com/a.jpg',
    bio: 'cars dealer call +20 100 000 0001 now',
    city: 'Cairo', account_type: 'dealer',
  });
  ins('INSERT INTO users (id,country_code,display_name,role,status,profile_json,email_verified_at,phone_verified_at,phone_proof_method,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)',
    'seller-eg', 'EG', 'Seller EG', 'user', 'active', profile,
    now - 1000, now - 1000, 'sms_otp', now - 400 * 86400000, now);
  ins('INSERT INTO users (id,country_code,display_name,role,status,created_at,updated_at) VALUES (?,?,?,?,?,?,?)',
    'bare-eg', 'EG', 'Bare EG', 'user', 'active', now, now);
  for (const b of ['buyer-1', 'buyer-2', 'buyer-3']) {
    ins('INSERT INTO users (id,country_code,display_name,role,status,created_at,updated_at) VALUES (?,?,?,?,?,?,?)',
      b, 'EG', b, 'user', 'active', now, now);
  }
  ins('INSERT INTO listings (id,country_code,seller_id,category_id,city_id,region_id,slug,title,description,title_norm,desc_norm,price_minor,currency_code,price_type,status,attrs_json,view_count,favorite_count,contact_hidden,show_phone,sort_at,published_at,expires_at,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
    'l-eg', 'EG', 'seller-eg', 'cat-eg', 'city-eg', 'region-eg', 'l-eg',
    'car eg', 'desc', normalizeArabic('car'), normalizeArabic('desc'),
    7500000, 'EGP', 'fixed', 'active', '{}',
    42, 7, 0, 1, now, now, now + 86400000, now, now);
  for (const [i, b] of ['buyer-1', 'buyer-2', 'buyer-3'].entries()) {
    const lid = i === 0 ? 'l-eg' : `l-eg-${i + 1}`;
    if (i > 0) {
      ins('INSERT INTO listings (id,country_code,seller_id,category_id,city_id,region_id,slug,title,description,title_norm,desc_norm,price_minor,currency_code,price_type,status,attrs_json,view_count,favorite_count,contact_hidden,show_phone,sort_at,published_at,expires_at,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
        lid, 'EG', 'seller-eg', 'cat-eg', 'city-eg', 'region-eg', lid,
        `car ${lid}`, 'desc', normalizeArabic('car'), normalizeArabic('desc'),
        100000, 'EGP', 'fixed', 'active', '{}', 0, 0, 0, 1,
        now, now, now + 86400000, now, now);
    }
    ins(`INSERT INTO deal_confirmations (id,country_code,listing_id,seller_id,buyer_id,initiator_id,final_price_minor,status,confirmed_at,created_at,updated_at) VALUES (?,'EG',?,'seller-eg',?,'seller-eg',100000,'confirmed',?,?,?)`,
      `deal-${b}`, lid, b, now, now, now);
    ins(`INSERT INTO deal_ratings (id,country_code,deal_id,listing_id,author_id,subject_id,role,stars,status,window_closes_at,created_at,updated_at) VALUES (?,'EG',?,?,?,'seller-eg','buyer',5,'revealed',?,?,?)`,
      `dr-${b}`, `deal-${b}`, lid, b, now + 86400000, now, now);
  }
  ins('INSERT INTO user_storefronts (user_id,country_code,store_name,store_description,business_hours_json,created_at,updated_at) VALUES (?,?,?,?,?,?,?)',
    'seller-eg', 'EG', 'Seller Store', 'used cars',
    JSON.stringify({ sat: { open: '9:00', close: '21:00', junk: 'x' },
      sun: { closed: true }, bad: 'nope' }), now, now);
  ins("INSERT INTO trust_identity_verifications (id,country_code,user_id,kind,status,verified_at,expires_at,created_at,updated_at) VALUES (?,?,?,'identity','verified',?,?,?,?)",
    'idv-1', 'EG', 'seller-eg', now - 1000, now + 86400000, now, now);
  const env = { DB: d1Shim(db), DEFAULT_COUNTRY: 'EG', ENVIRONMENT: 'test' };
  return { db, env, now };
}

async function get(env, path) {
  const res = await handleRequest(new Request(`https://api.invalid${path}`), env);
  const text = await res.text();
  let json = null; try { json = JSON.parse(text); } catch { /* */ }
  return { status: res.status, json, text };
}

const LEGACY = ['avatar_url', 'bio', 'business_hours', 'city', 'created_at',
  'name', 'seller_trust', 'seller_type', 'seller_type_basis',
  'seriousness', 'verification', 'verified'];

test('seller profile carries the 12 legacy keys with real values', async () => {
  const { env, now } = makeEnv();
  const r = await get(env, '/api/sellers/seller-eg?country=EG');
  assert.equal(r.status, 200, r.text);
  for (const k of LEGACY) assert.ok(k in r.json, `missing ${k}`);
  assert.equal(r.json.name, 'Seller EG');
  assert.equal(r.json.avatar_url, 'https://cdn.example.com/a.jpg');
  assert.equal(r.json.city, 'Cairo');
  assert.ok(!r.json.bio.includes('100 000'), 'bio phone masked');
  assert.equal(r.json.created_at,
    new Date(now - 400 * 86400000).toISOString());
  // U-005 unified hours: legacy H:MM padded, explicit closed flag.
  assert.deepEqual(r.json.business_hours,
    { sat: { closed: false, open: '09:00', close: '21:00' },
      sun: { closed: true } });
  assert.equal(r.json.seller_type, 'trader');
  assert.deepEqual(r.json.seller_type_basis, ['account', 'storefront']);
  assert.equal(r.json.verified, false); // identity legally blocked (S09)
  assert.equal(r.json.verification.identity_verified, false);
  assert.equal(r.json.verification.identity_legally_blocked, true);
  assert.equal(r.json.seller_trust.rating_avg, 5);
  assert.equal(r.json.seller_trust.rating_count, 3);
  // 15 phone + 10 email + 15 age + 12 confirmed deals + 17 ratings.
  assert.equal(r.json.seller_trust.score, 69);
  assert.equal(r.json.seller_trust.tier, 'established');
  assert.ok(r.json.seriousness && 'available' in r.json.seriousness);
  // Workers-native keys survive untouched.
  assert.equal(r.json.display_name, 'Seller EG');
  assert.equal(r.json.active_listings, 3);
  assert.equal(r.json.rating_avg, 5);
  assert.equal(r.json.rating_count, 3);
  assert.equal(r.json.followers, 0);
  assert.equal(r.json.store_name, 'Seller Store');
  assert.equal(r.json.store_description, 'used cars');
});

test('bare seller: honest nulls, individual, new trust, unverified', async () => {
  const { env } = makeEnv();
  const r = await get(env, '/api/sellers/bare-eg?country=EG');
  assert.equal(r.status, 200, r.text);
  for (const k of LEGACY) assert.ok(k in r.json, `missing ${k}`);
  assert.equal(r.json.avatar_url, null);
  assert.equal(r.json.bio, null);
  assert.equal(r.json.city, null);
  assert.equal(r.json.business_hours, null);
  assert.equal(r.json.seller_type, 'individual');
  assert.deepEqual(r.json.seller_type_basis, []);
  assert.equal(r.json.verified, false);
  assert.equal(r.json.verification.tier, 'none');
  assert.equal(r.json.seller_trust.tier, 'new');
  assert.equal(r.json.seller_trust.rating_count, 0);
  assert.equal(r.json.rating_avg, null);
  assert.equal(r.json.rating_count, 0);
  assert.equal(r.json.followers, 0);
  assert.equal(r.json.store_name, null);
  assert.equal(r.json.store_slug, null);
});

test('foreign-country seller stays indistinguishable 404', async () => {
  const { env } = makeEnv();
  const r = await get(env, '/api/sellers/seller-eg?country=SA');
  assert.equal(r.status, 404);
});
