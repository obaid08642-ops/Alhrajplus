# دراسة التوسع العميقة — كيف تتحمل المنصات الكبيرة 100 ألف إلى ملايين المتزامنين، وأين نقف نحن

**التاريخ:** 2026-12-12 · **النطاق:** Alhrajplus (FastAPI + MongoDB + Redis + Cloud Run، إعلانات مبوبة متعددة الدول)
**المنهج:** مصادر متعددة — هندسة منشورة من المنصات نفسها حيث وُجدت (Meta، Amazon/AWS، eBay، OLX، Craigslist)، ووثائق رسمية (Google Cloud Run، Cloudflare، MongoDB، Redis)، ومنتديات/مستودعات مبرمجين (GitHub Discussions، Hacker News). كل ادعاء خارجي مربوط برابطه في قسم المصادر.
**حدود الصدق:** Noon وHaraj وDubizzle لا تنشر هندستها الداخلية تقريبًا؛ ما وُجد عنها تسويقي/صحفي وسُجّل كذلك، ولم يُخترع لها تصميم. أرقام Craigslist وeBay القديمة تاريخية وتُستخدم للنمط لا للسعة الحالية. ولا رقم سعة إنتاجي لنا مُثبت محليًا — انظر `PHASE2-SCALE-CLOSURE-AR.md`: السلم المحلي الصادق سقفه ~30–35 rps مختلطة على خلية 1.5 CPU مشتركة، ونموذج السعة افتراضه الأضعف (60 rps/نسخة 1vCPU) غير مقاس على عتاد إنتاج.

---

## ١. الخلاصة في صفحة واحدة

1. **لا منصة كبيرة «تتحمل» الحمل بطبقة واحدة.** النمط واحد عند الكل وبترتيب أثر ثابت: CDN يمتص القراءات العامة → كاش مشترك بحماية من الانهيار المتزامن (stampede) → خدمة عديمة الحالة تتوسع أفقيًا → بحث في فهرس مخصص لا في قاعدة البيانات → قاعدة بيانات تُحمى بالفهارس والنسخ القرائية وpool محسوب، والـsharding آخر خطوة لا أولها → عمل بطيء في طوابير → WebSocket في طبقة اتصال منفصلة → rate limit وload shed يرفضان مبكرًا ورخيصًا بدل الانهيار المتسلسل.
2. **نحن نملك أغلب الطبقات كودًا** (`scale_layer.py`: كاش async + إبطال O(1) بالجيل + singleflight + circuit breaker، rate limiter ذري بـLua، طابور Redis Streams بـack/DLQ، EventBus + presence؛ `scale_foundation.py`: TIERS محسوبة ومختبرة launch/growth/large، leader election بـlease، فصل أدوار api/ws/worker، جرد stateless). الفجوة ليست «لا يوجد كود» بل ثلاث فجوات من نوع آخر:
   - **فجوة تشغيل/مالك:** Redis الحقيقي غير موصول في النشر (`REDIS_URL` غير موجود في `--set-secrets` عمدًا)، قواعد CDN غير مفعّلة، توجيه العملاء لأصل WS لم يتم، ولا قياس staging معزول. بلا هذه، كل الطبقات تسقط لذاكرة كل نسخة: حد المعدل يتضاعف بعدد النسخ وفان-آوت الشات محلي.
   - **فجوة سقف تالية معروفة:** البحث الحالي regex على `search_blob` في Mongo + عدّ دقيق `count_documents` + fuzzy بسحب 4,000 مرشح وحساب RapidFuzz داخل عملية الـAPI. هذا أول ما ينكسر بعد طبقة large، وهو ما حلّته كل منصة مبوبة بفهرس بحث مخصص (OLX: Elasticsearch؛ eBay: Cassini؛ Craigslist: Sphinx بعد فشل MySQL full-text؛ Haraj: Sphinx حسب المصدر الوحيد المتاح).
   - **فجوة قياس:** لا observability حقيقية (لا OpenTelemetry/Prometheus/Sentry في `requirements.txt`؛ يوجد Server-Timing فقط)، فلا نستطيع إثبات أي رقم ولا رؤية أي طبقة تختنق أولًا في الإنتاج.
