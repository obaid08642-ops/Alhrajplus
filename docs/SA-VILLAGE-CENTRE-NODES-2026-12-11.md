# Saudi village-centre nodes: closing the 35 left-flagged districts (2026-12-11)

Slice 3 follow-up to `SA-WRONG-CITY-REPARENT-2026-12-11.md`, which left
35 active districts >40 km from their parent city flagged for a
village-node programme or owner policy. Overlay-only change
(`backend/locations_data/SA_overlay.json` + regenerated `SA.json`);
district ids unchanged, `former_parent_id` set on every move. No
EG/Gulf files touched.

## Method / evidence bar

Same dual-evidence bar as the reparenting slice: coords at/near the
candidate settlement **and** a name/source check. Distance alone never
sufficed. Two source classes settled almost everything:

1. **Official administrative-centre lists** (مراكز إدارية فئة أ/ب):
   Saudipedia centre lists (sourced to المركز الوطني للوثائق
   والمحفوظات / الدليل الموحد لترميز المناطق والمحافظات والمراكز),
   the OSM-wiki governorate/centre table, ar.wikipedia centre articles.
2. **REGA / municipality district lists** naming the district under
   its current city — which proves the opposite: parentage is correct
   and the >40 km is city size / outlying suburbs, not wrong-city.

## Counts

| Disposition | n |
|---|---|
| Left flagged by previous slice | 35 |
| Centre adm2 node created + district reparented | **13** |
| Deactivated/merged as true duplicates | **0** (none found) |
| Kept under current city, parentage evidenced correct (policy list) | **22** |

## Created centre nodes (13)

Each is an official مركز إداري whose namesake district sat under the
governorate capital 43–136 km away. New adm2 under the same
macro-region as the old parent (western ×11, central ×2),
`source: village-centre-nodes-2026-12-11`, one district each (the
namesake حي; precedent: يبرين/السيل الكبير single-town nodes).
District-to-centre distance after the move: 0–12.3 km.

| Centre (new adm2) | Class / governorate | Was under | Centre coords source |
|---|---|---|---|
| المندسة `sa-al-mundasa` | أ / المدينة المنورة | المدينة المنورة (44 km) | ar.wikipedia 24.6307194,39.3061028 (district 11.0 km) |
| المليليح `sa-al-mulaylih` | أ / المدينة المنورة | المدينة المنورة (61 km) | ar.wikipedia 24.7783361,39.1747667 (6.3 km) |
| الفريش `sa-al-furaysh` | أ / المدينة المنورة | المدينة المنورة (48 km) | ar.wikipedia 24.217,39.267, corroborated by إمارة مركز الفريش point 24.214,39.282 (12.3 km) |
| أبيار الماشي `sa-abyar-al-mashi` | أ / المدينة المنورة | المدينة المنورة (43 km) | district node coords (no published centre coords found) |
| الصويدرة `sa-as-suwaydirah` | أ / المدينة المنورة | المدينة المنورة (52 km) | district node coords; Saudipedia: مركز أ شرق المدينة ~76 km by road |
| الضميرية `sa-ad-damiriyah` | أ / الحناكية | المدينة المنورة (90 km) | ar.wikipedia 23.9881156,40.3823680 (7.2 km) |
| ضعة `sa-daah` | ب / الحناكية | المدينة المنورة (50 km) | district node coords |
| غراب `sa-ghurab` | ب / الحناكية | المدينة المنورة (70 km) | ar.wikipedia 24.1296764,40.1561397, = إمارة غراب point (9.0 km) |
| المسبعة `sa-al-masbaah` | ب / الحناكية (وادي الفرع per article) | المدينة المنورة (78 km) | ar.wikipedia 23.9667528,40.1006274 (6.2 km) |
| حزرة الجنوب `sa-hazrat-al-janub` | مركز / الحناكية | المدينة المنورة (99 km) | ar.wikipedia 24.0814157,40.4791897 (11.6 km). **Not** حزرة west of المدينة (تابع مركز الفريش) — a different place; the east coords + الحناكية affiliation match this node |
| المحاني `sa-al-mahani` | أ / الطائف | الطائف (136 km) | published coords 22.496037,40.437330 = district node coords |
| سامودة `sa-samudah` | ب / المذنب | المذنب (58 km) | district node coords; ar.wikipedia coords (25.497,43.100) rejected — 80 km from the settlement cluster (wikimapia دهيماء/ربيق/سامودة 25.564,43.863 corroborates the node) |
| المحمدية `sa-al-muhammadiyah-dawadmi` | ب / الدوادمي | الدوادمي (55 km) | district node coords; قرية فئة (ب) بمحافظة الدوادمي on the شقراء–الدوادمي road (ar.wikipedia/Saudipedia) |

