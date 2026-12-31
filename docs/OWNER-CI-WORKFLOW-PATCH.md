# Owner-apply CI workflow patch (Muse cannot push .github/workflows)

GitHub App pushes touching `.github/workflows/**` are rejected (403,
no workflows permission), so this file is the exact patch for the owner
to apply in the GitHub web editor. Nothing here is live until applied.

## Why

`.github/workflows/` currently has only `e2e-mobile.yml` and
`i18n-guard.yml`. There is no backend/workers/frontend test-or-build
gate on PRs, so a merge can break Workers/backend silently
(precedent: #535). Add `unit-tests.yml` below.

## Verified green before proposing (2026-12-27, main after #590-#592)

The first draft of this workflow would have been red on day one for
four separate legacy reasons; all four are fixed in the PR that
carries this doc, and each job's exact commands were run locally:

1. Frontend: the build compiles with 26
   `react-hooks/exhaustive-deps` warnings, and CRA treats warnings as
   errors when `CI=true`. The job sets `CI=false` — it still fails on
   real compile errors (the #588/#589 class). Flip to `CI=true` only
   after the existing exhaustive-deps warnings are cleaned up.
2. Workers: `tsc --noEmit` had 7 legacy errors and `node --test` had
   18 failing tests (stale expectations after the Shaary rename /
   photo-risk signals, plus fixtures missing migrations
   0009/0010/0031/0036/0037/0038/0039/0041/0042 that the code now
   requires). Fixed in code/tests, not by weakening the gate.
3. Backend: collection died on a missing test dependency
   (`mongomock_motor`, now pinned in `requirements-dev.txt`), 21
   stale contract tests asserted pre-rename/pre-repoint strings, one
   suite leaked a fake locations loader into later suites, and an
   inf price was counted as on-request instead of invalid. The old
   draft also ignored a nonexistent `tests/test_live.py` and used
   `-k "not live"`, which deselected real live-infra tests;
   `tests/conftest.py` already skips the network suites, so plain
   `pytest tests -q` is the correct gate.
4. Workers has no `package-lock.json`, so `npm ci` cannot work; the
   job uses `npm install --ignore-scripts`. Its `yarn.lock` is also
   incomplete (only typescript + workers-types; `wrangler` was added
   to `package.json` without regenerating the lock), so do not use
   `yarn install --frozen-lockfile` there until the lock is
   regenerated and committed.
5. Guards job (added 2026-12-31 after silent breakage): the SEO
   guard, field-map guard, API-parity guard, translation-chunk
   check, backend-truth inventory and the root groupb test all
   broke on `main` undetected because no workflow ran them. The
   `guards` job below runs every static guard that needs no
   secrets/network/production; each command was verified locally
   on the commit that carries this update. Keyword guards
   (`check_keyword_map.py`, `check_keyword_refresh.py`) need
   `backend/requirements-dev.txt` (RapidFuzz via
   `backend/search_engine.py`), so they run in the backend job's
   environment, not the guards job.

## Steps (owner, ~2 minutes)

1. GitHub repo -> **Add file -> Create new file**.
2. Name it exactly: `.github/workflows/unit-tests.yml`
3. Paste the YAML below, commit to `main` (or a branch + PR).
4. Optional same visit: repo Settings -> Secrets and variables ->
   Actions -> add `E2E_SEED_MSG_TEXT` (any non-empty seed text) so the
   authenticated Maestro seed step stops being skipped.

```yaml
name: unit-tests
on:
  pull_request:
  push:
    branches: [main]
permissions:
  contents: read
concurrency:
  group: unit-tests-${{ github.ref }}
  cancel-in-progress: true
jobs:
  workers:
    runs-on: ubuntu-latest
    timeout-minutes: 20
    defaults: { run: { working-directory: workers } }
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with: { node-version: 22 }
      - run: npm install --ignore-scripts --no-audit --no-fund
      - run: npm run typecheck
      - run: npm test
  backend:
    runs-on: ubuntu-latest
    timeout-minutes: 20
    defaults: { run: { working-directory: backend } }
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-python@v5
        with: { python-version: "3.12" }
      - run: pip install -r requirements-dev.txt
      - run: python -m pytest tests -q -p no:cacheprovider
      - name: Keyword guards (need backend deps)
        working-directory: .
        run: |
          python3 tools/check_keyword_map.py
          python3 tools/check_keyword_refresh.py
  guards:
    runs-on: ubuntu-latest
    timeout-minutes: 20
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with: { node-version: 22 }
      - uses: actions/setup-python@v5
        with: { python-version: "3.12" }
      - name: Static guards (no secrets/network/production)
        run: |
          python3 tools/check_seo_guard.py
          node workers/scripts/check-field-map.mjs
          node workers/scripts/check-route-map.mjs
          python3 tools/check_wiring.py
          python3 scripts/audit_api_parity.py
          python3 tools/check_secrets.py
          python3 tools/check_migration_numbers.py
          python3 tools/check_old_brand.py
          python3 tools/check_a11y_labels.py
          python3 tools/check_touch_targets.py
          python3 tools/check_design_tokens.py
          python3 tools/check_design_consistency.py
          python3 tools/check_aso_metadata.py
          python3 tools/check_i18n_coverage.py
          python3 tools/check_llms_txt.py
          python3 tools/check_speed_budget.py
          python3 tools/check_thin_landing.py
          python3 tools/check_seo_quotas.py
          python3 tools/split_translations.py --check
          python3 tools/backend_truth_inventory.py --check
          python3 tools/route_table_index.py --check
      - name: Guard unit tests + root/mobile contracts
        run: |
          python3 -m unittest scripts.test_audit_api_parity \
            tools.test_check_seo_guard tools.test_split_translations \
            tools.test_check_wiring tools.test_route_table_index \
            tools.test_check_migration_numbers tools.test_check_secrets
          node --test tests/groupb.test.mjs tools/test_s28_guards.mjs tools/test_cwv_budget.mjs \
            frontend/scripts/seo-edge.test.mjs 'workers/scale-paid/tests/*.test.mjs'
          node mobile/scripts/run-mobile-contracts.cjs
  frontend-build:
    runs-on: ubuntu-latest
    timeout-minutes: 20
    defaults: { run: { working-directory: frontend } }
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with: { node-version: 22 }
      - run: corepack enable
      - run: yarn install --frozen-lockfile
      - run: yarn build
        env: { CI: "false" }
```

Notes: the frontend build job is the gate that would have caught the
AdsPanel JSX break (#588) and rules-of-hooks errors (#589) before
merge. If a job goes red later, fix or explicitly deselect the named
test with a reason — do not delete the gate.
