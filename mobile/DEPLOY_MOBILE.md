# 📱 شاري - دليل النشر على Google Play & App Store

> دليل خطوة-بخطوة كامل لنشر التطبيق على متجري Play Store و App Store.
> Backend جاهز ويعمل على: `https://api.shaary.net`

---

## 📋 المتطلبات قبل البدء

| المتطلب | الحالة | كيف تحصل عليه |
|---|---|---|
| حساب Expo (مجاني) | يجب إنشاؤه | https://expo.dev/signup |
| حساب Google Play Developer ($25 مرة واحدة) | عند المالك — يُتحقق قبل التقديم | https://play.google.com/console |
| حساب Apple Developer ($99/سنة) | عند المالك — يُتحقق قبل التقديم | https://developer.apple.com |
| Node.js 22.x على جهازك (`engines` في `package.json`) | — | https://nodejs.org |
| Mac أو Windows أو Linux | — | لـ iOS يفضّل Mac لكن EAS Cloud يعمل من أي نظام |

---

## 🚀 الخطوات (نفّذها بالترتيب)

### الخطوة 1: تثبيت EAS CLI على جهازك المحلي

```bash
npm install -g eas-cli
eas --version    # يجب أن يظهر إصدار 5+
```

### الخطوة 2: تسجيل الدخول إلى Expo

```bash
cd /path/to/your/cloned/repo/mobile
eas login
# أدخل اسم المستخدم وكلمة السر من expo.dev
```

### الخطوة 3: ربط المشروع بـ EAS

```bash
eas init
# سيسألك:
#   - "Use existing project or create new?" → Create new
#   - "Project name" → shaary
#   - يولّد projectId حقيقيًا — يُحفظ عبر EXPO_PUBLIC_EAS_PROJECT_ID
#     أو extra.eas.projectId، ولا يُخترع placeholder في الريبو
```

### الخطوة 4: تثبيت dependencies

```bash
yarn install
```

---

## 🤖 بناء Android (Google Play)

### 4a. بناء AAB للإنتاج

```bash
eas build --platform android --profile production
```

- ⏱️ يستغرق 15-25 دقيقة على EAS Cloud
- 📦 النتيجة: ملف `.aab` (Android App Bundle)
- 📎 رابط التحميل سيظهر في الـ terminal + email

### 4b. الرفع على Google Play Console

1. اذهب إلى https://play.google.com/console
2. **Create app**:
   - App name: `شاري`
   - Default language: Arabic (Saudi Arabia)
   - App or game: App
   - Free or paid: Free
3. **Set up your app** (املأ هذه الأقسام):
   - **App access**: Restricted — التصفح كزائر متاح، لكن النشر
     والمحادثة والمكالمات والمفضلة وإظهار أرقام التواصل تتطلب
     حسابًا. اختر ما يفيد وجود قيود/تسجيل دخول، وسلّم بيانات
     حساب مراجعة حقيقي عبر حقول Play Console فقط (خارج الريبو
     تمامًا — انظر «بيانات دخول المراجعة» أدناه)
   - **Ads**: No — لا إعلانات مدفوعة ولا بنرات طرف ثالث في التطبيق
   - **Content rating**: Complete questionnaire (Marketplace category)
   - **Target audience**: 18+
   - **Privacy policy**: `https://shaary.net/privacy`
4. **Store listing**:
   - Short description (80 char): من `STORE_LISTING_AR.md`/`store-metadata.json`
   - Full description: انسخ من `mobile/STORE_LISTING_AR.md`
   - App icon: 512×512 PNG (موجود في `assets/icon.png`)
   - Feature graphic: 1024×500 PNG
   - Phone screenshots: 2-8 صور (يمكن تجهيزها من تطبيقك)
5. **Production release**:
   - Releases → Production → Create new release
   - Upload `.aab` من EAS
   - Release name: `1.0.0`
   - Release notes (Arabic): `الإصدار الأول من شاري — إعلانات مبوبة وبيع وشراء مباشر قربك`
6. اضغط **Review release** → **Start rollout to production**
7. ⏳ مراجعة Google تستغرق 1-7 أيام (عادةً 2-3)

### 4c. توقيع التطبيق (App Signing)

