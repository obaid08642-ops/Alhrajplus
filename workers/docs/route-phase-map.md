# Route → phase map — Phase 0 manual review (slice A) + gate fix

> **Gate fix (2026-12-21, supersedes the 583 counts below):** independent
> review (`phase0-gate-review-2026-12-21.md`) proved the appendix's 583 was
> server.py alone minus HEAD. AST extraction of the backend decorators
> (prefixes: `api`=/api, `admin_router`=/admin included under `api` ⇒
> /api/admin, locations router=/api/locations, KYC router included under
> `api` ⇒ /api) gives **609 routes: server.py 586 + locations.py 14 +
> kyc_verification.py 9; methods GET 280, POST 210, DELETE 42, PUT 33,
> PATCH 7, HEAD 3, API_ROUTE 32, WEBSOCKET 2**. The 26 missing routes are
> now mapped, each with `correction_reason_ar` and no `plan_phase` (they
> were never in the appendix):
>
> - locations public browse/cascade → **phase 2** (6): `GET
>   /api/locations/{countries,children,get/{loc_id},path/{loc_id},locate,
>   detect-country}` — phase 2's own definition includes locations.
> - locations admin/import + admin-only `cache/stats` → **phase 5** (8):
>   `GET admin/{overview,nodes}`, `POST admin/{nodes,import,import-seed}`,
>   `PATCH|DELETE admin/nodes/{loc_id}`, `GET cache/stats` (`_admin_dep`).
> - KYC user → **phase 1** (3): `GET|POST|DELETE /api/users/me/kyc`
>   (identity/account, flag-locked like licence declaration).
> - KYC admin → **phase 5** (6): queue, detail, document, decision,
>   revoke, purge-expired under `/api/admin/kyc/*`.
> - Explicit HEAD → **phase 7, included not excluded** (3): `HEAD /`,
>   `HEAD /health`, `HEAD /api/health`. Total stated plainly: **609 =
>   606 non-HEAD + 3 HEAD**.
>
> Final per-phase counts: **1=52, 2=166, 3=6, 4=114, 5=149, 6=40, 7=82**
> (was 49/160/6/114/135/40/79 at 583). The checker no longer hardcodes a
> count: it diffs `routes.json` against the committed AST extraction
> `contracts/backend-routes.json` in both directions, so backend drift
> fails. The slice-A review below remains the record for the original 583.

Date: 2026-12-21. Source: appendix of
`cloudflare-migration-plan-2026-12-21.md` (583 routes, keyword-mapped).
Output: `../contracts/routes.json` (machine-readable, corrected) +
`../scripts/check-route-map.mjs` (validator).

## What "manual" honestly means here

- Extraction was programmatic (regex over the appendix): 583 routes,
  per plan-phase 81/129/14/118/137/30/74, methods GET 267, POST 203,
  DELETE 40, PUT 33, PATCH 6, API_ROUTE (GET+HEAD) 32, WEBSOCKET 2.
  Zero duplicate `method + path` pairs in the appendix.
- The review was a human-style domain read of **every route line in
  every phase group** against the plan's own phase definitions
  (1 auth/account, 2 listings/search/categories/locations, 3 media
  R2, 4 chat/auctions/calls/deals, 5 coins/trust/fraud/admin,
  6 notifications, 7 SEO/snapshots/cache), checking each prefix
  family for members that belong to another domain. It was **not**
  a per-handler code read of all 583 handlers, and routes whose
  domain is genuinely ambiguous were left in place and flagged
  below instead of moved on a guess.
- Result: **93 of 583 routes (16.0%) were misclassified** by the
  keyword mapping and are corrected in `routes.json`
  (`plan_phase` kept, `correction_reason_ar` recorded). 490 routes
  stay where the plan put them. Zero unmapped, zero duplicates
  after correction (validator output at the end).

## Final counts

