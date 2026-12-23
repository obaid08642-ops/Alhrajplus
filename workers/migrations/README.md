# D1 migrations — numbering decision (2026-12-23)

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