3. **المليون متزامن ليس «نفس التصميم ×10».** بنموذجنا المعلن (think 10ث، CDN يمتص ~38%): 100k متزامن ≈ 6,100 rps على الأصل ≈ 157 نسخة 1vCPU عند 60 rps واستخدام 65%، و~24k عملية Mongo/ث. المليون ≈ 61k rps أصل، ~1,560 نسخة، ~244k عملية Mongo/ث، 150k سوكيت. عندها تصبح إلزامية: خلايا (cells) حسب الدولة/المنطقة، بحث منفصل تمامًا، Mongo مُجزّأ أو مُقسّم وظيفيًا، وRedis cluster — وهي بالضبط نقطة تحول eBay/Amazon/Meta من «توسيع خدمة» إلى «تقسيم كل شيء».

---

## ٢. ماذا تفعل كل منصة فعلًا (بما نُشر، لا بما يُتخيل)

### Meta / Facebook — الكاش هو المنتج
- ورقة NSDI'13 «Scaling Memcache at Facebook»: مليارات الطلبات/ث على تريليونات العناصر، كاش look-aside يُملأ عند الطلب، والكتابة تحذف المفتاح (الحذف idempotent). ثلاث آليات ما زالت هي الدرس: **leases** (رمز واحد كل 10 ثوانٍ لكل مفتاح يمنع thundering herd وstale-set؛ خفّض ذروة استعلامات DB من 17k إلى 1.3k/ث في قياسهم)، **gutter pool** (~1% خوادم احتياطية تمتص سقوط خادم كاش بدل إعادة توزيع حمله على الناجين فينهارون تباعًا)، و**mcsqueal** (إبطال مدفوع من سجل التزام قاعدة البيانات نفسه، لا من كود التطبيق).
- TAO فوق MySQL: 99.8% قراءات في عينتهم، طبقات follower/leader للكاش، ونسخ تتأخر <1ث في 85% من الوقت — أي قبول صريح بتقادم محدود مقابل السعة.
- ZippyDB/Threads: مفاتيح تُجزّأ منطقيًا ثم تُرسم على shards فيزيائية، فيمكن رفع عامل التجزئة (resharding) بلا توقف حتى لو قفز الحمل 100×؛ ومتعدد المستأجرين بعزل قوي يسمح بنقل سعة فائضة بين الاستخدامات فورًا. الدرس: **التقسيم المنطقي قبل الفيزيائي** يجعل التوسع عملية تشغيل لا إعادة كتابة.

### Amazon — رفض العمل مبكرًا وحصر نطاق الانفجار
- Builders' Library: timeouts مشتقة من percentiles، retries بتراجع أسي + jitter وبميزانية (token bucket)، لأن خمس طبقات تعيد المحاولة 3 مرات ترفع حمل القاعدة 243×. إعادة المحاولة في طبقة واحدة فقط، وللعمليات idempotent فقط.
- Load shedding: رفض رخيص ومبكر حسب الأولوية لحماية الـgoodput؛ الطابور الطويل عملٌ يُنجز بعد أن ييأس العميل = هدر كامل.
- Dependency isolation/bulkheads: حصة concurrency محجوزة لكل تبعية حتى لا تستنزف تبعية بطيئة كل الخيوط.
- Cells + shuffle sharding: نسخة كاملة مستقلة لكل شريحة عملاء، وكل عميل يحصل على مجموعة عشوائية صغيرة من العمال (مثال Route 53: ‏4 من 2,048) فيصبح أثر عميل سامّ 1/28 بدل الكل. وstatic stability: مستوى البيانات يعمل بآخر إعداد معروف لو سقط مستوى التحكم.

