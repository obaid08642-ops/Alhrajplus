# Kuwait wrong-parent areas + Gulf parent audit (2026-12-11)

Overlay-only change (`backend/locations_data/KW_overlay.json`,
`AE_overlay.json` + regenerated `KW.json`/`AE.json`). Node ids unchanged
— the `kw-ku-`/`ae-fu-01-` prefixes now mismatch the new parent for the
moved nodes; ids are stable keys (listings/clients reference them), so
they are deliberately NOT renamed, same as the SA batch
(`SA-WRONG-CITY-REPARENT-2026-12-11.md`). Each move records
`former_parent_id` in the overlay update; `build_locations_data.py`
passes arbitrary update fields through (no whitelist/strip — verified in
`apply_overlay`/`render`), and `locations_core.former_parent()` already
validates/consumes it for stale-chain normalization.

## Method / evidence bar

Same dual-evidence bar as SA: coords logic **and** a name/source check
tying the area to the candidate parent. Mechanical audit over all Gulf
adm2/adm3 (KW/AE/QA/BH/OM):

1. node→own-adm1-node distance vs nearest other adm1 (flag if other is
   >5 km closer): KW 18, AE 65, QA 19, BH 11, OM 10 flags. Adm1 node
   coords are governorate centroids, so most flags are structural false
   positives (below) — and notably the three known KW defects did NOT
   flag (Capital centroid is close to everything in KW), which is why
   step 3 exists.
2. adm3→adm2 parent distance vs nearest other adm2 (>15 km and another
   adm2 >10 km closer): KW/QA/BH 0, AE 16, OM 4.
3. Eyeball every Gulf adm2 against its adm1 (124+38+77+60+63) and check
   suspects against published area lists. This caught الشهداء (KW).

## Reparented (5)

| Node | From → to | Evidence |
|---|---|---|
| `kw-ku-qairawan` القيروان (29.301,47.800) | kw-ku العاصمة → **kw-ja الجهراء** | CityPopulation (Kuwait CSO census) locates Al-Qaīrawān district in Al-Jahrā' governorate; Jahra's 28-area list includes Al-Qairawan; coords sit south of الدوحة/مقبرة الصليبيخات among Jahra-side areas (الصليبية، أمغرة), west of the Capital core. |
| `kw-ku-nahda` النهضة (29.303,47.861) | kw-ku → **kw-ja الجهراء** | CityPopulation (CSO) locates An-Nahḍah in Al-Jahrā' governorate; Jahra 28-area list includes Al-Nahda; opensooq area guide: «تتبع محافظة الجهراء إدارياً». |
| `kw-ku-shaab` الشعب (29.351,48.025) | kw-ku → **kw-ha حولي** | ar.wikipedia: «الشعب… منطقة من مناطق محافظة حولي»; Hawalli 17-area list includes Shaab; coords on the Hawalli coast between حولي/السالمية nodes. |
| `kw-ku-shuhada` الشهداء (29.271,48.034) | kw-ku → **kw-ha حولي** | Audit-found (centroid flag: 13.3 km to Capital centroid vs 3.6 km to Hawalli). Hawalli 17-area list includes Shuhada; Hawalli postal table lists الشهداء 47780 under Hawalli; coords inside the south-Surra Hawalli cluster (حطين/السلام/الزهراء). |
| `ae-fu-01-al-gurfa` الغرفة (25.598,56.277) | ae-fu-01 مدينة الفجيرة → **ae-fu-02 مدينة دبا الفجيرة** | Coords 1.6 km from Dibba Al-Fujairah node vs 52.4 km from Fujairah-city node; Dibba Al Fujairah Fort is «in the Al Ghurfah part of Dibba Al Fujairah» (propertyfinder). |

Note on Qairawan/Nahda sources: older area lists (and the Capital
Governorate wiki table) still list both under Capital, and a 2006
Alanba piece shows their تبعية was then undecided/contested. The
census-based assignment (CSO via CityPopulation, Jahra 28-area list
citing census sources) puts both in Jahra — that is the current
administrative reality used here. Flagged so a reviewer who knows the
older lists is not surprised.

## الشعب البحري — distinct, left as-is

`kw-ha-shaab-al-bahri` الشعب البحري (kw-ha, no coords) is NOT a
duplicate of الشعب: it is the adjacent coastal strip (from the end of
the 2nd Ring Road seaward to Harun Al-Rashid St, containing قصر الشعب),
with its own postal office and code range (36350–36362) separate from
منطقة الشعب (35900–35909) in the Hawalli postal tables. Both nodes
stay active under kw-ha. No merged_into.

## Audit flags disposition (no other moves)

- **KW (18 centroid flags)**: الصليبية/الصليبية الصناعية/كبد/أمغرة/النعيم
  are Jahra areas (Jahra area list; centroid is far NW desert);
  جابر العلي/الفنطاس/العقيلة/الظهر/هدية/الرقة/المهبولة/أبو حليفة/
  فهد الأحمد/الصباحية/المنقف are Ahmadi areas (Mubarak Al-Kabeer
  centroid just sits north of them); فيلكا is Capital; الشهداء moved
  (above). مدينة جابر الأحمد checked separately (sources conflict):
  ar.wikipedia + opensooq say Capital administratively — left under
  kw-ku. All other KW adm2 match published governorate area lists.
