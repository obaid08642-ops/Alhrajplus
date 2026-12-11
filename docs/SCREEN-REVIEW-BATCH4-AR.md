# مراجعة الشاشات شاشة-بشاشة + الاستجابة — الدفعة ٤، شريحة C

التاريخ: 2026-12-11 · الفرع: `muse/seo-s1` · النطاق: كل مسارات الويب وشاشات الموبايل في الكود الحالي (بعد شريحتي A+B).

## المنهج وحدوده (بصراحة)

- **لا متصفح حي ولا جهاز متاح في هذه البيئة** — المراجعة ثابتة (static) على مستوى الكود + البناء، وليست معاينة بصرية. التحقق البصري/على جهاز حقيقي (آيفون بنوتش، أندرويد صغير، تابلت، شاشة كبيرة) **ما يزال مستحقًا قبل الإطلاق** ولا يدّعي هذا المستند إنجازه.
- جُرّدت المسارات من `frontend/src/App.js` (**66 مسارًا**، منها الجديدة: `/safety`، `/hidden-listings`، `/seller-dashboard`، `/my-reports`، `/viewings` + `/viewings/:id`، `/guides` + `/guides/:slug`، `/admin/appeals`) والشاشات من `mobile/App.js` (**53 تسجيل تنقّل**: 49 Stack منها `Main` + 4 تبويبات؛ منها الجديدة: `SellerDashboard`، `MyReports`، `Viewings`، `Guides`). طُوبق الجرد مع `our-feature-inventory.md` (كان 59/49 قبل الشرائح الأخيرة).
- فُحصت كل ملفات الواجهة آليًا (142 ملف ويب + 83 ملف موبايل) بأنماط: عروض ثابتة، `100vw`، هوامش/إزاحات فيزيائية (`ml/mr/left/right`) مقابل منطقية (`start/end`)، ألوان خام خارج التوكنات، جداول بلا تمرير أفقي، شبكات بلا نقاط توقف، أهداف لمس صغيرة، `onClick` على عناصر غير تفاعلية، صور بلا `alt`، روابط `_blank` بلا `rel`، حالات تحميل/خطأ/فراغ، `SafeArea`، `KeyboardAvoidingView`، ومسارات تنقّل ميتة (كل `nav()/to=` مقابل جدول المسارات، وكل `navigate()` موبايل مقابل أسماء الشاشات). ثم قُرئت الشاشات الحرجة يدويًا: الهيكل العام (TopBar/BottomNav/بانرات)، الرئيسية، التصنيف، البحث/الخريطة، تفاصيل الإعلان، النشر، المحادثة، الملف/الإعدادات، المصادقة، الإدارة وألواحها، النوافذ/الأدراج، الريلز، المزادات، المحفظة، لوحة البائع، المعاينات، الأدلة، السلامة.
- فحص أسطح الدفع/الضمان: بحث `escrow|paymob|stripe|checkout|ادفع الآن|دفع آمن|وسيط دفع` في واجهتي الويب والموبايل = **صفر نتائج** — لا بقايا دفع/حجز مبلغ في أي شاشة. المحفظة Coins فقط (نقاط، لا نقد).
- لم يُلمس الباك إند في هذه الشريحة (لا عيب شاشة احتاج إصلاح باك إند).

## العيوب التي وُجدت وأُصلحت

