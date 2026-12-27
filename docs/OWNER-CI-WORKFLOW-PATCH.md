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
   job uses `npm install --ignore-scripts` (devDependencies are
   typecheck-only: typescript + workers-types).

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
