# Maestro / E2E جوال — بحث متعدد المصادر + تجربة تشغيل + CI — 2026-12-12 (محور B)

## الخلاصة أولاً

- **تصحيح المفهوم:** Maestro لا يحتاج أجهزة المالك. هو يقود **محاكي
  Android (emulator)** و**محاكي iOS (simulator)** على أي جهاز/CI،
  ويقود أيضاً هاتف Android حقيقياً إن وُجد، لكن **لا يقود iPhone
  حقيقياً** (iOS عنده simulator فقط). الفلوهات الـ14 الموجودة في
  `mobile/.maestro/flows/` + subflow الدخول جاهزة وتنتظر محاكياً فقط.
- **أرخص طريق صحيح: GitHub Actions** — `ubuntu-latest` عنده KVM فعلي
  فيُقلع محاكي Android مسرّعاً، و`macos-15` عنده Xcode فيُقلع محاكي
  iOS. كتبتُ `.github/workflows/e2e-mobile.yml` كاملاً (أدناه §5)،
  لكنه **مقفول بمتغير مالك** (`E2E_MOBILE_ENABLED`) فلا يستهلك دقيقة
  واحدة ولا يفشل أحمر قبل أن يفعّله المالك. لا كتابات GitHub مني.
- **على هذه الخلية (VM):** لا `/dev/kvm` ولا `vmx`/`svm` (أُعيد
  الفحص اليوم). الجديد عن الجولة السابقة: جرّبتُ `-accel off` فرفض
  المحاكي بنصّه ودلّ على مفتاح الإجبار `ANDROID_I_WANT_MY_TCG=yes`،
  فأقلع QEMU بمحاكاة برمجية كاملة (TCG) + SwiftShader فعلاً — لكن
  Android نفسه لم يكمل الإقلاع داخل مهلة معقولة (تفاصيل مقاسة §4).
  أي: المحاكي «يبدأ» برمجياً هنا ولا «يصلح» لتشغيل فلوهات.
- **لا حاجة لأي اشتراك مدفوع الآن:** Maestro CLI مجاني مفتوح المصدر،
  وGitHub Actions مجاني بلا حد على المستودعات العامة، وله بدل شهري
  على الخاصة يكفي عشرات تشغيلات Android. السحابات المدفوعة
  (Maestro Cloud ‏$250/جهاز/شهر وغيرها) خيارات لاحقة بأرقامها في §3.

---

## 1) Maestro — المتطلبات الدقيقة

| البند | القيمة |
|---|---|
| الترخيص/السعر محلياً | CLI + Studio + Viewer + MCP مجاناً، مفتوح المصدر Apache-2.0؛ الدفع فقط لسحابة أجهزتهم (§3) |
| Java | **17+** إلزامي (CLI تطبيق JVM)، `JAVA_HOME` مضبوطاً. عندنا Temurin 21 جاهز في `~/workspace/.tools/jdk` |
| التثبيت Linux/macOS | `curl -Ls "https://get.maestro.mobile.dev" \| bash`؛ تثبيت نسخة بعينها بـ`MAESTRO_VERSION=x.y.z` قبلها (مهم في CI). المثبتة عندنا **2.13.0** |
| Android | محاكي (Android Studio/AVD) أو هاتف بـUSB debugging + `adb` من platform-tools. التطبيق مثبّت على الهدف قبل التشغيل؛ Maestro لا يبني التطبيق |
| iOS | **Mac + Xcode فقط**، محاكي (simulator) فقط — لا iPhone حقيقي، ولا iOS على Linux إطلاقاً |
| بناء التطبيق عندنا | Expo SDK 54 / RN 0.81 بوحدات أصلية (webrtc/callkeep/maplibre/filament) ⇒ **Expo Go لا يكفي**؛ يلزم development/release build (`appId: com.harajplus.app`). لا `mobile/android/` ولا `mobile/node_modules/` في الشجرة — البناء يبدأ من `yarn install` + `expo prebuild` |
| الفلوهات | YAML تصريحية بمحددات `id:` (= testID) ونص وروابط عميقة `harajplus://`؛ انتظار تلقائي مدمج؛ لقطات فشل تلقائية + `takeScreenshot` |
| التحقق بلا جهاز | `maestro check-syntax` — أعدتُه اليوم: **Checked 15 files: 0 with errors** (14 فلو + subflow). يثبت الصياغة فقط، لا تطابق المحددات مع شاشات حية |