### تجاوب/فيض (ويب)
1. **TopBar يفيض على الهواتف الصغيرة (320px)**: صندوق البحث كان `flex-none w-[clamp(235px,57vw,620px)]` مع شعار+جرس+لغة+ثيم+زر دخول في صف `flex-nowrap` ≈ 430px > 320px فيُقصّ المحتوى. صار `flex-1 min-w-0 max-w-[620px]` فيتقلص البحث بدل قصّ الأزرار.
2. حقول `flex-1` بلا `min-w-0` (بحث صفحة البحث، الطيران) كانت ترفض التقلص دون عرضها الافتراضي — أُضيف `min-w-0`.
3. حوارات بلا سقف ارتفاع/تمرير فتُقصّ على الشاشات القصيرة أو مع لوحة المفاتيح: حوار المزايدة، الإبلاغ، تقديم العرض، منتقي الدولة — أُضيف `max-h-[92dvh] overflow-y-auto` (+ `role=dialog/aria-modal` حيث غاب). عنوان حوار المزايدة الطويل كان يدفع زر الإغلاق — `min-w-0 truncate`.
4. **BottomNav في منطقة مؤشر الرئيسية (iPhone)**: الحاوية كانت `h-[46px]` مع `pb-[safe-area]` والسطح المطلق `h-[46px]` أسفل الشاشة، فلا تُضاف المنطقة الآمنة فعليًا ويجلس الشريط فوق مؤشر الرئيسية. صار ارتفاع الحاوية والسطح `calc(46px + env(safe-area-inset-bottom))` مع حشوة سفلية بنفس القيمة.
5. توكن لون غير صالح `text-[var(--muted)]` (قيمة `--muted` ثلاثية HSL لshadcn وليست لونًا) في 7 مواضع (MyCars + CarFileTrustBlock) فكان النص يرث لون الأب — صار `var(--text-muted)`.
6. شريط ردود فعل المحادثة ورقائق التفاعل `bg-white/border-gray-200/text-gray-600` تلمع في الوضع الداكن — صارت توكنات `--surface/--border/--text-muted`.
7. CSS ميت لإخفاء شارة Emergent حُذف (السكريبت أُزيل في شريحة B).

### RTL/اتجاه (ويب)
8. TopBar وBottomNav وصفحة واجهة البائع كانت `dir="rtl"` ثابتة: في الإنجليزية/الفرنسية يبقى الترويسة والتنقّل السفلي بترتيب عربي ونص البحث محاذيًا لليمين. صارت تتبع `isRTL` من سياق اللغة (الأدلة/تقارير السوق تبقى `dir=rtl lang=ar` عمدًا لأن محتواها عربي تحريري).
9. مفتاح تبديل تفضيلات الإشعارات: مقبض فيزيائي `left-0.5/left-5` لا ينعكس مع الاتجاه — صار منطقيًا `start-0.5/start-[22px]` وكبُر إلى 44×24 مع `role=switch` + `aria-checked` + تسمية.
10. بقايا فيزيائية: `mr-2` في بحث الخريطة → `me-2`، شارة BottomNav `-right-2` → `-end-2`، `text-right` في المزادات والمكالمة الصوتية → `text-end/text-start`.

### تنقّل ميت/أزرار
11. **زر «تواصل مع البائع» اللاصق في تفاصيل الإعلان كان ينقل الضيف إلى `/auth` — مسار غير موجود** (الصحيح `/login`). فحص كل أهداف التنقّل الثابتة والقالبية في الويب والموبايل بعد الإصلاح: صفر أهداف ميتة.
12. زر إغلاق درج الإدارة (جوال) كانت تسميته لقارئ الشاشة «القائمة» — صارت «إغلاق»؛ زر القائمة اكتسب `aria-expanded`.

### إمكانية وصول/لمس (ويب)
13. أهداف لمس صغيرة كُبّرت: لغة/ثيم TopBar ‏32→40px، بحث صوتي/بالصورة (أيقونة 14px بلا حشوة) اكتسبت حشوة وتسميات، مفضلة بطاقة الإعلان 32→40، إغلاق حوار المزايدة ومنتقي الدولة 32/36→40، إغلاق بانر التطبيق 28→36، قائمة الإدارة ~32→40.
14. حذف عنصر من سجل البحث كان `opacity-0 group-hover` — غير مرئي باللمس ولوحة المفاتيح؛ صار مرئيًا جزئيًا على اللمس وكاملًا عند التركيز، مع تسمية «حذف».
15. معرض صور الإعلان وصور المحادثة كانت `onClick` فقط — صارت قابلة للتركيز والتشغيل بـEnter/Space مع تسمية. حقل بحث TopBar وأزرار اللغة اكتسبت `aria-label`، قوائم اللغة/الثيم `aria-haspopup/expanded`، وEscape يغلق الاقتراحات والقوائم. كل التسميات مفاتيح i18n موجودة أصلًا (صفر مفاتيح جديدة، صفر انحراف موبايل).