- **AE (65 centroid + 16 adm3 flags)**: العين + districts (Abu Dhabi
  emirate, centroid in the western desert), Sharjah exclaves
  كلباء/خورفكان/دبا الحصن/وادي الحلو, حتا (Dubai), مصفوت/المنامة
  (Ajman), الذيد/مليحة/البطائح/المدام/الحمرية (Sharjah), دبا الفجيرة/
  الغرفة (Fujairah), Dubai-city adm3s nearer the جبل علي node than the
  مدينة دبي node (JLT/الفرجان/حدائق الاكتشاف/… — Dubai districts, same
  emirate; جبل علي is not their town), RAK northern villages
  غليلة/شعم/خور خوير nearer الرمس (same emirate, مدينة رأس الخيمة is
  the generic bucket), السيوح nearer العوير (Sharjah district, cross-
  emirate nearest is meaningless), العقة (standalone coastal village;
  no source ties it to البدية town — left under مدينة الفجيرة),
  مربح (قدفع beach is *in* the Mirbah area — reverse containment;
  left). Only الغرفة moved.
- **QA (19 flags)**: الريان/الوكرة adm2s — adm1 node coords sit far SW
  of the populated east; all are genuine Rayyan/Wakra municipality
  areas. أم باب (Shahaniya, west coast), لوسيل المارينا (Al Daayen).
  `qa-ra-02` الشحانية (التابعة إدارياً) under Rayyan is already
  inactive (superseded by qa-shn) — correct as-is.
- **BH (11 flags)**: جد علي/مدينة عيسى/الرفاع/سند/عوالي/الصخير/الزلاق
  are Southern Governorate (centroid is in the southern desert);
  السنابس/كرباباد Northern. Coords flag (not parent): `bh-so-hajiyat`
  الحجيات coords (25.700,50.800) fall near the Hawar islands, not
  Riffa — parent (Southern) is right; coords need a sourced fix in a
  coords slice, not invented here.
- **OM (10 centroid + 4 adm3 flags)**: بدبد/سمائل/الجبل الأخضر/الحمراء/
  إزكي/تنوف are Dakhiliyah wilayas; السويق North Batinah; وادي بني خالد
  North Sharqiyah; محوت Al Wusta; ضباب Qurayyat. سداب/البستان/قنتب/يتي
  under ولاية مسقط are correct (Oman Ministry of Information lists
  them as Muscat-wilaya villages) — the flag is because the
  `om-ma-01` node coords (23.588,58.383) sit ~20 km west of old
  Muscat, near بوشر. Coords flag for a coords slice; parentage right.

## Counts / verification

- Node counts unchanged: KW 154, AE 215, QA 115, BH 80, OM 119
  (before = after). KW adm2 per governorate: Capital 37→33,
  Jahra 16→18, Hawalli 17→19, others unchanged. AE adm2 counts
  unchanged (adm3 move within Fujairah).
- Zero duplicate ids, zero orphans in all five Gulf files.
- `build_locations_data.py --country KW/AE` regenerated; `--check`
  green for all 7 countries.
- Locations tests: see commit / slice report.

Sources (web, 2026-12-11):
- https://www.citypopulation.de/en/kuwait/admin/al_jahrā/435__an_nahḍah/
- http://www.citypopulation.de/en/kuwait/admin/al_jahrā/440__al_qaīrawān/
- https://en.wikipedia.org/wiki/Jahra_Governorate (28-area list)
- https://en.wikipedia.org/wiki/Hawalli_Governorate (17-area list)
- https://ar.wikipedia.org/wiki/%D8%A7%D9%84%D8%B4%D8%B9%D8%A8_(%D8%A7%D9%84%D9%83%D9%88%D9%8A%D8%AA)
- https://read.opensooq.com/%D9%85%D9%86%D8%B7%D9%82%D8%A9-%D8%A7%D9%84%D9%86%D9%87%D8%B6%D8%A9-%D9%81%D9%8A-%D8%A7%D9%84%D9%83%D9%88%D9%8A%D8%AA/
- https://www.alanba.com.kw/ar/kuwait-news/4014/10-11-2006-النهضة-والقيروان-تنتظران-حسم-التبعية-الجغرافية-وتعانيان-صراعا-المراكز-الخدمية
- https://kuwaitpedia.com/%d8%a7%d9%84%d8%b1%d9%85%d8%b2-%d8%a7%d9%84%d8%a8%d8%b1%d9%8a%d8%af%d9%8a-%d8%ad%d9%88%d9%84%d9%8a/ (الشعب 35900 vs الشعب البحري 36350, الشهداء 47780)
- https://www.kuwait-history.net/vb/showthread.php?p=21972&mode=threaded (الشعب البحري strip)
- https://ar.wikipedia.org/wiki/%D9%85%D8%AF%D9%8A%D9%86%D8%A9_%D8%AC%D8%A7%D8%A8%D8%B1_%D8%A7%D9%84%D8%A3%D8%AD%D9%85%D8%AF (Jaber Al-Ahmad = Capital)
- https://www.propertyfinder.ae/blog/dibba-tourist-attractions/ (Al Ghurfah part of Dibba)
- https://www.omaninfo.om/mainsections/2 (Muscat wilaya villages)
