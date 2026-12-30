# Runbook: scheduled backup + restore (S25, U-066)

Tools: `workers/tools/s25/backup-restore.mjs` (D1/SQLite dump +
manifest + verified restore), `workers/tools/s25/r2_manifest.py`
(media manifest/checksums), `workers/tools/s25/restore-drill.mjs`
(full local drill). Background and the proven export caveats:
`workers/docs/staging-backup-restore-2026-12-29.md`.

## What a complete backup contains

- D1: every regular table (schema+data), FTS5 virtual tables
  (`listings_fts`, `listings_fts_kw`, vocab) with rows, all named
  indexes, all triggers, views — in restore-safe order, one SQL file.
- Manifest JSON: per-table row counts + SHA-256, object counts,
  dump SHA-256/bytes, integrity + FK verdicts.
- R2: object manifest (key, bytes, SHA-256) from a mirror, or a
  bucket listing recorded for later diff (ETags labelled untrusted).

A backup without its manifest, or whose dump hash differs from the
manifest, is refused by `restore`. Restore always targets a NEW
database/file and ends with a zero-diff manifest comparison.

## Schedule (owner activates; code cannot schedule itself)

| Layer | Cadence | Where | Retention |
|---|---|---|---|
| D1 export (table-scoped recipe below) + sqlite_master DDL capture | daily | owner cron / CI schedule with account token | 14 daily, 8 weekly, 12 monthly |
| R2 mirror + manifest | daily | same job, separate bucket/account | same |
| Restore drill into staging | monthly | `restore-drill.mjs` locally + staging restore | report kept with backup |
| Failure alert | every run | non-zero exit → owner email | — |

RPO = 24h at daily cadence (D1 Time Travel/PITR, if the owner
enables it, is a second layer, not a substitute for an off-account
copy). RTO is measured by each drill; do not quote an unmeasured RTO.

## Production D1 export recipe (owner account step)

1. List tables from `sqlite_master`; export with `dump_options.tables`
   = every table EXCEPT `listings_fts*` (plain export fails on FTS5).
2. Capture `sqlite_master` DDL for virtual tables, triggers, named
   indexes (the export omits them — 242 triggers / 346 indexes at
   S25 drill schema).
3. Download, record bytes + SHA-256, store outside git and outside
   the production account. A dump contains user data: encrypt at
   rest, least-privilege read, never a public link.
4. Build the manifest from the downloaded SQL by restoring it into a
   scratch file with `backup-restore.mjs restore` against a manifest
   generated at export time, or `verify` an existing one.

## Restore (staging first, always)

1. Pick the newest backup whose manifest verifies.
2. `node workers/tools/s25/backup-restore.mjs restore --dump dump.sql
   --manifest manifest.json --db restored.sqlite` — must print
   `"diffs": []`, integrity `ok`.
3. Import into staging D1 (prepend `PRAGMA foreign_keys=OFF;`, then
   FTS virtual tables, triggers, indexes — order in the dump already
   does this), re-run counts/FK/FTS MATCH checks.
4. Restore media from the mirror; `r2_manifest.py verify` must be
   `ok: true` before media is declared recovered.
5. Only then point production at it, per cutover runbook. Any diff =
   stop, keep the old system serving, diagnose on staging.

## Local drill (no account needed)

`node workers/tools/s25/restore-drill.mjs` — builds the full schema
from all migrations, seeds EG/SA rows + planted pollution, and
proves backup/restore/FTS/trigger/tamper-refusal/quarantine/R2
erasure-diff. Run before every release that touches schema.