### eBay — قسّم كل شيء، واجعل البحث نظامًا مستقلًا
- مبادئ Shoup: Partition Everything (وظيفيًا ثم أفقيًا على مسار الوصول الأساسي)، Async Everywhere، تجنب المعاملات الموزعة، كاش بحذر. قواعد بيانات مقسمة وظيفيًا (user/item/feedback/transaction…) ومجزأة بـmodulo على المفتاح، وطبقة وصول تخفي التجزئة.
- بحث Cassini مبني من الصفر لأن بحث التجارة مختلف: مخزون يتغير بسرعة، ترتيب يعتمد على البائع والمشتري (فالكاش شبه مستحيل)، وfacet + نص حر + سعر شامل الشحن في استعلام واحد. أرقام عرض K8s: ‏1.4 مليار إعلان نشط، ~300k QPS بحث، shards وaggregators على مستويين. الدرس المباشر لنا: **البحث ليس استعلام DB أسرع، بل نظام فهرسة وترتيب منفصل**، وحين يصبح الترتيب شخصيًا/سعريًا يموت كاش النتائج.

### OLX / Dubizzle — الأقرب لنا نموذجيًا
- OLX India (30M مستخدم نشط شهريًا، 2M إعلان نشط، 80k إعلان جديد/يوم حسب مدونتهم): بحث نصي حر على **Elasticsearch** مع typo tolerance وautocomplete وترتيب خاص، ونظام autosuggestion منفصل، و~150 microservice ولوغات بعشرات المليارات في ClickHouse، وEKS. لاحظ الترتيب: الفهرس المخصص جاء عند ملايين الإعلانات لا مليارات.
- Dubizzle Group: لا هندسة منشورة؛ المعلن تسويقيًا: «single tech stack» واحد عبر الجغرافيات مع وحدات توطين، ومستودع بيانات petabyte و3 مليارات حدث/شهر ونماذج AI كثيرة. القابل للاستخدام منه درس واحد فقط: **منصة واحدة متعددة الدول بوحدات توطين** — وهو ما نفعله بعزل الدول — ولا يُبنى عليه قرار سعة.

### Craigslist — البساطة نفسها طبقة توسع
- تاريخيًا (عروض مهندسيهم): Perl/mod_perl + memcached + MySQL مقسم عموديًا حسب الدور ثم أفقيًا، وبحث انتقل MySQL full-text → Sphinx → Sphinx معدّل، لأن full-text داخل DB «لا يتوسع» بنصهم. صفحات نصية خفيفة = بايتات أقل = كاش أرخص وسعة أعلى بفريق صغير. الدرس: **حجم الحمولة قرار سعة** (عندنا: تصغير الفئات 747KB→32KB كان أكبر مكسب مفرد)، وحماية قاعدة البيانات بالكاش أمامها قبل أي تجزئة.

### Haraj وNoon — فجوة نشر، لا فجوة وجود
- Haraj: المصدر الوحيد شبه التقني قصة مؤسس تذكر تطورًا من خادم واحد إلى load balancer + خوادم ويب + قاعدة بيانات + AWS وSphinx وNode.js، وحركة تقديرية ~9.9M زيارة/شهر و~325k زائر يومي (تقديرات طرف ثالث، لا أرقام رسمية). لا يُستنتج منها أكثر من: منافسنا المباشر وصل لعشرات/مئات الآلاف يوميًا بمعمارية تقليدية مملة + بحث Sphinx — أي أن سقفنا الحالي تصميميًا ليس دون السوق، والتشغيل والقياس هما الفارق.
- Noon: لا مصدر هندسي أولي وُجد (نتائج البحث تخلطه بـHackerNoon). أي كلام عن معماريته سيكون اختراعًا؛ يُعامل كمنصة تجارة إلكترونية بمخزون ودفع وشحن — عبء كتابة ومعاملات لا نملكه أصلًا (لا مدفوعات عندنا بقرار مالك) — فمقارنته بنا مضللة بنيويًا.

