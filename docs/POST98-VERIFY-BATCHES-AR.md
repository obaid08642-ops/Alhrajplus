# ما بعد #98 — تحقق بالهاش ودفعات المتبقي (2026-12-12)

بلا أي كتابة GitHub (قراءة فقط). المدموج ≠ حي، ولا نشر إنتاجي بعد.

## التحقق من #98
- `origin/main` عند `b426060` = Merge PR #98 (`6b81461` «16 backend modules»)، فوق #97 عند `224ef4e`.
- ملفات #98 ستة عشر ملف باكند معدّلًا، وكلها الآن على `origin/main` **متطابقة بالهاش والحجم** مع النسخ المحلية في `seo-wt`: **16/16**.

| الملف | +/− في #98 | الحجم | blob SHA (main = محلي) |
|---|---|---|---|
| `backend/alert_dispatch.py` | +13/−1 | 23496 | `22e8a77e74fbb38010e9f63ae3f37d489067ff86` |
| `backend/chat_hub.py` | +97/−37 | 14301 | `8363be52caa73d8cd26e7e34913f4c82c36d9d8f` |
| `backend/job_applications.py` | +82/−19 | 29077 | `323183c16286ee563c7ac78555ef2b06aaf255ef` |
| `backend/listing_drafts.py` | +29/−1 | 35161 | `4c43ae0dcdac7e7617d8db4d3ba0b61fb63b7def` |
| `backend/locations_core.py` | +33/−1 | 67678 | `64b5edaaa5a774728a05259e12ef0bd6970be251` |
| `backend/notification_i18n.py` | +51/−0 | 103620 | `9b14c04fcffbe4227ed824a0a07eb1941aaa2f1c` |
| `backend/push_service.py` | +84/−15 | 15382 | `9b134007e3416cc3153f546fde412a7607717f3b` |
| `backend/reaudit_gaps.py` | +8/−1 | 24692 | `2027c7600e40cc6f430a8391f7c3aba218983590` |
| `backend/reindex_search_blob.py` | +17/−7 | 7876 | `d1628fb6ada859b878541c00891d7e1cb75fa215` |
| `backend/security_ops.py` | +57/−5 | 28129 | `b6d7d07ef17eca0b425e8839e06b26c9c33dc2c0` |
| `backend/seo_s5.py` | +154/−14 | 39557 | `ed3adece9d105764b1bb602566631e1eac994a06` |
| `backend/seo_submitter.py` | +42/−1 | 16952 | `37c5f8ec7ba558d5012ddd4dd5f398dba08bdba1` |
| `backend/seo_surfaces.py` | +903/−73 | 223470 | `ae1bab61be8eced7b1778fff0a66e2988f8a229b` |
| `backend/taxonomy.py` | +213/−11 | 444372 | `9e250c48e6a25fc7da3e29b8379948e7f8aab44a` |
| `backend/taxonomy_validation.py` | +12/−5 | 48073 | `77fda3b1698fd81f27f995ce82c56e4109e1090c` |
| `backend/trust_core.py` | +11/−1 | 24219 | `e03e3c4d17d2ac1937b8310c53c55b950c33ac0f` |

