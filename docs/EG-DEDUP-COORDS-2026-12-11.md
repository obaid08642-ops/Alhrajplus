# Egypt dedup + OSM coordinates slice (2026-12-11)

Slice 1 of the Alhrajplus locations batch. Branch `muse/seo-s1`,
overlay-only data change (`backend/locations_data/EG_overlay.json` +
regenerated `EG.json`, provenance in
`backend/data/osm_coords_provenance.json`) plus two matcher guards in
`backend/fill_coords_osm.py` and a merged-loser stale-chain excuse in
`backend/locations_core.py`. No GitHub writes.

Source extract was still on disk, no re-download:
`~/workspace/alhraj-audit/osm-scratch/egypt-261209.osm.pbf` (172 MB)
and its extracted `egypt_places.json`. Gulf dry-runs against
`gcc_places.json` accept 0 new fills under the matcher changes.

## Counts

| | Before | After |
|---|---|---|
| EG nodes | 6279 | 6279 (ids never deleted) |
| Active nodes | 6005 | 5979 (−26 merged losers) |
| Active missing coords | **2603** | **2503** (−26 losers, −74 fills) |
| EG OSM provenance fills | 178 | 252 |
| Reverse-ambiguous claimants | 152 | 61 (converged re-run accepts 0) |

Missing by level after: city 2093, adm3 378, adm2 32.
Zero duplicate ids, zero orphans (parent of every non-adm1 node
exists), `build_locations_data.py --check` green for all countries.

## Dedup merges (26 losers, `merged_into` + deactivate)

