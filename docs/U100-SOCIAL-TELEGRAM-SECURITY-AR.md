# U-100 — تقرير أمان social-auth + Telegram (فحص كود فعلي)

الأساس: `origin/main 17eee9b1` (دمج #720)، 2026-12-30 (Asia/Riyadh).
النطاق المفحوص سطرًا/مسارًا: `workers/src/social-auth.mjs` (1652 سطرًا: Google/Apple/Snapchat/X
start/callback، state/PKCE، JWKS/ID-token، resolveAccountPlan)، الربط الفعلي في
`workers/src/phase1-routes.ts` (socialDeps + native Google/Apple + replay claim)،
`workers/src/session-account.mjs` (identities/link-contact/unlink)،
`workers/src/auth-routes.ts` (Telegram start/status/webhook + OTP identity login)،
`workers/src/telegram-username.mjs`، وواجهتا الويب `Auth.js`/`AuthCallback.js`/X/Snap callbacks.
لا اعتماد دخول اجتماعي حي قبل إغلاق P0 — **لا P0 مفتوح في هذا الفحص**؛ P1 الأربعة أدناه أُصلحت محليًا باختبارات.

## ملاحظات مصنفة

### P0 — لا شيء مفتوح
لا تجاوز مصادقة مباشر وُجد: ID-token يُتحقق RS256 فقط (alg confusion مرفوض قبل أي مفتاح)،
iss allowlist، aud/azp، exp/iat/nbf بحدود منتهية، nonce مربوط بالـstate، PKCE S256،
state موقّع HMAC ومشفّر verifier بـAES-GCM ومربوط بالمزود وبالمتصفح (cookie/binder)،
بريده غير الموثق من المزود لا يربط حسابًا أبدًا، webhook Telegram مغلق بلا سر،
وnonce التيليجرام أحادي الاستهلاك ذريًا ومربوط بـpoll token لا يُستنتج من nonce.

### P1 — أُصلحت في هذه الشريحة (4/4)
1. **Pre-hijacking عبر الربط الاجتماعي** (`social-auth.mjs:resolveAccountPlan`):
   بريد موثق من المزود كان يربط تلقائيًا بحساب قائم بريده عندنا **غير موثق** — مهاجم يسجّل
   بريد الضحية بكلمة مرور دون تحقق، ثم أول دخول اجتماعي للضحية يربط هويتها بحساب المهاجم
   الذي يحتفظ بوصول كلمة المرور. مسار OTP البريدي كان عنده الحارس أصلًا
   (`auth-routes.ts:findUserForIdentity`) والاجتماعي يفتقده. الإصلاح: الربط فقط إن كان
   `email_verified_at` للحساب القائم طابعًا حقيقيًا، وإلا conflict
   `email_conflict_unverified_existing`. ومعه: native كان يتخطى بحث البريد لغير الموثق
   فيختار create_user ضد بريد فريد قائم (500/محاولة fork) — الآن يبحث دائمًا فيرجع conflict صادقًا.
2. **هوية مجموعة Telegram** (`auth-routes.ts:handleTelegramWebhook`): اعتماد `/start <nonce>`
   لم يفحص `chat.type` ولا `from.id`؛ في مجموعة `chat.id` هو معرّف المجموعة المشترك،
   فالاعتماد هناك يربط/ينشئ حسابًا مشتركًا يستطيع أي عضو لاحقًا المطالبة به.
   الإصلاح: الاعتماد وجهة الاتصال والرد تتطلب محادثة private و`from.id === chat.id`؛
   غياب النوع/المرسل يفشل مغلقًا. (fixtures الاختبار القديمة بلا type/from حُدّثت لشكل Telegram الحقيقي.)
3. **Login CSRF برابط binder** (`social-auth.mjs:handleSocialAuthCallback`):
   `browser_binder` كان يُقبل من query string، فيستطيع مهاجم بدء تدفقه وصنع رابط callback
   مباشر بـcode+state+binder خاصته لضحية، معتمدًا فقط على علامة pending في الواجهة.
   الإصلاح: binder من POST body فقط (وهو شكل واجهة X/Snap الفعلي من sessionStorage).
4. **Apple form_post يفقد كوكي state** (`handleSocialAuthStart`): كوكي `SameSite=Lax`
   تُحجب في cross-site POST بعد نافذة Lax+POST (~دقيقتين في Chrome)، فدخول Apple البطيء
   يفشل `invalid_state`. الإصلاح: `SameSite=None; Secure; HttpOnly` لـApple فقط
   (خاصية login-CSRF باقية: قيمة الكوكي يجب أن تساوي state المقدم والمهاجم لا يزرعها)،
   ومسح الكوكي بنفس السمات.

### P2 — موثقة، لم تُصلح هنا (سبب صريح لكل واحدة)
5. **state غير أحادي الاستخدام**: إعادة تشغيله داخل TTL (10 دقائق) تحتاج code مزود جديدًا
   أحادي الاستخدام + cookie/binder نفس المتصفح، فالخطر محدود؛ الإغلاق الكامل يحتاج مخزن
   nonce في D1 (هجرة جديدة بقرار/ترتيب مالك) — مؤجل موثق في رأس الملف أصلًا.
6. **Native nonce اختياري**: إن لم يرسل العميل nonce لا يُفحص nonce التوكن؛ يخففه replay
   claim الأحادي (`native_token_replays`) وaud المقيد. إلزام nonce يكسر عملاء حاليين — قرار عميل/مالك.
7. **فك ربط الهوية بلا إعادة مصادقة** (`handleUnlinkIdentity`): جلسة مسروقة تستطيع فك
   هويات الضحية (قفل/استمرارية) رغم حارس آخر وسيلة دخول. الإصلاح يحتاج سباكة إثبات
   كحذف الحساب (password/OTP/MFA) — شريحة مستقلة لا ترقيع صامت.
8. **توكنات في fragment بعد callback المتصفح** (access+refresh): محروسة بعلامة pending
   لتبويب بدأ التدفق وتُمسح من URL، لكن refresh في fragment يبقى سطح تاريخ/امتدادات.
   بديله كوكي جلسة httpOnly — قرار معماري مالك.
9. **X/Snapchat بلا بريد**: حسابات مكررة لمن دخل بريديًا ثم اجتماعيًا؛ وApple private-relay
   لا يطابق البريد الحقيقي. منتج/ربط يدوي، لا ثغرة.
10. **علامة pending في الواجهة مربوطة بالمزود لا بالـstate**: حقن fragment أثناء تدفق
    بدأه التبويب نفسه نافذة سباق ضيقة؛ ربطها ببصمة state تحسين واجهة لاحق.

### P3 — ملاحظات
11. JWKS: kid مجهول بعد انتهاء cache يسبب جلبين متتاليين؛ negative-cache 60 ثانية موجود ضد التضخيم.
12. كوكي `oauth_state` بلا بادئة `__Host-` ومسارها `/api/auth`؛ وcallback JSON لا يمسحها
    (مسحها في مسار إعادة توجيه المتصفح فقط) — تنتهي بـMax-Age=600.
13. نطاق scope التوكن المرجع من المزود لا يُفحص (تخفيض scope لا يمنح أكثر من profile).
14. سر webhook: مقارنة ثابتة الزمن تقريبًا مع تسرب طول؛ حد أدنى 16 حرفًا وfail-closed.
15. `update_id` التيليجرام بلا dedup صريح؛ إعادة التشغيل آمنة بانتقالات الحالة
    (pending→approved→consumed ذرية) واختُبرت.
16. حد المعدل العام في `index.ts` يعتمد `cf-connecting-ip`؛ بدونه لا bucket — طبقة WAF مالك.
17. توكن بوت Telegram في مسار URL لطلبات Bot API (شكل Telegram الرسمي)؛ لا يُسجَّل في الردود.

## اختبارات هذه الشريحة
`workers/test/u100-social-telegram-security-20261230.test.mjs` (7 اختبارات):
pre-hijack (ربط/قمامة طابع/مسار شرعي)، binder query مرفوض قبل أي تبادل code وبـPOST مقبول،
كوكي Apple None مقابل Google Lax، replay state منتهٍ/عابر مزود/متلاعب،
webhook مزور السر لا يعتمد، مجموعة/مرسل غير مطابق/بلا نوع لا يعتمد وإعادة webhook لا تغيّر chat،
nonce مستهلك لا يصدر جلسة ثانية. قائمة على SQLite حقيقي بكل الهجرات لجزء Telegram.
