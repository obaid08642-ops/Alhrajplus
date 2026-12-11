# SEO S1 — شريحة D: سرعة التحميل (قياس + حارس ميزانية)

> التاريخ: 2026-12-10 · الفرع: `muse/seo-s1` · الأساس: `7beacfa` (origin/main وقت القياس)
> النطاق: قياس موثّق + حارس انحدار (ratchet) فقط. هذه الشريحة لا تعدّل
> `frontend/**` ولا `backend/**` — إصلاحات الواجهة/الخادم تملكها شرائح متوازية،
> وأي رقم هنا لقطة وقت القياس قد يتحسّن بعد دمجها.

## طرق القياس (Methods)

- **الحزمة**: بناء CRA إنتاجي محلي
  (`CI=false GENERATE_SOURCEMAP=false npx craco build`، نفس إعدادات
  `vercel.json` عدا غياب متغيرات بيئة الإنتاج) ثم
  `python3 tools/bundle_report.py --json`. أحجام gzip محسوبة بـ
  `gzip.compress(level=9)` على الملفات المبنية — تقريب لحجم النقل،
  وليست قياس شبكة فعليًا (brotli على CDN سيكون أصغر عادة).
- **الصور/الخطوط/الرأس**: تحليل ثابت (static analysis) على
  `frontend/src` و`frontend/public/index.html` بواسطة
  `tools/check_speed_budget.py --json` نفسه، حتى يكون الرقم المنشور
  هو الرقم الذي يحرسه الحارس.
- **الكاش**: قراءة الكود فقط (`vercel.json`، `firebase.json`،
  `backend/server.py`) — لم تُقَس ترويسات حية من نطاق منشور.

## الأرقام المقاسة (قبل)

### الحزمة (Bundle)

| المؤشر | gzip | خام |
|---|---|---|
| حزمة الدخول JS ‏(`main.cc626015.js`) | **184.8 KB** | 643.7 KB |
| حزمة الدخول CSS ‏(`main.b1aca9af.css`) | **16.6 KB** | — |
| إجمالي JS ‏(36 chunk) | **1073.8 KB** | — |
| إجمالي CSS ‏(5 chunks) | 37.0 KB | — |
| عدد الـchunks الكلي | 41 | — |
| أكبر chunk ‏(`107.*`، عارض model-viewer/3D، كسول) | 283.5 KB | 1070.6 KB |

- أرقام CRA نفسها بعد gzip: ‏main ‏189.59 kB وCSS ‏17.02 kB
  (مستوى ضغط/وحدة مختلفان عن `bundle_report.py`؛ المعتمد للحارس
  هو رقم `bundle_report.py` حتى تتطابق إعادة القياس).
- حزم الترجمة الخمس الكسولة (bn/hi/ur/fr/en) هي الـchunks
  ‏73/942/529/382/109: ‏70.0+69.0+66.9+62.8+58.6 = **327.3 KB
  gzip مجموعًا**، تُحمَّل واحدة فقط حسب لغة المستخدم، وتتضمن
  المفاتيح العربية نفسها (تكرار بنيوي يضخّم كل حزمة).
- أول رسم (first paint) يدفع عمليًا: entry JS ‏184.8 + entry CSS
  ‏16.6 = ~201 KB gzip + خطوط + `/config.js` + سكربت emergent،
  قبل أي chunk كسول أو صورة LCP.

- مسارات كسولة (lazy routes) في `App.js`: 33 (`React.lazy`).
- أكبر مدخلات المصدر: `auto_translations.json` ‏782.4 KB (لا يُستورد
  في كود التطبيق — اختبار فقط؛ النسخ المقسّمة هي المستعملة)، ثم
  حزم ترجمة كسولة لكل لغة: bn ‏249.0 / hi ‏243.9 / ur ‏197.2 /
  fr ‏168.5 / en ‏153.1 KB (مصدر، قبل التصغير والضغط) تُحمَّل
  عند الطلب عبر `import()` في `I18nContext.js` — العربية (الافتراضية)
  لا تدفع ثمنها. أكبر ملف مصدر كودي: `PostListing.js` ‏158.3 KB
  (صفحة كسولة، خارج حزمة الدخول).

### الصور (`<img>` في `frontend/src`)

| المؤشر | العدد |
|---|---|
| إجمالي وسوم `<img>` | 36 |
| `loading="lazy"` | 27 (75.0%) |
| `loading="eager"` | 3 |
| `fetchPriority` | 4 |
| `srcSet` | 9 |
| `width`+`height` معًا | 30 (83.3%) |
| `decoding` | 36 (100%) |

- غير الكسولة (9) أغلبها مبرَّرة: شعار LCP في الرئيسية/شاشة البداية
  (`fetchPriority="high"`)، صورة الإعلان الرئيسية وغطاء المتجر
  (`srcSet` ‏480–1280)، أفاتار/شعار فوق الطيّة، وعارض الصور
  (`eager` مقصود). لا يُطلب رفع نسبة lazy إلى 100% — ذلك يضرّ LCP.