Keeper is always an active adm3/city node (district slot), loser
spellings preserved as keeper aliases, no loser has active children
(the one exception, كفر شكر under القناطر, had a كفر شكر البلد child
that is itself merged into the keeper's identical child).

- **Seed-data districts under the capital city** duplicating a real
  markaz town (8): البدرشين (under الجيزة), سنورس + طامية (under
  الفيوم), بسيون (under طنطا), كوم أمبو (under أسوان, keeper
  كوم أمبو الأول), رأس البر (under دمياط), إسنا (under الأقصر),
  السقالة (under الغردقة adm2, keeper the master city node under
  قسم أول الغردقة), الشيخ زايد الإسماعيلية (seed adm3).
- **Cross-branch copies** where a namesake adm2/adm3 chain exists
  (13): باب اللوق (الدرب الأحمر copy → وسط البلد), الوايلي (شبرا
  copy), منشأة ناصر ↔ الدويقة cross copies (2), فايد / القنطرة شرق /
  القنطرة غرب city copies under ثالث الإسماعيلية → their own markaz
  districts (3), الشيخ زايد city copy under مركز فايد (OSM point is
  north of Ismailia city; فايد is south), فيصل السويس city copy →
  حي فيصل adm3, البشندي الفرافرة copy → بلاط copy (point ~4 km from
  بلاط, الفرافرة is ~250 km north), بلاط village copy → بلاط adm3
  (already coord-bearing), الطود village copy → الطود adm3 (already
  coord-bearing), خليج القرش ثان شرم الشيخ copy → أول شرم الشيخ copy
  (one place; keeper قسم is the first-listed branch), ميت كنانة
  بنها-section copy → جنوب بنها copy.
- **كفر شكر under القناطر الخيرية** (3): adm3 + its كفر شكر البلد
  child + village copy → كفر شكر markaz district chain.

Not merged, deliberately: عزبة النخل (5 nodes across Cairo/Qalyubia —
border place, both governorates plausibly intentional), المنطقة
التاسعة/العاشرة under مصر الجديدة and the الناصرية copies (anchor
fill below; copies stay as picker entries), templated village copies
(see remainder).

## Listing safety

`locations_core.resolve_location` now excuses a stale chain naming a
merged loser under its original ancestry (cross-parent dedup: the
SA precedent was same-parent only), and a stale name chain
(`city=الجيزة, district=البدرشين`) resolves via the loser to the
keeper. Only losers the client actually named witness the excuse; a
wrong chain naming the keeper directly still raises
`location_parent_mismatch`. Verified for all 26 losers: district_id,
location_id, stale full id chain, and keeper `location_filter_clause`
includes the loser id (loser-stored listings keep matching). Stale
name chains resolve to the keeper, except الوايلي/الدويقة/منشأة ناصر
where the namesake adm3 district wins the name lookup — same place,
district-level snapshot. Loser parent_id is unchanged, so loser
listings also still match the old parent filter (dual-read).

## Matcher changes (`fill_coords_osm.py`)

1. **Reverse-anchor disambiguation**: same-place claimant groups
   (union-find connectivity — markaz + city section + village copy
   are one town, which alone unlocked القرنة ×3) with comparable
   non-governorate anchors: a group within 5 km of its anchor wins
   when every rival is ≥2 km and ≥40% farther from its own anchor.
   Filled 6th of October الحي الأول…الثاني عشر adm3+city (24 nodes;
   OSM suburb nodes sit 0.3–4.8 km from the October centre, 6.9–12.2
   km from the Zayed centre — Zayed's own districts are numeric
   الحى 1…17 ways in OSM and stay unfilled), المنطقة التاسعة/العاشرة
   مدينة نصر (2), الناصرية الفتح (1; next rival أبنوب 8.3 km).
2. **Generic-poison guard**: in-governorate hits matched only by
   generic names (English "First" → قسم أول polygons) no longer
   cluster-poison a full-name hit (October/Zayed adm3 الحي 1–4 now
   claim; Zayed then loses the anchor test). A non-generic short-name
   rival still poisons (حي المحطة Kom Ombo vs المحطة village for an
   Aswan-city node stays refused — this guard was tightened after a
   first version produced that wrong fill in dry-run review, along
   with a كفر منصور fill picked by templated قرية prefix).
3. **Tier A anchor cap 60 → 50 km**: after طامية was filled, the
   sole round-2 claim was دار السلام (طامية) taking a same-name
   place 56 km west (nearest أبشواي, not طامية) — the
   far-from-parent-markaz guard only fires while the anchor is the
   governorate. Cap tightened, re-run converges at 0 accepted.
   Existing test locks دار السلام coordinate-free.

Plus one alias: الطود adm2 gains طود (article-less OSM name), filling
the markaz seat from the same feature its adm3 child already owned.

## Fills (74, one apply round, each reviewed in dry-run)

October districts 24, Nasr City zones 2, الناصرية 1, القرنة 3,
باب اللوق 1, الوايلي 2, منشأة ناصر 2, الدويقة 2, البدرشين 3, سنورس 3,
طامية 2, بسيون 3, فايد 3 (incl. مركز فايد), القنطرة شرق 3,
القنطرة غرب 3, الشيخ زايد الإسماعيلية 1, كوم أمبو 2 (adm2 +
كوم أمبو الأول via preserved alias), رأس البر 2, السقالة 1,
ميت كنانة 1, كفر شكر 2, خليج القرش 1, إسنا 3, الطود adm2 1,
فيصل السويس 1, بلاط adm2 1, البشندي 1. Per-fill provenance merged
into `osm_coords_provenance.json` (extract `egypt-261209.osm.pbf`).

## Honest remainder

- **2503 active nodes still missing coords.** Matcher stats on the
  converged run: no exact-name hit 1945, other-governorate-only 446,
  reverse-ambiguous 61, ambiguous same-governorate spread 21,
  far-from-parent 19, other-governorate containment 6, generic 2,
  alias-far 2, far-from-markaz 2, no-anchor 1. Exact matching on
  this extract is exhausted; the rest needs another source, numeric-
  ordinal equivalence (Zayed الحى 1…17 — needs cluster-by-anchor
  selection, not just name keys), or accepted absence.
- **Reverse-ambiguous remainder (61)**: Zayed numbered districts 24
  (owner = filled October nodes), المنطقة الثانية…الخامسة Nasr/Heliopolis
  8 (OSM features are in New Cairo — filling either claimant would
  be wrong), الناصرية copies 8, عزبة النخل 5, العزايزة 4, العسيرات 2
  (adm2 markaz vs village copy under أخميم — no adm3/city keeper
  exists, merging into the adm2 would break district_id resolution),
  الكوامل 2, الكوم الأحمر 2, الكوم الأخضر Cairo copies 2 (OSM point
  is in Giza), الرياض دمياط 2 (OSM point sits by الكردي/ميت سلسيل in
  Dakahlia — suspect), Heliopolis المنطقة التاسعة/العاشرة copies 2.
- **Templated village lists**: قرى مركز X children are identical
  replicated lists under every markaz in several governorates
  (Asyut: same 13 villages ×10 markazes incl. الناصرية/الكوم الأحمر;
  Sohag الكوامل ×10, العزايزة ×10 — the طما copy already carries the
  OSM point's coords; Aswan, Beni Suef, Damietta similar). Most
  copies are fabricated placements. Deactivating them needs a
  per-village real-markaz evidence programme, not this slice; only
  claimant-level dedup above was done.

## Tests

- `test_locations_egypt.py::test_eg_dedup_merged_losers_resolve` —
  all losers resolve by id/chain/filter, stale name chains, wrong
  keeper chain still mismatches, missing ≤ 2503, Zayed unfilled.
- `test_locations_osm.py` — anchor disambiguation (win + near-rival
  refusal), generic-poison guard (+ non-generic rival still
  ambiguous), EG provenance floor 252, same-feature names may differ
  by a containing prefix/suffix (مركز فايد, كوم أمبو الأول).
- Locations suite (osm/egypt/core/gulf/sa/recompute): see commit.
