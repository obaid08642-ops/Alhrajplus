# فرز جناح pytest الكامل على نسخة نظيفة (2026-12-12)

> تشغيل كامل على نسخة معزولة من الشجرة (`pytest-clean-scratch`،
> بلا node_modules/build) حتى لا تلوّث تعديلات الشجرة المشتركة
> النتيجة: **1808 ناجح، 210 فاشل، 122 خطأ، 39 متخطى** في 184 ثانية
> (187 ملف اختبار). هذا فرز وتصنيف، لا ادعاء أن الجناح أخضر.

## التصنيف

### ١. شبكي بلا خادم — 254 من 332
أجنحة regression قديمة تستهدف backend شغالًا على
`REACT_APP_BACKEND_URL=http://127.0.0.1:8000` (انظر conftest):
`test_haraj_plus` (44)، `test_iteration3/4/5/6/7/8/9/11`،
`test_iter12–21`، `test_new_features` (16). فشلها اتصال مرفوض،
لا حكم على الكود. تشغيلها الصحيح: ضد staging/خادم محلي، أو
تُوسم marker شبكي وتُستبعد من الجناح الافتراضي — قرار بنية
اختبار، لا إصلاح كود. بعض اختبارات iter18/19/21 داخلها ترد
404 من TestClient (مسارات بحث/دفع/OAuth متقاعدة) وهي من
الصنف ٣ أدناه لا الشبكي.

### ٢. عيوب حقيقية وُجدت وأُصلحت في هذه الجولة — 9
- `market_report_html` يستخدم `t["brand"]` بلا تعريف `t`
  (NameError → 500 على صفحات تقارير السوق): عُرّف
  `t = bot_strings("ar")`. أصلح 5 اختبارات
  `test_seo_s5_reports_guides`.
- `_monitoring_last_run_age_seconds` ينهار AttributeError إذا
  غابت مجموعة `monitoring_runs`: حارس fail-open. وتوقيع
  fakes الاختبار حدّث بـ`source=None` بعد فصل cooldown
  اليدوي/الكرون. أصلح `test_cron_monitoring_secret_and_no_store`
  و`test_monitoring_projection_and_run_guard`.
- تأكيدات cache-control بالية: debug/indexnow/push/ice ترد
  `private, no-store` (سياسة middleware مقصودة وأقوى) بينما
  health/mcp ترد `no-store`؛ حُدّثت التأكيدات لكل endpoint
  على قيمته الفعلية. أصلح 3 اختبارات smoke12.
- تحقق بعد الإصلاح: `test_smoke12_public + test_smoke12_admin`
  = 36/36، و`test_seo_s5_reports_guides` ضمن مجموعة 51/51.

### ٣. اختبارات بالية ضد عقود متقاعدة/متغيرة — الأغلبية الباقية
- دوال محذوفة من server: `geo_search/geo_districts/geo_cities/
  _geo_overpass_rows` (smoke13/14/15، 11)، `search_listings`
  (competitor_gap/hide_mute/trust_filters، 3).
- نصوص مصدرية متقاعدة: `BACKEND_ORIGIN onrender`،
  `alhraj.online` في App.js، `_analytics_event("search")`،
  استعلام leaderboard، `fallback_query = ...`،
  `api.post(.../boost)`، حقل `vin` المرفوض الآن 422.
- عقود توسعت: مفاتيح إضافية في feature flags وردود
  duplicate-report، أقسام سيارة بلا `compliance`،
  `vehicleIdentificationNumber` غائب، `seller_type_declared_trader`.
- استدعاء endpoint مباشرة بافتراضيات Depends:
  `admin_reports(response)`، contact-status، ai-suggest (3).
- fakes ناقصة: `_IntegrityListings.find_one`، `_OfferDb.blocks`،
  `_FakeCursor.sort`، `$exists` غير مدعوم في fake،
  `_google_idx_updated`.
العلاج: تحديث الاختبار للعقد الحالي أو حذفه إن تقاعد
السلوك — كلٌّ بقرار صريح، لا بتخفيف التأكيد صامتًا.

### ٤. سلوك يحتاج حكمًا (عيب أم عقد جديد؟) — لا يُحسم بالفرز
- مزادات phase7: bid على إعلان fake يرد 404 بدل قبول/رفض (4).
- `masked_call` يرد 404 بدل 503 الصادق؛ media cleanup يرد
  500 cloudinary بدل 422؛ similar query `200 == 24`.
- hide-mute/competitor-gap: تسرب `l-mine` عند outage؛
  map-search يفقد `soon`؛ localization detail تحديث واحد
  بدل اثنين.
- مواقع: canonical «شرق مدينة نصر» بدل «مدينة نصر»،
  `KeyError: الإسكندرية` في مرجع سلامة الدولة.
- phase3: D13 salary_min مطلوب، D16 صورة مرفوضة.
هذه تُفتح كبنود تحقيق منفصلة بإعادة إنتاج معزولة قبل أي
تعديل كود أو اختبار.

### ٥. تلوث ترتيب/حلقة أحداث — 7+
`test_trust_filters_slice_c` كله `Event loop is closed`
حتى منفردًا كملف (7 فشل/4 نجاح): إنشاء loop في suite
سابق داخل نفس الملف/العملية. يحتاج إصلاح bootstrap
(asyncio.run لكل اختبار أو fixture loop) لا كود منتج.

## الحكم
الجناح الافتراضي القابل للحكم اليوم هو غير الشبكي:
1808 ناجح مقابل 78 فشلًا غير شبكي، أُصلح منها 9، وبقي
69 موزعة على الأصناف ٣–٥. لا يُعلن الجناح أخضر حتى
تُوسم الأجنحة الشبكية وتُحسم الأصناف الباقية بندًا بندًا.
