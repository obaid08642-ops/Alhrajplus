# مصدر الحقيقة الواحد — Backend (S24 / U-064)

قرار معلن وملزم من شريحة S24 (2026-12-30):

## المعتمد للإنتاج

- **Cloudflare Workers** (`workers/src`) هو الـbackend الوحيد.
- **D1** (`workers/migrations`) هي قاعدة البيانات الوحيدة، مع R2/KV/Queues/DO
  كما في `workers/wrangler.toml`.
- كل عميل (ويب/موبايل) يتصل بـWorkers فقط. حارس التوصيل
  `tools/check_wiring.py` يفحص Workers ويفشل عند كسر مسار عميل،
  وفهرس `route-table-index.json` (U-101) يصنّف كل مسار وجدول
  ببند/مالك (وجدول بفئة احتفاظ) ويفشل عند أي يتيم جديد.
- عملات الإحالة المكتسبة باقية كما هي في Workers؛ لا دفع/محفظة أبدًا.

## المتقاعد رسميًا (Python/Mongo)

- `backend/` (FastAPI/Mongo) **متقاعد**: لا عميل عليه، لا نشر له،
  حدوده الصريحة: أرشيف مرجعي للقراءة فقط. لا ميزة جديدة فيه،
  ولا إصلاح سلوك فيه؛ أي فجوة تُبنى في Workers ببندها.
- مسارات النشر المتنافسة معطلة/مؤرشفة في الإعدادات:
  - Render: `render.yaml` بـ`autoDeploy: false` وموسوم RETIRED.
  - Cloud Run: ملفات `cloudbuild*.yaml` مؤرشفة في `docs/legacy/`.
  - Firebase: rewrites الـ`/api/**` والـSEO تشير إلى
    `api.shaary.net` (Workers) لا إلى Cloud Run.
  - Vercel: `deploymentEnabled: false` أصلًا في `vercel.json`.
  - `Dockerfile`/`Procfile` موسومان RETIRED؛ `DEPLOYMENT.md` منسوخ.
- حذف الكود نفسه (backend/ وملفات legacy) قرار مالك لاحق بعد إثبات
  حي أن لا خدمة قديمة تستقبل حركة؛ لا حذف أعمى في هذه الشريحة.
  إطفاء أي خدمة Render/Cloud Run/Firebase ما تزال حية في حسابات
  المالك خطوة مالك (محجوب موثق)، لأن الريبو لا يثبت حالة الحسابات.

## إثبات محلي قام عليه القرار

- جرد Workers: 636 مسارًا مصنفًا بلا يتيم، 170 جدول D1 مصنفًا.
- حارس توصيل: 534 نداء عميل، كسران معروفان فقط (OAuth callback
  سناب/X — U-022) و144 مسارًا بلا عميل مبررة بندًا بندًا.
- مسارات debug (`/api/debug/*`) محذوفة من Workers.
- بوابات الشريحة بأرقامها في تقرير S24؛ ما لم يُثبت حيًا/جهازًا
  لا يُدّعى.

## وثائق مرتبطة

- `route-table-index.md/json` — فهرس U-101 المولّد.
- `inventory.md` — جرد Python/أدوات/وثائق/ازدواج (U-104/105/111/114/117).
- `ci/` — ملفات workflows جاهزة للمالك (صلاحية workflows عنده).
