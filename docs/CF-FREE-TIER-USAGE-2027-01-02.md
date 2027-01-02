# Cloudflare free-tier consumption audit — 2027-01-02

Base: merged/deployed PR #755 tree. Scope: config/infra/docs/tests only
(`wrangler.toml`, `frontend/functions`, `frontend/public/_headers` +
`_routes.json`, `vercel.json`, `tools/guards`). No `workers/src`,
`frontend/src` or `mobile/src` edits; items that need those are listed
as follow-ups, not silently done. Guard: `tools/check_cf_usage_budget.py`
(+ `tools/test_check_cf_usage_budget.py`).

## Denominators (free plan, account-wide)

| Pool | Cap | Notes |
|---|---|---|
| Workers + Pages Functions requests | 100,000/day | **One shared pool.** A www request that proxies to the API spends 2 (Pages + Worker). Cache HITs in front of the Worker still count as requests; excluded static assets on Pages do not run a Function. |
| Cron triggers | 5/account | Prod now uses 2/5. |
| Queues operations | 10,000/day | write+read+delete per message lifecycle. |
| KV reads / writes / deletes | 100,000 / 1,000 / 1,000 per day | Writes are the tight one. |
| D1 rows read / written | 5,000,000 / 100,000 per day | Owned by the D1 lanes; cron sweeps below spend here too. |
| R2 storage / Class A / Class B | 10 GB / 1M / 10M per month | Egress free; media served via media.shaary.net. |
| Durable Objects (SQLite) | requests + duration pools | Chat/auction rooms only; no idle cost when no socket is open. Verify current numbers in dashboard before quoting. |

Alert thresholds on live numbers: **warn 50%, act 70%, launch-blocking
85%** of any daily cap. Percentages below always carry denominators.

## Fixed daily floor (traffic-independent)

| Consumer | Before | After this slice | % of 100,000/day |
|---|---|---|---|
| Prod cron `* * * * *` (minute drain: missed calls, ended auctions, scheduled notifications, broadcast chunk, deferred pushes, monitoring alert) | 1,440/day | 1,440/day (unchanged — minute-granular product behavior, not config-reducible) | 1.44% |
| Prod cron `0 * * * *` (hourly time-sensitive set + Telegram webhook heal) | 24/day | 24/day | 0.024% |
| Prod cron `0 3 * * *` (daily 03:00 UTC) | 1/day | **kept, now required** — cadence tiers (backend slice): day-scale jobs (retention deletes, demand/price-drop digests, archive/purge, reminders, phase5 daily, digest force-fallback, snapshot regeneration) run ONLY on this tick and it does not repeat the hourly set; those jobs previously ran 25×/day. Removing it would stop them, not dedupe them | 0.001% |
| Staging cron | none declared (inheritance ambiguous) | explicit `[env.staging.triggers] crons = []` — staging can never silently add another 1,465/day | 0% |
| **Cron floor total** | **1,465/day** | **1,465/day** (1,440+24+1) | **1.465% of 100,000** |
| Monitoring-alert KV read (healthy-tick `get`) | ~1,465/day | hourly/daily ticks only (backend slice: healthy minute ticks spend no KV read) | ≪1.465% of 100,000 KV reads/day; puts only on alert/recovery |
| Health/uptime checks | owner-configured | see below | 1/min via www = 2,880/day (2.88%); 1/min via api = 1,440/day (1.44%); **1/5min via api = 288/day (0.29%)** |

## Per-request consumers (the real burn)

`_routes.json` is `include: ["/*"]` with an exclude list, so **every**
www request except excluded statics runs the Pages Function:

