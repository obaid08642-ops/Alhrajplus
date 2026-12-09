# Search upgrade plan — from regex-over-Mongo to a real search index

Status: proposal (audit batch 4). Owner decision needed only at Phase 2
(hosting for the search service). Phases 0–1 need no new infrastructure.

## Where search stands today (`backend/search_engine.py`, 227 lines)

What works and must be preserved:

- `normalize_arabic()` — strips tashkeel, unifies alef/ya/ta-marbuta
  variants, maps Arabic-Indic digits to ASCII. This is the product's
  search moat for Gulf/Egypt dialect queries; any new engine must index
  and query through the *same* normalization.
- `build_search_blob()` — one normalized blob per listing (title,
  description, category, subcategory, city, district, custom fields),
  already stored on the document, so a backfill source already exists.
- Public-visibility and per-country filters are centralized
  (`public_listing_filter*`) — the index must mirror them exactly.

Hard limits of the current design:

1. **Exact search is an unanchored regex per token** (`$and` of
   `{"search_blob": {"$regex": …}}`). Unanchored regexes cannot use a
   B-tree index, so every query scans the matching country's documents;
   `count_documents` repeats the scan. Fine at tens of thousands of
   listings, painful at hundreds of thousands.
2. **Typo tolerance is capped at the 4,000 most recent listings**
   (`_fuzzy_fallback(candidate_pool=4000)`): the RapidFuzz fallback loads
   up to 4k documents into the API process and scores them in Python.
   Older listings can never be typo-matched, and the fallback's latency
   grows linearly with pool size on a 0.5 CPU / 512 MB instance.
3. **No relevance ranking** — results are sorted by the caller's sort
   (recency/price), not by match quality; no faceting, no synonyms
   (e.g. جوال/موبايل/هاتف), no stemming, no search analytics.
4. `suggest()` is another regex scan (×4 oversampling) per keystroke.

The codebase's own competitor scorecard already flags the ~500k-listing
ceiling; the mechanisms above are why.

## Recommendation: Meilisearch (self-hosted sidecar service)

| Criterion | Meilisearch | Typesense | Algolia (SaaS) |
|---|---|---|---|
| Typo tolerance out of the box | Excellent, built-in | Good | Excellent |
| Arabic | Unicode tokenizer; works well with our pre-normalized blob | Similar | Best-in-class, paid |
| Ops | Single binary, one container | Single binary, one container | None |
| Cost at our scale | One 2 GB instance ≈ a small VPS/Cloud Run service | Similar | Per-record + per-search pricing grows with success |
| Data residency (Gulf) | Self-host anywhere, incl. me-central1 | Self-host | Vendor regions |

Meilisearch wins on typo tolerance (the feature our users already rely
on via the RapidFuzz fallback) and operational simplicity. Typesense is
an acceptable substitute; the phased plan below is engine-agnostic until
Phase 2.

## Index design

- One index per environment: `listings_<env>`.
- Document = the listing's public projection only (never index private
  fields): `id, slug, title, search_blob, category, subcategory,
  country_code, city, district, price, currency_code, status,
  moderation, is_demo, created_at, seller_id`.
- `filterableAttributes`: country_code, category, subcategory, city,
  status, moderation, is_demo — the index query re-applies
  `public_listing_filter` semantics as filters, so demo/test visibility
  and country scoping cannot leak through search.
- `searchableAttributes`: `search_blob` first (already normalized),
  then raw `title` for exact-phrase boosts.
- `sortableAttributes`: created_at, price.
- Synonyms (admin-curated, seeded): جوال/موبايل/هاتف, سيارة/مركبة,
  شقة/سكن — dialect pairs the normalizer cannot unify.

## Phased rollout

**Phase 0 — Measure (no user-visible change).** Log zero-result rate,
fuzzy-fallback hit rate and p95 search latency per country (the
`_metrics` endpoint already aggregates paths; add search counters).
Decision gate: proceed when zero-result rate or p95 crosses agreed
thresholds, or listing count approaches ~150k.

**Phase 1 — Shadow index.** A backfill script walks `listings` in
`id` order and indexes the public projection; a change-stream or
write-path hook keeps it fresh in shadow mode. A nightly job compares
engine results vs regex results for a sampled query log (top-100
queries per country): recall overlap and zero-result deltas reported,
nothing user-facing changes.

**Phase 2 — Dual-write + read switch behind a flag.** Listing
create/update/delete writes go to Mongo (source of truth) and the
index (idempotent upserts keyed by listing id; failures queue to the
existing outbox pattern, never block the user write). Reads switch per
country behind `SEARCH_ENGINE=meili` feature flags, regex path kept as
automatic fallback on engine error/timeout (>300 ms budget).

**Phase 3 — Retire and extend.** Remove `_fuzzy_fallback` and the regex
exact path once the flag is global for two weeks; add facets
(category/city counts), synonyms admin UI, and search analytics
(top queries, zero-result queries) feeding SEO category pages.

## Risks and mitigations

- **Normalization drift** between indexer and query path → both call
  the existing `normalize_arabic()`; a contract test indexes known
  dialect pairs (e.g. "ايفون ١٣" vs "iPhone 13") and asserts hits.
- **Visibility leak** through the index → index only the public
  projection and re-apply the public filter as engine filters; add the
  demo/test policy tests against the engine path before the read switch.
- **Another deployment topology** (the repo already has four) → the
  search service ships as one more container in the *existing* primary
  topology only, configured by `MEILI_HOST`/`MEILI_MASTER_KEY` env vars;
  when unset, the app runs exactly as today.
- **Reindex cost** → backfill is resumable and rate-limited; full
  reindex of 500k small documents is a batch job, not a migration —
  Mongo stays the source of truth throughout.
