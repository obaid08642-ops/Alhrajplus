# تحقق ما بعد دمج #90 — Alhrajplus (2026-12-12)

## نطاق التحقق
- الشجرة المفحوصة: worktree نظيف جديد `~/workspace/alhraj-audit/post90-verify-wt` عند `origin/main` = `bca16ea` (Merge PR #90)، `git status` نظيف (0) قبل وبعد الفحص.
- لم يُلمس `seo-wt` المتسخ (فرع muse/seo-s1) إلا بكتابة هذا التقرير. لا كتابات GitHub، لا إصلاحات في شجرة التحقق.

## النتيجة العامة
**main المدمج سليم في كل ما فُحص: smoke 755/755، وكل الحراس خضراء.** الاستثناء الوحيد ملاحظة محتوى (أدناه): ثلاثة ملفات متوقعة غير موجودة على main أصلًا.

## 1) Smoke harness
- `tools/smoke_local.py` بـ venv `~/workspace/.tools/alhraj-venv` (Python 3.12.3): **755/755 passed، exit 0**، زمن 2m30s.
- ملحوظة غير مُفشِلة: رسائل `[IndexNow] delivery failed: InvalidURL` أثناء التشغيل المحلي (لا SITE_URL حقيقي محليًا) — متوقعة في بيئة محلية ولا تُحسب فشلًا؛ فحص «domain plug-in robots+sitemap+llms follow SITE_URL» نفسه PASS.

## 2) الحراس (كلها exit 0)
| الحارس | النتيجة |
|---|---|
| `tools/check_wiring.py` | routes 524، client calls 419، broken 0، unwired 87 (كلها allowlisted) — passed |
| `tools/i18n_source.py check` | 3566 مفتاح، 0 مشاكل |
| `tools/check_i18n_coverage.py` | 2306 مفتاح مستخدم، كلها موجودة في الجدول |
| `tools/check_i18n_guard.py` | passed — لا نصوص عربية UI جديدة غير مترجمة |
| `tools/check_a11y_labels.py` | 0 مخالفات |
| `tools/check_design_tokens.py` | 16 زوج web × ثيمين + 19 زوج mobile × ثيمين، 0 drift، 0 hex صلب خارج ملفات التوكنز |
| `tools/check_seo_guard.py` | **58/58** checks passed |
| `tools/check_speed_budget.py` | OK (img lazy 28/39 = 71.8%، fonts 4 عائلات/13 وزن، render-blocking 1) — جزء الـbundle **SKIPPED** لأنه لا يوجد `frontend/build` في worktree نظيف (قيد بيئة، ليس عيبًا) |
| `tools/route_coverage.py` | app 552/556 = 99.3%، locations 14/14 = 100%؛ unmatched المتعمدة (coins buy/purchase وpayments checkout المرفوضة بالتصميم) ظاهرة كما هو متوقع |
| `backend/build_locations_data.py --check` | exit 0 — SA 3023 (3 ملفات)، EG 7186 (6 ملفات)، AE 215، KW 154، OM 119، QA 115، BH 80؛ الـJSON الملتزم مطابق لتحويل جديد byte-for-byte |

## 3) محتويات #90 وما حوله على main
- **#90 نفسه صغير**: 3 commits (chunk 0/1/2)، 4 ملفات فقط مقابل الأب الأول `d600058` (#89): `frontend/src/auto_translations.json` (+49)، `frontend/src/i18n/auto_bn.json`، `frontend/src/i18n/auto_hi.json`، `mobile/src/I18nContext.js`. كلها موجودة وسليمة (i18n check أعلاه + parse أدناه).
- `.github/workflows/e2e-mobile.yml` **موجود على main** (Maestro، مُبوَّب بمتغير `E2E_MOBILE_ENABLED` — لا يعمل حتى يفعّله المالك؛ بجانبه `i18n-guard.yml` فقط).
- تقسيم المواقع موجود: `backend/locations_data/` فيه **25 ملفًا**، أكبرها `EG_part3.json` بحجم **822,931 بايت** (~0.82 MB) — كل الأجزاء تحت ~0.83 MB، لا ملف ضخم واحد.
- ⚠️ **غير موجود على main**: `backend/media_storage.py` و`backend/edge_cache.py` و`backend/counter_batch.py` — لا وجود لها في أي مكان بالشجرة، ولا أي إشارة إليها في كود main (grep في backend/frontend/mobile/docs/tools = صفر)، ولا في تاريخ git (`git log --all -- <paths>` = صفر). الثلاثة موجودة فقط في `seo-wt` المحلي غير المدمج. أي أنها **لم تُدمج بعد** (ليست عيبًا في main ولا كسرًا — لا شيء على main يستوردها)، لكن إن كان المتوقع أنها وصلت مع #88/#89/#90 فهذا لم يحدث؛ ما زالت تنتظر PR من seo-wt.

## 4) JSX / بناء الويب
- لا `node_modules` في الـworktree النظيف، فلم يُشغَّل بناء CRA كامل (مكلف). بدلًا منه parse فعلي بـ `@babel/parser` (من node_modules الخاص بـ seo-wt، قراءة فقط): **264/264** ملف `.js/.jsx` في `frontend/src` + `mobile/src` تُحلَّل بنجاح، صفر أخطاء syntax — يشمل `mobile/src/I18nContext.js` المعدَّل في #90.
- جزء bundle في speed budget تخطّى لنفس السبب (لا build) — مذكور صراحة في مخرجات الحارس.

## 5) عيوب على main المدمج
- **لا عيوب وظيفية وُجدت**: لا فشل smoke، لا فشل حارس، لا ملف مكسور.
- الملاحظة الوحيدة هي بند «غير موجود على main» أعلاه (media_storage / edge_cache / counter_batch) — قرار/متابعة للوالد: رفعها في PR لاحق من seo-wt إن كانت مطلوبة، لا إصلاح هنا.
- قيود بيئة مميزة عن العيوب: تخطي bundle-speed (لا build)، رسائل IndexNow المحلية، وe2e-mobile المُبوَّب بمتغير المالك.
