# أخطاء/أمان/اعتماديات متبقية — 2026-12-31

فرع محلي `slice/post726-security-defects-20261231` من `9c38c3b9`
(غير مدموج). لا مدفوعات/محفظة، عزل الدول كما هو، لا إضعاف حارس.

## 4) عيوب defect-hunt الثلاثة — مُصلحة باختبار فاشل أولًا (5/5)

`workers/test/defect-hunt-recovery-20261231.test.mjs` (فشل 5/5 قبل، نجاح 5/5 بعد):

1. **حدث إحالة qualified عالق بعد انهيار**: `qualifyReferrals` كان يفحص
   `pending` فقط. أضيف `reconcileReferralCrashLeftovers` قبل الفحص:
   - `pending` مع قيد ledger موجود → يقلب `qualified` بختم زمن القيد
     نفسه، حتى لو حُظر المدعو لاحقًا (وإلا لم يره الـclawback أبدًا).
   - `qualified` بلا قيد → يُقيد مرة واحدة بنفس مفتاح
     `referral:{id}:referrer` وبسقوف العملات/العمر، بشرط بقاء المُحيل
     نشطًا في نفس الدولة؛ سقف العدد الشهري لا يُعاد (حُسب عند التأهيل).
2. **جلسة مكالمة منتهية يمكن الرد عليها**: تحديث `respondCall` صار
   محروسًا بالحالة (`WHERE id=? AND state=?`)؛ انتقال نهائي يهبط بين
   التحميل والتحديث يفوز ويُرجع 409 `call_state_conflict`. وإدخال
   إشارة المكالمة محروس بوجود حالة `ringing/accepted`.
3. **مفتاح رسالة لا يقارن الوسائط**: مقارنة dedupe صارت كاملة —
   `media_id` + `reply_to_id` + `forwarded_from_id` + payload قانوني
   (بدون مفاتيح الخادم `reply_quote/forwarded_from_name`). إعادة
   استخدام `client_msg_id` بإحداثيات موقع مختلفة = 409
   `client_msg_id_conflict`، والإعادة المطابقة dedupe كما هي.

## 3) empty catch ذات أثر مستخدم — صُنّفت وأُصلح المؤثر فقط

العدّ بنفس النمط قبل/بعد: **1066 → 1040** (أُصلح 26 موقعًا).
المُصلح (فشل صامت كان المستخدم يظن معه النجاح أو تنحرف الحالة):
- ويب (12): نسخ رابط المتجر كان يعلن «نُسخ» قبل نجاح الحافظة
  (SellerS20Panels)، نسخ مسودة وكيل الشراء، مشاركة/نسخ المقارنة
  والمتجر والإعلان والريلز (مع إبقاء إلغاء المستخدم AbortError صامتًا)،
  أزرار مزامنة/إعادة/حذف OfflineBanner، حفظ قائمة اللقاء الآمن.
- موبايل (14): تبديلات خصوصية المحادثة الأربعة، إلغاء تنبيه السعر،
  متابعة/إلغاء تصنيف وبائع وموقع وتشغيل بحث محفوظ وعرض المزيد
  (MoreScreens)، حذف سجل البحث (صار الحذف المحلي بعد نجاح الخادم فقط).
الباقي 1040 مصنّف غير مؤثر: تنظيف/إغلاق موارد (tracks, pc, markers,
listeners)، تخزين محلي best-effort، قياس/حضور/إيصالات/مشاهدات
fire-and-forget، تحسين اختياري، خروج يمسح محليًا على أي حال،
وإلغاء مشاركة من المستخدم. لم يُلمس.

## 5) شاشات يتيمة — جرد كامل وقرار لكل واحدة

- ويب: 83 مسارًا، 43 ملف صفحة. اليتيم الوحيد `/__design-preview`:
  **إبقاء مقصود** — مقفل بـ`REACT_APP_DESIGN_PREVIEW=1` واختبار
  frontendHardening يحرسه. `/flights` و`/wallet` و`/seller-tools`
  تحويلات روابط قديمة مقصودة (لا مدفوعات: wallet→coins).
  `/trust-transparency` و`/delete-account` مداخل روابط عميقة/بريد.
- موبايل: 62 شاشة مسجلة، 32 ملف شاشة، لا صادرات شاشات غير مستخدمة.
  `CarReport` كان بلا مدخل داخل التطبيق (deep link فقط
  `car-report/:carId`): **وُصّل** بزر «عرض تقرير تاريخ السيارة
  الكامل» في MyCars يظهر فقط عند تفعيل مشاركة التقرير ووجود token
  (التقرير يتطلب token دائمًا؛ التفعيل لا يحدث كأثر جانبي).
  `VerifyEmail`/`ResetPassword` مداخل بريد/روابط عميقة مقصودة.
  `MapScreen.native/web` متغيرات منصة Metro لا يتامى.

## 2) CSP unsafe-inline — قُلّص بقياس، والعائق المتبقي دقيق

قبل: `script-src 'unsafe-inline'` و`style-src 'unsafe-inline'` منفّذة
في `frontend/public/_headers` (Pages) + Report-Only في vercel.json.
- نُقلت 4 سكربتات ثابتة inline إلى ملفات خارجية بنفس التوقيت
  المتزامن: `boot.js` (حارس الخطأ + بوابة موافقة التحليلات مدمجين: سكربت
  متزامن واحد في head ضمن ميزانية السرعة)،
  `posthog-loader.js`، و`voice-call.js`+`voice-call.css`
  (voice-call.html صار صفر inline script/style).
