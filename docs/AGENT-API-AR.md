# واجهة بحث الوكلاء وصفحات إجابة الشراء المحلية (SEO S4)

> النطاق: بحث عام للقراءة فقط لوكلاء الذكاء الاصطناعي ينتهي برابط
> إعلان، وصفحات إجابة شراء محلية («أرخص/أفضل X في مدينة») بحقائق
> حية مؤرخة، وسياسة زواحف AI مع أداة فحص سجلات الوصول.
> **لا دفع ولا إتمام شراء ولا احتجاز مال في أي مسار هنا** — المنصة
> لا تحتجز أموالًا، والتواصل والاتفاق يتم على صفحة الإعلان مباشرة
> بين البائع والمشتري.

## 1) بحث الوكلاء HTTP

```
GET /api/agent/search?q=كامري&country_code=SA&category=cars&city=الرياض
    &min_price=30000&max_price=90000&sort=price_asc&limit=20
```

| المعامل | القيم | ملاحظة |
|---|---|---|
| `q` | نص ≤120 حرفًا | بحث عربي مُطبَّع (search_blob) |
| `country_code` | SA/AE/KW/QA/BH/OM/EG | دولة واحدة بالضبط لكل طلب؛ رمز غير مدعوم = **400**، لا تُعاد دولة أخرى أبدًا. الغياب = SA |
| `category` | مفتاح فئة (cars/phones/realestate…) | اختياري؛ مفتاح غير معروف = **400** لا نتيجة فارغة صامتة |
| `city` | اسم مدينة داخل الدولة أو معرّف عقدتها (`sa-ruh`) | اختياري |
| `min_price`/`max_price` | أرقام ≥0 | `min>max` = 400؛ الترشيح بالسعر يستبعد المجاني/عند الطلب |
| `sort` | `newest` (افتراضي) / `price_asc` / `price_desc` | ترتيب السعر فوق أسعار معلنة حقيقية بعملة السوق فقط (لا مزادات ولا عملة أجنبية) |
| `limit` | 1–50 (افتراضي 20) | |
| `cursor` | `next_cursor` من الرد السابق | لترتيب `newest` فقط؛ مع ترتيب سعر أو قيمة غير صالحة = **400** |
| `lang` | ar/en/ur/hi/bn/fr | يُستخدم فقط إن وُجدت ترجمة موثقة للإعلان |

الرد: `{items, count, country_code, sort, read_only, next_cursor,
has_more}`. كل عنصر يحمل `url` القانوني لصفحة الإعلان (نقطة
الانتهاء الوحيدة)، و`price_text_ar` الصادق حسب نمط السعر
(مجاني/عند التواصل/رقم)، و`updated_at`، و`availability: active`.

**الخصوصية ثابتة:** لا رقم هاتف، لا بيانات بائع خاصة، لا سعر
احتياطي للمزاد (`reserve_price`)، لا بريد، لا أعلام إشراف — نفس
تجريد التغذية العامة `/api/discovery/listings` بالضبط، لأن بحث
الوكلاء وMCP يشتركان في تنفيذ واحد (`_agent_search`).

**حد المعدل العادل:** 60 طلب/دقيقة لكل IP افتراضيًا
(`RATE_LIMIT_AGENT`) يشمل `/api/agent/search` و`/api/mcp`
و`/api/discovery/listings`. كل رد يحمل `X-RateLimit-Limit` و
`X-RateLimit-Remaining`؛ عند التجاوز 429 مع `Retry-After`.

اكتشاف آلي: `/openapi.json` (مسار `/agent/search` + `x-rate-limit`)،
`/.well-known/api-catalog`، `/docs/api`، `/llms.txt` و`/llms-full.txt`.

## 2) MCP (موجود في الحزمة، وُسّع في S4)

`POST /api/mcp` — JSON-RPC streamable-HTTP، بلا مصادقة، للقراءة فقط:

- `search_public_listings`: `query` (إلزامي) + `country_code` +
  `category` + `city` + `min_price` + `max_price` +
  `sort` (`newest|price_asc|price_desc`) + `limit` (1–10).
  دولة غير مدعومة = خطأ صريح، لا بديل صامت.
- `get_public_listing`: `listing_ref` (id أو slug) + `country_code`.

```json
{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{
  "name":"search_public_listings",
  "arguments":{"query":"كامري","country_code":"SA","category":"cars",
               "sort":"price_asc","limit":5}}}
```

بطاقة الخادم: `/.well-known/mcp/server-card.json`. لا أدوات كتابة:
لا رسائل، لا عروض، لا مزايدة، لا دفع، لا حسابات.

## 3) صفحات إجابة الشراء المحلية

```
GET /answer/{cheapest|best}/{city_id}/{category}
GET /api/seo/answer?kind=cheapest&city_id=sa-ruh&category=cars
```

- العنوان بلهجة السوق من تسمية الفئة (`جوالات` SA / `موبايلات` EG):
  «أرخص موبايلات في القاهرة».
- المحتوى من البيانات الحية فقط: جملة إجابة مؤرخة (أرخص إعلان
  معلن وسعره)، كبسولة حقائق (العدد، نطاق/وسيط السعر من إعلاناتنا،
  تاريخ التحديث)، وأعلى الإعلانات مرتبة (الأقل سعرًا / الأكثر
  مشاهدة) بروابطها. لا حشو كلمات ولا نص قالب مكرر.
