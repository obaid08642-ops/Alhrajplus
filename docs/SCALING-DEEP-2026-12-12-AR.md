# التوسع العميق 10k/100k/1M — 2026-12-12 (محور 3)

امتداد لـ `SCALING-100K-AR.md` و`LOAD-LADDER-AR.md`. لا GitHub، لا نشر حي.
**لا يُدّعى إثبات أي رقم إنتاجي محليًا** — الخلية المشتركة 1.5 CPU
بمحاور متوازية حدٌّ أدنى فقط، وكل رقم سعة أدناه نموذج بافتراضات معلنة.

## ١. تفسير سقف 800 (السبب الجذري، ليس الكود)

`cloudbuild.yaml` كان ينشر Cloud Run بـ `--max-instances=10
--concurrency=80 --cpu=1 --memory=1Gi --min-instances=0`:

- **10 × 80 = 800 طلب جارٍ (in-flight) كحد أقصى للأسطول كله**،
  مهما كان الكود سريعًا. كل WebSocket يحجز خانة طوال عمر اتصاله،
  فـ800 سوكيت شات = صفر خانات HTTP.
- الموسّع التلقائي يستهدف ~60% من concurrency (يبدأ نسخًا جديدة
  حول 48 جاريًا/نسخة عند 80)، لكنه **لا يتجاوز max-instances أبدًا**؛
  بعدها ينتظر الطلب ثوانٍ ثم 429.
- `REDIS_URL` غير موجود في secrets/env النشر أصلًا ⇒ الكاش وحدود
  المعدل والطابور وحضور الشات تسقط لذاكرة كل نسخة: حد المعدل
  الفعلي = الحد × عدد النسخ، وفان-آوت الشات محلي فقط.
- Mongo pool افتراضي 100/عامل ⇒ رفع النسخ وحده كان سيكسر سقف
  اتصالات Atlas (M10: ‏600/عقدة، M20/M30: ‏1200، M40: ‏2400،
  M50: ‏6400 — حدود Atlas الرسمية).

### ما نُفّذ في إعداد النشر (`cloudbuild.yaml`)

| الإعداد | قبل | الآن (افتراضي، قابل للتجاوز من الـtrigger) |
|---|---|---|
| max-instances | 10 | **50** (سقف جارٍ 4,000) |
| cpu / memory | 1 / 1Gi | **2 / 2Gi** |
| min-instances | 0 | **1** (لا cold start لأول زائر؛ كلفة خمول صغيرة) |
| concurrency | 80 | 80 (يُضبط بالقياس المعزول لاحقًا) |
| `MAX_INFLIGHT_PER_WORKER` | 128 افتراضي كود | **64** في env (تخفيف سريع 503+Retry-After قبل تشبع النسخة) |
| `MONGO_MAX_POOL_SIZE` | 100 | **10** (50×10=500 < سقف M10 ‏600) + waitQueue 10ث |
| `WS_MAX_CONNS_GLOBAL` | 5000 | **80** (= concurrency النسخة فعليًا) |
| `WS_PRESENCE_DIRECTED` | — | **1** (لا فان-آوت لمن لا سوكيت له) |
| `JOB_QUEUE_MODE` | — | `off` صراحة حتى يوجد Redis، ثم `redis` |

max-instances سقفٌ لا إنفاق: الإنفاق يتبع النسخ العاملة فعليًا +
min-instances. طبقات النمو موثقة داخل الملف نفسه (50 إطلاق /
200 نمو مع خفض pool / 500+ كبير مع فصل WS).
**Redis لم يُضف إلى `--set-secrets` عمدًا**: الإشارة لسرّ غير موجود
تُفشل النشر كله. خطوة المالك: إنشاء Redis مُدار (TLS) + سرّ
`REDIS_URL` في Secret Manager + إضافته لـ`--set-secrets` +
`JOB_QUEUE_MODE=redis`. قبل ذلك التدهور رشيق لكن غير مشترك بين
النسخ — Redis شرط قبل تشغيل >1 نسخة لحركة حقيقية، اختياري فقط
لإطلاق نسخة واحدة.

## ٢. بحث: كيف تتحمل المنصات الكبيرة 10k/100k/1M طلب/ث

