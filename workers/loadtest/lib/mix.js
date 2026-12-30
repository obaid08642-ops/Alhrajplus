// S33A mixed-operations load model (2026-12-30): one realistic
// traffic mix across every operation family, staged escalation to
// the breaking point, and declared latency/error gates per family.
// Pure data + builders (no k6/Node imports) so node --test pins the
// weights, stages and thresholds that k6 will execute.
//
// Mix rationale (share of concurrent VUs, classified-ads shape):
// reads dominate (browse/search/detail = 68%), signed-in light
// traffic follows (notifications/chat), writes are a small slice
// (publish/media/auth) because D1 write serialisation must be
// measured, not drowned, and admin is a token slice. Weights sum
// to exactly 100; the test suite fails if they ever drift.

export const OPERATIONS = [
  // id, weight %, p95 gate ms, p99 gate ms, max failed rate
  { id: 'browse', weight: 36, p95: 800, p99: 2000, maxFailed: 0.01 },
  { id: 'search', weight: 15, p95: 1000, p99: 2500, maxFailed: 0.01 },
  { id: 'detail', weight: 17, p95: 800, p99: 2000, maxFailed: 0.01 },
  { id: 'auth', weight: 5, p95: 1500, p99: 3000, maxFailed: 0.02 },
  { id: 'publish', weight: 4, p95: 2000, p99: 4000, maxFailed: 0.02 },
  { id: 'media', weight: 2, p95: 3000, p99: 6000, maxFailed: 0.02 },
  { id: 'chat', weight: 9, p95: 1000, p99: 2500, maxFailed: 0.01 },
  { id: 'calls', weight: 3, p95: 1000, p99: 2500, maxFailed: 0.02 },
  { id: 'notifications', weight: 6, p95: 800, p99: 2000, maxFailed: 0.01 },
  { id: 'admin', weight: 1, p95: 1500, p99: 3000, maxFailed: 0.02 },
  { id: 'meta', weight: 2, p95: 500, p99: 1200, maxFailed: 0.005 },
];

export const PROFILES = ['smoke', 'mixed', 'stress', 'soak'];

// Default escalation ladder for PROFILE=stress: hold each step long
// enough for queues/caches to show saturation, then double-ish to
// the next. The run aborts on the stress gates below; the last
// completed step is the measured breaking point, reported with its
// denominator (VUs held, minutes held). Steps above ~10k VU need
// distributed k6 (multiple load generators); one laptop measures
// itself, not the platform — the README states this plainly.
export const DEFAULT_STRESS_STEPS = [
  100, 250, 500, 1000, 2500, 5000, 10000, 25000, 50000, 100000,
];

export function parseStressSteps(raw) {
  if (!raw) return DEFAULT_STRESS_STEPS.slice();
  const steps = String(raw).split(',').map((s) => Number(s.trim()));
  if (steps.length === 0
      || steps.some((n) => !Number.isInteger(n) || n < 1)) {
    throw new Error('STRESS_STEPS must be comma-separated positive '
      + 'integers, e.g. 100,500,1000,5000');
  }
  for (let i = 1; i < steps.length; i += 1) {
    if (steps[i] <= steps[i - 1]) {
      throw new Error('STRESS_STEPS must be strictly increasing');
    }
  }
  return steps;
}

export function parsePeakVus(raw, fallback) {
  if (raw === undefined || raw === '') return fallback;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1) {
    throw new Error('PEAK_VUS must be a positive integer');
  }
  return n;
}

// VU share per operation at a given total. Every operation keeps at
// least 1 VU once the total can afford it, so a small mixed run
// still exercises admin/media instead of rounding them to zero.
export function vuShares(totalVus) {
  const shares = {};
  let assigned = 0;
  for (const op of OPERATIONS) {
    const exact = (totalVus * op.weight) / 100;
    shares[op.id] = totalVus >= OPERATIONS.length
      ? Math.max(1, Math.round(exact))
      : Math.round(exact);
    assigned += shares[op.id];
  }
  return { shares, assigned };
}

function rampStages(targetVus, ramp, hold) {
  return [
    { duration: ramp, target: targetVus },
    { duration: hold, target: targetVus },
    { duration: '1m', target: 0 },
  ];
}

