# Al Jamrah duplicate merge (2026-12-11)

Resolves the probable-duplicate flag from
`docs/BH-OM-COORDS-2026-12-11.md`: `bh-no-al-jamrah` الجمرة /
Al Jamrah vs `bh-no-bani-jamrah` بني جمرة / Bani Jamrah, both adm2
`city` nodes under `bh-no` المحافظة الشمالية (Northern Governorate),
added consecutively in Phase 2B (`sort` 5031/5032, `source:
phase2b-gulf`). The keeper carries the GeoNames point
(26.20972, 50.45972, Banī Jamrah 290287); the الجمرة node had no
coords and alias جمرة, and no children.

## Verdict: duplicate confirmed — merged

الجمرة / Jamrah is an alternate name of the one village بني جمرة,
not a separate settlement. Evidence (web search 2026-12-11,
corroboration only — no coords or text copied into data):

- **GeoNames 290287 is the single feature.** Banī Jamrah
  (Northern Governorate) carries alt names Jamra/Jamrah at
  26.20972, 50.45972 — exactly the keeper's point. GeoNames-derived
  listings show Bani Jamrah / Jamra / Jamrah as three name rows with
  identical coords and population, i.e. one feature under its
  alternate names, not three places.
- **Arabic sources use the names interchangeably for one village.**
  Al-Wasat (18 Dec 2008), quoting «البحرين درة الخليج» p.387:
  «قرية جمرة أو بني جمرة» ("the village of Jamra, or Bani Jamra"),
  located SW of Diraz, ~1 mile from Budaiya port. The Bahrain-history
  village pages treat بني جمرة as the village (west of Manama,
  northern region; bordered by Diraz N, Al Qurayyah S, Markh E,
  Budaiya W) and discuss الجمرة only as the name's etymology/tribal
  root — never as a neighbouring place.
- **No separate Al Jamrah anywhere.** Searches for `"Al Jamrah"
  Bahrain village`, `"قرية الجمرة" البحرين`, `الجمرة البحرين قرية
  المحافظة الشمالية`, and `"Jamrah" Bahrain populated place` return
  only Bani Jamra material (plus unrelated Jamalah جمالة). Northern
  Governorate settlement lists (EN/AR Wikipedia) contain Bani Jamra
  once and no Al Jamrah/Jamrah entry beside it. Official usage
  likewise names only Bani Jamrah (e.g. Bahrain Authority for Culture
  and Antiquities, Bani Jamrah Naseej Factory).
- **Same place, same point.** EN/AR Wikipedia put Bani Jamra at
  26.21139, 50.45972 (GeoNames id 290287 in the AR infobox),
  ~0.2 km from the keeper's GeoNames point — one village, west of
  Manama and east of Budaiya, in the Northern Governorate, known for
  traditional weaving. Nothing places a second Jamrah settlement
  elsewhere in the governorate.

So the الجمرة node is the Phase 2B seed listing the village twice:
once under its full name بني جمرة and once under the short/alt form
الجمرة (cf. GeoNames alt Jamrah). Keeping both would offer users
two picker entries for one village, one of them pin-less.

## Action (existing EG/SA dedup pattern, overlay-only)

`backend/locations_data/BH_overlay.json` + regenerated `BH.json`:

- `update["bh-no-al-jamrah"] = {"merged_into": "bh-no-bani-jamrah"}`
  and `bh-no-al-jamrah` added to `deactivate` (id retained, never
  deleted; parent unchanged for dual-read).
- Loser spellings preserved as keeper aliases:
  `["الجمرة", "جمرة", "Al Jamrah", "Jamrah", "Jamra"]` on
  `bh-no-bani-jamrah` (its coords/confidence untouched).
- No children to reparent; no provenance change (the GeoNames
  provenance entry already belongs to the keeper).

Listing safety verified against `locations_core`: `city=الجمرة`,
`city=جمرة`, `city=بني جمرة`, `location_id=bh-no-al-jamrah`, and
`city_id=bh-no-al-jamrah` all resolve to `bh-no-bani-jamrah`
(region `bh-no`); the keeper's `location_filter_clause` includes
the loser id in `location_path_ids` and all loser names in the
legacy `city` name set, so listings stored under الجمرة keep
matching.

## Counts / verification

- BH nodes 80 (unchanged); active 77 → 76 (−1 merged loser);
  active missing coords 6 → 5. Remaining BH missing:
  `bh-ca-khamis`, `bh-mu-halat-bu-maher`, `bh-so-buhair`,
  `bh-so-hajiyat`, `bh-ca-02-sitra-industrial` (all documented in
  `docs/BH-OM-COORDS-2026-12-11.md`).
- `build_locations_data.py --country BH` regenerated;
  `--check` green for all 7 countries.
- `tests/test_locations_gulf.py` 8 passed;
  `tests/test_locations_core.py` 25 passed.

## Sources

- https://en.wikipedia.org/wiki/Bani_Jamra
- https://ar.wikipedia.org/wiki/%D8%A8%D9%86%D9%8A_%D8%AC%D9%85%D8%B1%D8%A9
- https://en.wikipedia.org/wiki/Northern_Governorate
- https://www.alwasatnews.com/news/171566.html
  («قرية جمرة أو بني جمرة», quoting «البحرين درة الخليج»)
- https://history.dilmun.bh/villages-bahrain/%d9%82%d8%b1%d9%8a%d8%a9-%d8%a8%d9%86%d9%8a-%d8%ac%d9%85%d8%b1%d8%a9/
- http://www.fallingrain.com/world/BA/18/
  (Bani Jamrah / Jamra / Jamrah — identical coords/population rows)
- https://www.getamap.net/maps/bahrain/al_mintaqah_ash_shamaliyah/1/
- https://culture.gov.bh/en/authority/infra_projects/BaniJamrahNaseejFactory/
