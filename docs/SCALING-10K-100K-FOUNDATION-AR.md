# أساس التوسع: 10 آلاف متزامن على الأقل، والهدف 100 ألف — 2026-12-12 (مهمة B)

امتداد لـ `SCALING-100K-AR.md` و`LOAD-4000-10000-AR.md` و`LOAD-LADDER-AR.md`.
**لا ادعاء إثبات 10k/100k محليًا**: الخلية المشتركة لا تستطيع، وأي رقم سعة
إنتاجي يحتاج قياسًا معزولًا على عتاد بشكل الإنتاج + Redis وMongo حقيقيين.
المنفذ هنا: طبقات كود/إعداد ناقصة + نموذج سعة بافتراضات معلنة + حسابات
قابلة للاختبار (`backend/scale_foundation.py`) بدل أرقام في تعليقات فقط.

## ما وُجد أصلًا (تدقيق، لم يُعاد بناؤه)

| الطبقة | الحالة قبل هذه المهمة |
|---|---|
| Redis cache/rate/queue/presence | `scale_layer.py`: AsyncCache (singleflight + إبطال جيل O(1) + breaker)، RateLimiter ذري Lua، JobQueue على Streams + DLQ، PresenceRegistry TTL — كلها Redis-اختيارية بـfallback ذاكرة |
| CDN headers | middleware يفصل `s-maxage` إلى `Cache-Control` + `CDN-Cache-Control` (SWR يعمل على Cloudflare)، والخاص `private, no-store` |
| Mongo pooling/read preference | pool صريح + wait-queue محدود، عميل قراءة `secondaryPreferred` اختياري للعام فقط |
| Load-shed | ASGI: سقف in-flight/عامل، قراءات تُرفض قبل كتابات (reserve)، 503 + Retry-After مجزأ |
| Health/readiness | `/health` حيوية بلا DB، `/api/health/ready` يعتمد Mongo+Redis+فهارس أمان، ping مكاش |
| Indexes | ~150 فهرسًا عند الإقلاع، مركّبات اكتشاف دولة+حالة+فئة/مدينة |
| سقف النشر | cloudbuild: ‏50×80=4,000 خانة in-flight (كان 800) |

## ثغرات وُجدت ونُفذت في هذه المهمة

1. **العمال الخلفيون العالميون لا يعملون أصلًا في شكل الإنتاج**: ‏
   `WEB_CONCURRENCY=2` كان يطفئهم في كل نسخة، ولا خدمة leader منشورة —
   الملخص اليومي/الإشعارات الذكية/انتهاء المكالمات/تنظيف الوسائط ميتة.
   الآن `BACKGROUND_WORKER_MODE=auto` (افتراضي): انتخاب قائد واحد بlease
   في Redis (`SET NX PX` + تجديد/تحرير مشروط بالمالك بـLua) مع failover
   عند موت القائد، وإيقاف العمال عند فقدان الlease قبل أن يأخذها غيره.
   بلا Redis في شكل أسطول: fail-closed (انتخاب ذاكرة = كل نسخة قائد).
   العمال idempotent أصلًا (claim ذري للملخص/المكالمات، dedupe للإشعارات)
   وهو شرط at-least-once.
2. **انتهاء الحضور كان leader-gated خطأً**: يمسح سوكيتات العملية المحلية،
   فيجب أن يعمل في كل نسخة تحمل سوكيتات. فُصل عن العمال العالميين ويعمل
   دائمًا (عدا دور worker).
3. **مزادات WebSocket محلية فقط**: `_broadcast_auction_event` لم يصل
   لمراقبين على نسخ أخرى — عند >1 نسخة أغلب المراقبين يفوتهم البث الحي
   بصمت. الآن يُنشر أيضًا على EventBus (Redis Pub/Sub، كان غير موصّل
   أصلًا) مع منع الازدواج محليًا؛ الفقد مقبول هنا لأن snapshot عند
   إعادة الاتصال هو الحقيقة، بخلاف fan-out الوظائف (Streams).
4. **لا فصل لخدمة WS ولا خدمة worker في النشر**: أضيف
   `cloudbuild-ws.yaml` و`cloudbuild-worker.yaml` (نفس الصورة،
   `SERVICE_ROLE=ws|worker` وبوابة قبول في الكود: ws = سوكيتات+صحة فقط،
   worker = صحة فقط ويستهلك الطابور عند الإقلاع، api مع
   `WS_SEPARATED=1` يرفض ترقيات WS بـ1013). عامل الطابور يحتاج
   `--no-cpu-throttling` وmin-instances≥1: عامل سحب بلا طلبات HTTP
   يخنقه فوترة الطلبات ولا يوقظه scale-to-zero أبدًا.
5. **فهارس مسارات ساخنة ناقصة**: فرز السعر/الأكثر مشاهدة كان يمسح تغذية
   الدولة ويرتب بالذاكرة؛ عدّادات غير المقروء بلا مركّب. أضيف
   `HOT_INDEXES` (دولة+حالة+فئة+boosted+سعر، دولة+حالة+boosted+سعر/مشاهدات،
   رسائل المستقبِل+غير مقروء+دولة، إشعارات المستخدم+غير مقروء+زمن)
   تُبنى best-effort عند الإقلاع.
