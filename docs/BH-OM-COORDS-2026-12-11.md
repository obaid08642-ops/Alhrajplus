# BH/OM coords flags + missing-coords sweep (2026-12-11)

Overlay-only (`BH_overlay.json` / `OM_overlay.json` + regenerated
`BH.json` / `OM.json`), plus the matching provenance entries
(`backend/data/osm_coords_provenance.json`,
`backend/data/geonames_gulf_provenance.json` — BH/OM keys only).
Sources are the already-attributed ones: GeoNames dump 2026-12-10
(CC BY 4.0, `docs/GEONAMES-ATTRIBUTION-AR.md`) and the Geofabrik
`gcc-states-261209.osm.pbf` extract (ODbL,
`docs/OSM-ATTRIBUTION-AR.md`). No invented coordinates; every fill
below is an exact-name GeoNames/OSM feature in the node's own
governorate, with provenance recorded.

## Flag 1: `bh-so-hajiyat` الحجيات (BH) — false OSM match, coords nulled

- Node: adm2, kind `city`, parent `bh-so` المحافظة الجنوبية, added in
  Phase 2B among Southern towns (Sanad, Jid Ali, Jaww, Askar, Al Dur,
  Sakhir, Buhair). It is the **East Riffa residential district
  Al Hajiyat** (blocks 929/931/935/939; Southern Governorate and
  Ministry of Works pages treat «الرفاع والحجيات» / شارع الحجيات,
  مجمع 939, as a Riffa area).
- Old coords (25.6995293, 50.7996808) came from OSM relation
  **9965641**, recorded in provenance as `place: archipelago` — the
  **Al Hajiyat island group in the Hawar archipelago** (3 uninhabited
  islands, 25.700, 50.800), 52.6 km from the Riffa district. Exact-name
  matching had no feature-type guard, so the island group matched the
  town node. Hawar already has its own node (`bh-so-06` جزر حوار), so
  the archipelago point was also a near-duplicate.
- No sound replacement exists in the attributed sources: GeoNames BH
  (1,515 rows) has **no** Hajiyat/Hajjiyat/الحجيات row at all, and the
  OSM place/boundary extract has no Riffa Hajiyat feature — only the
  archipelago relation and شارع الحجيات (Hajjiyat Avenue, a road).
  Web corroboration of the district's location is plentiful (POIs at
  26.12–26.14, 50.57–50.59; Wikimapia polygon centroid
  26°7′46″N 50°34′49″E) but none of it is GeoNames/OSM-licensed data,
  so it is not copied in.
- **Action:** `lat/lng/confidence` set to `null` in the overlay and
  the OSM provenance entry removed. A missing pin is honest; a pin on
  an uninhabited Hawar island is wrong. Parent (Southern) was and
  remains correct; no reparent/deactivate — the district is real and
  postable.
- **What would settle it:** an OSM `place=suburb/neighbourhood` node
  (or residential boundary) named الحجيات in East Riffa, a GeoNames
  PPL row for Al Hajiyat (Riffa), or a Bahrain GIS / bahrainlocator
  block centroid for blocks 929/931/939 under a usable licence. Any
  one of those drops straight into the overlay update.
- Matcher lesson for the OSM fill tool owner: refuse
  `place=island/islet/archipelago` for `kind=city/district` nodes
  (and vice versa) — name-exact is not place-exact. (Tool not edited
  here; BH/OM overlays only.)

## Flag 2: `om-ma-01` ولاية مسقط (OM) — moved to old Muscat

- Node: adm2 wilaya, parent `om-ma` محافظة مسقط; children سداب /
  البستان / قنتب / يتي are Muscat-wilaya villages on the coast east of
  old Muscat.
- Old coords (23.588, 58.3829) are the generic "Muscat" capital point
  (cf. GeoNames PPLC 287286 at 23.58413, 58.40778): 1.8 km from the
  Bawshar wilaya node (`om-ma-04`, 23.59, 58.4) and 21.4 km west of
  old Muscat, i.e. inside Bawshar's area, not Muscat wilaya's.
