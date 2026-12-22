// Malformed-input regression tests for phase5-coins (2026-12-22).
// Fake D1-shaped DB: handlers matched by SQL substring, binds recorded.
// Coins are earned only: no path here may credit from a purchase, a
// malformed amount, a foreign country, or a garbage DB row.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  handlePhase5CoinsRoute, awardPublishCoins,
} from '../src/phase5-coins.ts';

const BIDI = '‮';
const NOW = Date.now();
function fakeDb(handlers = [], batchResult) {
  const binds = [];
  const db = {
    binds,
    prepare(sql) {
      const stmt = {
        args: [],
        bind(...a) { stmt.args = a; binds.push([sql, a]); return stmt; },
        async run() {
          const h = handlers.find((x) => sql.includes(x.m) && 'run' in x);
          const out = h ? (typeof h.run === 'function' ? h.run(sql, stmt.args) : h.run)
            : { meta: { changes: 1 } };
          if (out instanceof Error) throw out;
          return out;
        },
        async first() {
          const h = handlers.find((x) => sql.includes(x.m) && 'first' in x);
          const out = h ? (typeof h.first === 'function' ? h.first(sql, stmt.args) : h.first) : null;
          if (out instanceof Error) throw out;
          return out;
        },
        async all() {
          const h = handlers.find((x) => sql.includes(x.m) && 'all' in x);
          const out = h ? (typeof h.all === 'function' ? h.all(sql, stmt.args) : h.all)
            : { results: [] };
          if (out instanceof Error) throw out;
          return out;
        },
      };
      return stmt;
    },
    async batch(statements) {
      if (batchResult !== undefined) return batchResult;
      const out = [];
      for (const stmt of statements) out.push(await stmt.run());
      return out;
    },
  };
  return db;
}
const env = (db) => ({ DB: db, DEFAULT_COUNTRY: 'EG' });
const call = (db, method, path, body, headers = {}) => {
  const url = new URL(`https://api.invalid${path}`);
  return handlePhase5CoinsRoute(new Request(url, {
    method,
    headers: { 'content-type': 'application/json', ...headers },
    body: body === undefined ? undefined
      : typeof body === 'string' ? body : JSON.stringify(body),
  }), env(db), url);
};
const adRow = (p = {}) => ({
  id: 'ad-1', country_code: 'EG', title: 'Ad', body: 'Body',
  ad_type: 'banner', image_url: 'https://x/img.png',
  link_url: 'https://x/landing', iframe_url: '',
  iframe_width: null, iframe_height: null, placement: 'home_feed', ...p,
});

test('topup never credits, malformed country/body refused', async () => {
  const db = fakeDb();
  const r = await call(db, 'POST', '/api/wallet/topup',
    { amount: 1000, payment_method: 'card' });
  assert.equal(r.status, 403);
  assert.equal((await r.json()).code, 'coins_not_for_sale');
  assert.ok(!db.binds.some(([s]) => s.includes('coins_ledger')));
  const bad = await call(db, 'POST', '/api/wallet/topup',
    { amount: 5, country: 'XX' });
  assert.equal(bad.status, 400);
  const huge = await call(db, 'POST', '/api/wallet/topup',
    JSON.stringify({ note: 'é'.repeat(40000) })); // >65536 bytes
  assert.equal(huge.status, 400);
});

test('duplicate/conflicting country params rejected, not ignored', async () => {
  const db = fakeDb();
  const dup = await call(db, 'GET', '/api/economy/config?country=EG&country=SA');
  assert.equal(dup.status, 400);
  const padded = await call(db, 'GET', '/api/economy/config?country=%20EG%20');
  assert.equal(padded.status, 400);
  const analytics = await call(db, 'POST', '/api/analytics/events',
    { name: 'app_open', country: 'SA', country_code: 'EG' });
  assert.equal(analytics.status, 400);
  assert.ok(!db.binds.some(([s]) => s.includes('analytics_events')));
});

test('config garbage rows contained, caps stay at defaults', async () => {
  const db = fakeDb([{ m: 'FROM economy_config', all: { results: [
    null,
    { key: '__proto__', value_json: '{"polluted":1}' },
    { key: 'monthly_earn_cap', value_json: '-5' },
    { key: 'welcome_coins', value_json: '50' },
  ] } }]);
  const r = await call(db, 'GET', '/api/economy/config');
  const b = await r.json();
  assert.equal(r.status, 200);
  assert.equal(b.welcome_coins, 50);
  assert.equal(b.monthly_earn_cap, 600);
  assert.equal({}.polluted, undefined);
  const db2 = fakeDb([{ m: 'FROM economy_config',
    all: { results: 'garbage' } }]);
  assert.equal((await call(db2, 'GET', '/api/economy/config')).status, 200);
});

