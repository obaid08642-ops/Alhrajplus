// Discover slice 3 regression (2027-01-01): seller/store/coins/
// referral/requests/services/jobs/entities undiscovered-defect fixes.
// Real SQLite + every real migration + D1 shim, through the real
// router. No payments, no wallet, earned-only coins, no samples.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { handleRequest } from '../src/index.ts';
import { normalizeArabic } from '../src/logic.mjs';
import { signSessionJwt, sha256Hex } from '../src/auth.mjs';

const KEY = 'test-signing-key-discover-seller-coins-suite';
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


function seedEntity(db, over = {}) {
  const now = Date.now();
  const row = {
    id: 'ent-1', country_code: 'EG', owner_id: 'owner-eg',
    kind: 'store', name: 'متجر النور', slug: 'ent-1', status: 'active',
    created_at: now, ...over,
  };
  db.prepare(
    'INSERT INTO seller_entities (id,country_code,owner_id,kind,name,slug,' +
    'description,city,categories_json,status,created_at,updated_at) ' +
    'VALUES (?,?,?,?,?,?,?,?,?,?,?,?)',
  ).run(row.id, row.country_code, row.owner_id, row.kind, row.name,
    row.slug, '', 'القاهرة', '[]', row.status, row.created_at,
    row.created_at);
  return row;
}
function seedMember(db, entityId, userId, role = 'member',
  status = 'active') {
  const now = Date.now();
  db.prepare(
    'INSERT INTO seller_entity_members (id,entity_id,country_code,user_id,' +
    'role,status,invited_by,created_at,updated_at,joined_at) ' +
    'VALUES (?,?,?,?,?,?,?,?,?,?)',
  ).run(`mem-${entityId}-${userId}`, entityId, 'EG', userId, role, status,
    'owner-eg', now, now, status === 'active' ? now : null);
}
function seedJob(db, over = {}) {
  const now = Date.now();
  const row = {
    id: 'job-1', seller_id: 'owner-eg', title: 'مطلوب محاسب',
    created_at: now, attrs: {
      post_type: 'offer', subcategory: 'accounting',
      company_name: 'شركة النيل', work_type: 'full_time',
    }, ...over,
  };
  db.prepare(
    'INSERT INTO listings (id,country_code,seller_id,category_id,city_id,' +
    'region_id,slug,title,description,title_norm,desc_norm,price_minor,' +
    'currency_code,price_type,condition,status,attrs_json,sort_at,' +
    'published_at,expires_at,created_at,updated_at) ' +
    'VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
  ).run(row.id, 'EG', row.seller_id, 'cat-eg-jobs', 'city-cairo',
    'region-city-cairo', row.id, row.title, 'وصف الوظيفة الكامل هنا',
    normalizeArabic(row.title), normalizeArabic('وصف الوظيفة'),
    100000, 'EGP', 'fixed', 'used', 'active',
    JSON.stringify(row.attrs), row.created_at, row.created_at,
    now + 86400000, row.created_at, row.created_at);
  return row;
}
function seedJobsCategory(db) {
  const now = Date.now();
  db.prepare(
    'INSERT OR IGNORE INTO categories (id,country_code,parent_id,slug,' +
    'name_ar,created_at,updated_at) VALUES (?,?,?,?,?,?,?)',
  ).run('cat-eg-jobs', 'EG', null, 'jobs', 'وظائف', now, now);
}

