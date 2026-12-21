# Phase 0 independent gate review — 2026-12-21 (assume defects)

Verdict: **FAIL — Phase 0 gate is not closed.** Reviewed against
`backend/server.py` + `backend/locations.py` + `backend/kyc_verification.py`
at origin/main `009957d` by programmatic AST extraction (router prefixes
applied: `api`=/api, `admin_router`=/api/admin, locations=/api/locations,
kyc included under /api). Snapshot capture was out of scope (parallel work).

## 1. Routes — FAIL (23 routes + 3 HEAD handlers unmapped)

- Code has **609** decorated routes: server.py 586, locations.py 14,
  kyc_verification.py 9. Methods: GET 280, POST 210, DELETE 42, PUT 33,
  PATCH 7, API_ROUTE 32, WEBSOCKET 2, HEAD 3.
- `contracts/routes.json` has 583 unique entries, all present in code
  (0 extra), phases 1–7 = 49/160/6/114/135/40/79, 93 corrections each
  with `correction_reason_ar`. But it is exactly server.py minus HEAD:
  **every locations.py route (14) and every kyc_verification.py route (9)
  is missing**, plus the 3 explicit HEAD handlers
  (`HEAD /`, `HEAD /health`, `HEAD /api/health`). The plan's
  "560 + 14 + 9 = 583" arithmetic was wrong; server.py alone is 583
  non-HEAD routes, so the true non-HEAD total is 606.
- Missing: `GET /api/locations/{countries,children,get/{loc_id},
  path/{loc_id},locate,detect-country,cache/stats,admin/overview,
  admin/nodes}`, `POST /api/locations/admin/{nodes,import,import-seed}`,
  `PATCH|DELETE /api/locations/admin/nodes/{loc_id}`,
  `GET|POST|DELETE /api/users/me/kyc`, `GET /api/admin/kyc/queue`,
  `GET /api/admin/kyc/{submission_id}`,
  `GET /api/admin/kyc/{submission_id}/document/{side}`,
  `POST /api/admin/kyc/{submission_id}/decision`,
  `POST /api/admin/kyc/users/{target_id}/revoke`,
  `POST /api/admin/kyc/purge-expired`.
- `scripts/check-route-map.mjs` passes (exit 0) and correctly rejects
  duplicates / bad phase / wrong count / empty phase (negative-tested),
  but it only validates routes.json against itself with a hardcoded
  `EXPECTED_COUNT = 583` and no HEAD method — it never compares against
  the backend, which is how 23 missing routes passed. Gate fix: add the
  23 routes with phases (locations public/admin → 2/5, KYC user → 1,
  KYC admin → 5, to be confirmed in review), decide HEAD handling,
  bump the expected count, and make the checker (or a sibling) diff
  against AST-extracted backend routes so this cannot regress.

## 2. D1 schema vs Mongo collections — PASS at collection level, FAIL field level

- Production backend references **140** collections (`db.<name>`,
  `get_collection`, `db[...]` across `backend/*.py`, tests excluded);
  `docs/schema-map.md` dispositions all 140 plus 3 documented
  legacy/test-only names (`draft_listings`, `pushes`,
  `sent_notifications`) = 143 rows, 0 unmapped, 0 duplicate rows.
- `migrations/0001_core.sql` applies cleanly to SQLite (FK check empty):
  25 tables + `listings_fts` + 3 triggers. Remaining collections are
  named later-phase tables / DO-KV ephemeral / folds / retirement.
- **Open:** the plan's Phase 0 also requires a field-level Mongo→D1 map;
  schema-map.md itself says that is still owed. Collection disposition
  alone does not close that item.

## 3. Response contracts — FAIL as per-route coverage (snapshots parallel)

- `contracts/response-contracts.md` is a sound envelope/error inventory
  (no global envelope, `detail` string vs validation array, auth/chat/
  listings shapes, cache/no-store rules) but names only **9 of 583**
  route paths explicitly; phases 3/5/6/7 have no per-route shapes.
  The file itself states per-route snapshots are still owed. Gate
  closure depends on the parallel snapshot capture plus a route→shape
  index covering all 606 non-HEAD routes.

## 4. Env / secrets list — FAIL (incomplete, no disposition list)

- Backend production code reads **~190** env vars (os.environ/os.getenv
  plus `_env*` helpers and indirect keys). `src/env.ts` declares 24
  string vars + 3 bindings; only 17 declared names are read by the
  legacy backend. There is no env/secrets disposition document.
- Migration-critical secrets absent from env.ts include `JWT_SECRET`
  (rename to `SESSION_SIGNING_KEY` is undocumented), `MFA_ENCRYPTION_KEY`,
  `KYC_DOC_ENCRYPTION_KEY`, `CRON_SECRET`, `VAPID_PUBLIC_KEY`,
  `VAPID_PRIVATE_KEY`, `VAPID_CLAIM_EMAIL`, `EXPO_ACCESS_TOKEN`,
  `GEMINI_API_KEY`, `EMERGENT_LLM_KEY`, `TURN_ICE_SERVERS_JSON`,
  `GOOGLE_INDEXING_SERVICE_ACCOUNT_JSON`, `BING_WEBMASTER_API_KEY`,
  `YANDEX_WEBMASTER_TOKEN`, `POSSESSION_OCR_TOKEN`, `SENTRY_DSN`,
  Cloudinary trio (legacy media), Twilio trio (legacy phone verify —
  keep/drop decision needed under email/Telegram OTP), CF purge
  token/zone, `ADMIN_EMAIL`/`ADMIN_PASSWORD`/`ADMIN_MFA_REQUIRED`,
  `APPLE_BUNDLE_ID`, `CORS_ORIGINS`, public/site URL vars, app-link
  vars (`ANDROID_APP_LINK_*`, `IOS_*`).
- The rest (~140, incl. 44 `RATE_LIMIT_*`, Mongo/Redis/scale/job-queue/
  worker vars) are mostly obsolete on Cloudflare or become vars/config,
  but each needs a documented keep/rename/drop disposition — that list
  is the Phase 0 deliverable and it does not exist yet.

## 5. Workers skeleton honesty — PASS with notes

- 19/19 node tests pass. Guest gate returns machine-readable
  `401 auth_required`; any Authorization header gets honest
  `501 session_verification` (no fake auth); unbuilt `/api/*` returns
  404 (not the 501-with-phase the index.ts header comment promises —
  comment overclaims); guest browse without DB is an explicitly marked
  empty stub (`source: stub_no_db`), with DB it is a real
  country-predicated D1 query; provider flags all false until fully
  configured; ChatDO answers 501. No fake data or placeholder success.
- Notes: gate rules cover only a subset of protected actions (e.g.
  offers/viewings/buy-requests/bids fall through to 404, not 401);
  cookie sessions are ignored (401) — both Phase 1 work, not honesty
  defects. `wrangler.toml` OWNER_STEP placeholders are explicit and
  secret-free.

## Exact remainder to close the gate

1. Add 23 missing routes (+ HEAD decision) to routes.json with phases;
   update checker count/methods and add backend-diff validation;
   correct the 583 claims in README/route-phase-map/plan appendix.
2. Field-level Mongo→D1 map for core tables (at minimum users/listings/
   messages/conversations) or a documented deferral decision.
3. Per-route contract index for all routes (parallel snapshots + shape
   reference per route).
4. Env/secrets disposition list: every legacy var keep/rename/drop with
   phase; add missing secrets to env.ts.
5. Fix index.ts header comment (404 vs 501) when routes land.
