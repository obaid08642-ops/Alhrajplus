# إغلاق جولة Smoke 10 — SEO landings + Auction WS + Locations-admin

الفرع `muse/seo-s1`. Smoke **299 ← 324/324**. تغطية المسارات تقديريًا
133/411 (32.4%) ← ~157/411 (**~38%**) بإضافة عائلات الهبوط ومسارات
أدمن المواقع ومقبس المزاد (طريقة العد من جولة 8).

## SEO landings (`7c974f8`)
- **P0 إنتاج**: `vercel.json` لم يكن يحوّل `/model /jobs /answer /market
  /guides /compare /llms-full.txt /agent/home.md` للباك إند — كانت تخدم
  قشرة SPA بـcanonical للرئيسية. أُضيفت التحويلات + فحص حارس SEO
  `vercel.rewrites` (56/56).
- كاش الهبوط: دولة غير مثبّتة (geo/cookie) = `private, no-store`؛
  المثبّتة تبقى public — إغلاق تسميم كاش عبر الدول.
- `SPEC_SKIP_KEYS` += مفاتيح التواصل — لا تسرب legacy contact في
  bot HTML/markdown/JSON-LD.
- بوابة الهبوط fail-closed عند تعذّر عدّ البائعين؛ تكافؤ كبسولة في
  بوابة sitemap عند توفر حقائقها.
- `/api/seo/landing?type=answer-*` = 404 لا 500.
- **البائع المحظور**: `seller_banned` مُدنرمَل عند الحظر/فكه +
  backfill إقلاع + استبعاد من `public_listing_filter` (بحث/هبوط/
  sitemap/SEO).
- sitemap إعلانات: صفحة بعد النهاية 404 + سقف 1000 صفحة؛ روابط
  llms للهبات المبوّبة فقط (fail-closed).

## Auction WebSocket (`b608051`)
- العميل يرسل `country_code` (المزادات غير السعودية كانت ميتة +
  عاصفة إعادة اتصال)؛ لا إعادة اتصال على 1008/1000/ended.
- `BidIn` منتهٍ وسقف 1e12 — مزايدة Infinity كانت تقفل المزاد للأبد.
- حالة نهائية: snapshot أخير + إغلاق 1000 للدولة الصحيحة، 1008
  موحّد لغيرها؛ بث ended وإخلاء المشاهدين عند pause/sold/expiry/
  buy-now/انتهاء طبيعي.
- حدود مشاهدين (IP/إعلان/عام)، حد حجم/معدل ping، بث متوازٍ
  بمهلة إرسال، `seq` رتيب + buffering قبل snapshot.
- إزالة تسرب `winner_id` من الحالة العامة.

## Locations-admin (`1d7f6e1`)
- استيراد GeoNames: slugs مقدّمة بالدولة `<cc>-g<id>` — لا تصادم
  عبر الدول ولا شجرة موازية؛ upsert مقيد بالدولة لا يدهس أجنبيًا/
  admin_edited/merged.
- سلامة هرمية: مستوى ضمن مخطط الدولة، أب أعلى بمستوى واحد نشط
  غير مدمج، `needs_parent` للجذور اليتيمة ويُمسح عند الإلحاق.
- إنشاء insert-only بلا دهس؛ آباء seed-only يُجسَّدون.
- تحقق: `limit>=1`، اسم فراغي/null/parent فارغ/alias طويل =
  422، `country=US` في قائمة الأدمن 422 لا افتراض SA.
- إعادة الأبوة تسجّل `former_parent_id/grandparent`؛ إحياء merged
  loser وحذف أب بأبناء نشطين = 422؛ حذف مكرر 409 بلا إعادة تدقيق؛
  PATCH فارغ no-op. تدقيق بقيم قديم/جديد؛ سقف صفوف استيراد.

## تحقق مُشغَّل
Smoke 324/324؛ اختبارات الشرائح الثلاث + locations_core = 77 ناجحة؛
حراس SEO 56/56 وwiring 386/301/0 وi18n وspeed خضراء؛ بناء CRA
exit 0.

## متبقٍّ بصدق
- `test_phase5_trust_lifecycle::test_trust_map_badges_only_earned`
  فاشل خارج دلتا الجولة (لا كود ثقة مُسّ) — يحتاج تحقيقًا مستقلًا.
- كبسولة sitemap: التجميعات لا تُسقط حقائقها بعد؛ llms بارد قد
  يخلو من روابط هبات؛ سقف sitemap يحتاج فهرسًا متداخلًا بعده.
- لا تشغيل حي (Mongo/متصفح/جهاز)؛ الاسم والدومين مؤجل بقرار المالك.