النمط واحد عند الكل، بترتيب الأثر — لا طبقة واحدة تكفي:

| الطبقة | كيف تعمل عند الكبار | حالتنا |
|---|---|---|
| CDN حافة | أغلب القراءات العامة لا تصل الأصل أصلًا؛ stale-while-revalidate/stale-if-error يمتصان الذروة وسقوط الأصل؛ request collapsing ضد thundering herd | هيدرز مصححة الآن (قسم ٣)؛ قاعدة Cache Rule عند المالك/النشر |
| Stateless + LB + autoscaling | أي نسخة تخدم أي طلب (JWT، حالة في Redis/Mongo)، الموسّع على CPU/concurrency/عمق طابور، max من ميزانية DB لا من الأمل | قائم؛ السقف رُفع وموثق بطبقات |
| Redis | كاش مشترك + rate limit ذري عالمي + presence + Pub/Sub للبث الحي + Streams للعمل الذي لا يضيع (ack/redelivery/DLQ)؛ hot-key يُعالج بكاش محلي/نسخ مفاتيح | منفذ كاملًا (`scale_layer.py`)، اختياري بسقوط آمن لذاكرة؛ ينتظر Redis حقيقي |
| Queue/backpressure | العمل البطيء (إشعارات/تنبيهات/فان-آوت نشر) خارج مسار الطلب؛ طابور محدود + shed صريح؛ العمال يتوسعون بعمق الطابور لا بـHTTP | Streams + عامل مستقل + fallback محدود بعدّادات shed |
| DB: فهارس أولًا، ثم قراءات ثانوية، ثم sharding أخيرًا | أغلب «مشاكل التوسع» استعلام بطيء؛ secondaryPreferred للقراءات العامة فقط (تأخر نسخ مقبول)، لا لقراءة-بعد-كتابة؛ sharding عند حد كتابات primary فقط وبمفتاح عالي التعدد غير رتيب | فهارس مركبة للدولة/الحالة/الفئة/المدينة قائمة + 7 فهارس حمل؛ pool محسوب من السقف؛ ثانوي/sharding قرار قياس لاحق |
| WebSocket fan-out | فصل طبقة الاتصال (gateway رفيع + سجل جلسات Redis: مستخدم→gateway) عن المنطق؛ النشر لقناة، وكل gateway يوزع محليًا؛ الخطر هو الفان-آوت لا عدد السوكيتات الخاملة؛ reconnect storm يُروّض بـbackoff+jitter | Pub/Sub بإعادة اتصال + حضور TTL + نشر موجه + إرسال متوازٍ؛ فصل خدمة WS عند ~50k+ |
| Rate limit / load shed / تدهور رشيق | حدود لكل عميل تعزل المسيء؛ shed الأرخص أولًا وخدمة متدهورة (stale/عام) قبل الخطأ؛ 429/503 سريع + Retry-After بدل طابور صامت ينهار متسلسلًا (درس Google SRE) | قائم + سلم تدهور موثق بالكود `DEGRADATION_LADDER` |
| Autoscaling ≠ سعة فورية | النسخ تحتاج وقت إقلاع؛ min-instances + CDN stale + shed يغطون الفجوة | min=1 + cpu-boost + stale-if-error |

## ٣. منفذ محليًا في هذا المحور

1. **إعداد نشر** كما في جدول قسم ١ (substitutions بافتراضيات).
2. **هيدرز CDN حية أخيرًا**: المسارات كانت ترسل `public,
   s-maxage=120, stale-while-revalidate=300` — و`s-maxage` يُضمّن
   proxy-revalidate على Cloudflare فيُعطّل stale صامتًا. الآن
   `scale_layer.split_cdn_headers()` + نقطة فرض واحدة في middleware
   `_private_cache_control` تحوّل كل رد عام 200 غير مُصادَق إلى:
   متصفح `public, max-age=0, stale-while-revalidate=N` + حافة
   `CDN-Cache-Control: public, max-age=<s-maxage>, stale-while-
   revalidate=N, stale-if-error≥3600`. الخاص/no-store والمُصادَق
   لا يُلمس أبدًا (اختبارات تثبت). يلزم عند النشر Cache Rule تجعل
   `/api/listings*` و`/api/meta/*` وصفحات SEO مؤهلة، **بلا تجاهل
   query string** (الدولة فيه — تجاهله يكسر عزل الدول) وbypass
   عند Authorization/Cookie.
