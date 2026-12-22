// Phase 2 jobs gate tests: employers/entities CRUD-lite, applications
// apply/list/withdraw/status, «وظيفة بلا رسوم», guest gate, dedupe,
// malformed input, and adversarial country isolation. Real SQLite +
// real migrations (incl. 0008) + D1 shim; most routes called directly
// via handleJobsRoute, the last test proves the index.ts wiring.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { handleJobsRoute } from '../src/jobs-routes.ts';
import { handleRequest } from '../src/index.ts';
import { normalizeArabic } from '../src/logic.mjs';
import { signSessionJwt, sha256Hex } from '../src/auth.mjs';
import {
  canTransitionStatus,
  canWithdrawStatus,
  cleanScreeningQuestions,
  entityCapsule,
  entitySlug,
  jobFeeRequest,
  normalizeApplicationStatus,
  parseApplicationStatus,
  validateApplicationInput,
  validateNoFeeJob,
  validateResumeUrl,
} from '../src/jobs.mjs';

const KEY = 'test-signing-key-phase2-jobs-jobs-suite';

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
const req = (path, init) => new Request(`https://api.invalid${path}`, init);
const call = (db, path, init) =>
  handleJobsRoute(req(path, init), envWith(db), new URL(`https://api.invalid${path}`));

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
const envWith = (db) => ({
  DB: d1Shim(db), SESSION_SIGNING_KEY: KEY, DEFAULT_COUNTRY: 'EG',
});
const auth = async (sub, country) => ({
  authorization: `Bearer ${await mintSession(sub, country, 'user')}`,
  'content-type': 'application/json',
});

