// Notification deep-link contract (2026-12-29 lane C audit):
// every deep link the backend emits must name a route that exists
// on web AND mobile. /chat/<convoId>, /sell?... and
// /admin/listings/<id> never existed in either client, so chat /
// missed-call / seller-demand / moderation notification taps were
// dead pages. Guard the emitters + the legacy-row normalization.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { sellerDemandDigest } from '../src/demand-signal.mjs';

test('seller-demand CTA points at the real post screen', () => {
  const now = Date.now();
  const items = sellerDemandDigest(
    [{ key: 'k1', country_code: 'EG', category: 'cars', city: 'cairo',
       term: 'corolla', distinct_searchers: 9, searches: 12, strength: 9 }],
    'EG', ['cars'], new Map(), now);
  assert.equal(items.length, 1);
  assert.ok(items[0].cta_path.startsWith('/post?category=cars'),
    items[0].cta_path);
});

test('no worker emitter produces a dead deep-link route', () => {
  const dir = new URL('../src/', import.meta.url);
  for (const name of readdirSync(dir)) {
    if (!/\.(ts|mjs)$/.test(name)) continue;
    const src = readFileSync(new URL(name, dir), 'utf8');
    assert.ok(!/deepLink:\s*`\/chat\/\$\{/.test(src), `${name}: /chat/<id>`);
    assert.ok(!/deepLink:\s*`\/admin\/listings\//.test(src),
      `${name}: /admin/listings/<id>`);
    assert.ok(!/(cta_path|deepLink):\s*['`]\/sell(?=[?'`])/.test(src),
      `${name}: /sell emitter`);
    assert.ok(!src.includes('`/chat/${'), `${name}: stored /chat/<id>`);
    assert.ok(!/(cta_path|deepLink):\s*['`]\/(wallet|boost|showcase|missions|ads|checkout|payments|billing|subscription|premium|topup)(?=[/?'`])/.test(src),
      `${name}: economy deep link`);
  }
});

test('legacy stored links normalize on read (phase6)', () => {
  const src = readFileSync(
    new URL('../src/phase6-notifications.ts', import.meta.url), 'utf8');
  assert.ok(src.includes('function normalizeDeepLink'));
  assert.ok(src.includes('normalizeDeepLink(v)'));
  // Payment deep links refused; earned /coins + /referral allowed.
  assert.ok(src.includes('REMOVED_DEEP_LINK_RE'));
  assert.ok(src.includes("'/admin?tab=moderation'"));
});