مصادر: توثيق Maestro الرسمي عبر ملخصات محدثة (TestingBot course،
Deque، IDEMS) ومراجعات مقارنة قرأت صفحات المشروع نفسه في
أكتوبر–نوفمبر 2026 — الروابط في §7.

## 2) البدائل المجانية مفتوحة المصدر — جدول قرار

| الأداة | ما هي | Android | iOS | كلفة الإعداد عندنا | الحكم لنا |
|---|---|---|---|---|---|
| **Maestro** (الحالي) | YAML سوداء الصندوق عبر طبقة الوصول | محاكي + حقيقي | simulator فقط | صفر — الفلوهات مكتوبة | **يبقى الأساس** |
| Appium | خادم + driver لكل منصة، WebDriver، أي لغة | محاكي + حقيقي (UiAutomator2) | simulator + **حقيقي** (XCUITest) | الأعلى: خادم وdrivers وكود اختبار من الصفر | فقط إن صار iPhone حقيقي شرطاً (كاميرا/بلوتوث) — لا حاجة الآن |
| Detox | رمادية الصندوق لـReact Native، JS/Jest، مزامنة تلقائية مع خمول التطبيق | محاكي + حقيقي | simulator فقط | متوسط: تبعيات + إعداد + بناء اختبار خاص، وإعادة كتابة كل الرحلات JS | بديل محترم لو كثرت هشاشة Maestro، لكنه يرمي الفلوهات الجاهزة |
| Patrol | E2E لـ**Flutter فقط** (Dart، فوق integration_test) | — | — | — | **غير قابل للتطبيق**: تطبيقنا React Native لا Flutter |
| Playwright | متصفحات؛ محاكاة جوال = viewport/UA/لمس داخل Chromium/WebKit | لا يقود تطبيقات أصلية (تجريبياً Chrome/WebView عبر ADB فقط) | لا | منجز أصلاً: 145/145 ويب (desktop + Pixel 7) | يغطي الويب، لا يغني عن Maestro للجوال الأصلي |
| Espresso / XCUITest | أصلية لكل منصة (Kotlin/Swift) | محاكي + حقيقي | simulator + حقيقي | كتابة مزدوجة بلغتين | لا مبرر مع وجود Maestro |

كلها مجانية؛ الفرق الحقيقي ليس السعر بل **أين تُشغَّل** (المحاكي
يحتاج KVM أو Mac) وكلفة إعادة الكتابة. لا أداة منها تحل غياب KVM
على هذه الخلية — كلها تقود المحاكي نفسه.

## 3) أين تُشغَّل؟ — خيارات المالك بالتكاليف الدقيقة

أسعار مقروءة من صفحات البائعين/مقارنات موثقة المصدر في
نوفمبر–ديسمبر 2026 (§7). «مجاني» أدناه يعني بلا بطاقة ما لم يُذكر.