### موبايل: منطقة آمنة
16. **حشوة علوية مزدوجة**: شاشات لها ترويسة Stack أصلًا (MyCars، Offers، Wallet، SellerProfile) كانت تضيف `insets.top` فوقها فتترك فراغًا بحجم النوتش تحت الترويسة؛ وزر رجوع تفاصيل الإعلان العائم كان منزاحًا بمقدار النوتش فوق المعرض. أُزيلت الإضافة (بقيت حيث لا ترويسة: الرئيسية، المحادثة، البحث، الدخول، الملف الشخصي، النشر).
17. الريلز ملء الشاشة: حشوة علوية/سفلية ثابتة 50/24 لا تراعي Dynamic Island ولا مؤشر الرئيسية — صارت من `useSafeAreaInsets`. سكة الإجراءات وزر الكتم كانا `right` فيزيائيين — صارا `end` منطقيين (تنعكس مع الاتجاه، والحشوة `paddingEnd` القائمة تبقى متسقة).
18. هوامش فيزيائية أخيرة: أيقونة Coins في الملف `marginRight` → `marginEnd`، حقل توثيق الهاتف `marginLeft` → `marginStart`.

### موبايل: لوحة المفاتيح
19. حوارات إدخال وسطية كانت تغطيها لوحة المفاتيح على iOS: العرض المضاد (Offers)، تقييم البائع (SellerProfile)، تنبيه السعر وتقديم العرض (تفاصيل الإعلان) — لُفّت بـ`KeyboardAvoidingView` (نمط الشاشات القائمة نفسه: `behavior=padding` على iOS). شاشتا نسيت/إعادة كلمة المرور اكتسبتا نفس اللف + `keyboardShouldPersistTaps`، وMyCars اكتسبت `keyboardShouldPersistTaps`.

## ما كان سليمًا أصلًا (تحقق، لا تغيير)

- viewport بـ`viewport-fit=cover`، منع فيض أفقي، حشوة منطقة آمنة جانبية، خط إدخال ≥16px على الجوال (منع زوم iOS)، `focus-visible` واضح، `prefers-reduced-motion`، توكنات فاتح/داكن كاملة (حارس التوكنات: 16 زوجًا × ثيمين ويب وموبايل، صفر انحراف).
- شبكات القوائم متجاوبة بانتظام: الرئيسية/التصنيف/البحث `grid-cols-2 sm:3 lg:5`، التصنيفات `4 sm:6 lg:7-8`، لوحة البائع `2 sm:3 lg:4`، حاويات `max-w-3xl/5xl/6xl/7xl` فلا تتمدد على الشاشات الكبيرة/TV. جداول الإدارة والمقارنة داخل `overflow-x-auto`. درج مستخدمي الإدارة `w-full sm:w-[480px] max-w-full`، شريطها الجانبي 288px يناسب 320px.
- شريط CTA اللاصق في تفاصيل الإعلان يحسب `env(safe-area-inset-bottom)` ويختفي معه BottomNav فلا تراكب؛ شريط نشر الإعلان اللاصق `bottom-20` فوق التنقّل؛ المحادثة `100dvh` على الجوال وتخفي التنقّل السفلي؛ الريلز ويب تستخدم `env(safe-area-*)` في كل عناصر التحكم.
- حالات تحميل/خطأ/فراغ حاضرة في كل صفحة بيانات تقريبًا (انظر الجدول؛ الصفحات الثابتة/التحويلية بلا بيانات فلا حالة فراغ لها بطبيعتها). صور `alt` شاملة (37/37)، روابط `_blank` كلها `rel=noopener`، لا عرض ثابت ≥320px بلا سقف، لا `100vw` إلا `sizes` للصور والريلز.
- موبايل: لا عرض ثابت ≥340، تبويبات عائمة وCTA التفاصيل والمحادثة تحسب `insets.bottom`، اتجاه RTL يُفرض قبل أول إطار، `numberOfLines` على العناوين الطويلة في البطاقات/المحادثات.

## مقترحات تصميم أكبر (لم تُنفّذ — قرار مالك)

