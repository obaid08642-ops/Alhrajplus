# S28+S29 — SEO/أداء/سعة (مرحلة 6) — سجل إغلاق محلي

التاريخ: 2026-12-30. القاعدة: `slice/phase5-sim` ‏916cde4e. الفرع المحلي:
`slice/s28-seo-perf-capacity`. لا PR/push/merge. لا حمل على إنتاج أبدًا،
ولا حمل فعلي بلا staging مدفوع (Workers Paid) وبذرة سوق.

## الحكم بمقاماته

- كود/حراس محليًا: منفّذ ومختبَر بالأرقام أدناه.
- حي/فهرسة/ميدان/حمل: **غير مثبت** — محجوب مالك/حسابات/خطة مدفوعة
  (القائمة آخر الوثيقة). لا ادعاء فهرسة Google فورية: Google لا يستهلك
  IndexNow، واكتشافه عبر sitemap + روابط داخلية فقط؛ IndexNow يصل
  Bing/Yandex/Naver/Seznam ولا يضمن قبولًا أو ترتيبًا أو توقيتًا.

## ما كان موجودًا وتحقق (لا إعادة بناء)

- SEO Workers (`workers/src/phase7-seo.ts`): sitemap دولة فوري عند النشر
  (7 دول + sellers/landings/listings/static، lastmod)، canonical بادئة
  دولة، hreflang صادق (ar-CC + x-default فقط)، JSON-LD، robots/llms،
  IndexNow عند النشر/الحذف/البيع مع طابور `indexnow_submissions`
  وتصريف cron، وغير المهيأ = `configured:false` لا submitted كاذب.
- Soft-404: Pages middleware يعيد 404 حقيقيًا + noindex بلا canonical
  للمسارات المجهولة والبائع/الشركة المختلقة؛ SPA 404 عربي.
- Deep links: `shaary://` + Universal/App Links بدولة، AASA/assetlinks
  من env فقط (404 حتى التهيئة)، بصمة Android توقيع Play عند المالك.
- Rate-limit: per-isolate burst caps بجدول مركزي (`rate-limit.ts`) —
  ليست حصة عالمية؛ الطبقة العالمية WAF عند المالك. Cache: طبقتا
  Workers Cache + Cache API، خاص لا يُشارك، purge بوسوم عند الطفرة
  (`public-cache.mjs`).
- Analytics داخلية ببوابة موافقة ويب/موبايل (S25).

## ما نُفّذ في هذه الشريحة

1. **موافقة تحليلات صادقة (عيب حقيقي):** كان PostHog (مع تسجيل جلسات)
   وGA يُحمَّلان بلا موافقة رغم نص الخصوصية «لا نستخدمهما». الآن:
   لا تحميل طرف ثالث قبل `hp_analytics_consent=granted`، السحب =
   opt-out + إيقاف تسجيل، `disable_session_recording:true` دائمًا،
   `autocapture:false`، ونصا الشريط/الخصوصية + ترجماتهما الخمس
   يطابقان الواقع. حارس: `tools/test_s28_guards.mjs`.
   ملحوظة: Cloudflare Web Analytics beacon يُحقن عند الحافة من لوحة
   المالك (مسموح في CSP) — إطفاؤه أو إفصاحه قرار مالك، لم يُلمس.
2. **حراس سرعة/SEO عادت خضراء بصدق:** كانت حمراء (lazy ‏67.5%،
   preconnect خطوط Google رغم الاستضافة الذاتية، قواعد كاش تشير
   لـPython المتقاعد S24، وalt على fixtures اختبار). أُصلحت صور حقيقية
   (lazy/dimensions/CLS في 11 ملفًا)، والحارس يقيس خطوطًا مستضافة
   ذاتيًا (2 عائلة/3 أوزان) وpreconnect فعليًا (api/media/cloudinary)
   وقواعد كاش Workers/Pages الحالية، ويستبعد ملفات الاختبار.
   النتيجة: lazy ‏32/38 = 84.2%، أبعاد فوق الأرضية، SEO guard ‏58/58.
   Bundle: لا build في هذا worktree فالحارس يبلّغ SKIPPED صراحة —
   أرقام entry تحتاج build إنتاجي في CI (`--require-build`).
3. **ميزانيات CWV:** `tools/cwv-budget.mjs` + `tools/check_cwv.mjs`:
   LCP≤2500ms، INP≤200ms، CLS≤0.1، TTFB≤800ms عند p75؛ المفقود فشل
   مسمّى، وlab (Lighthouse) لا يدّعي INP أبدًا (TBT ≠ INP).
   قياس محلي فعلي: TTFB ‏p75 = 22.7ms لصفحة index محليًا
   (عينات 6.2–42.0ms) — محلي فقط، ليس إثبات ميدان. الأداة ترفض أي
   مضيف غير localhost.
