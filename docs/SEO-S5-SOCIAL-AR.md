# SEO S5-B — روابط عميقة + عروض اجتماعية + UTM — 2026-12-10

## الروابط العميقة (App Links / Universal Links)

ملفات التحقق تُولَّد من البيئة فقط (`backend/seo_s5.py`) وتبقى
**404 حتى تُضبط قيم حقيقية** — لا قيم وهمية أبدًا:

| المنصة | Endpoint | Env المطلوب | المصدر |
|---|---|---|---|
| Android | `/.well-known/assetlinks.json` | `ANDROID_APP_LINK_SHA256_CERT_FINGERPRINTS` (+ اختياري `ANDROID_APP_LINK_PACKAGE`، افتراضي `com.harajplus.app`) | Play Console → App integrity → بصمة SHA-256 لشهادة التوقيع |
| iOS | `/.well-known/apple-app-site-association` | `IOS_UNIVERSAL_LINK_APP_IDS` بصيغة `TEAMID.bundle.id` أو `APPLE_TEAM_ID` (+ اختياري `IOS_BUNDLE_ID`) | Apple Developer → Membership (Team ID) |

قيم placeholder (`REPLACE_WITH_*` إلخ) تُرفض بالتحقق وتبقى 404.
حالة الضبط والخريطة: `GET /api/seo/deep-links` (أسماء env الناقصة
فقط، بلا قيم).

**النطاق النهائي محظور عند المالك (S0):** ملفات التحقق لا تعمل إلا
على النطاق الإنتاجي النهائي عبر HTTPS، و`associatedDomains`/
intentFilters في `mobile/app.json` تشير حاليًا إلى نطاقات قديمة/
منتهية — تُحدَّث مع حسم الاسم/النطاق قبل أي تقديم للمتاجر.

### خريطة المسارات ويب ↔ تطبيق

المصدر الواحد: `DEEP_LINK_ROUTES` في `backend/seo_s5.py`، وتعكسها
مكونات AASA و`parseDeepLink` في `mobile/src/deepLink.js` وإعداد
`linking` في `mobile/App.js` (أسماء CityCategory/CitySearch أُلغيت
في دمج الرحلات 2026-12-31):

| ويب | شاشة التطبيق |
|---|---|
| `/listing/:id` | ListingDetail |
| `/category/:categoryKey` | CategoryListings |
| `/city/:slug/:categoryKey` | CategoryListings (قائمة الفئة، slug محفوظ) |
| `/city/:slug` | Search (بحث مُصفّى بالمدينة) |
| `/seller/:sellerId` | SellerProfile |
| `/company/:employerId` | Company |
| `/deals`، `/auctions`، `/reels` | Deals / Auctions / ReelsTab |
| `/compare` | ويب فقط حاليًا (يفتح بالمتصفح) |

## بطاقة المشاركة (OG) — تدقيق وإصلاح

`audit_og_tags()` في `backend/seo_s5.py` يفحص أي مستند مشاركة:
الوسوم الإلزامية OG/Twitter، روابط مطلقة، `og:image:alt`، وغياب
meta keywords. إصلاحات مطبقة على `/api/og/listing/{id}`:

- صور الإعلان النسبية (`/uploads/...`) كانت تكسر المعاينة في
  واتساب/تيليغرام — تُطبَّع الآن لرابط مطلق، و`data:`/`blob:` لا
  تصل البطاقة أبدًا (ترجع لبطاقة الموقع).
- أُضيف `og:image:alt` و`twitter:image:alt`.
- أُضيف `product:price:amount/currency` للسعر البيعي الحقيقي فقط
  (لا وظائف/مزادات/عند الطلب/منتهي — نفس بوابة الصدق).

## قالب منشور العرض (مشاركة يدوية/إدارية)

`GET /api/admin/seo/deal-post/{listing_id}?channel=whatsapp&lang=ar`
(إدارة فقط) يولّد من بيانات إعلان نشط عام: نص جاهز للصق + رابط
UTM + روابط مشاركة (واتساب/تيليغرام/X/فيسبوك) + صورة الإعلان.
الهاشتاغات من فئة/مدينة الإعلان نفسه + علامتنا فقط — لا منافسين.
السعر يظهر فقط إن كان سعر بيع حقيقيًا نشطًا.

**لا نشر تلقائي:** لا حسابات اجتماعية ولا توكنات عندنا؛ النشر
يدوي بيد الإدارة/البائع. النشر التلقائي محظور عند المالك حتى
تُفتح حسابات المنصات وتُسلَّم التوكنات عبر القنوات الآمنة، وعندها
يُبنى ناشر منفصل بموافقة صريحة لكل قناة.

## اتفاقية UTM

المصدر الواحد: `backend/seo_s5.py` ويعكسه
`frontend/src/lib/shareLinks.js`. أي قيمة خارج القوائم خطأ صريح:

- `utm_source`: `whatsapp|telegram|x|facebook|instagram|snapchat|tiktok|copy|admin`
- `utm_medium`: `social|share|referral|qr`
- `utm_campaign`: slug قصير للمناسبة (`deal`، `compare`، `launch-2026`…)
- `utm_content`: slug الإعلان/المحتوى عند الحاجة
- كلها أحرف صغيرة وشرطات، بلا مسافات ولا عربي في القيم، ولا تُستخدم
  UTM على روابط داخلية بين صفحات الموقع (تفسد قياس الجلسات).