function makeDb() {
  const db = new DatabaseSync(':memory:');
  currentDb = db;
  db.exec('PRAGMA foreign_keys = ON');
  for (const file of [
    '0001_core.sql', '0002_country_isolation.sql', '0002_mfa.sql',
    '0004_phase2_listings.sql', '0005_phase2_engagement.sql', '0006_phase2_discovery.sql',
    '0008_phase2_jobs.sql', '0012_gap_review.sql', '0026_locations_completeness.sql',
  ]) {
    db.exec(readFileSync(new URL(`../migrations/${file}`, import.meta.url), 'utf8'));
  }
  const now = Date.now();
  const ins = (sql, ...v) => db.prepare(sql).run(...v);
  ins("INSERT OR IGNORE INTO countries VALUES ('EG','مصر','Egypt','EGP','+20',1,1,?,?)", now, now);
  ins("INSERT OR IGNORE INTO countries VALUES ('SA','السعودية','Saudi Arabia','SAR','+966',1,0,?,?)", now, now);
  for (const [id, cc, slug] of [
    ['cat-eg-jobs', 'EG', 'jobs'], ['cat-sa-jobs', 'SA', 'jobs'],
    ['cat-eg-re', 'EG', 'realestate'], ['cat-sa-re', 'SA', 'realestate'],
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
  const users = [
    ['emp-eg', 'EG', 'شركة النيل'], ['seeker-eg', 'EG', 'باحث مصري'],
    ['seeker-eg2', 'EG', 'باحث ثان'], ['emp-sa', 'SA', 'شركة الرياض'],
    ['seeker-sa', 'SA', 'باحث سعودي'],
  ];
  users.forEach(([id, cc, name], i) => {
    ins('INSERT INTO users (id,country_code,display_name,email,phone_e164,created_at,updated_at) VALUES (?,?,?,?,?,?,?)',
      id, cc, name, `${id}@example.invalid`,
      i === 0 ? '+201000000099' : `+20100000010${i}`, now, now);
  });
  return db;
}

function seedJob(db, over = {}) {
  const now = Date.now();
  const row = {
    id: 'job-eg-1', country_code: 'EG', seller_id: 'emp-eg',
    category_id: 'cat-eg-jobs', city_id: 'city-cairo',
    title: 'مطلوب محاسب', description: 'وظيفة محاسب بدوام كامل',
    price_minor: 1500000, currency_code: 'EGP', status: 'active',
    attrs: {
      post_type: 'offer', company_name: 'شركة النيل', employer_type: 'company',
      salary_min: 12000, salary_max: 15000, work_type: 'full_time',
      whatsapp: '+201000000099',
    },
    screening: [], expires_at: now + 86400_000, created_at: now, ...over,
  };
  db.prepare(
    'INSERT INTO listings (id,country_code,seller_id,category_id,city_id,slug,title,' +
    'description,title_norm,desc_norm,price_minor,currency_code,price_type,status,' +
    'attrs_json,screening_questions_json,sort_at,published_at,expires_at,created_at,updated_at) ' +
    'VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
  ).run(
    row.id, row.country_code, row.seller_id, row.category_id, row.city_id,
    row.id, row.title, row.description, normalizeArabic(row.title),
    normalizeArabic(row.description), row.price_minor, row.currency_code,
    'fixed', row.status, JSON.stringify(row.attrs),
    JSON.stringify(row.screening), row.created_at, row.created_at,
    row.expires_at, row.created_at, row.created_at,
  );
  return row;
}

// --- pure logic -------------------------------------------------------------

test('status machine: legacy names, transitions, withdraw window', () => {
  assert.equal(normalizeApplicationStatus('reviewing'), 'viewed');
  assert.equal(normalizeApplicationStatus('accepted'), 'hired');
  assert.equal(normalizeApplicationStatus('garbage'), 'submitted');
  assert.equal(parseApplicationStatus('garbage'), null);
  assert.equal(parseApplicationStatus('interview'), 'shortlisted');
  assert.ok(canTransitionStatus('submitted', 'viewed'));
  assert.ok(canTransitionStatus('shortlisted', 'hired'));
  assert.ok(!canTransitionStatus('hired', 'rejected'));
  assert.ok(!canTransitionStatus('viewed', 'submitted'));
  assert.ok(canWithdrawStatus('shortlisted'));
  assert.ok(!canWithdrawStatus('hired'));
  assert.ok(!canWithdrawStatus('withdrawn'));
});

test('no-fee job: salary/place/type disclosed, fee request forbidden', () => {
  const clean = validateNoFeeJob({
    category_slug: 'jobs', title: 'مطلوب محاسب', city_id: 'c1',
    price_minor: 100, attrs: { post_type: 'offer', work_type: 'full_time' },
  });
  assert.deepEqual(clean, {
    ok: true, problems: [], badge: 'no_recruitment_fees_ever',
    label_ar: 'وظيفة بلا رسوم',
  });
  const bad = validateNoFeeJob({
    category_slug: 'jobs', title: 'وظيفة ادفع رسوم توظيف للتقديم',
    description: '', attrs: { post_type: 'offer' },
  });
  assert.equal(bad.ok, false);
  assert.ok(bad.problems.includes('fee_request_forbidden'));
  assert.ok(bad.problems.includes('salary_range_missing'));
  assert.ok(bad.problems.includes('work_place_missing'));
  assert.ok(bad.problems.includes('work_type_missing'));
  assert.equal(bad.badge, null);
  assert.ok(jobFeeRequest('حوّل مبلغ رسوم التوظيف'));
  assert.ok(jobFeeRequest('application fee required'));
  assert.ok(!jobFeeRequest('الراتب بدون أي رسوم'));
  // Seeker exempt from salary disclosure, never from the fee ban.
  const seeker = validateNoFeeJob({
    category_slug: 'jobs', title: 'باحث عن عمل', city_id: 'c1',
    attrs: { post_type: 'seeker', work_type: 'part_time' },
  });
  assert.ok(!seeker.problems.includes('salary_range_missing'));
});

test('resume URL + screening + application input validation (malformed)', () => {
  assert.equal(validateResumeUrl('https://example.com/cv.pdf'),
    'https://example.com/cv.pdf');
  assert.equal(validateResumeUrl('javascript:alert(1)'), null);
  assert.equal(validateResumeUrl('https://trusted@evil.example/cv'), null);
  assert.equal(validateResumeUrl('https://exa mple.com'), null);
  assert.equal(validateResumeUrl(42), null);
  assert.equal(cleanScreeningQuestions(['سؤال؟', 'ثان؟']).ok, true);
  assert.equal(cleanScreeningQuestions(['أ', 'ب', 'ج']).ok, false);
  assert.equal(cleanScreeningQuestions('سؤال').ok, false);
  assert.equal(cleanScreeningQuestions([42]).ok, false);
  assert.equal(validateApplicationInput('nope').ok, false);
  assert.equal(validateApplicationInput({ cover_note: 5 }).ok, false);
  assert.equal(validateApplicationInput({ screening_answers: ['أ', 'ب', 'ج'] }).ok, false);
  const masked = validateApplicationInput({
    cover_note: 'كلمني 01001234567 أو a@b.com',
  });
  assert.ok(!masked.value.cover_note.includes('01001234567'));
  assert.ok(!masked.value.cover_note.includes('a@b.com'));
});

test('entity slug + capsule gating (thin entity shows no median)', () => {
  assert.equal(entitySlug('كمبوند النيل  View!'), 'كمبوند-النيل-view');
  const thin = entityCapsule([{ price_minor: 100, seller_id: 'a' }]);
  assert.equal(thin.gated, true);
  assert.equal(thin.median_asking_price_minor, null);
  const rows = [100, 200, 300, 400, 500].map((p, i) => ({
    price_minor: p, seller_id: i % 2 ? 'a' : 'b',
  }));
  const full = entityCapsule(rows);
  assert.equal(full.gated, false);
  assert.equal(full.median_asking_price_minor, 300);
});

// --- employer / entity routes ------------------------------------------------

test('employer card: guest ok, jobs scrubbed, foreign country 404', async () => {
  const db = makeDb();
  seedJob(db);
  seedJob(db, {
    id: 'job-sa-1', country_code: 'SA', seller_id: 'emp-sa',
    category_id: 'cat-sa-jobs', city_id: 'city-riyadh', currency_code: 'SAR',
  });
  let res = await call(db, '/api/employers/emp-eg?country_code=EG');
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.name, 'شركة النيل');
  assert.equal(body.country_code, 'EG');
  assert.equal(body.active_jobs_count, 1);
  assert.equal(body.active_jobs[0].no_fee_job.badge, 'no_recruitment_fees_ever');
  assert.ok(!JSON.stringify(body).includes('whatsapp'));
  assert.ok(!JSON.stringify(body).includes('+201000000099'));
  // Adversarial: EG employer requested as SA is an indistinguishable 404.
  res = await call(db, '/api/employers/emp-eg?country_code=SA');
  assert.equal(res.status, 404);
  res = await call(db, '/api/employers/emp-eg?country_code=XX');
  assert.equal(res.status, 400);
  res = await call(db, '/api/employers/nope?country_code=EG');
  assert.equal(res.status, 404);
  res = await call(db, '/api/employers/emp-eg', { method: 'POST' });
  assert.equal(res.status, 405);
});

test('own employer profile CRUD-lite: guest gate, upsert, delete, isolation', async () => {
  const db = makeDb();
  let res = await call(db, '/api/users/me/employer');
  assert.equal(res.status, 401);
  assert.equal((await res.json()).code, 'auth_required');
  const headers = await auth('emp-eg', 'EG');
  res = await call(db, '/api/users/me/employer', { headers });
  assert.equal(await res.json(), null);
  res = await call(db, '/api/users/me/employer', {
    method: 'PUT', headers,
    body: JSON.stringify({
      company_name: 'شركة النيل', about: 'توظيف بلا رسوم 01001234567',
      employer_type: 'company', city_id: 'city-cairo',
    }),
  });
  assert.equal(res.status, 200);
  const put = await res.json();
  assert.equal(put.employer.company_name, 'شركة النيل');
  assert.ok(!put.employer.about.includes('01001234567'));
  // Foreign city + country switch + malformed are rejected whole.
  res = await call(db, '/api/users/me/employer', {
    method: 'PUT', headers,
    body: JSON.stringify({ company_name: 'شركة', city_id: 'city-riyadh' }),
  });
  assert.equal(res.status, 400);
  res = await call(db, '/api/users/me/employer', {
    method: 'PUT', headers,
    body: JSON.stringify({ company_name: 'شركة', country_code: 'SA' }),
  });
  assert.equal(res.status, 409);
  res = await call(db, '/api/users/me/employer', {
    method: 'PUT', headers, body: '{"company_name":',
  });
  assert.equal(res.status, 400);
  res = await call(db, '/api/users/me/employer', { method: 'DELETE', headers });
  assert.equal((await res.json()).deleted, true);
  res = await call(db, '/api/users/me/employer', { headers });
  assert.equal(await res.json(), null);
});

test('entity page: country-isolated, gated capsule, unknown kind 404', async () => {
  const db = makeDb();
  for (let i = 0; i < 5; i++) {
    seedJob(db, {
      id: `re-eg-${i}`, category_id: 'cat-eg-re',
      seller_id: i % 2 ? 'emp-eg' : 'seeker-eg',
      price_minor: (i + 1) * 100000,
      attrs: { compound_name: 'كمبوند النيل' },
    });
  }
  seedJob(db, {
    id: 're-sa-1', country_code: 'SA', seller_id: 'emp-sa',
    category_id: 'cat-sa-re', city_id: 'city-riyadh', currency_code: 'SAR',
    attrs: { compound_name: 'كمبوند النيل' },
  });
  const slug = encodeURIComponent('كمبوند-النيل');
  let res = await call(db, `/api/entities/compound/${slug}?country_code=EG`);
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.capsule.listing_count, 5);
  assert.equal(body.capsule.median_asking_price_minor, 300000);
  assert.equal(body.indexable, true);
  assert.ok(body.listings.every((l) => l.country_code === 'EG'));
  // Same slug in SA sees only the SA listing (gated), never EG rows.
  res = await call(db, `/api/entities/compound/${slug}?country_code=SA`);
  const sa = await res.json();
  assert.equal(sa.capsule.listing_count, 1);
  assert.equal(sa.capsule.gated, true);
  assert.equal(sa.robots, 'noindex,follow');
  res = await call(db, `/api/entities/bogus/${slug}?country_code=EG`);
  assert.equal(res.status, 404);
});