1. BottomNav يظهر أيضًا على سطح المكتب (شريط سفلي بعرض 576px وسط الشاشة) ولا يوجد تذييل ويب (footer) بروابط الشروط/الخصوصية/السلامة إلا عبر الملف الشخصي — مقترح: تذييل سطح مكتب + إخفاء الشريط السفلي فوق `lg` أو إبقاؤه هوية تطبيقية بوعي.
2. 435 عنصر لمس موبايل مقابل 33 `accessibilityLabel` — أغلبها نصية فمقروءة، لكن جولة تسميات للأيقونية فقط (بحث/إغلاق/مشاركة في الشاشات الثانوية) تستحق شريحة.
3. 25 موضع hex علامة تجارية خارج التوكنات (تحذير الحارس فقط) و478 hex في موبايل أغلبها لوحات/رسوم — توحيد تدريجي على التوكنات.
4. بوابة الاتجاه في موبايل تعرض شاشة بيضاء `#FFFFFF` قبل أول إطار — تومض في الوضع الداكن؛ الأفضل لون خلفية الثيم المحفوظ.
5. حقول بلا `aria-label` صريحة في الويب تعتمد على placeholder/تسمية مجاورة (88 موضعًا بالفحص السطحي، أغلبها إدارية) — جولة ربط `label/htmlFor` منهجية.
6. أهداف لمس ثانوية ما تزال دون 44px في مواضع مزدحمة (رقائق، أزرار تعليق نصية 11px) — مقبولة WCAG AA (24px) لكن دون إرشاد Apple.

## التحقق

- بناء CRA: ناجح. Jest: **14/14 مجموعة، 74/74 اختبارًا**.
- الحراس: تصميم التوكنات صفر انحراف · الأسلاك 419 مسار باك إند/328 نداء/صفر مكسور · i18n guard ناجح · i18n coverage ‏1900 مفتاح · i18n source ‏2676 مفتاحًا صفر مشاكل · i18n موبايل صفر انحراف/تعارض · SEO ‏**58/58** · ميزانية السرعة OK (دخول JS ‏181.1KB gzip، CSS ‏16.6KB، render-blocking ‏1).
- تحليل JSX لكل ملفات الواجهة (325 ملفًا ويب+موبايل): صفر أخطاء.
- صفر مفاتيح i18n جديدة (أُعيد استخدام مفاتيح قائمة) فلا ترجمات ×5 ولا إعادة توليد شرائح لازمة.

## جداول التغطية

أعمدة الحالات من فحص آلي لوجود أنماط تحميل/خطأ/فراغ في ملف المكوّن (— = لا نمط ظاهر، غالبًا صفحة ثابتة/تحويلية أو الحالة في مكوّن ابن). «نقاط توقف» = عدد استعمالات `sm:/md:/lg:/xl:` في الملف دليلًا على التجاوب.

### الويب — 66 مسارًا

