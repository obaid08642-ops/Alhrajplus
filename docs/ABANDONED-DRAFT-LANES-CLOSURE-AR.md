# إغلاق: نudge المسودات المهجورة + مسارات أولوية الإشعارات — 2026-12-12

محلي في `seo-wt` فقط، بلا GitHub. يغلق العلم المفتوح في
`POST90-FINAL-INVENTORY-AR.md` §٢ وبند `POST90-REMAINING-AUDIT-AR.md`
‏٢أ-٦ (حصص أولوية إشعارات/collapse) في نطاقه القابل للبناء محليًا.

## ١. نudge المسودات: من جدول بلا كاتب إلى المصدر الحقيقي
- `_process_abandoned_drafts` كان يقرأ `draft_listings` بعد تقاعد
  مسار `POST+DELETE /api/users/me/draft-listing` (كاتبه الوحيد)،
  فلا يطلق أبدًا. الآن يقرأ `listing_drafts` مباشرة.
- النطاق: مسودات `kind=create` + `status=active` فقط (التعديل
  إعلانه حي، و`publishing` قيد النشر، و`published` شاهد منتهٍ)،
  ذات معنى (`listing_drafts.is_meaningful` مرآة `isMeaningfulDraft`
  في الويب/الموبايل — لا نudge لقشرة فارغة)، غير منتهية، خاملة
  بعد القطع (١٠ دقائق من العامل)، وبلا تذكير لهذه الخمولة.
- `abandoned_reminded_at` جديد على المسودة: يُختم ذريًا بشرط
  `updated_at`/`version` المشاهدين (لا نudge مزدوج بين عاملين،
  ولا لمستخدم استأنف للتو)، ويُعاد تسليحه (`None`) عند
  `autosave_draft` و`fail_publish` فالعودة ثم الهجر ينبّه ثانية.
  قمع السقف/الإجازة/الكتم يرجع بالختم للتجربة لاحقًا؛ إلغاء
  الاشتراك نهائي لهذه الخمولة. مفتاح dedupe مربوط بالنسخة
  (`abandoned_draft:{uid}:{draft}:v{version}`).
- الحمولة تحمل `draft_id` + دولة المسودة؛ حُذف تنظيف
  `draft_listings` عند النشر وحلّ فهرس المسح
  `(status,kind,abandoned_reminded_at,updated_at)` محل فهارس
  الجدول الميت في `security_ops` وبدء التشغيل. لا قارئ ولا كاتب
  لـ`draft_listings` في كود الإنتاج بعد الآن (تبقى إشارة دخان
  تتحقق أن لا صف يُكتب).

## ٢. مسارات أولوية الإشعارات (كانت غائبة)
كل push كان يخرج بأولوية Expo ‏`high` وTTL ويب ثابت ٢٤ ساعة،
فينافس التذكيرُ التسويقي مكالمةً واردة على حصة المزوّد العالية.
- `notification_engine`: مسارات `critical/normal/bulk` (نفس أسماء
  طابور المهام) + `classify_lane` + `LANE_POLICY` (أولوية Expo،
  Urgency ويب RFC 8030، TTL) + `collapse_key` (Topic ويب؛ أنواع
  قابلة للطي فقط، مفتاح مهشّم ≤٣٢ حرفًا).
- critical: مكالمة/رسالة/مزاد/مشاهدة/رفض إعلان أو KYC/إشراف.
  bulk: التسويق + بث الأدمن. الباقي والمجهول normal أبدًا bulk
  صامتًا. فصل الحصص: سقف التسويق (٢/يوم، ٥/أسبوع) يخص مجموعة
  التسويق داخل bulk فقط؛ critical/normal لا تستهلكه، وبث الأدمن
  bulk توصيلًا بلا سقف تسويقي (جمهوره مفلتر إلغاءً أصلًا).
- التوصيل موصّل من الطرف للطرف: `_notification_payload` يختم
  `lane`/`collapse_key` مركزيًا، الصف يحمل `lane`، و
  `push_service.send_push_to_users` (و`expo_send_push`) يطبق
  الأولوية/TTL/Urgency/Topic. قناة أندرويد تبقى `default`
  بأهمية MAX في كل المسارات (تكليف المالك: صوت ووصول والتطبيق
  مغلق) — المسارات ترتّب التوصيل ولا تُسكت إشعارًا.
- تنظيف tokens الميتة كان موجودًا أصلًا (Expo
  `DeviceNotRegistered` + ويب 404/410) ولم يُعد بناؤه.

## ٣. اختبارات
`backend/tests/test_abandoned_draft_nudge_lanes.py` ‏(10):
تصنيف/سياسة/طي، أسلاك Expo+ويب لكل مسار، ختم الصف، مصدر
المسودات (استبعاد edit/publishing/published/منتهية/طازجة/فارغة/
مذكّرة/صف legacy وحده)، إعادة التسليح بالحفظ التلقائي، رجوع
الختم عند السقف، إلغاء الاشتراك. الجوار أخضر: axis2 + task-b +
listing-drafts + security-ops + question-prefs + batch2 +
phase5 = ‏123 ناجحة مع الجديد. فشلات `test_phase3_closure`
الأربعة (d13/d16/d17) سابقة موثقة في جرد POST90 وليست من هنا.