| # | الخيار | Android | iOS | المجاني | المدفوع بعدها | ملاحظات حاسمة |
|---|---|---|---|---|---|---|
| 1 | **GitHub Actions** (الموصى به) | محاكي KVM على `ubuntu-latest` | simulator على `macos-15` | مستودع **عام: مجاني بلا حد** على runners قياسية. خاص: بدل **$12/شهر** على Free (≈2,000 دقيقة Linux أو ≈193 دقيقة macOS) | Linux ‏**$0.006/دقيقة**، macOS ‏**$0.062/دقيقة** (~10×) | KVM على Linux runners منذ 2024 بخطوة udev واحدة. لا حساب خارجي، الأسرار تبقى في GitHub |
| 2 | جهاز/VM مالك بـKVM أو Mac | محاكي مسرّع | Mac فقط | $0 إن توفر العتاد | — | يحتاج `/dev/kvm` + vmx/svm، ‏8GB RAM، ‏30GB قرص؛ أو أي Mac بـXcode للمنصتين |
| 3 | **Revyl** | محاكي سحابي | simulator سحابي | **1,200 دقيقة جهاز/شهر، جهازان معاً، بلا بطاقة** | Pro ‏$0.075/دقيقة جهاز، بلا رسم شهري | يشغّل فلوهات Maestro الموجودة عبر runner خاص به (أوامر موثقة، قد لا يغطي كل أمر) ويبني التطبيق سحابياً. أرخص سحابة وأكبر مجاني — لكنه بائع صغير ورفع APK/بيانات لطرف ثالث |
| 4 | Expo EAS Workflows | محاكي ضمن CI Expo | simulator ضمن CI Expo | 15 بناء Android + 15 iOS/شهر + 60 دقيقة workflows — **لكن وظائف Maestro E2E ليست على Free** | Starter ‏$19/شهر + Maestro ‏$0.05/وظيفة + دقائق CI (Linux ‏$0.018، macOS ‏$0.075–0.150/دقيقة) | طبيعي لو انتقل البناء أصلاً إلى EAS؛ لا يستحق وحده |
| 5 | Maestro Cloud (mobile.dev) | أجهزة مستضافة | أجهزة مستضافة | **لا مجاني سحابي** — المجاني هو المحلي فقط | **$250/جهاز متزامن/شهر**، تشغيلات بلا حد | الأبسط تشغيلياً والأغلى بفارق ضخم عن حاجتنا |
| 6 | Firebase Test Lab | أجهزة حقيقية + افتراضية | حقيقية (محدود) | Spark: **10 افتراضي + 5 حقيقي تشغيل/يوم**؛ Blaze: 60د افتراضي + 30د حقيقي مجاناً/يوم | افتراضي $1/ساعة جهاز، حقيقي $5/ساعة | **لا يشغّل فلوهات Maestro** (Espresso/UIAutomator/Robo/XCUITest) ⇒ إعادة كتابة. وتنبيه: إيقاف Test Lab معلن **2027-09-30** |
| 7 | AWS Device Farm | حقيقية (+محاكيات حديثاً) | حقيقية (+simulators) | **1,000 دقيقة مرة واحدة** (عرض مؤقت؛ القياسي 250) | $0.17/دقيقة جهاز، أو $250/خانة/شهر | لا Maestro YAML أصلياً (Appium/Espresso…)؛ المجاني ينفد ولا يتجدد |
| 8 | BrowserStack App Automate | حقيقية فقط (لا محاكيات) | حقيقية | تجربة **100 دقيقة** App Automate | ~$199/توازٍ/شهر | يدعم Maestro على أجهزة حقيقية — مفيد لفحص إصدار على أجهزة فعلية، مبالغ فيه كـCI يومي |
| 9 | Sauce Labs | حقيقية + محاكيات | حقيقية + simulators | تجربة 28 يوماً / 60 دقيقة، بلا بطاقة | افتراضي ~$127–149، حقيقي ~$166–199/توازٍ/شهر (تختلف المصادر — تحقق عند الشراء) | Maestro عنده «community-supported» لا رسمي |
| 10 | TestingBot / TestMu AI | حقيقية + محاكيات | حقيقية + simulators | 100 دقيقة بلا بطاقة (TestingBot) / 100 دقيقة مدى الحياة (TestMu) | من $50/شهر (TestingBot) | تجارب قصيرة تصلح لفحص مرة واحدة لا CI مستمر |

### حساب واقعي لخيار GitHub Actions (مستودع خاص، بعد البدل)

- تشغيلة Android كاملة (بناء APK + إقلاع محاكي + فلوها ضيف) تقدير
  25–40 دقيقة Linux = **$0.15–0.24**؛ البدل الشهري $12 يغطي وحده
  ~50–80 تشغيلة. على مستودع عام: **$0 دائماً**.