EAS سيتولى التوقيع تلقائياً. عند أول بناء سيسأل:
```
? Generate a new Android Keystore?  Yes
```
اختر **Yes** — EAS يولّد ويحفظ keystore بأمان.

---

## 🍎 بناء iOS (App Store)

### 5a. إعداد Apple Developer

1. اذهب إلى https://developer.apple.com/account
2. **Certificates, Identifiers & Profiles** → **Identifiers** → +
3. اختر **App IDs** → Continue → App
4. Description: `Shaary`
5. Bundle ID: `com.harajplus.app` (يطابق `app.json`)
6. اختر Capabilities المطلوبة:
   - Push Notifications (عند تجهيز APNs/Push فعليًا)
   - Sign In with Apple (**إلزامي، ليس اختياريًا**: الإعداد فيه
     `usesAppleSignIn: true` وplugin ‏`expo-apple-authentication`
     والدخول الاجتماعي مفعّل؛ بلا هذه القدرة يفشل البناء/التقديم)
7. اضغط Continue → Register

### 5b. إنشاء App في App Store Connect

1. اذهب إلى https://appstoreconnect.apple.com → My Apps → +
2. Platform: iOS
3. Name: `شاري`
4. Primary Language: Arabic
5. Bundle ID: اختر `com.harajplus.app` من القائمة
6. SKU: `shaary-ios-001` (أي معرف فريد)
7. User Access: Full Access

### 5c. بناء IPA

```bash
cd /path/to/your/repo/mobile
eas build --platform ios --profile production
```

