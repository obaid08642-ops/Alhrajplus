// Malformed-input regression tests for the former phase5-coins module.
// S06: the economy is removed, so every economy path is a 410 before
// any body/DB handling — malformed input can never credit, debit or
// resurrect anything. Analytics malformed-input rules stay as they were.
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
test('topup is 410 for every shape; nothing touches the ledger', async () => {
  const db = fakeDb();
  for (const [body, label] of [
    [{ amount: 1000, payment_method: 'card' }, 'card topup'],
    [{ amount: 5, country: 'XX' }, 'bad country'],
    [JSON.stringify({ note: 'é'.repeat(40000) }), 'huge body'],
    ['{not json', 'malformed json'],
  ]) {
    const r = await call(db, 'POST', '/api/wallet/topup', body);
    assert.equal(r.status, 410, label);
    assert.equal((await r.json()).code, 'feature_removed', label);
  }
  assert.ok(!db.binds.some(([sql]) => sql.includes('coins_ledger')));
});

test('removed paths 410; earned paths validate country/auth', async () => {
  const db = fakeDb();
  for (const path of [
    '/api/wallet?country=EG&country=SA',
    '/api/missions?country=%20EG%20',
  ]) {
    assert.equal((await call(db, 'GET', path)).status, 410, path);
  }
  // Guest coins/me is auth-gated, never 410 and never a balance.
  assert.equal((await call(db, 'GET', '/api/coins/me?country=XX')).status, 401);
  const analytics = await call(db, 'POST', '/api/analytics/events',
    { name: 'app_open', country: 'SA', country_code: 'EG' });
  assert.equal(analytics.status, 400);
  assert.ok(!db.binds.some(([sql]) => sql.includes('analytics_events')));
});

test('ads/missions/leaderboard 410; guest spend 401, no DB writes', async () => {
  const db = fakeDb();
  for (const [method, path, body] of [
    ['GET', '/api/ads', undefined],
    ['POST', '/api/ads/ad-1/click', {}],
    ['POST', '/api/ads/ad-1/impression', {}],
    ['GET', '/api/referral/leaderboard', undefined],
    ['POST', '/api/missions/daily/claim', {}],
  ]) {
    const r = await call(db, method, path, body);
    assert.equal(r.status, 410, `${method} ${path}`);
  }
  const spend = await call(db, 'POST', '/api/coins/spend', { amount: -5 });
  assert.equal(spend.status, 401, 'guest spend is auth-gated');
  assert.ok(!db.binds.some(([sql]) => /INSERT INTO coins_ledger/.test(sql)));
});

test('analytics: bidi prop and huge batch rejected', async () => {
  const db = fakeDb();
  const r = await call(db, 'POST', '/api/analytics/events',
    { name: 'app_open', props: { screen: `home${BIDI}` } });
  assert.equal(r.status, 422);
  const huge = await call(db, 'POST', '/api/analytics/events',
    { events: Array.from({ length: 500 }, () => ({ name: 'app_open' })) });
  assert.equal(huge.status, 422);
  assert.ok(!db.binds.some(([sql]) => sql.includes('analytics_events')));
});

test('awardPublishCoins: always a no-op, garbage or not', async () => {
  for (const opts of [
    null,
    { sellerId: 'user-1', country: 'XX', listingId: 'listing-1' },
    { sellerId: 'user-1', country: 'EG', listingId: 'listing-1' },
  ]) {
    const db = fakeDb();
    const out = await awardPublishCoins(db, env(db), opts);
    assert.deepEqual(out,
      { awarded: 0, replayed: false, reason: 'referral_only' });
    assert.equal(db.binds.length, 0);
  }
});

test('db failure on analytics contained as generic 500 without leak', async () => {
  const db = fakeDb([{ m: 'INSERT INTO analytics_events',
    run: new Error('db boom secret') }]);
  const r = await call(db, 'POST', '/api/analytics/events',
    { name: 'app_open' });
  assert.equal(r.status, 500);
  assert.ok(!(await r.text()).includes('secret'));
});
