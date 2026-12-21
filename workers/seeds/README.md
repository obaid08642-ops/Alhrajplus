# Seed packs (categories / locations / synonyms)

Per-country import format v1, generated from the legacy repo data —
never hand-edited, never invented:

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
- Locations merge `backend/locations_data/<CC>*.json` seed parts +
  overlay (add/update/deactivate); inactive nodes stay with
  `is_active=0` so parent FKs resolve.
- Synonyms are per-country dialect variant groups from the taxonomy,
  normalized with the same Arabic folding as search.
- Validation (generator `--check` and `validateSeedPack` in
  `src/discovery.mjs`): unique ids/slugs, parents inside the pack
  (hence same country), acyclic trees, coordinate ranges, Arabic
  labels present. Generated packs/SQL are deploy artifacts, loaded
  with `wrangler d1 execute` after migrations; they are not committed.