test('paused entity: owner/member can open+resume, others get 404', async () => {
  const db = makeDb(); const env = envWith(db);
  seedEntity(db, { status: 'paused' });
  seedMember(db, 'ent-1', 'member-eg');
  let res = await get(env, '/api/seller-entities/ent-1?country_code=EG');
  assert.equal(res.status, 404, 'guest');
  res = await get(env, '/api/seller-entities/ent-1?country_code=EG',
    'outsider-eg', 'EG');
  assert.equal(res.status, 404, 'outsider');
  res = await get(env, '/api/seller-entities/ent-1?country_code=SA',
    'owner-sa', 'SA');
  assert.equal(res.status, 404, 'foreign country');
  res = await get(env, '/api/seller-entities/ent-1?country_code=EG',
    'member-eg', 'EG');
  assert.equal(res.status, 200, 'active member');
  assert.match(res.headers.get('cache-control') || '', /no-store/);
  res = await get(env, '/api/seller-entities/ent-1?country_code=EG',
    'owner-eg', 'EG');
  assert.equal(res.status, 200, 'owner');
  const body = await jsonOf(res);
  assert.equal(body.status, 'paused');
  // Resume from that very page (the old one-way lockout).
  res = await send(env, '/api/seller-entities/ent-1', 'owner-eg', 'EG',
    { status: 'active', country_code: 'EG' }, 'PATCH');
  assert.equal(res.status, 200);
  res = await get(env, '/api/seller-entities/ent-1?country_code=EG');
  assert.equal(res.status, 200, 'public again after resume');
});

test('entities directory: total/offset/sort/search/kind', async () => {
  const db = makeDb(); const env = envWith(db);
  const now = Date.now();
  for (let i = 0; i < 25; i += 1) {
    seedEntity(db, {
      id: `ent-${i}`, slug: `ent-${i}`,
      name: i === 24 ? 'معرض الزهراء' : `متجر رقم ${i}`,
      kind: i % 2 ? 'agency' : 'store',
      created_at: now - i * 1000,
    });
  }
  let res = await get(env,
    '/api/seller-entities?country_code=EG&limit=20&offset=20');
  let body = await jsonOf(res);
  assert.equal(body.total, 25);
  assert.equal(body.items.length, 5);
  assert.equal(body.has_more, false);
  res = await get(env,
    '/api/seller-entities?country_code=EG&limit=5&sort=oldest');
  body = await jsonOf(res);
  assert.equal(body.items[0].id, 'ent-24');
  res = await get(env,
    '/api/seller-entities?country_code=EG&sort=name&limit=50');
  body = await jsonOf(res);
  assert.equal(body.items.length, 25);
  res = await get(env,
    `/api/seller-entities?country_code=EG&q=${encodeURIComponent('الزهراء')}`);
  body = await jsonOf(res);
  assert.equal(body.total, 1);
  assert.equal(body.items[0].id, 'ent-24');
  res = await get(env,
    '/api/seller-entities?country_code=EG&kind=agency&limit=50');
  body = await jsonOf(res);
  assert.equal(body.total, 12);
  res = await get(env,
    '/api/seller-entities?country_code=EG&sort=bogus');
  assert.equal(res.status, 422);
  res = await get(env,
    '/api/seller-entities?country_code=EG&offset=-1');
  assert.equal(res.status, 422);
});