### Discord (للطبقة الحية فقط)
- بوابة WebSocket منفصلة عن الـAPI منذ اليوم الأول (Elixir/BEAM)، >12M متزامن و26M حدث/ث في أرقامهم المنشورة، والفان-آوت هو الخطر لا السوكيتات الخاملة. لا نحتاج Elixir؛ نحتاج نفس الفصل — وهو موجود عندنا تصميمًا (`SERVICE_ROLE=ws`) وغير مفعّل تشغيلًا.


---

## ٣. طبقة طبقة: الكبار × نحن × الفجوة × عتبة التحرك

| # | الطبقة | كيف يحلها الكبار | حالتنا في الكود | الفجوة الحقيقية | عتبة/مؤشر التحرك |
|---|---|---|---|---|---|
| 1 | CDN / حافة | أغلب القراءات العامة لا تصل الأصل؛ stale-while-revalidate وstale-if-error يمتصان الذروة وسقوط الأصل؛ request collapsing/tiered cache ضد herd؛ purge/invalidate بـtags | هيدرز مصححة (`split_cdn_headers`: متصفح max-age=0 + `CDN-Cache-Control` بـSWR وstale-if-error≥3600، والخاص/المصادق لا يُلمس)؛ صور على Cloudinary | **لا Cache Rules مفعّلة** — الهيدرز وحدها لا تكفي على Cloudflare للـHTML/API؛ ولا Cache-Tag/purge عند حذف إعلان مخالف/محظور (محتوى محذوف قانونيًا قد يبقى stale) | قبل أي حمل حقيقي: قاعدة تجعل `/api/listings*` و`/api/meta/*` وصفحات SEO مؤهلة، **بلا تجاهل query string** (الدولة فيه — تجاهله يكسر عزل الدول)، bypass عند Authorization/Cookie، وتفعيل Tiered Cache، وقياس `CF-Cache-Status` HIT% |
| 2 | كاش تطبيق | look-aside + leases ضد stampede/stale-set + gutter ضد سقوط الكاش + إبطال من سجل DB (Meta) | `AsyncCache`: singleflight، إبطال نطاق O(1) برفع جيل `listings:<cc>`، circuit breaker، holder واحد بـpool واحد، fallback ذاكرة | لا Redis موصول في النشر أصلًا؛ الإبطال بين النسخ يتقارب خلال TTL جيل 2ث (مقبول)؛ لا hot-key replication (مفتاح دولة/فئة ساخنة يضرب عقدة Redis واحدة)؛ لا gutter (سقوط Redis = كل النسخ تضرب Mongo معًا، breaker يخفف لا يمنع) | توصيل Redis شرط قبل >1 نسخة لحمل حقيقي؛ hot-key عند ملاحظة مفتاح واحد >~10% عمليات Redis |
| 3 | عديم الحالة + autoscale | أي نسخة تخدم أي طلب؛ الموسّع على CPU/concurrency/عمق طابور؛ max من ميزانية DB | JWT، وسائط Cloudinary، جرد stateless موثق، TIERS: launch ‏50×80=4,000 خانة، growth ‏200×80=16,000، large ‏500×80=40,000؛ middleware pure ASGI (لا BaseHTTPMiddleware) | افتراض 60 rps/نسخة **غير مقاس**؛ صورة الـAPI تحمل pandas/numpy/litellm/tokenizers (cold start أثقل وذاكرة أعلى لكل نسخة)؛ `server.py` ‏~43k سطر في عملية واحدة — كل نسخة تحمل كل شيء | قياس staging معزول (نسختان + Redis حقيقي) قبل إنفاق على طبقة؛ فصل صورة خفيفة للـAPI عن أعمال AI الثقيلة عند growth |
| 4 | بحث وفهرسة | فهرس مخصص دائمًا: ES (OLX)، Cassini (eBay)، Sphinx (Craigslist/Haraj)؛ autocomplete نظام منفصل؛ ترتيب وفلاتر داخل الفهرس | regex غير مُرسى على `search_blob` (لا يستخدم فهرسًا بفعالية) + `count_documents` دقيق في كل بحث + fuzzy بسحب 4,000 وثيقة وحساب RapidFuzz على event loop الـAPI + suggest بـregex أيضًا | **هذه الفجوة البنيوية الأولى.** عند مئات آلاف الإعلانات وبحث متزامن، regex+count+fuzzy هو عنق الزجاجة قبل عدد النسخ (موثق في TIERS نفسها) | البدء عند ~100–300k إعلان نشط أو بحث >~20% من rps الأصل أو p95 بحث >500ms — أيها أولًا. الخيارات في §٤ |
| 5 | قاعدة بيانات | فهارس أولًا، نسخ قرائية، تقسيم وظيفي، sharding أخيرًا وبمفتاح عالي التعدد غير رتيب؛ pool محسوب من سقف الاتصالات | ~236 فهرسًا عبر migration job أحادي، فهارس ساخنة مركبة (دولة/حالة/فئة/مدينة)، secondaryPreferred عند growth، pools محسوبة: Mongo عند سقف large ‏2,300/3,000 وRedis ‏7,200/10,000 | لا sharding ولا تصميم مفتاحه (صحيح الآن — مبكر)؛ pool ‏1/worker عند large يعني طابور انتظار عند الانفجار؛ `count_documents` منتشر (198 موضعًا في server.py) و`.skip()` في 25 موضعًا رغم وجود cursor pagination للإعلانات؛ لا أرشفة إعلانات منتهية خارج المجموعة الساخنة (درس Craigslist: archive منفصل) | sharding فقط عند تشبع كتابات primary مُقاس؛ مفتاح مرشح `{country_code, _id}` أو hashed على listing id — لا `created_at` رتيب. أرشفة/TTL للمنتهي قبل ذلك بكثير |
| 6 | طوابير / عمل غير متزامن | كل بطيء خارج مسار الطلب؛ طابور محدود + shed صريح؛ عمال يتوسعون بعمق الطابور؛ idempotent handlers لأن التسليم at-least-once | Redis Streams + consumer groups + ack + reclaim + DLQ + عامل منفصل (`cloudbuild-worker.yaml`)؛ fallback ذاكرة محدود بعدّادات shed | `JOB_QUEUE_MODE=off` في نشر launch الحالي؛ لا أولويات داخل الطابور (تنبيه سعر وتنظيف وسائط بنفس الوزن)؛ لا outbox معاملاتي عام — كتابة Mongo ثم enqueue ليست ذرية، فحادث بينهما يفقد fan-out صامتًا | تفعيل redis+worker مع Redis؛ outbox/change-stream relay عند أول حادث فقدان أو عند growth |
| 7 | WebSocket / حي | بوابة اتصال رفيعة منفصلة + سجل جلسات + نشر موجه؛ الخطر فان-آوت وreconnect storm لا عدد السوكيتات (Discord/Meta) | فصل ws مصمم (growth: ‏50×250=12,500 سوكيت؛ large: ‏100×500=50,000) + presence TTL + نشر موجه + bus shards=8 عند large + backoff إعادة اتصال | غير مفعّل: العملاء لم يُوجّهوا لأصل WS؛ كل نسخة ما زالت تشترك في كل shards (التجزئة لا تقلل الفان-آوت بعد — موثق في الكود)؛ Cloud Run: سوكيت = خانة concurrency لعمره + فوترة instance + قطع عند 3600ث حتمًا | تفعيل عند growth وقبل أن تزاحم السوكيتات خانات HTTP؛ عميل يعيد الاتصال بـbackoff+jitter وcursor استئناف إلزامي |
| 8 | Rate limit / load shed / تدهور | حدود لكل عميل تعزل المسيء؛ shed الأرخص أولًا وخدمة متدهورة (stale/عام) قبل الخطأ؛ 429/503 سريع + Retry-After؛ retries بميزانية وجitter؛ bulkheads لكل تبعية (Amazon/Google SRE) | shed بأولوية كتابة (post لم يُرفض مرة في سلم الحمل، القراءات تُرفض أولًا)، Retry-After مهتز 1–3ث، rate limiter ذري مشترك، سلم تدهور موثق، feature flags/site controls موجودة | حدود المعدل بلا Redis تتضاعف بالنسخ؛ لا criticality منتشرة عبر الاستدعاءات الداخلية (بحث/توصيات/تحليلات بنفس أولوية النشر داخل العملية)؛ لا client-side adaptive throttling في التطبيق؛ لا bulkhead لتبعيات خارجية (Cloudinary/LLM/بريد) — بطؤها يستهلك خانات API | Redis أولًا؛ bulkheads وtimeouts صريحة لكل تبعية خارجية قبل growth؛ وضع «ذروة» مسبق التعريف (إطفاء توصيات/تحليلات فورية) قبل أول حدث تسويقي كبير |
| 9 | عزل نطاق الانفجار | cells حسب شريحة، shuffle sharding، static stability، نشر تدريجي cell-by-cell (Amazon)؛ عزل مستأجرين (Meta) | عزل دول منطقي صارم في البيانات والكاش (`listings:<cc>`) — أساس خلية جاهز بالصدفة التصميمية الصحيحة | بنية واحدة لكل الدول: دولة ساخنة أو نشر سيئ يضرب الكل؛ منطقة Cloud Run واحدة؛ لا canary/تقسيم حركة موثق | خلايا دولة/منطقة عند ~100k متزامن مستدام أو أول حادث دولة-واحدة-تُسقط-الكل؛ قبلها: نشر تدريجي بنسب حركة على الأقل |
| 10 | قياس وتشغيل | SLO/error budget، تتبع موزع، لوغات مركزية قابلة للبحث، تنبيه على أعراض لا أسباب؛ OLX: ‏ClickHouse لعشرات مليارات اللوغات | Server-Timing، readiness حقيقي، عدّادات shed/queue في الكود، اختبارات scale ‏52+ وsmoke ‏756/756 | **لا tracing/metrics/errors مركزي** — بلا قياس، كل قرار طبقة تخمين؛ لا dashboard سعة (rps/نسخة، HIT% CDN، pool wait، عمق طابور، lag نسخ) | قبل growth حتمًا: OpenTelemetry أو ما يعادله + مقاييس الطبقات العشر + تنبيهات shed/pool/queue. هذا أرخص بند وأعلاه عائدًا |

