# Contracts — Phase 0 (Cloudflare migration)

> **HISTORICAL (S24/U-114, 2026-12-30):** these contracts snapshot the retired Python backend (2026-12-24). Current truth is the Workers route/table index at `docs/backend-truth/route-table-index.json`. Do not read counts below as current.


Local staging only; nothing here is deployed or raised as a PR.

> **Gate-fix (2026-12-21, see `../docs/phase0-gate-review-2026-12-21.md`):**
> the original 583 routes were server.py only (minus HEAD). All 14
> `locations.py` routes, all 9 `kyc_verification.py` routes, and the 3
> explicit HEAD handlers are now included: **609 total = 606 non-HEAD + 3
> HEAD**, AST-extracted from the backend and diffed by the checker against
> `backend-routes.json` on every run.

| File | What it is |
|---|---|
| `routes.json` | Machine-readable route→phase map for all 609 backend routes (606 non-HEAD + 3 explicit HEAD). Each entry: `method`, `path`, `phase` (corrected final phase), `plan_phase` (phase in the migration-plan appendix, absent for the 26 gate-fix additions that were never in the appendix), and `correction_reason_ar` where the Phase 0 review moved/added the route. |
| `backend-routes.json` | AST-extracted backend route list (server.py 586 + locations.py 14 + kyc_verification.py 9 = 609) with source file:line and handler. The drift denominator: regenerate on any backend route change. |
| `response-contracts.md` | Old-backend (FastAPI) response envelope / error shapes, documented from source, for later old-vs-new contract tests. |
| `../docs/route-phase-map.md` | The manual review: method, per-group findings, every correction with reason, final counts, sequencing risks. |
| `../scripts/check-route-map.mjs` | Validator for `routes.json`. |

## Conventions

- `method: "API_ROUTE"` = a FastAPI `api_route` registered for GET+HEAD
  (32 routes, as counted in the plan). Contract tests must probe both
  GET and HEAD for these.
- `method: "WEBSOCKET"` = the 2 websocket routes (chat, auctions).
- Paths are verbatim from the backend decorators (router prefixes applied),
  including `{param}` and `{word:path}` placeholders. 609 in the backend,
  609 mapped, zero duplicates, zero unmapped — enforced by exact set diff
  against `backend-routes.json`, not by a hardcoded count.
- `method: "HEAD"` = the 3 explicit HEAD handlers (`/`, `/health`,
  `/api/health`), included explicitly (phase 7), not excluded.
- Phases are the plan's phases 1–7 (auth/account, listings/search,
  media R2, chat/auctions/calls/deals, coins/trust/admin,
  notifications, SEO/snapshots/cache). Phase 0 and phases 8–9 own no
  routes.

## Validate

```sh
node scripts/check-route-map.mjs            # from workers/
node scripts/check-route-map.mjs contracts/routes.json contracts/backend-routes.json
```

Exits non-zero and lists every violation if a `method + path` pair repeats,
a method is unknown, a phase is outside 1–7, any phase 1–7 is empty, or
`routes.json` and `backend-routes.json` differ in either direction
(missing/extra route). No hardcoded expected count.

## How later phases must use this

1. A phase's route list = entries with that `phase`. Its exit gate
   needs a contract test per route against the shapes in
   `response-contracts.md` (status, envelope keys, error `detail`).
2. Moving a route between phases = edit `routes.json` (keep
   `plan_phase`, set `correction_reason_ar`), update
   `../docs/route-phase-map.md`, rerun the checker. No silent moves.
