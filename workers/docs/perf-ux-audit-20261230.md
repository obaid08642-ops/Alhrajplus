# Perf / backend / DB / UX-UI audit — 2026-12-30 (slice/imp-perf-backend)

Base: origin/main a49127e1. Local only; nothing measured against
production. No payments anywhere in this slice.

## Already existing (verified in code, not re-implemented)

- Cache: tiered public Cache-Control (listings 60s / taxonomy 3600s
  s-maxage, stale-while-revalidate, stale-if-error), Workers Cache +
  Cache API, canonical cache keys (tracking params dropped, country
  folded), Cache-Tag purge on listing/taxonomy mutation, in-flight
  coalescing, credentialed downgrade to private/no-store, read
  replica sessions. ETag/304 existed only for SEO HTML.
- DB: 135 indexes in migrations 0001-0068 (browse/category/city/
  region/district/seller/price/popular-expression/geo/boost,
  FTS5 Arabic search with synonyms + fuzzy did-you-mean, keyset
  cursor pagination with capped legacy OFFSET, limit+1 probe
  instead of COUNT(*), batched impression writes).
- Payload/media: explicit publicListing allowlist (contact attrs
  stripped), lazy/async images with dimensions, srcSet/sizes +
  fetchPriority on LCP/card images, LQIP, route-level React.lazy
  for ~70 pages, dynamic model-viewer import.
- UX/a11y: Skeleton + EmptyState components (web + mobile), skip
  link, 506 aria-labels, focus-visible styles, prefers-reduced-
  motion, 48px touch targets on card actions, offline banner,
  debounce + AbortController in search, FlatList on mobile.

## Competitor free features vs Shaary (Haraj, OpenSooq, dubizzle/OLX,
## Facebook Marketplace, eBay free tier)

Already present (no duplication): saved searches + alerts,
price-drop alerts, favorites/watchlist, compare, recently viewed,
similar listings, seller response time, follow seller/category/
city, share + QR, map/nearby, reels/stories, auctions, offers,
buy requests, free/giveaway section, trade-in, car file, viewings,
jobs/CV, drafts/autosave, duplicate/republish, bulk import,
trending/deals, verified/trust badges, report/block/mute/hide,
chat + calls, dark theme, PWA install prompt, web share.

Gaps found that are free and valuable are implemented below;
the rest are owner proposals at the end.

## Implemented in this slice

1. **Browse/search cards now carry photos + category/city names.**
   `browseListings` shipped `publicListing` alone (no `images`,
   `category: null`, `city: null`), so home/search/category grids
   rendered text covers while similar/favorites showed photos.
   Now uses the same batched `attachFullCards` (2 queries/page),
   whose media+taxonomy queries run in parallel (was sequential)
   with a SQL `LIMIT 2000` bounding DB->Worker transfer.
2. **Slim card payload `?view=card`** (opt-in; default contract
   unchanged), adopted by web Home/Search/Category/HomeDiscovery
   and mobile Home/Search. Drops the duplicated `attrs` object
   (identical to `custom_fields`), caps description at a 280-char
   excerpt (`description_truncated: true`), keeps cover image only
   (`image_count` preserved), strips media arrays from
   custom_fields.
3. **ETag / conditional revalidation for public JSON.** Public
   cacheable GET/HEAD 200s get a strong `sha256-` ETag;
   `If-None-Match` (exact/weak/list/`*`) answers bodyless 304.
   Credentialed, private-path, no-store, range and encoded
   responses are excluded; CORS headers are preserved.
4. **Migration 0069 indexes.** Browse price sorts order by
   `COALESCE(price_minor, …)`, which the bare-column price index
   cannot serve — every price-sorted browse temp-b-tree sorted the
   country's active listings. Two expression indexes (asc/desc,
   text pinned to the route by test) + a covering card-media batch
   index. Renumber at merge simulation if a parallel slice claims
   0069 first; apply once, in order, with the code.
5. **UX/a11y small fixes.** Shared `EmptyState` is now a
   `role="status"` live region; shared UI `ListingCard` image gets
   responsive `srcSet`/`sizes` + optimized src (parity with the
   listings card); seller-storefront empty catalog announces itself
   and offers a next action instead of dead text.

## Measurements (local, synthetic; reproduce: workers/scripts/bench-perf-ux.mjs)

- Browse page, 24 cards, representative row (1200-char description,
  10 images): **92,483B -> 46,595B (-49.6%)** with view=card, and
  the smaller payload now includes cover image + category/city
  names the larger one lacked.
- Revalidation: 46,595B body -> **0B body on 304**; SHA-256 cost
  0.53ms/op at that size (native crypto; a JS cyrb hash measured
  slower, 0.91ms/op, so SHA stays).
- SQLite (python3, synthetic 100k active listings one country,
  LIMIT 25): price_asc **143ms -> 0.02ms**, price_desc
  **345ms -> 0.03ms**, temp b-tree gone, identical first page.
  Card-media batch (200k media rows, 24 listings):
  **0.41ms -> 0.24ms**, temp b-tree gone.
- Honest costs: browse pays +2 batched D1 queries/page for full
  cards (parallel; previously photo-less), public responses pay
  one body clone + hash, and 0069 adds write cost on listing
  price/status updates and media inserts.

## Tests

- New `workers/test/perf-ux-20261230.test.mjs` (7 tests): ETag
  matching, router 304 + credentialed/no-store exclusion, slim
  card contract + byte reduction, browse source contract,
  migration/route expression pinning, and a real-SQLite
  integration test (all migrations incl. 0069, seeded listing +
  media: full cards, view=card, EXPLAIN uses the new index).
- Existing suites re-run green: public-cache, listings,
  browse-trust-filters, listings-total-exact (46), s15,
  engagement, scale-boost-cache, index-malformed (37).
- Not run: workers typecheck and frontend/mobile test suites —
  no node_modules/yarn in this worktree (node:test type-stripping
  exercised the TS router/listings paths instead). Owner/CI should
  run `yarn typecheck` + frontend tests before merge.

## Owner proposals (not implemented; need Ahmed's decision)

1. **Nearest-sort bounding box**: `nearest/farthest` orders by a
   distance expression with no geo prefilter, so it scans the
   country's active listings. A lat/lng bounding-box prefilter
   (expanding radius) changes semantics for sparse areas — needs
   a product call on radius/fallback.
2. **Facet counts** (eBay/dubizzle style: counts per category/
   city/price band beside filters). Real value, but each facet is
   an extra aggregate query per search; needs a budget decision
   (cache TTL, which facets, mobile layout).
3. **Keyboard shortcuts** (`/` focus search, `?` help — eBay/
   GitHub pattern): absent today; cheap, but shortcut discover-
   ability/localization is a design decision.
4. **Search-within-seller-store** (dubizzle/eBay store search):
   storefront catalog currently pages without a query box.
5. **min_rating / seller_type filter cost**: both evaluate
   per-row EXISTS/json_extract over the browse set (synthetic
   min_rating scan ~205-287ms at 100k). Materialized seller
   rating/trader columns would fix it but touch trust truth —
   owner + trust-slice decision, not a perf-only change.
6. **Default view=card for all browse clients** once web/mobile
   adoption is proven live; keep default full until then for
   contract safety. Also consider `view=card` for discovery/
   similar/favorites lists.
7. **Image CDN transforms for R2 media** (width/format variants):
   srcSet only helps Cloudinary URLs today; R2 covers ship full
   size. Needs the media/owner decision on transform service —
   no paid service assumed.