6. **لا probes في النشر**: أضيف startup/liveness على `/health` (حيوية بلا
   DB — سقوط Mongo يجب ألا يعيد تشغيل الأسطول بحلقة) في الخدمات الثلاث؛
   readiness للفحص بعد النشر/موازن الحمل لا للprobes. وreadiness صارت
   تعرض `scale_critical`/`scale_finding_codes` من مدقق stateless،
   ومسار readiness مستثنى من load-shed.
7. **حسابات الطبقات صارت كودًا مختبرًا**: `TIERS` (launch/growth/large)
   بخدمات api/ws/worker وenv كامل لكل خدمة، و`validate_tier()` يفحص
   الحساب عبر الخدمات (خانات in-flight، اتصالات Mongo عند السقف في كل
   الخدمات معًا، سوكيتات مقابل concurrency) — رفع رقم واحد وحده هو ما
   يكسر الأساطيل بصمت. و`audit_stateless(env)` يعلّم التركيبات الخطرة
   (أسطول بلا Redis، طابور مطفأ عند growth، leader يدوي على خدمة
   autoscaled، pool ‏≥50 في أسطول).

## جرد الحالة المحلية (stateless checks)

الكامل في `scale_foundation.STATELESS_INVENTORY`. الخلاصة: الجلسات JWT بلا
مخزن خادم، الوسائط Cloudinary بلا قرص محلي، حدود المعدل/الطابور/الحضور
مشتركة عند وجود Redis، سجلات السوكيتات محلية بالتصميم والوصول إليها عبر
Redis، مخزن الانطباعات/العدادات محلي مقبول (تحليلات تُرفض أولًا).
**فجوتان معلنتان باقيتان بقرار**: (أ) كاش الإعلانات القديم عميل Redis
متزامن على event loop (تعليق حتى 0.5ث، محصور بـbreaker) — البديل
AsyncCache موجود ولم تُهجّر مواقع الاستدعاء القديمة بعد؛ (ب) ~150
`create_index` + backfills عند إقلاع **كل** نسخة — idempotent لكنها
thundering عند 500 نسخة؛ تنقل لمهمة migration أحادية/leader-only عند
استقرار مجموعة الفهارس.

## نموذج السعة (افتراضات معلنة، من `capacity_model`/`capacity_table`)

Little's law: زمن تفكير 10ث + رد 0.2ث ⇒ ‏rps = متزامنون/10.2. ‏63% قابل
لكاش CDN × إصابة حافة 60% ⇒ الأصل ~62% من المعروض. إنتاجية النسخة
60 rps لكل 1 vCPU — **تقدير غير مقاس** يُعاد قياسه على عتاد إنتاج قبل
إنفاق. سوكيتات WS = ‏15% من المتزامنين. Mongo ~4 عمليات/طلب أصل.
التخطيط عند ≤65% استخدام، والautoscaler يستهدف ~60% من concurrency.

| متزامنون | rps معروضة | rps أصل | نسخ 1vCPU ثابتة | Mongo ops/s | سوكيتات | Redis ops/s تقدير |
|---|---|---|---|---|---|---|
| 1,000 | 98 | 61 | 2 | 244 | 150 | 183 |
| 10,000 | 980 | 610 | 16 | 2,439 | 1,500 | 1,830 |
| 100,000 | 9,804 | 6,098 | 157 (~80×2vCPU) | 24,392 | 15,000 | 18,294 |

حساسية: تفكير 5ث يضاعف rps تقريبًا؛ إصابة CDN ‏80% تخفض الأصل إلى ~50%.

## طبقات النشر (substitutions)

| | launch (الآن) | growth = 10k | large = 100k |
|---|---|---|---|
| API max×concurrency | 50×80=4,000 | 200×80=16,000 | 500×80=40,000 |
| API cpu/mem/min | 2/2Gi/1 | 2/2Gi/5 | 2/4Gi/20 |
| WS خدمة منفصلة | لا (تشارك API) | 50×250=12,500 سوكيت، min2 | 100×500=50,000، min10، bus shards=8 |
| Worker | 1–5 (عند وجود Redis) | 2–10 | 5–20، concurrency وظائف 16 |
| Mongo pool/عامل (أساسي+قراءة) | 5+0 | 2+1 secondaryPreferred | 1+1 secondaryPreferred |
| اتصالات Mongo عند السقف | 525 / حد مفترض 600 (M10) | 1,350 / 1,500 (M30) | 2,300 / 3,000 (M40-M50) |
| Redis | صغير TLS | HA ‏≥1GB + AOF للstreams | HA/cluster ‏≥4GB + AOF |

تنبيهات صادقة: سقف API عند large ‏40,000 خانة مقابل 100k متزامن صحيح فقط
بفضل زمن التفكير وCDN؛ انفجار 100k في نفس الثانية يرفض قراءات
(503+Retry-After وCDN stale) بالتصميم — لا سقف وحده يصلح انفجارًا لحظيًا،
min-instances والstale والshed هي الغطاء. وpool=1/عامل عند large رائحة أن
سقف الأسطول لا الحمل الثابت يحدد الاتصالات؛ إشارة الرفع هي أخطاء
wait-queue، والعلاج رفع طبقة Mongo أو خفض السقف، لا رفع pool وحده.
بحث Mongo text+regex هو السقف التالي بعد large، لا عدد النسخ.