Centre-class evidence: Saudipedia «قائمة المراكز الإدارية في منطقة
المدينة المنورة» lists المليليح/المندسة/الفريش/أبيار الماشي/
الصويدرة/الضميرية/ضعة/غراب/حزرة/المسبعة as المدينة المنورة
centres; the الحناكية template/articles place الضميرية/المسبعة/
ضعة/غراب/حزرة الجنوب under محافظة الحناكية (either way the centre
is its own adm2 in the western macro-region — the macro scheme has no
governorate level to dispute). المحاني: مركز أ بمحافظة الطائف
(Saudipedia/ar.wikipedia, ~160 km road north). سامودة: مركز ب
بمحافظة المذنب (Saudipedia + alqassim.gov.sa centre list).
المحمدية: مركز ب بمحافظة الدوادمي (Saudipedia centre table).

Listing/client safety is the same as the previous slice: ids
unchanged, id-only references keep resolving, stale old-city chains
normalize via `former_parent_id`, and old listings keep their old
path snapshot until the `recompute_location_path` migration runs over
these 13 district ids too.

## Kept, parentage evidenced correct: 22 (owner policy list)

These are **not** wrong-city districts. In each case a REGA or
municipality list names the district under its current city, so
reparenting or inventing a village node would corrupt correct data.
The >40 km is urban extent / outlying planned districts / industrial
zones. Per-node reason:

### الطائف (10) — north/east suburbs + industrial city
REGA التسجيل العيني announcement for محافظة الطائف lists المنطقة
الصناعية، البوادي، الخمايل، الفيحاء، إشبيلية، طيبة، القرشيات،
المروة، الصفاء verbatim (9/10). حي الجفر is addressed «الطائف،
الحوية، حي الجفر» (business directory; place coords 21.48–21.51,
40.72–40.74 = node). عشيرة (مركز أ, 21.754,40.651) was considered
and rejected: 14–33 km from these districts with no name evidence
tying any of them to it, while REGA ties them to الطائف.
- البوادي (40 km), طيبة (41 km), الجفر (42 km), إشبيلية (42 km),
  المروة (43 km), الخمايل (43 km), الصفاء (44 km), القرشيات
  (48 km), الفيحاء (49 km): الحوية/north-Taif suburban belt.
- المنطقة الصناعية (58 km): المدينة الصناعية بالطائف الجديد,
  documented ~55 km from central الطائف — distance is the project.

### تبوك (6) — outlying planned districts + camel-racing zone
REGA التسجيل العيني list for مدينة تبوك names الواحة 1، الواحة 2،
الهجن، الصناعية، الربوة verbatim (5/6).
- الهجن (41 km E): node coords = ميدان/مضمار تبوك للهجن
  (28.439,36.983), addressed حي الهجن, تبوك.
- الواحة 1 (61 km), الواحة 2 (62 km), الربوة (61 km), الصناعية
  (64 km): tight NW cluster, REGA-listed as مدينة تبوك districts.
