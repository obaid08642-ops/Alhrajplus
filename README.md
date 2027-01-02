# Shaary — شاري موبايل

**بنقرب البايع بالشاري** — we bring the seller closer to the buyer.

Classified-ads platform for SA/AE/KW/QA/BH/OM/EG with total country
isolation. **No payments, no wallet, no escrow, no paid boosts or
subscriptions — every feature is free.** Earned-only referral coins
(never bought) may be spent on featuring one's own listings.

> Status honesty: code merged to `main` is not the same as deployed,
> live-verified, or device-proven. Historical closure documents in
> this repo are archives dated at writing time, not current-state
> evidence. Current evidence = guards/tests run on a named commit
> plus the route/table index below.

## Layout

| Path | What it is |
|---|---|
| `workers/` | Production backend: Cloudflare Workers + D1 (`migrations/`, next free number via `tools/check_migration_numbers.py`) |
| `frontend/` | Web app (React/CRA + craco), yarn 1, Node 22 |
| `mobile/` | Expo/React Native app, yarn 1, Node 22 |
| `backend/` | Retired Python/FastAPI + Mongo backend, kept as reference archive (see `backend/RETIRED.md`); no client runs on it |
| `e2e/` | Playwright web e2e (own `package-lock.json`) |
| `tools/`, `scripts/` | Guards, inventories, one-off utilities — classified in `docs/backend-truth/inventory.md` |
| `docs/` | Decision/closure records (Arabic, `-AR.md`), owner checklists, runbooks |
| `tests/` | Root cross-surface node tests (`node --test tests/groupb.test.mjs`) |

Root-level `*.md`/`*.txt`, `audit_artifacts/` and `test_reports/`
are historical audit artifacts from earlier agents, not current
documentation. Do not cite them as present state.

## Verify (no secrets, no network, no production)

```bash
python3 tools/check_seo_guard.py            # SEO contracts
node workers/scripts/check-field-map.mjs    # schema/field-map coverage
node workers/scripts/check-route-map.mjs    # route contract map
python3 tools/check_wiring.py               # Workers routes vs clients
python3 scripts/audit_api_parity.py         # client paths have routes
python3 tools/check_secrets.py              # no committed secrets
python3 tools/check_migration_numbers.py    # no duplicate migrations
python3 tools/split_translations.py --check # i18n chunks vs canonical
python3 tools/backend_truth_inventory.py --check
python3 tools/route_table_index.py --check
node --test tests/groupb.test.mjs
node mobile/scripts/run-mobile-contracts.cjs
cd workers && npm test                      # node --test suite
```

Backend Python tests need `backend/requirements-dev.txt` installed
(`cd backend && python -m pytest tests -q`); frontend tests/build
need `yarn install --frozen-lockfile` in `frontend/`.

## CI reality

`.github/workflows/` contains only `i18n-guard.yml` and the
owner-gated `e2e-mobile.yml`. There is no general test/guard gate on
PRs yet because the agent integration cannot write workflow files
(GitHub 403, no workflows permission). The exact owner-apply patch
is `docs/OWNER-CI-WORKFLOW-PATCH.md`; until the owner applies it,
run the commands above locally before merging.

## Laws that bind every change

- No payments in any form (above). Earned-only coins are the sole
  exception and must never become purchasable.
- Secrets never in chat or in the repo; the owner plants secret
  values himself. `tools/check_secrets.py` must stay green.
- No load/stress testing against production, ever.
- Country isolation is total: every row, route and link is scoped
  to exactly one supported country; conflicts fail closed.
- Nothing partial is reported as complete: percentages always carry
  denominators, and merged ≠ green ≠ live ≠ device-proven.
