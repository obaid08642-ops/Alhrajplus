# تدقيق docs/tests/CI/scripts/dependencies — 2026-12-31

القاعدة: `origin/main` بعد PR #731 (`6d2bfc8b`). فحص محلي فقط:
لا push/PR/merge، لا تعديل `.github/workflows/**` (403 مالك —
الوثيقة البديلة `docs/OWNER-CI-WORKFLOW-PATCH.md`)، لا أسرار في
هذا التقرير، لا مدفوعات، لا حمل على إنتاج، لا تشغيل مسابير حية.

## أُصلح جذريًا (كان مكسورًا على main)

1. **SEO guard ‏57/58 → 58/58**: دمج الرحلات ألغى شاشتي
   `CitySearch`/`CityCategory` وبقي عقد `backend/seo_s5.py`
   والحارس يطلبانهما. العقد الآن `Search`/`CategoryListings`
   (مطابق `mobile/src/deepLink.js` وWorkers)، والحارس يفحص
   التفرع القانوني نفسه لا أسماء ملغاة. حُدّث اختبار backend
   ووثيقة `SEO-S5-SOCIAL-AR.md`.
2. **field-map guard أحمر → أخضر**: جدولان جديدان غير موثقين
   (`listing_price_history` من 0074، `user_interests` من 0077)
   من أصل 183 جدولًا/143 مجموعة. وُثّقا بالأعمدة والنطاق
   والعزل، وصُحح عنوان النطاق إلى 0028–0077 وفُكّ تكرار عنوان
   قسم satellite.
3. **API parity guard أحمر → أخضر** (498 مسار ويب + 324 موبايل،
   مفقود 0/822): الحارس لم يفهم dispatch النسبي
   `p === 'fraud/link-reviews'` بعد قصّ `/api/admin/`. أُضيف
   فهمه مع اختبار يثبت أن literal غير المسار لا يُوصّل مسارًا.
4. **اختبار جذر يتيم `tests/groupb.test.mjs` ‏2/4 → 4/4**:
   تقادم عن إلزام `userId` في مفتاح طابور الشات؛ حُدّث وأُضيف
   إثبات fail-closed بلا مستخدم.
5. **`tools/test_s28_guards.mjs` ‏2/4 → 4/4**: توقعات ما قبل نقل
   PostHog إلى `posthog-loader.js` وقبل الحارس المشترك S33A؛
   الآن يفحص الملفات الحالية ويشمل `k6-mixed-operations.js`.
6. **`workers/scale-paid/tests` ‏7/8 → 8/8**: اختبار كان يطلب
   بقاء مفتاح الهرب `ALLOW_NON_STAGING` الملغي بقانون S33A؛
   الآن يثبت غيابه ووجود الحارس المشترك.
7. **انجراف chunks الترجمة 5/5 ملفات**: ترتيب مفاتيح فقط
   (4630/4630 مدخلًا لكل لغة، صفر محتوى مختلف)؛ أُعيد توليدها
   و`--check` أخضر (23150 مدخلًا).
8. **جرد backend-truth منجرف + عدّ كاذب**: المولّد كان يعدّ كل
   الملفات والمجلدات على أنها Markdown (المجموع لا يساوي
   أجزاءه). الآن 411 = docs ‏213 + جذر 82 + audit_artifacts ‏68
   + test_reports ‏0 + أخرى 48، و`--check` أخضر.
9. **مسابير حية باسم اختبار وافتراضي إنتاج**:
   `scripts/test_live_*.py` كانت تُصنف «اختبار وحدة» وتضرب
   `api.shaary.net` افتراضيًا عند أي اكتشاف/تشغيل عرضي؛
   ومسابير `staging_*` الأربعة افتراضيها إنتاج رغم اسمها.
   الآن القاعدة صريحة إلزامية في 6/6، والاستيراد/التشغيل بلا
   وسيط يخرج 2 دون شبكة، والتصنيف في الجرد «مسبار حي».
10. **5 سكربتات i18n ميتة بمسارات `/app`**: مسارات نسبية للريبو
    + وسم deprecated + بوابة `--i-understand-destructive`؛
    `translate_strings.py` يستورد `emergentintegrations` كسولًا
    (غير مثبت في أي requirements).
11. **README سطر واحد** («Here are your Instructions») → خريطة
    ريبو وأوامر تحقق وقوانين وحقيقة CI.
12. **وثيقة باتش CI للمالك** كانت بلا وظيفة حراس — سبب كسر
    البنود 1–8 بصمت؛ أُضيفت وظيفة `guards` بكل الحراس الساكنة
    واختباراتها وgroupb/s28/cwv/seo-edge/scale-paid وعقود
    الموبايل، وحارسا الكلمات في بيئة backend.

## فُحص وسليم (بالمقامات)

