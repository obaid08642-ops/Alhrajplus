# المرحلة ٢ — أساس التوسع لعشرات/مئات الآلاف (إغلاق 2026-12-12)

> **لا ادعاء إثبات 10k/100k محليًا.** الخلية المشتركة (1.5 CPU) لا تستطيع،
> وأي رقم سعة إنتاجي يحتاج قياسًا معزولًا على عتاد بشكل الإنتاج + Redis
> وMongo حقيقيين + CDN. المنفذ: كل الطبقات الناقصة كودًا وإعدادًا، سلم حمل
> محلي صادق بنقطة انكساره، ونموذج سعة بافتراضات معلنة وحساسية.
> يكمل `SCALING-10K-100K-FOUNDATION-AR.md` (الطبقات الأولى) ويغلق فجواته
> المعلنة. الشجرة متسخة عمدًا (محاور متوازية) — لم يُحذف شيء، لا GitHub.

## ما كان موجودًا (لم يُعد بناؤه)

Redis cache/rate/queue/pubsub/presence (`scale_layer.py`)، CDN headers
split، Mongo pooling + read preference، load-shed بأولوية كتابة، leader
election بـlease، فصل WS/worker (`SERVICE_ROLE` + cloudbuild-ws/worker)،
طبقات TIERS محسوبة ومختبرة (`scale_foundation.py`)، فهارس ساخنة، سقف
نشر 4,000 خانة. المرحلة ١ أُغلقت بـsmoke ‏756/756 وبقي كما هو بعد هذه
المرحلة (أُعيد تشغيله: **756/756**).

## ما نُفذ في هذه المرحلة (الفجوات المتبقية)

### ١. كلفة middleware: صفر BaseHTTPMiddleware
كانت ٨ طبقات `@app.middleware("http")` (SEO 301، UTF-8، security،
sensitive no-store، perf، CSRF، rate-limit، private/CDN) — كل واحدة
task-group وإعادة بث للجسم على كل طلب حتى على cache hit. الآن:
- `_HeaderPolicyMiddleware` (pure ASGI، اعتراض `http.response.start`
  فقط): يدمج خمس سياسات هيدر، ويصلح ثغرة: الرد الخاص كان يحتفظ
  بـ`CDN-Cache-Control` من الـhandler — يُحذف الآن.
- `_PerfMiddleware` (زمن حتى أول بايت = Server-Timing الحقيقي)،
  `_CsrfOriginMiddleware`، `_RateLimitMiddleware` — كلها pure ASGI
  بنفس الدلالات (كوكي بالاسم الدقيق، XFF موثوق، buckets/Redis).
- قياس harness واحد (TestClient، 1000 طلب): ٨ طبقات قديمة 121 req/s
  مقابل الستاك الجديد 533 req/s — نسبة داخل الـharness فقط، ليست
  رقم إنتاج، لكن اتجاه الكلفة واضح.

### ٢. كاش الإعلانات: async بالكامل + إبطال O(1)
- حُذف عميل Redis **المتزامن** على event loop (تعليق حتى 0.5ث عند
  سقوط Redis) وSCAN+DEL في thread عند كل نشر.
- الآن `AsyncCache` بنطاقات دولة `listings:<cc>` (بلا دولة = SA
  الافتراضية): إبطال = رفع جيل O(1)، محليًا فورًا
  (`invalidate_scope_local`) وRedis INCR مجدول؛ بقية النسخ تتقارب
  خلال TTL كاش الجيل (2ث). طبقة ذاكرة pre-serialized كما هي.
- كل بدائيات scale تتشارك **holder واحدًا**: pool اتصالات واحد
  وcircuit breaker واحد لكل worker بدل خمسة pools تتضاعف بصمت.
  حدود pool لكل خدمة/طبقة (`REDIS_MAX_CONNECTIONS` +
  `REDIS_CHAT_MAX_CONNECTIONS` + leader/pubsub) محسوبة في
  `validate_tier`: اتصالات Redis عند السقف launch ‏3,450 / growth
  ‏6,800 / large ‏7,200 (تحت maxclients الافتراضي 10,000).
- readiness: ping async مكاش 2ث بدل ping متزامن على event loop.
- **عيب حقيقي كشفه التشغيل**: عامل الطابور كان يموت ضجيجًا كل دورة
  خمول — `XREADGROUP block=2000` يتصادم مع `socket_timeout=2.0`
  فيرمي TimeoutError + traceback + نوم 2ث (وظائف تنتظر ~4ث).
  أُصلح بعميل blocking بلا socket timeout (نفس نمط pub/sub).

### ٣. مهمة migration أحادية للفهارس/backfill
- استُخرجت ~236 عملية فهرس + backfills من startup إلى
  `_run_index_migrations()` / `_run_backfill_migrations()` /
  `run_migrations()` (slugs على دفعات حتى النفاد، مواقع، referral،
  search_blob — كلها idempotent ومعدودة).