---

## ٤. قرار البحث — الخيارات بلا إخفاء

البحث هو القرار الوحيد الذي لا يمكن تأجيله حتى ينكسر، لأن مزامنة فهرس وبناء ترتيب عربي (تطبيع، لهجات، مرادفات — موجودة عندنا في `search_blob` وtaxonomy) عمل أسابيع لا أيام.

| الخيار | ما هو | يناسبنا لأن | ضده |
|---|---|---|---|
| **Atlas Search** | Lucene مُدار داخل Atlas (mongot)، مزامنة تلقائية بـchange streams، `$search` داخل aggregation، fuzzy/autocomplete/facets | لا خط مزامنة نبنيه، لا خدمة جديدة نشغلها، يبقى عزل الدولة فلترًا في الاستعلام، والترتيب والفلترة في مكان واحد | مربوط بـAtlas (لا يعمل on-prem)، يستهلك موارد الكلاستر ويحتاج عقد بحث مخصصة عند الحجم، تحكم أقل في التحليل العربي |
| **Typesense / Meilisearch** | محرك بحث فوري مفتوح المصدر، typo tolerance مدمج، بلا رسم لكل استعلام (نقاش HN: Algolia يُفوتر لكل ضغطة مفتاح في autocomplete) | رخيص عند حجم استعلام عالٍ، سريع جدًا للـtypeahead، استضافة ذاتية | خط مزامنة Mongo→فهرس علينا (outbox/change stream + إعادة فهرسة)، Typesense يريد الفهرس في RAM، خدمة إضافية تُشغّل وتُنسخ احتياطيًا |
| **Elasticsearch/OpenSearch مُدار** | ما تستخدمه OLX فعليًا عند ملايين الإعلانات | أعمق تحكم (analyzers عربية، ترتيب، facets)، مثبت في المبوبات | أثقل تشغيلًا وكلفة، وضبطه مهارة قائمة بذاتها؛ مبالغة قبل ملايين الإعلانات |
| **البقاء على regex + تحسينات** | فهرس نصي `$text`، عدّ تقريبي/مكاش، إخراج fuzzy لعامل، إلغاء count الدقيق من مسار البحث | صفر بنية جديدة | سقف معروف وقريب؛ `$text` الأساسي ليس Lucene بنص Mongo نفسها؛ يؤجل القرار لأسوأ وقت (أثناء النمو) |

