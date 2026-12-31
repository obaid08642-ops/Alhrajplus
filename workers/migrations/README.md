# D1 migrations — numbering decision (2026-12-23)

> **Current state (2026-12-31, main 6d2bfc8b):** migrations run
> 0001–0078 (81 files + this README; duplicate prefixes 0002/0027/0050
> are frozen historical names — see below). Next free number is
> `0079` (`tools/check_migration_numbers.py` is the authority).
> The 2026-12-23 snapshot below is history, not current state: in
> particular `0029_gap_routes.sql` exists, and the old "renumber
> 0050_retention to 0051" correction plan is VOID — 0051 is
> `0051_referral_coins.sql`. Never renumber any existing file.
> Which files are applied to live staging/production D1 is an
> owner/Cloudflare fact (`wrangler d1 migrations list`), not
> provable from this repo; verify before every apply. Warning
> stands: 0062 must run exactly once with its code.

## Current state (verified on main `bcc058b`)

- Duplicate prefixes exist: `0002_country_isolation.sql` +
  `0002_mfa.sql`, and `0027_groupa_auth_search.sql` +
  `0027_scale_indexes.sql`.
- `0029` is absent on main (reserved by an in-flight queue:
  `0029_gap_routes.sql`); `0030_country_isolation_gaps.sql` exists.
- Files apply in lexical filename order; within a duplicate prefix,
  alphabetical suffix order decides (`0002_country_isolation` before
  `0002_mfa`; `0027_groupa_auth_search` before `0027_scale_indexes`).

## Decision: do NOT renumber existing files

D1/Wrangler tracks applied migrations by filename. Renaming an
already-applied file makes it look unapplied and re-runs it against
production data (these migrations are not idempotent — re-applying
fails or, worse, partially succeeds). The duplicates are therefore
frozen as historical names, however untidy.

Rules going forward:

1. Never rename, renumber, or edit an applied migration; fix forward
   with a new migration.
2. New migrations take the next free number after the highest on
   main **and** in any open queue (today: `0031` or later — `0029`
   is reserved, do not reuse it).
3. One number, one file: check `ls workers/migrations` plus open PR
   file lists before claiming a number.
4. Before first production apply, rehearse the full chain in lexical
   order on a scratch SQLite/D1 and record table/index/trigger
   counts; a fresh-database apply is the only order proof that
   counts.

## Owner/live remainder

Whether any of these have actually been applied to a live D1
database is an owner/Cloudflare fact, not provable from the repo.
Confirm the applied set (`wrangler d1 migrations list`) before the
first production apply; if none are applied yet, renumbering would
still be safe — that is the only window where it is.

## Update 2026-12-29 (slice S02): duplicate `0050`

