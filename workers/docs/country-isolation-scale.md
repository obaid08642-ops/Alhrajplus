# Country partition, total isolation, and scale foundations

Owner order 2026-12-21 ~15:28 Riyadh. Binding on every migration phase and
its gate. Full plan: `cloudflare-migration-plan-2026-12-21.md` (goal hidden
files), section "strong per-country scale + total isolation".

## Rule

Country is the partition key in every layer from day one, not a filter added
later. A user who chose Egypt (EG) never sees a Saudi (SA) listing on any
surface: browse, search, recommendations, stories, trending, map, sellers,
favorites, notifications, SEO, snapshots, cache, AI results. Any
cross-country leak fails the phase gate outright.

## Resolution (one country per request)

Precedence: explicit user choice > stored account/device choice >
Cloudflare IP detection (guest first visit) > declared default. Explicit
choice always beats IP. Supported allowlist (production parity):
SA, AE, KW, QA, BH, OM, EG, mirrored by the seeded `countries` table
(`is_active=1`). An explicit unsupported/malformed country is rejected
`400 country_unsupported`; it is never silently substituted with another
country. Implemented in `src/logic.mjs` (`resolveCountry`), used by the
router; every later handler inherits the resolved country, and cross-country
access exists only as a separate permissioned admin path.

## Database: partitioned now, one D1 per country when needed

- Today: one shared D1; `country_code NOT NULL` on every country-scoped
  table, leading its browse/search/queue indexes; composite FKs (0001) and
  isolation triggers (0002) force child rows to carry their parent's
  country and media keys to start with `<cc>/`. The database rejects leaks
  even if app code errs.
- Routing from day one: handlers call `dbForCountry(env, country)` and never
  read `env.DB` directly. It returns the per-country binding `DB_<CC>` when
  wired, else the shared `DB`. Splitting a country onto its own D1 database
  (independent storage, reads/writes, backup/restore) is then one binding
  plus migrating that country's rows, with zero query rewrites.
- Split thresholds (decide before they bite): a country passes ~60% of the
  free D1 storage cap (500MB) or ~60% of daily reads/writes, or needs
  independent restore/maintenance. A split runs behind its own gate: copy,
  count, sample, cut over, rollback path.
- Identity is global on purpose (one user, one social/OTP login); activity
  is country-scoped (listings, favorites, notifications, coins per country).
  Sessions/OTP carry no country. Every new table must declare in review:
  country-scoped or global, and why.
- Scale shape: hot queries start country > status > sort key; cursor
  pagination on `(created_at, id)`, never deep OFFSET; counters aggregate
  through the outbox in batches, never one write per view.

## Search, snapshots, cache

- FTS5 search always joins listings with a mandatory country predicate;
  suggest/trending/recommended/stories/map/nearby/similar likewise. At
  country scale, a per-country FTS index (`listings_fts_<cc>`) behind the
  same search interface; dialect synonyms are per country.
- Every cache/snapshot/search/media key is built by `scopedKey()` and starts
  `<cc>/...`; hand-built unscoped keys are a gate failure. Shared-cached
  responses carry the country explicitly in path/query (cache key); if
  country ever comes from a header/cookie, add `Vary` or drop shared caching.
- Cache invalidation is country-scoped: an Egyptian listing change purges
  Egyptian snapshots only. Browse snapshots generate per
  country/category/city on R2 and read from the edge without hitting Workers.

## Chat, auctions, media, queues

- Durable Object names start with the country (`<cc>:chat:<id>`,
  `<cc>:auction:<id>` via `doName()`); conversation/auction country equals
  their listing's country in the schema. No room, presence, or typing
  crosses a border.
- R2 keys start `<cc>/...` (enforced by 0002 triggers); signed upload URLs
  are prefix-scoped; cleanup runs one country prefix at a time.
- Queue/outbox/cron payloads carry `country_code`; heavy batches drain per
  country with fairness caps so a huge country cannot starve a small one.

## Frontend

- Explicit country path on web (`/eg/...`, `/sa/...`) is the display/SEO
  source of truth; sitemaps/hreflang per country. Switching country is an
  explicit action that reloads the whole country context (listings,
  currency, cities, categories, dialect, phone formats) with no leftovers
  in screen or local cache.
- Country data (cities/categories/synonyms/templates) ships as per-country
  bundles loaded on demand; device cache keys are country-scoped.
- Mobile: same rule; Maestro switches EG<->SA and asserts no listing, city,
  or currency from the previous country appears.

## Heavy precise ops

Edge-light: snapshot/cache browse, cached popular search, DO chat/auctions,
batched counters. Heavy/precise (complex search, fraud/trust, admin
reports, price valuation, index/snapshot rebuilds, media cleanup) goes to
outbox/queue + cron batches per country, or stays on FastAPI/Mongo during
the mix transition until its replacement passes its gate; one source of
truth per entity at any moment. Every heavy op has an idempotency key,
per-country/user rate limits, backoff retries, country-tagged audit, and
safe re-runs with no double effect. The Workers free 10ms CPU cap is a
design rule: a route measured over it is batched/queued, stays in the mix,
or waits for the owner's paid decision; safety/precision is never weakened
to fit the cap.

## Honest free-tier limits vs millions concurrent

These foundations make growth possible without a rebuild; they are not
millions concurrent on the free tier. Workers 100k dynamic requests/day,
D1 5M reads / 100k writes per day, Durable Objects 100k requests/day are
real caps. Mass browsing passes only because it serves from cache/R2
snapshots and the edge (Pages/static unlimited); dynamic actions (publish,
chat, bid, uncached search) hit those caps. True millions concurrent means
a paid step (Workers Paid first), per-country database splits, and measured
load proof: full-day simulation plus per-country and combined concurrency
peaks, before/after numbers, before any millions-ready claim. That load
proof is still owed.

## Gate tests (every phase)

Seeded EG+SA fixtures with distinctive titles; every new surface checked
both directions (EG request contains no SA id/title and vice versa),
including direct links, snapshots, and cache after the other country's
request. Negative tests: malformed/unsupported country = 400 with no
substitution; child row with foreign country = database abort; unscoped
cache/R2/DO key = unit failure; frontend country switch leaves no residue.
Implemented now in `test/country-isolation.test.mjs` (logic, router, DB
routing, and migrations applied to real SQLite); each phase extends it.
A leak is a red gate: record, fix at the root, re-run the whole isolation
suite before the phase closes.