test('ads: javascript/foreign/huge rows dropped, padded id 404', async () => {
  const db = fakeDb([{ m: 'FROM ads WHERE country_code = ?',
    all: { results: [
      adRow(),
      adRow({ id: 'ad-2', link_url: 'javascript:alert(1)' }),
      adRow({ id: 'ad-3', country_code: 'SA' }),
      adRow({ id: 'ad-4', title: 'x'.repeat(5000) }),
      null,
    ] } }]);
  const r = await call(db, 'GET', '/api/ads');
  const b = await r.json();
  assert.equal(b.items.length, 1);
  assert.equal(b.items[0].id, 'ad-1');
  const padded = await call(fakeDb(), 'POST', '/api/ads/%20ad-1%20/click', {});
  assert.equal(padded.status, 404);
  const bidi = await call(fakeDb(), 'POST',
    `/api/ads/ad${encodeURIComponent(BIDI)}1/click`, {});
  assert.equal(bidi.status, 404);
});

test('ad click: foreign row 404, string changes not counted', async () => {
  const foreign = fakeDb([{ m: 'FROM ads WHERE id = ?',
    first: adRow({ country_code: 'SA' }) }]);
  assert.equal(
    (await call(foreign, 'POST', '/api/ads/ad-1/click', {})).status, 404);
  const db = fakeDb([{ m: 'FROM ads WHERE id = ?', first: adRow() }],
    [{ meta: { changes: 1 } }, { meta: { changes: '1' } },
     { meta: { changes: 1 } }]);
  const r = await call(db, 'POST', '/api/ads/ad-1/impression', {});
  assert.equal((await r.json()).counted, false);
});

test('analytics: bidi prop and huge batch rejected', async () => {
  const db = fakeDb();
  const r = await call(db, 'POST', '/api/analytics/events',
    { name: 'app_open', props: { screen: `home${BIDI}` } });
  assert.equal(r.status, 422);
  const huge = await call(db, 'POST', '/api/analytics/events',
    { events: Array.from({ length: 500 }, () => ({ name: 'app_open' })) });
  assert.equal(huge.status, 422);
  assert.ok(!db.binds.some(([s]) => s.includes('analytics_events')));
});

test('referral open: garbage profile country / padded code refused',
  async () => {
    const db = fakeDb([{ m: 'FROM referral_profiles WHERE code = ?',
      first: { user_id: 'user-2', country_code: 'XX' } }]);
    const r = await call(db, 'POST', '/api/referral/open',
      { code: 'ABCD2345', visitor_id: 'visitor-1' });
    assert.ok(r.status >= 400);
    assert.ok(!db.binds.some(([s]) => s.includes('referral_opens')));
    const padded = await call(fakeDb(), 'POST', '/api/referral/open',
      { code: ' ABCD2345 ', visitor_id: 'visitor-1' });
    assert.equal(padded.status, 422);
  });

test('awardPublishCoins: garbage boundary never credits', async () => {
  for (const opts of [
    null,
    { sellerId: 'user-1', country: 'XX', listingId: 'listing-1' },
    { sellerId: ` user${BIDI}1 `, country: 'EG', listingId: 'listing-1' },
    { sellerId: 'user-1', country: 'EG', listingId: 'x'.repeat(5000) },
    { sellerId: 'user-1', country: 'eg', listingId: 'listing-1' },
  ]) {
    const db = fakeDb();
    const out = await awardPublishCoins(db, env(db), opts);
    assert.equal(out.awarded, 0);
    assert.ok(!db.binds.some(([s]) => s.includes('INSERT INTO coins_ledger')));
  }
  // Cross-country existing row is a conflict, not a replay credit.
  const db = fakeDb([{ m: 'WHERE idempotency_key = ?', first: {
    id: 'led-1', user_id: 'user-1', country_code: 'SA', delta: 5,
    balance_after: 5, reason: 'publish_listing', ref_type: 'listing',
    ref_id: 'listing-1', idempotency_key: 'publish:listing-1',
    created_at: NOW - 1000,
  } }]);
  const out = await awardPublishCoins(db, env(db),
    { sellerId: 'user-1', country: 'EG', listingId: 'listing-1' });
  assert.equal(out.awarded, 0);
  assert.equal(out.replayed, false);
});

test('db failure contained as generic 500 without leak', async () => {
  const db = fakeDb([{ m: 'FROM economy_config',
    all: new Error('db boom secret') }]);
  const r = await call(db, 'GET', '/api/economy/config');
  assert.equal(r.status, 500);
  assert.ok(!(await r.text()).includes('secret'));
});
