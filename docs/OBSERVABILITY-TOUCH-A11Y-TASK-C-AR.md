# Task C — Observability + Touch-Target A11y (2026-12-12)

نطاق: الشجرة المحلية `seo-wt` فقط، بلا GitHub، وبلا لمس ملفات
backend search/notifications.

## 1) فجوات observability التي وُجدت وأُصلحت

الموجود أصلًا وسليم: `/health` + `/api/health` (ping مُخبّأ 5s،
no-store)، `/health/ready` (mongo/redis/indexes/migration، 503 عند
عدم الجاهزية)، `/api/_metrics` للأدمن فقط (p50–p99، top_paths
مُعقّمة من الـIDs، cache/rate-limit/memory)، Sentry اختياري
(`security_ops.init_error_tracking`، بلا PII).

الفجوات المُصلحة:

| الفجوة | الإصلاح |
|---|---|
| لا request-id: لا ربط بين رد العميل وسطر اللوج | `_PerfMiddleware` يولّد/يتحقق `X-Request-ID` (charset/طول صارم، القيمة الخبيثة تُستبدل لا تُعاد)، يعيده في كل رد، ويحقنه في scope |
| middleware الأداء داخلي: رفض 429/503/CSRF من الطبقات الخارجية غير محسوب وغير مُرتبط | نُقل التسجيل ليكون outermost (آخر `add_middleware`) |
| لوج `[perf]` يطبع المسار الخام (قد يحمل token/key) ونص الاستثناء كاملًا | المسار المُعقّم `_metric_path` فقط + نوع الخطأ فقط، مع حقول structured |
| لا لوج structured؛ ونداءات لوج قائمة تطبع أجسام أخطاء مزوّدين حرفيًا | `backend/observability.py`: JSON سطر واحد في الإنتاج (`LOG_FORMAT` للتجاوز، text في dev/test)، وحقول allowlist فقط، وتنقيح أسرار على مستوى الـformatter (DSN/Bearer/`key=value`/JWT) يغطي كل النداءات |
| metrics بلا شكل حركة: لا status classes ولا methods ولا in-flight ولا histogram (النسب من آخر 500 فقط) | أُضيفت كلها + `version`/`started_at`/`slow_total` (الاسم القديم alias باقٍ) |
| health بلا version/time/uptime (الجذر) | payload موحّد: `status/service/version/time/uptime[/db|checks]` — المفاتيح القديمة باقية. `version` من allowlist env للبناء فقط (GIT_SHA/RENDER_GIT_COMMIT/…) وبقيمة مُتحقق من شكلها، فلا يتحول health العام إلى تسريب config |

ملاحظات متبقية (لم تُنفّذ، قرار/نطاق): metrics ما تزال in-process
(تتصفّر عند restart ولا تُجمّع عبر fleet — موثّق أصلًا في
scale_foundation)؛ لا تنبيه تلقائي على error-rate (monitoring
موجود منفصل)؛ `LOG_FORMAT=json` هو الافتراضي خارج dev/test —
أي grep قديم على صيغة اللوج النصية في الإنتاج يجب أن ينتقل
للحقول JSON أو يضبط `LOG_FORMAT=text`.

## 2) Touch-target a11y (≥44px: Apple HIG / WCAG 2.5.5)

- **Web**: لا أرضية حجم أصلًا؛ أزرار أيقونة h-8/h-9/h-10
  (32/36/40px) منتشرة. أُضيف في `frontend/src/index.css` بلوك
  `@media (pointer: coarse)` فقط (كثافة الديسكتوب كما هي):
  `min-height:44px` للأزرار/role=button/الحقول (عدا
  checkbox/radio/file/range/color)، `min-width:44px` لأزرار
  الأيقونة الوحيدة، والأزرار absolute على الكروت (fav/alert/hide
  بمسافة 8px بينها) لا تكبر بصريًا حتى لا تتداخل — تتوسع منطقة
  اللمس بـ`::after { inset:-6px }` إلى ≥44px. روابط النص inline
  مستثناة (استثناء WCAG).
- **Mobile**: حارس جديد حلّ أنماط كل Touchable/Pressable/TextInput:
  **53 مخالفة** (height صريح <44 بلا hitSlop معوّض). أُصلحت
  برفع 26 نمطًا إلى 44 (chips/buttons/inputs/close/send/tabBtn…)
  وhitSlop معوّض للميكرو-كنترولز فوق الصور المصغّرة وشريط الرد
  (thumbX/thumbMoveBtn/videoRemoveBtn/replyBoxClose) حيث 44px
  بصريًا سيغطي المحتوى.
- مخالفة label قائمة في الحارس القديم أُصلحت:
  `SearchScreen` suggestion row صار له
  `accessibilityRole/Label={text}`.

## 3) حراس واختبارات

- `tools/check_touch_targets.py` (جديد): يفشل إن حُذفت أرضية
  الويب أو ظهر target موبايل <44 بلا تعويض. **0 مخالفات.**
- `tools/check_a11y_labels.py`: كان 1 → **0**.
- `backend/tests/test_task_c_observability.py`: **11 passed**
  (redaction، JSON formatter، اختيار الصيغة، request-id،
  health/version allowlist، metrics shape بلا أسرار، ترتيب
  middleware، HTTP فعلي على /health).
- `tools/test_check_touch_targets.py`: **5 passed**.
- مجاورة: `test_phase7_security -k metrics` و
  `test_smoke16d_rereview -k health`: passed.
- JSX parse للملفات الموبايل المعدّلة 19/19 (@babel/parser).
- لم يُشغّل بناء ويب/موبايل كامل ولا smoke كامل (شجرة متسخة
  بعمل آخرين) — التحقق بصريًا من أرضية اللمس على جهاز حقيقي
  ما يزال مطلوبًا قبل الدمج.
