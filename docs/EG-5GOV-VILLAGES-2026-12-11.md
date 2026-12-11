# Egypt 5-governorate real village completion (2026-12-11)

Slice following `docs/EG-TEMPLATED-VILLAGES-2026-12-11.md`, which
removed 443 templated village copies in Asyut/Sohag/Aswan/Beni
Suef/Damietta and left the real villages of those governorates
mostly missing. Branch `muse/seo-s1`, overlay-only data change
(`backend/locations_data/EG_overlay.json` + regenerated `EG.json`,
coord provenance JSONs), one test updated/added. No GitHub writes.
The 41 deactivate-only and all merged losers are untouched.

## Method and sources

Village→markaz entries were parsed from the governorate village
lists (fetched 2026-12-11 via the Wikipedia API; era tables
تاريخية/الروك/العثماني/الأسرة العلوية plus the العصر الجمهوري
bullet lists; the قرى اندثرت sections — Asyut 11, Sohag 13, Aswan
43, Damietta 3 — were excluded):

- Asyut: https://ar.wikipedia.org/wiki/قائمة_قرى_محافظة_أسيوط (rev 67483921)
- Sohag: https://ar.wikipedia.org/wiki/قائمة_قرى_محافظة_سوهاج (rev 77703030)
- Aswan: https://ar.wikipedia.org/wiki/قائمة_قرى_محافظة_أسوان (rev 73657909, incl. قرى النوبة الجديدة under نصر النوبة)
- Damietta: https://ar.wikipedia.org/wiki/قائمة_قرى_محافظة_دمياط (rev 69214968)
- Beni Suef: https://arz.wikipedia.org/wiki/قرى_محافظة_بنى_سويف (rev 12922217, village/markaz/population table)

Entries were deduplicated by (normalized village, markaz).
A village was skipped when an active node with the same normalized
Arabic name (name/name_short/aliases, `normalize_arabic`) already
existed inside the same markaz subtree, or when the entry is a
markaz town already present as an adm2. Added villages sit under
their markaz's `قرى مركز X` adm3 unit. Three capital markazes had
no rural unit and got one created, following the
`eg-bns-bns-villages` precedent: `eg-asy-asy-villages` قرى مركز
أسيوط, `eg-shg-soh-villages` قرى مركز سوهاج, `eg-dam-dam-villages`
قرى مركز دمياط (kind `rural_unit`). Node ids are stable:
`<rural-unit-id>-<sha1(governorate|markaz|normalized village)[:8]>`.
`source: wikipedia-village-lists-2026-12-11` on every add, as in
the templated slice.

Coordinates: exact normalized-Arabic-name matches only, ambiguity
refused, mirroring `fill_coords_geonames.py`/`fill_coords_osm.py`
rules — GeoNames (`backend/data/geonames_EG.txt`, populated-place
rows, same-governorate admin1, ≤1 km cluster; then near-parent
tier ≤15 km of the markaz anchor with no rival ≤45 km), then OSM
(`egypt_places.json` from the egypt-261209 extract, place features,
point inside the governorate boundary polygon, ≤50 km of the
markaz anchor, ≤4 km cluster; one alt-name match). Reverse
ambiguity (one source row claimed by two adds, or already owned
by an existing node) was refused: الرياض/ديروط and دشاشة/سمسطا.
Same-governorate spread ambiguity refused: أولاد علي/المنشأة,
نجع حمد/طهطا, الفقاعى/ببا. Per-fill provenance merged into
`backend/data/geonames_gulf_provenance.json` (EG key) and
`backend/data/osm_coords_provenance.json`, keyed by node id.
`confidence` carries the exact-name tier
(`geonames-exact-name-gov-match`, `...-near-parent`,
`osm-exact-name-gov-match[-alias]`); coordinate-less adds keep
`confidence: null`, as the earlier Wikipedia adds did.

