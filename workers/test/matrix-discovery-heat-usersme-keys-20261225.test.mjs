// Matrix parity 2026-12-25 (watch-1327): agent/discovery/heat +
// users/me backend keys over real SQLite + ALL migrations + D1 shim.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { handlePhase7Route } from '../src/phase7-seo.ts';
import { handleGapRoute } from '../src/gap-routes.ts';
import { normalizeArabic } from '../src/logic.mjs';
import { signSessionJwt, sha256Hex } from '../src/auth.mjs';

const KEY = 'test-signing-key-matrix-discovery-heat-usersme';
function d1Shim(db) {
  return { prepare(sql) { const stmt = db.prepare(sql);
    const wrap = (v) => ({ bind: (...m) => wrap([...v, ...m]),
      async all() { return { results: stmt.all(...v.map((x) => x ?? null)).map((r) => ({ ...r })) }; },
      async first() { const r = stmt.get(...v.map((x) => x ?? null)); return r ? { ...r } : null; },
      async run() { const i = stmt.run(...v.map((x) => x ?? null)); return { meta: { changes: Number(i.changes) } }; } });
    return wrap([]); },
    async batch(s) { const o = []; for (const x of s) o.push(await x.run()); return o; } };
}
function makeEnv() {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  for (const f of readdirSync(new URL('../migrations/', import.meta.url))
    .filter((x) => x.endsWith('.sql')).sort()) {
    db.exec(readFileSync(new URL(`../migrations/${f}`, import.meta.url), 'utf8'));
  }
  const now = Date.now();
  const ins = (s, ...v) => db.prepare(s).run(...v);
  ins("INSERT OR IGNORE INTO countries VALUES ('EG','مصر','Egypt','EGP','+20',1,1,?,?)", now, now);
  ins('INSERT INTO categories (id,country_code,slug,name_ar,created_at,updated_at) VALUES (?,?,?,?,?,?)',
    'cat-EG', 'EG', 'vehicles', 'مركبات', now, now);
  ins('INSERT INTO categories (id,country_code,slug,name_ar,created_at,updated_at) VALUES (?,?,?,?,?,?)',
    'cat-EG-2', 'EG', 'phones', 'هواتف', now, now);
  ins("INSERT INTO locations (id,country_code,parent_id,level,slug,name_ar,created_at,updated_at) VALUES ('region-EG','EG',NULL,'adm1','region','المنطقة',?,?)", now, now);
  ins("INSERT INTO locations (id,country_code,parent_id,level,slug,name_ar,name_en,created_at,updated_at) VALUES ('city-EG','EG','region-EG','adm2','cairo','القاهرة','Cairo',?,?)", now, now);
  ins(`INSERT INTO users (id,country_code,display_name,email,phone_e164,role,profile_json,created_at,updated_at)
       VALUES ('u-EG','EG','Seller','u@eg.test','+201000000001','user',?,?,?)`,
    JSON.stringify({ bio: 'بائع موثوق', trust_score: 72 }), now, now);
  for (let i = 0; i < 3; i++) {
    ins(`INSERT INTO listings (id,country_code,seller_id,category_id,city_id,slug,title,description,title_norm,desc_norm,price_minor,currency_code,status,attrs_json,sort_at,published_at,expires_at,created_at,updated_at)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      `l-${i}`, 'EG', 'u-EG', 'cat-EG', 'city-EG', `car-${i}`,
      `سيارة هيونداي ${i}`, 'وصف كامل ومفصل للسيارة بحالة ممتازة جدا للبيع',
      normalizeArabic('سيارة'), normalizeArabic('وصف'),
      (i + 1) * 100000, 'EGP', 'active',
      JSON.stringify({ make: 'Hyundai', year: 2020 }),
      now - i * 1000, now - i * 1000, now + 86400000,
      now - i * 1000, now - i * 1000);
  }
  ins(`INSERT INTO media_assets (id,country_code,owner_id,listing_id,kind,r2_key,mime_type,size_bytes,created_at)
       VALUES ('m-1','EG','u-EG','l-0','image','eg/media/1.jpg','image/jpeg',100,?)`, now);
  for (let i = 0; i < 12; i++) {
    ins(`INSERT INTO users (id,country_code,display_name,email,role,created_at,updated_at)
         VALUES (?,?,?,?,?,?,?)`, `heat-${i}`, 'EG', `h${i}`, `h${i}@eg.test`, 'user', now, now);
    ins(`INSERT INTO saved_searches (id,user_id,country_code,category_id,city_id,signature,created_at,updated_at)
         VALUES (?,?,?,?,?,?,?,?)`, `ss-${i}`, `heat-${i}`, 'EG', 'cat-EG', 'city-EG', `sig-${i}`, now, now);
  }
  ins(`INSERT INTO coins_ledger (id,user_id,country_code,delta,balance_after,reason,idempotency_key,created_at)
       VALUES ('cl-1','u-EG','EG',350,350,'mission','k1',?)`, now);
  ins(`INSERT INTO coins_ledger (id,user_id,country_code,delta,balance_after,reason,idempotency_key,created_at)
       VALUES ('cl-2','u-EG','EG',-50,300,'boost_spend','k2',?)`, now);
  ins("INSERT INTO referral_profiles (user_id,country_code,code,created_at) VALUES ('u-EG','EG','SELLER1',?)", now);
  ins(`INSERT INTO referral_events (id,country_code,referrer_id,invitee_id,code,status,created_at)
       VALUES ('re-1','EG','heat-0','u-EG','FRIEND1','qualified',?)`, now);
  ins(`INSERT INTO user_resumes (user_id,country_code,url,file_name,mime_type,created_at,updated_at)
       VALUES ('u-EG','EG','https://example.test/cv.pdf','cv.pdf','application/pdf',?,?)`, now, now);
  ins(`INSERT INTO trust_identity_verifications (id,country_code,user_id,kind,status,verified_at,expires_at,created_at,updated_at)
       VALUES ('tiv-1','EG','u-EG','identity','verified',?,?,?,?)`,
    now, now + 86400000, now, now);
  const env = { DB: d1Shim(db), SESSION_SIGNING_KEY: KEY,
    PUBLIC_SITE_URL: 'https://example.test', DEFAULT_COUNTRY: 'EG' };
  return { db, env, now };
}
const call7 = (env, path, opts = {}) => {
  const req = new Request(`https://example.test${path}`, opts);
  return handlePhase7Route(req, env, new URL(req.url));
};

test('agent/search + discovery/listings parity keys, sort, cursor', async () => {
  const { env } = makeEnv();
  const agent = await (await call7(env,
    '/api/agent/search?country=EG&limit=2')).json();
  assert.equal(agent.count, 2);
  assert.equal(agent.items.length, 2);
  assert.equal(agent.listings.length, 2);
  assert.equal(agent.read_only, true);
  assert.equal(agent.sort, 'newest');
  assert.equal(agent.has_more, true);
  assert.equal(typeof agent.next_cursor, 'string');
  const page2 = await (await call7(env,
    `/api/agent/search?country=EG&limit=2&cursor=${agent.next_cursor}`)).json();
  assert.equal(page2.count, 1);
  assert.equal(page2.has_more, false);
  assert.equal(page2.next_cursor, null);
  assert.notEqual(page2.items[0].id, agent.items[0].id);
  const priced = await (await call7(env,
    '/api/agent/search?country=EG&sort=price_asc')).json();
  assert.equal(priced.sort, 'price_asc');
  assert.equal(priced.items[0].price_minor, 100000);
  assert.equal(priced.next_cursor, null);
  assert.equal((await call7(env,
    '/api/agent/search?country=EG&sort=bogus')).status, 400);
  assert.equal((await call7(env,
    '/api/agent/search?country=EG&cursor=not-a-cursor!!')).status, 400);
  const disc = await (await call7(env,
    '/api/discovery/listings?country=EG')).json();
  assert.equal(disc.count, 3);
  assert.equal(disc.items.length, 3);
  assert.equal(disc.read_only, true);
  assert.equal(disc.next_cursor, null);
  assert.equal('sort' in disc, false);
});

test('discovery preview/profile parity keys from real fields', async () => {
  const { env } = makeEnv();
  const preview = await (await call7(env,
    '/api/listings/discovery-preview?country=EG', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        title: 'هيونداي النترا 2020 للبيع', category: 'vehicles',
        city: 'القاهرة', price: 500000,
        description: 'وصف كامل ومفصل للسيارة بحالة ممتازة جدا للبيع الآن',
        custom_fields: { make: 'Hyundai', year: 2020 },
        images: ['https://example.test/a.jpg'],
      }),
    })).json();
  assert.equal(preview.preview, true);
  assert.equal(preview.source_language, 'ar');
  assert.deepEqual(preview.available_languages, ['ar']);
  assert.equal(preview.quality_score, 100);
  assert.deepEqual(preview.missing, []);
  assert.ok(preview.facts.some((f) => f.label === 'make'));
  assert.ok(preview.keywords.length > 0);
  const empty = await (await call7(env,
    '/api/listings/discovery-preview?country=EG', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: '{}',
    })).json();
  assert.equal(empty.quality_score, 0);
  assert.equal(empty.missing.length, 7);
  const profile = await (await call7(env,
    '/api/listings/l-0/discovery-profile?country=EG')).json();
  assert.equal(profile.listing_id, 'l-0');
  assert.equal(profile.source_language, 'ar');
  assert.deepEqual(profile.available_languages, ['ar']);
  assert.equal(profile.listing.id, 'l-0');
  assert.ok(!profile.missing.includes('image_present'));
  assert.ok(profile.facts.some((f) => f.label === 'price'));
  assert.ok(profile.quality_score >= 85);
});

