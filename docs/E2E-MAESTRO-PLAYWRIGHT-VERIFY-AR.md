# تحقق E2E — Maestro/محاكي + إعادة Playwright — 2026-12-12 (محور 4)

صدق أولاً: **Playwright أُعيد تشغيله كاملاً ونجح 145/145. Maestro ثُبّت
فعلياً وتحقّق من صياغة فلوهاته، لكن الفلوهات لم تُشغَّل على تطبيق** —
المحاكي مستحيل على هذه الخلية لغياب التسريع العتادي (دليل المحاكي نفسه
أدناه)، ولا جهاز متصل. لا ادعاء تشغيل جوال.

## 1) بيئة الخلية (مقاسة قبل أي تثبيت)

| البند | القيمة |
|---|---|
| `/dev/kvm` | **غير موجود** |
| أعلام CPU `vmx`/`svm` | **غير موجودة** في `/proc/cpuinfo` |
| CPU / RAM | 4 أنوية، 7.8GiB إجمالاً، ~1.9–2.4GiB متاحة (خلية مشتركة) |
| قرص `~` | 150G، متاح 72G قبل التثبيت → 67G بعده |
| JDK / Android SDK | موجودان سلفاً في `~/workspace/.tools` (Temurin 21.0.13.1، منصتا android-35/36، build-tools 35.0.0، adb 37.0.3) — لم يكونا موجودين في جولة سابقة |
| `mobile/android/` و`mobile/node_modules/` | غير موجودين (لا build أصلي جاهز) |

## 2) ما ثُبّت فعلياً في `~/workspace/.tools` (مجاني)

- **Maestro CLI 2.13.0** (`get.maestro.mobile.dev`) → نُسخ إلى
  `~/workspace/.tools/maestro/` (379M). يعمل بـ`JAVA_HOME=~/workspace/.tools/jdk`.
- **Android Emulator 37.4.3.0** (build 17110731) + **system image
  android-35 google_apis x86_64 r09** (1,658M مضغوطة) →
  `~/workspace/.tools/android-sdk/{emulator,system-images}` (862M + 3.5G).
- `sdkmanager` فشل أولاً: `NoSuchElementException` في نفق بروكسي Java
  (`HttpURLConnection.doTunneling`) — بيانات اعتماد البروكسي في البيئة لا
  يفهمها Java. تجاوزته بتنزيل الـzip الرسمية نفسها من `dl.google.com`
  بـcurl وفكّها يدوياً في بنية SDK. `avdmanager` لم يعرف حزمة emulator
  اليدوية (بلا `package.xml`) فأُنشئ AVD يدوياً (`axis4`، Pixel 7،
  RAM 1536، cores 2) وظهر في `emulator -list-avds`.

## 3) محاولة إقلاع المحاكي — المانع الدقيق (بنص الأداة)

```
$ emulator-check accel
3
KVM requires a CPU that supports vmx or svm

$ emulator -avd axis4 -no-window -no-audio -no-accel \
    -gpu swiftshader_indirect -memory 1536 -cores 2 -no-snapshot -wipe-data
ERROR | x86_64 emulation currently requires hardware acceleration!
CPU acceleration status: KVM requires a CPU that supports vmx or svm
(exit 1، قبل أي إقلاع)
```

أي: صورة x86_64 **ترفض** العمل بلا KVM أصلاً — ليست مسألة بطء يمكن
احتماله. `adb devices` فارغ، و`maestro list-devices` لا يعرض جهازاً
متصلاً (سطر pixel_6 ملف تعريف معروف لدى Maestro لا جهاز حي).
صورة arm64 بمحاكاة برمجية كاملة على 4 أنوية مشتركة و~2GiB متاحة غير
قابلة عملياً لتشغيل تطبيق React Native + Maestro بمهلات معقولة، فلم
تُهدر عليها 1.6G أخرى؛ هذا تقدير معلن لا قياس.

