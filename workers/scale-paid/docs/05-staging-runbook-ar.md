# Runbook تجهيز Staging المدفوع — خطوات نايف بالضغطات (2026-12-23)

> أسماء القوائم بالإنجليزية كما تظهر في لوحة Cloudflare. لو اختلف اسم زر عند التنفيذ، توقف وصوّر الشاشة — لا تخمّن في خطوات دفع/حذف.
> الترتيب إلزامي: حدود إنفاق قبل أي اشتراك، وstaging قبل production، وk6 قبل الإعلانات.
> نموذج مباشر فقط: لا مدفوعات/ضمان/شحن في أي خطوة هنا.

## 0) الأسعار المؤكدة اليوم (قبل الضغط على أي اشتراك)
| الخطة | السعر | ملحوظة |
|---|---:|---|
| Workers Paid (للحساب كله) | **5$/شهر حد أدنى** + تجاوزات | يشمل Workers/Pages Functions/KV/Hyperdrive/Durable Objects بحدود مضمّنة |
| Zone Pro (لكل دومين) | **25$/شهر** أو 20$/شهر بالدفع السنوي (240$/سنة) | WAF موسّع + 10 قواعد Rate Limiting |
| Zone Business (لكل دومين) | **250$/شهر** أو 200$/شهر سنويًا (2,400$/سنة) | 15 قاعدة + Waiting Room + SLA 100% — لا تشترِه قبل حركة حقيقية |
| R2 تخزين | 0.015$/GB-شهر حاليًا، **0.0185$ للاشتراكات الجديدة من 2027-01-01** | نموذج التكلفة يستخدم السعر الأعلى احتياطًا |
التفاصيل والمصادر: docs/01 + docs/07. الأسعار قبل الضريبة وقابلة للتغيير — راجع شاشة التأكيد قبل الدفع.

## 1) حدود الإنفاق والتنبيهات (قبل الاشتراك)
1. لوحة Cloudflare ← اختر الحساب ← **Billing** ← **Spend Management**.
2. صف **Workers** ← **Edit the spending limit** ← اكتب حدًا شهريًا (Monthly limit USD) ← **Save limit** ← تأكد أن الحالة **On**.
3. كرر لصف **Durable Objects** بحد منفصل. (الحد على مستوى الحساب والمنتج، لا لكل Worker، ولا يشمل R2/D1/KV/Queues.)
4. تنبيهات البريد: حدّ اللوحة لا يضيف بريدًا تلقائيًا — أضف `notification_email` عبر cf CLI/API (خطوة وكيل، لا تكتب أي توكن في الشات) حتى يصلك تنبيه 80%/100%.
5. **Billing ← Billable Usage** ← فعّل Budget alerts عند 50%/80%/100% من ميزانية الشهر التي تحددها أنت.
⚠️ لو تجاوز إنفاق الدورة الحالية الحد الذي تكتبه، قد يتوقف المنتج فورًا (خطأ 1103) — اختر حدًا فوق المتوقع لا تحته.

## 2) اشتراك Workers Paid
1. **Workers & Pages** ← **Plans** (أو **Manage account ← Billing ← Subscriptions** إن ظهرت هناك).
2. اختر **Workers Paid** ← راجع السعر 5$/شهر ← أدخل وسيلة الدفع بنفسك ← **Subscribe/Confirm**.
3. صوّر شاشة النجاح/الفاتورة للوكيل (بدون أرقام بطاقة).

## 3) خطة الدومين Pro (عند ربط الدومين الفعلي فقط)
1. اختر الدومين من الصفحة الرئيسية للحساب ← **Overview** ← **Change plan** (أو **Plans**).
2. اختر **Pro** ← شهري 25$ أو سنوي 20$/شهر ← **Continue** ← تأكيد الدفع.
3. لا ترقِّ إلى Business إلا بقرار منفصل عند حملات كبيرة/حاجة Waiting Room.

## 4) إنشاء قواعد D1 (26 قاعدة staging)
لكل اسم في `config/wrangler.staging.example.toml` (alhraj-global-staging، alhraj-eg-0..7-staging، alhraj-sa-0..3، alhraj-ae-0..1، alhraj-kw-0، alhraj-qa-0، alhraj-bh-0، alhraj-om-0، وalhraj-search-{eg,sa,ae,kw,qa,bh,om} — كلها بلاحقة ‎-staging):
1. **Storage & databases ← D1 SQL Database ← Create database** ← الاسم بالضبط ← **Create**.
2. انسخ **Database ID** الظاهر وأرسله للوكيل (المعرّف ليس سرًا) ليضعه مكان `REPLACE_*_ID`.
3. داخل كل قاعدة ← **Settings** ← فعّل **Read replication** إن ظهر الخيار (القراءة الموزعة تعمل فقط مع Sessions API في الكود).
تكرار 26 مرة ممل — البديل: الوكيل ينشئها بـ wrangler بتوكن محدود الصلاحية تضعه أنت في الخزنة الآمنة، لا في الشات.

