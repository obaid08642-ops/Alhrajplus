// k6 twice-peak load test (prepared 2026-12-28; prod guard added
// 2026-12-28 after #602/#603 merged).
// Peak model: 500 concurrent browsing users; twice-peak = 1000.
// STAGING ONLY by default: BASE is required and production hosts
// are refused unless ALLOW_PROD=1 is set explicitly (owner go-ahead
// before ad spend, per the standing scale gate). Never run this
// against production on the Workers Free plan: ~16 min at
// 500-1000 VU is roughly 500k+ requests, far above the 100k/day
// free cap, and would take the live API down for real users.
//   k6 run -e BASE=https://<staging-host> workers/loadtest/k6-twice-peak.js
//   k6 run -e BASE=https://<staging-host> -e PROFILE=smoke workers/loadtest/k6-twice-peak.js
import http from 'k6/http';
import { check, sleep } from 'k6';

const BASE = (__ENV.BASE || '').replace(/\/+$/, '');
if (!BASE) {
  throw new Error('BASE is required: pass -e BASE=https://<staging-host> (no production default)');
}
const PROD_HOSTS = ['api.shaary.net', 'www.shaary.net', 'shaary.net', 'media.shaary.net'];
const host = BASE.replace(/^https?:\/\//, '').split('/')[0].split(':')[0].toLowerCase();
if (PROD_HOSTS.indexOf(host) !== -1 && __ENV.ALLOW_PROD !== '1') {
  throw new Error('Refusing production host ' + host + ': use staging, or set ALLOW_PROD=1 with owner go-ahead');
}
const SMOKE = __ENV.PROFILE === 'smoke';
export const options = {
  scenarios: {
    twice_peak: {
      executor: 'ramping-vus',
      startVUs: 0,
      stages: SMOKE
        ? [{ duration: '30s', target: 10 }, { duration: '1m', target: 10 }, { duration: '30s', target: 0 }]
        : [
            { duration: '2m', target: 500 },
            { duration: '5m', target: 500 },
            { duration: '2m', target: 1000 },
            { duration: '5m', target: 1000 },
            { duration: '2m', target: 0 },
          ],
    },
  },
  thresholds: {
    http_req_failed: ['rate<0.01'],
    http_req_duration: ['p(95)<800', 'p(99)<2000'],
  },
};
const paths = ['/health', '/api/meta/countries',
  '/api/listings?country=EG&limit=24', '/api/listings?country=SA&limit=24',
  '/api/meta/categories?country=EG'];
export default function () {
  const p = paths[Math.floor(Math.random() * paths.length)];
  const r = http.get(BASE + p);
  check(r, { 'status 200': (x) => x.status === 200 });
  sleep(1);
}
