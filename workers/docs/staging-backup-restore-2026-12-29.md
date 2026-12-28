# Staging + backup/restore runbook (2026-12-29, slice A)

Proven live 2026-12-29 against the shaary.net Cloudflare account.
No production data was modified; production Worker was not deployed
by this slice.

## Staging resources (separate from production)

- Worker: `shaary-api-staging` at
  `https://shaary-api-staging.shaary.workers.dev`
  (`wrangler deploy --env staging`, workers.dev only, no custom
  domain, no production routes). Deployed and health-verified
  2026-12-29 with this slice's code pre-merge; queue consumer
  attached to `shaary-jobs-staging`.
- D1: `shaary-staging`, KV: `shaary-cache-staging`,
  R2: `shaary-media-staging`,
  Queues: `shaary-jobs-staging` + `shaary-jobs-staging-dlq`.
- Bindings/vars live in `wrangler.toml` under `[env.staging]`.
- Secrets are per-script. Plant staging-only values for
  `SESSION_SIGNING_KEY`, `CRON_SECRET`, `ADMIN_EMAIL`,
  `ADMIN_PASSWORD`. NEVER copy production provider secrets
  (Resend, social, TURN, R2 S3 keys, Telegram) into staging:
  staging must fail closed on those integrations, and seller proof
  uses supplied staging tokens instead of real email/social.

## Backup (production D1 -> SQL file)

Plain D1 export FAILS on this database:
`cannot export databases with virtual tables (like FTS5)`
(`listings_fts`, `listings_fts_kw`). The working recipe:

1. List tables from `sqlite_master`; export with
   `dump_options.tables` = every table EXCEPT `listings_fts*`
   (virtual tables + their shadow tables).
2. Poll the export until `complete`, download the signed URL
   (resumable download; the dump is ~18 MB at zero listings).
3. Record byte size + sha256 with the backup. Store backups
   outside git; a dump contains user data once users exist.

Caveat proven by the drill: the table-scoped export contains
schema + data for the listed tables, but NOT triggers
(235 in production), NOT named indexes, and NOT the FTS
virtual tables (only autoindexes from UNIQUE constraints). A restore is
only complete after step 3 below.

## Restore (SQL file -> fresh D1), as drilled into shaary-staging

1. Prepend `PRAGMA foreign_keys=OFF;` (the dump's
   `defer_foreign_keys` alone fails D1 import with an FK error).
2. Import via the D1 import API (init -> upload -> ingest -> poll).
3. Re-apply DDL the export omitted, taken from the source
   database's `sqlite_master`: the 2 FTS virtual tables first,
   then all triggers, then all named indexes
   (`CREATE ... IF NOT EXISTS`). Drill applied 237/237
   virtual-table+trigger statements with zero failures.
4. Verify: table/index/trigger counts match source,
   `PRAGMA foreign_key_check` is empty, and row counts match
   (drill: countries 7, categories 1572, locations 10892,
   users 0, listings 0, migrations 47).

## TURN egress guard proof

- Inputs live in production: `CLOUDFLARE_ACCOUNT_ID` var +
  `TURN_ANALYTICS_API_TOKEN`, `TURN_KEY_ID`, `TURN_KEY_API_TOKEN`
  secrets (names verified via API; values never read).
- Usage query (`callsTurnUsageAdaptiveGroups`) returns cleanly;
  egress was 0 bytes for 2026-12 at drill time.
- After this slice merges + deploys, an admin can prove the guard
  in-Worker without a call: `GET /api/admin/ops/turn-status`
  returns `guard_state`, `usage_bytes`, `limit_bytes` (995 GB)
  and configuration booleans. It never mints credentials.
- Still unproven: a real two-device call relaying through TURN
  (needs devices; owner/device step).

## Auto-approve

`LISTING_AUTO_APPROVE=on` (production + staging vars): a listing
activates instantly only when risk level is `low`, it carries zero
moderation flags, and the AI moderation pass ran clean
(score < 0.6). Everything else waits in `pending_review` for a
human. Set the var to anything else to return to manual review
with no code change. See `src/auto-approve.mjs`.

## Seller proof on staging (2026-12-29)

Seeded staging-only seller + admin users and session tokens
(staging signing key, generated for staging, never production),
then `scripts/seller-e2e.mjs` against the staging host:
health, countries, browse, create listing (201), in-mine,
detail, admin reject, seller sees rejection, cleanup delete
all PASS. Two honest non-passes: `auth-providers` reports
`email_otp=false` on staging by design (no Resend secret copied),
and the created listing stayed `pending_review` because
auto-approve requires the AI pass to run clean and staging has
no AI key -- fail-closed working as designed. Production has
the AI provider configured, so clean low-risk listings activate
there once this slice merges and deploys.