بناء التطبيق نفسه مدين أيضاً: لا `mobile/android/` ولا `node_modules`،
والبناء يحتاج `npm install` + `expo prebuild` + Gradle لوحدات أصلية
(webrtc/callkeep/maplibre/filament — Expo Go لا يكفي)، وهو على هذه
الخلية مهدد بـOOM حتى لو توفر محاكي.

## 4) ما تحقق من Maestro دون جهاز

- `maestro check-syntax mobile/.maestro/flows/*.yaml mobile/.maestro/subflows/*.yaml`
  → **Checked 15 files: 0 with errors** (14 فلو + subflow تسجيل دخول؛
  `config.yaml` سليم YAML، المجموع 16 ملفاً).
- هذا يثبت الصياغة فقط — **لا يثبت** أن المحددات تطابق شاشات حية، ولا
  أن أي رحلة تنجح. ذلك يبقى مديناً لتشغيل جهاز/محاكي حقيقي.

## 5) Playwright — إعادة تشغيل كاملة 2026-12-12

أُعيد بناء الويب أولاً (`craco build` ناجح، لأن 8 ملفات مصدر كانت أحدث
من البناء السابق)، ثم المجموعة كاملة (desktop-chromium 1440×900 +
mobile-chromium Pixel 7، API محاكاة حتمية، بلا باك إند):

- **145 ناجح / 0 فاشل / 0 flaky / 0 skipped** في 8.0 دقائق
  (`e2e/test-results/results.json`: expected=145, unexpected=0).
- التوزيع: routes ‏96، journeys ‏35، a11y-smoke ‏8، kyc-profile ‏4،
  mobile-web ‏2.
- لا فشل ⇒ لا لقطات: الإعداد `screenshot/trace/video: only/retain-on-failure`
  في `e2e/test-results/`، والمجلد لا يحوي إلا `results.json`. مسار
  اللقطات عند الفشل مضبوط في `e2e/playwright.config.js` كما هو موثق في
  `docs/E2E-PLAYWRIGHT-MAESTRO-AR.md`.
- لم يُصلح شيء لأنه لم يفشل شيء؛ عيبا 404/required السابقان يمران الآن
  ضمن المجموعة (اختبار unknown-route ناجح).
- حدّ الصدق نفسه: المحاكاة تثبت الواجهة والرحلات، لا عقود باك إند حي
  ولا Mongo ولا WebSocket حي. تشغيل `E2E_MOCK_API=0` ضد staging بحساب
  disposable ما زال مديناً.

## 6) حاجة المالك الدقيقة لتشغيل Maestro (خطوات)

أيٌّ من طريقين، والأول أرخص وأصدق:

**أ) هاتف Android حقيقي (موصى به):**
1. هاتف Android 10+ بـ4GB RAM على الأقل، تفعيل USB debugging.
2. على جهاز فيه JDK 17+ وAndroid SDK: تثبيت Maestro
   (`curl -Ls https://get.maestro.mobile.dev | bash`).
3. بناء التطبيق: `cd mobile && npm install && npx expo prebuild -p android`
   ثم `npx expo run:android --variant release` (أو EAS build) —
   `appId: com.harajplus.app`.
4. حساب staging disposable + إعلان/بائع اختبار، ثم:
   `maestro test -e E2E_EMAIL=... -e E2E_PASSWORD=... mobile/.maestro/flows`
   (بقية المتغيرات في `mobile/.maestro/README.md`). لقطات الفشل
   تلقائية + نقاط `takeScreenshot` في الفلوهات.

**ب) محاكي:** جهاز/VM بـ**KVM فعلي** (`/dev/kvm` موجود وvmx/svm)،
8GB RAM على الأقل (4 للمحاكي + Gradle)، 30GB قرص حر، ثم:
`sdkmanager "emulator" "system-images;android-35;google_apis;x86_64"`،
إنشاء AVD، إقلاعه، وبقية خطوات (أ) من 3.

على هذه الخلية تحديداً لا ينفع أي إعداد برمجي: غياب vmx/svm من المضيف
نهائي. إن أُتيح KVM مستقبلاً فالأدوات والـAVD والصورة جاهزة في
`~/workspace/.tools` ويُستأنف من خطوة الإقلاع مباشرة.
