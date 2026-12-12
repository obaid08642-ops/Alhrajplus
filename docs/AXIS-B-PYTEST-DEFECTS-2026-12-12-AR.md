# محور B — إصلاح عيوب pytest الحقيقية (2026-12-12)

> بلا أي كتابة GitHub. الشجرة المحلية متسخة أصلًا؛ هذه الجولة
> لمست فقط الملفات أدناه. المدموج ≠ حي، ولا نشر إنتاجي.

## ما أُصلح (من أصناف فرز PYTEST-CLEAN-SORT، قسم ٤ أساسًا)

1. **قنابل زمنية في fixtures** — `test_phase5_trust_lifecycle`
   و`test_phase7_security` كانا يثبّتان `NOW=2026-12-10` بينما
   `public_listing_filter` يقارن `expires_at`/`auction_end_at`
   بساعة الحائط: بعد مرور NOW+2d صارت كل المزايدات 404 وخريطة
   البحث والاتصال المقنّع 404 (6 فشل مُعاد إنتاجها). الآن
   `NOW` مربوط بساعة الحائط وكل التأكيدات نسبية له.
2. **fake ناقص في phase5** — مجموعة `blocks` غائبة (بوابة حظر
   الاتصال المقنّع تنهار AttributeError)، ومطابِق fake لا يعرف
   `$all/$nin/$lt/$type/$not` ولا عضوية القوائم (multikey):
   `$all` غير المعالج كان يطابق كل صف فتسرّب دبوس legacy إلى
   بحث خريطة `q=جديد`. أُكمل المطابِق وأُضيفت
   `search_tokens/search_prefixes` للـfixtures، و`lifecycle_meta`
   يُستدعى بـ`Response()` حسب توقيعه الحالي. النتيجة: الاتصال
   المقنّع يصل فعلًا إلى 503 الصادق، والخريطة تُصفّي بالنص.
3. **مسح تنظيف الوسائط 500 بدل 503** (`backend/server.py`،
   `admin_media_cleanup_scan`): Cloudinary غير المهيأ كان يسقط
   إلى 500 يسرّب نص استثناء SDK، بينما R2 يرد 503 صادقًا. الآن
   أي مزوّد غير مهيأ يرد 503، و`MediaStorageError` يرد بحالته،
   والفشل العام 502 بلا نص استثناء. اختبار phase4 حُدّث للعقد
   الحالي (`avatars` مجلد صالح منذ POST90؛ المجلد المجهول 422؛
   غير المهيأ 503) وfixture smoke15 يهيئ متغيرات Cloudinary.
4. **اختبار similar بالٍ** — حدّ تجمّع محرك البحث القوي 200
   لكل موجة توسيع (لا 24 over-fetch القديم)؛ حُدّث التأكيد مع
   التعليل، وبقيت تأكيدات عزل الدولة/السياسة كما هي.
5. **hide-mute** — handler الـ`/search` المستقل تقاعد (بحث q
   عبر `list_listings` هو السطح الحي ومؤكد فوقه في نفس
   الاختبار)، وfixture لم يكن يبدّل `db_read` فكانت القراءات
   المجهولة/القابلة للتخزين تهرب إلى Mongo الحقيقي
   (ServerSelectionTimeout). الآن يبدّل المقبضين.

## التحقق

- قبل: phase5+phase7_security+phase7_closure = 6 فشل/55 ناجح؛
  hide-mute = 1 فشل/7؛ seo_s3 cache-control أخضر أصلًا (32/32)
  فلم يُلمس.
- بعد، تشغيل واحد مجمّع: phase5 + phase7_security +
  phase7_closure + hide_mute + اختبارا media-cleanup/scan +
  similar-query + `test_media_storage_dual` كاملًا =
  **102 ناجح، 0 فشل**.
- الجناح الكامل ما زال غير أخضر (شبكي بلا خادم + بالٍ آخر في
  الأصناف ٣–٥)؛ هذه الجولة أغلقت بنود قسم ٤ المذكورة أعلاه
  فقط، ولم تُدّعَ خضرة الجناح.

## الملفات

`backend/server.py` (كتلة media-cleanup فقط) +
`backend/tests/test_phase5_trust_lifecycle.py` +
`test_phase7_security.py` + `test_phase4_4w_backend.py` +
`test_smoke15_admin.py` + `test_seo_s1_backend.py` +
`test_hide_mute_slice_a.py` + هذه الوثيقة.
لا سلاسل واجهة جديدة، فلا مفاتيح i18n.