// Build the k6 `scenarios` object for a profile. Each operation is
// its own ramping-vus scenario executing the exported function of
// the same name in k6-mixed-operations.js.
export function buildScenarios(profile, options) {
  const opts = options || {};
  if (!PROFILES.includes(profile)) {
    throw new Error('PROFILE must be one of ' + PROFILES.join('|'));
  }
  const scenarios = {};
  if (profile === 'smoke') {
    // Read-only safety smoke: browse/search/detail/meta only, tiny.
    // Safe against a local dev server; proves wiring, not capacity.
    for (const id of ['browse', 'search', 'detail', 'meta']) {
      scenarios[id] = {
        executor: 'ramping-vus', exec: id, startVUs: 0,
        stages: [
          { duration: '20s', target: 2 },
          { duration: '40s', target: 2 },
          { duration: '10s', target: 0 },
        ],
        gracefulRampDown: '10s',
      };
    }
    return scenarios;
  }
  if (profile === 'stress') {
    const steps = parseStressSteps(opts.stressSteps);
    const peak = steps[steps.length - 1];
    const { shares } = vuShares(peak);
    for (const op of OPERATIONS) {
      const stages = [];
      for (const step of steps) {
        const target = Math.max(
          1, Math.round((shares[op.id] * step) / peak));
        stages.push({ duration: '1m', target });
        stages.push({ duration: '3m', target });
      }
      stages.push({ duration: '1m', target: 0 });
      scenarios[op.id] = {
        executor: 'ramping-vus', exec: op.id, startVUs: 0,
        stages, gracefulRampDown: '30s',
      };
    }
    return scenarios;
  }
  // mixed: ramp to PEAK_VUS, hold, ramp to twice peak, hold, drain.
  // soak: ramp to PEAK_VUS and hold 60m to expose leaks/queue drift.
  const peak = parsePeakVus(opts.peakVus, 500);
  const { shares } = vuShares(peak);
  for (const op of OPERATIONS) {
    const atPeak = shares[op.id];
    const stages = profile === 'soak'
      ? rampStages(atPeak, '5m', '60m')
      : [
          { duration: '3m', target: atPeak },
          { duration: '10m', target: atPeak },
          { duration: '3m', target: atPeak * 2 },
          { duration: '10m', target: atPeak * 2 },
          { duration: '2m', target: 0 },
        ];
    scenarios[op.id] = {
      executor: 'ramping-vus', exec: op.id, startVUs: 0,
      stages, gracefulRampDown: '30s',
    };
  }
  return scenarios;
}

// Declared gates. mixed/soak/smoke: a breach fails the run (exit
// non-zero) but does not abort it, so the full picture is recorded.
// stress: the same gates abort the run after a 60s grace window —
// the abort point IS the breaking-point measurement.
export function buildThresholds(profile) {
  const abort = profile === 'stress';
  const gate = (expr) => (abort
    ? { threshold: expr, abortOnFail: true, delayAbortEval: '60s' }
    : expr);
  // Smoke runs only the read families (buildScenarios): gates for
  // families/metrics that never emit a sample would judge an empty
  // metric, so they are declared only for profiles that run them.
  const smoke = profile === 'smoke';
  const thresholds = {
    http_req_failed: [gate('rate<0.01')],
    checks: [gate('rate>0.99')],
  };
  if (!smoke) {
    // WebSocket families: connect time + session errors.
    thresholds.ws_connecting = [gate('p(95)<1500')];
    thresholds.ws_session_duration = ['p(50)>0'];
    thresholds.shaary_ws_errors = [gate('rate<0.02')];
    thresholds.shaary_throttled = ['count>=0'];
  }
  const ops = smoke
    ? OPERATIONS.filter((op) => ['browse', 'search', 'detail', 'meta']
      .includes(op.id))
    : OPERATIONS;
  for (const op of ops) {
    thresholds['http_req_duration{op:' + op.id + '}'] = [
      gate('p(95)<' + op.p95), gate('p(99)<' + op.p99),
    ];
    thresholds['http_req_failed{op:' + op.id + '}'] = [
      gate('rate<' + op.maxFailed),
    ];
  }
  return thresholds;
}
