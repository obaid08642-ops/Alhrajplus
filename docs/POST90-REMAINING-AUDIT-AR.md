# تدقيق المتبقي بعد دمج #90 — Alhrajplus (2026-12-12)

> قراءة فقط. الشجرة `seo-wt` فرع `muse/seo-s1` (HEAD `cbbc203` + شجرة متسخة
> 215 مدخلًا)، `origin/main = bca16ea` (دمج #90). الطريقة: هاش blob لكل ملف
> معدّل/جديد (مع فكّ المجلدات) مقابل blob ‏`origin/main` ومقابل قاعدة الدمج
> `7beacfa`. لا GitHub، لا تعديل سوى هذا التقرير.
> قواعد المالك الحاكمة: مباشر فقط — لا مدفوعات/حجز/شحن/شركاء ضمان، كوينز
> كسب فقط، الاسم/الدومين مؤجلان صراحة (لا إعادة مطالبة)، لا «منجز» بلا
> واجهة موصّلة + اختبارات، المدموج ≠ حي.

## الحكم في سطرين

1. **الرفع بالقطع حتى #90 لم يُفرّغ الشجرة**: من 410 ملفات متسخة منفكّة،
   7 فقط مطابقة لـmain، و168 أثر بناء/تشغيل، و**235 ملفًا عملًا حقيقيًا
   غير مدموج** (119 غائبًا عن main + 116 متباعدًا عنه). أي كلام «الشجرة
   رُفعت» غير صحيح؛ القطع كانت لقطات أقدم والعمل المحلي أكمل بعدها
   (مراحل ١–٤ + B + C + وسائط/حافة).
2. بعد هذا العمل غير المدموج، ما يزال هناك **قابل للبناء محليًا الآن**
   (قسم ٢أ) — فادعاء الجرد النهائي «لا بند بناء محلي مفتوح معروف» لم يعد
   دقيقًا حرفيًا: بنود طبقات التوسع الناقصة (دراسة Retry §٤) + حدود معلنة
   في وثائق الوسائط/الحافة + تقاعد مسارات legacy لم تُبنَ بعد. الباقي
   مالك/حي/شريك/ملغي كما في ٢ب–٢هـ.

---

## ١. ما في الشجرة المتسخة وليس على origin/main

### ١.١ مطابق لـmain (7 — لا عمل، يُحذف من أي فرز)
`frontend/src/auto_translations.json`، `frontend/src/i18n/auto_bn.json`،
`frontend/src/i18n/auto_hi.json`، `mobile/src/I18nContext.js`،
`backend/tests/test_ux_journey_closure.py`، `docs/UX-JOURNEY-CLOSURE-AR.md`،
و**`.github/workflows/e2e-mobile.yml` مطابق حرفيًا لنسخة main** — المالك
أنشأه بنفسه (`302efde Create e2e-mobile workflow`)، فلم يعد «ملفًا محليًا
ينتظر رفع المالك»؛ الباقي منه تفعيل المتغيرات فقط (٢ب).

### ١.٢ ضجيج آثار (168 — لا يُرفع أبدًا)
`e2e/.build-snapshot/**` ‏(165) + `e2e/test-results/*` + `e2e/playwright-report/index.html`.
ملاحظة: `e2e/.gitignore` يغطيها أصلًا — ظهورها في `git status` سببه أن
مجلد `e2e/` نفسه غير ملتزم بعد، فتظهر كمحتوى مجلد جديد. عند أول التزام
لـ`e2e/` يجب التأكد أن الآثار لم تدخل.

### ١.٣ غائب عن main كليًا — عمل حقيقي غير مدموج (119)
- **باكند (28)**: `scale_layer.py` (ملتزم على الفرع، غائب عن main)،
  `chat_blocking.py`، `chat_upgrade.py`، `counter_batch.py`،
  `edge_cache.py`، `fraud_detection.py`، `kyc_verification.py`،
  **`media_storage.py`**، `notification_engine.py`، `novel3.py`،
  `safety_copy.py`، `scale_foundation.py`، `scale_migrate.py`،
  `scale_worker.py` + 14 ملف اختبار (`test_axis2_notifications`،
  `test_chat_calls_upgrade`، `test_kyc_verified_badge`،
  `test_load4000_layers`، `test_load_ladder_capacity`،
  `test_media_storage_dual`، `test_novel3_features`،
  `test_phase1_feature_audit`، `test_phase2_scale`،
  `test_phase_b_edge_redis_counters`، `test_scale_foundation`،
  `test_scale_layer`، `test_strong_search`،
  `test_task_b_safety_notifications_fraud`).
- **بنية نشر (3)**: `cloudbuild-migrate.yaml`، `cloudbuild-worker.yaml`،
  `cloudbuild-ws.yaml`.
- **ويب (15)**: شعاران `logo-haraj-320/72.png`، `MyListingPicker.js`،
  `Novel3Bits.js`، `SafetyNotice.js`، `SellerFeaturePanels.js`،
  `account/KycPanel.js`، `admin/FraudPanel.js`، `admin/KycReviewPanel.js`،
  `lib/carInsights.js(+test)`، `lib/highlight.js(+test)`،
  `lib/myListingPicker.js`، `__tests__/myListingPicker.test.js`.
- **موبايل (27)**: `.maestro/` كاملًا (config + README + 14 تدفقًا +
  subflow)، `carInsights.js`، `highlight.js`، `ratingPrompt.js`،
  `components/{KycPanelMobile,MyListingPickerMobile,Novel3Bits,
  QrScanModalMobile,SafetyNoticeMobile,SellerFeaturePanelsMobile}.js`،
  `screens/ParityScreens.js`.
- **E2E (12)**: `e2e/{package.json,package-lock.json,.gitignore,serve.js,
  playwright.config.js,README.md,helpers/mockApi.js}` + 5 مواصفات.
- **أدوات (2)**: `tools/bench_scale_layer.py`، `tools/load_burst.py`.
- **وثائق (32)**: إغلاقات المراحل ١–٣ والجرد النهائي وقائمة المالك وتدقيق
  الرسائل ودراسات التوسع والحمل والوسائط والحافة وPhase C وغيرها
  (القائمة الكاملة في ملحق أ).

### ١.٤ متباعد عن main — عمل حقيقي، المحلي متقدّم (116)
96 ملفًا تغيّر على الطرفين منذ القاعدة + 20 تغيّر محليًا فقط وmain عند
القاعدة. **لا يوجد أي ملف «محلي = قاعدة وmain تقدّم»** (صفر ضجيج قاعدة
قديمة بالمعنى الحرفي). الدليل أن المحلي متقدّم لا متقادم:
- `tools/wiring_allowlist.json`: محلي **77** مسارًا مقابل **87** على main —
  11 مسارًا وُصّلت واجهاتها محليًا (عروض إعلان، جداول تخفيض، ملف اكتشاف،
  مشاركة موقع، أدلة كلمات SEO، منشور صفقة، عدّاد نقرات، متابعة فئة، حذف
  طلب شراء، تعديل إعلان أدمن، توثيق هوية أدمن) ومسار واحد جديد محليًا
  (`POST /api/admin/kyc/purge-expired`).
- فرق المحلي عن main في الملفات المتعقبة: ‎+10,575/−2,454 سطرًا (129 ملفًا
  تشمل ملتزمات الفرع)، أكبرها `backend/server.py` ‏(+4,500/−996 — hunks
  مراحل متعددة مخلوطة، الفرز بالـhunk أو تجميع طبقي كما حذّر الجرد).
- التوزيع: ويب 44، موبايل 32، باكند 29، أدوات 6، و`cloudbuild.yaml`،
  `render.yaml`، `Dockerfile`، `Procfile`، وثيقة لهجة واحدة.
- تحذير فرز باقٍ: ملفات مشتركة ضخمة (`server.py`، `App.js`، i18n) تحمل
  hunks محاور متوازية؛ وملفات بيانات مدن ضخمة **ليست** في المتسخ هذه
  المرة (على main منذ #81) فلا سبب لتكرار كروت مدن.

### ١.٥ ملفات workflow
على main ملفان: `e2e-mobile.yml` (أنشأه المالك، مطابق للمحلي) و
`i18n-guard.yml`. لا ملف workflow محلي آخر. أي workflow جديد (حراس
SEO/سرعة) يبقى مالكًا فقط — صلاحيتنا 403.

---

## ٢. قائمة المتبقي مصنّفة

### ٢أ. قابل للبناء محليًا الآن (نطاق وملفات محددة)

من دراسة التوسع Retry §٣–٤ + حدود معلنة في وثائق الوسائط/الحافة/Phase C +
قائمة السماح. كل بند بواجهة/اختبارات حيث يلزم، ولا بند يمس نموذج المالك.

1. **تقاعد مسارات legacy من قائمة السماح** — قبل الإطلاق لا عملاء قدامى،
   فهذا أرخص وقت. حذف/410: `GET /api/geo/{cities,districts,search}`،
   `GET /api/meta/{car,phone}-brands`، `POST+DELETE /api/users/me/draft-listing`،
   `GET /api/search` (legacy)، `GET /api/stories`،
   `POST /api/ai/price-suggest` (مكرر)، `POST /api/admin/data-integrity/fix`
   (410 أصلًا)، `POST /api/admin/reports/{}/close` (legacy)، ومسارات
   المحفظة النقدية المتقاعدة الخمسة تبقى 410 أو تُحذف بقرار صريح (لا
   تُبعث). الملفات: `backend/server.py` (أقسام المسارات) +
   `tools/wiring_allowlist.json` (77 ← ~60) + اختبارات مسارات/دخان.
   مسارات debug (`/api/debug/*`) مقيدة بأدمن أصلًا (`_debug_admin_dependency`
   + تنقيح) — بندها إغلاق توثيقي في القائمة لا بناء.
2. **تنظيف أصل قديم عند استبدال أفاتار/شعار/سيرة** — حد معلن في
   `MEDIA-STORAGE-R2-CLOUDINARY-AR.md`: الاستبدال خارج الإعلانات لا يحذف
   القديم، ومسح اليتامى يغطي listings/stories فقط. البناء: حذف مزدوج
   النسخ عند الاستبدال + توسيع مسح الأدمن لـavatars/ads/chat/resumes.
   الملفات: `backend/media_storage.py` + مواضع الاستبدال في `server.py` +
   `backend/tests/test_media_storage_dual.py`.
3. **إخراج كتابة `seller_events` من مسار الطلب** — ما تزال
   `insert_many` داخل التصفح (`server.py:41732`)؛ تجميع/عينة انطباعات +
   إرسال غير متزامن عبر الطابور + TTL/احتفاظ. الملفات: وحدة جديدة
   `backend/events_pipeline.py` + خطاف صغير في `server.py` + اختبارات.
4. **ميزانية retries عميل + backoff/jitter + adaptive throttling** —
   الويب والموبايل بلا أي retry غير 401. الملفات:
   `frontend/src/lib/api.js` + `mobile/src/api.js` + اختبارات Jest/وحدة.
   (idempotency النشر موجود أصلًا عبر listing-drafts — لا يُعاد بناؤه؛
   تسجيل استعلامات صفرية النتائج موجود أيضًا في `server.py`.)
5. **مسارات أولوية وعدالة طابور** — شات > تنبيه سعر > تنظيف/تحليلات،
   backpressure بإسقاط الأقل أولوية، retries خلف العمل الجديد.
   الملفات: `backend/scale_worker.py` + `backend/scale_foundation.py` +
   `backend/tests/test_scale_foundation.py` (وحدة، بلا Redis حي).
6. **حصص أولوية إشعارات + collapse/digest + تنظيف tokens ميتة** —
   فصل شات/تنبيه/تسويق بحصص داخلية دون سقف المزوّد.
   الملفات: `backend/notification_engine.py` + `backend/push_service.py`
   + اختبارات المحور ٢.
7. **ترقيم cursor + عدّ تقريبي** بدل `.skip()`/`count_documents` في
   مسارات البحث/الوظائف (252 موضعًا إجمالًا في الباكند، الساخن منها في
   `search_engine.py` و`job_applications.py`). الملفات: الملفان +
   اختبارات بحث قوي/وظائف. (فهرس بحث مخصص قرار مالك/عتبة — ٢ب.)
8. **أرشفة إعلانات منتهية** خارج المجموعة الساخنة (مهمة دورية +
   استرجاع عند التجديد). الملفات: `backend/scale_migrate.py`/
   `scale_worker.py` + اختبارات.
9. **Observability أساسية** — tracing/metrics/errors مركزي ببوابة بيئة
   (لا DSN = صامت)، أرخص بند قبل growth. الملفات: وحدة جديدة
   `backend/observability.py` + توصيل وسيط واحد + اختبارات.
10. **HTML بوت/GEO للغات الأربع الباقية** (ur/hi/bn/fr — حاليًا ar/en)
    + مواءمة `vercel.json`/proxy مع مقبس `SITE_URL`. الملفات: أسطح SEO
    في `server.py`/`seo_*` + `vercel.json` + حارس SEO.
11. **أهداف لمس <44px** — مسح وإصلاح ويب+موبايل مع دليل قياس.
12. **أعلام ميزات: نشر تدريجي + static stability** (آخر إعداد معروف عند
    سقوط المصدر) فوق site controls الحالية.
13. **حوكمة فهارس**: أداة تقرير فهارس غير مستخدمة (dry-run فقط).
    الملفات: `tools/` + اختبار.
14. **فرز جناح pytest الكامل على شجرة نظيفة** — 1618/213/122/35 في
    المرحلة ١؛ إصلاح البالي/تلوث الترتيب محليًا، والشبكي يُبوّب ببيئة.
    هذا شرط قبل أي ادعاء «أخضر كامل»، ويسبقه فرز الشجرة (قسم ١).
15. **أداة ترحيل رجعي للوسائط** (Cloudinary-only ← مزدوج) كسكربت
    dry-run/apply مختبر محليًا؛ تشغيلها حي (٢ج).

### ٢ب. مالك فقط
- **تفعيل Maestro** (الملف على main الآن): Settings ← Actions ← Allow
  all؛ Variables: `E2E_MOBILE_ENABLED=true` + `E2E_BACKEND_URL` staging؛
  Secrets اختيارية لحساب disposable؛ Run workflow. (خطوات الجرد §٢أ
  باقية عدا خطوة رفع الملف — أُنجزت.)
- **Redis**: إنشاء مُدار TLS + سر `REDIS_URL` في Secret Manager + إضافته
  لـ`--set-secrets` في `cloudbuild.yaml` + `JOB_QUEUE_MODE=redis` +
  قواعد CDN + أصل WS قبل `WS_SEPARATED=1` + قرار `--no-cpu-throttling`.
- **Cloudflare حافة**: Cache Rule واحدة (نصها في `EDGE-CACHE-REDIS-COUNTERS-AR.md`،
  query string لا يُتجاهل أبدًا، bypass عند Authorization/Cookie) +
  `CF_ZONE_ID`/`CF_API_TOKEN` (Purge فقط)/`PUBLIC_SITE_URL`.
- **R2**: bucket + دومين مخصص + token مقيد + متغيرات البيئة الخمسة
  (خطوات وثيقة الوسائط) + توصيل أسرار Cloud Run بعد إنشائها.
- **الاسم/الدومين: مؤجل بقرار المالك — لا إعادة مطالبة.** عند فتحه
  التنفيذ ميكانيكي بمقبس `SITE_URL`.
- حسابات بحث/قياس بعد دومين حي (GSC/Bing/Yandex/GA4)، workflows حراس
  إضافية، قانوني/هوية مشغّل/ODbL/زواحف تدريب/KYC قانوني (العلم مطفأ)،
  متاجر (EAS/Apple/Play/demo/D-U-N-S)، مراجعات ناطق أصلي واعتماد كلمات
  (صفر معتمدة، 15 ازدواجًا) وأعلى 20 صفحة/لغة.
- قرارات منتج معلقة: منتدى، إعلانات داخل التطبيق، إدارة موبايل كاملة،
  فيديو/E2EE/مجموعات، مزاد لوحات (تنظيمي)، زمن قيادة (مفتاح/كلفة)،
  مناطق السعودية 13 مقابل 5، Sentry DSN، `TRUSTED_PROXY_HOPS`، فهرس بحث
  مخصص (Atlas أولًا عند عتبة ~100k إعلان)، رفع وسائط مباشر presigned
  (يتعارض مع الكتابة المزدوجة الحالية — قرار تصميم/كلفة)، حد أدنى
  لإصدار التطبيق، حدود تسويق مقابل حصص FCM، عرض 40 فكرة ابتكار.

### ٢ج. حي/staging فقط
نشر إنتاج بدليل التشغيل + أسرار بيئة + نسخ احتياطي/تدريب استعادة +
ترحيلات dry-run←apply؛ قياس staging معزول (rps/نسخة الحقيقي بدل افتراض
60، قتل قائد/عامل، سقوط Redis تحت حمل) قبل أي رقم سعة؛ Maestro على
محاكي CI/جهاز + مكالمة جهازين/TURN + دفع VAPID/EAS حقيقي + تثبيت
`expo-camera`/`expo-store-review` وبناء أصلي؛ E2E ضد staging حقيقي؛
إعادة فهرسة بحث على قاعدة حية (`reindex_search_blob.py --apply`)؛ دخان
متصفح/جهاز + CWV ميداني + IndexNow حي + خط أساس استشهاد AI + أول دورة
S6 + قياس HIT% حافة وسلوك SWR فعليًا + تطهير CDN للمحذوف المخالف.

### ٢د. شريك/مزوّد
رقم مقنّع (اتصالات + ميزانية + تنظيم لكل سوق؛ 503 صادق حاليًا)، REGA
حقيقي، أوراكل IMEI/VIN، OCR حيازة (`platform_ocr_verified=false` حتى
مزوّد)، بث كاميرا مباشر (بنية مدفوعة)، حماية بوتات حافة إن لم تكفِ خطة
Cloudflare، مفاتيح AI حية لبحث الصورة/نشر الصورة.

### ٢هـ. ملغي بقرار المالك — لا يُبنى ولا يُقترح صامتًا
مدفوعات بكل صورها (Paymob/أي بوابة، شراء كوينز/نقاط، محفظة نقدية/حجز/
escrow)، شركاء ضمان/فحص، شحن/توصيل/استلام أموال. النموذج: مباشر فقط،
نشر مجاني غير محدود + تجديد 24 ساعة، كوينز كسب فقط تُصرف على التمييز.
الاسم/الدومين ليسا ملغيين بل مؤجلين (٢ب).

---

## ٣. ادعاءات وثائق بالية (لا تُنقل كما هي)
- الجرد النهائي: «workflow محلي غير ملتزم، المالك يرفعه» — **على main
  الآن** بيد المالك ومطابق للمحلي. «183 مدخلًا/210 ملفات + تجميع PRs
  مقترح» — الشجرة الآن 215 مدخلًا/410 ملفات منفكة، و#86–#90 دُمجت منذ
  كتابته دون أن تُفرّغ الشجرة (قسم ١). «لا بند بناء محلي مفتوح» —
  ينقضه قسم ٢أ. أرقامه (دخان 756/756، wiring 77) محلية قبل #90 ولا
  تصف main (قائمته 87).
- قائمة المالك §٧: خانات مفتوحة (واجهات ميجا، بث لشخص، بانر عربون،
  فجوات REAUDIT) أُغلقت في §٨–١٣ وPhase C وبقيت غير معلّمة — بالية.
  §١ «Maestro فلوهات كل الشاشات» معلّمة منجزة ونصها يقول لم تُشغَّل.
- تدقيق الرسائل: لقطة قبل الميجا؛ أغلب 🔨/❌ فيه أُغلق لاحقًا (واجهات،
  حظر موصّل، بلا-رسوم مفروض، بانر سلامة، محاكاة كوينز
  `tools/coins_balance_sim.py` ملتزمة على الفرع غائبة عن main).
  الباقي الصحيح منه: HTML بوت 4 لغات، `vercel.json`، فرز pytest.
- Phase C «متبقٍ ليس بناءً محليًا» صحيح في نطاقه، لكنه لا يغطي طبقات
  Retry §٤ ولا حدود الوسائط — لا يُعمَّم.
- TODO/FIXME في الكود: صفر فعلي (موضعان: regex حارس SEO وسلسلة حارس
  التوصيل) — القائمة الحقيقية هي قائمة السماح + الوثائق أعلاه.
- قائمة السماح المحلية 77: SEO/وكيل 27، legacy/متقاعد 15،
  callback/cron 13، ops/debug 9، بلا عميل بعد 4، أخرى 9 — أغلبها
  أسطح مشروعة لا فجوات؛ القابل للتقاعد في ٢أ-١ فقط.

## ٤. توصية: جولة واحدة، مجموعات ملفات منفصلة
خمسة بنود متوازية بلا ملف مشترك، كلها باختبارات، ولا واحد ينتظر مالكًا/حيًا:
1. **تقاعد legacy + تقليص قائمة السماح** (٢أ-١): `server.py` أقسام
   المسارات + `wiring_allowlist.json` + اختبارات دخان/مسارات.
2. **تنظيف أفاتار/شعار/سيرة + توسيع مسح يتامى** (٢أ-٢):
   `media_storage.py` + `test_media_storage_dual.py` (خطافات server.py
   صغيرة — تُنسَّق مع ١ كي لا يتصادم الملف، أو تُؤجل خطافاتها لدمج ١).
3. **ميزانية retries عميل** (٢أ-٤): `frontend/src/lib/api.js` +
   `mobile/src/api.js` + اختبارات — منفصل كليًا.
4. **أولوية/عدالة طابور** (٢أ-٥): `scale_worker.py` +
   `scale_foundation.py` + اختباراتهما — منفصل كليًا.
5. **cursor + عدّ تقريبي بحث/وظائف** (٢أ-٧): `search_engine.py` +
   `job_applications.py` + اختبارات — منفصل كليًا.
قبل أي رفع: فرز الشجرة الحالية (235 ملفًا) في PRs طبقيًا بلا آثار e2e
وبلا ملفات مدن، وإعادة دخان/حراس على main بعد كل دمج، وفرز pytest
(٢أ-١٤) على الشجرة النظيفة الناتجة. المدموج بعدها يبقى غير حي حتى
قسمي ٢ب/٢ج.

## ملحق أ — وثائق غائبة عن main (32)
`CHAT-CALLS-UPGRADE`، `E2E-PLAYWRIGHT-MAESTRO`،
`EDGE-CACHE-REDIS-COUNTERS`، `FOUR-PHASES-FINDINGS`،
`KYC-VERIFIED-BADGE-LEGAL`، `LOAD-4000-10000`، `LOAD-BEYOND50-2026-12-12`،
`LOAD-LADDER`، `LOAD-LADDER-RETRY`، `LOAD-VERIFY-2026-12-12`،
`MAESTRO-E2E-RESEARCH`، `MEDIA-STORAGE-R2-CLOUDINARY`،
`MESSAGE-AUDIT-2026-12-12`، `NOVEL-FEATURES-3`،
`OWNER-CHECKLIST-2026-12-12`، `OWNER-MEGA-CLOSURE-2026-12-12`،
`PAGE-SPEED-RESPONSIVE`، `PHASE-C-COMPETITOR-INNOVATIONS-SEARCH`،
`PHASE1-FEATURE-AUDIT-CLOSURE`، `PHASE2-SCALE-CLOSURE`،
`PHASE3-E2E-PARITY-CLOSURE`، `PHASED-PLAN-FINAL-INVENTORY`،
`REAUDIT-TASK-A-2026-12-12`، `SAFETY-FRAUD-NOTIFICATIONS-TASK-B`،
`SCALE-DEEP-STUDY-2026-12-12`، `SCALE-STUDY-RETRY`، `SCALING-100K`،
`SCALING-10K-100K-FOUNDATION`، `STRONG-SEARCH`،
`VERIFY-INNOVATIONS-CATEGORIES`، `VERIFY-NOTIFICATIONS`،
`WEB-MOBILE-PARITY` (كلها `-AR.md` عدا `STRONG-SEARCH.md`، في `docs/`).

## ملحق ب — منهج إعادة الإنتاج
`git status --porcelain` (215) ← فكّ المجلدات (410 ملفات) ← هاش blob
محلي مقابل `git ls-tree -r origin/main` ومقابل قاعدة الدمج `7beacfa`:
مطابق 7، غائب 287 (منها 168 أثرًا)، متباعد 96، محلي فقط 20،
محلي=قاعدة 0. سجل main: #85–#90 مدموجة + `302efde` workflow المالك.