- `MIGRATION_MODE=inline` (launch، الافتراضي) كما كان؛
  `=job` (growth/large في TIERS) الخدمات تتخطى العمل كله، و
  `backend/scale_migrate.py` + `cloudbuild-migrate.yaml` (Cloud Run
  Job، `--wait`) ينفذانه مرة لكل نشر ويخرج **غير صفر** عند فشل
  فهرس فيتوقف خط النشر بدل التدهور الصامت. readiness يعرض
  `migration_mode`/`migration_indexes_failed`، و`audit_stateless`
  يحذر `migrations-inline-at-tier`.
- **عيب حقيقي كشفه أول تشغيل**: ٦ فهارس أمان تكرر فهارس inline
  بأسماء افتراضية مختلفة → `IndexOptionsConflict` يُحسب «فشلًا»
  للأبد (readiness غير جاهز + job يخرج 1 على DB سليمة). أُصلح من
  الجذر: فهرس مكافئ موجود (نفس المفاتيح/unique/TTL/partial) بأي
  اسم يفي بالبند؛ الأضعف (غير unique حيث يُطلب unique) يبقى فشلًا
  ظاهرًا. بعد الإصلاح: تشغيلان متتاليان نظيفان (236 محاولة، 0 فشل،
  أمان 57/57، hot ‏5/5، مواقع 10,892 إدخالًا أول مرة).

### ٤. تصغير حمولة الفئات
- المقاس: الكاملة ar/SA ‏747KB خام / 142KB gzip (fields وحدها
  ~660KB، وlabels بست لغات، ولهجات كل الدول، ومرادفات) — كانت
  تذهب للرئيسية التي ترسم key/name/icon فقط.
- `?view=summary`: شكل تنقّل بلا fields/labels/لهجات/مرادفات =
  **32KB خام / 7.2KB gzip** (أصغر ~23×/~20×). `?category=<key>`:
  فئة واحدة (كاملة أو summary، cars كاملة 118KB). الافتراضي لم
  يتغير (نشر/بحث/تفاصيل تحتاج fields). رئيسية الويب والموبايل
  صارت تطلب summary. الكاش بمفتاح (lang, cc, view, category) مع
  ETag/gzip كما كان.

### ٥. إعدادات autoscaling للطبقتين قابلة للنشر بالاستبدال فقط
- `cloudbuild.yaml`: كل env الطبقة صار substitutions بقيم launch
  الافتراضية، وقيم growth/large موثقة في الملف نفسه (pool، read
  preference، WS_SEPARATED، MIGRATION_MODE، Redis pools، shards).
  قبلها كان الانتقال لطبقة يتطلب تعديل env يدويًا داخل الملف.
- `cloudbuild-ws.yaml`/`cloudbuild-worker.yaml`: substitutions
  للـshards/pools/concurrency الوظائف وقيم large موثقة.
- إصلاح مصاحب: `minPoolSize` لعميل القراءة كان يمكن أن يتجاوز
  `maxPoolSize` في طبقة growth (read pool ‏1 وmin ‏2) فينهار إنشاء
  العميل — يُقص الآن.
- يبقى عند المالك: سر `REDIS_URL` في `--set-secrets` (مرجعية سر
  غير موجود تُفشل النشر كله، فلا يُضاف قبل إنشائه)، توجيه العملاء
  لأصل WS قبل `WS_SEPARATED=1`، قواعد CDN، وترقية Mongo/Redis
  حسب الطبقة.

### ٦. Stateless / leader / WS / shed / CDN / indexes / pooling
مؤكدة كما بُنيت سابقًا + إغلاق فجوتي الجرد المعلنتين (كاش متزامن،
فهارس عند كل إقلاع) في `STATELESS_INVENTORY`. لا حالة محلية متبقية
بلا حكم موثق: جلسات JWT، وسائط Cloudinary، سوكيتات محلية بالتصميم
والوصول عبر Redis، انطباعات/عدادات محلية مقبولة (تُرفض أولًا).

## سلم الحمل المحلي الصادق (مختلط، هذه الخلية)

بيئة: mongod + Redis حقيقيان محليًا، API ‏2 workers
(`MIGRATION_MODE=job` بعد تشغيل job، `JOB_QUEUE_MODE=redis`) + عامل
طابور منفصل، 3,001 إعلان، مزيج browse ‏35% / search ‏20% / detail
‏25% / categories-summary ‏8% / chat ‏6% / post ‏6%، ramp ‏5ث،
think موزع 0–2ث (متوسط 1ث)، 15ث/مرحلة. **كل شيء على خلية 1.5 CPU
مشتركة** (مولّد الحمل نفسه + Mongo + Redis + worker ينافسون الـAPI)
— الأرقام سقف خلية، لا سقف نسخة إنتاج.

