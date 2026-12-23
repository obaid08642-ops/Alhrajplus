# قواعد Cache + WAF بالتعابير (تُدخل في اللوحة — runbook 05 قسم 8)

استبدل `<domain>` بالدومين الفعلي. الترتيب مهم: الخاص أولًا حتى لا يُكاش أبدًا.

## Cache Rules (Caching ← Cache Rules ← Create rule، بالترتيب)
1. **خاص لا يُكاش**: `(http.request.uri.path matches "^/api/(auth|chat|coins|admin|me)")` ← Cache status: **Bypass**. (الرد نفسه يحمل `private, no-store` من الكود.)
2. **وسائط**: `(http.host eq "media.<domain>")` ← **Cache Everything**، Edge TTL ‏1 سنة، Browser TTL ‏1 سنة (أسماء ملفات بـ hash).
3. **عام قابل للكاش**: `(http.request.method eq "GET" and http.request.uri.path matches "^/api/(home|search|listing)/")` ← Edge TTL: home ‏60s / search ‏30s / listing ‏120s (قاعدة لكل مسار إن لزم) + stale-while-revalidate من هيدر الكود. أي رد مخصص لمستخدم يجب أن يحمل `private, no-store` من الكود فيُستثنى تلقائيًا؛ لا تفعّل Cache Everything على مسارات API أخرى.
4. **أصول ثابتة**: `(http.request.uri.path matches "^/_astro/" or http.request.uri.path matches "\.(js|css|woff2)$")` ← Edge/Browser TTL ‏1 سنة immutable.
5. فعّل **Tiered Cache + Early Hints** (Caching ← Configuration). Cache Reserve اختياري لاحقًا للصور فقط بقياس يثبت الحاجة.

## WAF Rate Limiting (Security ← WAF ← Rate limiting rules — Pro: 10 قواعد، Business: 15)
| المسار | الحد لكل IP | الإجراء |
|---|---|---|
| `/api/auth/*` | 10 / 15 دقيقة | Managed Challenge ثم Block عند التكرار |
| POST `/api/publish` | 30 / ساعة | Challenge (الأدق بالمستخدم داخل Worker/DO) |
| `/api/search*` | 600 / دقيقة | Challenge (البوتات تضرب البحث أولًا) |
| `/api/chat/*` + WebSocket upgrade | 300 / دقيقة | Challenge |
- تحدّي ASN مراكز بيانات معروفة على مسارات **الكتابة فقط** (لا تحظر القراءة/SEO).
- Bot Fight / Super Bot Fight حسب الخطة؛ Turnstile عند الاشتباه فقط لا لكل مستخدم.
- طبقات المعدل ثلاث: WAF حافة ← `[[ratelimits]]` في wrangler (تقريبي لكل موقع) ← DO limiter الدقيق بالمستخدم (`src/rate-limit.mjs`). لا تعتمد على IP وحده للنشر (NAT مشترك).
