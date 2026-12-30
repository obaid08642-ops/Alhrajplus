// k6 staging load test at 2x expected peak — Shaary paid scale.
// Peak model (docs/02): peak-hour Worker rps after CDN cache = 2.4 / 24 / 240
// for 100k / 1M / 10M sessions-per-month. This script drives 2x that at the
// EDGE (cache hits included), split search 50% / listing 30% / home 15% /
// publish 5% (publish only when AUTH_TOKEN + CATEGORY_ID + CITY_ID are set;
// otherwise its share moves to search). Paths below are the real Worker
// routes (listings-routes.ts): browse/search GET /api/listings, home feed
// GET /api/listings/recent, detail GET /api/listings/{id}, publish
// POST /api/listings. Listing ids are discovered in setup() from the
// recent feed (or LISTING_IDS=id1,id2) — random ids would 404 and the
// gate would measure the 404 path, not listing reads.
//
// Usage (staging ONLY — script refuses non-staging hosts):
//   k6 run -e BASE_URL=https://staging.example.com -e TIER=1m load/k6-2x-peak.js
//   k6 run -e BASE_URL=https://staging.example.com -e RATE=48 -e DURATION=10m ...
// Gate to pass before ad spend: thresholds below + D1 rows_read audit +
// queue DLQ empty + p95 recorded in the runbook. Local smoke != this gate.
import http from "k6/http";
import { check } from "k6";

const BASE = __ENV.BASE_URL;
if (!BASE) throw new Error("BASE_URL required (staging URL) — refusing to guess a target");
const host = BASE.replace(/^https?:\/\//, "").split("/")[0];
if (/(^|\.)(shaary\.net|alhraj\.online|alhrajplus\.com)$/.test(host.split(":")[0]))
  throw new Error(`Refusing production host ${host}: load tests never run on production (no override)`);
if (!/staging|localhost|127\.0\.0\.1/.test(host))
  throw new Error(`Refusing load test against non-staging host ${host} (name must contain "staging", or localhost).`);

const TIERS = { "100k": 2.4, "1m": 24, "10m": 240 }; // peak Worker rps, docs/02
const peakRps = Number(__ENV.PEAK_RPS || TIERS[(__ENV.TIER || "1m").toLowerCase()] || 24);
const RATE = Number(__ENV.RATE || Math.max(2, Math.round(peakRps * 2))); // 2x peak
const DURATION = __ENV.DURATION || "5m";
const COUNTRIES = ["EG", "EG", "EG", "SA", "SA", "AE", "KW", "QA", "BH", "OM"]; // EG-heavy like real traffic
const pick = (a) => a[Math.floor(Math.random() * a.length)];
const PATHS = {
  search: __ENV.PATH_SEARCH || "/api/listings?country={cc}&q=%D8%B3%D9%8A%D8%A7%D8%B1%D8%A9&limit=24",
  listing: __ENV.PATH_LISTING || "/api/listings/{id}?country={cc}",
  home: __ENV.PATH_HOME || "/api/listings/recent?country={cc}&limit=24",
  publish: __ENV.PATH_PUBLISH || "/api/listings",
};
const fill = (p, id) => BASE + p.replace("{cc}", pick(COUNTRIES)).replace("{id}", encodeURIComponent(id || ""));
const canPublish = Boolean(__ENV.AUTH_TOKEN && __ENV.CATEGORY_ID && __ENV.CITY_ID);
export function setup() {
  if (__ENV.LISTING_IDS) return { ids: __ENV.LISTING_IDS.split(",").map((x) => x.trim()).filter(Boolean) };
  const ids = [];
  for (const cc of ["EG", "SA"]) {
    const r = http.get(`${BASE}/api/listings/recent?country=${cc}&limit=24`);
    if (r.status !== 200) throw new Error(`setup: recent feed ${cc} returned ${r.status}; seed staging or set LISTING_IDS`);
    for (const it of (r.json("items") || [])) if (it && it.id) ids.push(String(it.id));
  }
  if (!ids.length) throw new Error("setup: no listing ids on staging; seed listings or set LISTING_IDS");
  return { ids };
}

function scenario(rate) {
  return { executor: "constant-arrival-rate", rate: Math.max(1, Math.round(rate)), timeUnit: "1s",
           duration: DURATION, preAllocatedVUs: Math.max(10, Math.round(rate * 2)), maxVUs: Math.max(50, Math.round(rate * 6)) };
}
const scenarios = {
  search: { ...scenario(RATE * 0.5), exec: "search" },
  listing: { ...scenario(RATE * 0.3), exec: "listing" },
  home: { ...scenario(RATE * 0.15), exec: "home" },
};
if (canPublish) scenarios.publish = { ...scenario(RATE * 0.05), exec: "publish" };
else scenarios.search.rate += Math.max(1, Math.round(RATE * 0.05));

export const options = {
  scenarios,
  thresholds: {
    http_req_failed: ["rate<0.01"],                    // <1% errors at 2x peak
    "http_req_duration{scenario:search}": ["p(95)<800"],
    "http_req_duration{scenario:listing}": ["p(95)<600"],
    "http_req_duration{scenario:home}": ["p(95)<500"],
    checks: ["rate>0.99"],
  },
};
const ok = (r) => check(r, { "status 200": (x) => x.status === 200 });
export function search() { ok(http.get(fill(PATHS.search), { tags: { name: "search" } })); }
export function listing(data) { ok(http.get(fill(PATHS.listing, pick(data.ids)), { tags: { name: "listing" } })); }
export function home() { ok(http.get(fill(PATHS.home), { tags: { name: "home" } })); }
export function publish() {
  // Direct-classifieds publish probe: creates then the staging janitor deletes.
  // Idempotency-Key prevents duplicate listings under retries.
  const r = http.post(BASE + PATHS.publish,
    JSON.stringify({ title: "k6 load probe listing", description: "staging load probe",
      category_id: __ENV.CATEGORY_ID, city_id: __ENV.CITY_ID,
      price_type: "fixed", price_minor: 100 }),
    { headers: { "Content-Type": "application/json", Authorization: `Bearer ${__ENV.AUTH_TOKEN}`,
                 "Idempotency-Key": `k6-${__VU}-${__ITER}` }, tags: { name: "publish" } });
  check(r, { "publish 200/201/429": (x) => [200, 201, 429].includes(x.status) }); // 429 = rate limit working
}
export function handleSummary(data) {
  return { stdout: `\n2x-peak gate: RATE=${RATE} rps (peak ${peakRps}) DURATION=${DURATION} host=${host}\n` +
    `failed=${(data.metrics.http_req_failed.values.rate * 100).toFixed(2)}% p95=${data.metrics.http_req_duration.values["p(95)"].toFixed(0)}ms\n` };
}