- تشغيلة iOS تقدير 35–60 دقيقة macOS = **$2.17–3.72**؛ البدل يغطي
  ~3–5 تشغيلات فقط. لذلك جعلتُ iOS يدوياً فقط في الـworkflow،
  وAndroid هو بوابة PR.
- التقديرات زمنية لا مقاسة عندنا (لم يُشغَّل الـworkflow بعد —
  لا كتابات GitHub في هذه المهمة)؛ أول تشغيلة مالك تعطي الرقم الحقيقي.

### جوانب قانونية/خصوصية (لكل خيار سحابي)

- أي سحابة أجهزة تعني رفع APK + بيانات حساب الاختبار لطرف ثالث:
  حساب staging disposable فقط، لا بيانات مستخدمين، لا إنتاج.
- GitHub Actions يبقي الكود والأسرار داخل GitHub أصلاً — أقل سطح
  مشاركة. الأسرار في Secrets، والمتغيرات غير الحساسة في Variables.
- محاكي iOS لا يحتاج حساب Apple Developer ($99/سنة يلزم للجهاز
  الحقيقي والمتجر فقط). بناء Android للاختبار موقّع بمفتاح debug
  من قالب Expo — **للمحاكي فقط، لا يُشحن أبداً**.
- تراخيص الأدوات: Maestro/Appium/Patrol ‏Apache-2.0، Detox/Playwright ‏MIT.

### توصيتي (منفصلة، والقرار للمالك صفّاً صفّاً)

1. **فعّل GitHub Actions + الـworkflow الجاهز** (Android على PR،
   iOS يدوي عند الحاجة) — $0 على العام، وشبه $0 على الخاص.
2. إن تعذّر Actions لأي سبب: **Revyl المجاني** (1,200د/شهر) أسرع
   إثبات حي للفلوهات بلا عتاد، مع قبول طرف ثالث.
3. لا Maestro Cloud ولا BrowserStack/Sauce الآن؛ تُعاد دراستها عند
   الحاجة لأجهزة حقيقية قبل إطلاق متجر.
4. Firebase/AWS لا يصلحان لفلوهاتنا دون إعادة كتابة — يُستبعدان.

## 4) ما جُرّب فعلياً على هذه الخلية اليوم (مقاس، لا ادعاء)

البيئة: 4 أنوية، 7.8GiB RAM (مشتركة)، `/dev/kvm` **غير موجود**،
لا `vmx`/`svm` في `/proc/cpuinfo`. الأدوات جاهزة من جولة سابقة في
`~/workspace/.tools`: ‏Temurin JDK 21.0.13.1، ‏Maestro 2.13.0،
‏adb 37.0.3، ‏Emulator 37.4.3.0، صورة android-35 google_apis
x86_64، AVD باسم `axis4` (Pixel 7، RAM 1536، نواتان).

1. `emulator-check accel` → `3 / KVM requires a CPU that supports vmx or svm`.
2. `maestro check-syntax mobile/.maestro/flows/*.yaml mobile/.maestro/subflows/*.yaml`
   → **Checked 15 files: 0 with errors**.
3. محاولة SwiftShader بلا تسريع CPU:
   `emulator -avd axis4 -no-window -no-audio -accel off -gpu swiftshader_indirect -memory 1536 -cores 2 -no-snapshot -wipe-data`
   → رفض فوري بنص الأداة:
   `ERROR | Software CPU emulation (-accel off) is not supported. A hardware CPU accelerator is required (or set ANDROID_I_WANT_MY_TCG=yes to force TCG software emulation).`
   (الجولة السابقة استعملت `-no-accel` فماتت عند
   `x86_64 emulation currently requires hardware acceleration!` —
   SwiftShader وحده يعالج الرسوم لا CPU.)