بهذا زال كسر main الجزئي الذي وثّقه POST97 (server.py المدمج في #97 كان ينادي دوال في هذه الوحدات ونسخ main أقدم منها).

## مقارنة الشجرة الكاملة — حدودها بصراحة
- أُعيد هاش **783 ملفًا** من `origin/main` اليوم عبر GitHub connector (جذر + backend + docs + tools + e2e العلوي + audit_artifacts + scripts + data + test_reports العلوي + جذرا frontend/mobile): متطابق **713**، مختلف **70**، محلي فقط حقيقي **6** (guards.yml + 5 وثائق)، غائب عن المحلي **0** — لا حذف محلي لأي ملف على main في النطاق المغطى.
- ⚠️ توقفت إعادة الهاش عند **16 مجلدًا فرعيًا** (أهمها `frontend/src` و`mobile/src` و`frontend/public` و`mobile/assets` و`e2e/tests`): الـconnector ردّ **429** فتوقفت كل طلبات GitHub لهذه المهمة، وعلمُ مخاطر تنفيذ على محتوى الريبو منع أوامر git إضافية داخله. فالمتبقي في هذين الفرعين (**85 ملفًا**) مأخوذ من مقارنة POST97 الكاملة بالهاش (main ‏1159 ملفًا، متبقٍّ 175) مطروحًا منه #98، ومتسق مع إعادة هاش اليوم: كل ملف مغطى من قائمة POST97 ما زال مختلفًا كما كان (**76/76** بلا انقلاب)، والجديد الوحيد وثيقتا POST97 نفسهما.
- **المتبقي للرفع: 159 ملفًا** (175 − 16) بحجم محلي إجمالي **3,631,328 بايت**، زائد وثيقتي POST97 وهذه الوثيقة = **162** في الدفعات أدناه.
- لا يُرفع أبدًا: `e2e/.build-snapshot/` + تقارير e2e المحلية (**168 ملفًا، ~21MB**، لقطة بناء) و`.pytest_cache/` (**10 ملفات**) — محلية فقط وليست جزءًا من المتبقي.

## الدفعات المقترحة بالترتيب

| الدفعة | المحتوى | ملفات | الحجم المحلي | ملاحظة |
|---|---|---|---|---|
| B1 | اختبارات الباكند (١/٢) | 27 | 345,879 | تثبت أن وحدات #98 الست عشرة تعمل مع اختباراتها؛ لا كود إنتاجي |
| B2 | اختبارات الباكند (٢/٢) | 27 | 353,311 | تكملة B1 |
| B3 | أدوات + بنية + workflows | 12 | 673,309 | workflows قد تحتاج يد المالك؛ wiring_allowlist أصغر محليًا (7820<10063) — فرز قبل الرفع |
| B4 | فرونت: مكوّنات/عامة/شعار | 27 | 423,573 | صورتا الشعار الثنائيتان هنا مع مستهلكيهما؛ تحقق هاش بعد الرفع |
| B5 | فرونت: صفحات | 20 | 722,918 | أكبرها PostListing.js ‏186KB؛ إعادة بناء قبل بوابة السرعة |
| B6 | موبايل: جذر/مكوّنات | 21 | 318,956 | ⚠️ package.json بلا yarn.lock محدّث — لا يُرفع وحده (انظر المخاطر) |
| B7 | موبايل: شاشات | 21 | 720,492 | أكبرها PostScreen.js ‏157KB |
| B8 | وثائق | 7 | 83,050 | أخيرًا؛ تشمل وثائق POST97 وهذه الوثيقة |

الترتيب مقصود: اختبارات الباكند أولًا لإثبات #98، ثم الأدوات/البنية، ثم الفرونت، ثم الموبايل (بوابة yarn.lock)، والوثائق أخيرًا. كل دفعة ≤27 ملفًا؛ تحقق هاش الفرع قبل فتح أي PR — درس #90–#96 أن وجود القطع لا يثبت وصول المحتوى.

## مخاطر محددة
1. **yarn.lock (موبايل):** `mobile/package.json` المحلي (2573) مختلف عن main (2507) ويضيف expo-camera وexpo-store-review، بينما `mobile/yarn.lock` (295,811) **متطابق مع main** — أي بلا إدخالات للقفل. رفع package.json وحده يكسر تثبيت frozen-lockfile. الحل: توليد القفل في نفس PR دفعة B6 أو إسقاط الإضافتين بقرار. (فرونت سليم: package.json وyarn.lock متطابقان مع main.)
2. **صورتا الشعار:** `frontend/public/logo-haraj-320.png` (71,684) و`logo-haraj-72.png` (4,257) ثنائيتان في B4 مع مستهلكيهما (index.html/sw.js/SplashScreen/Footer)؛ تحقق هاش ثنائي بعد الرفع. الشعار الأصلي `logo-haraj.png` (850,835) ليس في المتبقي.
3. **ملفات أصغر من main — فرز حذف قبل رفع أعمى** (النطاق المغطى، 6 ملفات): `backend/tests/test_smoke14_geo.py` ‏14,874<19,605، `test_smoke13_admin_geo_seo.py` ‏26,963<27,787، `test_price_suggest_country.py` ‏2,470<2,492، `tools/wiring_allowlist.json` ‏7,820<10,063، `tools/test_check_speed_budget.py` ‏7,622<7,745، `docs/DIALECT-NATIVE-REVIEW-AR.md` ‏34,331<35,029. لا ملف محذوف كليًا (main-only = 0)، لكن تأكد أن الصغر ليس حذف اختبارات/سماحيات مدموجة — خصوصًا smoke14_geo (−4,731).
4. **workflows:** `guards.yml` غائب عن main و`i18n-guard.yml` مختلف؛ إن رفضهما الـconnector فهما بيد المالك. `e2e-mobile.yml` متطابق مع main وينتظر متغيرات Maestro.
5. **أحجام كبيرة في دفعاتها:** `tools/smoke_local.py` ‏600,885 يهيمن على B3؛ صفحات فرونت/شاشات موبايل الكبيرة في B5/B7 — قطع صغيرة وتحقق هاش كما في #97/#98 الناجحين.
6. إعادة بناء الفرونت قبل اعتماد بوابة السرعة (build_stale) بعد B4/B5.

## قائمة المتبقي الكاملة (159 + 3 وثائق) حسب الدفعة

### B1 — اختبارات الباكند (١/٢) (27)
- `backend/tests/conftest.py` (2,880)
- `backend/tests/test_admin_country.py` (4,745)
- `backend/tests/test_agent_discovery_contract.py` (8,505)
- `backend/tests/test_chat_safety_slice_b.py` (8,401)
- `backend/tests/test_competitor_gap_batch1_review.py` (17,736)
- `backend/tests/test_geo_sitemap_contract.py` (5,203)
- `backend/tests/test_hide_mute_slice_a.py` (18,925)
- `backend/tests/test_iter20_chat_ws.py` (19,603)
- `backend/tests/test_jobs_taxonomy.py` (11,530)
- `backend/tests/test_listing_detail_sections.py` (12,983)
- `backend/tests/test_listing_question_prefs.py` (8,163)
- `backend/tests/test_locations_core.py` (23,511)
- `backend/tests/test_new_features.py` (9,264)
- `backend/tests/test_phase10_seo_model_unit.py` (14,914)
- `backend/tests/test_phase13_rollout_multichannel.py` (3,326)
- `backend/tests/test_phase2_integrity_logic.py` (1,272)
- `backend/tests/test_phase3_closure.py` (47,646)
- `backend/tests/test_phase3_country_policy.py` (14,096)
- `backend/tests/test_phase4_4w_backend.py` (31,160)
- `backend/tests/test_phase4_account_listing_logic.py` (4,052)
- `backend/tests/test_phase4_listing_localization.py` (4,011)
- `backend/tests/test_phase5_communication_notifications.py` (5,467)
- `backend/tests/test_phase5_trust_lifecycle.py` (22,599)
- `backend/tests/test_phase6_call_signaling.py` (6,290)
- `backend/tests/test_phase7_closure.py` (23,414)
- `backend/tests/test_phase7_security.py` (11,591)
- `backend/tests/test_phase9_contact_geo.py` (4,592)

### B2 — اختبارات الباكند (٢/٢) (27)
- `backend/tests/test_phase9_seo_mobile_parity.py` (3,779)
- `backend/tests/test_price_suggest_country.py` (2,470)
- `backend/tests/test_public_visibility_policy.py` (1,791)
- `backend/tests/test_realtime_call_chat_lifecycle.py` (7,954)
- `backend/tests/test_realtime_presence_and_promotion_contract.py` (3,639)
- `backend/tests/test_reindex_search_blob.py` (6,930)
- `backend/tests/test_remaining_build.py` (10,683)
- `backend/tests/test_security_ops.py` (13,481)
- `backend/tests/test_seo_s1_backend.py` (19,180)
- `backend/tests/test_seo_s1_rereview.py` (7,928)
- `backend/tests/test_seo_s3_landings.py` (36,681)
- `backend/tests/test_seo_slice_hardening.py` (12,947)
- `backend/tests/test_smoke12_admin.py` (20,687)
- `backend/tests/test_smoke12_public.py` (16,576)
- `backend/tests/test_smoke13_admin_geo_seo.py` (26,963)
- `backend/tests/test_smoke14_delete.py` (16,511)
- `backend/tests/test_smoke14_geo.py` (14,874)
- `backend/tests/test_smoke15_admin.py` (23,796)
- `backend/tests/test_smoke15_public.py` (29,743)
- `backend/tests/test_smoke16_chat_market.py` (19,438)
- `backend/tests/test_smoke16_market_seo.py` (4,518)
- `backend/tests/test_smoke_round4_regressions.py` (6,825)
- `backend/tests/test_smoke_round5_regressions.py` (12,597)
- `backend/tests/test_smoke_round6_regressions.py` (1,846)
- `backend/tests/test_taxonomy_dialect.py` (12,191)
- `backend/tests/test_taxonomy_prominence.py` (6,613)
- `backend/tests/test_trust_filters_slice_c.py` (12,670)

### B3 — أدوات + بنية + workflows (12)
- `.github/workflows/guards.yml` (1,506)
- `.github/workflows/i18n-guard.yml` (1,087)
- `Dockerfile` (2,955)
- `Procfile` (629)
- `render.yaml` (3,644)
- `tools/check_speed_budget.py` (16,248)
- `tools/check_wiring.py` (15,910)
- `tools/load_http.py` (10,353)
- `tools/smoke_local.py` (600,885)
- `tools/test_check_speed_budget.py` (7,622)
- `tools/test_check_wiring.py` (4,650)
- `tools/wiring_allowlist.json` (7,820)

### B4 — فرونت: مكوّنات/عامة/شعار (27)
- `frontend/agent-markdown-proxy.ts` (1,749)
- `frontend/public/index.html` (13,547)
- `frontend/public/logo-haraj-320.png` (71,684)
- `frontend/public/logo-haraj-72.png` (4,257)
- `frontend/public/sw.js` (2,986)
- `frontend/src/App.js` (19,796)
- `frontend/src/components/ChatSafetyBanner.js` (10,288)
- `frontend/src/components/LocationPicker.jsx` (17,089)
- `frontend/src/components/NotificationBell.js` (10,059)
- `frontend/src/components/NotificationsPanel.js` (8,981)
- `frontend/src/components/Novel2Bits.js` (31,776)
- `frontend/src/components/NovelBits.js` (18,262)
- `frontend/src/components/SplashScreen.js` (2,713)
- `frontend/src/components/VoiceCallModal.js` (23,333)
- `frontend/src/components/admin/AdminNotificationsPanel.js` (30,847)
- `frontend/src/components/admin/AdsPanel.js` (10,140)
- `frontend/src/components/admin/SEOPanel.js` (9,838)
- `frontend/src/components/admin/UsersPanel.js` (20,563)
- `frontend/src/components/jobs/JobSections.js` (25,387)
- `frontend/src/components/layout/Footer.js` (4,925)
- `frontend/src/components/layout/TopBar.js` (20,440)
- `frontend/src/components/listings/ListingCard.js` (11,960)
- `frontend/src/components/listings/PriceAlertButton.js` (6,041)
- `frontend/src/components/listings/TrustSweepBits.js` (16,763)
- `frontend/src/contexts/FeatureFlagsContext.js` (1,480)
- `frontend/src/index.css` (14,347)
- `frontend/src/lib/api.js` (14,322)

### B5 — فرونت: صفحات (20)
- `frontend/src/pages/AccountCollectionPage.js` (21,463)
- `frontend/src/pages/AdjacentPage.js` (36,756)
- `frontend/src/pages/AdminPage.js` (15,671)
- `frontend/src/pages/Auth.js` (35,100)
- `frontend/src/pages/CategoryPage.js` (23,951)
- `frontend/src/pages/ChatPage.js` (87,327)
- `frontend/src/pages/HomePage.js` (22,991)
- `frontend/src/pages/IntentLandingPage.js` (29,651)
- `frontend/src/pages/MyApplicationsPage.js` (11,264)
- `frontend/src/pages/MyCarsPage.js` (19,792)
- `frontend/src/pages/PostListing.js` (186,255)
- `frontend/src/pages/ProfilePage.js` (58,162)
- `frontend/src/pages/ReauditGapsPage.js` (18,117)
- `frontend/src/pages/ReelsPage.js` (16,354)
- `frontend/src/pages/SearchAndMap.js` (45,658)
- `frontend/src/pages/SellerDashboardPage.js` (12,999)
- `frontend/src/pages/SellerStorefrontPage.js` (15,358)
- `frontend/src/pages/StaticPages.js` (41,907)
- `frontend/src/pages/ViewingsPage.js` (13,305)
- `frontend/src/pages/WorkflowPage.js` (10,837)

### B6 — موبايل: جذر/مكوّنات (21)
- `mobile/App.js` (23,150)
- `mobile/app.json` (7,375)
- `mobile/package.json` (2,573)
- `mobile/src/api.js` (16,958)
- `mobile/src/components/AdjacentBitsMobile.js` (36,484)
- `mobile/src/components/AdminMonitoringPanel.js` (11,415)
- `mobile/src/components/ChatSafetyBannerMobile.js` (8,679)
- `mobile/src/components/JobSectionsMobile.js` (28,391)
- `mobile/src/components/ListingCard.js` (15,353)
- `mobile/src/components/LocationPicker.js` (20,165)
- `mobile/src/components/Model3DViewerMobile.native.js` (4,344)
- `mobile/src/components/Model3DViewerMobile.web.js` (1,157)
- `mobile/src/components/NativeVoiceCall.native.js` (19,801)
- `mobile/src/components/Novel2Bits.js` (27,680)
- `mobile/src/components/StandaloneFloatingTabBar.js` (6,608)
- `mobile/src/components/TaxonomyFieldsMobile.js` (27,066)
- `mobile/src/components/TaxonomyFiltersMobile.js` (13,383)
- `mobile/src/components/TrustSweepBitsMobile.js` (15,686)
- `mobile/src/featureFlags.js` (785)
- `mobile/src/notifications.js` (14,605)
- `mobile/src/postingJourney.js` (17,298)

### B7 — موبايل: شاشات (21)
- `mobile/src/screens/AIAssistantScreen.js` (14,944)
- `mobile/src/screens/AdjacentScreens.js` (34,126)
- `mobile/src/screens/AdminDashboardScreen.js` (6,835)
- `mobile/src/screens/AuctionsScreen.js` (20,815)
- `mobile/src/screens/AuthScreens.js` (26,947)
- `mobile/src/screens/ChatScreen.js` (108,592)
- `mobile/src/screens/FlightsScreen.js` (22,448)
- `mobile/src/screens/HomeScreen.js` (26,530)
- `mobile/src/screens/JobsScreens.js` (18,412)
- `mobile/src/screens/MoreScreens.js` (50,171)
- `mobile/src/screens/MyCarsScreen.js` (15,910)
- `mobile/src/screens/OffersScreen.js` (8,778)
- `mobile/src/screens/OtherScreens.js` (16,217)
- `mobile/src/screens/PostScreen.js` (156,763)
- `mobile/src/screens/ProfileScreen.js` (32,229)
- `mobile/src/screens/ReauditGapsScreen.js` (19,358)
- `mobile/src/screens/ReelsScreen.js` (21,084)
- `mobile/src/screens/SearchScreen.js` (44,351)
- `mobile/src/screens/SellerOpsScreens.js` (24,824)
- `mobile/src/screens/SellerProfile.js` (18,745)
- `mobile/src/screens/TrustSweepScreens.js` (32,413)

### B8 — وثائق (7)
- `docs/AXIS-B-PYTEST-ROUND2-2026-12-12-AR.md` (4,100)
- `docs/DIALECT-NATIVE-REVIEW-AR.md` (34,331)
- `docs/POST96-INVENTORY-AR.md` (14,886)
- `docs/POST96-VERIFY-AR.md` (19,573)
- `docs/POST97-INVENTORY-AR.md` (3,768)
- `docs/POST97-REMAINING-FILES.txt` (6,392)
- `docs/POST98-VERIFY-BATCHES-AR.md` (0)

