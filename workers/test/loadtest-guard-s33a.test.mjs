// S33A automated proof for the k6 hard production guard + mix
// model. The guard module under test is the exact file k6 imports
// (workers/loadtest/lib/guard.js) — pure JS, no k6/Node APIs — so
// these refusals are the ones a load run hits before any request.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import {
  assertLoadTarget, assertLoadWsUrl, assertUploadUrl, wsUrl,
  FORBIDDEN_OVERRIDES,
} from '../loadtest/lib/guard.js';
import {
  OPERATIONS, buildScenarios, buildThresholds, parseStressSteps,
  vuShares, DEFAULT_STRESS_STEPS,
} from '../loadtest/lib/mix.js';

const STAGING = 'shaary-api-staging.example.workers.dev';
const declared = { STAGING_HOST: STAGING };

test('loopback targets are accepted (http allowed)', () => {
  for (const base of [
    'http://localhost:8787', 'http://localhost',
    'http://127.0.0.1:8787', 'http://127.0.0.2:8787',
    'http://[::1]:8787', 'https://localhost:8443',
  ]) {
    const t = assertLoadTarget(base, {});
    assert.equal(t.kind, 'loopback', base);
  }
  assert.equal(assertLoadTarget('http://localhost:8787/', {}).base,
    'http://localhost:8787');
});

test('declared staging host is accepted over https only', () => {
  const t = assertLoadTarget('https://' + STAGING, declared);
  assert.equal(t.kind, 'staging');
  assert.equal(t.base, 'https://' + STAGING);
  assert.throws(
    () => assertLoadTarget('http://' + STAGING, declared),
    /non-https/);
});

test('production hosts are refused unconditionally', () => {
  for (const host of [
    'shaary.net', 'www.shaary.net', 'api.shaary.net',
    'media.shaary.net', 'staging.shaary.net', 'deep.sub.shaary.net',
    'alhraj.online', 'www.alhraj.online', 'alhrajplus.com',
    'api.alhrajplus.com',
  ]) {
    assert.throws(() => assertLoadTarget('https://' + host, {}),
      /production host/, host);
    // Declaring production as "staging" does not launder it.
    assert.throws(
      () => assertLoadTarget('https://' + host, { STAGING_HOST: host }),
      /production/, host + ' declared');
  }
});

test('undeclared and mismatched hosts are refused', () => {
  // Staging-looking but undeclared: refused (old scripts accepted).
  assert.throws(
    () => assertLoadTarget('https://' + STAGING, {}), /undeclared/);
  assert.throws(
    () => assertLoadTarget('https://staging.evil.example', {}),
    /undeclared/);
  // Declared one host, target another.
  assert.throws(
    () => assertLoadTarget('https://other-staging.example.dev', declared),
    /does not equal/);
  // Declared host without a staging label is itself refused.
  assert.throws(
    () => assertLoadTarget('https://api.example.dev',
      { STAGING_HOST: 'api.example.dev' }),
    /staging/);
  // Arbitrary internet host, even declared without staging label.
  assert.throws(
    () => assertLoadTarget('https://example.com',
      { STAGING_HOST: 'example.com' }), /staging/);
});

test('host-confusion tricks are refused', () => {
  const tricks = [
    'https://staging@shaary.net', // userinfo: real host is prod
    'https://shaary.net@' + STAGING,
    'https://user:pass@' + STAGING,
    'https://shaary.net.', // trailing dot resolves to prod
    'https://' + STAGING + '.',
    'https://shaary%2enet',
    'https://%73haary.net',
    'https://shaary_net.example.dev',
    'https://2130706433', // 127.0.0.1 as one integer
    'https://0x7f000001', // hex IP
    'https://0177.0.0.1', // octal IP label
    'https://[::ffff:127.0.0.1]',
    'https://[2001:db8::1]',
    'https://' + STAGING + '/path',
    'https://' + STAGING + '?x=1',
    'https://' + STAGING + '#frag',
    'ftp://' + STAGING,
    '//' + STAGING,
    STAGING,
    '',
    'https://',
    'https://' + STAGING + ':99999',
    'https://' + STAGING + ':abc',
    'https://exa mple-staging.dev',
    'https:\\\\' + STAGING,
  ];
  for (const base of tricks) {
    assert.throws(() => assertLoadTarget(base, declared),
      /LOADTEST GUARD/, base);
  }
  assert.throws(() => assertLoadTarget(undefined, {}), /required/);
  assert.throws(() => assertLoadTarget(null, {}), /required/);
});

