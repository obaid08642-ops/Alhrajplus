// Malformed-input hardening for src/jobs-routes.ts (2026-12-22):
// garbage bodies/params/DB rows/write results must fail closed with
// containment -- never a fake success, a cross-market move, extra-column
// or foreign-row leaks, or a thrown internal message. Direct
// classifieds only; applying is always free.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { handleJobsRoute } from '../src/jobs-routes.ts';
import { signSessionJwt, sha256Hex } from '../src/auth.mjs';

const KEY = 'test-signing-key-not-a-real-secret-0123456789';
const NOW = Date.now();
const BIDI = 'evil\u202egnp';
const userRow = (p = {}) => ({
  id: 'user-1', country_code: 'EG', display_name: 'User One', role: 'user',
  status: 'active', deleted_at: null, created_at: NOW - 100000,
  email_verified_at: NOW - 90000, phone_verified_at: null, ...p,
});
const profileRow = (p = {}) => ({
  user_id: 'user-1', country_code: 'EG', company_name: 'Nile Co', about: 'About',
  employer_type: 'company', company_size: '11-50', sector: 'tech',
  logo_url: 'https://cdn.example.com/logo.png', city_id: 'city-1',
  created_at: NOW - 50000, updated_at: NOW - 40000, ...p,
});
const jobRow = (p = {}) => ({
  id: 'job-1', slug: 'job-1', title: 'Accountant wanted', description: 'Full time',
  city_id: 'city-1', country_code: 'EG', seller_id: 'emp-1', price_minor: 1500000,
  currency_code: 'EGP', status: 'active',
  attrs_json: JSON.stringify({ post_type: 'offer', company_name: 'Nile Co', salary_min: 12000, work_type: 'full_time' }),
  screening_questions_json: '[]', expires_at: NOW + 86400000, deleted_at: null,
  created_at: NOW - 3000, category_slug: 'jobs', ...p,
});
const appRow = (p = {}) => ({
  id: 'app-1', listing_id: 'job-1', applicant_id: 'user-1', owner_id: 'emp-1',
  country_code: 'EG', resume_url: 'https://files.example.com/cv.pdf',
  resume_file_name: 'cv.pdf', cover_note: 'Hello', screening_questions_json: '[]',
  screening_answers_json: '[]', status: 'submitted',
  status_history_json: JSON.stringify([{ status: 'submitted', at: NOW - 2000 }]),
  created_at: NOW - 2000, updated_at: NOW - 2000, ...p,
});
async function makeState(sub = 'user-1') {
  const token = await signSessionJwt(
    { sub, country: 'EG', role: 'user', sid: 'sess-1' }, KEY, { nowMs: NOW });
  return {
    token, overrides: [], writes: [],
    user: userRow({ id: sub }),
    session: { user_id: sub, token_hash: await sha256Hex(token),
      expires_at: NOW + 86400000, revoked_at: null },
  };
}
function fakeDb(state) {
  const match = (sql, binds, kind) => {
    for (const [frag, v] of state.overrides) {
      if (sql.includes(frag)) {
        const out = typeof v === 'function' ? v(sql, binds, kind) : v;
        if (out !== undefined) return out;
      }
    }
    return undefined;
  };
  return {
    prepare(sql) {
      const s = { a: [],
        bind(...a) { s.a = a; return s; },
        async run() {
          state.writes.push(sql);
          const ov = match(sql, s.a, 'run');
          if (ov !== undefined) { if (ov instanceof Error) throw ov; return ov; }
          return { meta: { changes: 1 } };
        },
        async first() {
          const ov = match(sql, s.a, 'first');
          if (ov !== undefined) { if (ov instanceof Error) throw ov; return ov; }
          if (sql.includes('FROM sessions WHERE id')) return state.session;
          if (sql.includes('FROM users WHERE id = ?') && !sql.includes("status = 'active'")) {
            return state.user;
          }
          return null;
        },
        async all() {
          const ov = match(sql, s.a, 'all');
          if (ov !== undefined) { if (ov instanceof Error) throw ov; return ov; }
          return { results: [] };
        },
      };
      return s;
    },
    async batch(stmts) { return stmts.map(() => ({ meta: { changes: 1 } })); },
  };
}
const on = (state, frag, v) => state.overrides.unshift([frag, v]);
async function call(state, path, opts = {}) {
  const headers = { ...(opts.headers ?? {}) };
  if (opts.auth !== false) headers.authorization = `Bearer ${state.token}`;
  const init = { method: opts.method ?? 'GET', headers };
  if (opts.rawBody !== undefined) init.body = opts.rawBody;
  else if (opts.body !== undefined) {
    init.body = JSON.stringify(opts.body);
    headers['content-type'] = 'application/json';
  }
  const req = new Request('https://x.test' + path, init);
  const env = { DB: fakeDb(state), DEFAULT_COUNTRY: 'EG', SESSION_SIGNING_KEY: KEY };
  const res = await handleJobsRoute(req, env, new URL(req.url));
  if (res === null) return { status: null, body: null };
  return { status: res.status, body: await res.json() };
}

