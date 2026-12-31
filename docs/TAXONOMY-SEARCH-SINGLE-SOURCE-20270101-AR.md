# مصدر واحد للفئات/الماركات/الموديلات بين النشر والبحث — 2027-01-01

القاعدة: commit `36fd1fda` (شجرة PR #733، هجرة `0080_taxonomy_options`).
الفرع: `slice/taxonomy-search-unify-20270101` (محلي فقط، بلا push/PR/merge).

## المسار المتتبع كاملًا

`taxonomy_options` (261 مجموعة / 20148 خيارًا: 19911 عالمية `*` + 237
تجاوز دولة) ← API:

- `GET /api/meta/catalog/{name}` (+ `?brand=&model=`) من
  `groupc-routes.ts:catalogFromDb` — DB أولًا، والكتالوج المضمّن
  fallback صريح (`source: 'fallback'`) قبل تطبيق 0080.
- `GET /api/meta/categories` يغني `options_detail` لحقول
  select/multi/year/manual من نفس الجداول (`loadDbOptionMap`،
  2223–2266 صفًا للدولة الواحدة < حد 8000).

← النشر (ويب `TaxonomyFields` / موبايل `TaxonomyFieldsMobile`):
الماركة ← الموديل ← trim (سيارات/مزادات) أو اللون (جوالات)، و«أخرى»
صراحة مع نص يدوي في `<field>_other`.
← الحفظ: `listings.attrs_json` (+ عمود `listings.condition`).
← البحث/التصفح: `GET /api/listings` بفلاتر `cf[field]=value` و
`cf[field][min|max]` على `attrs_json`، وfacets (فئات/مدن/حالة/سعر)،
وFTS يشمل قيم attrs عبر `json_tree` (هجرة 0059).

## الانفصالات التي وُجدت وأُصلحت من الجذر

1. **الحفظ يقبل أي صورة ويخزنها كما هي**: التحقق كان يقبل المفتاح أو
   أي label محلي أو label عربي قديم (`optionAccepted`) ويخزن الصورة
   الواصلة، بينما فلتر `cf[...]` يطابق النص المخزن حرفيًا. إعلان
   محفوظ بـ«تويوتا»/«أوتوماتيك»/«256GB»/«Other» غير مرئي لفلتر
   `Toyota`/`automatic`/`256gb`/`other`.
   الإصلاح: `canonicalizeAttrsAgainstSchema` (listings.mjs) يعمل في
   `validateCategoryAttrs` قبل التحقق/التخزين على كل مسارات الكتابة
   (إنشاء/تعديل/نشر مسودة): يحوّل label/قديم/اختلاف حالة الأحرف إلى
   `value_key` من `taxonomy_options` نفسها (بحث مستهدف بالقيم
   المُدخلة فقط، معزول بالدولة: `country_code IN (?, '*')` وتجاوز
   `is_active=0` للدولة يفوز ولا يُحوَّل إليه)، مع fallback لخيارات
   الـschema وجدول legacy aliases قبل 0080. القيمة اليدوية المجهولة
   تبقى كما هي (خارج قوائم الاختيار، قابلة للبحث بقيمتها الدقيقة).
   أرقام كنصوص ← أرقام، boolean كنص/نعم/لا ← boolean، `Other` ← `other`.
2. **فلتر `cf` لا يقرأ الصور القديمة**: التعليق في مكوّنات الفلاتر
   يعد بـdual-read لكن SQL كان `CAST(json_extract AS TEXT) IN (...)`
   حرفيًا فقط. الإصلاح: توسيع كل قيمة مطلوبة بـ
   `customFieldMatchValues` (نفس قانون مطابقة البحث المحفوظ) +
   مكافئات boolean (`true`/`1`) و«أخرى»، ومطابقة غير حساسة لحالة
   الأحرف، وعلى المفاتيح المكافئة القديمة (`make`/`car_brand` ←
   `brand`، `car_model` ← `model`...).
3. **حقول multi لا تطابق أبدًا**: `features`/`amenities`/`skills`...
   تُخزن مصفوفة JSON، والمقارنة الحرفية تقارن نص المصفوفة كاملًا.
   الإصلاح: عضوية عبر `json_each` بجانب المطابقة القياسية.
4. **فلتر trim يعرض الماركات**: حقل trim كتالوجه `cars` بلا cascade
   في الفلاتر، فكان يعرض قائمة الماركات كخيارات trim (ويب+موبايل).
   كذلك موديل المزادات (الفئة `auctions` لم تكن cascade) ولون
   الجوالات (نص حر بدل قائمة ألوان الموديل من `phones.color`).
   الإصلاح: cascade ماركة←موديل←trim ولون في فلاتر الويب والموبايل
   من نفس كتالوجات النشر، مع تعطيل trim قبل اختيار الموديل ومسح
   القيم التابعة عند تغيير الأب.
5. **فلاتر boolean ميتة**: لا `options_detail` لها (غير مزروعة في
   0080)، فكانت قائمة فارغة معطلة. الإصلاح: خيارا نعم/لا كما في
   النشر، والقيم `true/false` تطابق boolean المخزن (بند 2).
6. **عمود `condition` منفصل عن النشر**: العملاء يرسلون
   `attrs.condition` فقط، فيبقى عمود `listings.condition` فارغًا،
   وفلتر `?condition=` وfacet الحالة يقرآن العمود فلا يطابقان أي
   إعلان منشور. الإصلاح: اشتقاق العمود من قيمة taxonomy نفسها عند
   الحفظ (`deriveListingCondition`: ‏new/new_sealed/new_with_tags ←
   ‏new، وبقية قيم الحالة ← used، refurbished كما هي) + قراءة
   مزدوجة في الفلتر والـfacet للصفوف القديمة
   (`CONDITION_BUCKET_EXPR`).
7. **`Other` مقابل `other`**: صفوف variants وكتالوج fallback تحمل
   `Other` بينما النشر يخزن `other`. طُويت في فلاتر الويب/الموبايل
   وفي canonicalization الخادم.

## ما كان سليمًا أصلًا (تحقق، بلا تغيير)

- قوائم الفلاتر ليست ثابتة في الكود: تُبنى من `/api/meta/categories`
  (نفس تعريف حقول النشر، `filterable`) + `/api/meta/catalog/*` من DB.
- عزل الدول في taxonomy: صفوف `*` + تجاوزات الدولة فقط، والدولة
  تفوز؛ مثال حي في الاختبار: EG تستبعد `apple_stc_pay` وSA تستبعد
  `vodafone_cash` في `auctions.payment_method` دون تسرب متبادل.
- «أخرى» لا تلوث الفلاتر: النص اليدوي في `<field>_other` ولا يدخل
  `taxonomy_options`؛ الإعلان يُوجد بـ`cf[brand]=other` ولا يظهر
  تحت ماركة حقيقية، والماركة اليدوية لا تظهر في قائمة الكتالوج.
- facets الحالية: فئات/مدن/حالة/سعر فقط (لا facets ماركة/موديل)؛
  أعدادها تعيد نفس predicate التصفح المعزول بالدولة.
- سنة السيارة: قائمة DB (`cars.year`) في النشر، وفلترها مدى رقمي
  `cf[year][min|max]`؛ التخزين الآن رقمي دائمًا.

## الاختبارات (مقامات صريحة)

- جديد: `workers/test/taxonomy-search-unify-20270101.test.mjs` —
  **6/6**: نشر حقيقي (POST ثم اعتماد مشرف، لأن auto-approve
  fail-closed بلا مزوّد AI في الاختبار) ثم فلترة بالموديل لسيارات
  (Toyota Camry XLE + features/boolean/year/transmission) وجوالات
  (iPhone 17 Pro Max + storage/color/condition + condition facet)
  وإلكترونيات (Dell XPS 15 + ram)، صور قديمة مخزنة (عربي +
  `make`/`car_model`)، «أخرى» اليدوية، كتالوجات DB وتجاوزات الدول،
  وعزل SA/EG لنفس الموديل. قاعدة SQLite حقيقية + كل الهجرات.
- ذات صلة: browse-trust-filters + post-fields-catalog +
  matrix-taxonomy-risk + matrix-legacy-value-alias = **22/22**؛
  s17-listing-lifecycle + listings + groupc + country-isolation =
  **57/57**؛ listings-malformed + listings-total-exact + search-rank
  + s14-arabic-search + seller-store-search-facets + discovery =
  **40/40**.
- لم يُشغَّل: suite العمال الكاملة (253 ملف اختبار)، وtypecheck
  (`tsc` غير مثبت — لا `node_modules` في الشجرة)، واختبارات
  واجهات الويب/الموبايل (لا dependencies مثبتة؛ تعديلات JSX رُوجعت
  يدويًا فقط). لا إثبات جهاز/حي: هذا عمل محلي على فرع غير مدموج،
  وهجرة 0080 نفسها لم تُطبق على إنتاج بعد (قرار/دمج المالك).

## حدود صريحة متبقية

- canonicalization يطابق `value_key`/`label_ar`/`label_en` من DB +
  labels الـschema + legacy aliases؛ label بلغة أخرى (ur/hi/bn/fr)
  من `labels_json` لا يُطابَق عند الحفظ (النشر يرسل المفتاح أصلًا،
  فهذا يخص عملاء API يرسلون label مترجمًا فقط).
- توسيع `cf` محدود binds: شكل flood (قيم كثيرة × مفاتيح مكافئة)
  يرجع للمطابقة الدقيقة فقط بدل كسر حد D1 ‏(100 معامل).
- لا facets ماركة/موديل/trim (غير موجودة أصلًا)؛ إضافتها قرار منتج.
- bulk import (`groupc-routes`) لا يمر بـ`validateCategoryAttrs`؛
  صفوفه القديمة تغطيها قراءة الفلتر المزدوجة، لكن canonicalization
  عند الكتابة لا يشمله.