- صور Cloudinary تمرّ عبر `lib/imageOptimizer.js`
  (`f_auto,q_auto,dpr_auto` + عرض + LQIP)؛ الصور غير Cloudinary
  تُترك كما هي.
- ملاحظة منهجية: عدّاد `tools/bundle_report.py` وعدّاد الحارس
  الجديد متفقان على 27/36 في الشجرة الحالية (الحارس يعدّ أيضًا
  صيغة `loading={"lazy"}` التي لا يلتقطها عدّاد التقرير).
- أصول `public/` الثقيلة: `logo-haraj.png` ‏832 KB (يظهر في
  الرئيسية وشاشة البداية والشريط العلوي — مرشّح أول للضغط/WebP
  في شريحة واجهة)، و`og-image.png`/`favicon-512.png`/
  `apple-touch-icon.png` ‏192 KB لكلٍّ منها.

### الخطوط والموارد الحاجبة للعرض (Head)

- 4 عائلات Google Fonts في `index.html` بعد تقليص شريحة الواجهة
  المتوازية (كانت 15 وزنًا): Alexandria ‏600/700/800،
  Tajawal ‏400/500/700/800، Outfit ‏600/700/800، Inter ‏400/600/700
  = 13 وزنًا، بـ`display=swap`.
- الاستعمال: `tailwind.config.js` يربط `font-arabic` بـ
  Alexandria/Tajawal (1045 استعمالًا لـ`font-arabic*`) و`font-latin`
  بـ Outfit/Inter (94 استعمالًا). مكدّس خط الجسم في CSS نظامي +
  Tajawal، فلا تُنزَّل أوزان/عائلات لا تظهر فعليًا في الصفحة
  (المتصفح ينزّل المستعمل فقط) — لكن طلب CSS الخطوط نفسه حاجب.
- موارد حاجبة للعرض في `<head>`: كانت 3، وبعد إعادة مراجعة S1
  أصبحت **2** = ورقة أنماط الخطوط (1) + سكربت
  `assets.emergent.sh/scripts/emergent-main.js` المتزامن (طرف ثالث).
  `/config.js` أصبح `defer` (آمن إثباتيًا: قارئه الوحيد
  `lib/api.js` داخل حزمة CRA المؤجلة، والسكربتات المؤجلة تُنفَّذ
  بترتيب المستند فيسبق config الحزمة). تأجيل سكربت Emergent
  **قرار مالك** متبقٍّ: سلوكه غير موثّق في الريبو (قد يعتمد على
  التنفيذ المتزامن/document.write) فلا يُغيَّر دون تحقق حي.
  سكربتات GA/GSC/Bing مضمّنة مشروطة وتحقن `async`؛ PostHog في
  الجسم ويحقن `async`. حزمة CRA تُحقن بـ`defer` افتراضيًا.
- `preconnect`: ‏`fonts.googleapis.com`، `fonts.gstatic.com`
  (crossorigin)، `res.cloudinary.com` (crossorigin) +
  `dns-prefetch` لـ Cloudinary. لا preconnect لأصل الـAPI
  (يُحدَّد وقت التشغيل من `config.js`) ولا لـ PostHog/GA.

### ترويسات الكاش (في الكود)

| السطح | القاعدة |
|---|---|
| Vercel `/static/(.*)` | `public, max-age=31536000, immutable` |
| Vercel ملفات بامتداد (js/css/خطوط/صور) | نفس immutable سنة — يشمل أصولًا غير مهشّمة مثل `logo-haraj.png` (خطر: تغيير الشعار بنفس الاسم لن يصل لمن كاشه) |
| Firebase js/css/خطوط | immutable سنة؛ صور 7 أيام؛ `index.html` ‏`no-cache, no-store` |
| Backend sitemap (`_SITEMAP_HEADERS`) | `public, max-age=3600` |
| Backend `llms.txt` | `public, max-age=900` |
| Backend `robots.txt` | `public, max-age=3600` (أُصلحت في إعادة مراجعة S1؛ كانت بلا ترويسة) |
| Backend API عام (قوائم/تصنيفات/مدن…) | `public, s-maxage=120, stale-while-revalidate=300` في 7 مواضع |
| `_headers` | غير موجود (لا حاجة مع Vercel/Firebase) |

### Service Worker (`frontend/public/sw.js`)

إشعارات Push فقط: `install/activate/push/notificationclick`،
**بلا معالج `fetch` وبلا أي تخزين مؤقت** — لا app-shell ولا
offline ولا runtime caching. يُسجَّل عند `load` من `src/index.js`.
أي استراتيجية كاش مستقبلية يجب أن تحذر كاش HTML/API القديم؛
الحالة الحالية آمنة لكنها لا تسرّع الزيارات المتكررة.

## حارس الميزانية (Ratchet)

`tools/check_speed_budget.py` — فشل مسمّى لكل قاعدة، `--json`
للآلات، و`--require-build` لجعله بوابة CI بعد خطوة البناء
(بدون بناء تُتخطّى فحوص الحزمة وتُعلَن SKIPPED، ولا تفشل بصمت).

