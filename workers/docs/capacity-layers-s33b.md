# S33b capacity layers — review, measured fix, activation thresholds

Phase 8 / S33 part B, from `d7bf365f`. Local measurement only
(loopback SQLite with every real migration; no external load, no
production or staging traffic). Companion: `load-capacity-2026-12-29.md`
(model + cache layers), `cdn-cache-2026-12-28.md`,
`d1-read-replica-2026-12-29.md`, `country-isolation-scale.md`.

## Measured bottleneck (fixed): browse ordering + impression writes

Browse/search is the hot public read. Two costs sat on every cache
miss and every signed-in (private, uncacheable) browse:

1. **Full-country scan + sort.** Ordering by the live-boost CASE
   first defeats every browse index: `EXPLAIN QUERY PLAN` at 20,000
   active EG listings showed `SEARCH ... idx_listings_sitemap` +
   `USE TEMP B-TREE FOR ORDER BY` over all active rows.
   Local timing, 20 runs of the exact ordering shape, 4 live-boosted
   rows among 20k: **889.4ms before (44.5ms/run)**. The same query
   without the boost key: 6.8ms/20 runs — the CASE was the cost.
2. **Sequential impression writes.** A default 24-row page issued
   24 individually awaited `INSERT OR IGNORE INTO
   listing_impressions` round trips on the single-threaded D1
   primary before responding (instrumented shim: 26 prepare /
   24 run / 2 all / 0 batch per browse; 60-row page = 60 writes).

Fix (`src/listings-routes.ts`, test `test/s33b-capacity-layers.test.mjs`):

- Non-FTS browse merges two bounded branches — live-boosted rows
  via `idx_listings_boosted`, the rest in index order — each limited
  to the page window (page + legacy offset), outer sort over at
  most two windows. Ordering tuple, cursor predicate and filters
  are unchanged; measured ids identical before/after, cursor page
  included. **15.6ms/20 runs (0.78ms/run), ~57x**; cursor page
  797ms -> 18.8ms/20 runs. FTS relevance keeps the single query
  (BM25 first key, match set bounds the sort). The union duplicates
  binds, so it applies only while the composed statement stays
  within D1's documented 100 bound parameters; wider shapes keep
  the original query rather than failing. (Migration 0031's
  binary `boost_rank` index cannot serve this ordering: current
  ranking is earned-boost strength 1..10 gated on `boost_kind`,
  not the legacy boosted/not bit, and expiry must end priority
  immediately, not at the next cron sweep.)
- Impressions go in **one `db.batch()`** (Cloudflare D1 docs: one
  request, one transaction, per-request overhead paid once):
  instrumented browse after fix = 1 batch of 24 statements, same
  24 deduped rows, local wall 219.9ms -> 80.9ms on this box
  (indicative only; the round-trip count 24 -> 1 is the claim).
  Sequential loop remains only for a binding without `batch()`.

Honest scope: local SQLite timings are not D1 timings. What
transfers is the plan shape (scan+sort of the whole country vs
index-ordered window) and the statement count, both of which scale
with market size on a single-threaded primary.

## Layer review (state at d7bf365f + this slice)

- **CDN / Workers Cache / Cache API.** `[cache] enabled` in
  wrangler.toml (deploy must carry it — verify `cf-cache-status`
  after deploy, owner step in cdn-cache doc); router defaults
  unmarked responses to `no-store`, downgrades credentialed
  requests, tags + purges on mutation; TTL tiers listings 60s /
  taxonomy s-maxage 3600 / meta 300, all with SWR + stale-if-error.
  In-Worker coalescing caps at 1,000 in-flight distinct keys per
  isolate (`MAX_INFLIGHT`), shared body <= 2MiB. Cache HITs still
  count as Workers requests: the Free 100k/day cap binds before
  D1 at every modelled tier (load-capacity doc) — Workers Paid
  before ads is unchanged and owner-blocked.
- **KV.** Bound as `CACHE` but used only for monitoring-alert
  dedupe. That is correct use: KV is eventually consistent (up to
  ~60s cross-location) with a documented 1 write/sec per key, so
  it must never carry counters, rate limits or session truth.
  No change; do not "use KV more" without a read-heavy,
  staleness-tolerant key set (e.g. precomputed taxonomy/feed
  snapshots, threshold below).
- **Queue / backpressure.** Wake-up-only messages `{kind,country}`,
  durable work in D1, cron fallback, DLQ after 5 retries,
  batch 10 / timeout 5s, consumer drains sequentially within a
  batch (broadcast chunk = 50 recipients, IndexNow <= 100 rows).
  Gap fixed here: unset `max_concurrency` autoscales to the
  documented 250 concurrent consumer invocations, all draining
  against one single-threaded D1 primary. Now capped at **7**
  (one drain chain per supported country; kinds are only
  broadcast/indexnow) in prod + staging wrangler config. Raise
  only with staging proof that provider latency, not D1, bounds
  drain throughput. Known fairness gap, not fixed here:
  `processBroadcastJobs` does not filter due jobs by the wake-up
  country on the shared DB, so one country's wake can drain
  another's chunk (harmless for correctness, weak for fairness
  accounting at split time).
