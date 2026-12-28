// Dynamic TURN credential minting (turn.mjs): Cloudflare
// generate-ice-servers with mocked fetch/clock. No network, no real
// secrets. Covers mint shape, brief cache + in-flight dedupe,
// credential-less TURN honesty, and static/STUN fallbacks.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  TURN_CACHE_MS,
  TURN_TTL_SECONDS,
  createIceResolver,
  sanitizeIceServers,
} from '../src/turn.mjs';

const ENV = { TURN_KEY_ID: 'key-id-123', TURN_KEY_API_TOKEN: 'tok-secret' };
const CF_BODY = {
  iceServers: [
    { urls: ['stun:stun.cloudflare.com:3478', 'stun:stun.cloudflare.com:53'] },
    {
      urls: [
        'turn:turn.cloudflare.com:3478?transport=udp',
        'turn:turn.cloudflare.com:443?transport=udp',
        'turn:turn.cloudflare.com:3478?transport=tcp',
        'turn:turn.cloudflare.com:80?transport=tcp',
        'turns:turn.cloudflare.com:5349?transport=tcp',
        'turns:turn.cloudflare.com:443?transport=tcp',
      ],
      username: 'user-abc',
      credential: 'cred-xyz',
    },
  ],
};
const okFetch = (calls, body = CF_BODY, status = 201) => async (url, init) => {
  calls.push({ url, init });
  return {
    ok: status >= 200 && status < 300,
    status,
    text: async () => (typeof body === 'string' ? body : JSON.stringify(body)),
  };
};

test('turn: mints short-lived ICE via Cloudflare generate-ice-servers', async () => {
  const calls = [];
  let t = 1_700_000_000_000;
  const r = createIceResolver({ fetchImpl: okFetch(calls), now: () => t });
  const out = await r.resolve(ENV);
  assert.equal(calls.length, 1);
  assert.equal(
    calls[0].url,
    'https://rtc.live.cloudflare.com/v1/turn/keys/key-id-123/credentials/generate-ice-servers',
  );
  assert.equal(calls[0].init.method, 'POST');
  assert.equal(calls[0].init.headers.Authorization, 'Bearer tok-secret');
  assert.deepEqual(JSON.parse(calls[0].init.body), { ttl: 3600 });
  assert.equal(TURN_TTL_SECONDS, 3600);
  assert.equal(out.turn_configured, true);
  assert.equal(out.source, 'cloudflare');
  assert.equal(out.error, null);
  assert.equal(out.ttl_seconds, 3600);
  assert.equal(out.expires_at, t + 3600_000);
  // All 6 Cloudflare TURN urls survive (443/80 fallbacks not truncated).
  assert.equal(out.iceServers[1].urls.length, 6);
  assert.equal(out.iceServers[1].username, 'user-abc');
  // The long-lived key secret never reaches the client payload.
  assert.ok(!JSON.stringify(out).includes('tok-secret'));
  t += 1;
});

test('turn: brief cache + in-flight dedupe, remints after cache window', async () => {
  const calls = [];
  let t = 1_700_000_000_000;
  const r = createIceResolver({ fetchImpl: okFetch(calls), now: () => t });
  const [a, b] = await Promise.all([r.resolve(ENV), r.resolve(ENV)]);
  assert.equal(calls.length, 1);
  assert.deepEqual(a, b);
  t += TURN_CACHE_MS - 1;
  await r.resolve(ENV);
  assert.equal(calls.length, 1);
  t += 2;
  await r.resolve(ENV);
  assert.equal(calls.length, 2);
  // A different key id never serves the previous key's cache.
  await r.resolve({ ...ENV, TURN_KEY_ID: 'other-key' });
  assert.equal(calls.length, 3);
  assert.ok(calls[2].url.includes('/keys/other-key/'));
});

test('turn: upstream failure falls back to static, then honest STUN', async () => {
  const calls = [];
  const r = createIceResolver({ fetchImpl: okFetch(calls, 'nope', 500) });
  const withStatic = await r.resolve({
    ...ENV,
    TURN_ICE_SERVERS_JSON:
      '[{"urls":"turn:turn.example.com:3478","username":"u","credential":"c"}]',
  });
  assert.equal(withStatic.source, 'static');
  assert.equal(withStatic.turn_configured, true);
  assert.equal(withStatic.error, 'turn_credentials_unavailable');

  const r2 = createIceResolver({
    fetchImpl: async () => { throw new Error('network down'); },
  });
  const stun = await r2.resolve(ENV);
  assert.equal(stun.source, 'stun_only');
  assert.equal(stun.turn_configured, false);
  assert.equal(stun.error, 'turn_credentials_unavailable');
  assert.deepEqual(stun.iceServers, [{ urls: 'stun:stun.cloudflare.com:3478' }]);
});

