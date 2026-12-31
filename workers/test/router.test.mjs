// Router tests against the real TypeScript entry point. Node >= 22.6 strips
// types natively (default-on in Node 24), so no build step or deps needed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import worker, { handleRequest } from '../src/index.ts';

const req = (path, init) => new Request(`https://api.invalid${path}`, init);

test('GET /health and /api/health answer legacy health shape, no-store', async () => {
  for (const path of ['/health', '/api/health']) {
    const res = await handleRequest(req(path), {});
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('cache-control'), 'no-store');
    const body = await res.json();
    assert.equal(body.status, 'ok');
    assert.equal(body.service, 'shaary-workers');
    assert.ok(body.time);
  }
});

test('GET /api/auth/providers: all false when nothing is configured', async () => {
  const res = await handleRequest(req('/api/auth/providers'), {});
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await res.json(), {
    google: false,
    apple_native: false,
    apple: false,
    x: false,
    snapchat: false,
    email_otp: false,
    telegram_otp: false,
    telegram_bot_username: null,
    password_optional: false,
    password: false,
    password_auth: false,
    password_login: false,
    password_register: false,
    password_reset: false,
    email_verification: false,
    mfa_user: false,
    sms_otp: false,
    whatsapp_otp: false,
  });
});

test('guest browse without DB binding is an honest empty stub page', async () => {
  const res = await handleRequest(req('/api/listings?country=sa&limit=5'), {});
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), {
    items: [],
    country: 'SA',
    country_code: 'SA',
    limit: 5,
    total: null,
    next_cursor: null,
    page: 1,
    total_approx: true,
    fuzzy: false,
    sort: 'newest',
    source: 'stub_no_db',
  });
});

test('guest browse with DB queries D1 with mandatory country predicate', async () => {
  const calls = [];
  const env = {
    DB: {
      prepare(sql) {
        calls.push(sql);
        return {
          bind(...values) {
            calls.push(values);
            return {
              async all() {
                return { results: [{ id: 'L1', country_code: 'EG', seller_id: 'u-1', category_id: 'cat-1', city_id: 'city-1', slug: 'l1', title: 't', description: 'd', price_minor: 100, currency_code: 'EGP', price_type: 'fixed', status: 'active' }] };
              },
            };
          },
        };
      },
    },
  };
  const res = await handleRequest(req('/api/listings?country=EG&limit=999'), env);
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.source, 'd1');
  assert.equal(body.items.length, 1);
  assert.match(calls[0], /country_code = \?/);
  assert.match(calls[0], /status = 'active'/);
  // binds include the earned-upgrade CASE now, country, expiry-now
  // and limit+1 (clamped 60, +1 probes next page).
  assert.ok(calls[1].includes('EG'), 'country bind present');
  assert.equal(calls[1].at(-1), 61);
  assert.ok(calls[1].some((v) => typeof v === 'number' && v > 1e12));
});

test('guest gate: protected action without session -> 401 auth_required', async () => {
  const res = await handleRequest(req('/api/listings', { method: 'POST' }), {});
  assert.equal(res.status, 401);
  assert.deepEqual(await res.json(), {
    detail: 'auth_required',
    code: 'auth_required',
    action: 'publish',
    return_to: '/api/listings',
  });
  const chat = await handleRequest(req('/api/chat/send', { method: 'POST' }), {});
  assert.equal(chat.status, 401);
  assert.equal((await chat.json()).action, 'message');
});

test('guest gate: a session header is not fake-authenticated (unverifiable = 503)', async () => {
  const res = await handleRequest(
    req('/api/listings', {
      method: 'POST',
      headers: { authorization: 'Bearer whatever' },
    }),
    {},
  );
  assert.equal(res.status, 503);
  const body = await res.json();
  assert.equal(body.code, 'provider_not_configured');
});

test('unknown routes 404 in legacy envelope; wrong method 405 with Allow', async () => {
  const nf = await handleRequest(req('/api/does-not-exist'), {});
  assert.equal(nf.status, 404);
  assert.equal((await nf.json()).detail, 'not_found');
  const mna = await handleRequest(req('/api/auth/providers', { method: 'POST' }), {});
  assert.equal(mna.status, 405);
  assert.equal(mna.headers.get('allow'), 'GET');
});

test('default export fetch never leaks internal errors', async () => {
  const env = {
    DB: {
      prepare() {
        throw new Error('binding exploded with secret detail');
      },
    },
  };
  const res = await worker.fetch(req('/api/listings'), env);
  assert.equal(res.status, 500);
  const body = await res.json();
  assert.equal(body.detail, 'internal_error');
  assert.ok(!JSON.stringify(body).includes('secret'));
});
