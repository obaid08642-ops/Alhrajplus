# ما بعد #99 — تحقق الدمج والهاش وسموك main النظيف (2026-12-12)

قراءة فقط: `git fetch` ومقارنة هاش وتشغيل محلي، **بلا أي كتابة GitHub وبلا دمج وبلا دفع وبلا نشر**. المدموج ≠ حي، ولا نشر إنتاجي بعد، واسم/نطاق المنتج مؤجل بقرار المالك ولا يُفتح هنا.

## الخلاصة الصريحة

**#99 اندمج فعلًا، لكن محتوى الدفعات لم يصل.** الذي وصل 9 ملفات جديدة فقط (8 وثائق + اختبار واحد)، وكلها إضافات `A` بلا أي تعديل `M` على ملف موجود. دفعات الفرونت/الموبايل/الاختبارات B1–B7 من خطة POST98 وصل منها **0 من 155**، ومن B8 (الوثائق) وصل 6 من 7. وmain النظيف اليوم **أحمر**: سموك 737/751 (14 فشلًا)، حارس wiring فاشل (44 FAIL)، والاختبار الجديد الواصل وحده يكسر جمع pytest لأنه يستورد من conftest لم يصل. هذا ليس نجاحًا جزئيًا يُبنى عليه؛ هو نفس نمط #90–#96: وجود القطع والدمج لا يثبت وصول المحتوى.

## 1) تأكيد الدمج