| Request class | Pages Function | Worker | Extra |
|---|---|---|---|
| Excluded static (`/static/*` hashed bundles, icons, fonts, boot/config/sw, voice-call, chat-bg, RTL plugin — 21 patterns after this slice) | 0 | 0 | CDN only; `/static/*` immutable 1y, root statics 1d+SWR, sw/boot/config no-cache but `?v=<hash>`-stamped at build |
| `/asset-manifest.json` | 1 → **0** (excluded in this slice; was the one build file still invoking) | 0 | `max-age=0, must-revalidate` header added |
| SPA shell (home, country home, login, any route, unknown → true 404) | 1 | 0 | Country home/deals add 1 SEO-settings fetch, edge-cached 300s (`cf.cacheTtl`) |
| `/api/*` via www (SPA same-origin) | 1 | 1 | **Double spend.** Mobile/direct `api.shaary.net` spends 1. Public anonymous explicit-country GETs may HIT Workers Cache (still counts as a request, saves D1/CPU) |
| SEO page sections (`listing/category/city/model/jobs/answer/market/guides/compare`, ±`/{cc}/`) | 1 | 1 | Snapshot merged into shell; listings-tier `s-maxage=60` |
| Crawler docs (`robots/sitemap(s)/llms(-full)/feed.xml/.atom`, ×7 countries + bare) | 1 | 1 unless edge HIT | robots/sitemaps taxonomy tier `s-maxage=3600`; bare llms/feed are IP-country-resolved → `private, max-age=60`, **never shared-cacheable** (country isolation) |
| `/.well-known/*`, `/auth.md`, `/openapi.json`, `/docs/*`, `/agent/*`, IndexNow key `.txt` | 1 | 1 unless edge HIT | public `s-maxage=3600` in Worker |
| Seller/company/store deep link | 1 | 1 existence check → **edge-cached 300s/60s in this slice** | was 1 Worker + D1 read per crawler/share hit |
| Scanner paths (`/wp-admin/*`, `/.env*`, `/.git/*`, `*.php`, …) | 1 (cheap 404 now, no shell fetch/rewrite) | 0 | labelled `public, max-age=3600` so a zone cache rule can absorb repeats before the Function |
| `/health` via www | 1 | 1 | monitor `api.shaary.net/health` instead (1), every 5 min |

Session model: one page view with A same-origin API calls spends
`1 + 2A` of the 100,000/day pool. A=5 → 11/view (~8,960 views/day
after the 1,465 cron floor); A=10 → 21/view (~4,690/day); A=20 →
41/view (~2,400/day). This — not cron — is the binding constraint,
consistent with the capacity model in memory (~960 registered
sessions/day). Config cannot fix the double spend; only serving the
SPA's API calls direct to `api.shaary.net` (frontend config, out of
this slice's scope) or Workers Paid changes it. **Do not** cache HTML
shells to save invocations: a cached shell pins old hashed-bundle
refs across deploys.

Live spot-check 2027-01-02 (8 HEAD requests, no heavy endpoints):
`/` 200 DYNAMIC `public, max-age=0, must-revalidate`;
`/robots.txt` HIT (Age 3236) `s-maxage=3600`;
`/sitemap.xml` DYNAMIC despite `s-maxage=3600` (XML not cache-eligible
by default → this slice adds `cf.cacheEverything` for proven-public
docs only); `/llms.txt` DYNAMIC `private, max-age=60` (correct,
country-resolved); `/asset-manifest.json` 200 via Function (fixed
above); `/index.html` 301 → `/`; `api…/health` and `www…/api/health`
both 200 `no-store` (the www one spends 2).

## Queues / KV / R2 / DO bindings

- Queues: prod `shaary-jobs` + DLQ, staging `shaary-jobs-staging` +
  DLQ. Wake-up signals only (`{kind, country}`); durable work in D1,
  cron is fallback drain. `max_batch_size=10`, `max_batch_timeout=5`,
  `max_concurrency=7` (one drain chain per country; unset would
  autoscale ~250 against single-threaded D1). **`max_retries` 5 → 3**
  in this slice (both envs): poison/failing messages reach the DLQ
  after 30s/60s/120s backoff instead of also burning 240s/480s
  retries — 2 fewer consumer invocations + queue ops per failure, no
  work lost. Broadcast chain re-enqueues per 50-recipient chunk, so a
  5,000-recipient job is ~100 messages ≈ 300 queue ops (3% of
  10,000/day) plus ~100 consumer invocations batched ≤10.
- KV `CACHE` (prod + staging namespaces): semi-static shared cache
  (writes self-capped 200/isolate/day in code vs 1,000/day account
  cap — many isolates could still exceed it; memory/edge carry
  serving after) + monitoring-alert dedupe (above). No KV list/delete
  hot paths.
- R2 `MEDIA` (prod `shaary-media`, staging `shaary-media-staging`):
  presigned direct upload (Class A per upload), public reads via
  media.shaary.net (Class B, CDN-cached), Phase 7 browse snapshots
  `put` hourly (≤200/country) with `max-age=300, SWR=3600`. Staging
  bucket/queue/KV/D1 duplication is storage-only cost while idle —
  no requests until used; the risk was cron, now explicitly zero.
- DO `CHAT_DO` + `AUCTION_DO` (SQLite classes, prod + staging):
  one instance per conversation/auction; cost only while sockets/
  alarms are active. No config change.
- `[cache] enabled = true` (Workers Cache) and `workers_dev = false`
  on prod already correct; staging `workers_dev = true` (no custom
  domain) — staging URL is public, keep secrets staging-only as
  documented. Observability on (log volume, not requests).

