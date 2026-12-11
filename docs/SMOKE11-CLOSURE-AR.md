# Smoke round 11 — closure

Commits: `21a8dfe` (trust test fake), `4e2f4f1` (sitemap capsule+nested), `f034f7a` (Q&A/comments), plus phase9 assertion update in this commit. No GitHub writes.

## 1. Trust test failure — test fake, not product
`_seller_trust_map` compound `_id` + `$ifNull` group shapes crashed the hand-rolled aggregate fake; best-effort swallow returned `{}`. Proven product-correct under mongomock-motor (seller1 established/53, newbie no badge). Fake now evaluates compound/`$ifNull`, Mongo-true `$sum`/`$avg`; test strengthened. Phase5 22 + phase7 33 + round4/7 regressions 12 passed.

## 2. Route coverage — Q&A + comments family 0/11 → 11/11
Smoke 324 → **365/365** (+41). AST coverage 42.6% → **45.5%** (188/413).
Defects fixed: P0 every comment create 500'd after insert (ObjectId in response → duplicate retries); raw phone/link/@handle masked pre-storage, banned-word/bank comments 422 (behavior change); block bypass via third-party reply; idempotent retry at rate cap 429; comment report dedupe/country; delete isolation+audit; blocked-author filter after limit skewing totals; admin Q&A queue silent SA fallback → 422.

## 3. Sitemap capsule parity + nested index
Aggregations project `capsule_facts` (salary-disclosed count, district/city bounds, sectors); merge unions evidence; jobs gate mirrors page verdict, city page not jobs-gated; counted fallback fail-closed. Nested listings index beyond 1,000 children instead of truncation; beyond-inventory 404 from cached count; bounded cache. 21 new tests; SEO guard 58/58.
Residual: projection whole-group vs page newest-500 sample — one-directional (sitemap may include, never orphan indexable).

## Independent re-review (coordinator, actually run)
Smoke re-run **365/365**; SEO guard 58/58; wiring 386/301/0 broken; i18n 2272/0. Phase9 `test_bid_broadcasts_use_public_projection` literal assertion was stale vs round-10 `public_top = _public_bid(top)` — product verified correct, assertion updated; phase9+phase5+sitemap suites **50 passed**. No frontend change this round, CRA build not re-run.

## Honest remainder
No live Mongo/browser/device; aggregation expressions shape-tested only; coverage 45.5% — next families remain; name/domain owner-deferred.
