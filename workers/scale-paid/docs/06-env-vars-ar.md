# متغيرات البيئة والأسرار — Fail-Closed (2026-12-23)

القاعدة: أي متغير/سر مطلوب ناقص أو بقيمة `REPLACE_*` = الـ Worker يرفض التشغيل (`src/env-guard.mjs`) بدل أن يعمل نصف مكسور. الأسرار تُدخل من لوحة Cloudflare (Settings ← Variables and Secrets ← Encrypt) أو `wrangler secret put` — لا في الكود ولا الشات ولا الذاكرة. لا توجد أي متغيرات دفع/ضمان/شحن: نموذج مباشر فقط.

## متغيرات عادية (wrangler [vars] — ليست أسرارًا)
| الاسم | staging | production | ملحوظة |
|---|---|---|---|
| APP_ENV | staging | production | أي قيمة أخرى = رفض تشغيل |
| CACHE_VERSION | v3 | v3 | رفعها يبطل كلاسات كاش كاملة |
| COUNTRIES | EG,SA,AE,KW,QA,BH,OM | نفسه | عزل كامل بين الدول |
| SHARD_COUNTS | EG:8,SA:4,AE:2,KW:1,QA:1,BH:1,OM:1 | نفسه | تغييرها يحتاج ترحيلًا لا تعديلًا حيًا |
| PUBLIC_BASE_URL | REPLACE → دومين staging | REPLACE → الدومين الفعلي | staging على دومين إنتاج = رفض |
| MEDIA_BASE_URL | REPLACE → دومين وسائط staging | REPLACE → دومين الوسائط | دومين R2 مخصص |
| FEATURE_CHAT / FEATURE_AUCTIONS | on | on | |
| FEATURE_CALLS / FEATURE_PUSH | off | off | on بدون أسرارها = رفض تشغيل |
| KILL_PUBLISH / KILL_SEARCH_HEAVY | off | off | مفاتيح إيقاف طوارئ (KV لاحقًا للقلب دون نشر) |

## أسرار مطلوبة دائمًا
| الاسم | الغرض | من يضعه |
|---|---|---|
| AUTH_JWT_SECRET | توقيع جلسات/توكنات المستخدمين (عشوائي طويل) | نايف في اللوحة |
| TURNSTILE_SECRET_KEY | تحقق Turnstile عند التسجيل/النشر المشبوه | نايف من لوحة Turnstile |

## أسرار مشروطة بالميزة (fail-closed)
| الميزة | الأسرار | بدونها |
|---|---|---|
| FEATURE_CALLS=on | TURN_KEY_ID + TURN_API_TOKEN | رفض تشغيل كامل |
| FEATURE_PUSH=on | WEB_PUSH_VAPID_PRIVATE_KEY | رفض تشغيل كامل |
اختيارية لاحقًا عند تفعيل قنواتها (نفس القاعدة عند إضافتها): مفاتيح SMS/Email للإشعارات، OAuth client secrets — تُضاف هنا وفي env-guard معًا قبل أي تفعيل، ولا تُخترع قيمها.

## روابط Bindings مطلوبة (يتحقق منها env-guard)
DB_GLOBAL + DB_{EG_0..7,SA_0..3,AE_0..1,KW_0,QA_0,BH_0,OM_0} + DB_SEARCH_{EG,SA,AE,KW,QA,BH,OM} ‏(26 D1) + MEDIA + MEDIA_ARCHIVE ‏(R2) + CONFIG ‏(KV) + CHAT/AUCTION/RATE_LIMIT ‏(DO) + Q_INDEX/Q_NOTIFY/Q_MEDIA ‏(Queues) + RL_SEARCH/RL_PUBLISH/RL_CHAT/RL_AUTH/RL_BID/RL_UPLOAD ‏(Rate Limiting).
معرّفات D1/KV (`REPLACE_*_ID`) ليست أسرارًا لكن بقاء أي REPLACE في ملف منشور = خطأ تجهيز يوقفه فحص ما قبل النشر.
