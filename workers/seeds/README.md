# Seed packs (categories / locations / synonyms)

Per-country import format v1, generated from the committed repo data
(`backend/taxonomy.py` + `backend/locations_data/`) — never hand-edited,
never invented. A clean D1 initializes from the repo alone (S05):

    # 1. migrations (wrangler d1 migrations apply <DB>)
    # 2. countries (committed, idempotent):
    wrangler d1 execute <DB> --file workers/seeds/countries.sql
    # 3. per-country packs (each also carries its country row, so a
    #    single pack loads standalone; upserts are idempotent):
    python3 workers/scripts/generate_seed.py \
      --backend backend --out /tmp/seed-sql --format sql --now-ms <epoch-ms>
    wrangler d1 execute <DB> --file /tmp/seed-sql/EG.sql   # per country

Verified by `workers/test/posting-categories-cities-seed-s05.test.mjs`:
all migrations + countries + EG/SA packs on an empty DB, re-applied,
then meta/countries, the category tree, city search and publishing
in both countries.

    python3 workers/scripts/generate_seed.py \
      --backend <legacy-repo>/backend --out workers/seeds/generated
    python3 workers/scripts/generate_seed.py --check workers/seeds/generated/EG.json
    python3 workers/scripts/generate_seed.py \
      --backend <legacy-repo>/backend --out /tmp/seed-sql --format sql --now-ms <epoch-ms>

- Categories come from `backend/taxonomy.py` (21 mains + subcategories),
  Arabic labels resolved per country (`AR_COUNTRY_OVERRIDES`): bicycles
  is سياكل in SA/AE/KW/QA/BH/OM and دراجة (عجلة) in EG; country-scoped
  subcategories (plates/falcons Gulf-only, buffalo EG-only) are omitted
  where not visible. Field schemas ride in `attrs_schema`.
- Locations read `backend/locations_data/<CC>*.json` seed parts ONLY.
  The seed is final: `build_locations_data.py` already applied the
  overlay (add/update/deactivate) when rendering it, so the overlay is
  a build input and is NEVER re-applied by this generator (re-applying
  overwrote final fields with raw add rows). Part manifests are strict
  (canonical sequence, no missing/stale parts, missing seed = error,
  unknown keys = error), mirroring `locations_core._read_parts`.
  Inactive nodes stay with `is_active=0` so parent FKs resolve.
- Location rows preserve the full legacy fields: full `name_ar`/`name_en`
  plus `name_short_ar`/`name_short_en`, `kind`, `aliases`,
  `merged_into_id`, `former_parent_id`, `former_grandparent_id`,
  `needs_parent`, `population`, `source` (migration
  `0026_locations_completeness.sql` adds the columns). Levels are the
  real seed levels: `adm1` region/governorate, `adm2` city, `adm3`
  district, `city` EG village only. Listing `city_id` is therefore an
  `adm2` id; `district_id` is the optional `adm3`/village under it and
  `region_id` is derived server-side from the city parent.
- Validation (generator `--check` and `validateSeedPack` in
  `src/discovery.mjs`, exact mirrors): unique ids/slugs, parents inside
  the pack (hence same country), acyclic trees, hierarchy
  (adm1 root; adm2 under adm1 or declared `needs_parent` orphan;
  adm3/district under adm2; village under adm3), country id prefix,
  `slug == id`, coordinates paired and never (0,0), `is_active` in
  {0,1}, integer `sort_order`, non-empty `name_en`, merged/former
  targets inside the pack (merged loser inactive, keeper active),
  active child of an active parent, Arabic labels present.
  Documented exception: 1,174 EG nodes carry legacy governorate-head
  ids (`lux-`, `shr-`, `mat-`, …) instead of `eg-`; the explicit head
  list lives in both validators, and any foreign prefix or new head
  still fails. All seven packs are built and validated (including
  global location/category id uniqueness) before any file is written.
- SQL upserts are country-guarded
  (`... ON CONFLICT(id) DO UPDATE SET ... WHERE locations.country_code = excluded.country_code`,
  same for categories): a pack can never overwrite another country's
  row. Merged/former links are stamped in a second UPDATE pass so FK
  order cannot abort the load. Generated packs/SQL are reproducible deploy artifacts (source data and
generator are committed), loaded with `wrangler d1 execute` after
migrations and `countries.sql`; they are not committed.
- Synonyms are per-country dialect variant groups from the taxonomy,
  normalized with the same Arabic folding as search.

## Expected location counts (regression guard, counted 2026-12-22)

Active nodes per level; total = active + inactive. Verified by
`count-locations.py --backend <backend> --packs <generated-dir>`
(exit 0, pack id sets exactly equal to the legacy seed id sets):

| country | adm1 | adm2 city | adm3 district | city village | active | inactive | no coords |
|---|---|---|---|---|---|---|---|
| EG | 27 | 266 | 679 | 5,481 | 6,453 | 733 | 2,566 |
| SA | 5 | 182 | 2,787 | 0 | 2,974 | 49 | 331 |
| AE | 7 | 38 | 167 | 0 | 212 | 3 | 21 |
| KW | 6 | 124 | 8 | 0 | 138 | 16 | 17 |
| QA | 8 | 75 | 21 | 0 | 104 | 11 | 22 |
| BH | 4 | 59 | 13 | 0 | 76 | 4 | 5 |
| OM | 11 | 63 | 41 | 0 | 115 | 4 | 7 |