EAS سيسألك:
- Apple ID (email)
- Apple ID password (أو app-specific password من https://appleid.apple.com)
- اختر Team من القائمة
- "Generate new distribution certificate?" → **Yes**
- "Generate new provisioning profile?" → **Yes**

⏱️ يستغرق 20-30 دقيقة.

### 5d. رفع IPA إلى App Store Connect

```bash
eas submit --platform ios --latest
```

أو يدوياً: حمّل IPA من EAS، ثم استخدم **Transporter.app** (Mac فقط) للرفع.

### 5e. ملء بيانات App Store

في App Store Connect → التطبيق:
1. **App Information**:
   - Subtitle: `سوق رقمي ذكي - بيع، اشترِ، استأجر`
   - Category: Shopping (Primary), Lifestyle (Secondary)
2. **Pricing and Availability**: Free, جميع الدول العربية
3. **App Privacy**:
   - Data collected: طابق `ios.privacyManifests` في `app.json`
     حرفيًا — Name, Email, Phone, User ID, Device ID, Precise +
     Coarse Location, Audio Data, Photos/Videos, Other User
     Content, Crash Data, Product Interaction؛ لا تتبع
   - Privacy Policy URL: `https://shaary.net/privacy`
4. **App Review Information**:
   - Sign-in required: Yes
   - Demo Account: بيانات دخول حساب مراجعة حقيقي تُدخل هنا في
     App Store Connect فقط — **لا تُكتب في هذا الريبو أبدًا**
     (انظر «بيانات دخول المراجعة» أدناه)
   - Contact: بريد وهاتف المالك كما في حسابه (خارج الريبو)
5. **Version Information**:
   - Description (4000 char Arabic)
   - Keywords: `شاري, سوق, إعلانات, سيارات, عقارات, جوالات`
   - Support URL: `https://shaary.net/contact`
   - Marketing URL: `https://shaary.net`
6. Screenshots: 6.5" iPhone (1284×2778) - 3 to 10 صور

### 5f. Submit for Review

اضغط **Submit for Review** → ⏳ Apple تستغرق 24-48 ساعة عادةً.

---

## 🔐 بيانات دخول المراجعة (خارج الريبو حصرًا)

- حساب مراجعة Apple/Google: يُنشئه المالك، وتُدخل بياناته فقط في
  حقول **App Review Information** في App Store Connect وقسم
  **App access** في Play Console. لا تُكتب في أي ملف في الريبو
  ولا في محادثة ولا في تذكرة.
- كانت نسخة سابقة من هذا الملف تحمل بيانات دخول مراجعة بنص واضح؛
  حُذفت من النسخة الحالية، لكن حذفها لا يمحو تاريخ Git — **على
  المالك تدوير/تغيير كلمة مرور ذلك الحساب فورًا** واعتبار القيمة
  القديمة مكشوفة، ثم إدخال القيمة الجديدة في حقول المتجرين فقط.
- التطبيق مقيّد جزئيًا بتسجيل الدخول (انظر App access أعلاه)،
  فحساب المراجعة يجب أن يصل لكل الوظائف المقيدة فعليًا.

---

## 🔑 معلومات حسّاسة تحتاجها للإعداد

### Google Play Service Account (للنشر التلقائي)

1. https://console.cloud.google.com → اختر مشروعك
2. IAM → Service Accounts → Create
3. Name: `eas-publish-shaary`
4. Role: Service Account User
5. Keys → Add Key → JSON → حمّله
6. احفظ الملف خارج الريبو أو في `mobile/google-play-service-account.json`
   (مستثنى في `.gitignore`) وسلّمه عبر EAS credentials — لا يُرفع أبدًا
7. **مهم**: في Play Console → Setup → API access → Link this service account

### Apple Team ID & App Store Connect App ID

`eas.json` الحالي يحمل `appleTeamId` فقط في ملفي submit؛
`appleId` و`ascAppId` بيانات مالك تُسلَّم عبر EAS credentials/
متغيرات بيئة وقت التقديم ولا تُكتب في الريبو (حارس الإصدار يفشل
إن ظهرت). `appleTeamId` من
https://developer.apple.com/account#MembershipDetailsCard

---

## ⚡ سكربت اختصار للنشر السريع

بعد الإعداد الأول، استخدم هذه الأوامر فقط:

### Android Quick Deploy
```bash
cd mobile
eas build --platform android --profile production --auto-submit
```

### iOS Quick Deploy
```bash
cd mobile
eas build --platform ios --profile production --auto-submit
```

---

## 🐛 مشاكل شائعة وحلولها

| المشكلة | الحل |
|---|---|
| "Project ID not found" | شغّل `eas init` مرة أخرى |
| "Bundle identifier already exists" | غيّر في `app.json` → `ios.bundleIdentifier` |
| "Keystore generation failed" | شغّل `eas credentials` → Android → Generate new |
| "Build queue is full" | انتظر أو ادفع للحصول على priority queue |
| iOS build fails on EAS | تأكد من Apple Developer membership active |

---

## 📊 ما بعد النشر

### تتبع الأرقام
- **Play Console**: Statistics → Installs, Ratings, Crashes
- **App Store Connect**: Analytics → Impressions, Downloads, Sessions
- **Expo**: Dashboard → Builds فقط حاليًا (لا Updates/Crashes حتى تجهز OTA وDSN عند المالك)

### إصدار تحديث جديد

```bash
# عدّل version في app.json (مثلاً 1.0.0 → 1.0.1)
# عدّل ios.buildNumber و android.versionCode
cd mobile
eas build --platform all --profile production --auto-submit
```

**OTA Updates معطّلة حاليًا ولا تعمل**: حزمة `expo-updates` غير
مثبّتة، ولا EAS `projectId` حقيقي بعد، و`app.config.js` يبقي
`updates.enabled: false` حتى تجتمع الثلاثة (projectId حقيقي +
تثبيت `expo-updates` + `EXPO_PUBLIC_OTA_ENABLED=1`). لا تشغّل
`eas update` قبل ذلك؛ التحديث يكون ببناء جديد عبر المتجر.

---

## ✅ Checklist نهائي قبل الإطلاق

- [ ] حساب Expo جاهز (`eas login` يعمل)
- [ ] `app.json` فيه bundleIdentifier و package فريدة
- [ ] الـ icons موجودة في `mobile/assets/` (icon.png, splash.png, adaptive-icon.png)
- [ ] Backend (`https://api.shaary.net`) يعمل
- [ ] خدمات الخلفية الحالية (Cloudflare Workers على
  `api.shaary.net`) ومزوّدو الدخول الاجتماعي مضبوطون عند المالك —
  لا Render ولا Cloudinary/Resend (بنية متقاعدة يرفضها التطبيق)
- [ ] Privacy Policy منشورة على `https://shaary.net/privacy`
- [ ] Terms of Service منشورة على `https://shaary.net/terms`
- [ ] حساب مراجعة جاهز وبياناته مدخلة في حقول المتجرين فقط (خارج الريبو)
- [ ] Screenshots جاهزة (3-10 لكل منصة)

🎉 **بالتوفيق في النشر!**