test('turn: malformed / credential-less upstream reply is not TURN', async () => {
  for (const body of [
    'not json',
    { iceServers: [{ urls: 'turn:turn.cloudflare.com:3478' }] },
    { iceServers: [{ urls: 'stun:stun.cloudflare.com:3478' }] },
    {},
  ]) {
    const r = createIceResolver({ fetchImpl: okFetch([], body) });
    const out = await r.resolve(ENV);
    assert.equal(out.turn_configured, false, JSON.stringify(body));
    assert.equal(out.source, 'stun_only');
    assert.equal(out.error, 'turn_credentials_unavailable');
  }
});

test('turn: unconfigured dynamic keys never fetch; static/STUN honest', async () => {
  let fetched = 0;
  const fetchImpl = async () => { fetched += 1; throw new Error('must not fetch'); };
  const r = createIceResolver({ fetchImpl });
  const stun = await r.resolve({});
  assert.equal(stun.source, 'stun_only');
  assert.equal(stun.turn_configured, false);
  assert.equal(stun.error, null);
  const half = await r.resolve({ TURN_KEY_ID: 'only-id' });
  assert.equal(half.source, 'stun_only');
  const badId = await r.resolve({ TURN_KEY_ID: '../evil', TURN_KEY_API_TOKEN: 'x' });
  assert.equal(badId.source, 'stun_only');
  assert.equal(fetched, 0);
  const stat = await r.resolve({
    TURN_ICE_SERVERS_JSON:
      '[{"urls":["stun:stun.example.com","turn:turn.example.com"],"username":"u","credential":"c"}]',
  });
  assert.equal(stat.source, 'static');
  assert.equal(stat.turn_configured, true);
  assert.equal(fetched, 0);
});

test('turn: sanitize drops credential-less TURN, keeps STUN, rejects junk', () => {
  const mixed = sanitizeIceServers([
    { urls: ['stun:stun.example.com', 'turns:turn.example.com'] },
    { urls: 'turn:turn.example.com', username: 'u' },
    { urls: 'https://evil.example.com', username: 'u', credential: 'c' },
    { urls: 'turn:turn.example.com:99999', username: 'u', credential: 'c' },
    'junk',
  ]);
  assert.equal(mixed.turn_configured, false);
  assert.deepEqual(mixed.iceServers, [{ urls: 'stun:stun.example.com' }]);
  assert.deepEqual(sanitizeIceServers(null), { iceServers: [], turn_configured: false });
  assert.deepEqual(sanitizeIceServers('x'), { iceServers: [], turn_configured: false });
});

// --- Monthly egress guard (995 GB default) -------------------------------
const GUARD_ENV = {
  ...ENV,
  CLOUDFLARE_ACCOUNT_ID: 'acct123',
  TURN_ANALYTICS_API_TOKEN: 'analytics-tok',
};
const usageBody = (egressBytes) => ({
  data: { viewer: { accounts: [{
    callsTurnUsageAdaptiveGroups: [{ sum: { egressBytes } }],
  }] } },
});
// Routes GraphQL analytics vs credential minting by URL.
const guardFetch = (calls, egressBytes, analyticsStatus = 200) =>
  async (url, init) => {
    calls.push({ url, init });
    if (url.includes('/graphql')) {
      return {
        ok: analyticsStatus >= 200 && analyticsStatus < 300,
        status: analyticsStatus,
        text: async () => JSON.stringify(usageBody(egressBytes)),
      };
    }
    return { ok: true, status: 201, text: async () => JSON.stringify(CF_BODY) };
  };