test('no ALLOW override exists: setting one is an error', () => {
  for (const name of FORBIDDEN_OVERRIDES) {
    assert.throws(
      () => assertLoadTarget('https://shaary.net', { [name]: '1' }),
      /no production override/, name);
    // Even with an otherwise-safe loopback target.
    assert.throws(
      () => assertLoadTarget('http://localhost:8787', { [name]: '1' }),
      /no production override/, name + ' loopback');
  }
});

test('media upload PUT is confined to target/declared media host', () => {
  const target = assertLoadTarget('https://' + STAGING, declared);
  assert.equal(assertUploadUrl(
    'https://' + STAGING + '/upload/abc?sig=1', target, declared), true);
  // Undeclared third-party signed host: skip, do not PUT.
  assert.equal(assertUploadUrl(
    'https://bucket.r2.example.dev/abc?sig=1', target, declared), false);
  // Declared staging media host: allowed.
  assert.equal(assertUploadUrl(
    'https://media-staging.example.dev/abc', target,
    { ...declared, STAGING_MEDIA_HOST: 'media-staging.example.dev' }),
  true);
  // Production media host: loud refusal, never a skip.
  assert.throws(() => assertUploadUrl(
    'https://media.shaary.net/abc', target, declared), /production/);
  assert.throws(() => assertUploadUrl(
    'https://shaary.net/abc', target,
    { ...declared, STAGING_MEDIA_HOST: 'shaary.net' }), /production/);
});

test('ws URL is derived only from the validated target', () => {
  const staging = assertLoadTarget('https://' + STAGING, declared);
  assert.equal(wsUrl(staging, '/api/ws/chat'),
    'wss://' + STAGING + '/api/ws/chat');
  const local = assertLoadTarget('http://localhost:8787', {});
  assert.equal(wsUrl(local, '/api/ws/chat'),
    'ws://localhost:8787/api/ws/chat');
});

test('every k6 script routes through the guard, none honours ALLOW', () => {
  const dir = new URL('../loadtest/', import.meta.url);
  const scripts = readdirSync(dir).filter((f) => f.endsWith('.js'));
  assert.ok(scripts.length >= 3, scripts.join(','));
  for (const file of scripts) {
    const src = readFileSync(new URL(file, dir), 'utf8');
    assert.match(src, /assertLoadTarget\(__ENV\.BASE, __ENV\)/, file);
    assert.doesNotMatch(src, /__ENV\.ALLOW/, file);
    assert.doesNotMatch(src, /indexOf\('staging'\)/, file);
  }
  // Phase-8 review: the scale-paid k6 scripts kept their own weak
  // substring guards (userinfo/trailing-dot bypasses) after S33A
  // hardened workers/loadtest. They must use the shared guard too.
  const paid = new URL('../scale-paid/load/', import.meta.url);
  const peak = readFileSync(new URL('k6-2x-peak.js', paid), 'utf8');
  assert.match(peak, /assertLoadTarget\(__ENV\.BASE_URL, __ENV\)/);
  const wsChat = readFileSync(new URL('k6-ws-chat.js', paid), 'utf8');
  assert.match(wsChat, /assertLoadWsUrl\(__ENV\.WS_URL, __ENV\)/);
  for (const src of [peak, wsChat]) {
    assert.doesNotMatch(src, /__ENV\.ALLOW/);
    assert.doesNotMatch(src, /test\(host\)|test\(URL\)/);
  }
});

test('operator WS_URL is guarded like BASE (scale-paid chat probe)', () => {
  assert.equal(
    assertLoadWsUrl('wss://' + STAGING + '/api/chat/ws', declared),
    'wss://' + STAGING + '/api/chat/ws');
  assert.equal(assertLoadWsUrl('ws://localhost:8787/api/ws/chat', {}),
    'ws://localhost:8787/api/ws/chat');
  for (const url of [
    'wss://staging@shaary.net/api/chat/ws', // userinfo: real host prod
    'wss://staging.shaary.net./api/chat/ws', // trailing dot
    'wss://api.shaary.net/api/chat/ws',
    'wss://evil.example/staging/chat', // staging only in the path
    'wss://staging.evil.example/api/chat/ws', // undeclared
    'ws://' + STAGING + '/api/chat/ws', // staging must be wss
    'https://' + STAGING + '/api/chat/ws', // wrong scheme
    'wss://' + STAGING + '/api/chat/ws?token=x', // query refused
  ]) {
    assert.throws(() => assertLoadWsUrl(url, declared),
      /LOADTEST GUARD/, url);
  }
});

