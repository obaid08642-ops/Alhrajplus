# مسحات أمان محلية — 2026-12-31 (جزئيات متبقية، تقرير 22 بند 8)

أدوات نُزّلت وشُغّلت محليًا على فرع `slice/post723-all-20261231`
(`f6547aff`). لا نشر ولا إصلاح تاريخ ولا تدوير أسرار هنا — تلك
محجوبة مالك كما كانت.

## Gitleaks 8.24.3

- شجرة العمل (`gitleaks dir`): **41 نتيجة**، فُرزت كلها يدويًا:
  34 في اختبارات (JWT وهمي، مفاتيح idempotency، أسرار اختبار
  تُرمى)، والباقي: placeholder في مثال `SEO_IMPLEMENTATION.md`،
  مفتاح صفحة تصدير تصميم في `docs/design/Home.dc.html`، ثابت
  مفتاح تخزين في `mobile/src/ratingPrompt.js`، و3 إيجابيات
  كاذبة على أسماء أعمدة `r2_key` في `media-routes.ts` وواحدة
  على `R2_QUOTA_BYTES` في `render.yaml`. **صفر سر حي في الشجرة.**
- التاريخ الكامل (`gitleaks git` بالإعداد الموجود `.gitleaks.toml`
  من #722): 1791 commit، **102 نتيجة** (87 generic-api-key،
  10 private-key، 3 curl-auth-header، 2 jwt) — الغالبية الساحقة
  نفس تركيبات الاختبار عبر commits متكررة، وprivate-key في
  ملفات Markdown قديمة (`FINAL_ANSWER.md` وأخواتها من commit
  الاستيراد الأول) تحتاج حكم مالك: إن كانت مفاتيح حقيقية فهي
  ضمن بند تدوير الأسرار + تطهير التاريخ المحجوب أصلًا
  (VAPID وغيره)، ولا تُخفى بإضافة allowlist.
- ملحوظة تشغيل: قوائم السماح في `.gitleaks.toml` تعمل في وضع
  `git` (مسارات نسبية للريبو) ولا تُطبَّق في وضع `dir` بهذا
  الإصدار — المسح المعتمد هو `gitleaks git`.

## OSV-Scanner 2.2.4

المجموع **597 ثغرة** في 4 ملفات قفل (workers نظيف: حزمتان،
صفر):

| الملف | ثغرات | حزم |
|---|---|---|
| `frontend/yarn.lock` | 181 | 47 |
| `mobile/yarn.lock` | 237 | 41 |
| `backend/requirements.txt` | 89 | 11 |
| `backend/requirements-dev.txt` | 90 | 12 |

- أغلبها transitive في أدوات بناء/تطوير (webpack-dev-server،
  node-forge عبر أدوات، tar/undici عبر Expo…) لا تصل للمستخدم.
- مباشرة تستحق ترقية في شريحة اعتماديات مستقلة ببواباتها:
  `axios 1.19.0 ← 1.22.0` (ويب+موبايل، 14 إشعارًا)،
  `react-router 7.18.2 ← 7.18.5+` (6)، وbackend متقاعد أصلًا
  (U-064: حذفه قرار مالك، فترقية `cryptography/filelock/
  urllib3/pymongo` فيه بلا قيمة إن حُذف).
- لم تُرفع الاعتماديات في هذه الشريحة بصدق: لا yarn ولا
  node_modules في هذا الـworktree، ورفع lockfile بلا تثبيت
  وبوابات (jest+بناء ويب، عقود موبايل) تخبط غير موثّق.
  الشريحة التالية: ترقية مباشرة + resolutions للـtransitive
  الحرجة ثم إعادة OSV وقياس الفرق.

## Semgrep

حاولنا تثبيته محليًا (`pip install semgrep` في venv) وفشل:
`No space left on device` في بيئة العمل الحالية. يبقى بند CI
بعد workflow مالك أو بيئة بمساحة كافية — لا ادعاء تشغيل.