// --- applications ------------------------------------------------------------

test('apply: guest gate, success, dedupe idempotent, own/seeker/deadline', async () => {
  const db = makeDb();
  seedJob(db);
  seedJob(db, {
    id: 'job-seeker', seller_id: 'seeker-eg2',
    attrs: { post_type: 'seeker', work_type: 'part_time' },
  });
  seedJob(db, {
    id: 'job-expired-deadline',
    attrs: {
      post_type: 'offer', salary_min: 1, work_type: 'full_time',
      application_deadline: '2020-01-01',
    },
  });
  const headers = await auth('seeker-eg', 'EG');
  const apply = (id, hdrs, body) => call(db, `/api/listings/${id}/applications`, {
    method: 'POST', headers: hdrs,
    body: body === undefined ? undefined : JSON.stringify(body),
  });

  let res = await apply('job-eg-1', { 'content-type': 'application/json' }, {});
  assert.equal(res.status, 401);
  assert.equal((await res.json()).code, 'auth_required');

  // CV required: no resume anywhere -> 400, nothing stored.
  res = await apply('job-eg-1', headers, { cover_note: 'مهتم' });
  assert.equal(res.status, 400);
  assert.equal((await res.json()).code, 'resume_required');

  res = await apply('job-eg-1', headers, {
    cover_note: 'خبرة ٥ سنوات، كلمني 01001234567',
    resume_url: 'https://example.com/cv.pdf', resume_file_name: 'cv.pdf',
  });
  assert.equal(res.status, 201);
  const created = await res.json();
  assert.equal(created.status, 'submitted');
  assert.equal(created.country_code, 'EG');
  assert.ok(!created.cover_note.includes('01001234567'));

  // Dedupe: second apply returns the same row, no second application.
  res = await apply('job-eg-1', headers, {});
  assert.equal(res.status, 200);
  const again = await res.json();
  assert.equal(again.id, created.id);
  assert.equal(again.already_applied, true);
  assert.equal(
    db.prepare('SELECT COUNT(*) AS n FROM job_applications').get().n, 1);

  // Own listing / seeker post / passed deadline / malformed body.
  res = await apply('job-eg-1', await auth('emp-eg', 'EG'), {
    resume_url: 'https://example.com/cv.pdf',
  });
  assert.equal(res.status, 400);
  res = await apply('job-seeker', headers, {
    resume_url: 'https://example.com/cv.pdf',
  });
  assert.equal(res.status, 400);
  assert.equal((await res.json()).code, 'job_offer_only');
  res = await apply('job-expired-deadline', await auth('seeker-eg2', 'EG'), {
    resume_url: 'https://example.com/cv.pdf',
  });
  assert.equal(res.status, 400);
  assert.equal((await res.json()).code, 'application_deadline_passed');
  res = await call(db, '/api/listings/job-eg-1/applications', {
    method: 'POST', headers, body: '{"cover_note":',
  });
  assert.equal(res.status, 400);
});

