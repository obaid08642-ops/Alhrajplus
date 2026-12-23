# قواعد كاش وحماية (تُطبق في لوحة Cloudflare — أمثلة بدون أسرار)

## Cache Rules (بالترتيب)
1. `hostname eq media.<domain>` → Cache Everything، Edge TTL سنة، Browser TTL سنة (أسماء ملفات بـ hash).
2. `path matches ^/api/(home|search|listing)/` و GET بدون Authorization → Edge TTL 30–120s + stale-while-revalidate (انظر src/cache-keys.mjs).
3. `path starts /api/(auth|chat|coins|admin|me)` → Bypass cache + `private, no-store`.
4. أصول Pages الثابتة (`/_astro/*`, `*.js/css` بـ hash) → سنة immutable.
5. فعّل Tiered Cache + Early Hints؛ Cache Reserve اختياري لاحقًا للصور فقط إذا أثبتت القياسات أن نسبة إصابة الكاش منخفضة (تكلفته في docs/01).

## WAF / Rate Limiting (Pro: 10 قواعد، Business: 15)
- `/api/auth/*`: ‏10/15د لكل IP → Managed Challenge ثم Block.
- `/api/publish` POST: ‏30/ساعة لكل IP (الحد الأدق بالمستخدم داخل الـ Worker).
- `/api/search`: ‏600/دقيقة لكل IP → Challenge (البوتات تضرب البحث أولًا).
- `/api/chat/*` و WebSocket upgrade: ‏300/دقيقة لكل IP.
- حظر/تحدي: ASN مراكز بيانات معروفة على مسارات الكتابة فقط (لا تحظر القراءة/SEO).
- Bot Fight / Super Bot Fight حسب الخطة؛ Turnstile على التسجيل والنشر عند الاشتباه فقط (لا تعاقب كل مستخدم).

## تنبيهات إنفاق (إلزامي قبل الإعلانات)
- Billing alerts عند 50%/80%/100% من ميزانية شهرية يحددها نايف.
- Workers + Durable Objects spending limits منفصلة لكل منتج.
- تنبيه يومي: D1 rows_read، R2 Class A، DO duration، Queue backlog/DLQ.
