# Saudi wrong-city districts reparenting (2026-12-11)

Slice A follow-up to `saudi-osm-name-review.md` flagged class: districts
>40 km from their parent city (OSM extract assigned neighbouring towns'
districts to the nearest big city). Overlay-only change
(`backend/locations_data/SA_overlay.json` + regenerated `SA.json`);
district ids unchanged. No EG/Gulf files touched.

## Method / evidence bar

Reproduced the flag mechanically on current data: **198** active districts
>40 km from parent (review said 199; one since deactivated by the name
review). Each cluster was reparented only with **both**:

1. a tight coords cluster at/near the candidate town (town coords from a
   named source below, districts typically 0–10 km from it vs 40–240 km
   from the old parent), **and**
2. a name/source check tying the district names to that town (REGA
   real-estate-registry district lists, Jeddah municipality district
   tables, postal district tables, municipality pages).

Distance alone never sufficed — that rule is what caught الخرج (below),
where the nearest-city heuristic pointed at الدلم and was wrong.
Where evidence was insufficient the district was left flagged (35, listed
at the end with reasons).

## Counts

| Disposition | n |
|---|---|
| Flagged >40 km (reproduced) | 198 |
| Reparented to correct town | **132** |
| Resolved by fixing parent-node coords (الخرج, parentage was right) | 31 |
| Left flagged with reasons | **35** |
| Coherence move, not in flagged set (حي السيل الكبير namesake) | +1 |

## Reparented clusters