**التوصية (قرار المالك):** Atlas Search أولًا إن كنا على Atlas فعلًا — أسرع طريق لفهرس حقيقي بلا خط مزامنة — مع إبقاء واجهة بحث داخلية واحدة (`search_engine.py`) بحيث يمكن الاستبدال بـTypesense/ES لاحقًا دون لمس المسارات. وبالتوازي فورًا وبلا انتظار: إخراج fuzzy من عملية API، وعدّ تقريبي أو مكاش لنتائج البحث، لأن هذين يخنقان قبل الفهرس نفسه.

## ٥. خريطة الطريق بالعتبات لا بالتواريخ

1. **قبل حمل حقيقي (launch صادق):** Redis مُدار + سر `REDIS_URL` + `JOB_QUEUE_MODE=redis` + نشر worker؛ قواعد CDN + Tiered Cache + قياس HIT%؛ observability أساسية؛ قياس staging معزول يستبدل افتراض 60 rps برقم مقاس؛ اختبارات قتل (قائد أثناء عمل، Redis تحت حمل، عامل أثناء job).
2. **عند ~10k متزامن (growth كما في TIERS):** فصل WS فعليًا بتوجيه العملاء، secondaryPreferred، migration job، bulkheads للتبعيات الخارجية، وضع ذروة مسبق التعريف، صورة API خفيفة.
3. **عند 100–300k إعلان نشط أو بحث خانق:** فهرس بحث مخصص (§٤) + autocomplete منه، أرشفة المنتهي، عدّ تقريبي، إلغاء skip المتبقي في المسارات الساخنة.
4. **عند ~100k متزامن مستدام:** Redis HA/cluster، Mongo M40–M50 ومراجعة pool-1، خلايا دولة/منطقة تدريجيًا بدءًا بأكبر دولة، نشر canary، outbox رسمي.
5. **نحو المليون:** تقسيم وظيفي + sharding بمفتاح مصمم من أنماط الاستعلام المقاسة، بحث مُجزّأ، بوابة WS مستقلة تمامًا عن Cloud Run إن لزم، وفريق تشغيل — عندها المشكلة تنظيمية بقدر ما هي تقنية (OLX: ‏150 خدمة؛ eBay: آلاف قواعد البيانات المنطقية).