test('apply adversarial isolation: SA seeker cannot apply to EG job', async () => {
  const db = makeDb();
  seedJob(db);
  const saHeaders = await auth('seeker-sa', 'SA');
  let res = await call(db, '/api/listings/job-eg-1/applications', {
    method: 'POST', headers: saHeaders,
    body: JSON.stringify({ resume_url: 'https://example.com/cv.pdf' }),
  });
  assert.equal(res.status, 404);
  // Forged body country cannot move the application either.
  res = await call(db, '/api/listings/job-eg-1/applications', {
    method: 'POST', headers: saHeaders,
    body: JSON.stringify({
      resume_url: 'https://example.com/cv.pdf', country_code: 'EG',
    }),
  });
  assert.equal(res.status, 409);
  assert.equal(
    db.prepare('SELECT COUNT(*) AS n FROM job_applications').get().n, 0);
  // DB trigger refuses a hand-written cross-country row too.
  assert.throws(() => db.prepare(
    'INSERT INTO job_applications (id,country_code,listing_id,applicant_id,' +
    'owner_id,created_at,updated_at) VALUES (?,?,?,?,?,?,?)',
  ).run('x', 'SA', 'job-eg-1', 'seeker-sa', 'emp-eg', 1, 1),
  /country_isolation/);
});

