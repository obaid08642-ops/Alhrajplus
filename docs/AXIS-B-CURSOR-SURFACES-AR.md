# إغلاق محور B: cursor لأسطح Category/IntentLanding/Reels (2026-12-12)

> بلا أي كتابة GitHub. الشجرة مشتركة ومتسخة (275 ملفًا عند البدء)؛
> لُمست فقط الملفات أدناه بتعديلات جراحية. المدموج ≠ حي، ولا نشر.
> لا نصوص جديدة: زر «عرض المزيد» موجود مترجمًا ×5 (en/fr/ur/hi/bn).

## ما كان مكسورًا
- **CategoryPage**: طلب واحد `limit:30` بلا «المزيد» — والباكند
  يقصّ `/listings` عند 20، فالفئة تُقتطع صامتًا عند 20 إعلانًا.
- **IntentLandingPage**: offset `?page=` بـ`limit:48` (يُقصّ 20)،
  وزر المزيد مشروط بـ`listings.length < total` بينما total في وضع
  cursor قد يكون null/تقريبيًا.
- **Reels (ويب+موبايل)**: `short-videos` بلا أي paging (أول 20 فقط
  للأبد)، و`/listings` بـlimit 30/50 يُقصّ صامتًا عند 20.

## ما نُفّذ
- **باكند `GET /listings/short-videos`**: cursor keyset على
  `(created_at,id)` بنفس ترميز/شرط discovery feed
  (`_feed_cursor_clause/_encode_feed_cursor`)، فحص limit+1،
  `next_cursor`، و`total` دقيق فقط عند انتهاء السلسلة وnull
  أثناءها (لا «مجموع» بحجم الصفحة). cursor مشوّه = 400 صريح،
  لا إعادة بدء صامتة. حارس `isinstance(str)` لأن المستدعي
  المباشر يرى كائن `Query(None)` الحقيقي (truthy) — نفس فخ
  الصنف ٤ في فرز pytest.
- **CategoryPage**: أول صفحة + «عرض المزيد» عبر `cursorPaging`
  (keyset للأحدث/الأقدم، offset `?page=` احتياطيًا لفرز
  السعر/الشعبية/الأقرب)، إلحاق بلا تكرار id، خطأ المزيد يبقي
  الصفوف ويعيد المحاولة (cursor مرفوض يسقط للاحتياطي)، وحارس
  جيل يرمي ردود المزيد بعد تغيير فلتر.
- **IntentLandingPage**: نفس النمط بدل offset؛ `PAGE_SIZE=20`
  (حد الباكند الفعلي)، والزر على `hasMore` لا على total.
- **Reels ويب**: تحميل المزيد من `short-videos` بالcursor عند
  الاقتراب من النهاية (آخر ٣)، إلحاق بلا تكرار، فشل cursor
  يوقف الـpaging ويبقي الخلاصة. **موبايل**: `onEndReached`
  بنفس العقد. حدود `/listings` التكميلية صارت 20 الصريحة.

## بوابات
- `backend/tests/test_axis_b_cursor_surfaces.py` جديد (3):
  سلسلة ٣ صفحات بلا تخطٍّ/تكرار مع `created_at` متعادل
  (tiebreak بالid)، صفحة دقيقة بلا next، cursor مشوّه 400.
  مع `test_post90_cursor_archive_botlang` +
  `test_adjacent_features` = **30/30**.
- jest `cursorPaging.test.js` = **12/12** (جديد: شكل
  short-videos total-null/exact). parse JSX للملفات الأربعة.
  حارس wiring: 0 مكسور.

## باقٍ صريح
- رفع القطع إلى main (خارج الجولة، بلا GitHub هنا)؛ التحقق
  الحي بعد الدمج/النشر.
- فرز pytest: 69 المتبقية كما هي (أجنحة شبكية بلا marker،
  اختبارات بالية، بنود حكم) — فُحص منها `masked_call`:
  الـ404 على إعلان وهمي بوابة صحيحة (Smoke15-B) والاختبار
  بالٍ، لا عيب منتج. لم تُلمس بقية البنود في هذه الجولة.
- Reels: الصفحة التكميلية من `/listings` تبقى أول صفحة فقط
  (الـpaging على declared short-videos، قائدة الخلاصة)؛
  تعميقها قرار منتج لا عيب.
