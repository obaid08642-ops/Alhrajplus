# إغلاق المسارات بلا عميل — final-routes 2026-12-31

البداية (commit `a4a285ed`): **663 مسارًا، 561 نداء عميل، 0 مكسور،
145 بلا عميل** = 85 قابلة للعمل (69 عامة + 16 إدارة) + 60 مقصودة.
النهاية: **621 مسارًا، 606 نداءات عميل، 0 مكسور، 65 بلا عميل** كلها
مقصودة بسبب مكتوب في `tools/wiring_allowlist.json`.

لماذا 65 لا 60: الـ60 «المقصودة» فيها مساران وهميان
(`/api/ws` و`/api/ws/auctions` — الحقيقي `/api/ws/chat` و
`/api/ws/auctions/{}` فقط) ومسار موصّل فعلًا
(`/api/follow/category/{}/status`)، وأُضيفت 8 مسارات مقصودة مشروعة
من الـ85. ‏60 − 2 − 1 + 8 = 65. لا توصيل وهمي لفرض رقم 60.

## تصنيف الـ85/85

### وهمي من الجرد — 26/85 (لا يخدمه الخادم أصلًا؛ أُصلح الجرد)

بوابات/بادئات/وسوم نطاق اخترعها الجرد:
`/api/admin/controls`، `/api/admin/kyc`،
`/api/admin/listing-questions`، `/api/auctions`،
`/api/bundle-offers/{}`، `/api/chat`، `/api/chat/{}`،
`/api/inspections`، `/api/listings/{}/price-drop-schedule/{}`،
`/api/rental-requests`، `/api/rental-requests/{}`،
`/api/reservations`، `/api/reservations/{}`،
`/api/seller-offers`، `/api/seller-offers/{}`، `/api/voice`،
`/api/voice/{}`، `/listings/{}`،
`/listings/{}/possession-challenge`.

أشكال عامة آخرها فعل حرفي معدود:
`/api/barter/{}`، `/api/buy-requests/{}/{}`،
`/api/chat/messages`، `/api/chat/messages/{}/{}`،
`/api/chat/{}/{}/typing`، `/api/auctions/{}/room/{}`،
`/api/voice/calls/{}/{}`.

### موصّل فعلًا والحارس أعمى عنه — 3/85 (أُصلح الحارس)

`/api/voice/calls/{}/signal`، `/api/voice/calls/{}/end`،
`/api/users/me/price-drop-schedules`
(نداءات عبر `reqOf`/`apiCall`/`apiGet` ووصفات `{method,path}`).

### وُصّلت واجهة حقيقية — 35/85

إدارة 8/16: `/api/admin/ops/monitoring-status`،
`/api/admin/ops/turn-status`،
`/api/admin/support/escalate-overdue`،
`/api/admin/support/tickets/{}/replies` (كان موصّلًا بقالب،
حُرفي الآن)، `/api/admin/economy/config` (GET+PUT مكافأة إحالة)،
`/api/admin/coins/users/{}`، `/api/admin/meetup-stake-disputes`،
`/api/admin/meetup-stake-disputes/{}` (استرداد فقط بسبب).

عامة 27/69: `/api/auctions/{}` (إنشاء مزاد للمالك)،
`/api/auth/session/verify`،
`/api/chat/conversations/{}/receipts` (بديل REST عند انقطاع
المقبس)، `/api/collections/{}`، `/api/collections/{}/invite`،
`/api/collections/{}/items/{}`، `/api/collections/{}/leave`،
`/api/collections/{}/members/{}`، `/api/discovery/listings`
(قسم «أحدث الإعلانات» في الرئيسية)، `/api/favorites/{}`،
`/api/follow/location/{}/status`،
`/api/hidden-listings/{}/toggle`،
`/api/job-applications/{}/withdraw`،
`/api/listing-comments/{}/moderate`،
`/api/listing-questions/{}/moderate`،
`/api/listings/{}/boost/quote`، `/api/locations/get/{}`،
`/api/media/storage/status`، `/api/search/event` (إشارة بحث
الضيف)، `/api/seller-ratings/{}/moderate`،
`/api/seller/import-runs`، `/api/seller/import-runs/{}/report`،
`/api/seller/scheduled-renew/{}`، `/api/seller/scheduled-renews`،
`/api/sellers/{}/followers`، `/api/shares/{}/open`،
`/api/trust/badges/me`.

### حُذف ميت/بديل/هيكل — 13/85

بدائل مكررة (يبقى الأساسي): `/api/admin/chat-appeals/{}/resolve`
(يبقى `decide`)، `/api/admin/data-integrity/fix` (يبقى
`repair`/`rollback`)، `/api/admin/reports/{}/close` (يبقى
`status`)، `/api/auth/logout-all` (يبقى
`/api/auth/sessions/logout-all`)، `/api/media/upload` (يبقى
`intent`/`complete`)، `/api/locations/countries` (يبقى
`/api/meta/countries`).

متقاعد بلا عميل: `/api/auth/google` (الموبايل يستخدم OAuth
المتصفح؛ Apple native باقٍ)، `/api/auth/me/email-change` و
`/api/auth/me/email-change/confirm` (حلّ محلها OTP +
`link-contact`)، `/api/cloudinary/signature` (الرفع الحالي R2
موقّع).

هياكل صادقة بلا قيمة (توصيل زر بها وهمي):
`/api/locations/admin/import`، `/api/locations/admin/import-seed`
(501 دائمًا، لا بيانات مضمّنة)، `/api/locations/cache/stats`
(أصفار صادقة، لا كاش داخل isolate).

### موثّق مقصودًا بسبب مشروع — 8/85

`/` و`/api` (عقود جذر للوكلاء/التشغيل)، `/auth.md` (وثائق
وكلاء)، `/jobs/{}` و`/listing/{}` (تنقّل HTML/SEO)،
`/api/ai/image-search` و`/api/ai/transcribe` (عقد معطّل صادق
بلا مزوّد؛ الواجهة لا تعد بشيء)، `/api/chat/media/{}`
(رابط وسائط موقّع يجلبها المتصفح/الصورة لا `api.*`).

## إصلاحات الجرد/الحارس

- الجرد لا يخترع بوابة مورد عارية ولا بادئة حلقة ولا حرفيات
  `startsWith`/`requireActor`/`renew_via`/قوائم بادئات؛ إرسال
  الإدارة `parts[0]` واعٍ بالطول (يحفظ `banned-words` و
  `controls/{}`).
- الحارس يعرف `reqOf`/`apiCall` و`apiGet`/`sfGet`/`safeApiGet`
  ووصفات `{method,path}` وخاصية `endpoint="/..."` لقسم
  الاكتشاف (يُجلب GET فعلًا).
- اختبارات وحدة للوهميات والمساعدات في
  `tools/test_check_wiring.py`.

الحالة: محلي فقط — غير مدفوع، غير مدمج، غير منشور، غير
مُثبت على جهاز.
