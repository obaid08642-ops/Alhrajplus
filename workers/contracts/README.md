# Contracts — Phase 0 (Cloudflare migration)

Local staging only; nothing here is deployed or raised as a PR.

| File | What it is |
|---|---|
| `routes.json` | Machine-readable route→phase map for all 583 backend routes. Each entry: `method`, `path`, `phase` (corrected final phase), `plan_phase` (phase in the migration-plan appendix), and `correction_reason_ar` only where the Phase 0 review moved the route. |
| `response-contracts.md` | Old-backend (FastAPI) response envelope / error shapes, documented from source, for later old-vs-new contract tests. |
| `../docs/route-phase-map.md` | The manual review: method, per-group findings, every correction with reason, final counts, sequencing risks. |
| `../scripts/check-route-map.mjs` | Validator for `routes.json`. |

## Conventions

- `method: "API_ROUTE"` = a FastAPI `api_route` registered for GET+HEAD
  (32 routes, as counted in the plan). Contract tests must probe both
  GET and HEAD for these.
- `method: "WEBSOCKET"` = the 2 websocket routes (chat, auctions).
- Paths are verbatim from the plan appendix, including `{param}` and
  `{word:path}` placeholders. No route was renamed, added, or dropped:
  583 in, 583 out, zero duplicates, zero unmapped.
- Phases are the plan's phases 1–7 (auth/account, listings/search,
  media R2, chat/auctions/calls/deals, coins/trust/admin,
  notifications, SEO/snapshots/cache). Phase 0 and phases 8–9 own no
  routes.

## Validate

```sh
node scripts/check-route-map.mjs            # from workers/
node scripts/check-route-map.mjs contracts/routes.json
```

Exits non-zero and lists every violation if the count is not 583, a
`method + path` pair repeats, a phase is outside 1–7, or any phase
1–7 is empty.

## How later phases must use this

1. A phase's route list = entries with that `phase`. Its exit gate
   needs a contract test per route against the shapes in
   `response-contracts.md` (status, envelope keys, error `detail`).
2. Moving a route between phases = edit `routes.json` (keep
   `plan_phase`, set `correction_reason_ar`), update
   `../docs/route-phase-map.md`, rerun the checker. No silent moves.