| Phase | Plan (appendix) | Slice-A corrected | Gate-fix final (609) |
|---|---|---|---|
| 1 auth/account | 81 | 49 | **52** (+3 KYC user) |
| 2 listings/search/categories/locations | 129 | 160 | **166** (+6 locations browse) |
| 3 media R2 | 14 | 6 | **6** |
| 4 chat/auctions/calls/deals | 118 | 114 | **114** |
| 5 coins/trust/fraud/admin | 137 | 135 | **149** (+8 locations admin, +6 KYC admin) |
| 6 notifications | 30 | 40 | **40** |
| 7 SEO/snapshots/cache | 74 | 79 | **82** (+3 explicit HEAD) |
| **Total** | **583** | **583** | **609** |

Move matrix (from→to: count): 1→2:26, 1→5:4, 1→6:5, 2→4:3, 2→5:6,
2→7:6, 3→2:4, 3→5:1, 3→7:3, 4→5:4, 4→6:6, 4→7:1, 5→1:3, 5→2:10,
5→4:3, 5→7:1, 6→4:1, 7→2:6. Total moves 93.

## Findings by group (spot-check summary)

- **Phase 1 was the worst bucket (35/81 wrong).** The keyword rule
  swept everything under `/api/users/me/*` and push registration
  into "account": car garage + sell-drafts (9), listing drafts (6),
  jobs/resume (4), storefront/vacation (4), renewals/price-drop/
  search-event (3) are listings/seller/search (→2); push register/
  unregister + notification settings (5) are notifications (→6);
  seriousness/trust (3) and admin user-verify (1) are trust/admin
  (→5). True phase 1 is 46 auth routes + 3 health routes pulled
  forward from phase 5 (health must exist from the first deploy,
  not in the admin phase).
- **Phase 2** gains the above plus meta catalogues (categories,
  countries, car/phone catalogs, taxonomy, lifecycle — the plan's
  own phase-2 definition says categories/locations, yet all
  `/api/meta/*` sat in phase 5), image-search/short-videos/
  search-log/meta-catalog from phase 3, and suggest-category/
  follow-category/question-answers/listing-shares from phase 7.
  It loses: root + `/api/` + `/{key}.txt` (IndexNow key file) +
  sold-prices + finance-calculator + entities →7; risk-preview/
  why-we-warn/seller ratings+seriousness/AI provider status →5;
  AI assistant chat surface →4.
- **Phase 3 shrinks to its true core: 6 routes** (media upload,
  storage status, Cloudinary signature, admin media-cleanup ×3).
  The other 8 were agent-catalog/OG (→7), admin logs (→5), and
  search/browse/catalog (→2). **Sequencing risk:** phase 2 listing
  creation needs image upload, which now sits in phase 3 — under a
  strict phase gate, phase 2 cannot exit with publish-with-images
  unless upload/signature are pulled into phase 2's gate or phase 2
  temporarily uses the old backend for media (the transitional mix).
  This must be decided at the phase 2 gate, not discovered there.
  Same dependency, weaker: phase 4 chat media needs phase 3 (fine,
  order already works), phase 4 price-alerts/watches moved to
  phase 6 means alert *creation* ships after chat — acceptable,
  but the phase 4 UI must not promise alerts before phase 6.
- **Phase 4** loses admin contact-messages/meetup-disputes/cron
  renews (→5; the dispute *list* was already in 5, its PUT was in
  4 — a split pair), admin SEO deal-post (→7), price-alerts +
  watches (→6, they are notification subscriptions). Gains blocks
  (chat safety, →4 from 5), inbox intents (→4 from 6), AI
  assistant (→4 from 2).
- **Phase 5** is mostly coherent (admin/coins/trust) once meta
  catalogues, blocks, health, and indexing cron leave and the
  trust/admin strays arrive. **Flags inside phase 5, not moves:**
  `POST /api/wallet/topup` contradicts the earned-only-coins /
  no-payments rule — verify it is disabled before porting it;
  `GET /api/debug/db-check` and `/api/debug/listings-raw` should
  be deleted, not migrated; `GET /api/_metrics` and waitlist
  routes are ops/landing, kept in 5 for lack of a better phase.