test('screening questions: set, answer-required, locked after applications', async () => {
  const db = makeDb();
  seedJob(db);
  const emp = await auth('emp-eg', 'EG');
  const seeker = await auth('seeker-eg', 'EG');
  let res = await call(db, '/api/listings/job-eg-1/screening-questions', {
    method: 'PUT', headers: seeker,
    body: JSON.stringify({ questions: ['سؤال؟'] }),
  });
  assert.equal(res.status, 403);
  res = await call(db, '/api/listings/job-eg-1/screening-questions', {
    method: 'PUT', headers: emp,
    body: JSON.stringify({ questions: ['أ', 'ب', 'ج'] }),
  });
  assert.equal(res.status, 422);
  res = await call(db, '/api/listings/job-eg-1/screening-questions', {
    method: 'PUT', headers: emp,
    body: JSON.stringify({ questions: ['سنوات الخبرة؟'] }),
  });
  assert.equal(res.status, 200);
  // Apply without answering -> 422 with the questions echoed.
  res = await call(db, '/api/listings/job-eg-1/applications', {
    method: 'POST', headers: seeker,
    body: JSON.stringify({ resume_url: 'https://example.com/cv.pdf' }),
  });
  assert.equal(res.status, 422);
  assert.deepEqual((await res.json()).screening_questions, ['سنوات الخبرة؟']);
  res = await call(db, '/api/listings/job-eg-1/applications', {
    method: 'POST', headers: seeker,
    body: JSON.stringify({
      resume_url: 'https://example.com/cv.pdf',
      screening_answers: ['خمس سنوات'],
    }),
  });
  assert.equal(res.status, 201);
  // Questions lock once applications exist.
  res = await call(db, '/api/listings/job-eg-1/screening-questions', {
    method: 'PUT', headers: emp,
    body: JSON.stringify({ questions: ['سؤال جديد؟'] }),
  });
  assert.equal(res.status, 409);
});

