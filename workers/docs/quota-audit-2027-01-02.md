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

## Second pass — full-surface audit (post-#757, same day)

Code-only audit of all of `workers/` (99 src files, 1,828
`prepare(` sites, 190 tables / 380 indexes / 325 triggers from
migrations 0001-0084 built locally; no live D1 touched). Waste
found and fixed locally; migration 0085 is a file only, not
applied anywhere.

### Read waste removed

- Hourly boost-marker clear full-scanned `listings` twice
  (cleanupDb + phase5 cron, OR predicate). Now a UNION of three
  partial-index probes (0085 adds showcase/boosted partials).
- Hourly retention cleanup full-scanned `otp_challenges`,
  `sessions`, `auth_tokens`, `telegram_login_nonces` (the other
  25 statements already ranged an index). 0085 adds the probes;
  `sessions` was the expensive one (grows with every login).
- Chat push lookup ranged (country, kind) and LIKE-filtered per
  chat message; now a `dedupe_key` UNIQUE-index range probe.
- Seller-demand sweep re-read up to 20,000 events hourly
  (480k rows/day ceiling); monitoring snapshot re-counted every
  country's users/listings hourly (4 listing scans/country);
  SEO snapshots re-read 200 cards/country hourly. PR #759 (merged
  before this branch was composed) already moved all three to its
  daily cron tier, which is stricter than this audit's six-hourly
  gate, so the daily tier is what ships; country counts are
  one conditional aggregate; a duplicate-hour snapshot probes
  its bucket instead of recounting.
- Digest chunk re-scanned all fresh listings per recipient
  (users x fresh); now one total + batched own/saved counts.
- `isMuted` ran up to 13 point queries per notification (now
  1); cap check ran day+week counts (now 1 aggregate); push
  re-read prefs its caller already had; badge count capped at
  999 rows; double-authenticate handlers memoize per request;
  recent-view/search-history prunes scan only on a new row.

### Write waste removed

- SEO snapshots R2-PUT + D1-upserted 200/country hourly even
  when byte-identical (1,400 Class A + 1,400 D1 writes/hour at
  full catalogue). Etag-gated: unchanged bodies write nothing.
- `listings_fts_kw` (0034) was write-only: zero readers in src,
  an FTS5 write per listing insert/search_blob update. 0085
  drops its triggers + table (search_blob column stays).
- Redundant indexes dropped in 0085, each justified in-file:
  `idx_messages_country`, `idx_notifications_kind_created`,
  `idx_listings_map_country_coords` (one billed row written per
  insert of messages/notifications/listings respectively).
- Inbox delivery row per notification was write-only (every
  reader filters transport channels); removed. Transport and
  skipped-cap/pref/mute ledger rows stay.
- Counter flush rewrote every listing touched in 24h hourly;
  now drift-only. Chat un-archive rewrote the other participant
  per message; now guarded. Presence heartbeats (25s vs 60s
  window) and auction-room presence throttle inside the window.
  ChatDO persisted room meta to DO storage on every op; now
  only when changed per instance.
- IndexNow bulk paths ran up to 1,000 sequential inserts +
  updates + demo probes; now batched, status-guarded, and
  category/city landing pings throttle to hourly (listing URL
  still immediate). Digest re-enqueue minted 7 queue wake-ups
  hourly for an already-done job; wake only when pending.
  Duplicate wake-ups in one queue batch drain once. Monitoring
  healthy probe reads KV at most every 5 minutes per isolate
  (was 1,440/day).

### Honest budget after this pass (model, not measurement)

Idle: minute tick ~17 indexed probes/min (rows read ~0), KV
healthy probe <=288/day, hourly sweeps are bounded probes,
daily-tier aggregates as above. At real traffic the binding
order is unchanged: Workers 100k requests/day account-wide
first (edge-cache hits still count; e.g. ~10k visitors x 10 API
calls), then D1 rows written 100k/day (a listing create pays
~50 index entries + FTS + price history; a chat message ~15-20
rows across message/conversation/participants/notification;
a notification ~8), then D1 rows read 5M/day. KV writes stay
budget-capped in code (200/isolate/day semi-static) but the cap
is per-isolate, so many isolates could still approach the
1,000/day account limit on taxonomy churn. Queues (10k ops/day)
and R2 Class A (1M/month, now media uploads + changed
snapshots only) bind later. Thousands of concurrent users
still require Workers Paid; nothing here changes that, and
staging/audit traffic shares every allowance above.
