# D1 read-replica sessions — owner enable steps (2026-12-29)

Code ships inert: `D1_READ_REPLICA = "off"` in wrangler.toml. Two
owner steps turn it on, in this order. Do not flip the var first
without step 1 — sessions would still work but every query would
land on the primary, giving a false sense of coverage.

## Step 1 — enable read replication on the D1 database

Dashboard: Cloudflare -> Workers & Pages -> D1 -> `shaary` ->
Settings -> Enable Read Replication.
Or REST (token with D1 Edit on the account):

    PUT /accounts/{account_id}/d1/database/{database_id}
    {"read_replication": {"mode": "auto"}}

Replicas are created per region; no extra storage/compute charge
(billing stays rows read/written). Writes still go to the primary.

## Step 2 — flip the var and redeploy

Set `D1_READ_REPLICA = "on"` in workers/wrangler.toml (or as a plain
Worker variable in the dashboard) and deploy the Worker with the
`[cache]` block carried, as in docs/cdn-cache-2026-12-28.md.

## What changes / what does not

- Anonymous explicit-country public GETs (listings, detail, search,
  discovery, taxonomy): cache misses read from the nearest replica
  via `withSession('first-unconstrained')`.
- Auth, admin, coins/wallet, chat, notifications, saved search,
  anything credentialed, and every mutation: primary, unchanged.
- Freshness: replicas lag the primary briefly (async). Public browse
  already tolerates the 60s listings cache TTL; a publish purge
  followed instantly by a lagging-replica miss can re-cache a stale
  list for up to that TTL. That is the accepted trade for spreading
  miss load off the single-threaded primary.
- Rollback: set the var back to "off" and redeploy; no data change.

## Verify after enabling

1. Public browse still 200s and cache HITs as before
   (`cf-cache-status` / `x-cache` on an explicit-country URL).
2. Publish a listing, confirm it appears in its country list within
   the 60s TTL worst case (usually immediately via purge).
3. In staging k6 (loadtest/k6-staging-tiers.js), miss latency p95
   should drop vs primary-only at the same tier; if it does not,
   replicas may not be serving yet — check again later before
   counting replica capacity in any ads decision.
