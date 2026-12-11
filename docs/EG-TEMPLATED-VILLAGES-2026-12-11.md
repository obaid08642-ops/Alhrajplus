# Egypt templated قرى مركز village copies (2026-12-11)

Slice 1/3 of the Alhrajplus locations batch. Branch `muse/seo-s1`,
overlay-only data change (`backend/locations_data/EG_overlay.json` +
regenerated `EG.json`), one resolver fix in `backend/locations_core.py`,
one test. No GitHub writes.

## What was wrong

`قرى مركز X` (adm3 rural unit) children in five governorates were two
identical replicated 13-village lists, not real village lists:

- **List A** under 20 markazes exactly (Asyut ×10, Aswan ×3, Beni Suef
  ×4, Damietta ×3) plus partial copies (دراو +عزبة خشبة, أبو سمبل 9/13,
  نصر النوبة 9/13, الواسطى and الفشن appended after genuine villages):
  الحجازية، الحساينة، الرحمانية، الشيخ هارون، الصياد، العوامر،
  الكوم الأحمر، المنشأة، الناصرية، النوبارية، بنى هلال، ديروط، سحاري.
- **List B** under 8 Sohag markazes exactly plus البلينا (13+3) and
  أخميم (6 of 13 mixed into a semi-genuine list): أبو خرصاف،
  الأحايوة شرق/غرب، الحواويش، الشيخ عبادة، العزايزة، العوامر،
  العيساوية، الكوامل، المنشأة، بنى مجد، دير الجرجوس، ساقلته.

In-scope copies (active, under a قرى مركز parent, in the five
governorates): **443**. The two same-name nodes in Qena (الكوم الأحمر
under فرشوط, الصياد under نجع حمادي) are genuine and untouched — the
latter is a keeper below.

## Counts

| | Before | After |
|---|---|---|
| EG nodes | 6279 | 6286 (+7 evidenced adds) |
| Active nodes | 5979 | 5553 (−433 deactivated, +7 adds) |
| Active missing coords | 2503 | **2132** |
| Merged losers (`merged_into`) | 26 | 418 (+392) |
| Templated copies kept in place | — | 10 |
| Deactivate-only (no evidenced home) | — | 41 |

`build_locations_data.py --check --country EG` green. Every merged
loser verified: resolves by `location_id`, `district_id`, stale full
id chain (incl. cross-governorate), and keeper filter includes the
loser id; no active children orphaned; zero duplicate ids/orphans.

## Evidence per village (24 names)

Sources: ar.wikipedia governorate village lists (قائمة قرى محافظة
أسيوط/سوهاج/أسوان/دمياط, arz قرى محافظة بنى سويف — village→markaz
tables), in-repo GeoNames dump `backend/data/geonames_EG.txt`, OSM
extract `egypt_places.json` (11,579 places), targeted web search.
Absence claims are against those comprehensive per-governorate lists
plus exact-name GeoNames/OSM searches.

| Village | Copies | Evidenced real home(s) | Action |
|---|---|---|---|
| الحجازية | 25 | الحسينية، الشرقية (wiki + GeoNames 355387, existing node) | merge 25 → `eg-gn355387` |
| الحساينة | 25 | شبين القناطر، القليوبية (existing wikipedia-admin-units node) | merge 25 → `eg-p9-f0c641d334` |
| الرحمانية | 25 | markaz town, البحيرة (OSM/GeoNames point = adm3) | merge 25 → `eg-bhr-15-01` |
| الشيخ هارون | 26 | مركز أسوان (news: قريتا الشيخ هارون والسيل الريفي بمركز أسوان) + مركز بني سويف (Masrawy) | keep أسوان copy, add بني سويف keeper, merge 25 (Beni Suef copies → بني سويف keeper) |
| الصياد | 25 | نجع حمادي، قنا (wiki; existing genuine copy there) | merge 25 → `eg-qen-nag-002-013` |
| العوامر | 35 | أبنوب، أسيوط (Asyut list; GeoNames point 5 km from أبنوب, existing copy carries it). Also كوم حمادة/جرجا قبلي+بحري/كفر البطيخ variants | keep أبنوب copy, merge 34 |
| الكوم الأحمر | 25 | البداري، أسيوط (Asyut list) + مركز بني سويف (Beni Suef list, pop. 14,258) + فرشوط/منوف/شبين القناطر | keep البداري, add بني سويف keeper, merge 24 |
| المنشأة | 35 | markaz town, سوهاج (OSM/GeoNames) | merge 35 → `eg-shg-mns-001` |
| الناصرية | 26 | الفتح، أسيوط (Asyut list + OSM village point) + فارسكور، دمياط (Damietta list; GeoNames point by كفر سعد) + 5 other governorates | keep both, merge 24 (Damietta copies → فارسكور) |
| النوبارية | 24 | البحيرة (النوبارية الجديدة/مركز النوبارية; GeoNames node under وادي النطرون) | merge 24 → `eg-gn408919` |
| بنى هلال | 23 | القوصية، أسيوط (Asyut list) + المراغة، سوهاج (Sohag list; GeoNames 359242) | keep القوصية, add المراغة keeper w/ coords, merge 22 |
| ديروط | 23 | markaz town, أسيوط (OSM/GeoNames) | merge 23 → `eg-asy-drw-001` |
| سحاري | 23 | **none found** — absent from all five lists, GeoNames, OSM, web (nearest: صحاري سيتي، مركز أسوان) | deactivate 23, no keeper |
| أبو خرصاف | 9 | **none found** — absent everywhere (nearest: أبو خرص، أبو تيج) | deactivate 9, no keeper |
| الأحايوة شرق | 9 | أخميم، سوهاج (Sohag list; GeoNames 445218) — no copy existed under أخميم | add أخميم keeper w/ coords, merge 9 |
| الأحايوة غرب | 9 | المنشأة، سوهاج (Sohag list; GeoNames 361635) | keep المنشأة copy, merge 8 |
| الحواويش | 10 | أخميم، سوهاج (Sohag list; GeoNames 361173) | keep أخميم copy, merge 9 |
| الشيخ عبادة | 9 | ملوي، المنيا (OSM/GeoNames 359989, existing node) | merge 9 → `eg-gn359989` |
| العزايزة | 10 | الغنايم، أسيوط (Asyut list; GeoNames 361492 adm1=Asyut — the طما copy carried its coords) | add الغنايم keeper w/ coords, merge 10 |
| العيساوية | 9 | المنشأة، سوهاج (news: قرية العيساوية دائرة مركز المنشاة; روافع العيساوية same markaz). Also نجع العيساوية أسيوط, العيساوية شرق أخميم | keep المنشأة copy, merge 8 |
| الكوامل | 10 | الكوامل قبلي، المنشأة + الكوامل بحري، مركز سوهاج (Sohag list/wiki) | keep المنشأة copy (قبلي), merge 9 |
| بنى مجد | 9 | منفلوط، أسيوط (Asyut list; GeoNames 359214) | add منفلوط keeper w/ coords, merge 9 |
| دير الجرجوس | 9 | **none found** — absent everywhere (nearest: دير الجرنوس، مغاغة) | deactivate 9, no keeper |
| ساقلته | 10 | markaz town, سوهاج (GeoNames 349600) | merge 10 → `eg-shg-saq-001` |

