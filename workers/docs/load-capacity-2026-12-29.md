# Shaary load capacity — local measurement + next layer (2026-12-29)

Production was NOT load-tested. Everything below is loopback
measurement of the real cache-key code plus a queue model of D1, or
arithmetic with stated assumptions. Staging k6 with seeded listings
remains the only accepted pre-ads proof.

## Measured locally (loopback, 4-core box, client+server same host)

Harness: in-memory cache keyed by the real `normalizeCacheKey` from
main, origin miss = single-thread FIFO queue, 6ms service
(3 queries x 2ms, the 2026-12-28 audit assumption), 24-listing JSON.

| Scenario | Result |
|---|---|
| `normalizeCacheKey`+`cacheTagsFor` CPU | ~146k ops/sec/core (~7us/req — not a bottleneck; free-plan 10ms CPU is spent in handlers/D1, not keying) |
| 1,000 concurrent, paced 1 req/s/VU (20x the 1-req/20s user model = 1,000 rps offered), warm cache | 901 rps completed, 0 errors, 100% HIT, 0 origin renders; p50 4ms (p95 inflated by loopback client/server sharing one box — not a prod latency claim) |
| Closed-loop 200 VU, NO cache | 167 rps ceiling, p50 ~1,200ms — exactly the single-thread D1 queue saturating (1/6ms); queueing, not errors, is the failure shape |
| Closed-loop 200 VU, warm cache | 4,793 rps, p95 60ms, 0 origin renders (local harness ceiling, not Cloudflare's) |
| Cold stampede: 1,000 simultaneous same-URL | 1 origin render; 199 coalesced + 800 cache HITs |

Takeaway: with the CDN/Cache-API layers warm, D1 sees only misses.
Capacity is therefore set by (a) the Workers request cap and
(b) cache hit ratio vs the D1 primary ceiling — not by Worker CPU.

## Model (assumptions stated; 1 req/20s per concurrent user)

D1 primary sustainable ~100 rps (60% of the 167 rps theoretical
ceiling; p95 queue wait explodes past ~85% utilization).

| Concurrent | Offered rps | Hit ratio needed to keep D1 <=100 rps | Free 100k/day cap lasts |
|---|---|---|---|
| 1,000 | 50 | 0% (fits even uncached) | ~33 min at peak |
| 10,000 | 500 | >=80% | ~3.3 min |
| 50,000 | 2,500 | >=96% | <1 min |
| 100,000 | 5,000 | >=98% | seconds |
| 1,000,000 | 50,000 | >=99.8% — unrealistic for search/filter diversity; needs per-country D1 split + replicas + precomputed feeds | seconds |

Cache HITs still count as Workers requests, so the Free daily cap
binds first at every tier: Workers Paid before ads is unchanged.
On Paid, 10k concurrent is realistic with the current cache layers
(>=80% hit on browse/taxonomy is achievable; search long-tail is the
risk), 50k needs replicas + precomputed home/category feeds, and
100k+ sustained needs the per-country D1 split already scaffolded
in wrangler.toml (`DB_<CC>`).

## This slice: D1 read-replica sessions (layer 4)

`src/read-replica.mjs`: anonymous cacheable public GETs (the exact
shared-cache gate) read through `withSession('first-unconstrained')`
so misses spread across D1 read replicas instead of queueing on the
single primary. Auth/admin/personalized/mutations never leave the
primary. OFF unless `D1_READ_REPLICA=on`; fails open to the primary
when sessions are unavailable. See d1-read-replica-2026-12-29.md for
the owner enable steps. Replica lag is bounded by the existing 60s
listings cache TTL freshness contract.

## Still owed before ads (unchanged)

1. Workers Paid (owner, deferred until deployment verified).
2. Staging k6 at twice expected peak with >=100k seeded listings:
   `workers/loadtest/k6-staging-tiers.js` (tiers + cache-hit metric)
   and `k6-twice-peak.js`. Report p95, error rate, hit ratio, and
   D1 rows read — not just VU count.
3. Precomputed home/category feeds (KV/R2) if staging hit ratio
   misses the tier target; per-country D1 split at ~50k sustained.