- **Rate limit.** Per-isolate token buckets (read 600 / write 120 /
  auth 60 per IP per minute, env-tunable) + per-surface abuse caps
  (AI 30, media-upload 60, analytics 30, ...). Honest scope in
  code: per-isolate, not a global quota; CGNAT sharing is why the
  read cap is generous. Global layer remains owner-side Cloudflare
  WAF rate-limiting rules at cutover — not code, not done here.
- **D1 indexes/queries.** 381 indexes across migrations; browse
  shape is country-first with partial active indexes per
  category/city/region/district/seller/price. Write amplification
  is real (seeding 20k listings locally is dominated by index +
  FTS trigger maintenance) but no index was dropped here: without
  live query statistics, dropping is guessing. Revisit with D1
  query insights after real traffic; exact-duplicate candidates
  exist (e.g. trending vs recommended key shapes).
- **DO chat/calls.** One SQLite-backed DO per conversation and per
  auction (`<cc>:chat:<id>`, `<cc>:auction:<id>`), WebSocket
  hibernation with user-id tags, `MAX_SOCKETS` 1,024 per room
  (documented platform cap 32,768; documented soft throughput
  ~1,000 req/s per object), frame cap 128KiB, events cap 128.
  A single hot auction room is the ceiling, not the fleet:
  shard/fan-out only if one room sustains >~500 msg/s or
  >~2,000 concurrent sockets in staging proof — neither is
  evidenced today. Call signaling state lives in D1 with 1h/24h
  retention sweeps, not in the DO.
- **R2 media.** Bytes never transit the Worker: presigned direct
  PUT (900s, bound to one country-scoped key/type/length), public
  reads via `media.shaary.net` custom domain (Cloudflare cache in
  front of R2 per platform docs). Gap, not fixed here: presigned
  PUT does not bind a `Cache-Control` object header, so edge/
  browser TTL is whatever the zone defaults do — unverified
  without a live header check. Binding a long immutable TTL is
  NOT safe to guess: chat/avatar/story objects share the public
  base, and deletion/revocation must not wait out a year-long
  cache. Owner decision + live `cf-cache-status`/`cache-control`
  verification first; if adopted, scope it to listing media only
  with a deletion-purge path.

## Replica / sharding thresholds (no activation without proof)

- **D1 read replicas** (code ready, `D1_READ_REPLICA=off`): enable
  when staging k6 at twice expected peak shows cache-miss reads
  queueing on the primary — operationally, sustained primary
  utilization above ~60% of the modelled ~100 rps sustainable
  ceiling, or miss p95 dominated by D1 queue wait while hit ratio
  already meets the tier target in load-capacity doc. Owner steps
  in `d1-read-replica-2026-12-29.md` (enable replication first,
  then flip the var). Replicas do not help writes or signed-in
  reads; impressions/analytics writes stay primary-bound.
- **Per-country D1 split** (`DB_<CC>` scaffold exists): activate
  for a country at ~60% of the D1 storage cap (500MB Free /
  10GB Paid) or ~60% of daily row read/write caps, or sustained
  ~50k concurrent users in that country with hit ratio at target
  and replicas already on — whichever first, behind its own
  copy/count/sample/cutover/rollback gate. No country is
  evidenced near any of these today; splitting now would be
  guessing.
- **Precomputed feeds (KV/R2 snapshots):** only if staging hit
  ratio misses the tier target (>=80% at 10k concurrent,
  >=96% at 50k in the existing model) after the browse fix.
- **Queue concurrency / batch size:** raise `max_concurrency`
  above 7 or `max_batch_size` above 10 only when DLQ/backlog age
  grows while D1 primary utilization stays low in staging —
  i.e. provider-bound, not D1-bound.

## Blocked / not proven here

1. Workers Paid (request cap) and staging twice-peak k6 with
   seeded listings — owner + paid decision; the only accepted
   pre-ads capacity proof. Nothing here is that proof.
2. Live deploy verification: `[cache]` carried, `cf-cache-status`
   HIT on public browse, media-domain cache headers, queue
   `max_concurrency` applied. No deploy was done in this slice.
3. D1 read replication enablement (owner dashboard step) — code
   inert until then, by design.
4. Global WAF rate-limiting rules (owner-side) and DLQ-depth
   alerting (dashboard; no code path can see the DLQ).
