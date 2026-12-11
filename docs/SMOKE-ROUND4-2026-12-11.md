# Smoke round 4 — 2026-12-11 (97 → 128 checks)

`tools/smoke_local.py` boots the real FastAPI app in-process
(TestClient + mongomock-motor). Run:
`~/workspace/.tools/alhraj-venv/bin/python tools/smoke_local.py`

- Before: **97/97 passed**. After: **128/128 passed** (+31 checks).
- **Defects found: 5 real ones, all fixed root-cause** in
  `backend/server.py`, with regressions in
  `backend/tests/test_smoke_round4_regressions.py` (6 tests).
- First run of the new checks: 109/128 — the 19 failures collapsed
  into the defects below (several were cascades of the dead grant
  endpoint).

## Defects found and fixed

1. **Admin points grant 404ed in production.**
   `POST /api/admin/coins/grant` was decorated on `admin_router`
   *after* `api.include_router(admin_router)`, so the route never
   registered — the admin Ops panel's grant button always failed,
   and there was no way to grant points at all. Fix: decorate on
   `api` with the full path (comment in code warns about the trap).
2. **Boost replay double-charged with no ledger row.** Boost
   deducted the balance, then wrote the ledger via `_coins_log`,
   which silently returns the existing row for a known idempotency
   key. Replaying a key after unboost deducted 100 again and left
   no ledger trace. Fix: idempotency pre-check before claim/charge
   (same listing → `duplicate: true, charged_coins: 0`; same key on
   another listing → 409), plus a race guard that refunds if the
   ledger row belongs to another listing. Renew got the same
   mismatch guard (a key from another listing renewed for free).
3. **`POST /reports` accepted anything.** Nonexistent targets,
   bogus `target_type`, empty reason, self-reports, cross-country
   targets, and unlimited duplicates — each duplicate inflated the
   seller's open-report trust penalty, and rows carried no
   `country_code`/`reported_user_id`, so the admin centre could not
   scope them and **listing reports had zero trust effect** (trust
   counted only `target_type=user`). Fix mirrors the Q&A report
   path: target validated in the reporter's market (404 otherwise),
   self-report 400, reason 2–500, one open report per
   reporter/target (idempotent `duplicate: true`), rate limit
   (10/10 min, shared constants), rows stamped with `country_code`
   + `reported_user_id`; `_seller_trust_map` now counts reports
   against the seller (listing/user/…) once per row.
4. **Admin reports surfaces were not actionable.** The overview
   queue projected phantom fields (`type`, `listing_id` only) so
   rows had no target; the reports centre had no general-reports
   section at all; closing a nonexistent report returned
   `200 {updated: 0}`. Fix: overview projects
   target/reporter/reported/country/status; centre gains a
   country-scoped `reports` section (open count, by status, by
   target type); close-unknown → 404. (Centre also 500ed under
   mongomock on `$substrBytes`, unimplemented there; switched to
   `$substr`, identical on ASCII ISO dates and valid in real Mongo.)
5. **Blocks did not hide listings.** The block section promises
   "hides their listings + prevents messaging", but only messaging
   (chat/comment/question) was enforced: authed search and detail
   still showed the blocked seller, including the contact phone,
   in both directions. Fix: `_blocked_user_ids` (either direction)
   excludes sellers from authed `GET /listings` (bypassing the
   shared public cache for viewers with blocks) and 404s authed
   detail (id + slug) before the view increment. Anonymous/bot
   surfaces are unchanged. The viewer resolver
   (`_get_user_from_cookie`) also now accepts Bearer tokens —
   cookie-only resolution made per-viewer rules a no-op for mobile.

## Checks added per area

### 1. Points wallet / payments (+13)
There is **no buy-points flow in the product** — no packages, no
checkout route, no payment provider (asserted: `/coins/purchase`,
`/coins/buy`, `/payments/checkout` all 404). Points are earned
(welcome/referral/share) or admin-granted, spent on boost/renew.
That is the implemented shape; nothing was invented to test.

- Economy config is points-only (boost products, no currency/
  packages/provider fields); fresh balance 0; welcome bonus
  requires identity verification (403).
- Boost with insufficient balance → 402, listing not boosted,
  balance untouched.