4. بالإجبار `ANDROID_I_WANT_MY_TCG=yes` + `-accel off` +
   `-gpu swiftshader_indirect`: **أقلع QEMU فعلاً**
   (`qemu-system-x86_64-headless`، ‏~55% CPU، ذاكرة صاعدة). الخط
   الزمني المقاس (UTC): `emulator-5554 offline` من 08:20 إلى 08:28
   (~8 دقائق حتى قام adbd)، ثم `device` و`ro.build.version.release`
   يجيب `15` ببطء شديد (أمر getprop واحد تجاوز 5 ثوانٍ مراراً)، لكن
   `sys.boot_completed` **لم يصل `1` أبداً حتى 08:34 (~14 دقيقة)**
   فأوقفتُه (`adb emu kill`). صورة arm64 ليست بديلاً: المحاكي 37
   يرفض صور ARM على مضيف x86_64 أصلاً.
5. بناء التطبيق نفسه غير ممكن عملياً هنا أيضاً: لا `node_modules`
   ولا `android/`، وبناء Gradle لوحدات webrtc/filament على خلية
   مشتركة بـ~2.5GiB متاحة مهدد بـOOM حتى لو أقلع المحاكي.

**الحكم الصادق:** على هذه الخلية يمكن إثبات صياغة الفلوهات وإقلاع
QEMU برمجياً، ولا يمكن تشغيل فلو واحد على التطبيق. أي تشغيل حي
يحتاج KVM (GitHub Actions) أو Mac أو سحابة — §3.

## 5) الـworkflow المكتوب: `.github/workflows/e2e-mobile.yml`

ثلاث وظائف، كلها مقفولة بـ`vars.E2E_MOBILE_ENABLED == 'true'`:

| الوظيفة | Runner | ماذا تفعل |
|---|---|---|
| `syntax` | ubuntu-latest | JDK 17 + Maestro 2.13.0 مثبّت النسخة + `check-syntax` للفلوهات كلها (~دقيقة، بوابة رخيصة) |
| `android` | ubuntu-latest | خطوة KVM (udev) → Node 20 + `yarn install --frozen-lockfile` → `expo prebuild` → `./gradlew assembleRelease` (حزمة JS مستقلة، توقيع debug) → `reactivecircus/android-emulator-runner@v2` (API 34، ‏google_apis x86_64، ‏Pixel 6، ‏SwiftShader، إيقاف الأنيميشن) يثبّت APK ويشغّل Maestro → رفع لقطات/debug كـartifact ‏14 يوماً |
| `ios` | macos-15 | prebuild + `pod install` → `xcodebuild` محاكي Release بلا توقيع → إقلاع iPhone simulator بـ`simctl` → تثبيت `.app` → Maestro → artifacts. **يدوي فقط** (كلفة macOS) |

- التشغيل: يدوياً (`workflow_dispatch`: منصة android/ios/both +
  suite ‏guest/full) أو PR يمس `mobile/**` (Android فقط).
- `guest` = فلوا 01+02 بلا أسرار. `full` = كل الفلوهات بأسرار
  `E2E_EMAIL/E2E_PASSWORD/E2E_LISTING_ID/E2E_SELLER_ID` (staging
  disposable)؛ بلا أسرار يرجع تلقائياً لـguest ولا يفشل.
- `EXPO_PUBLIC_BACKEND_URL` من متغير `E2E_BACKEND_URL` (staging)
  وإلا رابط eas.json الحالي حتى يعمل أول تشغيل ضيف.
- مهلات: syntax ‏10د، android ‏60د، ios ‏90د؛ إلغاء التشغيلات
  المتراكبة على نفس الفرع؛ `permissions: contents: read`.

**تحقق محلي منفذ:** YAML يُقرأ سليماً (3 وظائف، محفّزان)، وكل
سكربتات `run:`/`script:` اجتازت `bash -n` (11/11). **لم يُشغَّل
على GitHub** (ممنوع في المهمة) — أول تشغيلة مالك قد تكشف عيوب
prebuild/Gradle/pods أو محددات لا تطابق الشاشات الحية؛ هذا متوقع
ومدين، واللقطات المرفوعة هي أداة التشخيص.

### خطوات المالك الدقيقة للتفعيل

1. GitHub repo → Settings → Actions → General → **Allow all actions**.
2. Settings → Secrets and variables → Actions → **Variables**:
   `E2E_MOBILE_ENABLED=true` و`E2E_BACKEND_URL=https://<staging>`.
