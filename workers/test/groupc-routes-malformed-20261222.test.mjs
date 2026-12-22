// Malformed-input hardening for src/groupc-routes.ts (2026-12-22):
// garbage bodies/params/DB rows/write results must fail closed with
// containment -- never a fake success, a cross-market move, another
// user's idempotency result, or a thrown leak.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { handleGroupCRoute } from '../src/groupc-routes.ts';
import { signSessionJwt, sha256Hex } from '../src/auth.mjs';

const KEY = 'test-signing-key-not-a-real-secret-0123456789';
const NOW = Date.now();
const userRow = (patch = {}) => ({
  id: 'user-1', country_code: 'EG', display_name: 'User One', role: 'user',
  status: 'active', deleted_at: null, created_at: NOW - 86400000,
  email_verified_at: NOW - 1000, phone_verified_at: null, ...patch,
});

async function makeState(patch = {}) {
  const sid = 'sess-1';
  const token = await signSessionJwt(
    { sub: 'user-1', country: 'EG', role: 'user', sid }, KEY, { nowMs: NOW });
  return {
    token, user: userRow(), overrides: [], writes: [], queries: 0,
    session: { user_id: 'user-1', token_hash: await sha256Hex(token),
      expires_at: NOW + 86400000, revoked_at: null },
    ...patch,
  };
}
function fakeDb(state) {
  const match = (sql, binds) => {
    for (const [frag, v] of state.overrides) {
      if (sql.includes(frag)) return typeof v === 'function' ? v(sql, binds) : v;
    }
    return undefined;
  };
  return {
    prepare(sql) {
      const s = { a: [],
        bind(...a) { s.a = a; return s; },
        async run() {
          state.queries++; state.writes.push(sql);
          const ov = match(sql, s.a);
          if (ov !== undefined) { if (ov instanceof Error) throw ov; return ov; }
          return { meta: { changes: 1 } };
        },
        async first() {
          state.queries++;
          const ov = match(sql, s.a);
          if (ov !== undefined) { if (ov instanceof Error) throw ov; return ov; }
          if (sql.includes('FROM sessions WHERE id')) return state.session;
          if (sql.includes('FROM users WHERE id = ?')) return state.user;
          return null;
        },
        async all() {
          state.queries++;
          const ov = match(sql, s.a);
          if (ov !== undefined) { if (ov instanceof Error) throw ov; return ov; }
          return { results: [] };
        },
      };
      return s;
    },
    async batch(stmts) {
      state.queries += stmts.length;
      const ov = match('__BATCH__', []);
      if (ov !== undefined) { if (ov instanceof Error) throw ov; return ov; }
      return stmts.map(() => ({ meta: { changes: 1 } }));
    },
  };
}
const on = (state, frag, v) => state.overrides.unshift([frag, v]);
async function call(state, path, opts = {}) {
  const headers = { authorization: `Bearer ${state.token}`, ...(opts.headers ?? {}) };
  const init = { method: opts.method ?? 'GET', headers };
  if (opts.rawBody !== undefined) init.body = opts.rawBody;
  else if (opts.body !== undefined) {
    init.body = JSON.stringify(opts.body);
    headers['content-type'] = 'application/json';
  }
  const req = new Request('https://api.invalid' + path, init);
  const res = await handleGroupCRoute(req,
    { DB: fakeDb(state), SESSION_SIGNING_KEY: KEY, DEFAULT_COUNTRY: 'EG' },
    new URL(req.url));
  return { status: res.status, body: await res.json() };
}

test('containment: DB throw is a generic 500, never a leak', async () => {
  const st = await makeState();
  on(st, 'COUNT(*) AS total', new Error('db-secret-leak'));
  const r = await call(st, '/api/seller/dashboard');
  assert.equal(r.status, 500);
  assert.equal(r.body.code, 'internal_error');
  assert.ok(!JSON.stringify(r.body).includes('db-secret-leak'));
});

test('body: multibyte byte cap, duplicate keys, invalid UTF-8 rejected', async () => {
  const st = await makeState();
  const big = JSON.stringify({ enabled: false, template: 'hello world',
    pad: 'ا'.repeat(40000) }); // 80,000 bytes > 65,536 cap
  assert.equal((await call(st, '/api/seller/auto-reply',
    { method: 'PUT', rawBody: big })).status, 400);
  assert.equal((await call(st, '/api/seller/auto-reply', { method: 'PUT',
    rawBody: '{"enabled":false,"template":"hello world","enabled":true}' })).status, 400);
  const bad = new Uint8Array([0x7b, 0x22, 0x61, 0x22, 0x3a, 0x22, 0xff, 0x22, 0x7d]);
  assert.equal((await call(st, '/api/seller/auto-reply',
    { method: 'PUT', rawBody: bad })).status, 400);
  assert.equal(st.writes.length, 0);
});

