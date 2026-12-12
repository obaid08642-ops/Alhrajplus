# ما بعد #96 — تحقق هاش محور A (2026-12-12)

> محور A، تحقق فقط: لا كتابة GitHub (جلب/قراءة فقط)، لا تعديل
> كود، وهذه الوثيقة هي الكتابة الوحيدة في هذه الجولة. لقطة
> القياس: 2026-12-12 19:24 +03، مقابل `origin/main` عند `43ff1fa`
> (دمج #96). الطريقة: هاش blob لكل ملف في الشجرة المحلية
> `~/workspace/alhraj-audit/seo-wt` مقابل شجرة `main` مسارًا
> بمسار، مع استبعاد آثار التشغيل من العدّ المحلي:
> `.git` و`node_modules` و`__pycache__` و`.pytest_cache`
> و`dist/build/coverage/test-results/playwright-report/.expo`
> و`e2e/.build-snapshot` (165 ملف لقطة بناء). القاعدة ثابتة:
> **المدموج ≠ حي** — لا دليل نشر إنتاجي في هذه الجولة، ولا
> دخان إقلاع على `main` المدموج نفسه، فلا يُدّعى أي شيء حيًا.

## الحكم في سطر

#96 أوصل وثيقتين فقط ولم يغيّر أي ملف قائم؛ الوحدات الخمس
(`media_storage` و`edge_cache` و`scale_foundation`
و`chat_upgrade` و`observability`) على `main` مطابقة بالهاش
للمحلي لكن **غير موصولة في `server.py` على `main`** (صفر
مرجع)، و`search_engine` موصولة بنسخة قديمة مختلفة جذريًا،
والتوصيل كله يعيش في `server.py` المحلي المختلف. الباقي
للرفع بدقة عند لقطة القياس: **156 ملفًا** (القسم ٤
والملحق)، بعد استبعاد الـworkflows وبيانات المواقع المطابقة
وآثار e2e.

## ١. ما فعله #96 فعلًا

- دُمج عند `43ff1fa`، أبوه الأول `01c5989` (دمج #95)،
  وسلسلة `Full tree6 chunk 0..15` موجودة كلها في نسبه.
- الأثر الصافي مقابل #95: **ملفان مضافان، صفر تعديل، صفر
  حذف**: `docs/POST95-INVENTORY-AR.md` و
  `docs/AXIS-B-PYTEST-DEFECTS-2026-12-12-AR.md`، وكلاهما
  مطابق بالهاش للنسخة المحلية.
- أي أن وجود 16 قطعة في السجل لا يعني وصول محتواها: صافي
  #96 وثيقتان، وتنفيذ ما تصفانه (إصلاحات pytest محور B
  وغيرها) ما زال ضمن المختلفات. درس #90–#93 يتكرر بصورة
  أخف: يُحكم على الأثر الصافي والهاش، لا على أسماء القطع.

## ٢. الأرقام المتحقق منها (قبل هذه الوثيقة)

| القياس | بعد #95 | جرد POST96 (محور C) | هذه اللقطة 2026-12-12 19:24 +03 |
|---|---:|---:|---:|
| ملفات `main` | 1157 | 1159 | **1159** |
| ملفات الشجرة المحلية | 1160 | 1162 | **1163** |
| متطابقة تمامًا | 1011 | 1008 | **1006** |
| مختلفة المحتوى | 146 | 151 | **153** |
| غائبة عن `main` (محلية فقط) | 3 | 3 | **4** |
| على `main` غائبة محليًا | 0 | 0 | **0** |

1006 + 153 = 1159 (كل `main`)، و1006 + 153 + 4 =
1163 (كل المحلي) — الحساب متسق. هذه الوثيقة نفسها ترفع
الغائب إلى 5 والمحلي إلى 1164 عند إضافتها.

⚠️ **الشجرة مشتركة وتتحرك أثناء القياس**: بين جرد محور C
وهذه اللقطة زاد المختلف من 151 إلى 153 بملفي اختبار
باكند جديدي الاختلاف
(`backend/tests/test_competitor_gap_batch1_review.py` و
`backend/tests/test_trust_filters_slice_c.py`)، وتغيّر حجم
`test_smoke13_admin_geo_seo.py` و`test_smoke15_admin.py`
أثناء هذه الجولة نفسها. لذلك قائمة القسم ٤ دقيقة عند
اللقطة فقط، ويجب إعادة قياس الهاش لحظة أي رفع فعلي وعدم
الاعتماد على هذه القائمة كأنها مجمّدة. توزيع المختلفات
الـ153: باكند 54،
واجهة 45،
موبايل 42،
أدوات 7، ومتفرقة
(`Dockerfile` و`Procfile` و`render.yaml` ووثيقة و
`i18n-guard.yml`).

الغائب عن `main` عند اللقطة (4):
- `.github/workflows/guards.yml`
- `docs/POST96-INVENTORY-AR.md`
- `frontend/public/logo-haraj-320.png`
- `frontend/public/logo-haraj-72.png`

## ٣. الوحدات الأساسية والتوصيل على `main`

| الوحدة | على `main` | مقابل المحلي | هاش `main` | هاش المحلي | `main` بايت/سطر | المحلي بايت/سطر |
|---|---|---|---|---|---|---|
| `backend/media_storage.py` | نعم | مطابق تمامًا | `9bfedde705d0` | `9bfedde705d0` | 44243 / 1043 | 44243 / 1043 |
| `backend/edge_cache.py` | نعم | مطابق تمامًا | `3d8999946713` | `3d8999946713` | 19927 / 483 | 19927 / 483 |
| `backend/scale_foundation.py` | نعم | مطابق تمامًا | `c23a767de0f1` | `c23a767de0f1` | 56459 / 1241 | 56459 / 1241 |
| `backend/chat_upgrade.py` | نعم | مطابق تمامًا | `e213c5878cd5` | `e213c5878cd5` | 9287 / 231 | 9287 / 231 |
| `backend/observability.py` | نعم | مطابق تمامًا | `a51902211f7e` | `a51902211f7e` | 8963 / 231 | 8963 / 231 |
| `backend/search_engine.py` | نعم | مختلف | `0ead62a28de5` | `37bfaab6f887` | 13568 / 329 | 37439 / 911 |

### التوصيل في `server.py` — الفارق الحاسم

- `backend/server.py` على `main`: ‏1,977,101 بايت /
  40,075 سطرًا. المحلي: 2,129,019 بايت / 43,346 سطرًا
  (فرق صافٍ +3,271 سطرًا؛ قياس محور C بـgit ‏+5092/−1821).
- مراجع الوحدات الخمس في `server.py` على `main`: **صفر**
  لكل من `media_storage` و`edge_cache` و`scale_foundation`
  و`chat_upgrade` و`observability`. في المحلي كلها
  مستورَدة ومستعملة (`import media_storage as _mstore`،
  `import edge_cache as _edge`،
  `import scale_foundation as _scalef`،
  `import chat_upgrade as _chat_up`،
  `import observability as _obs`).
- استيرادات محلية فقط في `server.py` (15 وحدة، كلها على
  `main` مطابقة بالهاش عدا ما في القسم ٤): `chat_blocking`
  و`chat_upgrade` و`counter_batch` و`edge_cache` و
  `fraud_detection` و`kyc_verification` و`listing_archive`
  و`media_storage` و`notification_engine` و`novel3` و
  `observability` و`safety_copy` و`scale_foundation` و
  `scale_layer` و`seller_events_batch`. لا استيراد في
  `main` غائب عن المحلي. أي أن `main` لا ينكسر اليوم، لكنه
  أيضًا لا يشغّل هذا العمل إطلاقًا من بوابة الخادم.
- خارج `server.py` على `main`: `scale_foundation` مرجعية
  من `scale_layer.py` و`scale_worker.py` (مطابقان)،
  و`media_storage`/`observability` لا مرجع غير ذاتي خارج
  الاختبارات، و`edge_cache`/`chat_upgrade` بلا أي مستورِد
  غير اختباري. اختبارات على `main` ترجع لكل وحدة من الست
  (منها `test_media_storage_dual` و
  `test_phase_b_edge_redis_counters` و
  `test_chat_calls_upgrade` و`test_task_c_observability`)
  — وجود الاختبار والوحدة لا يعني توصيلًا تشغيليًا.
- `search_engine` الحالة المعاكسة: موصولة في الطرفين لكن
  بنسختين مختلفتين جذريًا — `main` ‏329 سطرًا/11 تعريفًا،
  المحلي 911 سطرًا/34 تعريفًا. استيراد المحلي يضيف
  `build_search_index` و`apply_search_index` و
  `token_clause` و`fetch_similar` و`search_listings_page`،
  ولا واحد منها موجود في نسخة `main`. **رفع `server.py`
  المحلي دون `search_engine.py` المحلي يكسر الإقلاع**؛
  يسافران معًا أو على دفعات مراجعة تحفظ هذا القيد.
- وحدات محلية الاستيراد ما زالت مختلفة النسخة بين الطرفين
  ويعتمد عليها `server.py` المحلي (16): `alert_dispatch`
  و`chat_hub` و`job_applications` و`listing_drafts` و
  `locations_core` و`notification_i18n` و`push_service` و
  `reaudit_gaps` و`search_engine` و`security_ops` و
  `seo_s5` و`seo_submitter` و`seo_surfaces` و`taxonomy` و
  `taxonomy_validation` و`trust_core`. رفع الخادم وحده
  دون مراجعة ما يفترضه من هذه النسخ مخاطرة إقلاع، لا خطوة
  آمنة تلقائيًا.
- نقاط دخول التشغيل: `Procfile` على `main` خدمة `web`
  فقط؛ المحلي يضيف `worker` (`scale_worker.py`) و`ws`
  و`migrate` (`scale_migrate.py`) — فصل الأدوار غير موصول
  في نشر `main` الحالي. `cloudbuild.yaml` و
  `cloudbuild-ws/worker/migrate.yaml` مطابقة بالهاش،
  بينما `Dockerfile` و`render.yaml` و`Procfile` مختلفة.

### المستبعد من الرفع بدليل الهاش

- **بيانات المواقع**: ملفات `backend/locations_data/`
  الـ25 كلها مطابقة تمامًا بين الطرفين — لا رفع لها ولا
  إعادة توليد. المختلف موقعيًا هو الكود لا البيانات:
  `backend/locations_core.py` واختباره و
  `LocationPicker` ويب/موبايل (ضمن القائمة).
- **الـworkflows** (مسار مالك، صلاحية workflows):
  `e2e-mobile.yml` موجود على `main` ومطابق تمامًا (الباقي
  تفعيل بالمتغيرات فقط)، و`i18n-guard.yml` مختلف،
  و`guards.yml` غائب عن `main`. الثلاثة خارج قائمة الرفع
  من عندنا.
- **آثار e2e**: مصدر `e2e/` على `main` ‏12 ملفًا كلها
  مطابقة، وتدفقات Maestro ‏17 ملفًا كلها مطابقة (مكتوبة،
  **غير مشغّلة** على محاكي/جهاز). المستبعد كآثار:
  `e2e/.build-snapshot` (165 ملفًا) و`node_modules` —
  لا تُرفع أبدًا.

## ٤. الباقي الدقيق للرفع عند اللقطة: 156 ملفًا

الحساب: مختلفات 153 ناقص `i18n-guard.yml` ‏= 152،
زائد غائب قابل للتسليم 3
(صورتا الشعار ووثيقة جرد POST96)، زائد هذه الوثيقة =
**156**. القائمة الكاملة مسارًا بمسار في الملحق.

تحفظات قبل أي رفع أعمى:

1. **ليس كل مختلف مطلوبًا كما هو**: 9 ملفات محلية
   أصغر من نسخة `main` تحتاج فرزًا (تقادم محلي محتمل أو
   تقليص مقصود) قبل اعتمادها:
- `backend/tests/test_price_suggest_country.py` (2492 ← 2470 بايت)
- `backend/tests/test_smoke13_admin_geo_seo.py` (27787 ← 26963 بايت)
- `docs/DIALECT-NATIVE-REVIEW-AR.md` (35029 ← 34331 بايت)
- `frontend/public/index.html` (13612 ← 13547 بايت)
- `frontend/src/components/listings/TrustSweepBits.js` (17051 ← 16763 بايت)
- `frontend/src/pages/PostListing.js` (186576 ← 186255 بايت)
- `frontend/src/pages/ReauditGapsPage.js` (18133 ← 18117 بايت)
- `tools/test_check_speed_budget.py` (7745 ← 7622 بايت)
- `tools/wiring_allowlist.json` (10063 ← 7820 بايت)
2. **10 ملفات موبايل مختلفة بنفس الحجم** ليست ضجيج نهايات
   أسطر: فروق حقيقية صغيرة، أغلبها أهداف لمس
   32/40/42 ← 44 (إتاحة)، منها `TaxonomyFieldsMobile.js`
   و`StandaloneFloatingTabBar.js` و`AIAssistantScreen.js`.
3. **التسلسل**: `server.py` + `search_engine.py` معًا،
   ومراجعة اعتماد الخادم على الوحدات الـ16 المختلفة،
   والتحقق من diff الفرع البعيد مقابل الشجرة المحلية
   **قبل** فتح أي PR (درس #90–#96)، ثم هاش + دخان إقلاع
   على `main` بعد الدمج — لا إعلان إغلاق قبل ذلك.
4. إعادة قياس الهاش لحظة الرفع: الشجرة تتحرك (القسم ٢)،
   وقائمة اللقطة تتقادم خلال دقائق أثناء عمل المحاور.

## ٥. ما لا يدّعيه هذا التحقق

- **المدموج ≠ حي**: لا نشر إنتاجي مثبت، و#96 نفسه وثيقتان
  على `main` لا منتج منشور. الاسم/الدومين مؤجلان بقرار
  المالك ولا إعادة مطالبة، وKYC بعلم مطفأ حتى القرار
  القانوني، والسعة المثبتة محليًا 50 VU نظيفة فقط ونموذج
  10k/100k/1M غير مثبت — كلها كما في جرد POST96، لم
  يغيّرها تحقق الهاش هذا.
- لم يُشغَّل دخان ولا اختبار على `main` في هذه الجولة؛
  الحكم على التوصيل من الهاش ومراجع الاستيراد نصيًا فقط.
  إثبات الإقلاع يبقى خطوة لاحقة على `main` المدموج نفسه.

## ملحق: قائمة الرفع الكاملة (156 ملفًا، عند لقطة 2026-12-12 19:24 +03)

### (جذر) (3)

- `Dockerfile`
- `Procfile`
- `render.yaml`

### backend (18)

- `backend/alert_dispatch.py`
- `backend/chat_hub.py`
- `backend/job_applications.py`
- `backend/listing_drafts.py`
- `backend/locations_core.py`
- `backend/notification_i18n.py`
- `backend/push_service.py`
- `backend/reaudit_gaps.py`
- `backend/reindex_search_blob.py`
- `backend/search_engine.py`
- `backend/security_ops.py`
- `backend/seo_s5.py`
- `backend/seo_submitter.py`
- `backend/seo_surfaces.py`
- `backend/server.py`
- `backend/taxonomy.py`
- `backend/taxonomy_validation.py`
- `backend/trust_core.py`

### backend/tests (36)

- `backend/tests/conftest.py`
- `backend/tests/test_admin_country.py`
- `backend/tests/test_chat_safety_slice_b.py`
- `backend/tests/test_competitor_gap_batch1_review.py`
- `backend/tests/test_geo_sitemap_contract.py`
- `backend/tests/test_hide_mute_slice_a.py`
- `backend/tests/test_iter20_chat_ws.py`
- `backend/tests/test_jobs_taxonomy.py`
- `backend/tests/test_listing_question_prefs.py`
- `backend/tests/test_locations_core.py`
- `backend/tests/test_new_features.py`
- `backend/tests/test_phase3_closure.py`
- `backend/tests/test_phase4_4w_backend.py`
- `backend/tests/test_phase5_communication_notifications.py`
- `backend/tests/test_phase5_trust_lifecycle.py`
- `backend/tests/test_phase6_call_signaling.py`
- `backend/tests/test_phase7_closure.py`
- `backend/tests/test_phase7_security.py`
- `backend/tests/test_price_suggest_country.py`
- `backend/tests/test_realtime_call_chat_lifecycle.py`
- `backend/tests/test_reindex_search_blob.py`
- `backend/tests/test_security_ops.py`
- `backend/tests/test_seo_s1_backend.py`
- `backend/tests/test_seo_s1_rereview.py`
- `backend/tests/test_seo_s3_landings.py`
- `backend/tests/test_smoke12_admin.py`
- `backend/tests/test_smoke12_public.py`
- `backend/tests/test_smoke13_admin_geo_seo.py`
- `backend/tests/test_smoke14_delete.py`
- `backend/tests/test_smoke15_admin.py`
- `backend/tests/test_smoke15_public.py`
- `backend/tests/test_smoke16_chat_market.py`
- `backend/tests/test_smoke16_market_seo.py`
- `backend/tests/test_taxonomy_dialect.py`
- `backend/tests/test_taxonomy_prominence.py`
- `backend/tests/test_trust_filters_slice_c.py`

### docs (3)

- `docs/DIALECT-NATIVE-REVIEW-AR.md`
- `docs/POST96-INVENTORY-AR.md`
- `docs/POST96-VERIFY-AR.md`

### frontend (47)

- `frontend/agent-markdown-proxy.ts`
- `frontend/public/index.html`
- `frontend/public/logo-haraj-320.png`
- `frontend/public/logo-haraj-72.png`
- `frontend/public/sw.js`
- `frontend/src/App.js`
- `frontend/src/components/ChatSafetyBanner.js`
- `frontend/src/components/LocationPicker.jsx`
- `frontend/src/components/NotificationBell.js`
- `frontend/src/components/NotificationsPanel.js`
- `frontend/src/components/Novel2Bits.js`
- `frontend/src/components/NovelBits.js`
- `frontend/src/components/SplashScreen.js`
- `frontend/src/components/VoiceCallModal.js`
- `frontend/src/components/admin/AdminNotificationsPanel.js`
- `frontend/src/components/admin/AdsPanel.js`
- `frontend/src/components/admin/SEOPanel.js`
- `frontend/src/components/admin/UsersPanel.js`
- `frontend/src/components/jobs/JobSections.js`
- `frontend/src/components/layout/Footer.js`
- `frontend/src/components/layout/TopBar.js`
- `frontend/src/components/listings/ListingCard.js`
- `frontend/src/components/listings/PriceAlertButton.js`
- `frontend/src/components/listings/TrustSweepBits.js`
- `frontend/src/contexts/FeatureFlagsContext.js`
- `frontend/src/index.css`
- `frontend/src/lib/api.js`
- `frontend/src/pages/AccountCollectionPage.js`
- `frontend/src/pages/AdjacentPage.js`
- `frontend/src/pages/AdminPage.js`
- `frontend/src/pages/Auth.js`
- `frontend/src/pages/CategoryPage.js`
- `frontend/src/pages/ChatPage.js`
- `frontend/src/pages/HomePage.js`
- `frontend/src/pages/IntentLandingPage.js`
- `frontend/src/pages/MyApplicationsPage.js`
- `frontend/src/pages/MyCarsPage.js`
- `frontend/src/pages/PostListing.js`
- `frontend/src/pages/ProfilePage.js`
- `frontend/src/pages/ReauditGapsPage.js`
- `frontend/src/pages/ReelsPage.js`
- `frontend/src/pages/SearchAndMap.js`
- `frontend/src/pages/SellerDashboardPage.js`
- `frontend/src/pages/SellerStorefrontPage.js`
- `frontend/src/pages/StaticPages.js`
- `frontend/src/pages/ViewingsPage.js`
- `frontend/src/pages/WorkflowPage.js`

### mobile (42)

- `mobile/App.js`
- `mobile/app.json`
- `mobile/package.json`
- `mobile/src/api.js`
- `mobile/src/components/AdjacentBitsMobile.js`
- `mobile/src/components/AdminMonitoringPanel.js`
- `mobile/src/components/ChatSafetyBannerMobile.js`
- `mobile/src/components/JobSectionsMobile.js`
- `mobile/src/components/ListingCard.js`
- `mobile/src/components/LocationPicker.js`
- `mobile/src/components/Model3DViewerMobile.native.js`
- `mobile/src/components/Model3DViewerMobile.web.js`
- `mobile/src/components/NativeVoiceCall.native.js`
- `mobile/src/components/Novel2Bits.js`
- `mobile/src/components/StandaloneFloatingTabBar.js`
- `mobile/src/components/TaxonomyFieldsMobile.js`
- `mobile/src/components/TaxonomyFiltersMobile.js`
- `mobile/src/components/TrustSweepBitsMobile.js`
- `mobile/src/featureFlags.js`
- `mobile/src/notifications.js`
- `mobile/src/postingJourney.js`
- `mobile/src/screens/AIAssistantScreen.js`
- `mobile/src/screens/AdjacentScreens.js`
- `mobile/src/screens/AdminDashboardScreen.js`
- `mobile/src/screens/AuctionsScreen.js`
- `mobile/src/screens/AuthScreens.js`
- `mobile/src/screens/ChatScreen.js`
- `mobile/src/screens/FlightsScreen.js`
- `mobile/src/screens/HomeScreen.js`
- `mobile/src/screens/JobsScreens.js`
- `mobile/src/screens/MoreScreens.js`
- `mobile/src/screens/MyCarsScreen.js`
- `mobile/src/screens/OffersScreen.js`
- `mobile/src/screens/OtherScreens.js`
- `mobile/src/screens/PostScreen.js`
- `mobile/src/screens/ProfileScreen.js`
- `mobile/src/screens/ReauditGapsScreen.js`
- `mobile/src/screens/ReelsScreen.js`
- `mobile/src/screens/SearchScreen.js`
- `mobile/src/screens/SellerOpsScreens.js`
- `mobile/src/screens/SellerProfile.js`
- `mobile/src/screens/TrustSweepScreens.js`

### tools (7)

- `tools/check_speed_budget.py`
- `tools/check_wiring.py`
- `tools/load_http.py`
- `tools/smoke_local.py`
- `tools/test_check_speed_budget.py`
- `tools/test_check_wiring.py`
- `tools/wiring_allowlist.json`
