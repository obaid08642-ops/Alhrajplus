// k6 staging load tiers (2026-12-29) — companion to k6-twice-peak.js.
// SAFETY: staging only. Production hosts are refused unconditionally
// (S28: no override). Never run any tier against production: the Workers Free cap
// (100k requests/day, and cache HITs still count) would be exhausted in
// minutes and take the real site down for the day.
//
// Usage (staging with seeded listings, same bindings shape as prod):
//   k6 run -e BASE=https://<staging-host> -e TIER=smoke workers/loadtest/k6-staging-tiers.js
//   k6 run -e BASE=https://<staging-host> -e TIER=1k    workers/loadtest/k6-staging-tiers.js
// Tiers model concurrent browsers at 1 API request / 20s each
// (0.05 rps/user): VU count = concurrent users, paced by sleep(20).
// 1k tier = 50 rps sustained; sign-off is twice the expected peak,
// held 10 minutes, p95 < 800ms, errors < 1%, and the cache-hit share
// reported below (x-cache / cf-cache-status) must clear the tier's
// required hit ratio from docs/load-capacity-2026-12-29.md.
import http from 'k6/http';
import { check, sleep } from 'k6';
import { Counter, Rate } from 'k6/metrics';

const BASE = (__ENV.BASE || '').replace(/\/+$/, '');
if (!BASE) {
  throw new Error('BASE is required: pass -e BASE=https://<staging-host> (no production default)');
}
const host = BASE.replace(/^https?:\/\//, '').split('/')[0].split(':')[0].toLowerCase();
const PROD_HOST = /(^|\.)(shaary\.net|alhraj\.online|alhrajplus\.com)$/;
if (PROD_HOST.test(host)) {
  throw new Error('Refusing production host ' + host + ': load tests never run on production (no override)');
}
if (!(host === 'localhost' || host === '127.0.0.1' || host.indexOf('staging') !== -1)) {
  throw new Error('Refusing non-staging host ' + host + ': BASE must contain "staging" or be localhost');
}
const TIERS = { smoke: 5, '1k': 1000, '10k': 10000, '50k': 50000 };
const vus = TIERS[__ENV.TIER || 'smoke'];
if (!vus) throw new Error('TIER must be smoke|1k|10k|50k (100k+ needs distributed k6, not one laptop)');

export const options = {
  scenarios: {
    browse: {
      executor: 'ramping-vus',
      startVUs: 0,
      stages: [
        { duration: '2m', target: vus },
        { duration: '10m', target: vus },
        { duration: '1m', target: 0 },
      ],
      gracefulRampDown: '30s',
    },
  },
  thresholds: {
    http_req_failed: ['rate<0.01'],
    http_req_duration: ['p(95)<800', 'p(99)<2000'],
  },
};

const cacheHit = new Rate('shaary_cache_hit');
const cacheMiss = new Counter('shaary_cache_miss');

// Public read mix only, explicit country + lang so variants are the
// cacheable ones real clients mint. Writes (listing create, chat send)
// stay in a separate seeded low-rate scenario so D1 write
// serialization is measured on its own, not hidden in read traffic.
const PATHS = [
  '/api/listings?country_code=EG&lang=ar&limit=24',
  '/api/listings?country_code=SA&lang=ar&limit=24',
  '/api/listings/recent?country_code=EG&lang=ar',
  '/api/meta/categories?country_code=EG&lang=ar',
  '/api/meta/countries',
];

export default function () {
  const path = PATHS[Math.floor(Math.random() * PATHS.length)];
  const res = http.get(BASE + path, { tags: { path } });
  check(res, { 'status 200': (r) => r.status === 200 });
  const xCache = (res.headers['X-Cache'] || '').toUpperCase();
  const cfCache = (res.headers['Cf-Cache-Status'] || '').toUpperCase();
  const hit = xCache === 'HIT' || xCache === 'COALESCED' || cfCache === 'HIT';
  cacheHit.add(hit);
  if (!hit) cacheMiss.add(1);
  sleep(20); // 1 req / 20s per concurrent user
}
