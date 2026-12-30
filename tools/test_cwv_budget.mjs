import { test } from 'node:test';
import assert from 'node:assert/strict';
import { evaluateCwv, extractMetrics } from './cwv-budget.mjs';

test('field p75 within budgets passes', () => {
  const r = evaluateCwv({ lcp_ms: 2100, inp_ms: 150, cls: 0.05, ttfb_ms: 400 });
  assert.equal(r.ok, true);
});
test('over-budget and missing metrics fail named', () => {
  const r = evaluateCwv({ lcp_ms: 4000, cls: 0.3, ttfb_ms: 900 });
  assert.equal(r.ok, false);
  assert.deepEqual(r.failures.map((f) => f.metric).sort(),
    ['cls', 'inp_ms', 'lcp_ms', 'ttfb_ms']);
});
test('lighthouse lab never claims INP', () => {
  const lh = { audits: {
    'largest-contentful-paint': { numericValue: 2000 },
    'cumulative-layout-shift': { numericValue: 0.02 },
    'server-response-time': { numericValue: 300 },
    'total-blocking-time': { numericValue: 50 },
  } };
  assert.equal(extractMetrics(lh).inp_ms, null);
  assert.equal(evaluateCwv(lh).ok, false); // INP missing in field mode
  assert.equal(evaluateCwv(lh, { requireInp: false }).ok, true);
});
test('garbage input fails, never passes', () => {
  for (const bad of [null, 'x', [], { lcp_ms: 'fast' }, { lcp_ms: -1 }]) {
    assert.equal(evaluateCwv(bad).ok, false);
  }
});