## 5) R2 + KV
1. **Storage & databases ← R2 Object Storage ← Create bucket**: أنشئ `alhraj-media-staging` (Standard) و`alhraj-media-archive-staging` (اختر **Infrequent Access** إن ظهرت كخيار طبقة).
2. داخل bucket الوسائط ← **Settings ← Custom Domains ← Connect Domain** ← دومين وسائط staging ← **Continue/Connect** (لا تستخدم r2.dev للإنتاج).
3. **Storage & databases ← KV ← Create namespace** ← `alhraj-config-staging` ← انسخ الـ ID للوكيل.

## 6) Queues + DLQ
**Workers & Pages ← Queues ← Create queue** ثلاث مرات: `alhraj-index-staging`، `alhraj-notify-staging`، `alhraj-media-staging`، وثلاث DLQ: نفس الأسماء + `-dlq`. عند إنشاء كل طابور رئيسي اختر احتفاظ رسائل حتى 14 يومًا إن ظهر الخيار (المدفوع). الـ DLQ بلا مستهلك عمدًا: تراقب عمقه وتعيد التشغيل يدويًا بعد الفحص.

## 7) الأسرار والمتغيرات (لا تُكتب في الكود/الشات أبدًا)
1. **Workers & Pages** ← اختر Worker الـ staging ← **Settings ← Variables and Secrets ← Add**.
2. لكل سر في docs/06: الاسم بالضبط، القيمة من عندك، اختر **Encrypt/Secret** ← **Deploy/Save**.
3. المتغيرات العادية (APP_ENV=staging إلخ) تأتي من wrangler vars — لا تكررها يدويًا.
4. `FEATURE_CALLS/FEATURE_PUSH` تبقى `off` حتى تُدخل أسرارها؛ env-guard يوقف التشغيل لو فُعّلت بدونها (fail-closed مقصود).

## 8) Cache Rules + WAF (على دومين staging ثم production)
1. الدومين ← **Caching ← Cache Rules ← Create rule**: طبّق القواعد الخمس في `config/cache-waf-rules-ar.md` بالترتيب ← **Deploy**.
2. الدومين ← **Security ← WAF ← Rate limiting rules ← Create rule**: قواعد auth/publish/search/chat هناك ← **Deploy**.
3. **Caching ← Configuration**: فعّل **Tiered Cache** و**Early Hints** إن ظهرا.

## 9) بوابة الحمل k6 عند ضعف الذروة (قبل أي إعلان)
1. تأكد أن staging يعمل وبياناته تجريبية (نشر k6 ينشئ إعلانات probe).
2. الوكيل يشغّل: `k6 run -e BASE_URL=<staging> -e TIER=1m load/k6-2x-peak.js` (السكريبت يرفض أي دومين غير staging).
3. النجاح = أخطاء <1% وp95 داخل العتبات + DLQ فارغ + مراجعة D1 rows_read + شات WebSocket (`load/k6-ws-chat.js`) دون حرق DO duration أثناء الخمول (Hibernation).
4. أي فشل = لا إعلانات حتى الإصلاح وإعادة القياس. أرقام المحلي في results/ لا تغني عن هذه البوابة.

## 10) التراجع Rollback (عند حادث)
| الطبقة | الخطوات |
|---|---|
| Worker | **Workers & Pages** ← الـ Worker ← **Deployments** ← نقاط **⋯** بجانب آخر نسخة سليمة ← **Rollback** ← أكّد واكتب السبب. (آخر 100 نسخة فقط؛ لا يرجع بالبيانات.) |
| Pages (الواجهة) | **Workers & Pages** ← مشروع Pages ← **Deployments** ← **⋯** بجانب النشر السليم ← **Rollback to this deployment** ← تأكيد. |
| D1 | Time Travel: حتى 30 يومًا في المدفوع. **قبل** الاستعادة سجّل الـ bookmark الحالي (الوكيل: `wrangler d1 time-travel info`) — الاستعادة تستبدل القاعدة كلها وتلغي ما كُتب بعد اللحظة المختارة. جرّب أولًا على قاعدة تجريبية، ولا تستعد قاعدة دولة كاملة لقرار سريع. |
| Queues | **Workers & Pages ← Queues** ← الطابور ← **Pause** عند تسمم الرسائل، افحص DLQ، ثم **Resume** بعد الإصلاح. لا تحذف الطابور. |
| كاش | الدومين ← **Caching ← Configuration ← Purge Everything** عند كاش خاطئ واسع (يبطئ مؤقتًا)؛ الأفضل purge لروابط محددة من نفس الشاشة. |
| مفاتيح إيقاف | KV CONFIG: `KILL_PUBLISH=on` / `KILL_SEARCH_HEAVY=on` عبر **Storage & databases ← KV** ← namespace ← تعديل القيمة — دون نشر كود. |
| إنفاق منفلت | **Billing ← Spend Management**: اخفض حد Workers/DO أو أوقفه؛ تذكّر أنه يوقف المنتج على مستوى الحساب كله. |
ترتيب الحادث: مفاتيح إيقاف ← Rollback كود ← إيقاف طوابير ← purge كاش ← Time Travel أخيرًا وبقرار صريح منك.

## خطوات مالك فقط (لا يستطيع الوكيل تنفيذها)
الدفع/الاشتراكات، إدخال الأسرار وقيمها، اختيار ميزانية التنبيهات، ربط الدومين وDNS، قرار Business، قرار استعادة D1، وأي توكن يوضع في الخزنة الآمنة لا في الشات.