## كلفة تقديرية (حساب فقط، أسعار Cloud Run Tier-1 ‏2026-12-12)

`capacity_table(duty=0.3)`: متوسط الأسطول 30% من ذروته (افتراض تخطيط).
10k: ‏~252$/شهر عند duty و~841$ ذروة 24/7 لنسخ 1vCPU/1GiB. ‏100k:
‏~2,476$ و~8,252$. **مستثنى**: egress وCDN وMongo وRedis وmin-instances
الدائمة وخدمتا ws/worker بـno-cpu-throttling — الكلفة الحقيقية أعلى،
والأرقام لترتيب الحجم لا لميزانية.

## أنماط المنصات الكبيرة المطبقة

- **بوابة WS منفصلة عن REST** (Discord/Slack): الأسطول الحامل للسوكيتات
  خدمة مستقلة بسعة اتصالات لا rps، حضور TTL في Redis، fan-out عبر bus،
  وإعادة اتصال + snapshot بدل افتراض ثبات النسخة.
- **Cloud Run**: السوكيت طلب طويل يحجز خانة concurrency طوال عمره
  ويجعل النسخة instance-billed؛ timeout حتى 3600ث؛ session affinity
  best-effort فقط فلا تعتمد الصحة عليه أبدًا؛ concurrency حتى 1000
  لخدمات السوكيتات.
- **Streams لا Pub/Sub للعمل الذي لا يضيع** (ack/redelivery/DLQ)،
  وPub/Sub للبث الحي القابل للفقد (شات/مزاد/حضور — الحقيقة في Mongo).
- **تدهور رشيق مرتب** (`DEGRADATION_LADDER`): تحليلات وAI وتوصيات تُرفض
  قبل تصفح/شات/نشر؛ shed سريع بـRetry-After مجزأ بدل طابور صامت.
- **Mongo**: pool يتناسب عكسيًا مع حجم الأسطول؛ قراءات عامة على
  secondaries مع قبول تأخر نسخ، ولا قراءة-بعد-كتابة عليها أبدًا.

## خطوات المالك/النشر (لم تُنفذ من هنا)

1. إنشاء سر `REDIS_URL` (Redis مُدار TLS) وإضافته لـ`--set-secrets` في
   `cloudbuild.yaml` — بدونه readiness ‏503 إنتاجيًا وكل الطبقات
   المشتركة محلية. ثم `JOB_QUEUE_MODE=redis` + نشر
   `cloudbuild-worker.yaml`.
2. عند growth: توجيه العملاء لأصل WS ‏(`wss://ws.<domain>`) **قبل**
   `WS_SEPARATED=1` على API وإلا انكسر الشات؛ نشر `cloudbuild-ws.yaml`
   بنفس وسم صورة API.
3. قواعد CDN: جعل `/api/listings*` و`/api/meta/*` وصفحات SEO مؤهلة،
   بلا تجاهل query string أبدًا (الدولة فيه — تجاهله يكسر عزل الدول)،
   وbypass عند Authorization/Cookie.
4. قرار CPU الخلفية على API: leader workers تحتاج CPU بين الطلبات؛
   `--no-cpu-throttling` على API عند growth موصى به (كلفة) أو قبول
   تأخر الملخص حتى حركة/كرون HTTP الاحتياطي.
5. تحقق staging بـRedis حقيقي ونسختين: توصيل شات/مزاد عبر النسخ، قتل
   قائد أثناء عمل، سقوط Redis أثناء حمل، قتل عامل أثناء job.

## اختبارات

`backend/tests/test_scale_foundation.py` ‏15 اختبارًا (حساب طبقات وكشف
انفجار pool/in-flight، انتخاب قائد وفشل Redis بلا انتخاب ذاتي،
supervisor، مصفوفة أدوار، مدقق stateless، فهارس ساخنة) — ناجحة محليًا
بتشغيل مباشر (لا pytest في هذه البيئة). `test_scale_layer.py` ‏12 ناجحة
كما هي. تجميع `server.py` سليم؛ استيراده الكامل يحتاج تبعيات غير موجودة
في بيئة هذه الخلية (`dotenv` وغيرها) فلم يُدّعَ.

## مصادر

- Cloud Run WebSockets (timeout/affinity/concurrency/فوترة):
  https://cloud.google.com/run/docs/triggering/websockets
- Cloud Run health checks (startup/liveness probes):
  https://cloud.google.com/run/docs/configuring/healthchecks
- MongoDB connection string/pool/read preference:
  https://mongodocs.github.io/reference/connection-string.html
- بوابة Discord وتوسع WS (نمط البوابة/الحضور/fan-out):
  https://dav1ta.github.io/studies/discord-gateway-scale/
- Cloudflare CDN-Cache-Control وSWR (من محور سابق):
  https://developers.cloudflare.com/cache/about/cdn-cache-control
