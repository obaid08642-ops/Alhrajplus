# POST90 مهمة B — cursor بحث/وظائف + أرشفة منتهي + HTML بوت ٤ لغات (2026-12-12)

بنود `POST90-REMAINING-AUDIT-AR.md` ٢أ-٧/٨/١٠. محلي في `seo-wt` فقط،
لا GitHub، والمدموج ≠ حي.

## ٢أ-٧ ترقيم cursor + عدّ تقريبي
- `backend/search_engine.py`: `search_listings_page()` — keyset على
  `(is_boosted, created_at, id)` لفرزَي newest/oldest (نفس شكل cursor
  الخلاصة + حقل مصدر indexed/legacy يمنع تسرّب صفوف غير مفهرسة بعد
  استنفاد السلسلة)، `limit+1` لمعرفة التالي بلا عدّ، وcursor قديم
  plain-ISO ما يزال يعمل. فرز price/views يبقى offset ولا يُصدر
  next_cursor (قيم مفقودة/null تجعل keyset غير آمن) — طلب cursor معه
  422 صريح لا إعادة صامتة للصفحة الأولى.
- العدّ تقريبي فوق `APPROX_COUNT_CAP=1000`: الحدّ يُدفع إلى Mongo
  (`count_documents(limit=cap+1)`) فيتوقف المسح؛ تحت الحدّ العدد
  دقيق و`total_approx=false`. وضع cursor يتخطى العدّ كليًا
  (`total=null` كالخلاصة غير النصية).
- التوصيل: `GET /api/listings?q=` يُرجع الآن `next_cursor` +
  `total_approx` (كان يتجاهل cursor ولا يُصدر تاليًا). الوظائف:
  `?cursor=` (فارغ = أول صفحة) على قائمة المتقدمين/طلباتي/صندوق
  صاحب العمل يُرجع `{items, next_cursor}` بفرز
  `(created_at desc, id desc)`؛ بلا cursor الرد قائمة كما كان.
- باقٍ معروف: عملاء الويب/الموبايل لا يستخدمون cursor بعد (offset) —
  الـAPI جاهز، تبديل العميل بند واجهة منفصل.

## ٢أ-٨ أرشفة إعلانات منتهية
- `backend/listing_archive.py`: نقل `status=expired` بعد مهلة
  (افتراضي 90 يومًا من `expires_at` أو `ended_at` للأقرب،
  `LISTING_ARCHIVE_GRACE_DAYS`) من `listings` إلى `listings_archive`
  بدفعات محدودة + dry-run. sold/paused/rejected تبقى ساخنة.
- أمان سباق التجديد: نسخ أولًا ثم حذف مشروط بلقطة
  `(status, expires_at, ended_at)`؛ تجديد متزامن يُفشل الحذف ويُرجع
  النسخة. إعادة التشغيل idempotent.
- التشغيل: handler `archive_expired_listings` في `scale_worker.py`
  (مسار bulk عبر بادئة `archive`) + مسح دوري في العامل
  (`LISTING_ARCHIVE_INTERVAL_S`، افتراضي ساعة، 0 = إيقاف؛ تعدد
  العمال آمن بالحذف المشروط). فهارس في `run_migrations`.
- الاسترجاع عند التجديد: `POST /listings/{id}/renew` يسترجع
  المؤرشف (مالك فقط، غير المالك 403) ثم يجدد؛ وقائمة إعلانات
  المالك تُظهر المؤرشف بعلم `archived=true` في الصفحة الأولى حتى
  يبقى التجديد قابلًا للوصول.

## ٢أ-١٠ HTML بوت/GEO ur/hi/bn/fr
- إعلان مفرد: كان منجزًا أصلًا (٦ لغات عند وجود توطين موثّق).
- `/compare`: ترجمة كاملة للغات الأربع (نفس الحقائق المؤرخة، لا
  ادعاءات جديدة) في payload/HTML/markdown + hreflang للست +
  x-default (`backend/seo_s5.py`).
- landing/city/gone/markdown: كروم مترجم للست لغات عند `?lang=`
  (`seo_surfaces._BOT_I18N`) مع بقاء canonical وhreflang على
  الوثيقة العربية — المحتوى المولّد (عنوان/كبسولة حقائق/روابط) ما
  يزال عربيًا، وإعلانها بدائل لغوية doorway. hreflang للهبوط يأتي
  مع توطين العناوين/الكبسولات (بند تالٍ صريح).
- الأدلة/تقارير السوق: محتوى تحريري عربي — لم تُترجم آليًا هنا؛
  تحتاج ترجمة/مراجعة ناطق أصلي (مالك/مراجعة، كما في الجرد).
- proxy: `frontend/agent-markdown-proxy.ts` يقرأ
  `BACKEND_ORIGIN`/`SITE_URL` من بيئة Vercel مع بقاء الأصل الحالي
  fallback. وجهات `vercel.json` حرفية بطبيعتها (لا تقرأ env) —
  تنتظر قرار الاسم/الدومين المؤجل صراحة، لا إعادة مطالبة.

## اختبارات
- جديد: `backend/tests/test_post90_cursor_archive_botlang.py` 13/13
  (صفحات بلا skip/count، تعادل timestamps، عدّ مقصوص، cursor
  باطل/فرز غير مدعوم، سلسلة legacy، وظائف cursor، أرشفة/سباق
  تجديد/استرجاع/مالك، handler+lane، لغات compare/landing/city/gone).
- قائم: strong_search + job_applications + seo_s5 + seo_s4 +
  scale_foundation خضراء؛ wiring وSEO guard خضراء.
- فشل قائم غير مرتبط: `test_seo_s3_landings` cache-control على
  نقطة بيانات الهبوط (كود edge-cache في الشجرة المتسخة، لم يُلمس).