test('containment: DB throw is a generic 500, no internal leak', async () => {
  const st = await makeState();
  on(st, 'FROM users', new Error('D1 exploded secret'));
  const r = await call(st, '/api/employers/emp-1?country=EG');
  assert.equal(r.status, 500);
  assert.equal(r.body.code, 'internal_error');
  assert.ok(!JSON.stringify(r.body).includes('secret'));
});

test('country params: duplicate/padded/empty-alias rejected', async () => {
  const st = await makeState();
  for (const q of ['country=EG&country=EG', 'country=%20EG%20', 'country=&country_code=EG']) {
    const r = await call(st, `/api/employers/emp-1?${q}`);
    assert.equal(r.status, 400, q);
  }
});

test('body: duplicate keys, __proto__, invalid UTF-8, byte cap', async () => {
  const st = await makeState();
  const put = (rawBody) => call(st, '/api/users/me/employer',
    { method: 'PUT', rawBody, headers: { 'content-type': 'application/json' } });
  assert.equal((await put('{"company_name":"A Co","company_name":"B Co"}')).status, 400);
  assert.equal((await put('{"company_name":"A Co","__proto__":{"x":1}}')).status, 400);
  const bad = new Uint8Array([...new TextEncoder().encode('{"company_name":"A'), 0xff,
    ...new TextEncoder().encode(' Co"}')]);
  assert.equal((await put(bad)).status, 400);
  assert.equal((await put(JSON.stringify({ company_name: 'A Co', about: 'ع'.repeat(40000) }))).status, 400);
  assert.equal(st.writes.length, 0);
});

test('body country aliases: array/null/padded/conflict never coerced', async () => {
  const st = await makeState();
  for (const body of [
    { url: 'https://f.example.com/cv.pdf', country_code: ['EG'] },
    { url: 'https://f.example.com/cv.pdf', country_code: null },
    { url: 'https://f.example.com/cv.pdf', country_code: ' EG ' },
    { url: 'https://f.example.com/cv.pdf', country: 'SA', country_code: 'EG' },
  ]) {
    const r = await call(st, '/api/users/me/resume', { method: 'PUT', body });
    assert.ok(r.status === 400 || r.status === 409, JSON.stringify(body));
  }
  assert.equal(st.writes.length, 0);
});

test('employer card: foreign user/profile/job rows never served', async () => {
  const st = await makeState();
  on(st, "status = 'active'", userRow({ id: 'emp-1', country_code: 'SA' }));
  assert.equal((await call(st, '/api/employers/emp-1?country=EG')).status, 404);
  const st2 = await makeState();
  on(st2, "status = 'active'", userRow({ id: 'emp-1' }));
  on(st2, 'FROM employer_profiles', profileRow({ user_id: 'emp-1', country_code: 'SA', company_name: 'SA-SECRET' }));
  const r2 = await call(st2, '/api/employers/emp-1?country=EG');
  assert.ok(!JSON.stringify(r2.body).includes('SA-SECRET'));
  const st3 = await makeState();
  on(st3, "status = 'active'", userRow({ id: 'emp-1' }));
  on(st3, 'FROM employer_profiles', profileRow({ user_id: 'emp-1' }));
  on(st3, 'FROM listings l', { results: [jobRow(), jobRow({ id: 'job-2', country_code: 'SA' }),
    jobRow({ id: 'job-3', seller_id: 'emp-9' }), jobRow({ id: 'job-4', title: BIDI })] });
  const r3 = await call(st3, '/api/employers/emp-1?country=EG');
  assert.equal(r3.status, 200);
  assert.equal(r3.body.active_jobs_count, 1);
});