test('market heat gated keys + heat/top, native list kept', async () => {
  const { env } = makeEnv();
  const heat = await (await call7(env,
    '/api/market/heat?country=EG&category=vehicles&city_id=city-EG')).json();
  assert.equal(heat.available, true);
  assert.equal(heat.category, 'vehicles');
  assert.equal(heat.city_id, 'city-EG');
  assert.equal(heat.heat_index, 80);
  assert.equal(heat.level, 'very_hot');
  assert.equal(heat.sample_band, '10-24');
  assert.equal(heat.active_supply, 3);
  assert.equal(heat.gate.min_distinct_users, 10);
  assert.ok(Array.isArray(heat.heat));
  const cold = await (await call7(env,
    '/api/market/heat?country=EG&category=phones&city=Cairo')).json();
  assert.equal(cold.available, false);
  assert.equal(cold.reason, 'insufficient_demand_sample');
  assert.equal('heat_index' in cold, false);
  const bare = await (await call7(env, '/api/market/heat?country=EG')).json();
  assert.equal(bare.available, false);
  assert.equal(bare.reason, 'category_and_city_required');
  assert.ok(Array.isArray(bare.heat));
  const top = await (await call7(env,
    '/api/market/heat/top?country=EG&city_id=city-EG')).json();
  assert.equal(top.items.length, 1);
  assert.equal(top.items[0].category, 'vehicles');
  assert.deepEqual(top.gate, { min_distinct_users: 10, window_days: 30 });
  assert.ok(Array.isArray(top.heat));
});

