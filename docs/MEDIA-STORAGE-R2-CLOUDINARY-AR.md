# تخزين الوسائط المزدوج — Cloudinary + Cloudflare R2

## كيف يعمل

- العميل (ويب/موبايل) يرفع مرة واحدة إلى `POST /api/media/upload`
  (multipart: `file`, `folder`, `resource_type=image|video|raw`).
- الخادم يقرر الخطة قبل نقل أي بايت (`backend/media_storage.py`):
  - `MEDIA_STORAGE_MODE=dual|cloudinary|r2` — الافتراضي: `dual` إذا
    كان المزودان مهيأين، وإلا المزود الوحيد المهيأ (النشر الحالي
    Cloudinary فقط يستمر كما هو حتى تُضاف متغيرات R2).
  - `MEDIA_PRIMARY_PROVIDER=cloudinary|r2` (الافتراضي cloudinary) —
    رابط النسخة الأساسية هو ما يُحفظ على الإعلان ويظهر للمستخدم،
    والنسخة الثانية مرآة/احتياط مسجلة في `db.media_assets`.
  - `MEDIA_DUAL_FOLDERS` (الافتراضي `listings,stories,avatars,ads`) —
    مجلدات تُنسخ مزدوجًا. `chat` و`resumes` نسخة واحدة افتراضيًا
    (وسائط خاصة لا تُنسخ إلى bucket عام ثانٍ إلا باختيار المالك).
- الكتابة المزدوجة ذرّية من وجهة نظر العميل: فشل المرآة يتراجع عن
  النسخة الأساسية، وفشل تسجيل الأصل في `db.media_assets` يتراجع عن
  النسختين — لا أصول يتيمة غير مسجلة.
- هوية واحدة للمزودين: `listings/<user-id>/<uuid>.<ext>` هو مفتاح R2،
  وبدون الامتداد هو Cloudinary `public_id` (raw يحتفظ بالامتداد).

## الحصة والفيض (Quota overflow)

- `CLOUDINARY_QUOTA_BYTES` / `R2_QUOTA_BYTES`: حد البايتات لكل مزود
  (0 أو غير مضبوط = بلا حد).
- الاستخدام يُتتبع في `db.media_storage_usage` ويُحجز ذرّيًا قبل
  الرفع (حجز مشروط: المستخدم + حجم الملف ≤ الحصة)، فلا يستطيع
  رفعان متزامنان حجز آخر البايتات معًا.
- مزود ممتلئ يُتخطى ويفيض الرفع إلى الآخر (dual يتدهور إلى نسخة
  واحدة ويُسجل `degraded=true, route_reason=quota_overflow`).
  امتلاء المزودين معًا = `507` ولا يُكتب شيء.
- `CLOUDINARY_USED_BYTES` / `R2_USED_BYTES`: بذرة الاستخدام السابق
  (أصول قديمة) تُطبق عند إنشاء عداد المزود أول مرة، حتى تُحسب
  الأصول القديمة ضمن الحصة من اليوم الأول.
- الحذف يحرر الحصة لكل نسخة مرة واحدة بالضبط (علم
  `quota_released` في سجل الأصل).

## دورة حياة الحذف

مسار واحد `_cleanup_listing_media` يحذف كل النسخ معًا عند:
حذف الإعلان (مالك/أدمن/جماعي/تجريبي)، استبدال صورة/فيديو/نموذج 3D
عند التعديل، تجاهل المسودة، وحذف ملف السيارة. مع:

- حارس مرجعي: أصل ما زال مستخدمًا في إعلان/مسودة/أفاتار/محادثة/
  إعلان ممول/ملف سيارة يبقى بنسختيه.
- 3 محاولات لكل نسخة، ثم طابور `db.media_cleanup_failed`
  (بالمزود والمفتاح) يعيد عامل الخلفية المحاولة كل 10 دقائق.
- سجل تدقيق `db.media_cleanup_log`.
- أدمن: `POST /api/admin/media-cleanup/scan` مع
  `provider=cloudinary|r2` لمسح اليتائم، و
  `POST /api/admin/media-cleanup/delete` يقبل
  `{provider, key|public_id, resource_type}` وحذف نسخة واحدة من
  أصل مزدوج يحذف النسختين.
- `GET /api/media/storage/status` (مسجل دخول): الوضع والحصة
  والمتبقي بدون أي أسرار.

## التوافق القديم

- `GET /api/cloudinary/signature` باقٍ لنسخ التطبيق القديمة ما دامت
  حصة Cloudinary متاحة والوضع ليس `r2`؛ وإلا يرد `409` موجهًا إلى
  `/api/media/upload` حتى لا يتجاوز عميل قديم الحصة أو يتخطى سجل
  النسخ المزدوجة.
- روابط Cloudinary القديمة (بدون سجل) تُحذف كما قبل؛ روابط R2
  القديمة تُحذف بمفتاحها.
- تحقق وسائط الإعلان يقبل رابط أي مزود داخل مجلد حساب المستخدم
  فقط (`listings/<user-id>/<file>`) وبنوع المورد الصحيح.

## إعداد المالك (R2)

1. Cloudflare Dashboard ← R2 ← Create bucket (مثل `shaary-media`).
2. Bucket ← Settings ← Public access: اربط Custom domain
   (مثل `media.<domain>`) — هذا هو `R2_PUBLIC_BASE_URL`
   بصيغة `https://media.<domain>` بدون شرطة أخيرة.
   (r2.dev يعمل للتجربة لكنه محدود المعدل؛ الإنتاج = دومين مخصص.)
3. R2 ← Manage R2 API Tokens ← Create token بصلاحية
   Object Read & Write على هذا الـ bucket فقط.
4. ضع في بيئة الخادم (Render/Cloud Run — أسرار، لا في الكود):
   `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`,
   `R2_BUCKET`, `R2_PUBLIC_BASE_URL`.
   اختياري: `MEDIA_STORAGE_MODE`, `MEDIA_PRIMARY_PROVIDER`,
   `CLOUDINARY_QUOTA_BYTES`, `R2_QUOTA_BYTES`,
   `CLOUDINARY_USED_BYTES`, `R2_USED_BYTES`, `MEDIA_DUAL_FOLDERS`.
5. أعد النشر ثم تحقق: `GET /api/media/storage/status` يجب أن يظهر
   `mode=dual` والمزودين `configured=true`، وارفع صورة إعلان
   وتأكد ظهور نسختين في `db.media_assets`، ثم احذف الإعلان وتأكد
   اختفاء النسختين.

ملاحظة Cloud Run (`cloudbuild.yaml`): متغيرات R2 غير موصولة هناك
بعد لأن `set-secrets` يفشل إن لم توجد الأسرار؛ أضف الأسرار في
Secret Manager أولًا ثم وصّلها بنفس نمط `CLOUDINARY_API_SECRET`.
على Render المتغيرات معلنة في `render.yaml` (`sync: false`).

## حدود معروفة

- الرفع يمر عبر الخادم (حتى 80MB للنموذج) بدل الرفع المباشر —
  ثمن الكتابة المزدوجة والحصة قبل النقل. الملف يُبث من قرص
  مؤقت (spooled) ولا يُحمّل كاملًا في الذاكرة.
- استبدال الأفاتار/الشعار/السيرة لا يحذف الأصل القديم تلقائيًا
  بعد (خارج نطاق الإعلانات)؛ مسح اليتائم عند الأدمن يغطي
  `listings`/`stories` فقط كما كان.
- لا ترحيل رجعي: الأصول القديمة على Cloudinary فقط تبقى كذلك حتى
  تُستبدل؛ `*_USED_BYTES` يحسبها في الحصة.