`name_en`: sourced from the matched GeoNames/OSM English name
where a coordinate match exists (369 of 895); otherwise a
deterministic transliteration. That follows the existing EG
convention — every pre-existing village node carries a latin
`name_en`, including the legal-list (`wikipedia-admin-units-2018`)
villages whose English names are transliterations — rather than
leaving 526 nodes with an empty/Arabic `name_en`. Transliterated
names were not used for coordinate matching (Arabic exact name
only), so they cannot have pulled in a wrong place.

## Counts

| Governorate | List entries | Added | Skipped existing/town | Coords filled | Coords missing |
|---|---|---|---|---|---|
| Asyut أسيوط | 248 | 231 | 17 | 116 | 115 |
| Sohag سوهاج | 281 | 266 | 15 | 144 | 122 |
| Aswan أسوان | 122 | 114 | 8 | 16 | 98 |
| Beni Suef بني سويف | 222 | 201 | 21 | 71 | 130 |
| Damietta دمياط | 96 | 83 | 13 | 31 | 52 |
| **Total** | **969** | **895** | **74** | **378** | **517** |

Coordinate sources: GeoNames same-governorate 290, GeoNames
near-parent 27, OSM 60, OSM alt-name 1.

Before → after (measured on EG.json):

| | Before | After |
|---|---|---|
| EG nodes | 6286 | 7184 (+895 villages, +3 rural units) |
| Active nodes | 5553 | 6451 |
| Active missing coords | 2132 | 2652 (+517 villages, +3 units) |
| Empty قرى مركز units (5 govs) | 19 | **0** (40 units, all refilled) |

Active village-kind nodes per governorate: Asyut 48→279, Sohag
61→327, Aswan 46→160, Beni Suef 67→268, Damietta 46→129.
Active missing coords per governorate: Asyut 52→168, Sohag
73→196, Aswan 60→158, Beni Suef 61→191, Damietta 46→99. The
missing-coords test locks were raised 2132/2503 → 2652 with the
reason recorded in the test: adding real villages without an
exact-name coordinate source honestly raises the count; no
coordinate was invented to keep the lock green.

### Asyut أسيوط — 231 added, 116 with coords, 115 without

| Markaz | Added | Coords | Missing |
|---|---|---|---|
| أبنوب | 16 | 8 | 8 |
| أبو تيج | 13 | 10 | 3 |
| أسيوط | 28 | 20 | 8 |
| البداري | 18 | 7 | 11 |
| الغنايم | 6 | 2 | 4 |
| الفتح | 23 | 9 | 14 |
| القوصية | 30 | 12 | 18 |
| ديروط | 41 | 19 | 22 |
| ساحل سليم | 16 | 10 | 6 |
| صدفا | 17 | 8 | 9 |
| منفلوط | 23 | 11 | 12 |

### Sohag سوهاج — 266 added, 144 with coords, 122 without

| Markaz | Added | Coords | Missing |
|---|---|---|---|
| أخميم | 12 | 5 | 7 |
| البلينا | 29 | 12 | 17 |
| المراغة | 22 | 15 | 7 |
| المنشأة | 32 | 23 | 9 |
| جرجا | 29 | 18 | 11 |
| جهينة | 14 | 5 | 9 |
| دار السلام | 19 | 7 | 12 |
| ساقلتة | 14 | 5 | 9 |
| سوهاج | 32 | 17 | 15 |
| طما | 34 | 20 | 14 |
| طهطا | 29 | 17 | 12 |

### Aswan أسوان — 114 added, 16 with coords, 98 without

| Markaz | Added | Coords | Missing |
|---|---|---|---|
| أسوان | 12 | 0 | 12 |
| إدفو | 42 | 7 | 35 |
| دراو | 7 | 1 | 6 |
| كوم أمبو | 15 | 4 | 11 |
| نصر النوبة | 38 | 4 | 34 |

