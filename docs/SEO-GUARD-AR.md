# حارس SEO — SEO S1 slice C

عقود الزحف والفهرسة كانت موزعة بين `backend/server.py` و
`backend/seo_surfaces.py` و `frontend/public/index.html` بلا أي فحص
يمنع كسرها بصمت (روبوت تدريب يُسمح له فجأة، `llms-full.txt` يختفي،
`sameAs` غير موثّق يبقى منشورًا). الحارس فحص ساكن على شجرة الريبو
بنفس نمط حارس التوصيل (`tools/check_wiring.py`): كل فحص له اسم،
وأي كسر يخرج بـ exit غير صفري ويُسمّي العقد المكسور.

```bash
python3 tools/check_seo_guard.py                 # فحص (يفشل عند كسر أي عقد)
python3 tools/check_seo_guard.py --list          # جرد ونتائج بلا فشل
python3 -m unittest tools.test_check_seo_guard   # اختبارات الحارس
```

## ما الذي يفحصه (32 فحصًا مسمّى)

- **robots** (`robots.*`): روبوتات الاسترجاع/البحث
  (OAI-SearchBot، ChatGPT-User، Claude-SearchBot، PerplexityBot)
  مسموحة `Allow: /`؛ روبوتات التدريب (GPTBot، ClaudeBot،
  Google-Extended، anthropic-ai، Applebot-Extended) محظورة
  `Disallow: /` فقط — بما يطابق `Content-Signal: ai-train=no`؛
  المسارات الخاصة (`/admin`، `/api/`، `/chat`، `/profile`،
  `/settings`، `/wallet`، `/notifications`، `/auth/`) محظورة؛
  وسطر `Sitemap:` موجود. يُفهم البناء الحرفي والحلقات على
  tuples الروبوتات وقواميس `{bot: directive}` ونداءات المساعدات.
- **llms** (`llms.*`): روتا `/llms.txt` و `/llms-full.txt`
  موجودتان (روت أو ملف ثابت)، ونص llms يذكر الدول السبع كلها
  (SA AE KW QA BH OM EG — بالرمز أو الاسم أو بتكرار سجلّ الدول)
  ويذكر `sitemap.xml`.
- **BOT_UAS** (`bot_uas.coverage`): نمط تعرّف الزواحف يغطي
  الرموز المطلوبة (googlebot، bingbot، duckduckbot،
  facebookexternalhit، twitterbot، whatsapp، telegrambot،
  oai-searchbot، chatgpt، claude، perplexity، applebot) — لأن
  HTML البوتات لا يُقدَّم إلا لمن يتعرف عليه هذا النمط.
- **sitemap** (`sitemap.*`): namespace الصور وعناصر
  `<image:image>`، بدائل hreflang عبر `xhtml:link` شاملة
  `x-default`، صفحات الـ hubs مقيدة بثابت عتبة الفهرسة
  (`CITY_INDEX_MIN_LISTINGS` مع `>=` — لا صفحات رقيقة)،
  ولا أولوية فوق 1.0.
- **البيانات المنظمة** (`schema.types`): بنّاؤون موجودون لأنواع
  Product و JobPosting و Vehicle و RealEstateListing و
  BreadcrumbList و ItemList و Organization و WebSite في الباك إند
  أو `index.html`. لا SearchAction عمدًا: Google ألغت صندوق بحث
  Sitelinks (نوفمبر 2024) و`/search` محظور في robots.
- **HTML البوتات** (`bot_html.*`): بنّاؤو صفحة الإعلان والتصنيف
  والمدينة يصدّرون `rel="canonical"` وبديل
  `hreflang="x-default"` كلٌّ على حدة.
- **دورة الحياة** (`lifecycle.*`، `indexnow.*`): الإعلان المنتهي
  والمباع يحصلان على `noindex` أو `410` في مسار SEO للإعلان،
  وتحديث IndexNow (`_refresh_listing_discovery`) يُنادى من
  مسح الانتهاء (`_process_listing_lifecycle`) ومن النشر
  (`create_listing`) ومن التعليم كمباع (`mark_sold`)،
  والتحديث نفسه يضع الروابط في قائمة IndexNow فعلًا.
- **الفرونت** (`frontend.*`): `index.html` فيه canonical وميتا
  robots قابلة للفهرسة؛ كل مدخل `sameAs` موثّق الملكية ومدرج
  بسبب في `tools/seo_guard_allowlist.json` (النطاقات النائبة
  placeholder لا تمر أبدًا)؛ وكل `<img>` في `frontend/src`
  يحمل `alt=` (يُمسح الوسم مع تتبع الأقواس والاقتباسات).
- **الصدق** (`claims.*`): لا ادعاءات escrow/حجز أموال على
  أسطح SEO (المنصة لا تحتفظ بمال المشتري أبدًا — النفي الصريح
  مثل «no escrow» مسموح)، ولا `aggregateRating`/`ratingValue`
  في بنّائي الـ schema (لا تقييمات مختلقة).

## قائمة السماح (`tools/seo_guard_allowlist.json`)

استثناءات مكتوبة السبب فقط، وبنفس راتشيت حارس التوصيل: السطر
القديم الباقي بعد إصلاح السطح = فشل.

- `same_as`: رابط → كيف تُحقّق من الملكية. الأفضل حذف `sameAs`
  غير الموثّق بدل إدراجه.
- `img_alt`: ملف → `{count, reason}` بالعدد الدقيق لوسوم
  `<img>` بلا `alt=` المتسامح معها في ذلك الملف. الهدف صفر.

## حدود التحليل الساكن و CI

- الحارس يقرأ المصدر فقط: يقطّع الدوال عند حدود `def` العليا
  ويمسح بأنماط. البناء الديناميكي الكامل (نصوص تُركّب من
  متغيرات بعيدة) غير مرئي — أسطح SEO تبقى حرفية بما يكفي
  ليراها الحارس، كقاعدة نداءات العميل الحرفية في حارس التوصيل.
- فشل الحارس بعد هبوط شريحة يعني أن العقد لم يهبط أو انكسر،
  لا أن الفحص يُضعَّف ليمر. الإصلاح في السطح، لا في الحارس.
- ملف workflow في CI محجوب على المالك (صلاحية workflows —
  403)، لذا التسليم سكربت + هذا المستند فقط بنفس نمط حارس
  التوصيل وحارس i18n؛ يُضاف كخطوة CI
  (`python3 tools/check_seo_guard.py` +
  `python3 -m unittest tools.test_check_seo_guard`)
  عند منح الصلاحية، ويُشغَّل محليًا قبل كل PR يمس أسطح SEO.