| المسار | المكوّن | الملف | نقاط توقف | تحميل | خطأ | فارغ | مراجعة |
|---|---|---|---:|:-:|:-:|:-:|:-:|
| `/login` | LoginPage | `frontend/src/pages/Auth.js` | 4 | ✓ | ✓ | — | ✓ |
| `/register` | RegisterPage | `frontend/src/pages/Auth.js` | 4 | ✓ | ✓ | — | ✓ |
| `/forgot-password` | ForgotPasswordPage | `frontend/src/pages/Auth.js` | 4 | ✓ | ✓ | — | ✓ |
| `/reset-password` | ResetPasswordPage | `frontend/src/pages/Auth.js` | 4 | ✓ | ✓ | — | ✓ |
| `/verify-email` | VerifyEmailPage | `frontend/src/pages/VerifyEmailPage.js` | 1 | ✓ | ✓ | — | ✓ |
| `/download` | DownloadPage | `frontend/src/pages/DownloadPage.js` | 4 | — | — | ✓ | ✓ |
| `/auth/callback` | AuthCallback | `frontend/src/components/AuthCallback.js` | 0 | ✓ | ✓ | — | ✓ |
| `/auth/google/callback` | AuthCallback | `frontend/src/components/AuthCallback.js` | 0 | ✓ | ✓ | — | ✓ |
| `/auth/x/callback` | XAuthCallback | `frontend/src/pages/XAuthCallback.js` | 0 | — | ✓ | — | ✓ |
| `/auth/snapchat/callback` | SnapAuthCallback | `frontend/src/pages/SnapAuthCallback.js` | 0 | — | ✓ | — | ✓ |
| `/` | HomePage | `frontend/src/pages/HomePage.js` | 54 | ✓ | ✓ | ✓ | ✓ |
| `/category/:categoryKey` | CategoryPage | `frontend/src/pages/CategoryPage.js` | 23 | ✓ | ✓ | ✓ | ✓ |
| `/city/:slug/model/:categoryKey/:brand/:model` | IntentLandingPage | `frontend/src/pages/IntentLandingPage.js` | 13 | ✓ | ✓ | ✓ | ✓ |
| `/city/:slug/jobs/:sector` | IntentLandingPage | `frontend/src/pages/IntentLandingPage.js` | 13 | ✓ | ✓ | ✓ | ✓ |
| `/model/:categoryKey/:brand/:model` | IntentLandingPage | `frontend/src/pages/IntentLandingPage.js` | 13 | ✓ | ✓ | ✓ | ✓ |
| `/jobs/:sector` | IntentLandingPage | `frontend/src/pages/IntentLandingPage.js` | 13 | ✓ | ✓ | ✓ | ✓ |
| `/city/:slug/:categoryKey` | IntentLandingPage | `frontend/src/pages/IntentLandingPage.js` | 13 | ✓ | ✓ | ✓ | ✓ |
| `/city/:slug` | IntentLandingPage | `frontend/src/pages/IntentLandingPage.js` | 13 | ✓ | ✓ | ✓ | ✓ |
| `/answer/:kind/:slug/:categoryKey` | AnswerPage | `frontend/src/pages/AnswerPage.js` | 10 | ✓ | ✓ | ✓ | ✓ |
| `/market/city/:slug/:categoryKey` | MarketReportPage | `frontend/src/pages/MarketReportPage.js` | 10 | ✓ | ✓ | ✓ | ✓ |
| `/market/:categoryKey/:brand/:model` | MarketReportPage | `frontend/src/pages/MarketReportPage.js` | 10 | ✓ | ✓ | ✓ | ✓ |
| `/city/:slug/market/:categoryKey/:brand/:model` | MarketReportPage | `frontend/src/pages/MarketReportPage.js` | 10 | ✓ | ✓ | ✓ | ✓ |
| `/guides` | GuidePage | `frontend/src/pages/GuidePage.js` | 21 | ✓ | ✓ | ✓ | ✓ |
| `/guides/:slug` | GuidePage | `frontend/src/pages/GuidePage.js` | 21 | ✓ | ✓ | ✓ | ✓ |
| `/listing/:id` | ListingDetail | `frontend/src/pages/ListingDetail.js` | 21 | ✓ | ✓ | ✓ | ✓ |
| `/seller/:sellerId` | SellerStorefrontPage | `frontend/src/pages/SellerStorefrontPage.js` | 7 | ✓ | ✓ | ✓ | ✓ |
| `/company/:employerId` | CompanyPage | `frontend/src/pages/CompanyPage.js` | 2 | ✓ | — | ✓ | ✓ |
| `/my-applications` | MyApplicationsPage | `frontend/src/pages/MyApplicationsPage.js` | 2 | ✓ | ✓ | ✓ | ✓ |
| `/my-cars` | MyCarsPage | `frontend/src/pages/MyCarsPage.js` | 0 | ✓ | ✓ | ✓ | ✓ |
| `/car-report/:carId` | CarReportPage | `frontend/src/pages/MyCarsPage.js` | 0 | ✓ | ✓ | ✓ | ✓ |
| `/post` | PostListing | `frontend/src/pages/PostListing.js` | 7 | ✓ | ✓ | ✓ | ✓ |
| `/chat` | ChatPage | `frontend/src/pages/ChatPage.js` | 23 | ✓ | ✓ | ✓ | ✓ |
| `/profile` | ProfilePage | `frontend/src/pages/ProfilePage.js` | 17 | ✓ | ✓ | ✓ | ✓ |
| `/favorites` | AccountCollectionPage | `frontend/src/pages/AccountCollectionPage.js` | 8 | ✓ | ✓ | ✓ | ✓ |
| `/watchlist` | AccountCollectionPage | `frontend/src/pages/AccountCollectionPage.js` | 8 | ✓ | ✓ | ✓ | ✓ |
| `/price-alerts` | PriceAlertsPage | `frontend/src/components/account/AccountPanels.js` | 1 | ✓ | ✓ | ✓ | ✓ |
| `/my-listings` | AccountCollectionPage | `frontend/src/pages/AccountCollectionPage.js` | 8 | ✓ | ✓ | ✓ | ✓ |
| `/seller-dashboard` | SellerDashboardPage | `frontend/src/pages/SellerDashboardPage.js` | 5 | ✓ | ✓ | ✓ | ✓ |
| `/my-reports` | MyReportsPage | `frontend/src/pages/MyReportsPage.js` | 2 | ✓ | ✓ | ✓ | ✓ |
| `/viewings` | ViewingsPage | `frontend/src/pages/ViewingsPage.js` | 3 | ✓ | ✓ | ✓ | ✓ |
| `/viewings/:id` | ViewingsPage | `frontend/src/pages/ViewingsPage.js` | 3 | ✓ | ✓ | ✓ | ✓ |
| `/offers` | AccountCollectionPage | `frontend/src/pages/AccountCollectionPage.js` | 8 | ✓ | ✓ | ✓ | ✓ |
| `/following` | AccountCollectionPage | `frontend/src/pages/AccountCollectionPage.js` | 8 | ✓ | ✓ | ✓ | ✓ |
| `/saved-searches` | AccountCollectionPage | `frontend/src/pages/AccountCollectionPage.js` | 8 | ✓ | ✓ | ✓ | ✓ |
| `/hidden-listings` | AccountCollectionPage | `frontend/src/pages/AccountCollectionPage.js` | 8 | ✓ | ✓ | ✓ | ✓ |
| `/buy-requests` | WorkflowPage | `frontend/src/pages/WorkflowPage.js` | 6 | ✓ | ✓ | ✓ | ✓ |
| `/verify-seller` | VerifySellerPage | `frontend/src/pages/VerifySellerPage.js` | 3 | ✓ | ✓ | ✓ | ✓ |
| `/support` | WorkflowPage | `frontend/src/pages/WorkflowPage.js` | 6 | ✓ | ✓ | ✓ | ✓ |
| `/notifications` | NotificationsPage | `frontend/src/pages/NotificationsPage.js` | 1 | ✓ | ✓ | ✓ | ✓ |
| `/search` | SearchPage | `frontend/src/pages/SearchAndMap.js` | 8 | ✓ | ✓ | ✓ | ✓ |
| `/map` | MapPage | `frontend/src/pages/SearchAndMap.js` | 8 | ✓ | ✓ | ✓ | ✓ |
| `/admin` | AdminPage | `frontend/src/pages/AdminPage.js` | 8 | ✓ | — | — | ✓ |
| `/admin/appeals` | AdminPage | `frontend/src/pages/AdminPage.js` | 8 | ✓ | — | — | ✓ |
| `/reels` | ReelsPage | `frontend/src/pages/ReelsPage.js` | 0 | ✓ | ✓ | ✓ | ✓ |
| `/auctions` | AuctionsPage | `frontend/src/pages/AuctionsPage.js` | 14 | ✓ | ✓ | ✓ | ✓ |
| `/flights` | FlightsPage | `frontend/src/pages/FlightsPage.js` | 6 | — | ✓ | ✓ | ✓ |
| `/deals` | DealsPage | `frontend/src/pages/DealsPage.js` | 12 | ✓ | ✓ | ✓ | ✓ |
| `/compare` | ComparePage | `frontend/src/pages/ComparePage.js` | 7 | ✓ | ✓ | — | ✓ |
| `/wallet` | WalletPage | `frontend/src/pages/WalletPage.js` | 3 | ✓ | ✓ | ✓ | ✓ |
| `/settings` | SettingsPage | `frontend/src/pages/StaticPages.js` | 3 | ✓ | ✓ | ✓ | ✓ |
| `/terms` | TermsPage | `frontend/src/pages/StaticPages.js` | 3 | ✓ | ✓ | ✓ | ✓ |
| `/privacy` | PrivacyPage | `frontend/src/pages/StaticPages.js` | 3 | ✓ | ✓ | ✓ | ✓ |
| `/refunds` | RefundsPage | `frontend/src/pages/StaticPages.js` | 3 | ✓ | ✓ | ✓ | ✓ |
| `/about` | AboutPage | `frontend/src/pages/StaticPages.js` | 3 | ✓ | ✓ | ✓ | ✓ |
| `/contact` | ContactPage | `frontend/src/pages/StaticPages.js` | 3 | ✓ | ✓ | ✓ | ✓ |
| `/safety` | SafetyPage | `frontend/src/pages/StaticPages.js` | 3 | ✓ | ✓ | ✓ | ✓ |

