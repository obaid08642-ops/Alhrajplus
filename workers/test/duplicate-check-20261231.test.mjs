// POST /api/listings/duplicate-check was missing in Workers (405
// for both clients, warning silently dead). Own live listings only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { handleListingsRoute } from '../src/listings-routes.ts';
import { signSessionJwt, sha256Hex } from '../src/auth.mjs';

const KEY = 'test-signing-key-duplicate-check-suite';
function fakeDb(rows, tokenHash) {
  return {
    prepare(sql) {
      const stmt = {
        binds: [],
        bind(...v) { stmt.binds = v; return stmt; },
        async first() {
          if (sql.includes('FROM sessions')) {
            return {
              user_id: 'seller-1', token_hash: tokenHash,
              expires_at: Date.now() + 3600000, revoked_at: null,
              mfa_verified_at: null,
            };
          }
          if (sql.includes('FROM users')) {
            return {
              id: 'seller-1', country_code: 'EG', display_name: 'Seller',
              phone_e164: null, role: 'user', status: 'active',
              deleted_at: null,
            };
          }
          return null;
        },
        async all() {
          assert.match(sql, /seller_id = \?/);
          assert.equal(stmt.binds[0], 'seller-1');
          assert.equal(stmt.binds[1], 'EG');
          return { results: rows };
        },
        async run() { return { meta: { changes: 1 } }; },
      };
      return stmt;
    },
  };
}
async function call(rows, body) {
  const token = await signSessionJwt(
    { sub: 'seller-1', country: 'EG', sid: 'sess-1' }, KEY, { nowMs: Date.now() });
  const env = { DB: fakeDb(rows, await sha256Hex(token)), SESSION_SIGNING_KEY: KEY };
  const req = new Request('https://api.shaary.net/api/listings/duplicate-check', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${token}`,
    },
    body: JSON.stringify(body),
  });
  return handleListingsRoute(req, env, new URL(req.url));
}

test('duplicate-check matches own similar live listing', async () => {
  const res = await call([{
    id: 'lst-1', title: 'ايفون ١٥ برو ماكس جديد', price_minor: 5000000,
    currency_code: 'EGP', status: 'active', category_slug: 'phones',
    city_slug: 'cairo', city_name: 'القاهرة',
  }, {
    id: 'lst-2', title: 'سيارة هيونداي النترا', price_minor: 90000000,
    currency_code: 'EGP', status: 'active', category_slug: 'cars',
    city_slug: 'giza', city_name: 'الجيزة',
  }], {
    title: 'آيفون 15 برو ماكس', price: 51000, category: 'phones',
    city: 'cairo', country_code: 'EG',
  });
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.equal(data.matches.length, 1);
  assert.equal(data.matches[0].id, 'lst-1');
  assert.ok(data.matches[0].reasons.includes('same_category'));
  assert.ok(data.matches[0].reasons.includes('close_price'));
});

test('duplicate-check excludes edited listing and short titles', async () => {
  const rows = [{
    id: 'lst-1', title: 'ايفون 15 برو ماكس', price_minor: 5000000,
    currency_code: 'EGP', status: 'active', category_slug: 'phones',
    city_slug: 'cairo', city_name: 'القاهرة',
  }];
  const res = await call(rows, {
    title: 'ايفون 15 برو ماكس', listing_id: 'lst-1', country_code: 'EG',
  });
  assert.deepEqual((await res.json()).matches, []);
  const short = await call(rows, { title: 'ايفون', country_code: 'EG' });
  assert.deepEqual((await short.json()).matches, []);
});