- حراس ساكنة خضراء: a11y ‏0، ASO ‏6 لغات، design tokens/
  consistency ‏0، i18n coverage ‏3191 ويب/2184 موبايل/4630×5،
  llms، migration numbers (التالي 0078)، old-brand، secrets
  ‏2401 ملفًا/0، seo quotas (حصص unverified معلنة)، speed
  budget (bundle متخطى بلا build — معلن)، thin-landing
  (تحذير 1)، touch targets ‏0، wiring ‏628 راوت/610 نداءات/
  0 مكسور/66 allowlisted، route-map ‏611/611، route-table
  index ‏630 راوتًا/178 جدولًا/0 يتيم، i18n guard.
- اختبارات: frontend ‏123/123 suite و993/993 وESLint نظيف وبناء إنتاجي ناجح
  (entry JS gzip ‏187.2KB، speed budget ‏--require-build أخضر)؛
  Workers suite كاملة لم تكتمل هنا: 1085 ناجحًا/0 فاشل قبل
  مهلة 900 ثانية تحت تنافس CPU مشترك (192/251 ملفًا أُلغي
  بالمهلة، لا بفشل) — لا ادعاء خضار كامل لها من هذا الفحص،
  والمستهدف منها seo/u096 ‏15/15؛ mobile contracts
  ‏58/58 (بوابة مالك e2e حمراء متوقعة ومُبلّغة)؛ seo-edge
  ‏18/18؛ cwv ‏4/4؛ hooks-order ‏189 ملفًا/0؛ Maestro static ‏147+147 ضيف/19 موثّق/0 فشل
  (static فقط، لا جهاز)؛ e2e Playwright ‏5/5 syntax فقط.
- اعتماديات: frontend ‏34 وmobile ‏58 وworkers ‏3 وe2e ‏1؛
  lockfiles موجودة في 4/4 حزم؛ لا اعتماد بلا مرجع نصي في
  mobile/workers، و8 في frontend كلها أدوات بناء/lint معروفة.

## موثّق ولم يُصلح (قرار/بيئة مالك)

- **CI**: workflowان فقط في `.github/workflows/` ‏(i18n-guard +
  e2e-mobile المبوّب بمتغير مالك)؛ لا بوابة اختبارات/حراس على
  PR حتى يطبق المالك الباتش. هذا جذر كل كسر صامت أعلاه.
- **`workers/yarn.lock` ناقص**: مدخلان فقط (typescript +
  workers-types) و`wrangler@4.177.0` في package.json بلا قفل؛
  `yarn --frozen-lockfile` سيفشل/يُحدّث. يلزم إعادة توليد قفل
  بشبكة ومراجعة diff — لم يُزوّر يدويًا هنا.
- **أرشيف تاريخي ضخم**: 82 ملفًا في الجذر + 81 في
  `audit_artifacts/` + 41 في `test_reports/` + 213 وثيقة في
  `docs/`؛ كثيرها ادعاءات إغلاق قديمة. لم يُحذف شيء أعمى؛
  القاعدة المعلنة في README والجرد: أرشيف بتاريخه لا حالة.
  الحذف/الأرشفة قرار مالك (U-105).
- **ازدواج بيانات**: 3 نسخ متطابقة 6.8MB من `EG.txt`
  (`data/` + `backend/data/` ×2، md5 واحد) — U-117 قائم،
  الحذف قرار مالك بعد إثبات عدم اعتماد خارجي.
- **`scripts/arabic_strings.json`** مصدر وسيط قديم فيه نصوص
  محفظة/Stripe تاريخية؛ لا يُقرأ في runtime، وبقي لأنه مدخل
  السكربتات الموقوفة أعلاه. حذفه معها قرار مالك.
- **`/compare`**: عقد backend يقول ويب-فقط بينما الموبايل
  عنده شاشة Compare وWorkers AASA يدّعي المسار؛ تناقض دلالي
  (مقارنة منافسين ويب مقابل مقارنة إعلانات تطبيق) يحتاج قرار
  منتج، لم يُغيّر هنا.
- حراس تحتاج بيئة/مدخلات مالك ولم تُشغّل كحكم: deploy-env
  (أسرار إنتاج)، crawler-logs وindexing-times (سجلات مالك)،
  coverage (يشغّل suite كاملة)، load tools (staging فقط).

## حدود هذا الفحص

- backend pytest ‏(256 ملف اختبار) وحراس الكلمات وWorkers
  typecheck لم تُشغّل: اعتمادياتها غير منصّبة في هذه
  البيئة (pytest/RapidFuzz/typescript) ولا شبكة
  تنصيب معتمدة هنا؛ لا ادعاء خضار لها. عقد seo_s5 فُحص يدويًا
  باستيراد الوحدة النقية.
- لا جهاز/محاكي، لا نشر، لا حي:
  المدمج ≠ الأخضر ≠ الحي ≠ المثبت على جهاز.