## What this slice changed

1. `frontend/public/_routes.json` — exclude `/asset-manifest.json`
   (21 patterns; every public/build root file now excluded except
   `index.html`, which must run the middleware). Pretty-printed.
2. `frontend/public/_headers` + `vercel.json` (parity) —
   `/asset-manifest.json` revalidate, `/fonts/*` 1d+SWR.
3. `workers/wrangler.toml` — daily 03:00 cron kept (required by
   the backend cadence tiers; floor 1,465/day = 1.465% of
   100,000), staging `crons = []` explicit, queue
   `max_retries` 5→3 ×2 envs.
4. `frontend/functions/_middleware.js` — profile-existence verdict
   edge-cached (300s exists / 60s definitive-404, never 5xx);
   scanner paths cheap public-cacheable 404; `cf.cacheEverything`
   only for proven-public, country-in-path-or-independent docs and
   never credentialed (llms/feed/api/page-sections excluded).
5. `tools/check_cf_usage_budget.py` + tests — pins cron floor
   1,465/day (1.465% of 100,000), staging zero cron, retries ≤3,
   concurrency/DLQ set, no unexcluded public file, cache headers,
   `workers_dev=false`. Run in the same gate as other `tools/check_*`.

## Owner-only Cloudflare dashboard steps (code cannot do these)

Do these in order; each is independent and reversible.

1. **Usage alerts** — Dashboard → Workers & Pages → (account) →
   Metrics / Notifications: add usage notifications at 50% / 70% /
   85% of Workers requests (50k/70k/85k of 100,000/day), KV writes
   (500/700/850 of 1,000/day), Queues operations, D1 rows read.
   Also Queues → `shaary-jobs-dlq` → alert on depth > 0.
2. **Fix the static-assets cache rule** — Dashboard → shaary.net →
   Caching → Cache Rules → "Cache static assets edge 30d": it
   overrides origin `no-cache` for js/css/png/ico/svg/woff, which is
   why `sw.js`/og-image needed `?v=` stamping. Add a higher-priority
   rule: URI path in {`/sw.js`, `/boot.js`, `/config.js`,
   `/posthog-loader.js`, `/voice-call.js`, `/voice-call.css`,
   `/manifest.webmanifest`, `/asset-manifest.json`} → Bypass cache
   (or Edge TTL = respect origin). Keep the 30d rule for
   `/static/*` + images only. Stamping stays as belt-and-braces.
3. **Scanner/absorb rule (optional, after #2)** — Cache Rules: URI
   path contains `wp-` or ends `.php`/`.env` → Eligible for cache,
   Edge TTL 1 hour. Repeat scans then never reach the Function.
   Do **not** add a cache-everything rule for HTML or `/api/*`:
   shells must revalidate per deploy and API responses mix
   private/public by credentials.
4. **WAF/rate-limit (free plan: 5 custom rules)** — Security → WAF →
   Custom rules: (a) block `/.env*`, `/.git/*`, `/wp-*`, `*.php`
   (Managed Challenge is safer than Block if unsure); (b) rate-limit
   `/api/auth/*` per IP. Verify `api.shaary.net` is covered (it is a
   zone custom domain; `workers.dev` is already disabled on prod).
5. **Uptime monitor target** — point any external monitor at
   `https://api.shaary.net/health` every 5 minutes (288/day = 0.29%
   of cap), never `www…/api/health` every minute (2,880/day = 2.88%).
6. **After deploying this slice, verify** (2 requests each):
   `/sitemap.xml` twice → second should be `cf-cache-status: HIT`;
   `/asset-manifest.json` → no Function (Pages metrics / response
   still 200 JSON); Workers → shaary-api → Triggers shows exactly
   2 crons; shaary-api-staging → Triggers shows none; Queues →
   shaary-jobs consumer max retries = 3.

## Follow-ups needing src edits (not this slice)

- SPA API base same-origin → direct `api.shaary.net` would halve
  per-API-call spend (2 → 1) but changes CORS/cookie topology;
  needs its own reviewed slice + device proof.
- Bare `/llms.txt` + `/feed.*` country-resolved `private` — a
  country-independent bare variant (or canonical redirect to
  `/{cc}/…`) would make them shared-cacheable; Worker change.
- Semi-static KV write cap is per-isolate (200/day) vs 1,000/day
  account cap; a global budget needs a shared counter design.
- Minute cron → queue-only drain for broadcast/indexnow already
  exists; missed-call/auction latency is the blocker to `*/5`
  (would save 1,152/day = 1.15% of cap) — product decision.
