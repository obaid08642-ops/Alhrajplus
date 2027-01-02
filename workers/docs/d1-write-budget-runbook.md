# D1 write-budget runbook: reset / export / import (2027-01-02)

Free-plan D1 caps are **account-wide per UTC day**: 5M rows read,
**100k rows written**. Staging and production databases share the
same budget — there is no per-database allowance.

## What happened 2027-01-02

146,362 rows written / 100k cap: a production reset/import and a
staging reset/import ran in the same UTC day. Each full import
(seed packs + taxonomy_options 20,148 rows + locations ~10,892 +
categories/countries/synonyms across countries, plus index
maintenance counted per row) costs tens of thousands of written
rows; two of them in one day exceed the cap and every later write
that day fails account-wide, production included.

## Hard rules

1. **Never reset/import production and staging in the same UTC
   day.** One environment per UTC day, production first if both
   are pending; staging waits for the next UTC midnight.
2. **Budget before starting.** Estimate written rows =
   imported rows x (1 + number of indexes on the table). Keep the
   day's planned total (import + normal app writes + cron) under
   ~70k, leaving headroom for live traffic. If the estimate does
   not fit, split the import across UTC days by table/country.
3. **Export is reads, import is writes.** `wrangler d1 export`
   spends rows-read; the restore/import spends rows-written.
   Do not export+import "just to check" — verify with
   `wrangler d1 migrations list` and targeted SELECTs instead.
4. **Check the day's usage first** (Cloudflare dashboard D1
   analytics / GraphQL) before any bulk write; if the day is
   already >50% spent, defer the import.
5. **Migrations with big seeds count too** (e.g. 0080 taxonomy
   seed = 20,148 rows + index writes per database). Apply to
   staging and production on different UTC days when the seed is
   large, same as rule 1. Index creation scans (rows read) but
   also writes index entries.
6. **Never re-apply a data migration to "be safe"** — re-running
   an import doubles the write spend (and some migrations are
   not idempotent for data, e.g. 0062 price scaling). Verify
   applied state first; applied set is a live fact.
7. If the cap is hit anyway: stop all bulk work, let live writes
   fail clean (503 + Retry-After paths exist), wait for UTC
   midnight. Do not retry imports in a loop — each partial retry
   spends more of a budget that is already gone.

## Pre-import checklist (copy into the task/PR)

- [ ] UTC date and current rows-written today recorded
- [ ] Only ONE environment (prod OR staging) importing today
- [ ] Estimated written rows (rows x (1+indexes)) < remaining
      budget minus 30k live-traffic headroom
- [ ] Backup/export taken (reads budgeted separately)
- [ ] Applied-migration state verified on the target, not assumed
- [ ] Post-import verification uses targeted SELECTs, not a
      second import or full-table scans