3. (للمجموعة الكاملة) **Secrets**: `E2E_EMAIL`، `E2E_PASSWORD`،
   `E2E_LISTING_ID`، `E2E_SELLER_ID` — حساب/إعلان staging disposable.
4. Actions → **e2e-mobile** → Run workflow → android + guest أولاً.
5. عند الفشل: نزّل artifact ‏`maestro-android-<run>` (لقطات +
   debug) وأرسله/الصقه — الإصلاح من اللقطة لا تخميناً.
6. iOS لاحقاً بنفس الزر (platform=ios) عند الحاجة فقط.

## 6) حدود صادقة

- لا فلو شُغّل على تطبيق حي حتى الآن في أي جولة؛ المحددات مبنية من
  testID/روابط الكود، وإثباتها أول تشغيلة محاكي.
- أسعار السحابات تتغير؛ أرقام §3 من مصادر نوفمبر–ديسمبر 2026
  وتُعاد قراءتها من صفحة البائع قبل أي شراء (Sauce تحديداً متضاربة
  المصادر).
- Revyl/Firebase shutdown/عرض AWS المؤقت ادعاءات بائعين/مقارنات
  منشورة، لم أتحقق منها بحساب حي (لا تسجيلات في هذه المهمة).

## 7) المصادر (مقروءة 2026-12-12)

- Maestro متطلبات/تثبيت: https://testingbot.com/resources/courses/maestro/install-and-first-flow · https://docs.deque.com/devtools-mobile/2026.11.11/en/maestro-getting-started.md · https://open-app-builder.com/developers/maestro/
- مقارنة Appium/Detox/Maestro: https://www.raithub.com/blog/appium-vs-detox-vs-maestro · https://revyl.com/compare/react-native-e2e-testing-tools/ · https://newly.app/guides/e2e-testing-mobile-apps
- Patrol (Flutter فقط): https://pub.dev/packages/patrol/versions/4.11.0
- Playwright حدود الجوال: https://www.pcloudy.com/blogs/playwright-mobile-testing-setup-complete-guide/ · https://testingbot.com/playwright-vs-selenium
- GitHub Actions محاكي/KVM/أسعار: https://www.mobile-automation.io/maestro-github-actions-ci/ · https://mobilebox.dev/blog/best-android-emulators-for-ai-agents · https://dev.to/kalemi/is-github-actions-free-9g0 · https://www.thepricer.org/how-much-does-github-actions-cost/
- Maestro Cloud ‏$250: https://revyl.com/compare/revyl-vs-maestro/ · https://www.softwr.com/compare/browserstack-vs-maestro
- Revyl مجاني/أسعار: https://revyl.com/compare/revyl-vs-aws-device-farm/ · https://revyl.com/compare/revyl-vs-browserstack/
- Firebase Test Lab حصص/إيقاف: https://firebase.google.com/docs/test-lab/usage-quotas-pricing?authuser=1 · https://revyl.com/compare/migrate-from-firebase-test-lab/
- AWS Device Farm: https://aws.amazon.com/device-farm/pricing/
- BrowserStack/Sauce/TestingBot/TestMu: https://testingbot.com/browserstack-alternative · https://testingbot.com/resources/articles/best-mobile-app-testing-tools · https://saucelabs.com/resources/blog/browserstack-alternatives-in-2026-comparing-8-cross-browser-testing-platforms
- Expo EAS أسعار/Maestro: https://cresc.dev/expo-pricing-vs-cresc · https://revyl.com/compare/revyl-vs-eas-build/
- محاكي بلا KVM/SwiftShader/TCG: https://developer.android.com/studio/run/emulator-acceleration.html · https://codersera.com/blog/android-emulator-docker-without-kvm/
- مستنداتنا السابقة: `docs/E2E-PLAYWRIGHT-MAESTRO-AR.md`، `docs/E2E-MAESTRO-PLAYWRIGHT-VERIFY-AR.md`، `mobile/.maestro/README.md`
