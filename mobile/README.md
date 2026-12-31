# شاري — تطبيق الجوال (React Native / Expo)

تطبيق شاري لنظامي **iOS و Android**، مبني بـ Expo SDK 54 + React
Native 0.81، ويتصل بنفس واجهة API التي يستخدمها موقع الويب على
`https://api.shaary.net` (لا FastAPI ولا Render — تلك بنية متقاعدة
يرفضها `src/api.js` صراحة).

## الواقع الحالي

- تصفح كزائر، وحساب مطلوب للنشر والمحادثة والمكالمات والمفضلة
  وإظهار أرقام التواصل وبقية إجراءات الحساب.
- إعلانات وبحث وتصنيفات ومدن وخريطة (MapLibre) ومزادات وريلز
  ومقارنة وطلبات شراء وعروض.
- محادثة نصية وصوتية وصور وفيديو وموقع، ومكالمات صوت/فيديو
  WebRTC مع واجهة مكالمة نظام (CallKit/ConnectionService).
- نشر إعلان بصور وفيديو من الكاميرا أو المكتبة، ومسح QR لإيصال
  الصفقة (`expo-camera` للمسح فقط، بلا تسجيل صوت).
- دخول اجتماعي (Google وApple وX وSnapchat وTelegram) بجانب
  البريد/الهاتف؛ Sign in with Apple مفعّل في الإعداد
  (`usesAppleSignIn`) فقدرته في Apple Developer إلزامية لا اختيارية.
- كل الميزات مجانية: لا دفع ولا محفظة ولا اشتراكات داخل التطبيق؛
  العملات مكتسبة بالإحالة فقط وتُصرف على تمييز الإعلانات.

ما ليس جاهزًا بعد (لا يُدّعى عكسه): لا EAS `projectId` حقيقي في
الريبو حتى ينشئه المالك، فتسجيل Push وOTA متوقفان بصراحة؛ حزمة
`expo-updates` غير مثبّتة أصلًا فلا تحديثات OTA. رنين iOS والتطبيق
مقتول يحتاج وحدة PushKit أصلية وبيانات اعتماد VoIP غير موجودة
بعد، لذلك لا `voip` في `UIBackgroundModes` حتى تجهز. حالة الإصدار
والعوائق عند المالك في `STORE_RELEASE_CHECKLIST.md`، وخطوات النشر
في `DEPLOY_MOBILE.md`.

## التشغيل المحلي — Development Client إلزامي

التطبيق يحمل وحدات أصلية (WebRTC وCallKeep وMapLibre وFilament)
لا تعمل في **Expo Go**؛ يلزم Development Client:

```bash
cd mobile
yarn install            # Node 22.x كما في package.json engines
eas build --platform android --profile development   # أو ios
npx expo start --dev-client
```

ثم افتح الـ Development Client المثبّت على الجهاز ووصّله بخادم
Metro. ملف `eas.json` فيه ملفات `development` (عميل تطوير، توزيع
داخلي) و`preview` (APK داخلي) و`production` (AAB). متغيرات البناء
موثقة كلها في `.env.example` — انسخها إلى `.env` محليًا، ولا تضع
أي سر في متغير `EXPO_PUBLIC_*` لأنه يُخبز في الحزمة.

## الإعداد

- `app.json`: الأساس الثابت (المعرّفات، الأذونات، Privacy
  Manifest، نصوص الأذونات العربية، خصائص الـ plugins).
- `app.config.js`: الإعداد الفعّال وقت البناء — يدمج `app.json`
  ويضيف الروابط العميقة والـ plugins الأصلية، ويرفض المعرّفات
  والروابط الوهمية (projectId غير UUID، DSN مشوّه، مضيفات
  placeholder أو backend متقاعد) بدل خبزها في البناء.
- `app.config.deeplinks.js`: `associatedDomains` و`intentFilters`
  لمخططي `shaary://` و`harajplus://` وروابط https.
- `babel.config.js`: `babel-preset-expo` يسجّل
  `react-native-worklets/plugin` بنفسه في SDK 54؛ لا يُكرَّر هنا.

## الفحوص

```bash
node scripts/check-release-config.cjs   # حارس إعداد الإصدار (يفحص الإعداد الفعّال)
yarn test:contracts                     # كل عقود الموبايل
```

## ملاحظات

- الجلسة Bearer token محفوظة عبر SecureStore/AsyncStorage، لا
  Cookies الويب.
- بيانات دخول مراجعة المتاجر لا تُكتب في الريبو أبدًا؛ تُسلَّم
  للمراجعين فقط عبر حقول App Store Connect / Play Console.
