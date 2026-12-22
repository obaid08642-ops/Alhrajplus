# إعداد TURN لمكالمات الصوت/الفيديو — TURN setup

## الحالة الصادقة الآن / Current honest state

- TURN **غير مهيأ** في الإنتاج حتى تاريخ هذا الملف. المكالمات تعمل
  STUN فقط (`stun:stun.l.google.com:19302`)، وقد تفشل على الشبكات
  المقيدة (NAT صارم/شبكات شركات/بعض شبكات الجوال).
- الويب والجوال يعرضان ملاحظة صريحة عند غياب TURN
  (`video-call-turn-note` / تحذير المكالمة الصوتية) — لا يُدّعى أن
  الترحيل يعمل وهو غير موجود.
- TURN is **not configured** in production. Calls are STUN-only and
  may fail on restrictive NATs. Web and mobile show an honest
  TURN-unconfigured note until a provider is wired.

## ما هو جاهز في الكود / Already wired in code

1. الخادم: `GET /voice/ice-servers` (مستخدم مسجل فقط،
   `Cache-Control: private, no-store`) يقرأ `TURN_ICE_SERVERS_JSON`
   من بيئة النشر فقط — لا بيانات اعتماد في الكود أبدًا — ويعيد
   `ice_servers` + `relay_configured` + `turn_config_error` بصدق
   (JSON تالف = STUN فقط + `turn_config_error: true`).
2. العملاء (ويب/جوال): يطلبون ICE servers قبل إنشاء
   `RTCPeerConnection`، ولا يعتبرون TURN مهيأً إلا بوجود
   `turn:`/`turns:` مع `username` و`credential` معًا.
3. `backend/.env.example` يوثق المتغير فارغًا (STUN فقط).

## خطوات المالك / Owner steps (لا يمكن تنفيذها من الكود)

1. اختر مزود TURN (قرار مالك/تكلفة): Cloudflare Calls TURN، أو
   Twilio، أو Metered، أو coturn ذاتي الاستضافة. فضّل بيانات
   اعتماد قصيرة العمر إن دعمها المزود.
2. في لوحة بيئة الخادم (Render/المضيف الحالي) عيّن:

   ```text
   TURN_ICE_SERVERS_JSON=[{"urls":["turn:<host>:3478?transport=udp","turns:<host>:5349?transport=tcp"],"username":"<user>","credential":"<secret>"}]
   ```

   لا تضع القيمة الحقيقية في Git أو المحادثة أو لقطات الشاشة.
3. أعد نشر/تشغيل الخادم حتى يقرأ البيئة الجديدة.
4. تحقق بحساب مسجل (استبدل النطاق والتوكن محليًا، لا تشاركهما):

   ```bash
   curl -s -H "Authorization: Bearer <token>" \
     https://<backend-host>/voice/ice-servers
   # المتوقع: relay_configured=true و turn_config_error=false
   # ووجود turn:/turns: مع username/credential في ice_servers
   ```

5. افتح مكالمة فيديو: يجب أن تختفي ملاحظة
   `video-call-turn-note`. إن بقيت، فالتهيئة لم تصل للعميل.

## إثبات الجهازين / Two-device call proof (ما زال مستحقًا)

لا يُعتبر الاتصال مثبتًا بمجرد الدمج أو نجاح CI. الإثبات المطلوب
على أجهزة حقيقية، بعد تهيئة TURN وبناء جوال جديد:

1. حسابان مختلفان على جهازين (Android + iPhone إن أمكن)، شبكتان
   مختلفتان (واي فاي + بيانات جوال).
2. مكالمة صوتية: رنين/قبول/صوت بالاتجاهين/كتم/إنهاء.
3. مكالمة فيديو: صورة محلية وبعيدة/إيقاف كاميرا/تبديل كاميرا/إنهاء.
4. رفض مكالمة واردة، وانقطاع شبكة أثناء المكالمة (إعادة توصيل ICE).
5. تأكيد اختفاء ملاحظة TURN غير المهيأ، وتسجيل النتيجة بالتاريخ
   والأجهزة والشبكات. iOS المتخطى في CI ليس أخضر، والدمج ليس
   إثباتًا للعمل على جهاز.

Direct classifieds only; no payments/escrow/shipping/guarantee.
