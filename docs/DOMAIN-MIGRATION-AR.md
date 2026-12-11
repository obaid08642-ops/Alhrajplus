# قائمة ترحيل الاسم/الدومين (S0) — مقبس واحد

القرار مؤجل بقرار المالك (الاسم والدومين لم يُحسما؛ لا إعادة طرح
للموضوع). هذا المستند يجعل التنفيذ يوم الحسم ميكانيكيًا: **متغير
واحد** يقود كل الأسطح، ولا بحث/استبدال يدوي في الكود.

## المقبس

| السطح | المصدر |
|---|---|
| canonical / OG / Twitter / schema `@id` | `SITE_URL` (خلفية) · `REACT_APP_SITE_URL` (ويب، وقت البناء) |
| sitemap / robots.txt / llms.txt / llms-full | `SITE_URL` عبر `backend/site_config.py` |
| IndexNow (host + keyLocation) | مشتق من `SITE_URL` |
| CORS الافتراضي | مشتق + أصول انتقالية موثقة (القديم/المعاينات) |
| روابط البريد وتذييله، صناديق support/contact | مشتقة من مضيف `SITE_URL` (أو `SUPPORT_EMAIL`/`CONTACT_EMAIL`) |
| روابط مشاركة/إحالة/تقرير الموبايل + بادئات الروابط العميقة | `mobile/app.json: extra.siteUrl` (أو `EXPO_PUBLIC_SITE_URL`) |
| applinks (iOS) + intent hosts (Android) | `tools/sync_site_domain.py` |
| `frontend/public/index.html` (canonical/OG/schema ثابت) | `tools/sync_site_domain.py` |
| `render.yaml` / `cloudbuild.yaml` | `tools/sync_site_domain.py` |
| روابط المتاجر | `APP_STORE_URL`/`GOOGLE_PLAY_URL` (ويب: `REACT_APP_APPSTORE_URL`/`REACT_APP_PLAYSTORE_URL`) — فارغة بصدق حتى النشر |
| أصل API المختلف فعلًا | `BACKEND_PUBLIC_URL` (اختياري؛ الافتراضي = `SITE_URL`/مضيف الطلب) |

الاسم القديم `FRONTEND_URL` ما زال مقبولًا كمرادف. بلا أي ضبط
يُستخدم العنوان التاريخي `https://www.alhraj.online` كاحتياطي
موثق للتطوير فقط — وفحص بيئة الإنتاج (`tools/check_deploy_env.py`)
**يفشل مغلقًا** عليه، فلا يخدم إطلاقًا حقيقيًا بالصدفة.

## خطوات يوم الحسم (بالترتيب)

1. المالك: حسم الاسم، شراء الدومين (+Auto-Renew)، حجز الهاندلات،
   بحث علامة رسمي EG/SA (فئات 35/38/42)، قرار مصير
   `alhraj.online` (استرداد/ترك واعٍ — مهلته من حسابه فقط).
2. DNS: توجيه apex/www للواجهة، HTTPS، قرار apex مقابل www
   كقانوني (يُكتب كما هو في `SITE_URL`؛ لا فرض www إلا للقديم).
3. ضبط البيئة: `SITE_URL=https://<الدومين القانوني>` في الخلفية،
   `REACT_APP_SITE_URL` نفسه لبناء الويب، تحديث
   `CORS_ORIGINS` إن كان مضبوطًا يدويًا (يجب أن يشمل الأصل)،
   صناديق بريد حقيقية على الدومين (SPF/DKIM/DMARC) ثم
   `SENDER_EMAIL`/`SUPPORT_EMAIL`/`CONTACT_EMAIL`.
4. مزامنة الأسطح الثابتة والتحقق:
   `SITE_URL=… python3 tools/sync_site_domain.py --apply` ثم
   `SITE_URL=… python3 tools/sync_site_domain.py --check` ثم
   `python3 tools/check_deploy_env.py` (ببيئة الإنتاج) — كلها
   يجب أن تنجح قبل النشر.
5. إعادة بناء الويب ونشر الخلفية والواجهة معًا (canonical لا
   يسبق DNS). تحويلات 301 من الدومين القديم إن كان مستردًا/حيًا:
   كل مسار لمعادله، سنة على الأقل.
6. حسابات القياس/الفهرسة (مالك، بخطوات مكتوبة في حزمة
   الإجراءات): GSC Domain property + DNS TXT + إرسال sitemap،
   Bing Webmaster (+مفتاح API في البيئة)، Yandex Webmaster،
   التحقق من قبول IndexNow حيًا (`/{key}.txt` على الدومين
   الجديد)، GA4/PostHog، خط أساس Lighthouse/CWV.
7. المتاجر: تحديث Privacy/Support/Marketing URLs وروابط
   applinks/assetlinks (بصمة Play SHA-256 وApple Team ID من
   المالك)، ثم ضبط روابط المتاجر في البيئة بعد النشر الفعلي.
8. تحقق حي: canonical/OG على رئيسية وإعلان، robots/sitemap/
   llms على الدومين الجديد، رابط عميق من متصفح لجهاز، بريد
   تحقق برابط الدومين الجديد، لا أثر للقديم إلا تحويلات 301
   والأصول الانتقالية الموثقة.

## إثبات محلي (منفذ)

`backend/tests/test_site_config_plugin.py`: تبديل `SITE_URL`
لدومين اختبار يحرك كل الأسطح أعلاه (بما فيها مخرجات أداة
المزامنة على نسخ الملفات الثابتة) ويحرس ألا يبقى الدومين
القديم مكتوبًا صلبًا خارج الاحتياطيات الموثقة. فحص الدخان
يضيف تحقق robots/sitemap/llms حيًا داخل العملية عند التبديل.
