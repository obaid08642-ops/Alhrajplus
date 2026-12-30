# Load test readiness (staging only)

Status 2026-12-29: staging is live. It runs as its own Worker
(`shaary-api-staging`) with a separate database, cache, storage
and queues — no production secrets, no shared data. The scripts
are ready; the twice-peak run still waits on Workers Paid plus
seeded staging data (see checklist). Never load-test production:
the scripts refuse production hosts unconditionally (S28 removed
the prod override) and require a staging-named host.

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
1. Staging exists (live since 2026-12-29, separate DB/cache/
   storage/queues). Before a run, update it to current main and
   confirm the `/health` build SHA, then seed it with synthetic
   listings at realistic market volume — an empty staging measures
   an empty shell, not a market.
2. Smoke: `k6 run -e BASE=https://<staging-host> -e STAGING_HOST=<staging-host> -e PROFILE=smoke workers/loadtest/k6-twice-peak.js`
3. Twice-peak only after Workers Paid is active and staging is
   seeded (never against production):
   `k6 run -e BASE=https://<staging-host> -e STAGING_HOST=<staging-host> workers/loadtest/k6-twice-peak.js`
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

## S33A mixed-operations suite (Phase 8, 2026-12-30)

`k6-mixed-operations.js` loads every operation family in one
realistic mix (weights + gates in `lib/mix.js`, pinned by
`workers/test/loadtest-guard-s33a.test.mjs`):

| family | VU share | p95 gate | p99 gate | max failed |
|---|---|---|---|---|
| browse | 36% | 800ms | 2000ms | 1% |
| search | 15% | 1000ms | 2500ms | 1% |
| detail | 17% | 800ms | 2000ms | 1% |
| auth (register/login/OTP) | 5% | 1500ms | 3000ms | 2% |
| publish (+cleanup delete) | 4% | 2000ms | 4000ms | 2% |
| media (intent→PUT→complete) | 2% | 3000ms | 6000ms | 2% |
| chat (HTTP send + WS session) | 9% | 1000ms | 2500ms | 1% |
| call signaling (ICE/start/offer/poll/end) | 3% | 1000ms | 2500ms | 2% |
| notifications | 6% | 800ms | 2000ms | 1% |
| admin reads | 1% | 1500ms | 3000ms | 2% |
| meta/health | 2% | 500ms | 1200ms | 0.5% |

Global gates: `http_req_failed < 1%`, `checks > 99%`,
`ws_connecting p95 < 1500ms`, `shaary_ws_errors < 2%`.

Profiles:
- `PROFILE=smoke` — read-only (browse/search/detail/meta), 8 VU
  total, ~70s. Safe against localhost; proves wiring, not capacity.
  `k6 run -e BASE=http://localhost:8787 -e PROFILE=smoke workers/loadtest/k6-mixed-operations.js`
- `PROFILE=mixed` (default) — ramp 3m to `PEAK_VUS` (default 500),
  hold 10m, ramp to twice peak, hold 10m, drain. Gates fail the
  run but do not abort it.
- `PROFILE=stress` — escalate `STRESS_STEPS` (default
  100,250,500,1000,2500,5000,10000,25000,50000,100000 VU), ramp 1m +
  hold 3m per step, gates abort after a 60s grace window. The
  abort step is the breaking point; report it with its denominator
  (step VU, minutes held, family that breached). Steps above
  ~10k VU need distributed k6 (several load generators): one
  machine saturates itself first and measures itself, not Shaary.
  Hundreds of thousands to millions of concurrent users therefore
  need a generator fleet + Workers Paid + seeded staging — the
  ladder is ready for that, a single laptop run is not proof of it.
- `PROFILE=soak` — `PEAK_VUS` held 60m (leaks, queue drift).

Hard production guard (`lib/guard.js`, shared by all five k6
scripts — the three here plus `workers/scale-paid/load/k6-2x-peak.js`
and `k6-ws-chat.js`, wired in the Phase-8 review after their old
substring checks were found bypassable via userinfo/trailing-dot;
automated refusal tests in
`workers/test/loadtest-guard-s33a.test.mjs`). The local Python
harnesses (`tools/load_burst.py`, `tools/load_http.py`) carry the
loopback-only counterpart `tools/load_guard.py`
(tests: `tools/test_load_guard.py`):
- `BASE` required, no default. `shaary.net` + every subdomain
  (www/api/media/staging.*) and legacy prod domains refused
  unconditionally — declaring them in `STAGING_HOST` does not help.
- Non-loopback targets must exactly equal the declared
  `STAGING_HOST`, carry a `staging` label segment, and use https.
  Loopback (`localhost`, `127.0.0.0/8`, `[::1]`) needs no declaration.
- No `ALLOW_*` override exists; setting a known one is an error.
- Strict host parsing refuses userinfo (`staging@shaary.net`),
  percent-encoding, trailing dots, underscores and numeric-IP
  spellings — the old substring check accepted the userinfo trick
  and any `staging.*` third-party host; both are now refused.
- Signed media PUTs go only to the target host or the declared
  `STAGING_MEDIA_HOST`; an undeclared host is a counted skip
  (`shaary_media_put_skipped_undeclared_host`), a production media
  host aborts the run.

Seed data: mixed/stress/soak require `SEED_FILE` (copy
`seed.example.json` to `seed.local.json`, git-ignored; staging
tokens only, never commit). Missing seed aborts in init naming the
exact fields — no silently degraded run. Detail ids are discovered
from browse in `setup()` when not pinned; an empty staging counts
`shaary_detail_fallback_no_seeded_ids` instead of faking detail load.

Honest limits baked into the model: register is rate-limited per
IP (10/hour) and password auth may be OTP-gated, so auth measures
latency + no-5xx with 409/422/429 counted (`shaary_throttled`), not
raw success; call-start 409 (peer busy) is a real signaling
outcome. Publish/media delete what they create in the same
iteration so staging is not polluted.
