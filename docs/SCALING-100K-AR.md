# التوسع لعشرات/مئات آلاف المتزامنين — 2026-12-12 (محور C)

امتداد لـ `LOAD-LADDER-AR.md`. **لا يُدّعى هنا إثبات 100k محليًا**:
الخلية المشتركة (1.5 CPU، محاور متوازية) لا تستطيع ذلك، وأي رقم
سعة إنتاجي يحتاج قياسًا معزولًا على عتاد بشكل الإنتاج. ما هنا:
طبقات منفذة بالكود + نموذج سعة بافتراضات معلنة + أرقام محلية صادقة.

## أولًا: السقف الصلب الحالي (قبل أي كود)

`cloudbuild.yaml` ينشر Cloud Run بـ `--max-instances=10 --cpu=1
--memory=1Gi --concurrency=80` ⇒ **سقف مطلق 800 طلب متزامن** (تشمل
WebSocket: كل سوكيت يحجز خانة concurrency طوال عمره) مهما كان
الكود جيدًا. و`REDIS_URL` غير موجود أصلًا في env/secrets النشر ⇒
readiness ترجع 503 في الإنتاج والكاش/الحدود تسقط لذاكرة محلية.
هذان قرارا مالك/نشر، لم يُغيَّرا من هنا؛ القيم المقترحة أدناه.

## الطبقات المنفذة (backend/scale_layer.py + توصيل minimal)

| الطبقة | قبل | الآن |
|---|---|---|
| كاش | عميل Redis **متزامن على event loop** (تعليق حتى 0.5ث/طلب عند سقوط Redis)، إبطال SCAN+DEL متزامن عند كل نشر | `AsyncCache`: Redis async + fallback ذاكرة LRU/TTL + singleflight ضد stampede + إبطال نطاق O(1) بعدّاد جيل (بلا SCAN) + circuit breaker. الكاش القديم في server.py حصل على breaker ونقل SCAN لخيط خلفي |
| Rate limit | dict داخل العملية ⇒ الحد الفعلي = الحد × عدد النسخ (30/دقيقة auth تصبح 1500 عند 50 نسخة) | `RateLimiter`: Lua ذري INCR+PEXPIRE مشترك عبر الأسطول عند وجود REDIS_URL (موصّل في middleware)، fallback محلي بنفس الدلالات عند السقوط — لا fail-open |
| Queue/fan-out | 44 `asyncio.create_task` — تضيع عند إعادة التشغيل، بلا حد ولا retry | `JobQueue`: Redis Streams + consumer group + ack + استرداد pending (XAUTOCLAIM) + retries محدودة + DLQ + dedupe؛ fallback ذاكرة محدود بسقف وعدّادات shed. موصّل لمسار نشر إعلان (`JOB_QUEUE_MODE=redis\|memory`، افتراضيًا off = السلوك الحالي) + `backend/scale_worker.py` عامل مستقل عديم الحالة |
| WebSocket | قناة Pub/Sub واحدة، **المشترك يموت نهائيًا عند أول هزة Redis** (socket_timeout=1ث يقتل listen أصلًا) ولا يعيد الاشتراك؛ إرسال متسلسل؛ سقوف hardcoded | إعادة اتصال بـbackoff + عميل pub/sub بلا socket timeout + إرسال متوازٍ + سقوف من البيئة + سجل حضور TTL (`PresenceRegistry`) ونشر موجّه بالحضور اختياري (`WS_PRESENCE_DIRECTED=1`: لا fan-out لمن لا سوكيت له في أي نسخة؛ المجهول يُنشر دائمًا) |
| Load-shed | موجود من محور الحمل (503 سريع) | يبقى؛ قاعدة ضبطه: الحد ≈ إنتاجية العامل × زمن الرد المقبول |
| Mongo pool | 100/عامل افتراضيًا ⇒ 100 نسخة تطلب 10,000 اتصال وتكسر سقف الكلاستر | `mongo_pool_per_worker()` يحسب من سقف الاتصالات (100 نسخة/سقف 1500 ⇒ pool=7) + ضغط سلك اختياري `MONGO_COMPRESSORS` |
| استعلامات | `_notify_category_watchers`: `distinct("id")` على فئة+دولة كاملة (ملايين ids) ليأخذ 500 | استعلام محدود 500 الأحدث + سقف 1000 للمشاهدات |

Pub/Sub مقابل Streams: Pub/Sub بلا تخزين — المشترك غير المتصل
يفقد الرسالة نهائيًا؛ Streams تحتفظ بالمدخلات حتى ack مع
redelivery، لذلك هي للعمل الذي لا يجب أن يضيع (إشعارات/تنبيهات)
وPub/Sub للبث الحي الذي لا يضر فقدانه (شات/حضور — الرسالة نفسها
في Mongo والعميل يعيد المزامنة). المعالجات يجب أن تكون idempotent
(تسليم at-least-once) — موزعات الإشعارات كذلك أصلًا بـdedupe_key.

## CDN: الهيدرز الصحيحة وفخان