test('entity listings + audit + mine-joined pagination', async () => {
  const db = makeDb(); const env = envWith(db);
  seedEntity(db);
  seedMember(db, 'ent-1', 'member-eg');
  for (let i = 0; i < 25; i += 1) {
    seedListing(db, {
      id: `el-${i}`, seller_id: 'owner-eg', entity_id: 'ent-1',
      giveaway_kind: null, giveaway_state: null,
      giveaway_condition: null, price_type: 'fixed', price_minor: 100,
      title: `إعلان كيان ${i}`, created_at: Date.now() - i * 1000,
    });
  }
  let res = await get(env,
    '/api/seller-entities/ent-1?country_code=EG&listings_limit=20' +
    '&listings_offset=20');
  let body = await jsonOf(res);
  assert.equal(body.listings_total, 25);
  assert.equal(body.listings.length, 5);
  assert.equal(body.listings_has_more, false);
  const now = Date.now();
  for (let i = 0; i < 12; i += 1) {
    db.prepare(
      'INSERT INTO seller_entity_audit (id,entity_id,actor_id,action,' +
      'meta_json,created_at) VALUES (?,?,?,?,?,?)',
    ).run(`aud-${i}`, 'ent-1', 'owner-eg', 'edit', '{}', now - i * 1000);
  }
  res = await get(env,
    '/api/seller-entities/ent-1/audit?country_code=EG&limit=5&offset=10',
    'owner-eg', 'EG');
  body = await jsonOf(res);
  assert.equal(body.total, 12);
  assert.equal(body.items.length, 2);
  assert.equal(body.has_more, false);
  // Joined pagination beyond the old hard 50 cap shape.
  for (let i = 0; i < 3; i += 1) {
    seedEntity(db, { id: `joined-${i}`, slug: `joined-${i}`,
      owner_id: 'outsider-eg', name: `كيان منضم ${i}` });
    seedMember(db, `joined-${i}`, 'member-eg');
  }
  res = await get(env,
    '/api/seller-entities/mine?country_code=EG&joined_limit=2' +
    '&joined_offset=2', 'member-eg', 'EG');
  body = await jsonOf(res);
  assert.equal(body.joined_total, 4);
  assert.equal(body.joined.length, 2);
  assert.equal(body.joined_has_more, false);
});

test('company jobs: real total, pagination, subcategory/city, seeker out',
  async () => {
    const db = makeDb(); const env = envWith(db);
    seedJobsCategory(db);
    for (let i = 0; i < 3; i += 1) {
      seedJob(db, { id: `job-${i}`, title: `وظيفة ${i}`,
        created_at: Date.now() - i * 1000 });
    }
    seedJob(db, { id: 'job-seeker', title: 'باحث عن عمل',
      attrs: { post_type: 'seeker', subcategory: 'job_seeker' } });
    let res = await get(env,
      '/api/employers/owner-eg?country_code=EG&limit=2&offset=0');
    let body = await jsonOf(res);
    assert.equal(res.status, 200);
    assert.equal(body.active_jobs_count, 3);
    assert.equal(body.active_jobs.length, 2);
    assert.equal(body.jobs_has_more, true);
    assert.equal(body.active_jobs[0].subcategory, 'accounting');
    assert.equal(body.active_jobs[0].city, 'القاهرة');
    res = await get(env,
      '/api/employers/owner-eg?country_code=EG&limit=2&offset=2');
    body = await jsonOf(res);
    assert.equal(body.active_jobs.length, 1);
    assert.equal(body.jobs_has_more, false);
    assert.ok(!JSON.stringify(body).includes('job-seeker'));
    res = await get(env,
      '/api/employers/owner-eg?country_code=EG&sort=oldest&limit=1');
    body = await jsonOf(res);
    assert.equal(body.active_jobs[0].id, 'job-2');
  });

test('applications status filter incl. legacy filter aliases', async () => {
  const db = makeDb(); const env = envWith(db);
  seedJobsCategory(db);
  const now = Date.now();
  const statuses = ['submitted', 'viewed', 'shortlisted', 'hired',
    'rejected', 'withdrawn'];
  statuses.forEach((status, i) => {
    seedJob(db, { id: `job-app-${i}`, title: `وظيفة تقديم ${i}` });
    db.prepare(
      'INSERT INTO job_applications (id,country_code,listing_id,' +
      'applicant_id,owner_id,status,created_at,updated_at) ' +
      'VALUES (?,?,?,?,?,?,?,?)',
    ).run(`app-${i}`, 'EG', `job-app-${i}`, 'member-eg', 'owner-eg', status,
      now - i * 1000, now);
  });
  for (const [filter, expected] of [['viewed', 1], ['shortlisted', 1],
    ['hired', 1], ['submitted', 1], ['rejected', 1],
    ['reviewing', 1], ['interview', 1], ['accepted', 1]]) {
    const res = await get(env,
      `/api/users/me/job-applications?status=${filter}`,
      'member-eg', 'EG');
    const body = await jsonOf(res);
    assert.equal(res.status, 200, filter);
    assert.equal((Array.isArray(body) ? body : body.items).length,
      expected, filter);
  }
  const res = await get(env,
    '/api/users/me/job-applicants?status=hired', 'owner-eg', 'EG');
  const body = await jsonOf(res);
  assert.equal((Array.isArray(body) ? body : body.items).length, 1);
  const bad = await get(env,
    '/api/users/me/job-applications?status=bogus', 'member-eg', 'EG');
  assert.equal(bad.status, 422);
});