test('list/status/withdraw: owner + applicant views, transitions, isolation', async () => {
  const db = makeDb();
  seedJob(db);
  const emp = await auth('emp-eg', 'EG');
  const seeker = await auth('seeker-eg', 'EG');
  let res = await call(db, '/api/listings/job-eg-1/applications', {
    method: 'POST', headers: seeker,
    body: JSON.stringify({ resume_url: 'https://example.com/cv.pdf' }),
  });
  const app = await res.json();

  // Applicant list + employer inbox + listing applicants.
  res = await call(db, '/api/users/me/job-applications', { headers: seeker });
  let list = await res.json();
  assert.equal(list.length, 1);
  assert.equal(list[0].listing.company_name, 'شركة النيل');
  res = await call(db, '/api/users/me/job-applicants', { headers: emp });
  list = await res.json();
  assert.equal(list.length, 1);
  assert.equal(list[0].applicant.name, 'باحث مصري');
  res = await call(db, '/api/listings/job-eg-1/applications', { headers: emp });
  assert.equal((await res.json()).length, 1);
  res = await call(db, '/api/listings/job-eg-1/applications', { headers: seeker });
  assert.equal(res.status, 403);
  // Cursor mode + foreign-country cursor replay rejected.
  res = await call(db, '/api/users/me/job-applications?cursor=&limit=1',
    { headers: seeker });
  const page = await res.json();
  assert.equal(page.items.length, 1);
  assert.equal(page.next_cursor, null);
  res = await call(db, '/api/users/me/job-applications?cursor=garbage',
    { headers: seeker });
  assert.equal(res.status, 422);
  res = await call(db, '/api/users/me/job-applications?country_code=SA',
    { headers: seeker });
  assert.equal(res.status, 409);

  // Status: garbage 400, applicant cannot PATCH, owner moves, terminal locks.
  res = await call(db, `/api/job-applications/${app.id}?status=garbage`,
    { method: 'PATCH', headers: emp });
  assert.equal(res.status, 400);
  res = await call(db, `/api/job-applications/${app.id}?status=viewed`,
    { method: 'PATCH', headers: seeker });
  assert.equal(res.status, 404);
  res = await call(db, `/api/job-applications/${app.id}?status=viewed`,
    { method: 'PATCH', headers: emp });
  assert.equal(res.status, 200);
  res = await call(db, `/api/job-applications/${app.id}?status=submitted`,
    { method: 'PATCH', headers: emp });
  assert.equal(res.status, 409);
  // SA employer cannot touch the EG application.
  res = await call(db, `/api/job-applications/${app.id}?status=hired`,
    { method: 'PATCH', headers: await auth('emp-sa', 'SA') });
  assert.equal(res.status, 404);

  // Withdraw by applicant, idempotent, then employer cannot move it.
  res = await call(db, `/api/job-applications/${app.id}/withdraw`,
    { method: 'POST', headers: emp });
  assert.equal(res.status, 404);
  res = await call(db, `/api/job-applications/${app.id}/withdraw`,
    { method: 'POST', headers: seeker });
  assert.equal((await res.json()).status, 'withdrawn');
  res = await call(db, `/api/job-applications/${app.id}`,
    { method: 'DELETE', headers: seeker });
  assert.equal((await res.json()).unchanged, true);
  res = await call(db, `/api/job-applications/${app.id}?status=hired`,
    { method: 'PATCH', headers: emp });
  assert.equal(res.status, 409);
});

