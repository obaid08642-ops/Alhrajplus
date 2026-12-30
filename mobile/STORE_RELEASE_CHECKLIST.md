# S26 — قائمة إصدار الموبايل والمتاجر (حالة صادقة)

بوابة الفحص: `node mobile/scripts/check-release-config.cjs`
(عند التقديم الفعلي: `--strict-release` يجعل كل BLOCKED فشلًا).

## 1) قرار bundleId — مالك، قبل أول نشر

الحالي في كل مكان: `com.harajplus.app`
(`app.json` iOS/Android، `store-metadata.json`، AASA في
`workers/wrangler.toml` بصيغة `6AT2W85DBC.com.harajplus.app`).

- الاسم التجاري صار «شاري/Shaary» بينما المعرّف يحمل الاسم القديم.
- قبل أول رفع لأي متجر: تغييره مجاني (تحديث الأماكن الثلاثة +
  App ID في Apple + اسم الحزمة في Play + AASA/assetlinks).
- بعد أول نشر: المعرّف ثابت عمليًا؛ تغييره = تطبيق جديد بلا
  مستخدمين ولا تقييمات، وروابط عميقة تنكسر.
- **القرار للمالك وحده**؛ الكود جاهز لأي اختيار بشرط توحيده قبل
  البناء الأول، وحارس الإصدار يفشل عند أي اختلاف بين الأماكن.

## 2) ما يحتاجه المالك/المنصة بالضبط (BLOCKED حتى يتم)

| البند | الخطوة | أثر غيابه |
|---|---|---|
| EAS projectId | `eas init` بحساب Expo المالك، ثم `EXPO_PUBLIC_EAS_PROJECT_ID` أو كتابة UUID الحقيقي | Push لا يُسجَّل (تخطٍّ صريح لا انهيار)، OTA معطلة |
| FCM (Android) | مشروع Firebase + `google-services.json` عبر EAS credentials + مفتاح إرسال للخادم | لا Push أندرويد مقفول |
| APNs (iOS) | مفتاح APNs في حساب Apple وربطه بـEAS | لا Push آيفون |
| VoIP PushKit | شهادة/مفتاح VoIP + وحدة أصلية تسجّل `__SHAARY_VOIP_PUSH__` | رنين مقتول iOS يعتمد Push عالي الأولوية فقط |
| FCM data/full-screen | وحدة أصلية + بيانات اعتماد خادم FCM | رنين مقتول Android بالطريقة نفسها |
| بصمة Play SHA-256 | من Play Console بعد أول رفع، تُزرع في `ANDROID_APP_LINK_SHA256_CERT_FINGERPRINTS` | assetlinks يخدم `[]` وروابط Android لا تُتحقق |
| حسابات متاجر | Apple Developer + Play Console + حساب مراجعة ببيانات دخول حقيقية تُسلَّم للمراجعين فقط | لا تقديم |
| OTA | تثبيت `expo-updates` + projectId + `EXPO_PUBLIC_OTA_ENABLED=1` + قنوات EAS | التحديث عبر المتجر فقط |
| Crash | مشروع Sentry (أو بديل) + DSN وقت البناء + SDK يسجّل `__SHAARY_CRASH_CAPTURE__` | الأخطاء تُعدّ محليًا ولا تُرسل |
| بيئة staging موبايل | نطاق API staging حقيقي لملف preview | preview يشير لإنتاج `api.shaary.net` — لا اختبار مدمر عليه |

## 3) أذونات Android — تبرير مراجعة Play

| الإذن | التبرير |
|---|---|
| ACCESS_COARSE/FINE_LOCATION | إعلانات قريبة ودبوس موقع الإعلان |
| CAMERA | صور الإعلانات ومسح QR إيصال الصفقة |
| RECORD_AUDIO | مكالمات صوتية ورسائل صوتية |
| USE_BIOMETRIC | فتح اختياري بالبصمة |
| VIBRATE / POST_NOTIFICATIONS | تنبيهات رسائل ومكالمات وردود |
| MANAGE_OWN_CALLS | واجهة مكالمة واردة ConnectionService |
| USE_FULL_SCREEN_INTENT | رنين على شاشة مقفلة — إعلان Play خاص بمكالمات VoIP |
| FOREGROUND_SERVICE (+PHONE_CALL/MICROPHONE) | مكالمة جارية والتطبيق في الخلفية — إعلان نوع خدمة |

لا أذونات تخزين/جهات اتصال/SMS. iOS: نصوص استخدام عربية/إنجليزية
للموقع والكاميرا والصور والميكروفون وFace ID، وخلفية
`audio/voip/remote-notification` للمكالمات والإشعارات.

## 4) خصوصية: Privacy Manifest وData Safety وملصق Apple

`app.json > ios.privacyManifests`: لا تتبع، وأنواع مجمعة معلنة:
بريد، هاتف، معرّف مستخدم، معرّف جهاز (توكن Push)، موقع تقريبي،
صور/فيديو، محتوى مستخدم آخر (إعلانات/رسائل)، بيانات أعطال،
تفاعل منتج (تحليلات بموافقة) — كلها مرتبطة بالحساب حيث ينطبق
وغير مستخدمة للتتبع. تعبئة Play Data Safety وApple Privacy
Labels يجب أن تطابق هذا الجدول حرفيًا عند التقديم، وتُراجع كل
إصدار. رابط الخصوصية: `https://www.shaary.net/privacy` (يُتحقق
حيًا قبل التقديم).

## 5) روابط تطبيق

- AASA: يخدمه Workers من `IOS_UNIVERSAL_LINK_APP_IDS`
  (Team ID + bundleId الحقيقيان) — يحتاج تحققًا حيًا على النطاق.
- assetlinks: يخدم `[]` بصدق حتى تُزرع بصمة Play الحقيقية؛
  لا بصمة مخترعة في أي مكان.
- مخطط `shaary://` أساسي و`harajplus://` alias للروابط القديمة.

## 6) تقديم المتجر

- النصوص: `STORE_LISTING_AR.md` + `store-metadata.json`.
- اللقطات والأصول: خطة الالتقاط في ملف النصوص؛ الأيقونة وFeature
  Graphic من هوية S23 النهائية لا المؤقتة.
- حساب مراجعة: حساب حقيقي بصلاحيات مستخدم عادي + إعلان تجريبي
  موسوم، وملاحظات مراجعة تشرح: مجاني بالكامل، لا دفع داخل
  التطبيق، التعامل مباشر خارج المنصة، المكالمات تحتاج حسابين.
- تصنيف عمري: سوق إعلانات بمحتوى مستخدمين وتواصل — يُجاب عنه
  بصدق في استبياني Play/App Store (محتوى غير مقيد من المستخدمين،
  تواصل بين مستخدمين) دون تخفيض مصطنع.
- `eas.json submit` بلا معرّفات مالك في الريبو: تُ supplied عبر
  EAS credentials تفاعليًا؛ الإصدار يبدأ `draft`/internal دائمًا.

## 7) إثبات جهاز قبل أي إغلاق (S26/S27)

جهازا Android وiOS حقيقيان: إذن Push بعد التمهيد، إشعار مقفول
ينقر فيفتح الهدف، رنين مكالمة مقتول، رابط عميق https يفتح
التطبيق، OTA فعلي بعد تفعيله، وCrash تجريبي يصل لوحة المتابعة.
لا يُدعى أيٌّ منها من كود أو محاكي.