test('mixed script exports an exec function per operation family', () => {
  const src = readFileSync(
    new URL('../loadtest/k6-mixed-operations.js', import.meta.url), 'utf8');
  for (const op of OPERATIONS) {
    assert.match(src, new RegExp('export function ' + op.id + '\\b'), op.id);
  }
});

// --- Mix model ---------------------------------------------------------------

test('mix weights sum to 100 and cover every operation family', () => {
  const total = OPERATIONS.reduce((sum, op) => sum + op.weight, 0);
  assert.equal(total, 100);
  assert.deepEqual(OPERATIONS.map((o) => o.id), [
    'browse', 'search', 'detail', 'auth', 'publish', 'media',
    'chat', 'calls', 'notifications', 'admin', 'meta',
  ]);
  for (const op of OPERATIONS) {
    assert.ok(op.p95 > 0 && op.p99 > op.p95, op.id);
    assert.ok(op.maxFailed > 0 && op.maxFailed <= 0.02, op.id);
  }
});

test('vu shares keep every family alive at small totals', () => {
  const { shares } = vuShares(100);
  for (const op of OPERATIONS) {
    assert.ok(shares[op.id] >= 1, op.id);
  }
  assert.equal(shares.browse, 36);
  assert.equal(shares.admin, 1);
  const big = vuShares(100000).shares;
  assert.equal(big.browse, 36000);
  assert.equal(big.chat, 9000);
});

test('profiles build staged scenarios for all families', () => {
  const smoke = buildScenarios('smoke', {});
  assert.deepEqual(Object.keys(smoke).sort(),
    ['browse', 'detail', 'meta', 'search']);
  const mixed = buildScenarios('mixed', { peakVus: '500' });
  assert.equal(Object.keys(mixed).length, OPERATIONS.length);
  const browseStages = mixed.browse.stages;
  assert.equal(browseStages[0].target, 180); // 36% of 500
  assert.equal(browseStages[2].target, 360); // twice peak
  assert.equal(browseStages[browseStages.length - 1].target, 0);
  const soak = buildScenarios('soak', { peakVus: '100' });
  assert.equal(soak.browse.stages[1].duration, '60m');
  assert.throws(() => buildScenarios('nope', {}), /PROFILE/);
  assert.throws(() => buildScenarios('mixed', { peakVus: 'x' }),
    /PEAK_VUS/);
});

test('stress escalates stepwise to the breaking-point ladder', () => {
  assert.deepEqual(parseStressSteps(''), DEFAULT_STRESS_STEPS);
  assert.deepEqual(parseStressSteps('100,500,1000'), [100, 500, 1000]);
  assert.throws(() => parseStressSteps('500,100'), /increasing/);
  assert.throws(() => parseStressSteps('0'), /positive/);
  const stress = buildScenarios('stress', {});
  const stages = stress.browse.stages;
  // 10 steps x (ramp+hold) + drain; final hold is 36% of 100k.
  assert.equal(stages.length, DEFAULT_STRESS_STEPS.length * 2 + 1);
  assert.equal(stages[stages.length - 2].target, 36000);
  const targets = stages.map((s) => s.target);
  for (let i = 1; i < targets.length - 1; i += 1) {
    assert.ok(targets[i] >= targets[i - 1], 'monotonic escalation');
  }
});

test('gates: declared per family; stress aborts, mixed records', () => {
  const mixed = buildThresholds('mixed');
  assert.deepEqual(mixed['http_req_duration{op:browse}'],
    ['p(95)<800', 'p(99)<2000']);
  assert.deepEqual(mixed['http_req_failed{op:media}'], ['rate<0.02']);
  assert.deepEqual(mixed.http_req_failed, ['rate<0.01']);
  const stress = buildThresholds('stress');
  const gate = stress['http_req_failed{op:browse}'][0];
  assert.equal(gate.threshold, 'rate<0.01');
  assert.equal(gate.abortOnFail, true);
  assert.equal(gate.delayAbortEval, '60s');
  // Smoke runs 4 read families and no WS: no gates on empty metrics.
  const smoke = buildThresholds('smoke');
  assert.deepEqual(Object.keys(smoke).sort(), [
    'checks', 'http_req_duration{op:browse}',
    'http_req_duration{op:detail}', 'http_req_duration{op:meta}',
    'http_req_duration{op:search}', 'http_req_failed',
    'http_req_failed{op:browse}', 'http_req_failed{op:detail}',
    'http_req_failed{op:meta}', 'http_req_failed{op:search}',
  ]);
});
