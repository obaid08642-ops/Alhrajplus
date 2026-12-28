// k6 twice-peak load test (prepared 2026-12-28, NOT run against
// production: run on staging, or on production only with owner
// go-ahead before ad spend, per the standing scale gate).
// Peak model: 500 concurrent browsing users; twice-peak = 1000.
//   k6 run -e BASE=https://api.shaary.net workers/loadtest/k6-twice-peak.js
import http from 'k6/http';
import { check, sleep } from 'k6';

const BASE = __ENV.BASE || 'https://api.shaary.net';
export const options = {
  scenarios: {
    twice_peak: {
      executor: 'ramping-vus',
      startVUs: 0,
      stages: [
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
  '/api/listings?country=EG', '/api/listings?country=SA',
  '/api/meta/categories?country=EG'];
export default function () {
  const p = paths[Math.floor(Math.random() * paths.length)];
  const r = http.get(BASE + p);
  check(r, { 'status 200': (x) => x.status === 200 });
  sleep(1);
}
