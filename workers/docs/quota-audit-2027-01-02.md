# Cloudflare quota audit — 2027-01-02 (post-#756)

Measured from Cloudflare GraphQL analytics (account-wide; production
+ staging share every free-tier allowance). Free plan: Workers
100,000 requests/day, D1 5,000,000 rows read/day + 100,000 rows
written/day, KV 100,000 reads + 1,000 writes/day, R2 10 GB +
1M Class A / 10M Class B ops/month, Queues 10,000 ops/day.

## Measured consumption

| Day (UTC) | Workers req (prod+staging) | Pages Fn | D1 rows read (prod+staging) | D1 rows written |
|---|---|---|---|---|
| 2026-12-30 | 2,286 | 2,273 | 413,686 | 5,453 |
| 2026-12-31 | 14,585 | 4,082 | 2,842,548 | 205,346 |
| 2027-01-01 | 42,670 | 5,746 | 7,698,199 (over 5M) | 549 |
| 2027-01-02 to ~04:15 | 3,671 | 337 | 2,097,382 | 146,389 |

2027-01-02 writes and the 00:00 UTC read spike (prod 1,112,944 +
staging 778,549 rows in one hour) are the D1 reset/migration
re-apply, not user traffic. Staging has no cron schedules
(verified via API: `shaary-api-staging` schedules = []); its
consumption is audit/verification traffic against the same
account allowances.

## Root causes on 2027-01-01 (7.70M rows read)

1. `taxonomy_options` categories scan: 217 renders = 4,618,091
   rows prod + 54 renders = 1,176,053 staging (pre-index shape,
   ~21k rows/render). Index 0082 + summary view + semi-static
   cache already merged; residual ~4,494 rows/render across
   country/lang variants is now isolate-cached per country (6h).
2. Audit table dumps (`SELECT * FROM taxonomy_options/locations
   LIMIT ? OFFSET ?`): ~1.05M rows. **Law: never dump tables for
   audit; use analytics + targeted indexed probes.**
3. `sqlite_master` health probe: 139 calls = 158,599 rows
   (~1,155/call). Now isolate-cached (positive 1h, negative 60s);
   admin overview/metrics schema counts share the cache.
4. Search synonyms full-table load ~930 rows, 5-min cache -> 30-min.

## Other surfaces (measured, healthy)

- KV: reads 2,576/day peak (2027-01-01), writes 27/day — far
  under 100k/1k. Semi-static KV writes are budget-capped in code.
- R2: single-digit ops/day (media mostly CDN-served).
- Queues: backlog avg 2-3 messages; wake-ups only.
- Durable Objects: no invocations recorded in window (chat/
  auction sockets idle at zero real users).
- Cron: prod only, minute tick = ~5 indexed probes
  (auctions/calls sweeps measured 1 row/query, per country).
- Mobile auction 4s poll (900 req/h/viewer) now rides the
  AuctionDO socket like web; poll is socket-down fallback only.

## Honest capacity statement

At zero real listings/users, consumption is audit + crawler +
cron traffic, and it alone can exhaust the D1 read allowance if
table dumps or uncached taxonomy renders return. With the caches
above, steady-state browse is edge/semi-static served; the
binding free-tier limit at real traffic remains Workers
100k requests/day account-wide (Pages Functions + API + staging
combined), then D1 rows read. Thousands of concurrent users
still require Workers Paid; nothing here changes that.
