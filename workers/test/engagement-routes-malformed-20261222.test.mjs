// Malformed-input hardening for src/engagement-routes.ts (2026-12-22):
// garbage bodies/params/DB rows/write results must fail closed with
// containment -- never a fake success, a cross-market move, extra-column
// leaks, or a thrown leak. Direct classifieds only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { handleEngagementRoute } from '../src/engagement-routes.ts';
import { signSessionJwt, sha256Hex } from '../src/auth.mjs';

const KEY = 'test-signing-key-not-a-real-secret-0123456789';
const NOW = Date.now();
const BIDI = 'abc\u202eevil';
const userRow = (patch = {}) => ({
  id: 'user-1', country_code: 'EG', display_name: 'User One', phone_e164: null,
  role: 'user', status: 'active', deleted_at: null, ...patch,
});
const listingRow = (patch = {}) => ({
  id: 'lst-1', country_code: 'EG', seller_id: 'seller-1', category_id: 'cat-1',
  city_id: 'city-1', region_id: 'reg-1', district_id: null, slug: 'car-lst-1',
  title: 'سيارة للبيع', description: 'وصف كامل', price_minor: 5000000,
  currency_code: 'EGP', price_type: 'fixed', condition: 'used', status: 'active',
  attrs_json: '{}', lat: 30.05, lng: 31.25, view_count: 10, favorite_count: 2,
  comment_count: 1, click_count: 3, contact_hidden: 0, show_phone: 1,
  sort_at: NOW - 1000, published_at: NOW - 2000, renewed_at: null,
  expires_at: NOW + 86400000, created_at: NOW - 3000, updated_at: NOW - 1000,
  deleted_at: null, version: 1, seller_has_phone: 1, ...patch,
});
const commentRow = (patch = {}) => ({
  id: 'cmt-1', listing_id: 'lst-1', country_code: 'EG', author_id: 'user-1',
  author_name: 'User One', parent_id: null, body: 'تعليق جميل', status: 'visible',
  moderation_state: 'approved', seller_id: 'seller-1',
  created_at: NOW - 1000, updated_at: NOW - 1000, ...patch,
});

