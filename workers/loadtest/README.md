# Load test readiness (staging only)

Status 2026-12-28: script ready, staging target does NOT exist yet.
The Cloudflare account has one Worker (`shaary-api`, production).
There is no staging Worker/D1, so the twice-peak run cannot start
until staging is created. Do not point the script at production:
it now refuses production hosts unless `ALLOW_PROD=1` is set with
explicit owner go-ahead.

## Why production is blocked
- Workers Free cap is 100k dynamic requests/day account-wide.
  Twice-peak (500 -> 1000 VU, 16 min, ~1 req/s/VU) is roughly
  500k+ requests: it would exhaust the free cap and break the
  live API for real users. The same cap applies to a staging
  Worker on the same free account, so staging twice-peak also
  needs Workers Paid (owner deferred until before ads/users) or
  a separate account.
- `PROFILE=smoke` (10 VU, 2 min) is safe for staging validation.

## Staging checklist (before ads)
1. Create staging Worker (e.g. `shaary-api-staging`) from the same
   main bundle, bound to a staging D1 copy seeded like production
   (categories/locations/synonyms; listings can be synthetic).
2. Smoke: `k6 run -e BASE=https://<staging-host> -e PROFILE=smoke workers/loadtest/k6-twice-peak.js`
3. Twice-peak only after Workers Paid is active:
   `k6 run -e BASE=https://<staging-host> workers/loadtest/k6-twice-peak.js`
   Pass = thresholds in the script (failed <1%, p95 <800ms, p99 <2s).
4. Record result + Worker CPU/request metrics; fix bottlenecks
   (D1 ordering, cache) and re-run before any ad spend.
