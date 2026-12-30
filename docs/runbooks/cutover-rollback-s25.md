# Runbook: production cutover + rollback (S25, U-067)

Supersedes the phase-9 sketch in `workers/docs/cutover-runbook-ar.md`
for the data side. Every step marked OWNER needs Ahmed: account
access, secret planting, the cutover window, and the seed-vs-migrate
decision. Nothing here runs against production from an agent session.

## Decision still open (OWNER): seed vs migrate

| | A. Fresh seed | B. Legacy migrate |
|---|---|---|
| Tool ready | `workers/tools/s25/seed-sellers.mjs` (deterministic EG/SA seed sellers+listings, `is_seed` marked, SQL emitted for review, never auto-applied) | `workers/tools/migration/migrate.py` (dry-run default, per-collection counts + SHA-256, quarantine report; refuses production-looking sources) |
| Data | clean, small, obviously seed (data-quality scan finds it) | real legacy users/listings/photos, pollution included until quarantined |
| Risk | empty-market feel until real sellers arrive | demo/test + country/currency pollution must be quarantined first; photo sample must be eyeballed |
| Reversal | one quarantine run removes the seed | restore pre-cutover backup |

Prepared either way: counts + sample for both sides are produced by
the tools before the window; the choice itself is not made here.

## Before the window

1. Fresh backup + verified restore drill (backup-restore runbook).
2. Data-quality report on a copy:
   `node workers/tools/s25/data-quality.mjs --db copy.sqlite`
   — demo/test, bad country/currency, cross-country city/category,
   FK orphans, with totals. OWNER reviews the report.
3. Quarantine on staging copy (`--apply`), re-scan: zero findings in
   the applied classes, staff untouched, payloads preserved in
   `s25_quarantine`.
4. Env disposition check green:
   `node workers/tools/s25/env-disposition-check.mjs`
   (names only; OWNER plants secret values via `wrangler secret put`).
5. Bindings/cache diff recorded: D1/KV/R2/queues/DO/crons and
   `[cache] enabled=true` before vs after.

## Window (OWNER present)

1. Announce maintenance; freeze writes on the old system (reads up).
2. Final backup; verify manifest.
3. Apply chosen data path (seed SQL or migration SQL) to production
   D1; apply pending migrations first, in number order.
4. Verify: table counts vs report, FK check empty, FTS MATCH sample,
   one listing per country visible, media manifest verify `ok`.
5. Deploy Worker + web; smoke: health, browse EG+SA, login, post,
   chat, admin. Any failure → rollback, no fixing on live.

## Rollback (rehearsed on staging before the window)

1. Repoint routing to the previous Worker version / old system
   (minutes; previous version stays deployed until cutover is proven).
2. Writes made on the new system during the window are exported and
   reviewed by hand before any second attempt — never silently merged.
3. Restore D1/R2 from the pre-window backup only if the new data is
   corrupt; verify manifest diff zero before serving from it.
4. Record cause; fix on staging; re-drill; new window.

## After

- Old system read-only for at least two weeks.
- Daily backup schedule + failure alert confirmed running (OWNER).
- DLQ depth alert set in Cloudflare dashboard (OWNER).
