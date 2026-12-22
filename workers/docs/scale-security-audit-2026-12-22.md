# Scale/security foundations audit — 2026-12-22 (origin/main b61b2ad)

Scope: indexes per country, cache, queue/backpressure, rate limits, DO
sharding, D1 partition-per-country readiness, disposable local load
numbers, honest free-tier caps. Fixes staged with this doc; nothing
here is live until merged + deployed by the owner.

## Verdict per area (before -> fix)

1. **Indexes per country: STRONG, 2 gaps fixed.** 141 tables, 429
   indexes before (243 explicit CREATE INDEX in migrations, 61 with
   country in the definition). Seeded probe (7 countries x 1,000 users
   / 3,000 listings = 7,000 users, 21,000 listings, 20.9 MB SQLite):
   browse/category/city+category/seller/expiry/referral/session/chat
   sync all SEARCH on country-leading indexes, p50 0.027-0.043 ms
   local. Two temp-B-tree sorts fixed by migration 0023:
   broadcast audience cursor (p50 0.115 -> 0.063 ms) and notification
   inbox (temp B-tree -> covering index). Digest fresh-count is the
   slowest hot query (p50 ~0.51 ms, counts a day of listings); cache
   or pre-aggregate per country if digest audience grows.
2. **Cache: headers existed, edge cache did not.** Public responses
   already carried `public, max-age=60, stale-while-revalidate=300`
   only when country is explicit in the URL, but nothing used
   `caches.default`, so every request still hit Worker + D1. Now:
   anonymous public GET/HEAD 200s are edge-cached (Authorization/
   Cookie/private/no-store/set-cookie never cached), plus in-isolate
   request coalescing for explicit-country URLs. Local probe: cold
   stampede 50 concurrent -> 1 DB query (was 50), warm 2,000 requests
   -> 0 DB queries.
3. **Queue/backpressure: durable job queue good, DO queue unbounded.**
   Broadcast/digest: D1 job table, atomic claim UPDATE, cursor paging,
   50 recipients/chunk, 5,000/job cap, dedupe keys — sound. Gaps fixed:
   ChatDO/AuctionDO in-memory mutex chain had no cap (now 100 pending,
   then fast 429 `room_busy`, client offline queue already retries
   429); WebSocket messages had no size cap (now 64 KiB).
   Open: cron cleanup loops up to 8 statements x 20 batches = 160 D1
   statements per DB per hourly invocation worst case, and a 50-
   recipient broadcast chunk is ~3+ D1 queries per recipient. Whether
   that breaks the free tier depends on which Cloudflare doc is right
   (D1 limits page: 50 queries/invocation free; Workers limits
   changelog: 50 external / 1,000 Cloudflare-service subrequests
   free). Verify on the real account before launch; if 50 binds,
   shrink chunk to ~10 and cleanup to 1 batch/statement/hour.
4. **Rate limits: per-feature only, no flood wall.** OTP, comments,
   reports, reveal, etc. had D1-count limits, but browse/search/write
   floods reached D1 unchecked. Now per-IP token buckets at the entry
   (read 600/min, write 120/min, auth+admin 60/min, env-tunable,
   `cf-connecting-ip` only, bounded 10k buckets, 429 + Retry-After).
   Honest scope: per-isolate, not global. A hard global limiter is an
   owner paid decision (Cloudflare rate-limiting rules / DO counter).
   Body-size wall added: JSON 256 KiB, other 1 MiB, multipart 26 MiB
   (audio), refused 413 before routing.
5. **DO sharding: correct shape.** One ChatDO per conversation, one
   AuctionDO per auction, names `<cc>:chat:<id>` / `<cc>:auction:<id>`,
   hibernating WebSockets with user-id tags, single-writer mutex,
   engine re-checks participation + country in D1. A viral auction is
   still one hot object by design (that is the correctness point);
   the queue cap above is its backpressure. Presence heartbeat writes
   D1 per socket upgrade — watch write budget at chat scale.
6. **D1 partition per country: routing ready, identity is the blocker.**
   `dbForCountry()` used at 124 sites; `env.DB` direct at 49 sites,
   most legitimate (global identity: OTP/sessions/phase1/MFA;
   claim-country fallback; cron iterating all DBs). One real bug
   fixed: guest referral-code lookup only searched the shared DB, so
   after a split every split-country invite would 404 — now probes
   distinct country bindings (<=7 indexed point lookups, deduped).
   Remaining split blockers (owner/gate work, not code tweaks):
   (a) `users`/`sessions` are global in the shared DB while country
   DBs JOIN `users` for seller data — a split needs user-row
   replication or a join-free seller snapshot per country DB;
   (b) referral codes carry no country prefix (probe above is the
   bridge; prefixing new codes with CC would make it 1 lookup);
   (c) cross-country admin counts must fan out per DB (phase5-admin
   already does for indexing outbox); (d) split runbook: copy, count,
   sample, cut over, rollback — thresholds in
   country-isolation-scale.md (~60% of caps).
7. **Security headers/CORS:** nosniff/CSP/X-Frame-Options/referrer
   already set. Added HSTS (https), Permissions-Policy, and CORS
   preflight now intersects requested headers with an allowlist
   instead of echoing arbitrary headers next to allow-credentials.

## Honest free-tier caps (checked 2026-12-22, Cloudflare docs)

Workers 100,000 requests/day, 10 ms CPU/request, 50 external
subrequests; D1 5M rows read/day, 100,000 rows written/day, 500 MB
per database, 5 GB total, 10 databases; Durable Objects 100,000
requests/day, 13,000 GB-s/day; R2 10 GB-month. Consequence: mass
browsing only survives via edge cache/R2 snapshots (now wired for
public GETs); dynamic writes/chat/bids are capped by 100k
requests/day + 100k D1 writes/day account-wide. That is a launch
tier, not millions concurrent. Paid step + per-country splits +
measured load proof remain the path (country-isolation-scale.md).

## Local load numbers (disposable, this VM, NOT edge capacity)

SQLite probe above; HTTP probe through the real router with fake D1:
warm cached public GET ~2,153 req/s, 0 DB queries/2,000 requests;
authed GET ~727-2,517 req/s with 1 DB query/request; write flood
300 requests from one IP -> 120 passed, 180 x 429; health ~3,333
req/s. p95s (45-105 ms) reflect 1.5 shared CPU + Node, not Workers.
Reproduce: loadtest_sqlite.py / loadtest_http.mjs in the audit folder.