test('own profile: projected, meta.changes strict, reload required', async () => {
  const st = await makeState();
  on(st, 'FROM employer_profiles', profileRow({ secret_col: 'secret_col' }));
  const got = await call(st, '/api/users/me/employer');
  assert.equal(got.status, 200);
  assert.ok(!('secret_col' in got.body));
  const st2 = await makeState();
  on(st2, 'DELETE FROM employer_profiles', { meta: { changes: '1' } });
  assert.equal((await call(st2, '/api/users/me/employer', { method: 'DELETE' })).status, 500);
  const st3 = await makeState();
  on(st3, 'INSERT INTO employer_profiles', { meta: { changes: 0 } });
  on(st3, 'FROM employer_profiles', profileRow());
  assert.equal((await call(st3, '/api/users/me/employer',
    { method: 'PUT', body: { company_name: 'A Co' } })).status, 500);
});

test('apply: foreign listing/existing/created never fake success', async () => {
  const st = await makeState();
  on(st, 'JOIN categories', jobRow({ country_code: 'SA' }));
  const r = await call(st, '/api/listings/job-1/applications',
    { method: 'POST', body: { resume_url: 'https://f.example.com/cv.pdf' } });
  assert.equal(r.status, 404);
  assert.equal(st.writes.length, 0);
  const st2 = await makeState();
  on(st2, 'JOIN categories', jobRow());
  on(st2, 'FROM job_applications', appRow({ country_code: 'SA', cover_note: 'SA-SECRET' }));
  const r2 = await call(st2, '/api/listings/job-1/applications', { method: 'POST', body: {} });
  assert.equal(r2.status, 500);
  assert.ok(!JSON.stringify(r2.body).includes('SA-SECRET'));
  const st3 = await makeState();
  on(st3, 'JOIN categories', jobRow());
  on(st3, 'INSERT INTO job_applications', { meta: { changes: '1' } });
  const r3 = await call(st3, '/api/listings/job-1/applications',
    { method: 'POST', body: { resume_url: 'https://f.example.com/cv.pdf' } });
  assert.equal(r3.status, 500);
});

test('lists: foreign/mismatch rows dropped, duplicate paging rejected', async () => {
  const st = await makeState();
  on(st, 'FROM job_applications', { results: [appRow(),
    appRow({ id: 'app-2', country_code: 'SA' }),
    appRow({ id: 'app-3', applicant_id: 'user-9' })] });
  on(st, 'FROM listings', { results: [] });
  const r = await call(st, '/api/users/me/job-applications');
  assert.equal(r.status, 200);
  assert.equal(r.body.length, 1);
  assert.equal((await call(st, '/api/users/me/job-applications?limit=1&limit=2')).status, 422);
});

test('status/withdraw: garbage stored state and meta never fake', async () => {
  const st = await makeState('emp-1');
  on(st, 'FROM job_applications', appRow({ status: 'invented' }));
  const r = await call(st, '/api/job-applications/app-1?status=viewed', { method: 'PATCH' });
  assert.equal(r.status, 500);
  assert.equal(st.writes.length, 0);
  const st2 = await makeState('emp-1');
  on(st2, 'FROM job_applications', appRow());
  on(st2, 'UPDATE job_applications', { meta: { changes: 2 } });
  assert.equal((await call(st2, '/api/job-applications/app-1?status=viewed',
    { method: 'PATCH' })).status, 500);
  const st3 = await makeState();
  on(st3, 'FROM job_applications', appRow());
  const r3 = await call(st3, '/api/job-applications/app-1/withdraw',
    { method: 'POST', body: { country_code: 'SA' } });
  assert.ok(r3.status === 400 || r3.status === 409);
  assert.equal(st3.writes.length, 0);
});

test('screening/no-fee: garbage stored questions, foreign listing', async () => {
  const st = await makeState('emp-1');
  on(st, 'JOIN categories', jobRow({ screening_questions_json: '[{"x":1}]' }));
  const r = await call(st, '/api/listings/job-1/screening-questions',
    { method: 'PUT', body: { questions: ['Q1?'] } });
  assert.equal(r.status, 500);
  assert.equal(st.writes.length, 0);
  const st2 = await makeState();
  on(st2, 'JOIN categories', jobRow({ country_code: 'SA' }));
  assert.equal((await call(st2, '/api/listings/job-1/no-fee-job')).status, 404);
});

test('path ids: huge/bidi/traversal rejected before SQL', async () => {
  const st = await makeState();
  assert.equal((await call(st, '/api/employers/' + 'a'.repeat(500) + '?country=EG')).status, 404);
  assert.equal((await call(st, '/api/listings/' + encodeURIComponent(BIDI) + '/no-fee-job')).status, 404);
  assert.equal((await call(st, '/api/job-applications/' + encodeURIComponent('..%2f..%2fetc'),
    { method: 'DELETE' })).status, 404);
});