## ٦. ما لا نفعله — دروس سلبية من نفس المصادر

- لا microservices الآن: OLX وصلت 150 خدمة بعد 30M مستخدم، لا قبلهم؛ وDiscord أبقت API مونوليث Python وفصلت البوابة فقط. فصلنا الحالي (api/ws/worker من صورة واحدة) هو الحجم الصحيح.
- لا sharding مبكر: كل مصدر يجعله آخر خطوة؛ مفتاح خاطئ أغلى خطأ في Mongo.
- لا retries بلا ميزانية في العميل أو الخادم: آلية الانهيار المتسلسل الأولى عند Amazon وGoogle.
- لا كاش نتائج بحث شخصية/سعرية: درس Cassini — كاش الصفحات العامة والفئات، لا الترتيب.
- لا أرقام سعة بلا قياس معزول: سقف الخلية المحلية ليس سقف نسخة، وافتراض 60 rps يبقى افتراضًا حتى يُقاس.

---

## المصادر

**منصات (أولي/هندسي):**
- Meta — Threads/ZippyDB resharding: https://engineering.fb.com/2023/12/19/core-infra/how-meta-built-the-infrastructure-for-threads/
- Meta — ZippyDB: https://engineering.fb.com/2021/08/06/core-infra/zippydb/
- Meta — Memcache leases/gutter/mcsqueal (شرح ورقة NSDI'13): https://w0rxbend.github.io/saltmere/articles/sys-patterns/2026-08-15-scaling-memcache-facebook/
- Amazon — Dependency isolation/bulkheads: https://aws.amazon.com/builders-library/dependency-isolation/
- Amazon/AWS — Cells + shuffle sharding: https://builder.aws.com/content/3KAtNplsVR29VPXsUs6oK2BSpVe/shrinking-the-blast-radius-cell-based-architecture-and-shuffle-sharding-on-aws
- eBay — Cassini search architecture: https://0.comy.workers.dev:443/https/ceur-ws.org/Vol-2311/paper_14.pdf
- eBay — Search on K8s (1.4B listings, 300K QPS): https://github.com/lucgiang-work/kubecon19-NA/raw/refs/heads/master/slides/ebay-search-on-k8s-mohnish-kodnani-yashwanth-vempati-ebay.pdf
- eBay — مبادئ المعمارية: https://highscalability.com/ebay-architecture/
- OLX — Free text search / Elasticsearch: https://tech.olx.in/free-text-search-at-olx/
- OLX — بنية تحتية وخدمات: https://tech.olx.in/category/infrastructure/
- Craigslist — MySQL and Search (Sphinx): https://www.slideshare.net/slideshow/mysql-and-search-at-craigslist/1357206
- Dubizzle Group (تسويقي، لا هندسي): https://www.dubizzlegroup.com/?p=11695
- Haraj (قصة مؤسس، مصدر تقني وحيد): https://www.founderstale.com/yousef-al-rasheedi-from-haraj-to-aqar-building-saudi-arabias-everyday-marketplaces/
- Discord — بوابة Elixir: https://elixir-lang.org/blog/2020/10/08/real-time-communication-at-scale-with-elixir-at-discord/

**وثائق رسمية:**
- Cloud Run WebSockets: https://cloud.google.com/run/docs/triggering/websockets
- Cloud Run concurrency: https://docs.cloud.google.com/run/docs/about-concurrency
- Cloudflare revalidation/SWR: https://developers.cloudflare.com/cache/concepts/revalidation
- Cloudflare invalidate vs purge: https://developers.cloudflare.com/api/python/resources/cache/methods/invalidate
- MongoDB Atlas Search/Lucene: https://www.mongodb.com/resources/basics/databases/database-search
- Redis Streams vs Pub/Sub: https://redis.io/docs/staging/arch-test/develop/patterns/messaging/streams-vs-pubsub/

**مبرمجون/منتديات:**
- FastAPI workers على GitHub: https://github.com/fastapi/fastapi/discussions/7439 و https://github.com/fastapi/fastapi/discussions/7178
- بحث وفوترة لكل استعلام (HN): https://news.ycombinator.com/item?id=28838583
- Google SRE — Handling Overload (ملخص): https://synchronium.github.io/software-architecture-wiki/sources/site-reliability-engineering.html
- طوابير وعدالة وbackpressure: https://developmentradio.dev/guides/queue-fairness-backpressure/

**داخلي:** `docs/PHASE2-SCALE-CLOSURE-AR.md`، `docs/SCALING-DEEP-2026-12-12-AR.md`، `backend/scale_layer.py`، `backend/scale_foundation.py`، `backend/search_engine.py`، `cloudbuild.yaml` / `cloudbuild-ws.yaml` / `cloudbuild-worker.yaml`.