- البئر القديم (59 km): same NW cluster (≤3 km from الواحة/الربوة)
  but **not** in the REGA list found — weakest evidence of the 22;
  no other settlement exists there to reparent to. Kept under تبوك;
  flag for owner if a تبوك district source surfaces.

### جدة (5) — south-Jeddah coast + north
- الرابية (47 km), المرسي (49 km), المودة (49 km N): REGA
  التسجيل العيني list for محافظة جدة names all three — المودة is
  جدة's despite sitting 11 km from ذهبان (name evidence over
  distance, same lesson as ثول's رضوى/الوئام/المجد).
- الرمال (52 km), الموج (55 km): بلدية المليساء district table
  lists الرابية/الرمال/المرسى/الموج as جنوب جدة districts.

### الرياض (1)
- حي ام الشعال (44 km S): بلدية الحائر (أمانة الرياض) district/
  postal table lists ام الشعال 14567; الرياض eservices lists حي
  أم الشعال. Auction listings label some أم الشعال farms «الخرج»
  (37 km) — conflicting commercial labelling vs municipality
  evidence; kept under الرياض, owner may revisit if a الخرج
  governorate source appears.

## Policy proposal (owner decisions)

1. **Accept the 22 as correct-parentage outliers** and treat >40 km
   as a review flag, not a defect, when a REGA/municipality list
   confirms the parent. Recommended: the flag test now locks the
   remainder at exactly these 22 by parent counts, so any *new*
   >40 km district still surfaces.
2. **One-district centre towns**: the 13 new adm2 nodes each carry a
   single namesake district, so the city picker grows by 13 small
   centres (المندسة، غراب، ضعة…). This matches the يبرين/السيل
   الكبير precedent and how residents name these places, but if the
   owner prefers governorate-capital-only picking, the revert is
   overlay-only (drop the 13 `add`/`update` entries) — decide before
   listings accumulate under the new centres.
3. **الحوية coherence (not done)**: creating a الحوية adm2 properly
   means moving its whole suburban belt (~30 districts, most <40 km
   and not flagged), not just the 10 above. That is a picker-design
   decision for the owner, not a data correction.
4. **No duplicates**: duplicate-name check over the 35 found only
   generic names (المحمدية/الفيحاء/الربوة…) in *other* cities; no
   same-city duplicate exists to deactivate/merge via `merged_into`.

## Verification

- `build_locations_data.py --country SA` regenerated; `--check`
  green. SA: 3023 nodes (5 adm1 / 183 adm2 / 2835 adm3; +13 centres).
- Zero duplicate ids, zero orphans (checked mechanically + existing
  structure test).
- `test_locations_sa.py` + `test_locations_core.py` via
  `~/workspace/.tools/alhraj-venv`: green, incl. new
  `test_sa_village_centre_nodes_2026_12_11` (per-centre kid count,
  resolve under centre, former_parent_id, stale-chain normalization)
  and the remainder lock updated 35 → 22 with per-parent counts.
- Overlay diff is additive (13 `add` centres, 13
  `update.parent_id`+`former_parent_id`); EG/Gulf overlays untouched.

Sources (web, 2026-12-11): Saudipedia centre lists (المدينة
المنورة، الصويدرة، المندسة، أبيار الماشي، الطائف، المذنب،
الدوادمي); ar.wikipedia centre articles + coords (المندسة،
المليليح، الفريش، غراب، الضميرية، المسبعة، ضعة، حزرة الجنوب،
المحاني، سامودة، المحمدية (الدوادمي), عشيرة); REGA التسجيل
العيني announcements (محافظة الطائف via SPA/al-jazirahonline,
مدينة تبوك via alweeam/sada-tabuk, محافظة جدة via nabdapp/عكاظ);
Jeddah بلدية المليساء district table (almrj3); Riyadh بلدية الحائر
postal table (kss.sa/almrsal) + eservices.alriyadh.gov.sa; ميدان
الهجن تبوك place coords (exa.ai); alqassim.gov.sa المذنب centres.
