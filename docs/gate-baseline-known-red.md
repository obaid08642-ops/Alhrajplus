# Gate baseline — known red on main (2026-12-29, slice S02)

Measured on `main` `76bb2eb` by the independent tests/build audit.
These failures pre-date S02; S02 fixes only the items marked FIXED
below. Nothing here may be quoted as green, and no assertion was
weakened to pass.

## Fixed in S02

- Web build from a clean install failed with
  `Module not found: Can't resolve 'three'` (`@google/model-viewer`
  peer dependency undeclared). `three@^0.183.0` is now declared in
  `frontend/package.json` and locked in `frontend/yarn.lock`.
- `workers/wrangler.toml` had `routes` and `account_id` under the
  `[cache]` table, so TOML parsed them as `cache.routes` /
  `cache.account_id` and Wrangler ignored both. They are top-level
  again; `[cache] enabled = true` is unchanged.
- i18n guard failure from #691: Arabic source-key literals in
  `frontend/src/lib/callStartError.js` and
  `mobile/src/calls/callStartError.js` lacked the explicit
  `i18n-data` marker used elsewhere for dictionary keys. Callers
  already translate via `tr()`/`t()` and all five locales carry the
  strings; the guard itself is unchanged.
- Duplicate D1 migration numbers `0002`, `0027`, `0050` are frozen
  by exact filename in `tools/check_migration_numbers.py`, which
  fails on any new duplicate. Renumbering any applied file is
  BLOCKED until the live applied set is read per environment; see
  `workers/migrations/README.md` for the correction plan. Next
  free number: `0051`.

- Frontend `CI=true` build still fails on pre-existing
  `react-hooks/exhaustive-deps` warnings treated as errors
  (ChatPage, ListingDetail, PostListing, SearchAndMap, others).
  `CI=false` build succeeds after the `three` fix with zero
  source maps. Fixing the warnings is separate scope; do not
  silence the rule.

## Still red / unproven (not S02 scope, do not claim green)

- Backend pytest: 2178 pass, 4 fail, 306 skipped (stale cross-repo
  text contracts + French fallback quality).
- Mobile CJS tests: 15 pass, 2 fail; API error-contract script
  fails on a missing shared translation key; hooks-order check
  fails on one conditional-return violation.
- Root `tests/groupb.test.mjs`: 2 of 4 fail (stale queue-key
  contract).
- `tools/check_wiring.py`: exit 1, 30 FAIL (guard checks the legacy
  Python backend, not Workers).
- Android E2E failing systemically in CI; iOS E2E skipped, so zero
  automated iOS proof. Failing-flow naming needs the owner's
  workflow-file step.
- No CI yet for backend pytest, frontend tests, workers
  tests/typecheck, web/mobile builds, secret scan, or lint/format;
  `wrangler` itself is not pinned in dependencies.

## S02 gate numbers (this slice)

Recorded in the PR description from actual runs on the slice
commit: workers tests, i18n guard + coverage, migration guard +
unit tests, clean-D1 lexical migration simulation (53/53 applied),
and the frontend clean install + build after the `three` fix.

## Update 2026-12-31 (post-#724 backend partials slice)

Backend pytest re-measured on `main` `8c84ee1e` (PR #724 merge):
2291 pass, 32 fail, 306 skipped. Of the 32, 24 failed consistently
in isolation and 8 were order-dependent (passed isolated:
phase3 publish-lease, seller-ops message-report, MFA lockout /
recovery / TOTP replay, X callback link-mismatch / banned /
mobile prechecks).

The 24 consistent failures were stale contracts against current
law, plus three real defects fixed at the root: the backend
rollout default for `image_search` contradicted S14 (Workers and
both clients default it off; backend now does too), a hardcoded
`www.shaary.net` email link bypassed the site-config plug-in
(now `_public_site_url()`), a hardcoded share domain in mobile
SellerProfile bypassed `siteConfig` (now `SITE_URL`), and the
retired Python inspection-template alias for `equipment`
disagreed with Workers (`electronics`, not `business`).
The rest were updated to the current contracts (waiting_user
support status, hashed verify tokens, browse-vs-account country,
referral-era coins ledger, read-only `email_configured`, unified
tab bar, voice-only web search, retired mobile admin screen,
new wiring-allowlist shape) without weakening the assertions'
intent; the mobile `AdminMonitoringPanel` remains an unmounted
orphan and is recorded as such in its test.

After the fixes, the full backend suite is green locally:
2323 pass, 0 fail, 306 skipped (2026-12-31). This is a local
result on the retired Python archive plus cross-repo contract
tests; it is not live or device proof.