test('PUT /users/me backend parity keys from real tables', async () => {
  const { db, env, now } = makeEnv();
  // 5 qualified invites => compute_level 2 (backend 1-4 semantics);
  // lifetime earned 350 was level 3 on the retired earned ladder.
  for (let i = 1; i <= 5; i++) {
    db.prepare(`INSERT INTO referral_events (id,country_code,referrer_id,invitee_id,code,status,created_at)
                VALUES (?,?,?,?,?,'qualified',?)`)
      .run(`re-q${i}`, 'EG', 'u-EG', `heat-${i}`, `Q${i}`, now);
  }
  const sid = crypto.randomUUID();
  const tok = await signSessionJwt(
    { sub: 'u-EG', country: 'EG', role: 'user', sid }, KEY, { nowMs: now });
  db.prepare(`INSERT INTO sessions (id,user_id,token_hash,refresh_hash,created_at,last_used_at,expires_at)
              VALUES (?,?,?,?,?,?,?)`)
    .run(sid, 'u-EG', await sha256Hex(tok), await sha256Hex(`${tok}:r`),
      now, now, now + 86400000);
  const req = new Request('https://example.test/api/users/me', {
    method: 'PUT',
    headers: { authorization: `Bearer ${tok}`,
      'content-type': 'application/json' },
    body: JSON.stringify({ name: 'Seller Two' }),
  });
  const res = await handleGapRoute(req, env, new URL(req.url));
  assert.equal(res.status, 200);
  const me = await res.json();
  assert.equal(me.name, 'Seller Two');
  assert.equal(me.banned, false);
  assert.equal(me.bio, 'بائع موثوق');
  // Earned-only balance/code exposed; no level surface.
  assert.equal(typeof me.coins_balance, 'number');
  assert.ok('referral_code' in me);
  assert.ok('referred_by' in me);
  assert.equal('coins_level' in me, false);
  assert.equal(me.resume.file_name, 'cv.pdf');
  assert.equal(me.trust_score, null); // S09 single truth: /users/me/trust
  assert.equal(me.verified, false); // identity legally blocked (S09)
  assert.deepEqual(Object.keys(me.chat_privacy).sort(),
    ['last_seen', 'online', 'read_receipts', 'typing']);
});