A third duplicate pair landed on main after the decision above:
`0050_call_busy_per_user.sql` (#691) and
`0050_retention_sweep_indexes.sql` (#692). Both are idempotent
(`CREATE INDEX/TRIGGER IF NOT EXISTS`) and lexical order applies
call-busy before retention, which is safe in either order. The live
build later reached main, but that does not prove either file was
applied to staging or production D1, and the applied set is not
provable from this repo. Renumbering is therefore BLOCKED until the
live record is read; do not rename either file on assumption.

`tools/check_migration_numbers.py` freezes exactly the three known
pairs (0002, 0027, 0050) by filename and fails CI on any other
duplicate prefix, a third file on a frozen prefix, or a malformed
name. `0051` is referral coins (merged). `0052`/`0053` are reserved by
S07 admin MFA/RBAC and `0054` by S08 reports (both unmerged when
S09 was built); S09 therefore takes `0055_phone_trust_truth.sql`.
Claim the next number only after checking open PR file lists.

### Live-record correction plan (owner/Cloudflare step)

1. For staging and production separately, record the applied set
   (`wrangler d1 migrations list <db> --env <env>`) and keep the
   output with the deploy record. Never print or commit secrets.
2. ~~If neither `0050` file is applied in an environment, renumber
   `0050_retention_sweep_indexes.sql` to `0051_...`~~ VOID since
   0051 was claimed by referral coins: do not renumber either 0050
   file to any number; both names are frozen. (Historical text
   kept below for the record; it must not be followed.)
   update references/tests, remove `0050` from the guard's frozen
   set in the same PR, rehearse the full lexical chain on a clean
   D1/SQLite, then apply staging first and verify row counts.
3. If either `0050` file is applied anywhere, both names are frozen
   forever in every environment: never rename, renumber, or edit
   them; fix forward with `0051` or later. Record which files are
   applied per environment next to the deploy record so the pair is
   understood, not rediscovered.
4. Environments must not diverge in filenames: the renumber in
   step 2 is allowed only if it is safe in *both* environments.

## Update 2026-12-30 (slices S06+S07)

`0051_referral_coins.sql` (S06, merged #701+#702) claimed 0051.
S07 admin MFA/RBAC migrations were renumbered before merge to
`0052_sessions_mfa_verified.sql` and
`0053_audit_log_moderator_kind.sql` (S07, merged #703).
`0054_s08_reports_appeals.sql` (S08, merged #704) and
`0055_phone_trust_truth.sql` (S09, merged #705) claim 0054/0055 in
merge order; S10 therefore takes `0056_s10_account_tokens.sql`
(renumbered from 0054 in phase-2 gate review, 2026-12-30).
S11 merged (#707) without a migration, so S12 takes
`0057_s12_call_signal_retention.sql` (renumbered from 0058).
S13 therefore takes `0058_s13_notifications_support.sql`
(renumbered from 0059 after S12 merged as #708, merged #709).
S14 therefore takes `0059_s14_arabic_search.sql`
(renumbered from 0060 after S13 merged as #709).
S15 therefore takes `0060_s15_buy_follow_compare.sql`
(renumbered from 0061 after S14 merged as #710).
S16 therefore takes `0061_ai_usage_quota_idempotency.sql`
(renumbered from 0062 after S15 merged as #711).
S17 therefore takes `0062_s17_listing_lifecycle.sql`
(renumbered from 0063 after S16 merged as #712; merged as #713).
S18 therefore takes `0063_s18_offers_complete.sql`
(renumbered from 0064 in merge order after S17).
S19 therefore takes `0064_s19_reels_map.sql`
(renumbered from 0065 in merge order after S18).
S20 therefore takes `0065_s20_seller_dashboard.sql`
(renumbered from 0066 in merge order after S19 merged as #715).
Apply 0051, then 0052, then 0053, then
0054, then 0055, then 0056, then 0057, then 0058, then 0059,
then 0060, then 0061, then 0062, then 0063, then 0064, then
0065 in lexical order before deploying code that reads them;
pre-migration S20 code paths fail soft or answer
`s20_migration_required`, never fabricate analytics.

**Warning -- 0062 is not idempotent:** its KW/BH/OM minor-unit
x10 scaling must run exactly once, in a single maintenance step
together with the S17 code deploy (code first shows those prices
x10 low, migration first shows them x10 high on old code). Never
re-run `0062_s17_listing_lifecycle.sql`: a second run scales
KW/BH/OM amounts x10 again.

## Update 2026-12-30 (combined PRs: phases 5-8; S26 from main, S32b ours)

Owner approved combining remaining phases into three large PRs.
S21 and identity batches claim no migration. S26 therefore takes
`0066_s26_push_token_kind.sql` (S26 push transports: Expo/VoIP/FCM/web
`token_kind` on `push_subscriptions`; renumbered from 0067 in the
phase-6 simulation chain when main through #716 was merged in, and the
simulation copies of 0057-0065 at shifted numbers were dropped in
favour of main's canonical files), and S32b takes
`0067_s32b_free_entities_giveaway.sql` and
`0068_s32b_giveaway_claim_decide.sql` (renumbered from 0068/0069).
The next free number is `0069`; claim it only after checking open PR
file lists. Apply 0066, then 0067, then 0068 in lexical order before
deploying code that reads them.

## Update 2026-12-30 (review-fix integration)
`0069_perf_price_card_indexes.sql` (price-sort/card indexes) and
`0070_phase3_review_car_share_expiry.sql` (car-share expiry; renumbered
from a duplicate 0069). Next free number is `0071`. Apply 0069 then
0070 in lexical order before deploying code that reads them.

## Update 2026-12-30 (U-018/U-038 server dHash + privacy counts)
`0071_server_dhash_privacy.sql` adds `dhash_source`
('server'|'client') and heuristic privacy region counts
(`privacy_faces`, `privacy_plates`) to `media_assets`. Next free
number is `0072`. Apply 0071 before deploying code that reads it;
read/write paths fail open on a pre-0071 D1.

## Update 2026-12-30 (combined U-018/U-038 + P12 gaps)
`0072_u017_report_context_snapshot.sql` (report context snapshot;
renumbered from a duplicate 0071 claimed by both branches). Next free
number is `0073`. Apply 0071 then 0072 in lexical order before
deploying code that reads them.

## Update 2026-12-31 (fraud account-linkage review queue)
`0073_fraud_link_reviews.sql` adds `fraud_link_reviews`: one
human-review row per unordered account pair per country for the
Workers fraud-linkage port (shared phone/canonical e-mail hash,
listing fingerprint, shared photos; kinds/points/counts/ids only,
never raw contact values or hash values, never an auto-ban).
Next free number is `0074`. Apply 0073 before deploying code that
reads it; the three admin link-review routes answer
`503 fraud_link_reviews_not_migrated` on a pre-0073 D1.

## Update 2026-12-31 (listing price history / price insights)
`0074_listing_price_history.sql` adds `listing_price_history`:
trigger-recorded asking-price points (`initial` on priced insert,
`change` only on a real non-null `price_minor` change) plus a
declared `backfill` starting point (current price at migration
time) for already-active priced listings. Re-runnable: a second
run adds nothing. Next free number is `0075`. Apply 0074 before
deploying code that reads it; `GET /api/listings/{id}/price-history`
answers `503 price_history_not_migrated` on a pre-0074 D1.

## Update 2026-12-31 (country isolation gaps II)
`0076_country_isolation_gaps2.sql` adds 74 BEFORE INSERT/UPDATE
isolation triggers (37 table/parent pairs) for user-owned tables
added after the 0030 sweep that had `country_code` + FKs to
country-scoped parents but no trigger (watches, price_alerts,
recent_views, favorite folders/items, compare_sets, giveaway
claims, seller entities/members, share_opens, and peers). Staff
cross-country columns/tables stay unconstrained per 0030. Apply
after 0075, before deploying code that relies on the guarantee;
app writes already carry the actor's own country, so no code
change is required for the migration itself. `0077_interests_stale_alerts.sql` adds onboarding interests and
stale-listing seller nudges. Next free number is `0078`.

## Update 2026-12-31 (backend leftovers sweep)
`0078_freeze_legacy_community_pool.sql` freezes
`coins_community_pool` + `coins_community_pool_ledger` (0015 stake-burn
residue; no code reads/writes them since stakes/burning were removed):
INSERT/UPDATE abort at the DB layer, existing rows stay for audit,
DELETE remains for erasure/owner cleanup. Next free number is `0079`.
Apply 0078 any time after 0015; no code change depends on it.