### الموبايل — 53 تسجيل تنقّل (49 Stack + 4 تبويبات)

| الشاشة | المكوّن | الملف | تحميل | خطأ | فارغ | لوحة مفاتيح | مراجعة |
|---|---|---|:-:|:-:|:-:|:-:|:-:|
| HomeTab | HomeScreen | `mobile/src/screens/HomeScreen.js` | ✓ | ✓ | ✓ | لا إدخال | ✓ |
| ReelsTab | ReelsScreen | `mobile/src/screens/ReelsScreen.js` | ✓ | ✓ | ✓ | لا إدخال | ✓ |
| ChatTab | ChatScreen | `mobile/src/screens/ChatScreen.js` | ✓ | ✓ | ✓ | ✓ | ✓ |
| ProfileTab | ProfileScreen | `mobile/src/screens/ProfileScreen.js` | ✓ | ✓ | — | لا إدخال | ✓ |
| Main | TabsNavigator | `—` | — | — | — | — | ✓ |
| ListingDetail | ListingDetailScreen | `mobile/src/screens/ListingDetailScreen.js` | — | ✓ | ✓ | ✓ | ✓ |
| Post | PostScreen | `mobile/src/screens/PostScreen.js` | ✓ | ✓ | ✓ | ✓ | ✓ |
| Favorites | FavoritesScreen | `mobile/src/screens/OtherScreens.js` | ✓ | ✓ | ✓ | لا إدخال | ✓ |
| Watchlist | WatchlistScreen | `mobile/src/screens/OtherScreens.js` | ✓ | ✓ | ✓ | لا إدخال | ✓ |
| MyListings | MyListingsScreen | `mobile/src/screens/OtherScreens.js` | ✓ | ✓ | ✓ | لا إدخال | ✓ |
| SellerDashboard | SellerDashboardScreen | `mobile/src/screens/SellerOpsScreens.js` | ✓ | ✓ | ✓ | لا إدخال | ✓ |
| MyReports | MyReportsScreen | `mobile/src/screens/SellerOpsScreens.js` | ✓ | ✓ | ✓ | لا إدخال | ✓ |
| Viewings | ViewingsScreen | `mobile/src/screens/TrustScreens.js` | ✓ | ✓ | ✓ | لا إدخال | ✓ |
| Guides | GuidesScreen | `mobile/src/screens/TrustScreens.js` | ✓ | ✓ | ✓ | لا إدخال | ✓ |
| Chat | ChatScreen | `mobile/src/screens/ChatScreen.js` | ✓ | ✓ | ✓ | ✓ | ✓ |
| Search | SearchScreen | `mobile/src/screens/SearchScreen.js` | ✓ | ✓ | ✓ | جزئي | ✓ |
| Categories | CategoriesScreen | `mobile/src/screens/MoreScreens.js` | ✓ | ✓ | ✓ | جزئي | ✓ |
| CategoryListings | CategoryListingsScreen | `mobile/src/screens/MoreScreens.js` | ✓ | ✓ | ✓ | جزئي | ✓ |
| CityCategory | CategoryListingsScreen | `mobile/src/screens/MoreScreens.js` | ✓ | ✓ | ✓ | جزئي | ✓ |
| CitySearch | SearchScreen | `mobile/src/screens/SearchScreen.js` | ✓ | ✓ | ✓ | جزئي | ✓ |
| Notifications | NotificationsScreen | `mobile/src/screens/MoreScreens.js` | ✓ | ✓ | ✓ | جزئي | ✓ |
| NotifSettings | NotifSettingsScreen | `mobile/src/screens/MoreScreens.js` | ✓ | ✓ | ✓ | جزئي | ✓ |
| SavedSearches | SavedSearchesScreen | `mobile/src/screens/MoreScreens.js` | ✓ | ✓ | ✓ | جزئي | ✓ |
| SavedSearchResults | SavedSearchResultsScreen | `mobile/src/screens/MoreScreens.js` | ✓ | ✓ | ✓ | جزئي | ✓ |
| Following | FollowingScreen | `mobile/src/screens/MoreScreens.js` | ✓ | ✓ | ✓ | جزئي | ✓ |
| Settings | SettingsScreen | `mobile/src/screens/MoreScreens.js` | ✓ | ✓ | ✓ | جزئي | ✓ |
| MfaSecurity | MfaSecurityScreen | `mobile/src/screens/MoreScreens.js` | ✓ | ✓ | ✓ | جزئي | ✓ |
| StaticPage | StaticPageScreen | `mobile/src/screens/MoreScreens.js` | ✓ | ✓ | ✓ | جزئي | ✓ |
| SellerProfile | SellerProfileScreen | `mobile/src/screens/SellerProfile.js` | ✓ | ✓ | ✓ | ✓ | ✓ |
| Offers | OffersScreen | `mobile/src/screens/OffersScreen.js` | ✓ | ✓ | ✓ | ✓ | ✓ |
| PhoneVerification | PhoneVerificationScreen | `mobile/src/screens/PhoneVerificationScreen.js` | ✓ | ✓ | — | جزئي | ✓ |
| Map | MapScreen | `mobile/src/screens/MapScreen.native.js` | ✓ | ✓ | — | جزئي | ✓ |
| Deals | DealsScreen | `mobile/src/screens/OtherScreens.js` | ✓ | ✓ | ✓ | لا إدخال | ✓ |
| Auctions | AuctionsScreen | `mobile/src/screens/AuctionsScreen.js` | ✓ | ✓ | ✓ | ✓ | ✓ |
| Flights | FlightsScreen | `mobile/src/screens/FlightsScreen.js` | — | ✓ | — | جزئي | ✓ |
| Wallet | WalletScreen | `mobile/src/screens/WalletScreen.js` | ✓ | ✓ | ✓ | لا إدخال | ✓ |
| AIAssistant | AIAssistantScreen | `mobile/src/screens/AIAssistantScreen.js` | ✓ | ✓ | ✓ | ✓ | ✓ |
| AdminDashboard | AdminDashboardScreen | `mobile/src/screens/AdminDashboardScreen.js` | ✓ | ✓ | ✓ | لا إدخال | ✓ |
| BuyRequests | BuyRequestsScreen | `mobile/src/screens/WorkflowScreens.js` | ✓ | ✓ | ✓ | ✓ | ✓ |
| Support | SupportTicketsScreen | `mobile/src/screens/WorkflowScreens.js` | ✓ | ✓ | ✓ | ✓ | ✓ |
| SupportTicketDetail | SupportTicketDetailScreen | `mobile/src/screens/JourneyScreens.js` | ✓ | ✓ | ✓ | ✓ | ✓ |
| PriceAlerts | PriceAlertsScreen | `mobile/src/screens/JourneyScreens.js` | ✓ | ✓ | ✓ | ✓ | ✓ |
| Sessions | SessionsScreen | `mobile/src/screens/JourneyScreens.js` | ✓ | ✓ | ✓ | ✓ | ✓ |
| ReferralLeaderboard | ReferralLeaderboardScreen | `mobile/src/screens/JourneyScreens.js` | ✓ | ✓ | ✓ | ✓ | ✓ |
| CallHistory | CallHistoryScreen | `mobile/src/screens/JourneyScreens.js` | ✓ | ✓ | ✓ | ✓ | ✓ |
| StorefrontSettings | StorefrontSettingsScreen | `mobile/src/screens/JourneyScreens.js` | ✓ | ✓ | ✓ | ✓ | ✓ |
| MyApplications | MyApplicationsScreen | `mobile/src/screens/JobsScreens.js` | ✓ | ✓ | ✓ | لا إدخال | ✓ |
| MyCars | MyCarsScreen | `mobile/src/screens/MyCarsScreen.js` | — | ✓ | ✓ | جزئي | ✓ |
| Company | CompanyScreen | `mobile/src/screens/JobsScreens.js` | ✓ | ✓ | ✓ | لا إدخال | ✓ |
| Login | LoginScreen | `mobile/src/screens/AuthScreens.js` | — | ✓ | — | ✓ | ✓ |
| Register | RegisterScreen | `mobile/src/screens/AuthScreens.js` | — | ✓ | — | ✓ | ✓ |
| ForgotPassword | ForgotPasswordScreen | `mobile/src/screens/PasswordReset.js` | — | ✓ | — | ✓ | ✓ |
| ResetPassword | ResetPasswordScreen | `mobile/src/screens/PasswordReset.js` | — | ✓ | — | ✓ | ✓ |