async function makeState(patch = {}) {
  const token = await signSessionJwt(
    { sub: 'user-1', country: 'EG', role: 'user', sid: 'sess-1' }, KEY, { nowMs: NOW });
  return {
    token, user: userRow(), overrides: [], writes: [], binds: [],
    session: { user_id: 'user-1', token_hash: await sha256Hex(token),
      expires_at: NOW + 86400000, revoked_at: null },
    ...patch,
  };
}
function fakeDb(state) {
  const match = (sql, binds) => {
    for (const [frag, v] of state.overrides) {
      if (sql.includes(frag)) {
        const out = typeof v === 'function' ? v(sql, binds) : v;
        if (out !== undefined) return out;
      }
    }
    return undefined;
  };
  return {
    prepare(sql) {
      const s = { a: [],
        bind(...a) { s.a = a; state.binds.push([sql, a]); return s; },
        async run() {
          state.writes.push(sql);
          const ov = match(sql, s.a);
          if (ov !== undefined) { if (ov instanceof Error) throw ov; return ov; }
          return { meta: { changes: 1 } };
        },
        async first() {
          const ov = match(sql, s.a);
          if (ov !== undefined) { if (ov instanceof Error) throw ov; return ov; }
          if (sql.includes('FROM sessions WHERE id')) return state.session;
          if (sql.includes('FROM users WHERE id = ?') && !sql.includes('country_code = ? AND')) {
            return state.user;
          }
          return null;
        },
        async all() {
          const ov = match(sql, s.a);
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
  const req = new Request('https://api.invalid' + path, init);
  const res = await handleEngagementRoute(req,
    { DB: fakeDb(state), SESSION_SIGNING_KEY: KEY, DEFAULT_COUNTRY: 'EG' },
    new URL(req.url));
  if (res === null) return { status: null, body: null };
  return { status: res.status, body: await res.json() };
}
// The view/click counter loader dropped the users JOIN (quota audit:
// one D1 row read saved per counter hit), so its query is matched by
// its own fragment beside the joined public-listing loader.
const listing = (st, patch) => {
  on(st, 'FROM listings l JOIN users u', listingRow(patch));
  on(st, 'l.deleted_at, l.version FROM listings l', listingRow(patch));
};

test('containment: DB throw is a generic 500, never a leak', async () => {
  const st = await makeState();
  on(st, 'FROM favorites m', new Error('db-secret-leak'));
  const r = await call(st, '/api/favorites');
  assert.equal(r.status, 500);
  assert.equal(r.body.code, 'internal_error');
  assert.ok(!JSON.stringify(r.body).includes('db-secret-leak'));
});

test('body: byte cap, duplicate keys, invalid UTF-8, __proto__ rejected', async () => {
  const st = await makeState(); listing(st);
  const big = JSON.stringify({ body: 'é'.repeat(40000), client_id: 'client-1234' });
  assert.equal((await call(st, '/api/listings/lst-1/comments',
    { method: 'POST', rawBody: big })).status, 400);
  assert.equal((await call(st, '/api/listings/lst-1/comments', { method: 'POST',
    rawBody: '{"body":"a","body":"b","client_id":"client-1234"}' })).status, 400);
  assert.equal((await call(st, '/api/listings/lst-1/comments', { method: 'POST',
    rawBody: '{"__proto__":{},"body":"a","client_id":"client-1234"}' })).status, 400);
  const bad = new Uint8Array([0x7b, 0x22, 0x61, 0x22, 0x3a, 0x22, 0xff, 0x22, 0x7d]);
  assert.equal((await call(st, '/api/listings/lst-1/comments',
    { method: 'POST', rawBody: bad })).status, 400);
  assert.equal(st.writes.length, 0);
});

test('write results: meta.changes garbage/0 is never a fake success', async () => {
  const st = await makeState(); listing(st);
  on(st, 'INSERT OR IGNORE INTO favorites', { meta: { changes: '1' } });
  assert.equal((await call(st, '/api/favorites/lst-1', { method: 'POST' })).status, 500);
  const st2 = await makeState();
  on(st2, 'WHERE c.id = ?', commentRow());
  on(st2, "UPDATE listing_comments SET status = 'deleted'", { meta: { changes: 0 } });
  assert.equal((await call(st2, '/api/listing-comments/cmt-1',
    { method: 'DELETE' })).status, 500);
  const st3 = await makeState();
  on(st3, 'DELETE FROM search_history', { meta: { changes: '3evil' } });
  assert.equal((await call(st3, '/api/search/history', { method: 'DELETE' })).status, 500);
});

test('path/query: huge/bidi ids 404 unbound, duplicate params 400', async () => {
  const st = await makeState();
  assert.equal((await call(st, '/api/favorites/' + 'a'.repeat(5000),
    { method: 'POST' })).status, 404);
  assert.equal((await call(st, '/api/favorites/' + encodeURIComponent(BIDI),
    { method: 'POST' })).status, 404);
  assert.ok(!st.binds.some(([, a]) => a.some(
    (v) => typeof v === 'string' && (v.length > 1000 || v.includes('\u202e')))));
  assert.equal((await call(st, '/api/favorites?limit=5&limit=50')).status, 400);
  assert.equal((await call(st, '/api/favorites/check-batch?ids=lst-1&ids=lst-2')).status, 400);
});

test('garbage rows filtered: comments, ratings aggregate, history leak', async () => {
  const st = await makeState(); listing(st);
  on(st, 'COUNT(*) AS n FROM listing_comments', { n: 3 });
  on(st, 'FROM listing_comments c JOIN users', { results: [
    commentRow(), commentRow({ id: 'c2', body: BIDI }),
    commentRow({ id: 'c3', listing_id: 'other-1' })] });
  const r = await call(st, '/api/listings/lst-1/comments?country=EG', { auth: false });
  assert.equal(r.status, 200);
  assert.equal(r.body.items.length, 1);

  const st2 = await makeState();
  on(st2, 'FROM users WHERE id = ? AND country_code = ?',
    { id: 'seller-1', display_name: 'Seller', country_code: 'EG' });
  on(st2, 'GROUP BY stars', { results: [
    { stars: 5, n: 2 }, { stars: '4', n: '3' }, { stars: 99, n: 10 }] });
  on(st2, 'FROM seller_ratings r', { results: [] });
  const r2 = await call(st2, '/api/sellers/seller-1/ratings?country=EG', { auth: false });
  assert.equal(r2.body.aggregate.count, 2);
  assert.equal(r2.body.aggregate.average, 5);

  const st3 = await makeState();
  on(st3, 'FROM search_history', { results: [
    { id: 'h1', country_code: 'EG', q: 'سيارة', q_norm: 'سياره',
      search_count: 2, last_searched_at: NOW, secret_col: 'x' }] });
  const r3 = await call(st3, '/api/search/history');
  assert.equal(r3.body.items.length, 1);
  assert.ok(!('secret_col' in r3.body.items[0]));
});

test('country aliases: conflict/coercion/padding never silently move', async () => {
  const st = await makeState();
  const ev = (body) => call(st, '/api/search/event',
    { method: 'POST', auth: false, body });
  assert.equal((await ev({ q: 'سيارة', client_id: 'client-1234',
    country_code: ['SA'] })).status, 400);
  assert.equal((await ev({ q: 'سيارة', client_id: 'client-1234',
    country_code: 'EG', country: 'SA' })).status, 400);
  assert.equal((await ev({ q: 'سيارة', client_id: 'client-1234',
    country_code: ' EG ' })).status, 400);
  const st2 = await makeState({ user: userRow({ role: 'moderator' }) });
  on(st2, 'WHERE c.id = ?', commentRow());
  assert.equal((await call(st2, '/api/listing-comments/cmt-1/moderate',
    { method: 'POST', body: { decision: 'hide', country_code: 'SA' } })).status, 409);
  assert.equal((await call(st2, '/api/listing-comments/cmt-1/moderate',
    { method: 'POST', body: { decision: 'hide', reason: BIDI } })).status, 400);
});

test('invented role is not a moderator', async () => {
  const st = await makeState({ user: userRow({ role: 'superadmin' }) });
  on(st, 'WHERE c.id = ?', commentRow());
  const r = await call(st, '/api/listing-comments/cmt-1/moderate',
    { method: 'POST', body: { decision: 'hide' } });
  assert.ok(r.status === 403 || r.status === 500);
});

test('counter: duplicate keys, country conflict, unconfirmed bump fail', async () => {
  const st = await makeState(); listing(st);
  on(st, 'SELECT view_count, click_count', { view_count: 11, click_count: 3 });
  assert.equal((await call(st, '/api/listings/lst-1/view?country=EG',
    { method: 'POST', auth: false,
      rawBody: '{"client_id":"client-1234","client_id":"client-9999"}' })).status, 400);
  assert.equal((await call(st, '/api/listings/lst-1/view?country=EG',
    { method: 'POST', auth: false,
      body: { client_id: 'client-1234', country_code: 'SA' } })).status, 400);
  const st2 = await makeState(); listing(st2);
  on(st2, 'SELECT view_count, click_count', { view_count: 11, click_count: 3 });
  on(st2, 'UPDATE listings SET view_count', { meta: { changes: 0 } });
  assert.equal((await call(st2, '/api/listings/lst-1/view?country=EG',
    { method: 'POST', auth: false, body: { client_id: 'client-1234' } })).status, 500);
});

test('trending: garbage/below-threshold rows never surface', async () => {
  const st = await makeState();
  on(st, 'FROM search_events', { results: [
    { q_norm: 'سياره', actors: 5, searches: 9 },
    { q_norm: BIDI, actors: 5, searches: 9 },
    { q_norm: 'شقه', actors: 1, searches: 100 }] });
  const r = await call(st, '/api/search/trending?country=EG', { auth: false });
  assert.equal(r.status, 200);
  assert.equal(r.body.items.length, 1);
});

test('valid flow still works: favorite + comment create', async () => {
  const st = await makeState(); listing(st);
  on(st, 'SELECT favorite_count', { favorite_count: 3 });
  const r = await call(st, '/api/favorites/lst-1', { method: 'POST' });
  assert.equal(r.status, 201);
  assert.equal(r.body.favorite, true);
  const st2 = await makeState(); listing(st2);
  on(st2, 'WHERE c.id = ?', (sql, a) => commentRow({ id: a[0] }));
  const r2 = await call(st2, '/api/listings/lst-1/comments',
    { method: 'POST', body: { body: 'تعليق جميل', client_id: 'client-1234' } });
  assert.equal(r2.status, 201);
  assert.equal(r2.body.body, 'تعليق جميل');
});