| VU | rps | 5xx (كلها shed قراءات 503) | browse p50/p95 | post p50 | ملاحظة |
|---|---|---|---|---|---|
| 10 | 8 | 0% | 6/46ms | 96ms | نظيف |
| 50 | 32 | 0% | 45/353ms | 188ms | آخر مرحلة نظيفة |
| 100 | 35 | 27% | 158/1722ms | 4.9s | نقطة الانكسار: CPU/pool |
| 250 | 32 | 18% | 2.6/13.7s | 6.4s | تشبع، لا انهيار |
| 500 | 28 | 13% | 10.4/25.8s | 12.4s | طابور مقبولين طويل |
| 1000 burst بلا think ‏10ث | 30 | 20% | 20.4/35.6s | 22.7s | post ‏79/79، chat ‏63/64 |

القراءة الصادقة:
- سقف الخلية ~30–35 rps مختلطة؛ لا استثناءات ولا timeouts في أي
  مرحلة — الـ503 كلها load-shed مقصود.
- **أولوية الكتابة تعمل**: post لم يُرفض مرة واحدة في كل المراحل
  (chat مرة واحدة في burst الألف)، والقراءات تُرفض أولًا كما صُمم.
- زمن المقبولين عند التشبع طويل (طابور pool ‏5/worker + CPU) —
  shed يحمي من الانهيار لا من البطء؛ على نسخة إنتاج مخصصة
  2vCPU + CDN أمام القراءات القابلة للكاش الصورة مختلفة، وهذا
  بالضبط ما يحتاج قياس staging معزول قبل أي رقم.
- warm: categories-summary ‏61ms/29.8KB مقابل full ‏190ms/689KB
  على السلك (gzip) في نفس التشغيل.

## نموذج السعة (افتراضات معلنة، لا إثبات)

Little's law: think ‏10ث + رد 0.2ث ⇒ rps = متزامنون/10.2. ‏63% قابل
لكاش CDN × إصابة حافة 60% ⇒ الأصل ~62% من المعروض. سوكيتات WS
‏15%. Mongo ~4 عمليات/طلب أصل. تخطيط عند ≤65% استخدام.
**الافتراض الأضعف**: إنتاجية النسخة 60 rps/‏1vCPU — غير مقاسة على
عتاد إنتاج، والسلم المحلي لا يستطيع تأكيدها (خلية مشتركة). حساسية:

| متزامنون | rps أصل | نسخ @30rps | @60rps | @120rps | Mongo ops/s | سوكيتات |
|---|---|---|---|---|---|---|
| 10,000 | 610 | 32 | 16 | 8 | 2,439 | 1,500 |
| 100,000 | 6,098 | 313 | 157 | 79 | 24,392 | 15,000 |

سقوف الطبقات (TIERS، محسوبة ومختبرة): growth ‏200×80=16,000 خانة
API و12,500 سوكيت WS واتصالات Mongo عند السقف 1,350/1,500 (M30)؛
large ‏500×80=40,000 خانة مقابل 100k متزامن — صحيح فقط بفضل think
وCDN، وانفجار 100k في نفس الثانية يرفض قراءات بالتصميم
(503+Retry-After وCDN stale). بحث Mongo text+regex هو السقف
التالي بعد large، لا عدد النسخ.

## تحقق

- اختبارات جديدة `test_phase2_scale.py` ‏11 (middleware ASGI،
  CSRF/rate، تصغير فئات بمقياس حجم، نطاقات كاش/جيل، migration/
  طبقات) + scale/ladder ‏41 + phase12 — **52+ ناجحة**، صفر فشل.
- smoke محلي كامل: **756/756** (كما أُغلقت المرحلة ١).
- wiring guard: 579 مسارًا/485 مكالمة/0 مكسورة.
- migration job على Mongo حقيقي: فشل أول صادق (6 تعارضات أسماء)
  → إصلاح جذري → تشغيلان نظيفان exit 0.
- عامل طابور منفصل على Redis حقيقي: خمول نظيف بعد إصلاح blocking.

## المتبقي (مالك/حي فقط، لا كود)

1. إنشاء Redis مُدار + سر `REDIS_URL` + إضافته لـ`--set-secrets`،
   ثم `JOB_QUEUE_MODE=redis` ونشر worker/ws/migrate.
2. توجيه العملاء لأصل WS قبل `WS_SEPARATED=1` عند growth.
3. قواعد CDN (query string لا يُتجاهل أبدًا — الدولة فيه؛ bypass
   عند Authorization/Cookie).
4. قياس staging معزول (نسختان + Redis حقيقي): قتل قائد أثناء عمل،
   سقوط Redis تحت حمل، قتل عامل أثناء job، وقياس rps/نسخة الحقيقي
   لاستبدال افتراض 60 قبل إنفاق على طبقة.
5. قرار `--no-cpu-throttling` على API عند growth (كلفة مقابل تأخر
   أعمال القائد الخلفية).
