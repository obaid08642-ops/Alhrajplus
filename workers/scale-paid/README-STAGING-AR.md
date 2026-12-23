# شريحة جاهزة للرفع — تجهيز Staging المدفوع (تكملة PR479، محلي فقط)

تُرفع كما هي تحت `infra/scale-paid/` في الريبو (المسارات داخل stage/ هي مسارات الريبو المقترحة). لا أسرار، لا نشر حي، لا دمج في main من هنا.

| الملف | ما يسدّه |
|---|---|
| config/wrangler.staging.example.toml + wrangler.production.example.toml | 26 D1 صريحة (لا تعليقات «كرر»)، مستهلك media + DLQ ×3، ratelimits ×6، بيئتان منفصلتان |
| config/cache-waf-rules-ar.md | تعابير Cache/WAF جاهزة للإدخال بالترتيب |
| docs/05-staging-runbook-ar.md | خطوات نايف بالضغطات + أسعار مؤكدة + Rollback كامل |
| docs/06-env-vars-ar.md + src/env-guard.mjs | قائمة متغيرات/أسرار fail-closed مختبرة |
| docs/07-cost-table-ar.md | 100k/1M/10M بأسعار أُعيد التحقق منها 2026-12-23 |
| load/k6-2x-peak.js + k6-ws-chat.js | بوابة حمل 2× ذروة (ترفض غير staging) + فحص Hibernation |
| load/smoke-local.mjs | دخان حمل محلي قابل للرمي (ليس إثبات staging) |
| tests/scale-staging.test.mjs | فحوص بنية/حراسة/k6/docs |

تشغيل محلي: `node --test tests/scale-staging.test.mjs && node load/smoke-local.mjs`
قبل الرفع: طابِق مسارات API في k6 (PATH_*) مع الروتس الحقيقية، واسم الدومين في runbook، وموضع `src/index.ts`/migrations مع بنية الريبو الفعلية.