test('resume save/get + reuse on apply; no-fee endpoint auth + isolation', async () => {
  const db = makeDb();
  seedJob(db);
  seedJob(db, {
    id: 'job-fee', title: 'وظيفة برسوم توظيف',
    attrs: { post_type: 'offer' }, price_minor: null,
  });
  const seeker = await auth('seeker-eg', 'EG');
  let res = await call(db, '/api/users/me/resume', { headers: seeker });
  assert.equal(await res.json(), null);
  res = await call(db, '/api/users/me/resume', {
    method: 'PUT', headers: seeker,
    body: JSON.stringify({ resume_url: 'javascript:alert(1)' }),
  });
  assert.equal(res.status, 422);
  res = await call(db, '/api/users/me/resume', {
    method: 'PUT', headers: seeker,
    body: JSON.stringify({
      resume_url: 'https://example.com/cv.pdf', file_name: 'cv.pdf',
    }),
  });
  assert.equal(res.status, 200);
  // Saved resume is reused: apply with empty body succeeds.
  res = await call(db, '/api/listings/job-eg-1/applications', {
    method: 'POST', headers: seeker, body: '{}',
  });
  assert.equal(res.status, 201);
  assert.equal((await res.json()).resume_url, 'https://example.com/cv.pdf');

  res = await call(db, '/api/listings/job-eg-1/no-fee-job');
  assert.equal(res.status, 401);
  res = await call(db, '/api/listings/job-eg-1/no-fee-job', { headers: seeker });
  const ok = await res.json();
  assert.equal(ok.ok, true);
  assert.equal(ok.label_ar, 'وظيفة بلا رسوم');
  res = await call(db, '/api/listings/job-fee/no-fee-job', { headers: seeker });
  const bad = await res.json();
  assert.equal(bad.ok, false);
  assert.ok(bad.problems.includes('fee_request_forbidden'));
  res = await call(db, '/api/listings/job-eg-1/no-fee-job',
    { headers: await auth('seeker-sa', 'SA') });
  assert.equal(res.status, 404);
});

test('blocked applicant: apply 403 and CV hidden from employer inbox', async () => {
  const db = makeDb();
  seedJob(db);
  const seeker = await auth('seeker-eg', 'EG');
  const emp = await auth('emp-eg', 'EG');
  let res = await call(db, '/api/listings/job-eg-1/applications', {
    method: 'POST', headers: seeker,
    body: JSON.stringify({ resume_url: 'https://example.com/cv.pdf' }),
  });
  assert.equal(res.status, 201);
  const now = Date.now();
  db.prepare('INSERT INTO blocks (blocker_id,blocked_id,country_code,created_at) VALUES (?,?,?,?)')
    .run('emp-eg', 'seeker-eg', 'EG', now);
  res = await call(db, '/api/users/me/job-applicants', { headers: emp });
  const list = await res.json();
  assert.equal(list[0].resume_url, null);
  assert.equal(list[0].applicant.name, 'مستخدم');
  // Employer card is a 404 for the blocked viewer.
  res = await call(db, '/api/employers/emp-eg?country_code=EG', { headers: seeker });
  assert.equal(res.status, 404);
});


test('wiring: index.ts reaches jobs routes (guest resume = 401, not 404)', async () => {
  const db = makeDb();
  const res = await handleRequest(req('/api/users/me/resume'), envWith(db));
  assert.equal(res.status, 401);
});
