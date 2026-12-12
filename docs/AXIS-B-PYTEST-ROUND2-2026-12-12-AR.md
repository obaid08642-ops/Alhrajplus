# محور B — جولة pytest الثانية (2026-12-12)

> بلا أي كتابة GitHub. المدموج ≠ حي، ولا نشر إنتاجي.
> seo_s3 cache-control كان أخضر أصلًا (وثيقة محور B الأولى) فلم يُلمس.

## القياس
- بداية الجولة (غير الشبكي، 168 ملفًا): 1848 ناجح / 27 فاشل بعد
  إصلاح أول 20 في عنقودي smoke13/14/15+trust+competitor و
  phase3/phase4-localization (كان المتبقي المسجل 69).
- بعد الجولة: **1871 ناجح / 0 فاشل** (غير الشبكي كاملًا) +
  دخان محلي `tools/smoke_local.py` ‏**757/757**.
- الشبكي (20 ملفًا: haraj_plus/iteration*/iter12–21/new_features)
  ما زال خارج الجناح الافتراضي: يحتاج خادمًا/staging أو وسم marker.

## عيوب منتج حقيقية أُصلحت
1. `taxonomy_validation`: `cf.vin`/`cf.imei` كانت تُرفض «حقول
   غير معروفة» قبل أن يصلها `_identifier_updates` الموثّق كمصدر
   legacy للتحقق والإخفاء — أُضيفتا للمفاتيح المعروفة فيصل
   الإخفاء (masked + hash فقط) كما هو مصمم.
2. `server.list_listings`: خطوة funnel ‏«search» لم يكن لها مُصدِر
   (لا خادم ولا عميل) فتظهر صفرًا دائمًا — الآن حدث خادمي
   fire-and-forget عند q غير فارغ، بلا نص الاستعلام.

## عقود بالية حُدّثت للسطح الحي (لا تخفيف تأكيد)
- `/search` و`geo/search|districts|cities` متقاعدة POST90:
  الاختبارات صارت تقفل غيابها وتؤكد السلوك على `list_listings`
  (q + فلاتر + مجموع دقيق) والمواقع الثابتة.
- fixtures لم تكن تبدّل `db_read` فهربت قراءات لMongo حقيقي
  (trust_filters، competitor، smoke14 map) — نفس جذر hide-mute.
- كاش القوائم بمفتاح URL: طلبات اختبار بسلسلة استعلام فارغة
  قرأت صفحات مخزنة من اختبارات سابقة — صارت تحمل معاملاتها.
- outage فلتر individual: صار عبر `_seller_level_trader_ids`
  (المسار الطبيعي يُدخل الفرد الحقيقي ويستبعد المتجر؛ العطل
  يرد فارغًا صادقًا).
- Depends مباشرة: `admin_reports(Response())`،
  `ai_suggest_notifications(user=)`، contact-status user.
- عقود توسعت/تغيّرت: salary_min مطلوب، صورة autofill تُتحقق
  بالmagic، عملة أجنبية تُستبعد من عينة السعر، view dedupe،
  شرق مدينة نصر canonical، مفاتيح integrity مُطبّعة عربيًا،
  KYC flag-off في feature flags، VIN لا يظهر في schema/sections،
  duplicate-report يحمل الطابع، contact changed، leaderboard
  qualified-only، boost في dialog/featureBoost، hosts في
  siteConfig، BSON Regex، heal flag bulk_write غير متزامن.
- fakes ناقصة أُكملت: `$exists/$not` وsort مركّب و`$push` و
  matched_count وfind_one/blocks/cursor sort|skip|limit.

## الملفات
منتج: `backend/server.py` (بحث analytics فقط) +
`backend/taxonomy_validation.py` (vin/imei).
اختبارات: smoke13/14/15، trust_filters، competitor_gap،
phase3_closure، phase4_listing_localization، phase3_country_policy،
phase2_integrity، remaining_build، phase13_rollout،
agent_discovery، listing_detail_sections، phase10_seo،
phase4_account، phase9_contact، phase9_seo_mobile،
public_visibility، realtime_presence، seo_slice_hardening،
smoke_round4/5/6، هذه الوثيقة. لا سلاسل واجهة جديدة.

## المتبقي الصادق
- الجناح الشبكي 20 ملفًا بلا خادم (قرار marker/staging).
- فرق server.py ‏146 ملفًا مختلفًا عن main وتسليمه المتسلسل
  (محور التسليم، لا هذه الجولة). لا نشر إنتاجي.