3. **نموذج سعة/كلفة بالكود**: `deploy_cap()` و`capacity_table()`
   (10k/100k/1M + كلفة + infra) و`DEGRADATION_LADDER` في
   `backend/scale_layer.py`؛ اختبارات `test_scaling_deep.py` ‏6.
4. **تحقق الطبقات القائمة**: Redis اختياري بسقوط ذاكرة (كاش/
   حدود/طابور/حضور/bus)، pooling محسوب، فهارس، طابور Streams،
   shed — كلها مختبرة سابقًا (12 اختبار scale_layer) وأُعيد
   تشغيلها هنا: **18/18 ناجحة** مع اختبارات هذا المحور.

## ٤. سلم حمل محلي صادق (قبل/بعد)

الخلية مشتركة 1.5 CPU، load average ‏2.7–3.8 أثناء القياس بمحاور
متوازية، العميل والخادم على نفس الخلية، لا Redis ولا Mongo محلي
في هذه الجولة ⇒ الأرقام حد أدنى للطبقة نفسها، لا سعة إنتاج.
أرقام HTTP الكاملة (Mongo حقيقي + عاملان) في `LOAD-LADDER-AR.md`:
كسر ~14–15 rps مختلطة على الخلية، وبعد تحسينات الحمل 500/1000 VU
بلا مهلات مع رفض 503 سريع بدل الانهيار (قبلها: انهيار طابور
98.6% مهلات وطلب كاش 50.9ث بعد المرحلة).

قياس هذا المحور (وضع ذاكرة، `tools/bench_scale_layer.py` + سلم
تزامن على البدائيات الحقيقية كاش+حد معدل):

| القياس | قبل (محور التوسع السابق) | الآن |
|---|---|---|
| سقف النشر الجاري | 800 | **4,000** (إعداد) |
| cache get | ~140k ops/s | 198k ops/s |
| rate-limit | ~441k ops/s | 183k ops/s |
| queue enqueue+consume | ~8.2k/s | 5.7k/s |
| bus publish | ~625k/s | 534k/s |
| سلم 10→10,000 عملية متزامنة (كاش+حد) | — | 29k–94k زوج/ث، p95 ≤0.02ms، صفر أخطاء |

فروق ops/s بين الجولتين ضجيج خلية مشتركة (اتجاهان متعاكسان) —
الاستنتاج الوحيد الصالح: **الطبقة نفسها ليست عنقًا** عند أي حجم
مستهدف؛ العنق كان سقف النشر (رُفع) وCPU الخلية/النسخة (يُقاس
معزولًا على عتاد بشكل الإنتاج قبل أي رقم إنتاجي).

## ٥. نموذج السعة 10k/100k/1M (افتراضات معلنة)

Little's law: تفكير 10ث + رد 0.2ث ⇒ `rps = متزامنون/10.2`.
63% من المزيج قابل لكاش CDN بإصابة حافة 60% ⇒ أصل 62%.
نسخة 1vCPU = 60 rps مختلطة (**تقدير غير مقاس**؛ المقاس محليًا
~15 على خلية مشتركة؛ نسخة 2vCPU الحالية تخفض العدد للنصف تقريبًا).
Mongo ‏~4 عمليات/طلب أصل بعد الكاش. WS: ‏15% بسوكيت، 800/نسخة WS
منفصلة. تخطيط عند ≤65% استخدام. كلفة الحوسبة: أسعار Cloud Run
Tier-1 instance-based الرسمية (0.000018$/vCPU-ث + 0.000002$/GiB-ث)،
عامل واجب 0.3 (متوسط الأسطول 30% من ذروته) — تقدير تخطيط يستبعد
egress وCDN وMongo وRedis.