4. **حمل staging جاهز ومحروس:** حُذف مخرج `ALLOW_PROD`/
   `ALLOW_NON_STAGING` من سكريبتات k6 الأربعة؛ مضيفات إنتاج
   (shaary.net/legacy) مرفوضة بلا تجاوز، والمطلوب اسم staging أو
   localhost. السيناريوهات جاهزة (twice-peak، tiers مع cache-hit،
   2x-peak، WS chat) ولم تُشغَّل: لا staging مدفوع/مبذور هنا.

## حدود D1/Workers الموثقة وقرار replica بالقياس (U-077/U-115)

حدود رسمية (Cloudflare docs، فُحصت 2026-12-30؛ تتغير، أعد الفحص قبل
أي قرار شراء): Workers Free ‏100k طلب/يوم حسابيًا وCPU ‏10ms؛ Paid
من $5/شهر. D1 Free: ‏5M صف مقروء/يوم، 100k مكتوب/يوم، 500MB/قاعدة،
5GB إجمالًا، وتفشل الاستعلامات بعد الحد اليومي. D1 Paid: ‏25B مقروء
و50M مكتوب شهريًا مشمولة، 10GB/قاعدة كحد لا يُرفع، 1TB حسابيًا.
استعلامات/invocation: ‏50 Free / ‏1000 Paid؛ صف ≤2MB؛ استعلام ≤30s.

قرار replica/sharding **بالقياس لا بالتخمين** (الكود جاهز خاملًا:
`D1_READ_REPLICA=off`، جلسات قراءة للعام المجهول فقط، و`DB_<CC>`
مهيأ في wrangler):
- فعّل read replication ثم `D1_READ_REPLICA=on` عندما يُظهر قياس
  staging/حي: cache-hit أقل من المطلوب للطبقة (جدول
  `workers/docs/load-capacity-2026-12-29.md`: ‏10k متزامن يحتاج ≥80%،
  50k يحتاج ≥96%) أو p95 miss يتجاوز 800ms عند ضعف الذروة مرتين،
  مع rows_read/invocation موثقة من D1 analytics.
- قسّم دولة لقاعدة `DB_<CC>` عندما تتجاوز القاعدة ~60% من سقف حجمها
  أو تقترب كتاباتها اليومية من حد الخطة بقياس أسبوع ذروة — لا قبل.
- **U-115 حكم:** `workers/scale-paid/` تصميم/نموذج محلي مرفوض كدليل
  سعة (SQLite ذاكرة نواة واحدة 2026-12-23، بلا شبكة/حافة/D1 حقيقي)؛
  يُحتفظ به كتصميم فقط. «paid» فيه خطة بنية عند المالك لا دفع مستخدم،
  فلا تعارض مع قانون المجانية. لا رقم سعة يُعتمد إلا k6 staging
  قابل إعادة تشغيل ببذرة سوق بعد Workers Paid.
- **U-116:** طابور كلمات `docs/KEYWORD-APPROVAL-PACK-AR.md` ما زال
  approved/published = 0 بقرار مالك لكل دفعة؛ حدود Bing/Yandex
  غير موثقة رسميًا بعد (`tools/check_seo_quotas.py`: unverified،
  IndexNow batch ‏10000 موثق 2026-12-10) — لا إرسال يدّعي قبولًا.
- **U-107:** أسطح SEO التوليدية موجودة ببوابات عينة/بائعين مميزين
  وصدق أرقام مؤرخة (answer/landing/market-report/compare/guides/
  deals)؛ Compare-منافسين منفصل عن مقارنة الإعلانات. إثباتها حيًا
  يحتاج سوقًا حقيقيًا يتجاوز بواباتها، لا محتوى مولّدًا مضللًا.

## بوابات محلية بالأرقام (2026-12-30)

- Workers ذات صلة: phase7-seo + seo-mechanism + public-cache +
  abuse/rate-limit = **41/41**.
- SEO edge (soft-404/canonical/CSP): **17/17**.
- حراس S28 + CWV: **8/8**. Speed budget: OK (bundle SKIPPED بلا build).
  SEO guard: **58/58**. Speed-budget fixture tests: **9/9**.

## محجوب (مالك/حي/مدفوع) — لا يُغلق بكود

1. GSC/Bing Webmaster: تحقق دومين، إرسال sitemaps الدول السبع،
   كلمات معتمدة (U-116)، وقياس ظهور عربي/إنجليزي لإعلان حقيقي.
2. `INDEXNOW_KEY` سر مالك + تحقق حي من key file وsubmission مقبولة.
3. Workers Paid + staging مبذور بحجم سوق → k6 ضعف ذروة مرتين
   (p95<800ms، أخطاء<1%، cache-hit، rows_read) قبل أي صرف تسويقي.
4. WAF rate-limit عالمي + قرار Cloudflare Web Analytics beacon.
5. CWV ميداني (CrUX/أجهزة/شبكة بطيئة) لصفحات رئيسية؛ lab وحده لا يكفي.
6. بصمة Android Play signing لـassetlinks + إثبات deep links جهازًا.
7. تفعيل D1 read replication عند تحقق عتبات القياس أعلاه.
