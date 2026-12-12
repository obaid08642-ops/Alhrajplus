# Strong search (token/prefix index, autocomplete, similar)

## What existed before
- Arabic normalization (ة/ه, ي/ى, hamza/alef, diacritics, tatweel,
  Arabic-Indic digits, Latin lowercase) and a normalized `search_blob`
  with dialect synonyms injected from the taxonomy.
- BUT every hot path matched that blob with an **unanchored `$regex`**
  (listings `q`, `/search` `$text`+regex fallback, suggest, saved-search
  run, agent/inventory search, map, multi-location) — no index can serve
  an unanchored regex, so each query scanned the country's listings.
- Autocomplete existed (web TopBar + mobile, debounced) but matched by
  regex substring from 1 char (web), ranked by recency only.
- Similar listings existed (web+mobile detail) but ranked by title-token
  regex overlap + same-city bonus only: no make/model/year ladder, no
  district→city→region widening.
- No matched-term highlighting anywhere.

## What is built now
- **Index fields on each listing**: `search_tokens` (normalized tokens
  from the blob, dialect synonyms included, cap 160) and
  `search_prefixes` (every prefix of every token, cap 900; raw
  category/subcategory keys get no prefixes so "مرسيدس C" narrows to the
  C200 instead of matching "cars"). Maintained on create, edit, bulk
  import update, data-integrity repair and the startup backfill;
  deleted listings take their index with them; hidden/pending/banned
  rows are excluded by the shared public filter on every read.
  Compound indexes `(country_code, search_tokens)` and
  `(country_code, search_prefixes)` are created at startup, plus
  similar-pool indexes on `custom_fields.model/brand` and subcategory.
- **Search** (`/listings?q`, `/search`, saved-search run, agent +
  inventory search, map, multi-location): per-token indexed equality
  (exact token or prefix), dialect-expanded. Legacy unanchored regex
  remains ONLY as a fallback when the indexed search finds nothing
  (rows not yet backfilled) and for fuzzy typo tolerance after that.
- **Backfill**: `backend/reindex_search_blob.py` — dry-run by default,
  `--apply` (requires explicit `MONGO_URL`+`DB_NAME`) writes blob +
  tokens + prefixes idempotently in batches. Run it once after deploy;
  until then un-backfilled rows are reachable only via the regex
  fallback, and a partially-backfilled corpus can miss legacy rows when
  the indexed search already returns something.
- **Autocomplete** (`GET /search/suggest`): from 2 typed chars, last
  token = indexed prefix (dialect-expanded), earlier tokens must match;
  narrows as the user types; country-isolated; ranked by title-prefix
  match, views, recency, with popular logged searches of the same
  country as a tail. Web TopBar (180 ms debounce, 2-char floor) and
  mobile search (220 ms) both wired, matched text highlighted.
- **Similar listings** (`GET /listings/{id}/similar`, also SEO/agent
  rail): tier ladder same model+year → year ±1 → ±2 → same model any
  year → same make/brand → same subcategory → same category →
  title-token overlap; inside each tier nearest area first
  (district → city → region → country), then views/recency. Generic via
  `custom_fields` brand/make/model/year when present. Excludes self,
  viewer-hidden, blocked sellers, banned/demo/non-active rows; strictly
  the listing's own country (unknown market = empty rail). Candidate
  pools widen only until the rail fills (≤200 rows per pool).
- **Highlighting**: web `frontend/src/lib/highlight.js` + mobile
  `mobile/src/highlight.js` render plain text parts (`<mark>` / nested
  `<Text>`), never HTML — listing titles cannot inject markup.
  Normalization mirrors the backend, so ة/ه, diacritics and digit
  variants highlight correctly. Used in web suggestions + search-result
  cards and mobile suggestions + result cards.

## Honest limits
- Prefix matching replaces mid-token substring matching on the indexed
  path ("phone" no longer matches "iphone" unless the legacy fallback
  fires on an otherwise-empty result). This is the standard trade for
  indexed autocomplete.
- Token/prefix caps (160/900) truncate very long descriptions; title
  tokens come first so truncation drops description tail.
- Similar ranking is tier-first, then geo: a same-model+year listing in
  another city outranks a same-district ±1-year listing. Geo is the
  tie-breaker inside each match tier, per "same model+year first".
- Make/model/year come from `custom_fields`; categories without them
  fall back to subcategory/category/title tiers. Year stored as a
  string is parsed; unparseable years rank as "any year".
- Autocomplete popularity uses listing views + logged search counts;
  there is no per-user personalization and no typo tolerance in
  suggest (search itself keeps the RapidFuzz fallback).
- Index fields roughly add a few KB per listing; multikey indexes grow
  with corpus size. A dedicated search engine remains the escape hatch
  if inventory outgrows Mongo multikey indexes.