test('country aliases: conflict/coercion/null/padding never silently move', async () => {
  const st = await makeState();
  const put = (body) => call(st, '/api/seller/auto-reply', { method: 'PUT', body });
  assert.equal((await put({ enabled: false, template: 'hello world', country: 'SA' })).status, 409);
  assert.equal((await put({ enabled: false, template: 'hello world', cc: 'SA' })).status, 409);
  assert.equal((await put({ enabled: false, template: 'hello world',
    country_code: ['EG'] })).status, 400);
  assert.equal((await put({ enabled: false, template: 'hello world',
    country_code: null })).status, 400);
  assert.equal((await call(st,
    '/api/seller/dashboard?country_code=EG&country_code=SA')).status, 400);
  assert.equal((await call(st, '/api/seller/dashboard?country=SA')).status, 409);
  assert.equal(st.writes.length, 0);
});

test('actor row: mismatched id and garbage verified-at fail closed', async () => {
  const st = await makeState({ user: userRow({ id: 'user-2' }) });
  assert.equal((await call(st, '/api/seller/dashboard')).status, 401);
  const st2 = await makeState({
    user: userRow({ email_verified_at: 'yes', phone_verified_at: null }) });
  on(st2, 'SELECT id, showcase_until',
    { results: [{ id: 'lst-1', showcase_until: null }] });
  const r = await call(st2, '/api/seller/showcase', { method: 'POST',
    body: { listing_ids: ['lst-1'], idempotency_key: 'key-12345678' } });
  assert.equal(r.status, 403);
  assert.equal(r.body.code, 'coins_spend_locked');
});

test('write results: meta.changes garbage is never a fake success', async () => {
  const st = await makeState();
  on(st, 'INSERT INTO seller_auto_replies', { meta: { changes: 0 } });
  assert.equal((await call(st, '/api/seller/auto-reply', { method: 'PUT',
    body: { enabled: true, template: 'hello world reply' } })).status, 500);
  const st2 = await makeState();
  on(st2, 'FROM listing_questions q',
    { id: 'q1', answer: 'yes', seller_id: 'user-1' });
  on(st2, 'UPDATE listing_questions', { meta: { changes: '1' } });
  assert.equal((await call(st2, '/api/listing-questions/q1/answer',
    { method: 'DELETE' })).status, 500);
});

test('showcase: another user idempotency row is not a duplicate success', async () => {
  const st = await makeState();
  const refHash = (await sha256Hex('lst-1')).slice(0, 32);
  on(st, 'SELECT id, showcase_until',
    { results: [{ id: 'lst-1', showcase_until: null }] });
  on(st, 'FROM coins_ledger WHERE idempotency_key', (sql) =>
    sql.includes('user_id = ?') ? null
      : { id: 'led-1', user_id: 'user-2', country_code: 'EG',
          ref_id: refHash, balance_after: 777 });
  on(st, 'SUM(delta)', { balance: 1000 });
  const r = await call(st, '/api/seller/showcase', { method: 'POST',
    body: { listing_ids: ['lst-1'], idempotency_key: 'key-12345678' } });
  assert.ok(!(r.body.duplicate === true && r.body.balance === 777));
});

test('showcase: garbage balance and unconfirmed batch fail closed', async () => {
  const setup = async () => {
    const st = await makeState();
    on(st, 'SELECT id, showcase_until',
      { results: [{ id: 'lst-1', showcase_until: null }] });
    on(st, 'FROM coins_ledger WHERE idempotency_key', null);
    return st;
  };
  const st = await setup();
  on(st, 'SUM(delta)', { balance: '1000' });
  assert.equal((await call(st, '/api/seller/showcase', { method: 'POST',
    body: { listing_ids: ['lst-1'], idempotency_key: 'key-12345678' } })).status, 500);
  const st2 = await setup();
  on(st2, 'SUM(delta)', { balance: 1000 });
  on(st2, '__BATCH__', [{ meta: { changes: 1 } }, { meta: { changes: 0 } }]);
  assert.equal((await call(st2, '/api/seller/showcase', { method: 'POST',
    body: { listing_ids: ['lst-1'], idempotency_key: 'key-12345678' } })).status, 500);
});