| الفحص | الميزانية | مبررها |
|---|---|---|
| `entry_js_gzip_over_budget` | 205 KB | المقاس + 10% هامش |
| `entry_css_gzip_over_budget` | 20 KB | المقاس + 15% هامش |
| `total_js_gzip_over_budget` | 1283 KB | أُعيد تأسيسها 2026-12-11 (انظر أدناه) |
| `img_lazy_below_floor` | ≥ 70% | المقاس 75.0% − 5 نقاط |
| `img_dimensions_below_floor` | ≥ 78% | المقاس 83.3% − ~5 نقاط |
| `font_families_over_budget` | ≤ 4 | المقاس، بلا هامش |
| `font_weights_over_budget` | ≤ 13 | بعد تقليص S1، بلا هامش |
| `render_blocking_over_budget` | ≤ 1 | بعد إزالة سكريبت Emergent المتزامن (batch4)، بلا هامش |
| `preconnect_missing` | 3 أصول مطلوبة | الخطوط + Cloudinary |
| `cache_header_missing` | 6 قواعد مطلوبة | الجدول أعلاه (عدا فجوة robots) |

القاعدة: شدّد الميزانية في نفس PR الذي يحسّن الرقم؛ لا ترفعها
لاستيعاب انحدار دون تسجيل السبب هنا.

إعادة تأسيس 2026-12-11 (competitor-gap batch2 slice B): قبل الشريحة
كان المقاس 1184.4 KB مقابل سقف 1185 (هامش 0.6 KB فقط بعد شرائح
سابقة). الشريحة تضيف 4 مكونات واجهة (حالة معلنة/أرقام صفقة/تقييم
سوق/زمن رد البائع) و63 مفتاح ترجمة ×5 لغات إلزامية؛ بعد تقليص
حقيقي (إعادة استخدام تسميات taxonomy من الخادم بدل جدول تسميات
محلي + 51 مفتاحاً، حذف MarketPriceNote) صار المقاس 1198.4 KB
(+14.0). رُفع السقف إلى 1210 (المقاس + ~1%) بدل حذف ميزات أو
ترجمات؛ الدخول (entry) لم يتجاوز سقفه (180.6/205). اختبارات:
`python3 tools/test_check_speed_budget.py` (fixtures مؤقتة،
كل فشل مسمّى مُختبَر بحالة مكسورة عمدًا).

إعادة تأسيس 2026-12-11 (competitor-gap batch3 slice B): الشريحة
تضيف صفحتين lazy (لوحة البائع/بلاغاتي) ولوحة استئنافات أدمن
ومكونات جودة/رفض/تأكيد توفر مشتركة و115 مفتاح ترجمة ×5 لغات
إلزامية؛ المقاس 1232.7 KB (كان 1198.4 قبلها، +34.3) وكل
الإضافة في chunks كسولة/لغة لا تُحمَّل في الدخول (entry
180.9/205). رُفع السقف إلى 1245 (المقاس + ~1%) بدل حذف
ميزات أو ترجمات.

إعادة تأسيس 2026-12-11 (competitor-gap batch4 slice B): الشريحة
تضيف واجهة ثقة كاملة (إفصاح عيوب/معرّفات مقنّعة/فحص مخاطر/
مواعيد معاينة/أدلة أسعار) في chunks كسولة و102 مفتاح ترجمة ×5
لغات إلزامية؛ المقاس 1269.8 KB (كان 1232.7 قبلها، +37.1)
والدخول (entry) شبه ثابت 181.0/205. رُفع السقف إلى 1283
(المقاس + ~1%). في المقابل أُزيل سكريبت Emergent الخارجي
المتزامن من `<head>` فصار render-blocking = 1 وشُدّد سقفه
من 2 إلى 1 في نفس الشريحة.

## إعادة القياس بعد أي تغيير (After)

```bash
cd frontend && CI=false GENERATE_SOURCEMAP=false yarn build && cd ..
python3 tools/bundle_report.py
python3 tools/check_speed_budget.py --require-build
python3 tools/check_speed_budget.py --json   # الأرقام الخام
python3 tools/test_check_speed_budget.py
```

قارن: entry JS/CSS gzip، إجمالي JS gzip، عدد الـchunks،
ونسب الصور — وسجّل «قبل/بعد» في وصف الـPR.

## غير مُتحقَّق منه بصدق (Unverified)

- **لا قياس ميداني**: لا LCP/INP/CLS حقيقي (CrUX/field CWV) ولا
  Lighthouse على نطاق حي — يحتاج نطاق S0 المنشور وحركة فعلية.
  كل الأرقام هنا مختبر/محلي (lab/local).
- البناء المحلي بلا متغيرات بيئة إنتاج (GA/GSC/PostHog قد تختلف)
  وعلى شجرة فيها تعديلات شرائح متوازية غير مدمجة بعد؛ أعد القياس
  على `main` بعد الدمج قبل اعتماد سقف أضيق.
- ترويسات الكاش مقروءة من الكود، غير مؤكدة من استجابة حية
  (CDN/بروكسي قد يضيف أو يغيّر).
- أحجام الخطوط المنزّلة فعليًا وعدد طلبات الشبكة في صفحة حقيقية
  غير مقاسة (تحتاج متصفحًا وصفحة منشورة).