- **Phase 6** gains push registration + notification settings +
  price-alerts/watches; loses inbox intents to chat. 40 routes is
  the honest notification surface.
- **Phase 7** gains root/agent/OG/IndexNow/market-tool routes;
  loses listing-interaction routes that keyword-matching filed
  under discovery. `apple-app-site-association`/`assetlinks.json`
  stay in 7 as well-known files but are really phase 8 (app
  parity) dependencies — flagged, not moved, since phases 8–9 own
  no routes in this map.

## Left in place deliberately (ambiguous, flagged for their phase)

- AI listing-autofill / price-badge / transcribe / translate stay
  in 2 (listing creation aids); transcribe could argue phase 3/4.
- Collections, employers, geo stay in 2; `meta/client-contract`,
  `meta/feature-flags`, `meta/theme`, site banner stay in 5
  (config); ads public/click/impression stay in 5 with ads admin.
- KYC/licence declaration stays in 1 (plan: KYC in phase 1, flag-
  locked); admin licence/identity verification stays in 5.
- Boost/quote stay in 2 (plan phase 2 explicitly includes
  coin-funded featuring) although they spend phase-5 coins —
  another cross-phase dependency for the phase 2 gate: coin
  balance/spend must exist (old backend or early slice) before
  boost can exit phase 2.

## Every correction (93)