| From → to | n | Evidence |
|---|---|---|
| المجمعة → حوطة سدير (existing node, was 0 districts) | 25 | Cluster centroid ≈ node (25.598,45.618), most ≤6 km. Postal table for حوطة سدير lists الربعة/أم عنيق/الشبيلية/غرناطة/القادسية/الفتح/النزهة; REGA lists العزيزية/النهضة/الشفا under حوطة سدير. حي الوادي (10 km N) included as same subcluster. |
| المجمعة → **تمير** (new `sa-tumair`, 25.70393,45.86796, ar.wikipedia) | 9 | Subcluster 25.69–25.74,45.84–45.91 = تمير coords exactly; تمير postal table lists الخالدية/الصناعية. Split from حوطة سدير by the coords gap (lng 45.70 vs 45.84). |
| الدوادمي → **البجادية** (new `sa-al-bijadiyah`, 24.300,43.734 cluster median) | 28 | REGA registry list for محافظة البجادية names ~all 28 districts verbatim (صقرة، صقرة الشمالي، برزان، فيضة الفوازين، التسعين، العقيشية، الزعيبة، القسيمة، الذيابية، الشتينية، الرديفة، مركز الشرارة…). البجادية is ~63 km W of الدوادمي (ar.wikipedia; its infobox coords are a copy error — القويعية's — so node coords are the district-cluster median, consistent with 63 km W). NOT نفي (25.01,43.82, north) as first guessed. |
| القويعية → **رويضة العرض** (new `sa-ruwaydat-al-ard`, 23.761899,44.758482, ar.wikipedia) | 21 | All 21 districts القويعية had were this tight cluster (23.757–23.789,44.753–44.810) at رويضة العرض; حي الملك عبدالله matches رويضة العرض hospital address. القويعية now has 0 districts (its own were never in the extract). |
| جدة → ذهبان (existing, was 0) | 16 | بلدية ذهبان district table lists الجزيرة/الدرة/الربيع/الشرقية/الشويضي/العبير/العقيق/الغدير/الغربية/الفرقان/المجامع/المروج/المزيرعة/اليسر/بلدة ذهبان/طابة — exactly these 16, 1–15 km from node. |
| جدة → ثول (existing, was 0) | 7 | بلدية ثول district list (26 districts) includes الشرائع/العويجاء/أم سدرة/البوادر/رضوى/الوئام/المجد. Note رضوى/الوئام/المجد are nearer ذهبان by straight line but are ثول-municipality districts — name evidence over distance. |
| البكيرية → **الفويلق** (new `sa-al-fuwayliq`, 26.443469,43.254569, ar.wikipedia; municipality POINT 43.271,26.440) | 8 | Cluster centroid = الفويلق coords; REGA lists الرحاب/الإمارة/العزيزية/الروابي/النهضة/الرابية/السلام under الفويلق (7/8; الياسمين generic). NOT قصيباء (26.886,43.636) or أوثال (26.333,43.967). البكيرية keeps حي الهلالية, which sits at its own coords. |
| بريدة → **الفوارة** (new `sa-al-fawarah`, 26.062886,42.664976, ar.wikipedia) | 4 | Cluster 26.054–26.070,42.650–42.689 = الفوارة coords; REGA lists المنتزه/السلام/الديرة/المروج under الفوارة (all 4). 132–135 km from بريدة — matches الفوارة's documented ~135 km. |
| الأحساء → **يبرين** (new `sa-yabrin`, 23.30,48.965297, MOMAH Yabrin Municipality POINT) | 6 | Cluster 23.296–23.311,48.964–48.982 = municipality point; official Furas listing: حي الدوائر الحكومية under بلدية يبرين/أمانة الأحساء. يبرين is ~250 km S of الأحساء and administratively تابعة لها — hence the extract's assignment. |
| القريات → طبرجل (existing, was 0) | 5 | Cluster 30.72,37.98: 31–37 km from طبرجل vs 88–93 km from القريات. طبرجل postal table lists البستان/الربوة/السلام; REGA طبرجل list includes الجوهرة/الربوة. Names are generic and also exist in القريات, so this is the weakest-evidence cluster — coords margin (55+ km) + name presence carried it. |
| الطائف (قرن المنازل، البيهيتة) + مكة (القدس) → **السيل الكبير** (new `sa-as-sayl-al-kabir`, 21.62435,40.4186) | 3 (+1) | REGA: «أحياء البيهيتة والسيل الكبير والقدس وقرن المنازل في محافظة الطائف». Coords from existing حي السيل الكبير node (`sa-tif-026`), moved too as a coherence move (not in flagged set) so the town's namesake district isn't left under الطائف. |

New town nodes are adm2 under the same macro-region as their old parent
(central: تمير/البجادية/رويضة العرض/الفويلق/الفوارة; eastern: يبرين;
western: السيل الكبير), `source: wrong-city-reparent-2026-12-11`.

## الخرج: coords fix, not reparenting (31)

The 29 "nearest الدلم" + 2 districts are الخرج city proper (السيح):
حي السيح itself, السليمانية/النهضة/اليمامة/الورود/الجامعة/العالية/
السلمية/العدامة… all in الخرج district lists; السيح is the governorate
capital at 24°11′N 47°20′E. The `sa-khj` node coords (23.828,47.542,
desert SE of the city, from the overlay update entry) were simply wrong.
Fixed to 24.1534515,47.3034493 (حي السيح node coords). All 52 coord-bearing
الخرج districts now ≤~32 km from the node; none flagged. Reparenting these
to الدلم on distance alone would have been a data corruption — the
standing lesson of this slice.

## Listing / client safety (merged_into / alias / location_path)

Checked `backend/locations_core.py`:

- Listings store a snapshot at posting: `location_path_ids`,
  `location_path`, `city_id`/`district_id`/`location_id`, and name
  snapshots (`_snapshot`). District **ids are unchanged** by reparenting,
  and there is no `merged_into` involved (that mechanism is only for
  deactivated duplicates; all 15 existing losers untouched, keeper-parent
  invariant still holds — existing test green).
- **Id-only references keep resolving**: `resolve_location(district_id=…)`
  / `location_id=…` returns the district under its new town (tested).
  District-level filters still match old listings (district id is in both
  old and new `location_path_ids`).
- **Old listings keep their old path snapshot** until migrated: a listing
  posted as المجمعة/الربعة still carries `sa-al-majmaah` in
  `location_path_ids` and `city: المجمعة`, so it appears under the old
  city filter, not حوطة سدير. **Migration needed** (owner/backend job, not
  done here): for listings whose `district_id`/`location_id` is one of the
  133 moved ids, recompute the snapshot via `resolve_location` and rewrite
  `location_path_ids`/`location_path`/`city_id`/`city` (region unchanged
  except none — all moves stay in-region). Legacy name-only listings
  (no `location_path_ids`) match by `city`/`district` name variants in
  `location_filter_clause`; their stored old city name will not match the
  new town's filter — same migration should stamp them if they resolve.
- **Stale client chains break by design**: a cached picker sending old
  `city_id` + `district_id`, or legacy names `city=المجمعة&district=الربعة`,
  now raises `location_parent_mismatch` / `district_not_in_city` (tested).
  Clients must re-pick from fresh location data; no silent remap exists
  for reparenting (unlike `merged_into` for duplicates). If that UX cost
  matters, a future slice could add a `former_parent_id` redirect in
  `resolve_location` — code change, out of this slice's ownership.

## Left flagged: 35, with reasons

- **الطائف east/north (11)**: المروة/الخمايل/المنطقة الصناعية/القرشيات/
  الصفاء/الجفر/الفيحاء/إشبيلية (42–58 km E/SE — الطائف governorate
  villages/industrial city, الطائف is still nearest town), البوادي/طيبة
  (40–41 km, between السيل الكبير and الحوية, no name evidence either
  way), المحاني (136 km N, village in الطائف governorate; nearest node
  الكامل is 71 km away and not its town).
- **المدينة المنورة (10)**: المندسة/غراب/المليليح/ضعة/ابيار الماشي/
  الفريش (43–70 km, region villages, المدينة still nearest),
  الصويدرة/حزرة الجنوب/المسبعة/الضميرية (52–99 km E/S — وادي villages;
  الحناكية/وادي الفرع/مهد الذهب are nearer on paper but 50–78 km away
  and not evidenced as their towns).
- **تبوك (6)**: الهجن/الواحة 1/الواحة 2/الصناعية/البئر القديم/الربوة
  (41–64 km, تبوك still nearest; industrial/outlying areas).
- **جدة (5)**: الرابية/المرسي/الرمال/الموج (47–55 km S — south-Jeddah
  coastal districts; الرابية/المرسي appear in REGA's جدة list, parentage
  likely correct, distance is city size), المودة (48 km N, 11 km from
  ذهبان but in neither بلدية ذهبان nor بلدية ثول district list — name
  evidence insufficient).
- **Singletons (3)**: حي ام الشعال (الرياض, 44 km; الدلم 41 km — margin
  too thin), حي المحمدية (الدوادمي, 55 km NE outlier away from the
  البجادية cluster), حي سامودة (المذنب, 58 km, المذنب still nearest).

These need either a governorate-village programme (adding village-level
nodes) or owner policy on industrial/south-Jeddah areas — not bulk
reparenting.

## Verification

- `build_locations_data.py --country SA` regenerated; `--check` green.
  SA: 3010 nodes (5 adm1 / 170 adm2 / 2835 adm3; +7 towns).
- `test_locations_sa.py` + `test_locations_core.py`: 32 passed, incl. new
  `test_sa_wrong_city_reparenting_2026_12_11` (per-town kid counts,
  resolve/post under correct town, id-only resolution, filter clauses,
  stale-chain mismatch, الخرج coords, remainder locked at 35; existing
  tests cover no orphans / duplicate ids / duplicate district names).
- Overlay diff is additive (7 `add` towns, 133 `update.parent_id`,
  1 coords fix); EG/Gulf overlays untouched.

Sources (web, 2026-12-11): REGA registry announcements (البجادية،
الفويلق، الفوارة، حوطة سدير، طبرجل/القريات، الطائف السيل الكبير، جدة);
Jeddah municipality district tables via almrj3/mqalaty (بلدية ذهبان/ثول);
saudi.wiki postal tables (حوطة سدير، تمير، طبرجل); ar.wikipedia coords
(تمير، رويضة العرض، الفويلق، الفوارة، يبرين، البجادية distance);
MOMAH municipality points (يبرين، الفويلق); Furas (حي الدوائر الحكومية
يبرين); الخرج/السيح district guides (dealapp, postal tables).