- المتبقي inline في index.html: 3 محمّلات GA/GSC/Bing تحمل قيم
  `%REACT_APP_*%` وقت البناء، فلا يمكن تثبيت hash في ملف ثابت.
  الحل: `frontend/scripts/csp-inline-hashes.mjs` (postbuild) يحسب
  sha256 لأجساد السكربتات inline في ناتج البناء ويستبدل
  `'unsafe-inline'` بها في `build/_headers`، ويفشل البناء إن لم يجد
  الشكل المتوقع. مُتحقق بمحاكاة بناء: 3 hashes، صفر unsafe-inline
  في script-src.
- العائق المتبقي: `style-src 'unsafe-inline'` — قياس: 163 موضع
  `style={{}}` في React + عناصر `<style>` تُحقن وقت التشغيل
  (sonner/maplibre/model-viewer) لا تُهشّم ولا تُنونس من header ثابت،
  وفصل `style-src-elem` يكسر تلك المكتبات. وCSP في vercel.json
  Report-Only ثابت لا يقبل hashes بيئية؛ يبقى كما هو موثقًا.
- بوابة: بناء craco إنتاجي كامل نجح محليًا (exit 0، بنسخة
  node_modules السابقة للترقيات) ثم postbuild على الناتج الحقيقي:
  3 hashes مثبّتة وصفر unsafe-inline في script-src، والملفات
  الخارجية موجودة في build. البناء بالإصدارات المرقّاة بوابة بند 1.

## 1) ثغرات OSV transitive — أعداد قبل/بعد مقاسة فعلًا

قياس OSV querybatch على كل name@version في yarn.lock (نفس المحلّل
قبل/بعد، 2026-12-31):
- ويب: **44 حزمة مصابة / 158 تنبيهًا ← 17 / 56** (1450 ← 1455 حزمة).
- موبايل: **39 / 220 ← 10 / 55** (831 ← 834).
- Workers: **0 / 0 ← 0 / 0** — لكن الـlock يحوي حزمتين فقط
  (workers-types + typescript) و`wrangler@4.177.0` غير مقفل أصلًا؛
  تقفيله يحتاج install كاملًا لم ينجح عبر الوكيل (انظر البوابة).

ما رُقّي داخل semver أو بـresolutions مثبتة: body-parser, brace-expansion
(1/2/5), colord, compression, cross-spawn, es-toolkit, fast-uri,
http-proxy-middleware, js-yaml (3/4), launch-editor, node-forge 1.5,
postcss-selector-parser (6/7), proxy-addr, semver (6/7), shell-quote,
source-map-js, svgo 2.8.4, terser, ws (6/7/8), qs 6.16.1 (resolution)،
underscore 1.13.8 (resolution)، zod 4.6.6 (resolution بمسار
@vercel/cli-config)، @xmldom/xmldom (0.8.15/0.9.12),
baseline-browser-mapping, browserslist, glob 13.0.7,
http-cache-semantics, nanoid, tar 7.5.24, ua-parser-js, undici,
postcss 8.5.23 (resolution)، semver بمسار react-native-worklets.
أُكملت أيضًا مداخل ناقصة أصلًا من الـlock (js-tokens, tmpl,
protocol-buffers-schema, d3-*, mime-db, caniuse-lite... إلخ) حتى
صار كل نطاق تبعية موجودًا، وأُقتبست مفاتيح scoped/dotted التي كانت
تجعل `yarn install --frozen-lockfile` يفشل بتحليل الـlock أصلًا
(مُتحقق: @yarnpkg/lockfile ينجح الآن على الثلاثة).

المتبقي كله يلزم major (أو 0.x minor) أو بلا إصلاح، موثق لا مُرقّى:
- ويب: @eslint/plugin-kit→0.3.4، @tootallnate/once→2.0.1،
  css-what→8.1.0، domutils→4.1.0، html-minifier-terser (لا إصلاح؛
  last_affected 8.0.0)، nth-check→2.0.1، postcss 7→8.5.23،
  serialize-javascript→7.1.3، svgo 1→2.8.4، uuid→11.1.1،
  webpack-dev-middleware→7.4.6، webpack-dev-server→5.2.6،
  websocket-driver→0.8.3، zod 3→4.6.6.
- موبايل: css-what→8.1.0، decode-uri-component→0.5.1،
  domutils→4.1.0، glob→15.0.14، image-size→2.0.3،
  minimatch→11.0.8، tar→8.2.1 (33 تنبيهًا متبقيًا وحده)، uuid→11.1.1.
أغلبها أدوات بناء/تطوير (CRA/webpack/eslint) لا كود إنتاج مباشر،
وترقيتها major قرار منفصل ببوابات بناء كاملة.

بوابة الاعتماديات: تنزيل tarballs عبر `yarn install` انقطع مرارًا
عبر الوكيل (TLS aborted) رغم نجاح resolution؛ حُدّث الـlock من
بيانات registry الرسمية (resolved/integrity/dependencies لكل إصدار
مثبت) وتُحقق بتحليل lockfile + إعادة مسح OSV + اكتمال النطاقات.
**لم يُثبت تثبيت/بناء بالإصدارات الجديدة هنا** — بوابة قبل الدمج:
`yarn install --frozen-lockfile` + build ويب + عقود موبايل في بيئة
شبكة سليمة. لا يُدّعى غير ذلك.