| Route | Plan → Final | Reason |
|---|---|---|
| `POST /api/admin/users/{uid}/verify` | 1 → 5 | إدارة/تحقق إداري لا دخول مستخدم |
| `POST /api/push/register` | 1 → 6 | تسجيل جهاز/تفضيلات إشعارات |
| `DELETE /api/push/unregister` | 1 → 6 | تسجيل جهاز/تفضيلات إشعارات |
| `POST /api/push/unregister` | 1 → 6 | تسجيل جهاز/تفضيلات إشعارات |
| `POST /api/users/me/cars` | 1 → 2 | إعلانات/بائع/وظائف/بحث تحت /users/me وليست هوية أو جلسة |
| `GET /api/users/me/cars` | 1 → 2 | إعلانات/بائع/وظائف/بحث تحت /users/me وليست هوية أو جلسة |
| `GET /api/users/me/cars/{car_id}` | 1 → 2 | إعلانات/بائع/وظائف/بحث تحت /users/me وليست هوية أو جلسة |
| `PUT /api/users/me/cars/{car_id}` | 1 → 2 | إعلانات/بائع/وظائف/بحث تحت /users/me وليست هوية أو جلسة |
| `DELETE /api/users/me/cars/{car_id}` | 1 → 2 | إعلانات/بائع/وظائف/بحث تحت /users/me وليست هوية أو جلسة |
| `POST /api/users/me/cars/{car_id}/records` | 1 → 2 | إعلانات/بائع/وظائف/بحث تحت /users/me وليست هوية أو جلسة |
| `DELETE /api/users/me/cars/{car_id}/records/{record_id}` | 1 → 2 | إعلانات/بائع/وظائف/بحث تحت /users/me وليست هوية أو جلسة |
| `POST /api/users/me/cars/{car_id}/sell-draft` | 1 → 2 | إعلانات/بائع/وظائف/بحث تحت /users/me وليست هوية أو جلسة |
| `PUT /api/users/me/cars/{car_id}/share` | 1 → 2 | إعلانات/بائع/وظائف/بحث تحت /users/me وليست هوية أو جلسة |
| `GET /api/users/me/job-applicants` | 1 → 2 | إعلانات/بائع/وظائف/بحث تحت /users/me وليست هوية أو جلسة |
| `GET /api/users/me/job-applications` | 1 → 2 | إعلانات/بائع/وظائف/بحث تحت /users/me وليست هوية أو جلسة |
| `POST /api/users/me/listing-drafts` | 1 → 2 | إعلانات/بائع/وظائف/بحث تحت /users/me وليست هوية أو جلسة |
| `GET /api/users/me/listing-drafts` | 1 → 2 | إعلانات/بائع/وظائف/بحث تحت /users/me وليست هوية أو جلسة |
| `GET /api/users/me/listing-drafts/{draft_id}` | 1 → 2 | إعلانات/بائع/وظائف/بحث تحت /users/me وليست هوية أو جلسة |
| `PUT /api/users/me/listing-drafts/{draft_id}` | 1 → 2 | إعلانات/بائع/وظائف/بحث تحت /users/me وليست هوية أو جلسة |
| `DELETE /api/users/me/listing-drafts/{draft_id}` | 1 → 2 | إعلانات/بائع/وظائف/بحث تحت /users/me وليست هوية أو جلسة |
| `POST /api/users/me/listing-drafts/{draft_id}/publish` | 1 → 2 | إعلانات/بائع/وظائف/بحث تحت /users/me وليست هوية أو جلسة |
| `GET /api/users/me/notifications/settings` | 1 → 6 | تسجيل جهاز/تفضيلات إشعارات |
| `PUT /api/users/me/notifications/settings` | 1 → 6 | تسجيل جهاز/تفضيلات إشعارات |
| `GET /api/users/me/possession-renewals` | 1 → 2 | إعلانات/بائع/وظائف/بحث تحت /users/me وليست هوية أو جلسة |
| `GET /api/users/me/price-drop-schedules` | 1 → 2 | إعلانات/بائع/وظائف/بحث تحت /users/me وليست هوية أو جلسة |
| `PUT /api/users/me/resume` | 1 → 2 | إعلانات/بائع/وظائف/بحث تحت /users/me وليست هوية أو جلسة |
| `GET /api/users/me/resume` | 1 → 2 | إعلانات/بائع/وظائف/بحث تحت /users/me وليست هوية أو جلسة |
| `POST /api/users/me/search-event` | 1 → 2 | إعلانات/بائع/وظائف/بحث تحت /users/me وليست هوية أو جلسة |
| `GET /api/users/me/seriousness` | 1 → 5 | ثقة/جدية واستئنافها |
| `POST /api/users/me/seriousness/appeals` | 1 → 5 | ثقة/جدية واستئنافها |
| `PUT /api/users/me/storefront` | 1 → 2 | إعلانات/بائع/وظائف/بحث تحت /users/me وليست هوية أو جلسة |
| `GET /api/users/me/trust` | 1 → 5 | ثقة/جدية واستئنافها |
| `GET /api/users/me/vacation` | 1 → 2 | إعلانات/بائع/وظائف/بحث تحت /users/me وليست هوية أو جلسة |
| `PUT /api/users/me/vacation` | 1 → 2 | إعلانات/بائع/وظائف/بحث تحت /users/me وليست هوية أو جلسة |
| `DELETE /api/users/me/vacation` | 1 → 2 | إعلانات/بائع/وظائف/بحث تحت /users/me وليست هوية أو جلسة |
| `GET /` | 2 → 7 | صفحة/ملف فهرسة أو أداة سوق SEO (مفتاح IndexNow ضمنها) |
| `GET /api/` | 2 → 7 | صفحة/ملف فهرسة أو أداة سوق SEO (مفتاح IndexNow ضمنها) |
| `POST /api/ai/assistant` | 2 → 4 | سطح محادثة مساعد، يخضع لحارس/قواعد الشات |
| `GET /api/ai/assistant/history` | 2 → 4 | سطح محادثة مساعد، يخضع لحارس/قواعد الشات |
| `DELETE /api/ai/assistant/history` | 2 → 4 | سطح محادثة مساعد، يخضع لحارس/قواعد الشات |
| `GET /api/ai/providers/status` | 2 → 5 | مخاطر/ثقة/تقييم/مراقبة مزودين |
| `GET /api/entities/{kind}/{slug}` | 2 → 7 | صفحة/ملف فهرسة أو أداة سوق SEO (مفتاح IndexNow ضمنها) |
| `POST /api/listings/risk-preview` | 2 → 5 | مخاطر/ثقة/تقييم/مراقبة مزودين |
| `GET /api/listings/{listing_id}/why-we-warn` | 2 → 5 | مخاطر/ثقة/تقييم/مراقبة مزودين |
| `GET /api/sellers/{seller_id}/ratings` | 2 → 5 | مخاطر/ثقة/تقييم/مراقبة مزودين |
| `POST /api/sellers/{seller_id}/ratings` | 2 → 5 | مخاطر/ثقة/تقييم/مراقبة مزودين |
| `GET /api/sellers/{seller_id}/seriousness` | 2 → 5 | مخاطر/ثقة/تقييم/مراقبة مزودين |
| `GET /api/sold-prices/history` | 2 → 7 | صفحة/ملف فهرسة أو أداة سوق SEO (مفتاح IndexNow ضمنها) |
| `POST /api/tools/finance-calculator` | 2 → 7 | صفحة/ملف فهرسة أو أداة سوق SEO (مفتاح IndexNow ضمنها) |
| `GET /{key}.txt` | 2 → 7 | صفحة/ملف فهرسة أو أداة سوق SEO (مفتاح IndexNow ضمنها) |
| `API_ROUTE /.well-known/ai-catalog.json` | 3 → 7 | اكتشاف وكلاء/OG للفهرسة لا ميديا R2 |
| `API_ROUTE /.well-known/api-catalog` | 3 → 7 | اكتشاف وكلاء/OG للفهرسة لا ميديا R2 |
| `GET /api/admin/logs` | 3 → 5 | سجلات إدارة/مراقبة |
| `POST /api/ai/image-search` | 3 → 2 | بحث/تصفح إعلانات/كتالوج تصنيفات |
| `GET /api/listings/short-videos` | 3 → 2 | بحث/تصفح إعلانات/كتالوج تصنيفات |
| `GET /api/meta/catalog/{name}` | 3 → 2 | بحث/تصفح إعلانات/كتالوج تصنيفات |
| `GET /api/og/listing/{listing_id}` | 3 → 7 | اكتشاف وكلاء/OG للفهرسة لا ميديا R2 |
| `POST /api/search/log` | 3 → 2 | بحث/تصفح إعلانات/كتالوج تصنيفات |
| `GET /api/admin/contact-messages` | 4 → 5 | إدارة/نزاعات إدارية/cron (قائمة النزاعات أصلًا في 5) |
| `PATCH /api/admin/contact-messages/{message_id}` | 4 → 5 | إدارة/نزاعات إدارية/cron (قائمة النزاعات أصلًا في 5) |
| `PUT /api/admin/meetup-stake-disputes/{viewing_id}` | 4 → 5 | إدارة/نزاعات إدارية/cron (قائمة النزاعات أصلًا في 5) |
| `GET /api/admin/seo/deal-post/{listing_id}` | 4 → 7 | SEO إداري |
| `POST /api/cron/scheduled-renews` | 4 → 5 | إدارة/نزاعات إدارية/cron (قائمة النزاعات أصلًا في 5) |
| `GET /api/price-alerts` | 4 → 6 | تنبيه/متابعة سعر تُسلَّم كإشعار |
| `POST /api/price-alerts/{listing_id}` | 4 → 6 | تنبيه/متابعة سعر تُسلَّم كإشعار |
| `DELETE /api/price-alerts/{listing_id}` | 4 → 6 | تنبيه/متابعة سعر تُسلَّم كإشعار |
| `POST /api/watches` | 4 → 6 | تنبيه/متابعة سعر تُسلَّم كإشعار |
| `GET /api/watches` | 4 → 6 | تنبيه/متابعة سعر تُسلَّم كإشعار |
| `DELETE /api/watches/{listing_id}` | 4 → 6 | تنبيه/متابعة سعر تُسلَّم كإشعار |
| `POST /api/blocks/{target_id}` | 5 → 4 | حظر سلامة شات (مواصفة المرحلة 4) |
| `DELETE /api/blocks/{target_id}` | 5 → 4 | حظر سلامة شات (مواصفة المرحلة 4) |
| `GET /api/blocks/{target_id}/status` | 5 → 4 | حظر سلامة شات (مواصفة المرحلة 4) |
| `GET /api/cars/{car_id}/report` | 5 → 2 | تصنيفات/مواقع/كتالوجات/بائع (تعريف المرحلة 2) |
| `POST /api/cron/indexing-layers` | 5 → 7 | cron فهرسة SEO |
| `GET /api/health` | 5 → 1 | أساس تشغيل يلزم من أول نشر لا مرحلة إدارة متأخرة |
| `GET /api/health/ready` | 5 → 1 | أساس تشغيل يلزم من أول نشر لا مرحلة إدارة متأخرة |
| `GET /api/meta/car-models` | 5 → 2 | تصنيفات/مواقع/كتالوجات/بائع (تعريف المرحلة 2) |
| `GET /api/meta/car-trims` | 5 → 2 | تصنيفات/مواقع/كتالوجات/بائع (تعريف المرحلة 2) |
| `GET /api/meta/categories` | 5 → 2 | تصنيفات/مواقع/كتالوجات/بائع (تعريف المرحلة 2) |
| `GET /api/meta/countries` | 5 → 2 | تصنيفات/مواقع/كتالوجات/بائع (تعريف المرحلة 2) |
| `GET /api/meta/lifecycle` | 5 → 2 | تصنيفات/مواقع/كتالوجات/بائع (تعريف المرحلة 2) |
| `GET /api/meta/phone-models` | 5 → 2 | تصنيفات/مواقع/كتالوجات/بائع (تعريف المرحلة 2) |
| `GET /api/meta/phone-variants` | 5 → 2 | تصنيفات/مواقع/كتالوجات/بائع (تعريف المرحلة 2) |
| `GET /api/meta/taxonomy-legacy-map` | 5 → 2 | تصنيفات/مواقع/كتالوجات/بائع (تعريف المرحلة 2) |
| `GET /api/seller/analytics` | 5 → 2 | تصنيفات/مواقع/كتالوجات/بائع (تعريف المرحلة 2) |
| `GET /health` | 5 → 1 | أساس تشغيل يلزم من أول نشر لا مرحلة إدارة متأخرة |
| `GET /api/inbox/intents` | 6 → 4 | صندوق وارد محادثات |
| `POST /api/ai/suggest-category` | 7 → 2 | إنشاء/أسئلة/متابعة/مشاركة إعلان (نظائرها في 2) |
| `POST /api/follow/category/{name}` | 7 → 2 | إنشاء/أسئلة/متابعة/مشاركة إعلان (نظائرها في 2) |
| `DELETE /api/follow/category/{name}` | 7 → 2 | إنشاء/أسئلة/متابعة/مشاركة إعلان (نظائرها في 2) |
| `POST /api/listing-questions/{question_id}/answer` | 7 → 2 | إنشاء/أسئلة/متابعة/مشاركة إعلان (نظائرها في 2) |
| `DELETE /api/listing-questions/{question_id}/answer` | 7 → 2 | إنشاء/أسئلة/متابعة/مشاركة إعلان (نظائرها في 2) |
| `POST /api/listings/{listing_id}/shares` | 7 → 2 | إنشاء/أسئلة/متابعة/مشاركة إعلان (نظائرها في 2) |
## Validation

`node scripts/check-route-map.mjs` (from `workers/`): no hardcoded count;
validates uniqueness, methods (incl. HEAD/API_ROUTE/WEBSOCKET), phases
1–7 non-empty, and exact set equality with
`contracts/backend-routes.json` (AST-extracted backend routes) in both
directions. Gate-fix run: `OK: 609 routes, 0 duplicates, 0 unmapped,
exact match with backend-routes.json (609)`; per phase
1=52 2=166 3=6 4=114 5=149 6=40 7=82. Negative-tested: missing route,
extra route, duplicate, bad phase, bad method, and backend-side drift
each exit 1 naming the offending route.
