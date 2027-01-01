# D1 read budget: exhaustion audit 2027-01-01 (slice D1-a)

Free-tier D1 allows 5M rows read/day **per account** (production +
staging databases share it), resetting at UTC midnight. On
2027-01-01 the budget was exhausted (D1 error 7500): data endpoints
returned 500 while `/api/health` stayed 200 (health touches no DB).
Reference data at the time: taxonomy_options 20,148 rows (19,911
universal `*`), categories 1,572 (EG 222), locations 10,892
(EG 7,186), users/listings ~0. With an empty market, browse/search
were cheap; the burn was reference-data reads repeated per origin
hit, multiplied by deploys (Workers Cache is cold per version),
audit/probe traffic across 7 countries x 2 environments, and every
credentialed or country-implicit request bypassing the shared cache
(router downgrades credentialed public answers to `private,
no-store`; public caching requires an explicit country in the URL).

Rows-read figures below are measured on the 0080 seed in local
SQLite (returned rows + EXPLAIN QUERY PLAN scan ranges); D1 has no
local rows_read meter, so treat scan ranges as the estimate.

## Heaviest read paths (before this slice)

| Path | Rows read per origin hit | Why |
|---|---|---|
| `GET /api/meta/categories` (full **and** `view=summary`) | ~20,004 scanned, 2,266 returned + 222 categories | `loadDbOptionMap`: `kind IN (...)` not in any 0080 index; planner ranges by `country_code` only. Server ignored `view=summary`, so the home grid paid the full posting-form cost. ~250 origin hits = the whole free day. |
| `GET /api/meta/catalog/phones?brand&model` (variants) | 5,000 returned (LIMIT), 11,355 in set | Whole `phones.storage`+`phones.color` sets read, `parent_value` filtered in JS; LIMIT silently truncated variants. |
| `GET /api/meta/catalog/cars?brand&model` (trims) | 3,006 | Whole `cars.trim` set, JS parent filter. |
| `GET /api/meta/catalog/cars?brand` (models) | 1,654 | Whole `cars.model` set (Toyota keeps 135). |
| `GET /api/meta/catalog/phones?brand` | 1,021 | Whole `phones.model` set. |
| `GET /api/locations/{get,path}/{id}` | country locations (EG 7,186) | `loadLocationPath` read the whole country to build one breadcrumb. |
| `GET /api/locations/locate` | country locations with coords | Nearest computed in JS over the country set. Still open. |
| `GET /api/search/multi-location` | country locations + synonyms | Place resolution + descendant expansion in JS. Still open. |
| `GET /api/locations/children?q=` (no level) | country locations | Arabic-normalized ranking in JS; `level=` narrows via index. Still open. |
| Listing create/edit (aliases) | sum of supplied fields' set sizes (model 1,654 + trim 3,006 + ...) | `loadTaxonomyAliases`: `lower(value_key/label_ar/label_en) IN (...)` ORs scan each set. Still open. |
| Zero-result search | up to 5,000 vocab rows/token | Fuzzy prefix range `term >= first-letter`. Empty FTS today. |
| Browse with `facets=1` | 4 aggregate scans of the filtered set | Opt-in, first page only. Cheap while market empty. |
| Market/landing aggregates | 3 GROUP BY scans, LIMIT 40k/100k/200k | `aggregates()` in phase7-seo. Cheap while market empty. |
| Sitemap index/parts | COUNT + GROUP BY over active listings | Cheap while market empty; listings tier cache 60s. |
| Minute cron (`* * * * *`) | 5 due-row probes x 1,440/day | No leading status/state index on calls/auctions/deliveries/broadcast jobs: full table scan per minute once tables grow. |
| Hourly cron | ~30 retention DELETEs + ~15 sweeps + phase5/6/7 per country | Bounded batches; tables near-empty today. |
| Health | 0 | No DB. Explains health 200 during the outage. |

## Fixed in this slice

1. **Catalog parent predicate in SQL** (`catalogParentValue` in
   groupc.mjs, used by `catalogFromDb`): models 1,654 -> 135
   (Toyota), trims 3,006 -> a handful, phone variants 5,000
   (truncated) -> ~10 complete. Generic catalogs unchanged.
2. **`view=summary` honored** (`metaCategories`): tree + names +
   icon only, zero taxonomy_options queries, `fields: []`,
   `options_source: 'summary'`. Home/interests/waitlist callers
   already sent the parameter. Full view unchanged.
3. **Location breadcrumb walks parents by PK**
   (`loadLocationPath`): EG 7,186 rows -> depth (~3). Cycle/broken/
   foreign/inactive chain still fails closed; only chain rows are
   validated now.
4. **Migration 0082** (apply staging, then production; not while
   the daily budget is exhausted -- index creation scans
   taxonomy_options once, ~20k rows): covering indexes
   `idx_taxonomy_options_kind_cover` (optionMap scan 20,004 ->
   2,266) and `idx_taxonomy_options_catalog_cover` (catalog range
   by parent_value), plus minute-cron due-row indexes on
   calls/auctions/notification_deliveries/
   notification_broadcast_jobs. Code is correct before 0082 lands;
   0082 only removes the scans.

Estimated saving per origin hit: meta/categories summary
~20.2k -> ~0.2k rows (-99%); full ~20.2k -> ~2.5k (-88%, needs
0082); catalog clicks -92% to -99.8%; location path -99.9% (EG).
At the old mix, ~250 uncached meta/categories hits exhausted the
day; after this slice the same traffic is ~1-3% of the budget.

## For the cache slice (not done here)

- `meta/catalog/*` and `meta/{car,phone}-{models,trims,variants}`
  carry `s-maxage=300` and **no Cache-Tag** (`cacheTagsFor` has no
  entry), while categories carry the taxonomy tier
  (`s-maxage=3600`, tag `taxonomy-<cc>`). Align catalogs to the
  taxonomy tier + tag so a taxonomy purge covers them.
- Credentialed requests (Authorization or session cookies, which
  the web client attaches whenever signed in, and the Pages proxy
  forwards) never read or fill the shared cache, and
  country-implicit requests are `private`. Reference data
  (categories/catalogs/locations) is identical for signed-in and
  anonymous readers of the same explicit country; consider serving
  those paths from the shared cache even when credentialed (the
  stored body is generated anonymously), or stop attaching
  Authorization to reference-data GETs in the clients.
- Verify whether Pages-Function subrequests to api.shaary.net hit
  the Workers Cache in front of shaary-api (check `cf-cache-status`
  / `x-cache` on two anonymous explicit-country requests) -- if
  they bypass it, every www visitor is an origin hit regardless of
  Cache-Control.
- Still-open query shapes above (locate, multi-location,
  children?q without level, alias canonicalization, fuzzy vocab)
  are the next query-side targets; none is hot while the market is
  empty, but locate/children?q are per-keystroke/per-posting.