| متزامنون | rps معروضة | rps أصل بعد CDN | نسخ تطبيق 1vCPU | Mongo ops/s | سوكيتات WS / نسخها | Redis ops/s تقدير | حوسبة $/شهر (واجب/ذروة24×7) | Infra لازمة |
|---|---|---|---|---|---|---|---|---|
| 10,000 | 980 | 610 | 16 | 2,439 | 1,500 / 3 | 1,830 | 252 / 841 | Cloud Run ≤50 + Redis صغير + CDN + Mongo M20–M30 |
| 100,000 | 9,804 | 6,098 | 157 | 24,392 | 15,000 / 27 | 18,294 | 2,476 / 8,252 | ~160 نسخة (أو 80×2vCPU) + Redis HA + CDN + Mongo M40–M50 وقراءات ثانوية للعامة |
| 1,000,000 | 98,039 | 60,980 | 1,564 | 243,922 | 150,000 / 268 | 182,940 | 24,661 / 82,204 | ~1,600 نسخة/متعدد مناطق + Redis Cluster + CDN tiered + Mongo sharded للكتابات + طبقة WS gateway منفصلة |

حساسية: تفكير 5ث يضاعف rps تقريبًا؛ إصابة CDN ‏80% تخفض الأصل
لـ~50%. عند 1M حتى pool الأرضي (2/نسخة) يطلب 3,128 اتصال Mongo —
sharding/طبقة أكبر إلزام لا خيار. الأرقام تتولد من
`scale_layer.capacity_table()` — غيّر الافتراضات هناك لا هنا.

## ٦. متبقٍّ (مالك/حي، مرتبًا)

1. Redis مُدار + سرّ `REDIS_URL` + `JOB_QUEUE_MODE=redis` +
   عامل طابور؛ تحقق staging بنسختين (شات عبر النسخ، قتل عامل
   أثناء job، سقوط Redis أثناء حمل) — المسارات الحقيقية مختبرة
   بوهمي فقط حتى الآن.
2. Cache Rule على CDN (قسم ٣) + تحقق `CF-Cache-Status` حيًا.
3. قياس معزول على عتاد بشكل الإنتاج (عميل منفصل) لضبط
   concurrency و`MAX_INFLIGHT_PER_WORKER` وrps/نسخة الحقيقي —
   قبله كل جدول قسم ٥ تخطيط لا وعد.
4. عند نمو فعلي: رفع `_MAX_INSTANCES` بالطبقات الموثقة في
   `cloudbuild.yaml` مع خفض pool ورفع طبقة Mongo بالتوازي؛
   فصل خدمة WS عند ~50k متزامن؛ قراءات ثانوية عند ضغط primary
   مقاس؛ sharding عند حد كتابات مقاس فقط.

## مصادر

- Cloud Run concurrency/autoscaling (سقف 1000، افتراضي 80×vCPU):
  https://docs.cloud.google.com/run/docs/about-concurrency
- Cloud Run pricing (instance/request-based، Tier-1):
  https://cloud.google.com/run/pricing
- Cloudflare CDN-Cache-Control وفصل TTL الحافة عن المتصفح:
  https://developers.cloudflare.com/cache/concepts/cdn-cache-control
- فخ s-maxage/proxy-revalidate الذي يعطل stale على Cloudflare:
  https://whoooop.co.uk/blog/stale-while-revalidate-cache-control
- حدود اتصالات Atlas لكل طبقة وsharding:
  https://www.mongodb.com/docs/atlas/reference/atlas-limits/
- Mongo: replication للقراءة وsharding للكتابات، الأخير أخيرًا:
  https://www.mongodb.com/company/blog/technical/mongodb-atlas-best-practices-part-3
- Redis: كاش/حدود ذرية/Streams مقابل Pub/Sub/hot keys:
  https://loustack.dev/system-design-redis-rate-limiting-circuit-breaker-scaling/
- Stateless/LB/autoscaling/backpressure كمنظومة واحدة:
  https://lofingo.com/blog/scaling-apis-for-millions-of-requests-332
- WebSocket عند الملايين: gateway + سجل جلسات + فان-آوت قنوات:
  https://www.beyondpixl.com/insights/websocket-scaling-real-time-design-that-survives-launch
- Google SRE: تدهور رشيق وload shedding قبل الانهيار:
  https://operun.versaroc.co.jp/en/articles/sre-handling-overload-20261204
