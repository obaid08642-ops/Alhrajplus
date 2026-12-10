# SEO S3 — Intent landing pages: frontend ↔ backend contract

Human pages (`frontend/src/pages/IntentLandingPage.js`, lazy route
chunk; entry bundle unchanged) render at the same URLs the bot
surfaces serve, from the same live facts, under the same quality
gate — no cloaking. The category hub (`CategoryPage.js`) follows
the same contract for `country-category`.

## Routes (canonical, crawlable `<a href>`)

| Type | URL | Listings filter |
|---|---|---|
| city | `/city/:locationNodeId` | `location_id`, endpoint country |
| city-category | `/city/:locationNodeId/:categoryKey` | `category`, `location_id` |
| make-model | `/model/:category/:brandSlug/:modelSlug?country_code=CC` | `category`, `cf[brand]`, `cf[model]`, `country_code` |
| city-make-model | `/city/:locationNodeId/model/:category/:brandSlug/:modelSlug` | above + `location_id` |
| jobs-segment | `/jobs/:sector?country_code=CC` (sector = jobs subcategory key) | `category=jobs`, `subcategory`, `country_code` |
| jobs-city | `/city/:locationNodeId/jobs/:sector` | above + `location_id` |

Brand/model segments are catalog slugs (`catalog_slug`, `+` ->
`-plus`); the frontend resolves slug -> stable key via
`/meta/catalog/:category`, and the endpoint's resolved catalog
names win for the grid query. Country scope: pinned by
`?country_code=` (make-model, jobs-segment, category hub) or by
the city node (its country outranks the visitor's stored country
and any pin). Non-canonical casing (category/slugs/city id/
country_code) and legacy category/sector values 301 in one hop to
the canonical URL on the server.

## Gate / capsule / hreflang: `GET /api/seo/landing`

The human pages consume the landing-data endpoint for everything
that decides indexability or quotes market facts:

    GET /api/seo/landing?type=city-make-model&city_id=sa-ruh&category=cars&brand=toyota&model=camry
    GET /api/seo/landing?type=make-model&category=cars&brand=toyota&model=camry&country_code=SA
    GET /api/seo/landing?type=jobs-city&city_id=sa-ruh&sector=drivers_logistics
    GET /api/seo/landing?type=country-category&category=cars&country_code=SA
    GET /api/seo/landing?type=city&city_id=sa-ruh

Response: `{type, country_code, city_id, category, canonical_path,
canonical_url, count, distinct_sellers, priced_count, sample_n,
sample_truncated, price_min, price_median, price_max, stats_kind
(price|salary), stats_period, currency, currency_code, updated_at,
capsule_text_ar, facets, gate:{state,indexable,threshold,
min_sellers,reasons}, labels:{heading,place,country,city,brand,
model,sector,sector_key,category}, available_languages,
alternates:[{hreflang,url}], siblings:{cities,models,categories,
sectors:[{label,path,url}]}}` — computed over the same query,
capsule and gate as the bot HTML, including `SEO_LANDING_MIN_<TYPE>`
env retunes. Type/city combos that do not match a real page
(e.g. `make-model` + `city_id`) are 404, as are unsupported
countries and city/country mismatches — never a silent fallback
into another market.

Rules the frontend follows:

- **Indexable** only when the endpoint gate says so. While loading
  or when the endpoint is unreachable the page is `noindex, follow`
  (fail-closed); the local mirror in `src/lib/intentFacts.js`
  (thresholds below) only drives the thin/empty copy, never an
  indexable verdict the bot might reject.
- **Hreflang** alternates come from the endpoint: only indexable
  equivalents (`ar-{CC}` country pages, `ar` self for city pages).
  A thin/empty page emits `x-default` only, exactly like bot HTML.
- **Capsule** numbers (count, median/range at ≥5 honestly priced,
  salary stats monthly-only for jobs, updated date, sample label)
  and the Arabic H1/description (`labels.heading`,
  `capsule_text_ar`) are the bot page's own. Other languages keep
  localized templates with the same numbers.
- **Sibling links** are the endpoint's indexable children only
  (orphan prevention without thin links), rendered up to 60 per
  section; local derivation is only the endpoint-down fallback.
- **Zero inventory**: bots/agents get 404 + noindex, humans the
  honest empty state + noindex. Below gate: 200 `noindex, follow`
  both sides, out of sitemaps.
- Category hub filtered views (sub/location/cf/price/days) are app
  state: canonical stays the unfiltered hub, page is noindex.

## Quality gate thresholds (mirror, fallback only)

| Type | Min listings | Min distinct sellers/employers |
|---|---|---|
| country-category | 10 | 3 |
| city | 10 | 3 |
| city-category | 8 | 3 |
| make-model | 8 | 3 |
| city-make-model | 5 | 2 |
| jobs-segment | 8 | 2 |
| jobs-city | 5 | 2 |

Plus a distinct local fact capsule. Price/salary median/range only
with ≥5 honestly-priced listings in the page country's currency
(jobs: monthly salaries only; auctions, free, on-request and
services rates never feed a median).

## Speed

Intent page + facts lib are a lazy chunk; only route declarations
land in the entry bundle. Listing images: lazy, `srcset`, reserved
4:3 aspect (CLS), alt = title + category + city. The endpoint is
`public, max-age=60` when the country is pinned (city node or
explicit `country_code`), `private, no-store` when geo/cookie
resolved it.