- Admin grant 300: idempotent replay (`duplicate: true`, one
  ledger row), non-admin grant 403.
- Boost charges exactly 100 (balance 200, `is_boosted` on detail);
  double-tap while boosted charges 0; unboost + replay of the
  original idempotency key charges 0 with one ledger row.
- `coins/spend` 30 idempotent; over-spend 402; zero amount 422.
- Paid renew (lifecycle `renew_coins=20`, expired listing
  backdated in DB): charges 20 once, revives to active, replay is
  `already_renewed` free; renew at cost 99999 → 402, stays expired.
- All five cash-wallet endpoints (`/wallet/me`, `/transactions`,
  `/topup`, `/claim-welcome-bonus`, `/spend`) → 410; balance
  unchanged. No escrow/cash holding anywhere in the flow.
- Seeker pays nothing: the job applicant from round 1 still has
  balance 0 and an empty ledger.

### 2. Reports (+10)
- Listing report lands in admin queue with target, status,
  `country_code=SA`, `reported_user_id`.
- Duplicate open report: same id, `duplicate: true`, one row.
- Trust: open listing report counts exactly once in
  `_seller_trust_map`; user report counts too (2 total).
- Refused, exact codes: self user/listing 400, nonexistent
  listing/user 404, bogus type 422, empty reason 422,
  cross-country (EG→SA) listing/user 404.
- Reporter privacy: reporter id/name absent from the seller's
  listing detail and notifications; admin queue as seller → 403.
- Overview queue rows carry target fields; centre (SA-scoped)
  reports open ≥ 2.
- Admin close: `updated: 1`, re-close `updated: 0`, unknown 404,
  non-admin 403. Closing all restores the pre-report trust score;
  re-reporting after close creates a fresh report.

### 3. Blocks (+8)
- Chat works before block (and is free: balance stays 0).
- Block ok + idempotent, self 400, unknown 404; status shows
  `blocked_by_me` only to the blocker (reverse stays private).
- Chat refused both ways (403); commenting on the blocked
  seller's listing refused (403).
- Listing visibility: authed search hides the other party's
  listing both ways; anonymous search still sees both. Authed
  detail 404 both ways (contact phone never served); anonymous
  detail 200 with phone.
- Country isolation: an EG listing is still findable in the EG
  market by the SA blocker, and EG→SA chat stays refused by the
  country rule (409), unaffected by the SA block pair.
- Unblock (idempotent) restores chat, search visibility, detail.

## Verification besides the harness

- `pytest backend/tests/test_smoke_round4_regressions.py
  test_smoke_local_regressions.py test_admin_reports.py
  test_admin_overview.py test_reports_center.py
  test_phase5_trust_lifecycle.py test_public_replies.py`
  → **66 passed**.
- `pytest test_phase7_economy_logic.py
  test_phase5_communication_notifications.py
  test_phase2_integrity_logic.py` → **12 passed**.
- `tools/check_wiring.py` → passed (0 broken client calls).
- `test_iter18_search.py` failures (5) are pre-existing live-network
  tests against an external preview URL, unrelated to this change.

## Honest limits

- **No real payment provider exists to test against**: buying
  points is not implemented (see above). If/when a provider is
  added, checkout/webhook/refund-to-points needs its own round;
  the points ledger + idempotency shape it must credit is now
  covered.
- mongomock-motor, not real Mongo: unique-index race semantics
  (boost/grant/spend idempotency, report dedupe) are tested
  sequentially; the code paths include compensation for the
  duplicate-key race, but a true parallel race is not exercised.
- Block hiding covers authed search + detail (id/slug). Other
  discovery surfaces (similar listings, seller page, bot HTML,
  saved-search alerts) are anonymous/public by design and were
  not changed; a blocked seller can still be seen logged-out —
  that matches every classifieds block model, but it is a product
  choice worth confirming.
- Report rate limit (10/10 min) is implemented but not smoke-
  tested (would need 11 reports); dedupe/validation are.
- Comment/message report endpoints still allow duplicates
  (they validate target/country/self already); aligning them with
  the new dedupe is a small follow-up, not done here to keep the
  fix minimal.
- Legacy report rows without `country_code` only appear in the
  unscoped centre counts; no backfill was written.