- Sibling wilayas carry their **town/seat point** from GeoNames PPL
  rows (Mutrah PPLX 287275, Al Amarat PPL 412215, Qurayyat PPL
  286839, Izki/Sama'il/Manah PPL), not ADM2 centroids — GeoNames ADM2
  Masqaţ (12215903, 23.453, 58.673) is the wilaya centroid dragged
  SE by Yiti and was deliberately not used.
- **Action:** coords → GeoNames PPL **Masqaţ 13440507**
  (alt names include مسقط / Muscat, admin1 06 = Muscat Governorate)
  at **23.61398, 58.59105** — old Muscat, 2.2 km from Sidab child.
  Corroborated by OSM city node 226881400 مسقط/Muscat
  (23.6123628, 58.5938134) and GeoNames Old Muscat 11669735
  (23.61468, 58.59381). Confidence `geonames-exact-name-gov-match`,
  provenance recorded. Parentage unchanged (was already right).

## Sweep: BH missing 8 → 6, OM missing 9 → 7

Filled (exact-name, own governorate, provenance recorded):

| Node | Source | Coords | Why it was missing before |
|---|---|---|---|
| `bh-so-04` مدينة زايد Madinat Zayed | OSM node 4786434303 `Zayed Town`, place=neighbourhood | 26.1699425, 50.5388706 | name_en mismatch (Madinat Zayed vs Zayed Town); 1.0 km from Isa Town node, Southern Gov. |
| `bh-ca-01-naim` النعيم Naim (Manama) | OSM node 12997580377 حي النعيم, place=suburb | 26.2283281, 50.5665721 | GeoNames row was reverse-claimed by حالة النعيم (see next); OSM separates them. حي is the generic district prefix (cf. ولاية مسقط). |
| `bh-mu-halat-nuaim` حالة النعيم | GeoNames PPL 290251 Ḩālat an Na‘īm, admin1 15 Muharraq | 26.23889, 50.63528 | reverse-ambiguity refusal vs النعيم; now resolved — this row is Muharraq's, Manama's Naim is the OSM node above. |
| `om-da-02` ولاية بهلا Bahla | GeoNames PPL 288899 Bahlā’ (alt بهلاء), admin1 01 Dakhiliyah | 22.97886, 57.3047 | hamza/apostrophe variants (بهلا vs بهلاء, Bahla vs Bahla'); OSM city بهلاء node 1721768792 corroborates (2.5 km). |
| `om-ma-04-al-ghubrah` الغبرة Al Ghubrah (Bawshar) | GeoNames PPLX 288243 Ghubrah (alt الغبرة), admin1 06 | 23.58912, 58.39645 | two الغبرة PPL rows in Muscat Gov. refused as ambiguous; the other (11829794, 23.30242, 58.56815) is 36.3 km from the Bawshar parent node, this one 0.4 km, bracketed by OSM الغبرة الشمالية/الجنوبية suburb nodes. Parent-wilaya disambiguation, documented here. |

Still missing — no exact generic point in GeoNames/OSM; not filled
with a North/South half, a same-name different place, or a
non-settlement feature:

BH (6):
- `bh-so-hajiyat` الحجيات — see Flag 1 (now honestly null).
- `bh-ca-khamis` الخميس — village west of Manama (Capital Gov.);
  GeoNames has only Sūq al Khamīs LCTY 290097 (26.2, 50.55, rounded,
  market locality, not the village) and mosque rows; no OSM place.
  Wikipedia/Wikidata point (26.20583, 50.54972) exists but is outside
  the attributed sources. Settles with: GeoNames PPL / OSM place node
  for Khamis village.
- `bh-mu-halat-bu-maher` حالة بو ماهر — Muharraq neighbourhood;
  GeoNames has only the fort (S FT 290158) and mosque rows, no PPL;
  no OSM place. Wikipedia point 26.24611, 50.61500 not copied.
  Settles with: GeoNames PPL / OSM suburb node.
- `bh-no-al-jamrah` الجمرة — probable duplicate: GeoNames Bani
  Jamrah 290287 (Northern Gov.) carries alt names Jamra/Jamrah, and
  `bh-no-bani-jamrah` بني جمرة already exists active at exactly that
  point (26.20972, 50.45972). No separate Al Jamrah settlement found.
  Not filled (would duplicate the pin); recommend merge/deactivate
  in a dedup slice, not a coords fill.
- `bh-so-buhair` البحير — East Riffa district; GeoNames Al Buhayr
  290367 is H SBKH (sabkha) at 26.15, 50.56667 — same feature-type
  trap as Hajiyat, refused. No OSM place. ar.Wikipedia point
  26.146664, 50.5675418 not copied. Settles with: GeoNames PPL /
  OSM suburb node for Albuhair (blocks 914–941).
- `bh-ca-02-sitra-industrial` سترة الصناعية — industrial area, block
  601, north Sitra; no GeoNames row, no OSM place/boundary feature
  (only named factories/offices around 26.177–26.183, 50.605–50.619).
  Settles with: OSM landuse=industrial polygon named Sitra
  Industrial Area (centroid) or a GeoNames LCTY/ADM3 row.

OM (7): the Muscat/Salalah generic districts exist in both sources
only as North/South halves — filling the generic node with one half
would misplace it, and averaging halves invents a point.
- `om-ma-01-71cd1ef2` العذيبة (Bawshar): GeoNames/OSM have
  الشمالية (23.60126, 58.36386) and الجنوبية (23.57147, 58.34362)
  only. (The generic GeoNames Al ‘Udhaybah 11804794 is in South
  Batinah — wrong governorate, refused.)
- `om-ma-03-al-maabela` المعبيلة (Seeb): الشمالية / الجنوبية only
  (OSM nodes 1722027818 / 1722027546).
- `om-ma-03-al-hail` الحيل (Seeb): OSM الحيل الشمالية node
  1721977666 only; GeoNames Al Ḩayl rows are all outside Muscat Gov.
- `om-ma-03-al-mawaleh` الموالح (Seeb): الشمالية / الجنوبية only
  (GeoNames 8535192 / 287270; OSM nodes 1721977564 / 1721977695).
- `om-za-01-as-saada` السعادة (Salalah): مدينة السعادة الشمالية /
  الجنوبية PPLX only (GeoNames 7631280 / 7631244).
- `om-za-01-sahalnoot` صحنوت (Salalah): صحلنوت الشمالية / الجنوبية
  PPL only (8558742 / 8558741, ~17.06–17.09, 54.18); the generic
  GeoNames Şahalnawt 8558801 (17.26863, 54.17256) is the mountain
  village 29 km north of Salalah, and عين صحنوت is the spring —
  both refused for the Salalah district node.
- `om-ba-01-a65a5102` الصرة As Surrah (Sohar): seed_data district
  with no GeoNames OM row, no OSM place, and no web evidence of a
  Sohar-area الصرة (same-name places are in Umm al Quwain AE /
  Kuwait / Yemen). Possibly a seed error; needs a source naming it
  in Sohar wilaya before any coords — or deactivation in a dedup
  slice if none exists.

For the North/South generic districts, what settles them is either
(a) splitting each node into شمالية/جنوبية child nodes (data-model
decision, out of this slice), or (b) a generic-name GeoNames/OSM
feature appearing in a future dump/extract.

## Counts / verification

- Node counts unchanged: BH 80, OM 119. Zero duplicate ids, zero
  orphans in BH/OM.
- Active missing coords: BH 8 → 6 (3 fills, Hajiyat nullified),
  OM 9 → 7 (2 fills; Muscat wilaya corrected, was not missing).
- OSM provenance BH 10 → 11 (Hajiyat archipelago entry removed,
  Zayed Town + Naim added; test floor 10 kept). GeoNames provenance
  BH 55 → 56, OM 83 → 86.
- `build_locations_data.py --country BH/OM` regenerated; `--check`
  and locations tests: see commit / slice report.

Sources (web, 2026-12-11, corroboration only — no coords copied):
- https://www.southern.gov.bh/ar/article/%D8%A8%D8%B2%D9%8A%D8%A7%D8%B1%D8%A9%20%D9%85%D9%8A%D8%AF%D8%A7%D9%86%D9%8A%D8%A9%20%D8%AA%D9%81%D9%82%D8%AF%D9%8A%D8%A9 (الرفاع والحجيات)
- https://www.works.gov.bh/Arabic/Projects/roads-projects/Pages/mahzorahajeyat3.aspx (شارع الحجيات، مجمع 939)
- https://en.wikipedia.org/wiki/Hawar_Islands (Al Hajiyat group 25.700, 50.800)
- https://www.albiladpress.com/news/2023/5305/bahrain/804789.html (الحجيات في الرفاع الشرقي، مجمعات 929/931/939)
- https://www.geonames.org/11669735 (Old Muscat)
- https://ar.wikipedia.org/wiki/%D8%AD%D9%8A_%D8%A7%D9%84%D9%86%D8%B9%D9%8A%D9%85_(%D8%A7%D9%84%D9%85%D9%86%D8%A7%D9%85%D8%A9) (حي النعيم، غرب المنامة)
- https://en.wikipedia.org/wiki/Bani_Jamra (Northern Governorate)
- https://en.wikipedia.org/wiki/Halat_Bu_Maher (Muharraq neighbourhood)
- https://en.wikipedia.org/wiki/Khamis,_Bahrain (village west of Manama)
