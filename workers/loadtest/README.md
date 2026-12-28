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

## Seller proof + build identity (2026-12-29)

- `/health` now reports `build`: the merged-main commit SHA planted
  as plain var `BUILD_SHA` at deploy time (`unknown` when unplanted,
  never fabricated). Deploy step must plant it; verify live with
  `EXPECT_BUILD=<main-sha>` below. Merged is not live until this matches.
- Seller end-to-end proof (login state -> publish -> mine -> detail ->
  moderator reject -> seller sees rejection -> cleanup delete):
  `BASE=https://<staging-host> node workers/scripts/seller-e2e.mjs --dry-run`
  then with `SELLER_TOKEN`, `ADMIN_TOKEN`, `E2E_CATEGORY_ID`,
  `E2E_CITY_ID` set. Production hosts are refused unless
  `ALLOW_PROD_E2E=1` with owner go-ahead. Missing inputs report
  SKIPPED (exit 2), never passed. Run this on staging before the
  twice-peak load run, and once on production with a throwaway seller
  before first real users.