- بعد `git fetch origin`: ‏`origin/main` = `cc40c810d4e1ad749a6bb84d8932e11d2849c651`، رسالته `Merge pull request #99 from obaid08642-ops/muse/batches-pr`، أبوه الأول `b426060` (دمج #98) والثاني `92e040b` (آخر قطعة)، بتوقيت 2026-12-12T20:51:13+03:00.
- فرع الدفعات 10 قطع `Batches chunk 0..9` فوق `b426060`، لكن 7 منها **كوميتات فارغة تمامًا**:

| القطعة | الكوميت | ملفات تغيّرت |
|---|---|---|
| chunk 0 | `8e2c5d5` | 0 |
| chunk 1 | `de519ce` | 0 |
| chunk 2 | `fbf1db0` | 1 — `backend/tests/test_network_marker_contract.py` (جديد) |
| chunk 3 | `51bedf3` | 2 — وثيقتا AXIS-B (جديدتان) |
| chunk 4 | `c01a1e9` | 0 |
| chunk 5 | `f31fb19` | 6 — وثائق POST96/POST97/POST98 (جديدة) |
| chunk 6 | `cab911e` | 0 |
| chunk 7 | `f6ae078` | 0 |
| chunk 8 | `d68215a` | 0 |
| chunk 9 | `92e040b` | 0 |

- صافي #99 مقابل `b426060`: **9 ملفات، +1448/−0، كلها إضافات**: `backend/tests/test_network_marker_contract.py` و`docs/AXIS-B-POST97-REMAINING-2026-12-12-AR.md` و`docs/AXIS-B-PYTEST-ROUND2-2026-12-12-AR.md` و`docs/POST96-INVENTORY-AR.md` و`docs/POST96-VERIFY-AR.md` و`docs/POST97-INVENTORY-AR.md` و`docs/POST97-REMAINING-FILES.txt` و`docs/POST98-INVENTORY-AR.md` و`docs/POST98-VERIFY-BATCHES-AR.md`. التسعة متطابقة بالهاش مع النسخ المحلية في `seo-wt`.
- النمط المشاهَد (وصف لا تفسير مؤكد للسبب): الملفات **الجديدة** وصلت، و**تعديلات الملفات الموجودة** في القطع لم تصل إطلاقًا. السبب الداخلي في أداة الرفع غير مثبت هنا؛ المثبت هو النتيجة بالهاش أدناه.

## 2) مقارنة الهاش الكاملة: origin/main مقابل الشجرة المحلية

الطريقة: هاش blob لكل ملف في `origin/main` (`git ls-tree -r`) مقابل هاش المحتوى المحلي في `~/workspace/alhraj-audit/seo-wt` (فرع `muse/seo-s1` المتسخ بعمله المحلي)، والمحلي-فقط = متعقَّب + غير متعقَّب مع احترام `.gitignore` (المهملات مثل `node_modules`/`build`/كاشات pytest و`e2e/.build-snapshot` خارج النطاق، 1032 ملفًا مهملًا لا يُرفع).

| | العدد |
|---|---|
| ملفات `origin/main` | 1168 |
| متطابق بالهاش مع المحلي | **1013** |
| مختلف عن المحلي | **155** |
| على main وغائب محليًا | **0** |
| محلي فقط (غير موجود على main) | **3** |
| **المتبقي للرفع (مختلف + محلي فقط)** | **158 ملفًا، 3,891,509 بايت محليًا** |

حسب المنطقة (متطابق/مختلف): باكند 252/55 — وكل المختلف اختبارات (54) + `backend/pytest.ini`، أي **كود الباكند الإنتاجي كله متطابق** بما فيه `server.py` و`search_engine.py` ووحدات #98 الست عشرة و`backend/locations_data/` ‏(25/25، لا يُعاد رفعها). فرونت 183/45 (+صورتا شعار محليتان فقط). موبايل 101/43. أدوات 45/7. وثائق 158/1. ‏e2e ‏12/0. ‏`.github` ‏1/1 (+`guards.yml` محلي فقط).

### مقابل خطة دفعات POST98 (B1–B8 = 162 ملفًا)

| الدفعة | المحتوى | وصل | ما زال |
|---|---|---|---|
| B1 | اختبارات باكند ١ | 0/27 | 27 |
| B2 | اختبارات باكند ٢ | 0/27 | 27 |
| B3 | أدوات+بنية+workflows | 0/12 | 12 |
| B4 | فرونت مكوّنات/عامة/شعار | 0/27 | 27 |
| B5 | فرونت صفحات | 0/20 | 20 |
| B6 | موبايل جذر/مكوّنات | 0/21 | 21 |
| B7 | موبايل شاشات | 0/21 | 21 |
| B8 | وثائق | **6/7** | 1 (`docs/DIALECT-NATIVE-REVIEW-AR.md`) |

المتبقي 156 من الخطة + ملفان جدّا بعد POST98 = 158:
- `backend/pytest.ini` (محلي 222 مقابل 42 على main): تعريف marker ‏`network` — وصل الاختبار الذي يعتمد عليه ولم يصل هو ولا `conftest.py` الجديد (محلي 4873 مقابل 1300 على main، وفيه `NETWORK_TEST_FILES` الغائب عن main).
- `mobile/yarn.lock` (محلي 296,406 مقابل 295,811): صار مختلفًا بعد POST98 وفيه الآن إدخالا `expo-camera@` و`expo-store-review@` (واحد لكلٍّ محليًا، صفر على main) — أي خطر POST98 «package.json بلا قفل» صار قابلًا للحل برفع القفل **مع** `mobile/package.json` في نفس الدفعة، لا وحده ولا بدونه.

ملفات مهمة بالاسم: متطابق `backend/server.py`، `backend/search_engine.py`، `backend/taxonomy.py`، `backend/seo_surfaces.py`، `backend/locations_core.py`، `frontend/package.json`، `frontend/yarn.lock`. مختلف `frontend/src/App.js`، `mobile/App.js`، `mobile/package.json`، `tools/smoke_local.py` (محلي 600,885 مقابل 596,787 على main)، `tools/check_wiring.py`، `tools/wiring_allowlist.json`، `backend/tests/conftest.py`. محلي فقط: `.github/workflows/guards.yml`، `frontend/public/logo-haraj-320.png`، `frontend/public/logo-haraj-72.png`.

## 3) سموك وحرّاس على worktree نظيف من origin/main

أُنشئ `~/workspace/alhraj-audit/post99-main-wt` منفصلًا (detached) عند `cc40c81`، نظيف قبل التشغيل وبعده (`git status` = 0). السموك بـ`seo-venv` (mongomock محلي، بلا إنتاج وبلا Mongo حقيقي). الأرقام كما خرجت، بلا تجميل:

| الفحص | النتيجة |
|---|---|
| `tools/smoke_local.py` | **فشل: 737/751، ‏14 FAIL، exit 1** (المحلي كان 757/757 بنسخة السموك الأحدث التي لم تصل) |
| `tools/check_wiring.py` | **فشل: exit 1، ‏44 FAIL** = 11 broken client call + 18 unwired route غير مسموح + 15 stale allowlist؛ routes ‏563/client calls ‏467 (المحلي: يمر، 572/485، صفر broken) |
| `pytest tests/test_network_marker_contract.py` | **خطأ جمع: exit 2** — `ImportError: cannot import name 'NETWORK_TEST_FILES' from 'conftest'` |
| `tools/check_seo_guard.py` | مرّ: 58/58 |
| `tools/check_llms_txt.py` | مرّ |
| `tools/check_thin_landing.py` | مرّ مع تحذير واحد (قائمة مرشحين مخططة) |
| `tools/check_keyword_map.py` | مرّ بـseo-venv: 2608 صفًا، 8 تحذيرات cannibalization في قائمة الحل (ببايثون النظام يسقط لغياب rapidfuzz — بيئة لا كود) |
| `tools/check_speed_budget.py` | مرّ مصدريًا؛ فحص الـbundle **تُخطّي** (لا `frontend/build` في worktree نظيف) — لا يُدّعى |
| `tools/sync_site_domain.py --check` | مرّ (6 ملفات) |
| `tools/i18n_source.py check` | مرّ: 3566 مفتاحًا، 0 مشاكل |
| `tools/split_translations.py --check` | مرّ: 5 chunks، ‏17830 إدخالًا |
| `tools/check_i18n_guard.py` (`I18N_GUARD_BASE=HEAD^`) | مرّ: لا نص عربي جديد غير مترجم في فرق الدمج |

فشل السموك الأربعة عشر: `create job listing SA` (422 salary_min مطلوب)، `r6 search full-text` (404/404)، `r9 media delete`، `r12 meta family` (404s)، `r13 geo blank q` (404)، `r15b price stats` (404)، `r15c geo cities/districts` (404)، `r16b call invite/answer`، `r16c draft-listing` (404)، `r16c resume/jobs/.../disc` (404 أخير)، `sliceB chat` ×3 (422/404)، `sliceC bad enums + /search` (404). قراءتها: نسخة السموك القديمة على main تختبر سطوحًا تقاعدت/تغيّرت في باكند #97/#98 الواصل (مثل `/api/geo/*` الذي يثبت الاختبار الجديد نفسه تقاعده)، بينما السموك المحدّث (B3) والفرونت/الموبايل الموصِّلان (B4–B7) وallowlist المحدّثة (B3) لم تصلوا — أي main في حالة نصف-مدمجة غير متسقة داخليًا، وفشلها **سابق لـ#99** في معظمه (#99 لم يضف إلا وثائق + الاختبار الكاسر للجمع)، لا دليل على أن #99 أصلح شيئًا.

## 4) ما يلزم بعد — بلا تنفيذ هنا

1. إعادة رفع الـ158 **تعديلاتٍ** بأسلوب #97/#98 المثبت (دفعات صغيرة موجّهة، لا قطع 20 ملفًا مختلطة)، مع **تحقق هاش فرع الدفعة مقابل المحلي قبل فتح أي PR** — درس #90–#96 و#99 معًا أن القطع الفارغة تمر وتبدو ناجحة.
2. أولوية كسر الجمع: `backend/tests/conftest.py` + `backend/pytest.ini` مع بقية B1/B2، لأن main الحالي لا يجمع اختباره الجديد.
3. `mobile/package.json` + `mobile/yarn.lock` معًا في دفعة B6 نفسها.
4. ‏workflows ‏(`guards.yml` الجديد و`i18n-guard.yml` المختلف) قد تكون بيد المالك إن رفضها الـconnector — لا تُفرض.
5. فرز الملفات الأصغر من main قبل رفع أعمى (قائمة POST98: منها `test_smoke14_geo.py` و`wiring_allowlist.json` و`DIALECT-NATIVE-REVIEW-AR.md`) ما زال قائمًا.
6. بعد وصول الدفعات: إعادة بناء الفرونت قبل بوابة السرعة، وإعادة السموك/الحرّاس على main النظيف حتى تخضرّ فعليًا — وحتى ذلك الحين لا يُقال «اكتمل» ولا «حي».

## ملحق: قائمة المتبقي الكاملة (158)

### اختبارات الباكند + pytest.ini (55 مختلف) — 55 ملفًا
- `backend/pytest.ini`
- `backend/tests/conftest.py`
- `backend/tests/test_admin_country.py`
- `backend/tests/test_agent_discovery_contract.py`
- `backend/tests/test_chat_safety_slice_b.py`
- `backend/tests/test_competitor_gap_batch1_review.py`
- `backend/tests/test_geo_sitemap_contract.py`
- `backend/tests/test_hide_mute_slice_a.py`
- `backend/tests/test_iter20_chat_ws.py`
- `backend/tests/test_jobs_taxonomy.py`
- `backend/tests/test_listing_detail_sections.py`
- `backend/tests/test_listing_question_prefs.py`
- `backend/tests/test_locations_core.py`
- `backend/tests/test_new_features.py`
- `backend/tests/test_phase10_seo_model_unit.py`
- `backend/tests/test_phase13_rollout_multichannel.py`
- `backend/tests/test_phase2_integrity_logic.py`
- `backend/tests/test_phase3_closure.py`
- `backend/tests/test_phase3_country_policy.py`
- `backend/tests/test_phase4_4w_backend.py`
- `backend/tests/test_phase4_account_listing_logic.py`
- `backend/tests/test_phase4_listing_localization.py`
- `backend/tests/test_phase5_communication_notifications.py`
- `backend/tests/test_phase5_trust_lifecycle.py`
- `backend/tests/test_phase6_call_signaling.py`
- `backend/tests/test_phase7_closure.py`
- `backend/tests/test_phase7_security.py`
- `backend/tests/test_phase9_contact_geo.py`
- `backend/tests/test_phase9_seo_mobile_parity.py`
- `backend/tests/test_price_suggest_country.py`
- `backend/tests/test_public_visibility_policy.py`
- `backend/tests/test_realtime_call_chat_lifecycle.py`
- `backend/tests/test_realtime_presence_and_promotion_contract.py`
- `backend/tests/test_reindex_search_blob.py`
- `backend/tests/test_remaining_build.py`
- `backend/tests/test_security_ops.py`
- `backend/tests/test_seo_s1_backend.py`
- `backend/tests/test_seo_s1_rereview.py`
- `backend/tests/test_seo_s3_landings.py`
- `backend/tests/test_seo_slice_hardening.py`
- `backend/tests/test_smoke12_admin.py`
- `backend/tests/test_smoke12_public.py`
- `backend/tests/test_smoke13_admin_geo_seo.py`
- `backend/tests/test_smoke14_delete.py`
- `backend/tests/test_smoke14_geo.py`
- `backend/tests/test_smoke15_admin.py`
- `backend/tests/test_smoke15_public.py`
- `backend/tests/test_smoke16_chat_market.py`
- `backend/tests/test_smoke16_market_seo.py`
- `backend/tests/test_smoke_round4_regressions.py`
- `backend/tests/test_smoke_round5_regressions.py`
- `backend/tests/test_smoke_round6_regressions.py`
- `backend/tests/test_taxonomy_dialect.py`
- `backend/tests/test_taxonomy_prominence.py`
- `backend/tests/test_trust_filters_slice_c.py`

### الفرونت (45 مختلف + صورتا شعار محليتان فقط) — 47 ملفًا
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

### الموبايل (43 مختلف، منها yarn.lock) — 43 ملفًا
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
- `mobile/yarn.lock`

### الأدوات (7 مختلف) — 7 ملفًا
- `tools/check_speed_budget.py`
- `tools/check_wiring.py`
- `tools/load_http.py`
- `tools/smoke_local.py`
- `tools/test_check_speed_budget.py`
- `tools/test_check_wiring.py`
- `tools/wiring_allowlist.json`

### البنية/workflows/وثيقة (6: ‏5 مختلف + guards.yml محلي فقط) — 6 ملفًا
- `.github/workflows/guards.yml`
- `.github/workflows/i18n-guard.yml`
- `Dockerfile`
- `Procfile`
- `docs/DIALECT-NATIVE-REVIEW-AR.md`
- `render.yaml`

