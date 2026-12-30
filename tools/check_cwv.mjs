#!/usr/bin/env node
// CWV budget gate (S28). Usage:
//   node tools/check_cwv.mjs <lighthouse-or-field.json> [--lab]
//   node tools/check_cwv.mjs --local-ttfb http://127.0.0.1:PORT/path
// --lab: INP not required (lab cannot measure field INP; TBT is not INP).
// --local-ttfb measures TTFB against localhost ONLY (repeated GETs of a
// local dev/staging-on-this-box server); any non-local host is refused
// so this can never become a load/probe tool against production.
import { readFileSync } from 'node:fs';
import { evaluateCwv, CWV_BUDGETS } from './cwv-budget.mjs';

const args = process.argv.slice(2);
if (args[0] === '--local-ttfb') {
  const url = new URL(args[1] || '');
  if (!['127.0.0.1', 'localhost', '::1'].includes(url.hostname)) {
    console.error('refused: --local-ttfb is localhost-only');
    process.exit(2);
  }
  const samples = [];
  for (let i = 0; i < 5; i += 1) {
    const t0 = performance.now();
    const res = await fetch(url);
    samples.push(performance.now() - t0);
    await res.arrayBuffer();
    if (!res.ok) { console.error(`local target HTTP ${res.status}`); process.exit(1); }
  }
  samples.sort((a, b) => a - b);
  const p75 = samples[Math.floor(0.75 * (samples.length - 1))];
  console.log(`local TTFB samples ms: ${samples.map((s) => s.toFixed(1)).join(', ')}`);
  console.log(`local TTFB p75 ${p75.toFixed(1)}ms vs budget ${CWV_BUDGETS.ttfb_ms}ms (local only, not field proof)`);
  process.exit(p75 <= CWV_BUDGETS.ttfb_ms ? 0 : 1);
}
if (!args[0]) {
  console.error('usage: check_cwv.mjs <metrics.json> [--lab] | --local-ttfb <localhost-url>');
  process.exit(2);
}
const input = JSON.parse(readFileSync(args[0], 'utf8'));
const report = evaluateCwv(input, { requireInp: !args.includes('--lab') });
console.log(JSON.stringify(report, null, 2));
console.log(report.ok ? 'cwv budget: OK' : 'cwv budget: FAILED');
process.exit(report.ok ? 0 : 1);