test('garbage DB rows are contained (dashboard/trade-ins/locations)', async () => {
  const st = await makeState();
  on(st, 'COUNT(*) AS total', { total: '5', active: 1n });
  assert.equal((await call(st, '/api/seller/dashboard')).status, 500);
  const st2 = await makeState();
  on(st2, 'FROM trade_ins', { results: [{ id: 't1', listing_id: 'lst-1',
    buyer_id: 'b1', trade_in_title: 'x', message: 'y',
    listing_price_minor: 100, trade_in_value_minor: 90,
    estimated_difference_minor: 10, status: 'open', created_at: NOW,
    secret_col: 'leak-me' }] });
  const r = await call(st2, '/api/seller/trade-ins');
  assert.equal(r.status, 200);
  assert.ok(!JSON.stringify(r.body).includes('leak-me'));
  const st3 = await makeState();
  on(st3, 'FROM locations WHERE country_code', { results: [
    { id: 'reg-1', country_code: 'EG', parent_id: null, level: '__proto__',
      slug: 'r', name_ar: 'منطقة', name_en: null, lat: null, lng: null,
      sort_order: 1, is_active: 1 },
    { id: 'city-1', country_code: 'EG', parent_id: 'reg-1', level: 'adm2',
      slug: 'cairo', name_ar: 'القاهرة', name_en: 'Cairo', lat: 30.05,
      lng: 31.25, sort_order: 1, is_active: 1 }] });
  assert.equal((await call(st3, '/api/locations/get/city-1?country=EG')).status, 500);
});

test('duplicate query params and bidi values rejected', async () => {
  const st = await makeState();
  assert.equal((await call(st, '/api/seller/analytics?days=7&days=30')).status, 400);
  assert.equal((await call(st,
    '/api/meta/catalog/car-brands?country=EG&lang=ar&lang=en')).status, 400);
  assert.equal((await call(st,
    '/api/meta/car-models?country=EG&brand=toyota%u202e'.replace('%u202e',
      encodeURIComponent('\u202e')))).status, 400);
  assert.equal((await call(st,
    '/api/listings/short-videos?country=EG&limit=5&limit=20')).status, 400);
  assert.equal((await call(st,
    '/api/cars/car-1/report?country=EG&token=a&token=b')).status, 404);
});

test('path ids: huge/bidi ids are 404 without touching the DB', async () => {
  const st = await makeState();
  assert.equal((await call(st,
    '/api/sellers/' + 'a'.repeat(500) + '/response-time?country=EG')).status, 404);
  assert.equal((await call(st,
    '/api/locations/get/' + 'a'.repeat(500) + '?country=EG')).status, 404);
  assert.equal(st.queries, 0);
});

test('search log: alias conflict and garbage vote write nothing', async () => {
  const st = await makeState();
  const r = await call(st, '/api/search/log', { method: 'POST',
    body: { query: 'سيارة', country: 'SA', country_code: 'EG' } });
  assert.equal(r.status, 400);
  assert.equal(st.writes.length, 0);
  const st2 = await makeState();
  on(st2, 'INSERT OR IGNORE INTO search_term_votes', { meta: { changes: '1' } });
  const r2 = await call(st2, '/api/search/log', { method: 'POST',
    body: { query: 'سيارة مستعملة', country_code: 'EG' } });
  assert.equal(r2.status, 500);
  assert.ok(!st2.writes.some((sql) => sql.includes('INSERT INTO search_terms')));
});

test('valid flows still work (auto-reply, meta, location)', async () => {
  const st = await makeState();
  on(st, 'FROM seller_auto_replies', { enabled: 1, template: 'أهلا بك' });
  const r = await call(st, '/api/seller/auto-reply');
  assert.equal(r.status, 200);
  assert.equal(r.body.template, 'أهلا بك');
  assert.equal((await call(st, '/api/meta/lifecycle?country=EG')).status, 200);
  const st2 = await makeState();
  on(st2, 'FROM locations WHERE country_code', { results: [
    { id: 'reg-1', country_code: 'EG', parent_id: null, level: 'adm1',
      slug: 'cairo-region', name_ar: 'منطقة القاهرة', name_en: null,
      lat: null, lng: null, sort_order: 1, is_active: 1 },
    { id: 'city-1', country_code: 'EG', parent_id: 'reg-1', level: 'adm2',
      slug: 'cairo', name_ar: 'القاهرة', name_en: 'Cairo', lat: 30.05,
      lng: 31.25, sort_order: 1, is_active: 1 }] });
  assert.equal((await call(st2, '/api/locations/get/city-1?country=EG')).status, 200);
});