`scale_layer.cache_headers(kind)`:
- **`s-maxage` يقتل stale-while-revalidate على Cloudflare** (يُضمّن
  proxy-revalidate). الهيدرز الحالية في server.py
  (`public, s-maxage=120, stale-while-revalidate=300`) لا تخدم
  stale على Cloudflare إطلاقًا. الصح: `Cache-Control: public,
  max-age=0, stale-while-revalidate=300` للمتصفح +
  `CDN-Cache-Control: public, max-age=60,
  stale-while-revalidate=300, stale-if-error=3600` للحافة.
  (لم تُبدَّل هيدرز المسارات الحية من هذا المحور — شجرة متسخة
  بمحاور متوازية؛ التبديل ميكانيكي عند الدمج.)
- Cloudflare لا يكاش HTML/JSON افتراضيًا: يلزم Cache Rule تجعل
  `/api/listings*` و`/api/meta/*` وصفحات SEO مؤهلة، مع **عدم**
  تجاهل query string أبدًا (الدولة في الـquery — تجاهله يكسر
  عزل الدول) وbypass عند وجود Authorization/Cookie جلسة.
- الردود الشخصية: `private, no-store` دائمًا (موجود + enforced
  بـmiddleware).

## نموذج السعة (Little's law، افتراضات معلنة)

المستخدم يدور: طلب ← رد (0.2ث) ← تفكير (10ث متوسط) ⇒
`rps = متزامنون / 10.2`. مزيج محور الحمل: 63% قابل لكاش CDN
(تصفح/بحث/فئات)، نسبة إصابة حافة مفترضة 60% ⇒ عبء الأصل 62%.
إنتاجية النسخة الواحدة (1 vCPU بشكل Cloud Run الحالي) مفترضة
**60 rps مختلطة — تقدير غير مقاس** (المقاس محليًا ~15 rps على
خلية مشتركة تضم العميل وMongo ومحاور أخرى). Mongo: ~4 عمليات/
طلب أصل بعد الكاش. WebSocket: 15% من المتزامنين بسوكيت مفتوح،
800 سوكيت/نسخة (concurrency مرفوعة). التخطيط عند استخدام ≤65%.

| متزامنون | rps معروضة | rps أصل بعد CDN | نسخ تطبيق (1vCPU) | Mongo ops/s | سوكيتات WS | نسخ WS | pool/عامل |
|---|---|---|---|---|---|---|---|
| 1,000 | 98 | 61 | 2 | 244 | 150 | 1 | 100 |
| 10,000 | 980 | 610 | 16 | 2,439 | 1,500 | 3 | 46 |
| 50,000 | 4,902 | 3,049 | 79 | 12,196 | 7,500 | 14 | 9 |
| 100,000 | 9,804 | 6,098 | 157 | 24,392 | 15,000 | 27 | 4 |
| 500,000 | 49,020 | 30,490 | 782 | 121,961 | 75,000 | 134 | 2 |

حساسية: بتفكير 5ث تتضاعف rps تقريبًا. نسخة 2vCPU/4GiB تخفض عدد
النسخ للنصف تقريبًا بنفس الكلفة الإجمالية غالبًا وأقل overhead
اتصالات. إصابة CDN أعلى (80%) تخفض الأصل إلى ~50%. الأرقام
تتولد من `scale_layer.capacity_model()` — غيّر الافتراضات هناك.

قراءة Mongo: عند 100k، 24k ops/s أغلبها قراءات مفهرسة — في
متناول replica set واحدة قوية أو Atlas M30+؛ الكتابات (مشاهدات،
شات، نشر، انطباعات مجمعة) هي الحد لا القراءات. `secondaryPreferred`
للقراءات العامة فقط (تصفح/بحث) مع قبول تأخر نسخ — لا لقراءة-بعد-
كتابة (شات/حساب/عملات). لم يُوصَّل عميل قراءة ثانٍ من هذا المحور؛
يُفعَّل عند قياس ضغط primary فعليًا، لا قبل.

## طبقات كلفة واعية (ترتيب التفعيل)

1. **الآن/إطلاق** (حتى ~1k متزامن): نسختان Cloud Run كما هي +
   Redis مُدار صغير (Upstash/Redis Cloud، TLS) + CDN بقواعد أعلاه.
   الكلفة الإضافية: Redis فقط.
2. **نمو** (~10k): max-instances ‏≥30، cpu=2/memory=2GiB،
   concurrency ‏40–80 (تُضبط بالقياس)، min-instances ‏2 ضد cold
   start، `JOB_QUEUE_MODE=redis` + عاملا queue، Redis أكبر
   (ذاكرة للكاش+streams)، Mongo replica set ‏3 أعضاء.
3. **كبير** (~50–100k): max-instances ‏≥200 (أو خدمة WS منفصلة
   بـconcurrency ‏1000 وtimeout ‏3600 وsession affinity — كل
   سوكيت على Cloud Run يحجز خانة ويُفوتر instance-based طوال
   اتصاله)، عمال queue مستقلون يتوسعون بعدد الرسائل لا HTTP،
   قراءات ثانوية للعامة، Redis cluster/HA، مراقبة p95/queue lag/
   evictions/اتصالات Mongo.
