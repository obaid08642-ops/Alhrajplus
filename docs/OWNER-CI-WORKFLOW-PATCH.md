# Owner-apply CI workflow patch (Muse cannot push .github/workflows)

GitHub App pushes touching `.github/workflows/**` are rejected (403,
no workflows permission), so this file is the exact patch for the owner
to apply in the GitHub web editor. Nothing here is live until applied.

## Why

`.github/workflows/` currently has only `e2e-mobile.yml` and
`i18n-guard.yml`. There is no backend/workers/frontend test-or-build
gate on PRs, so a merge can break Workers/backend silently
(precedent: #535). Add `unit-tests.yml` below.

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
jobs:
  workers:
    runs-on: ubuntu-latest
    defaults: { run: { working-directory: workers } }
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with: { node-version: 22 }
      - run: npm ci --ignore-scripts || npm install --ignore-scripts
      - run: npm run typecheck
      - run: npm test
  backend:
    runs-on: ubuntu-latest
    defaults: { run: { working-directory: backend } }
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-python@v5
        with: { python-version: "3.12" }
      - run: pip install -r requirements.txt -r requirements-dev.txt
      - run: python -m pytest tests -q -x --ignore=tests/test_live.py -k "not live"
  frontend-build:
    runs-on: ubuntu-latest
    defaults: { run: { working-directory: frontend } }
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with: { node-version: 22 }
      - run: yarn install --frozen-lockfile || yarn install
      - run: yarn build
        env: { CI: "true" }
```

Notes: if the backend suite has known-red tests, the first run names
them; fix or deselect explicitly — do not delete the gate. The
frontend build job is the gate that would have caught the AdsPanel
JSX break (#588) and rules-of-hooks errors (#589) before merge.