- **«أفضل» بلا ادعاء جودة:** المنصة لا تصنّف جودة الإعلانات، لذا
  تُعرض الأكثر مشاهدة ومُسماة كذلك صراحة في الصفحة.
- **بوابة جودة** (نفس محرك هبوط S3): ≥8 إعلانات + ≥3 بائعين +
  كبسولة حقائق محلية مميزة؛ «أرخص» يشترط أيضًا ≥5 إعلانات بسعر
  معلن بعملة السوق. تحت البوابة: 200 `noindex,follow` وخارج
  الروابط الداخلية؛ صفر مخزون: البوت 404+noindex والإنسان حالة
  فارغة. قابلة للضبط بـ`SEO_LANDING_MIN_ANSWER_CHEAPEST` إلخ.
- **عزل دولة تام:** عقدة المدينة تثبّت الدولة والعملة؛ لا خلط.
- الوظائف (رواتب) والخدمات (فترات تسعير مختلطة) مستبعدتان: لا
  إجابة «أرخص» صادقة لهما، فلا تُصنع صفحة.
- روابط داخلية من صفحة مدينة×فئة فقط عندما تجتاز صفحة الإجابة
  بوابتها (لا يتامى ولا روابط رقيقة). ليست في sitemap بعد —
  الاكتشاف عبر الروابط الداخلية وllms؛ إضافتها للـsitemap تحتاج
  تجميعًا بنفس بوابة S3 وتُقاس بعد أول بيانات حية.
- واجهة الإنسان (SPA) مبنية (إغلاق S4): `AnswerPage` كسولة التحميل
  على نفس المسار تستهلك `/api/seo/answer` (نفس الاستعلام والكبسولة
  والبوابة والترتيب كنسخة البوت)، fail-closed `noindex` عند
  التحميل/الخطأ، ورابط الشقيقة فقط إن اجتازت بوابتها.

## 4) سياسة زواحف AI والتحقق منها

قراران منفصلان كما في الخطة:

- **استرجاع/بحث/جلب بطلب المستخدم — مسموح دائمًا** على الصفحات
  العامة: `OAI-SearchBot`, `ChatGPT-User`, `PerplexityBot`,
  `Perplexity-User`, `Claude-SearchBot`, `Claude-User`,
  `Googlebot`, `Bingbot`, `Applebot`, `DuckDuckBot`,
  `DuckAssistBot`, `Amazonbot`, `YouBot`, `MistralAI-User`,
  `Meta-ExternalFetcher`. المسارات الخاصة (حساب/محادثة/محفظة/
  إدارة/بحث) محظورة في كل مجموعة.
- **تدريب — محظور حاليًا** (`Content-Signal: ai-train=no,
  search=yes, ai-input=yes`): `GPTBot`, `ClaudeBot`, `anthropic-ai`,
  `Google-Extended`, `Applebot-Extended`, `CCBot`, `Bytespider`,
  `cohere-ai`, `Meta-ExternalAgent`.
  **قرار المالك النهائي بشأن التدريب ما زال معلّقًا (S0/S4)**؛
  الوضع المنفذ الآن هو المنع. قلب القرار تغيير كود منسّق
  (`TRAINING_BOTS` + Content-Signal + مُتحقق robots المخصص معًا) —
  تعديل robots من لوحة الإدارة وحده لا يستطيع توسيع الوصول،
  بالتصميم.
- حظر الاسترجاع في WAF/Cloudflare خارج الكود: يجب التأكد في لوحة
  CDN أن زواحف الاسترجاع غير محظورة (قوائم البوتات الجاهزة تحظرها
  أحيانًا) — بند مالك/نشر، يُثبت بسجلات الوصول أدناه لا بالافتراض.

التحقق المبرمج:

```bash
# تدقيق نسخة robots.txt ضد السياسة (استرجاع مسموح عامًا/محظور خاصًا،
# تدريب محظور)
python3 tools/check_crawler_logs.py --robots robots.txt

# أدلة وصول الاسترجاع من سجلات الوصول (تصدير الاستضافة/CDN عند المالك):
# صيغ combined وJSON، تقارير لكل بوت + من لم يصل أبدًا + تدريب خُدم 200
python3 tools/check_crawler_logs.py access.log
zcat access.log.gz | python3 tools/check_crawler_logs.py - --strict
```

`--strict` يفشل (exit 1) إن غاب بوت استرجاع أساسي
(OAI-SearchBot/PerplexityBot/Claude-SearchBot/Googlebot/Bingbot)
أو خُدم بوت تدريب بمحتوى 200 رغم `ai-train=no` (robots.txt
استشاري، فوجوده دليل يُراجع في WAF).

## 5) غير المُتحقق حيًا بعد

- وصول زواحف الاسترجاع فعليًا (سجلات حية عند المالك/النشر).
- إدراج صفحات الإجابة في sitemap وقياس استشهاد AI (قائمة أسئلة
  الشراء الشهرية) — شريحة القياس/الواجهة الموازية.