4. **أبعد**: تقسيم WS عن HTTP نهائيًا، بحث متخصص (حاليًا Mongo
   text + regex fallback)، sharding Mongo عند حد كتابات primary.

## متغيرات بيئة جديدة

`REDIS_URL` (إلزامي إنتاجيًا أصلًا) · `SCALE_RATE_LIMIT=redis`
(افتراضيًا تلقائي مع REDIS_URL خارج الاختبار) ·
`JOB_QUEUE_MODE=off|memory|redis` · `JOB_QUEUE_INLINE_WORKER=1` ·
`JOB_WORKER_CONCURRENCY` · `JOB_QUEUE_MAXLEN/MEMORY_CAP/MAX_ATTEMPTS` ·
`WS_MAX_CONNS_GLOBAL/PER_USER` · `WS_SEND_TIMEOUT_S` ·
`WS_PRESENCE_DIRECTED=1` · `WS_PRESENCE_TTL_S` · `WS_BUS_SHARDS` ·
`SCALE_CACHE_MAX_ENTRIES/TTL` · `SCALE_REDIS_COOLDOWN_S` ·
`REDIS_MAX_CONNECTIONS` · `MONGO_COMPRESSORS` ·
`MONGO_MAX_POOL_SIZE` (يُضبط من جدول النموذج، لا 100 دائمًا).

## قياسات محلية (هذه الخلية، لا سعة إنتاج)

- micro-bench (`tools/bench_scale_layer.py`، وضع ذاكرة): كاش get
  ‏~140k ops/s، set ‏~342k، rate-limit ‏~441k، queue
  enqueue+consume ‏~8.2k job/s، bus publish ‏~625k — الطبقة نفسها
  ليست عنقًا عند أي حجم مستهدف؛ Redis يضيف RTT شبكة لكل عملية
  (يُقاس على Redis الإنتاج، غير موجود محليًا).
- سلم HTTP الحقيقي (Mongo محلي + عاملان + 3k إعلان +
  `JOB_QUEUE_MODE=memory` عامل داخلي + حد in-flight ‏64/عامل؛
  load average الخلية 3.4–6.2 بمحاور متوازية، والعميل على نفس
  الخلية — حد أدنى متحفظ كالعادة):
  - دافئ مفرد: تصفح 1067ms (أول مرة)، بحث 2422، تفاصيل 228،
    فئات 772؛ بعد السلم تصفح 173ms.
  - 10 VU تفكير 5ث: ‏3 rps، p50 تصفح 89ms/بحث 410/تفاصيل 179،
    نشر 5.0ث (يشمل fan-out عبر الطابور).
  - 50 VU تفكير 5ث: ‏9 rps، p50 بين 1.1 و5.7ث — تشبع CPU الخلية
    المشتركة، لا انهيار طابور ولا مهلات عميل.
  - مرحلة 200 VU لم تكتمل داخل مهلة الأداة تحت load average
    ‏15 من محاور متوازية — لم تُعاد ولم يُبنَ عليها رقم.
  - أخطاء الشات 500 (`reply_to` غير معرّف) من عمل محور شات
    متوازٍ في الشجرة المتسخة وقت الإقلاع، لا من هذه الطبقة؛
    الكود الحالي في الشجرة يعرّفه. تُرك لمحوره.
- اختبارات: `backend/tests/test_scale_layer.py` ‏12 ناجحة
  (ذاكرة + Redis وهمي: كاش/جيل/singleflight/breaker/حدود/
  queue retry+dedupe+shed/bus/حضور/هيدرز/نموذج).

## ما لم يُفعل ولماذا

- لم يُبدَّل cloudbuild (سقف النسخ/الموارد قرار كلفة مالك) ولا
  هيدرز المسارات الحية (محاور متوازية على نفس الملفات).
- لا Redis حقيقي محليًا ⇒ مسارات Streams/PubSub الحقيقية مختبرة
  بوهمي فقط؛ يلزم تحقق staging بـRedis مُدار + نسختين (توصيل
  شات عبر النسخ، قتل عامل أثناء job، سقوط Redis أثناء حمل).
- دمج 8 طبقات BaseHTTPMiddleware يبقى أكبر كلفة CPU للـcache hit
  (من محور الحمل) — لم يُلمس هنا تجنبًا لتعارض المحاور.

## مصادر

- Redis Streams مقابل Pub/Sub (احتفاظ/ack/redelivery):
  https://www.svix.com/resources/guides/redis-message-queue/
- Cloudflare: s-maxage يُضمّن proxy-revalidate ويعطّل SWR،
  وCDN-Cache-Control منفصل:
  https://developers.cloudflare.com/cache/about/cdn-cache-control
- Cloud Run WebSockets: timeout حتى 60د، concurrency حتى 1000،
  session affinity best-effort، فوترة instance-based مع سوكيت:
  https://cloud.google.com/run/docs/triggering/websockets
- Mongo read preference والاتساق المتأخر للثانويات:
  https://oneuptime.com/blog/post/2026-03-31-mongodb-read-scaling-replica-set/view
