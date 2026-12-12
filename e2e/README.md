# Alhrajplus Web E2E (Playwright)

Free/open-source only. Deterministic offline mode by default: serves
`../frontend/build` and mocks every `/api/**` call (see `helpers/mockApi.js`),
so no backend, Mongo, or network is needed and no write leaves the machine.

## Run
```bash
cd e2e
npm install
npx playwright install chromium   # one-time browser download (~340MB)
npm test                          # desktop + mobile-chromium projects
npx playwright test tests/journeys.spec.js -g chat   # one journey
npm run report                    # HTML report
```
If `frontend/build` is stale/missing: `(cd ../frontend && npx craco build)`
first (or set `E2E_BUILD_DIR`). Against a real environment (no mocks):
`E2E_BASE_URL=https://staging.example E2E_MOCK_API=0 npm test` — journeys
then create real data on that environment; use a disposable test account env.

## Failure artifacts
Screenshot + trace + video are captured **only on failure** under
`test-results/` (config: `screenshot/trace/video: retain/only-on-failure`).
Open a trace with `npx playwright show-trace test-results/<...>/trace.zip`.

## Layout
- `tests/routes.spec.js` — every `App.js` route, guest + signed-in.
- `tests/journeys.spec.js` — buttons/fields per journey (home, browse,
  detail, post, profile, auction, reels/story, chat, auth, search, wallet,
  dashboard, collections/static).
- `tests/a11y-smoke.spec.js` — lang/dir, alt, labels, overflow.
- `tests/mobile-web.spec.js` — Pixel 7 viewport, bottom nav.
- Known app defects are encoded as `test.fail(...)` with a DEFECT note so the
  suite stays green and flips red the day the defect is fixed.