### Beni Suef بني سويف — 201 added, 71 with coords, 130 without

| Markaz | Added | Coords | Missing |
|---|---|---|---|
| أهناسيا | 35 | 9 | 26 |
| الفشن | 17 | 5 | 12 |
| الواسطى | 30 | 4 | 26 |
| ببا | 46 | 24 | 22 |
| بنى سويف | 32 | 8 | 24 |
| سمسطا | 21 | 15 | 6 |
| ناصر | 20 | 6 | 14 |

### Damietta دمياط — 83 added, 31 with coords, 52 without

| Markaz | Added | Coords | Missing |
|---|---|---|---|
| الزرقا | 10 | 6 | 4 |
| دمياط | 16 | 2 | 14 |
| فارسكور | 23 | 11 | 12 |
| كفر البطيخ | 4 | 0 | 4 |
| كفر سعد | 30 | 12 | 18 |

## Skipped duplicates (74)

Mostly the markaz towns themselves (أسيوط، ديروط، أخميم، جرجا،
إدفو، فارسكور …) and villages already present: the templated
slice's keepers (العوامر/أبنوب, الكوم الأحمر/البداري, الناصرية
الفتح+فارسكور, بني هلال القوصية+المراغة, الأحايوة شرق/غرب,
الحواويش, العزايزة, بني مجد, الكوم الأحمر/بني سويف), the
GeoNames villages already under الفشن (17) and الواسطى (2), and
كفر البطيخ's existing villages (5). Town entries that are adm2
cities in another markaz were also skipped: السباعية (إدفو list),
السرو/رأس البر/عزبة البرج (Damietta list), أبو سمبل (أسوان list).
One genuine village was skipped on the same rule: أبو سمبل
(نصر النوبة), whose name collides with the Abu Simbel adm2 city —
adding it needs a disambiguation decision, noted below.
العوامر (كفر البطيخ) from the Damietta جمهوري list was added; it
is a real second home of that templated name, and the templated
test's survivor set was updated accordingly.

## Honest remainder

- **517 added villages have no coordinates** (Aswan worst: 98/114 —
  GeoNames rows there mostly lack Arabic alternates and OSM
  Arabic-name coverage is thin). They are real, list-evidenced
  villages; coordinates await an exact-name source, not a guess.
- **العسيرات (Sohag)** has an adm2 node but no قرى مركز unit and
  no villages: ar.wikipedia has no separate village list for it
  (مركز العسيرات redirects to المنشأة), so its villages remain
  under المنشأة exactly as the Sohag list assigns them. Splitting
  them out needs a sourced العسيرات village list.
- **أبو سمبل village (نصر النوبة)** not added (name collision with
  the adm2 city, above). نصر النوبة's town entry likewise maps to
  the existing `eg-asw-nsr` (نصر).
- The lists are historical-era compilations, not a current CAPMAS
  register: villages created/split after the lists' sources, and
  any the lists omit, are still missing; conversely a listed
  village that has since been absorbed into a town would only be
  caught if it already exists as a node. Existing genuine villages
  not in the lists (e.g. under أخميم/البلينا/كفر البطيخ) were left
  as they were, not audited.
- Beni Suef markaz assignment follows the arz table as-is
  (أهناسيا الخضراء under بني سويف, etc.); no cross-check against a
  second Beni Suef list was available in-repo.

## Tests

- `build_locations_data.py --check --country EG` and `--check`
  (all countries): green.
- Locations suite (egypt/core/gulf/sa/osm): 65 passed, including
  new `test_eg_5gov_village_refill` (exact per-governorate adds,
  zero empty قرى مركز units in the five governorates, no
  duplicate village name inside a markaz, latin `name_en`,
  exact-name confidence on every coordinate-bearing add).
- Zero duplicate ids / orphans (script check on EG.json).
- `tools/check_wiring.py`: passed. `tools/check_i18n_guard.py
  --base origin/main`: passed.