test('seller listings sort: price/views/oldest + invalid rejected',
  async () => {
    const db = makeDb(); const env = envWith(db);
    const now = Date.now();
    seedListing(db, { id: 's-1', seller_id: 'owner-eg', price_minor: 300,
      price_type: 'fixed', giveaway_kind: null, giveaway_state: null,
      giveaway_condition: null, title: 'إعلان أول', created_at: now });
    seedListing(db, { id: 's-2', seller_id: 'owner-eg', price_minor: 100,
      price_type: 'fixed', giveaway_kind: null, giveaway_state: null,
      giveaway_condition: null, title: 'إعلان ثان',
      created_at: now - 10000 });
    db.prepare('UPDATE listings SET view_count = 50 WHERE id = ?')
      .run('s-2');
    let res = await get(env,
      '/api/sellers/owner-eg/listings?country_code=EG&sort=price_asc');
    let body = await jsonOf(res);
    assert.equal(body.items[0].id, 's-2');
    assert.equal(body.sort, 'price_asc');
    res = await get(env,
      '/api/sellers/owner-eg/listings?country_code=EG&sort=price_desc');
    body = await jsonOf(res);
    assert.equal(body.items[0].id, 's-1');
    res = await get(env,
      '/api/sellers/owner-eg/listings?country_code=EG&sort=views');
    body = await jsonOf(res);
    assert.equal(body.items[0].id, 's-2');
    res = await get(env,
      '/api/sellers/owner-eg/listings?country_code=EG&sort=bogus');
    assert.equal(res.status, 400);
  });

test('dashboard list_limit + reconfirm-due offset', async () => {
  const db = makeDb(); const env = envWith(db);
  const now = Date.now();
  for (let i = 0; i < 8; i += 1) {
    seedListing(db, { id: `rej-${i}`, seller_id: 'owner-eg',
      status: 'rejected', price_type: 'fixed', price_minor: 100,
      giveaway_kind: null, giveaway_state: null,
      giveaway_condition: null, title: `مرفوض ${i}`,
      created_at: now - i * 1000 });
  }
  for (let i = 0; i < 3; i += 1) {
    seedListing(db, { id: `due-${i}`, seller_id: 'owner-eg',
      price_type: 'fixed', price_minor: 100, giveaway_kind: null,
      giveaway_state: null, giveaway_condition: null,
      title: `مستحق تأكيد ${i}`, created_at: now - 3 * 86400000 - i });
  }
  db.prepare(
    "UPDATE listings SET sort_at = ? WHERE id LIKE 'due-%'",
  ).run(now - 3 * 86400000);
  let res = await get(env, '/api/seller/dashboard?country_code=EG',
    'owner-eg', 'EG');
  let body = await jsonOf(res);
  assert.equal(res.status, 200);
  assert.equal(body.action_lists.rejected.length, 5);
  assert.equal(body.list_limit, 5);
  res = await get(env,
    '/api/seller/dashboard?country_code=EG&list_limit=20',
    'owner-eg', 'EG');
  body = await jsonOf(res);
  assert.equal(body.action_lists.rejected.length, 8);
  assert.equal(body.list_limit, 20);
  res = await get(env,
    '/api/listings/reconfirm-due?country_code=EG&limit=2&offset=2',
    'owner-eg', 'EG');
  body = await jsonOf(res);
  assert.equal(body.total, 3);
  assert.equal(body.items.length, 1);
  assert.equal(body.has_more, false);
});