Adds (7): `قرى مركز بني سويف` adm3 (markaz had no rural unit) + its
الكوم الأحمر/الشيخ هارون villages, and the four coord-bearing keepers
above (العزايزة/بنى مجد/الأحايوة شرق/بنى هلال-المراغة, GeoNames
coords, `source: geonames`).

Multi-home names (الناصرية/الكوم الأحمر/الشيخ هارون/العوامر): every
evidenced copy inside the five governorates was kept; fabricated
copies merge into the same-governorate keeper where one exists, else
the primary keeper — a fabricated listing resolves to a real place of
that name rather than `location_inactive`.

## Resolver fix (`locations_core.py`)

Cross-governorate merges exposed a bug in `_merged_excuses`: it tested
`ancestors(loser)[1:]`, but `ancestors()` is root-first, so the adm1
ancestor was excluded and a stale full chain naming the loser's
original governorate raised `location_parent_mismatch` (264 of the
392 new losers). Fixed to `ancestors(loser)[:-1]` (all original
ancestors, excluding the loser itself). A wrong chain naming the
keeper directly still mismatches (no named loser witnesses it).

## Honest remainder

- **41 deactivate-only nodes** (سحاري ×23, أبو خرصاف ×9, دير الجرجوس
  ×9): no evidenced home anywhere; likely corruptions of صحاري/أبو
  خرص/دير الجرنوس, but that is a guess, so no `merged_into`. A stale
  listing referencing one raises `location_inactive` instead of
  resolving — accepted trade-off vs. inventing a keeper.
- **Empty قرى مركز units**: 17 rural-unit adm3 nodes in the five
  governorates now have zero active village children (e.g. قرى مركز
  دار السلام/طهطا/طما/ديروط/الزرقا). Left active — deactivating would
  break stale chains naming them, and village completion should
  refill them from the same governorate lists. Their real villages
  are mostly missing from EG entirely (e.g. Damietta has 85 villages,
  فارسكور alone 24; only الناصرية is present).
- **Variant villages not added**: الكوامل بحري (مركز سوهاج), العوامر
  قبلي/بحري (جرجا), العوامر (كفر البطيخ), روافع العيساوية, العيساوية
  شرق (أخميم) — evidenced but outside the templated-copy scope.
- **ديروط seed adm3 under مدينة أسيوط** (`eg-asy-asy-422a9d15`) is the
  same duplicate class but not a قرى مركز copy; left for a dedup slice.
- **دير الجرنوس node sits under العدوة** (`eg-gn358284`, GeoNames
  parent-inferred) while Wikipedia places it in مغاغة — reparenting
  candidate, not touched here.
- أخميم/البلينا/الواسطى/الفشن genuine village children were not
  audited beyond the templated names.

## Tests

- `test_locations_egypt.py::test_eg_templated_village_copies_removed`
  — exact survivor set (16) under قرى مركز parents in the five
  governorates, no-home names absent, sample loser resolution,
  missing-coords lock ≤ 2132.
- Locations suite (egypt 9, core/gulf/sa/osm 56): all passing.