test('turn guard: under 995GB mints, reports usage, caches verdict', async () => {
  const calls = [];
  let t = Date.UTC(2026, 11, 15, 12);
  const r = createIceResolver({
    fetchImpl: guardFetch(calls, 500_000_000_000), now: () => t,
  });
  const out = await r.resolve(GUARD_ENV);
  assert.equal(out.source, 'cloudflare');
  assert.equal(out.turn_usage_bytes, 500_000_000_000);
  assert.equal(out.turn_limit_bytes, 995_000_000_000);
  const gql = calls.filter((c) => c.url.includes('/graphql'));
  assert.equal(gql.length, 1);
  assert.equal(gql[0].init.headers.Authorization, 'Bearer analytics-tok');
  const q = JSON.parse(gql[0].init.body).query;
  assert.ok(q.includes('callsTurnUsageAdaptiveGroups'));
  assert.ok(q.includes('accountTag: "acct123"'));
  assert.ok(q.includes('date_geq: "2026-12-01"'));
  assert.ok(q.includes('date_leq: "2026-12-15"'));
  // Analytics token never reaches the client payload.
  assert.ok(!JSON.stringify(out).includes('analytics-tok'));
  t += 60_000;
  await r.resolve(GUARD_ENV);
  assert.equal(calls.filter((c) => c.url.includes('/graphql')).length, 1);
});

test('turn guard: at/over 995GB stops TURN (no mint, no static), STUN-only', async () => {
  const calls = [];
  const r = createIceResolver({
    fetchImpl: guardFetch(calls, 995_000_000_000),
    now: () => Date.UTC(2026, 11, 20),
  });
  const out = await r.resolve({
    ...GUARD_ENV,
    TURN_ICE_SERVERS_JSON:
      '[{"urls":"turn:turn.example.com:3478","username":"u","credential":"c"}]',
  });
  assert.equal(out.turn_configured, false);
  assert.equal(out.source, 'stun_only');
  assert.equal(out.note, 'turn_monthly_limit_reached');
  assert.equal(out.error, 'turn_monthly_limit_reached');
  assert.deepEqual(out.iceServers, [{ urls: 'stun:stun.cloudflare.com:3478' }]);
  assert.equal(calls.filter((c) => c.url.includes('rtc.live')).length, 0);
});

test('turn guard: analytics failure fails closed to STUN-only', async () => {
  const calls = [];
  const r = createIceResolver({
    fetchImpl: guardFetch(calls, 0, 500),
    now: () => Date.UTC(2026, 11, 20),
  });
  const out = await r.resolve(GUARD_ENV);
  assert.equal(out.turn_configured, false);
  assert.equal(out.note, 'turn_usage_guard_unavailable');
  assert.equal(calls.filter((c) => c.url.includes('rtc.live')).length, 0);
});

test('turn guard: inactive without analytics vars; limit override + cycle day', async () => {
  const calls = [];
  const r = createIceResolver({
    fetchImpl: guardFetch(calls, 999_000_000_000),
    now: () => Date.UTC(2026, 11, 5),
  });
  // No guard vars: no GraphQL call, no cap (documented owner step).
  const out = await r.resolve(ENV);
  assert.equal(out.source, 'cloudflare');
  assert.equal(out.turn_usage_bytes, null);
  assert.equal(calls.filter((c) => c.url.includes('/graphql')).length, 0);
  // Cycle starting on the 10th: Dec 5 belongs to the Nov 10 window;
  // a 850GB override would already be exceeded at 999GB.
  const r2 = createIceResolver({
    fetchImpl: guardFetch(calls, 999_000_000_000),
    now: () => Date.UTC(2026, 11, 5),
  });
  const out2 = await r2.resolve({
    ...GUARD_ENV,
    TURN_MONTHLY_EGRESS_LIMIT_GB: '850',
    TURN_BILLING_CYCLE_START_DAY: '10',
  });
  assert.equal(out2.note, 'turn_monthly_limit_reached');
  assert.equal(out2.turn_limit_bytes, 850_000_000_000);
  const q = JSON.parse(
    calls.filter((c) => c.url.includes('/graphql')).at(-1).init.body,
  ).query;
  assert.ok(q.includes('date_geq: "2026-11-10"'));
});

test('turn guard: near limit shortens credential TTL to 600s', async () => {
  const calls = [];
  const r = createIceResolver({
    fetchImpl: guardFetch(calls, 980_000_000_000),
    now: () => Date.UTC(2026, 11, 20),
  });
  const out = await r.resolve(GUARD_ENV);
  assert.equal(out.source, 'cloudflare');
  assert.equal(out.ttl_seconds, 600);
  const mint = calls.find((c) => c.url.includes('rtc.live'));
  assert.deepEqual(JSON.parse(mint.init.body), { ttl: 600 });
});
