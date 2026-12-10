# Phase 1 — تصميم التصنيفات والكتالوجات والحقول (مواصفة تنفيذ)

> الحالة: مواصفة معتمدة للتنفيذ داخل Phase 1 من خطة «من الصفر»
> (`docs/FROM-SCRATCH-PLAN-AR.md`). الأساس المقاس: فرع
> `muse/phase1-taxonomy` فوق إصلاحات Phase 0 (`6b2e9c8`).
> الأسواق: SA/AE/KW/QA/BH/OM/EG. اللغات: ar/en/ur/hi/bn/fr.
> قاعدة المالك السارية: المنصة لا تحجز مالًا — لا حقول دفع/ضمان وسيط في أي تصنيف.

---

## ١) تدقيق الوضع الحالي (مقاس من الكود)

### ١.١ الأعداد
- **23 فئة رئيسية** في `backend/seed_data.py` (`CATEGORIES`، تشمل `all`
  بترتيب 99) — رغم أن تعليق الملف يقول «15 main».
- **118 فئة فرعية**، **159 حقلًا مخصصًا** معرّفًا في الباك إند.
- كتالوجات متسلسلة في `backend/catalogs.py`: سيارات **19 ماركة + Other /
  164 موديلًا / 635 فئة (trim)**؛ جوالات **9 ماركات + Other / 94 موديلًا**
  مع storage+color لكل موديل. لا كتالوجات لأي فئة أخرى.
- التقديم: `GET /meta/categories?lang=` (`backend/server.py:1658`) يمر عبر
  `localize_categories` (`backend/i18n_data.py:438`)؛ كتالوجات السيارات
  والجوالات عبر `/meta/car-*` و`/meta/phone-*` (`server.py:1669-1702`).

| # | key | الاسم | فرعيات | حقول | مطلوبة |
|---|-----|-------|--------|------|--------|
| 1 | cars | السيارات | 7 | 21 | 7 |
| 2 | realestate | العقار | 7 | 23 | 3 |
| 3 | electronics | إلكترونيات | 7 | 6 | 3 |
| 4 | jobs | وظائف | 2 | 26 | 6 |
| 5 | services | خدمات | 15 | 11 | 4 |
| 6 | furniture | الأثاث | 7 | 6 | 2 |
| 7 | livestock | مواشي وحيوانات | 10 | 5 | 1 |
| 8 | personal | شخصية | 9 | 4 | 2 |
| 9 | auctions | مزادات | 4 | 4 | 4 |
| 10 | books | كتب | 4 | 4 | 2 |
| 11 | games | ألعاب | 4 | 5 | 2 |
| 12 | garden | نباتات وحدائق | 3 | 4 | 1 |
| 13 | sports | رياضة | 4 | 4 | 2 |
| 14 | kids | أطفال ورضع | 3 | 5 | 3 |
| 15 | phones | جوالات وتابلت | 4 | 7 | 3 |
| 16 | pets | حيوانات أليفة | 5 | 5 | 1 |
| 17 | beauty_health | صحة وجمال | 5 | 3 | 2 |
| 18 | food | أطعمة ومأكولات | 4 | 2 | 1 |
| 19 | business | أعمال ومشاريع | 3 | 3 | 1 |
| 20 | equipment | معدات ومحركات | 4 | 4 | 2 |
| 21 | books_courses | كتب ودورات | 3 | 2 | 1 |
| 22 | tickets_events | تذاكر وفعاليات | 3 | 3 | 1 |
| 99 | all | كل الحراج | 1 | 2 | 1 |

### ١.٢ التكرار والتداخل (مؤكد بمفاتيح مكررة حرفيًا)
مفاتيح فرعية مكررة عبر فئات: `trucks` (cars+equipment)، `tablets`
(electronics+phones)، `construction` (services+equipment)،
`birds/cats/dogs/fish` (livestock+pets)، `perfumes`
(personal+beauty_health). وتداخل معنوي بلا تطابق مفاتيح:
- `books` مقابل `books_courses` — والثانية فيها فرعية اسمها `books` نفسها.
- `phones` مقابل `electronics.mobiles/tablets/gaming` (وgaming مقابل `games`).
- `livestock` مقابل `pets` — القطط والكلاب والطيور والأسماك في الاثنتين.
- `games.toys` مقابل `kids.kids_toys`؛ `furniture.decor` مقابل
  `auctions.antiques`؛ `cars.car_services` مقابل `services`؛
  `realestate.commercial/farms` مقابل `business`؛ `personal.kids_clothes`
  مقابل `kids`؛ `sports.bicycles` بلا مقابل دراجات نارية في أي مكان.

### ١.٣ الفجوات مقابل السوق
- لا دراجات نارية ولا قوارب ولا تأجير سيارات (موجودة عند كل المنافسين).
- عقار: لا دوبلكس/تاون هاوس/شاليه/غرفة/مستودع/مكتب/محل كفرعيات مستقلة،
  والفرعيات الحالية تخلط نوع العقار بنوع الصفقة (apt_rent/apt_sale) بينما
  حقل `deal_type` موجود أصلًا — سؤال مكرر في رحلة النشر.
- سيارات: ماركات خليج/مصر الغائبة من الكتالوج: BYD, Changan, Haval,
  Jetour, Chery, Mitsubishi, Mazda, Suzuki, Isuzu, Renault, Skoda,
  Peugeot, Opel, Volkswagen, Volvo, Infiniti, Cadillac, Lincoln,
  Genesis, Tank, Hongqi, Exeed, Omoda, Jaecoo, Deepal, Zeekr, Lucid.
  (قائمة `CAR_MAKES` العربية في seed_data أوسع لكنها منفصلة عن الكتالوج
  ومتناقضة معه: حقل `make` في الباك إند عربي، والكاسكيد إنجليزي.)
- جوالات: غائب Realme, Vivo, Infinix, Tecno, Nokia, Sony, Motorola —
  وInfinix/Tecno/Realme/Vivo من الأعلى مبيعًا في مصر.
- حقول رقيقة جدًا: food (2)، books_courses (2)، beauty_health (3)،
  business (3)، tickets_events (3) — بلا أي عمق قابل للفلترة.

### ١.٤ كيف تُستهلك التصنيفات فعليًا (نقاط الاستهلاك)
- **النشر ويب**: `frontend/src/pages/PostListing.js` (1316 سطرًا) يجلب
  `/meta/categories` (:59) ويرسم الحقول العامة، لكن 10 فئات تُرسم من
  مكونات Boxes/Cascades ثابتة في الواجهة تخزن قيمًا عربية خامًا في
  `custom_fields`: `CategoryCascades.js` (سيارات/جوالات/أثاث/أجهزة
  منزلية)، `JobsRealEstateBoxes.js`، `AuctionsServicesBoxes.js`،
  `AnimalsEquipmentBoxes.js` — ونظائرها الأربعة في الموبايل
  (`mobile/src/components/*Mobile.js`). المجموع **8 ملفات، ~1,464 نصًا
  عربيًا حرفيًا** (مقاس)، تُعرض عربية في كل اللغات وتُخزن كقيمة.
- **النشر موبايل**: `mobile/src/screens/PostScreen.js` (2352 سطرًا) +
  نفس الـBoxes؛ يجلب `/meta/categories` (:85).
- **ازدواج مصدر الحقيقة**: حقول الباك إند والـBoxes تعرّف نفس الفئات
  بقيم مختلفة (مثال: condition للسيارات 5 خيارات في seed_data و4 مختلفة
  في CategoryCascades؛ mileage نطاقات نصية عربية في الواجهة مقابل
  `kilometers` رقمي في الباك إند). أي فلتر بحث على قيمة يفوّت الأخرى.
- **الباك إند لا يتحقق**: `create_listing` (`server.py:3765`) يتحقق من
  وجود الفئة فقط؛ `subcategory` و`custom_fields` حرة تمامًا (blob).
- **البحث**: لا فلاتر `custom_fields` عامة في البحث؛ الاستعمال الوحيد
  تضييق اقتراح السعر (`server.py:7131`) على مفاتيح
  phone_brand/car_brand/make/model/brand/year/condition — وهي مفاتيح
  لا تتطابق دائمًا مع ما تخزنه الواجهات فعليًا.
- **الترجمة**: `i18n_data.py` يترجم أسماء الفئات/الحقول/الخيارات بنص
  عربي كمفتاح (`CATEGORY_I18N`/`FIELDS_I18N`/`OPTIONS_I18N`) ويرسل
  `options_ar` ليُخزن العربي كقيمة قانونية — أي أن القيمة المخزنة نفسها
  عربية، فلا يمكن فلترتها بلغة أخرى ولا إعادة تسميتها بأمان.

---

## ٢) معايرة المنافسين (ما فُحص فعلًا، بمصادره)

### حراج (السعودية)
أقسام رئيسية قليلة عريضة: حراج السيارات (سيارات، شاحنات ومعدات ثقيلة،
خدمات سيارات، قطع غيار، لوحات، دبابات/دراجات، سيارات مصدومة، للتنازل)،
عقار، أجهزة (جوالات/كمبيوتر/سماعات/ثلاجات/مكيفات/ألعاب)، مواشي
وحيوانات وطيور (قسم واحد يشمل الأليفة)، أثاث، مستلزمات شخصية، خدمات،
وظائف، أطعمة، برمجة وتصاميم، مكتبة وفنون، صيد ورحلات، «كل حراج».
فلاتر السيارات: ماركة/موديل/وقود/تنازل/أفراد فقط؛ +70 شركة سيارات.
المصادر: وصف التطبيق في Google Play
(https://play.google.com/store/apps/details?id=com.haraj.app&hl=or)،
دليل أقسام (https://www.onethirds.net/2026/08/Haraj.html).

### دوبيزل الإمارات
عموديات: Motors (Used/New/Rental/Export Cars)، Property for Rent/Sale
(Residential/Commercial/Rooms/Holiday Homes/New Projects/Off-Plan)،
Classifieds (Electronics, Computers & Networking, Clothing &
Accessories, Jewelry & Watches, Home & Garden→Furniture→Sofas — عمق
3 مستويات)، Jobs (حسب الصناعة)، Community (Freelancers, Home
Maintenance, Tutors & Classes)، Business & Industrial.
فلاتر Motors: سنة/كيلومترات/نوع بائع/هيكل/وقود/مواصفات/ناقل/لون/أبواب/
سلندرات/حصان/مقاعد/سعة محرك/ضمان/دفع/فحص/تصدير + VIN وtrim إلزاميان
عند النشر. فلاتر Property: غرف/حمامات/مساحة/مفروش/مرافق/مُعلِن
(agent/landlord/developer)/تكرار إيجار/حالة إنجاز (ready/off-plan).
المصادر: الصفحة الرئيسية (https://www.dubizzle.ae/motors/new-cars/bentley/)،
توثيق فلاتر البحث (https://api.sh/docs/dubizzle-search)،
مركز المساعدة (https://support.dubizzle.com/hc/en-us/articles/16880734717586-How-to-search-for-an-item).

### دوبيزل مصر (= أوليكس مصر سابقًا، أعيدت تسميته 2023 — منافس واحد لا اثنان)
13 فئة رئيسية و+60 فرعية: عقارات، عربيات (ماركات مصر: Renault, Skoda,
Volkswagen, Opel, Peugeot, Mitsubishi ضمن الأبرز)، موبايلات
وإلكترونيات، ديكور بيت وأثاث، موضة وجمال، أطفال ورعاية رضّع، خدمات،
وظائف. المصادر: وصف التطبيق
(https://play.google.com/store/apps/details?id=com.olxmena.horizontal&hl=ar)،
دليل (https://menboostermark.com/olx-egypt-complete-guide-to-buying/).

### السوق المفتوح OpenSooq
+120 قسمًا؛ عموديات: سيارات (تشمل دراجات نارية/قوارب/لوحات/إكسسوارات/
تأجير)، عقارات، وظائف وخدمات (مدمجة)، إلكترونيات، أثاث ومنزل، سوق
عام (أزياء/رياضة/ألعاب أطفال/دراجات/تعليم). يعمل في دولنا السبع كلها.
المصدر: وصف التطبيق
(https://apps.apple.com/bh/app/%D8%A7%D9%84%D8%B3%D9%88%D9%82-%D8%A7%D9%84%D9%85%D9%81%D8%AA%D9%88%D8%AD-opensooq/id654456967?l=ar).

### عقار Aqar (مرجع العقار)
أنواع: شقق، فلل، أراضي، عمائر، أدوار، بيوت، غرف، محلات، مكاتب،
استراحات، شاليهات، مزارع — بيع وإيجار طويل/قصير/يومي. فلاتر: حي/سعر/
مساحة/غرف/نوع/تاريخ نشر + خريطة + ترخيص إعلان موثق. المصدر: وصف
التطبيق (https://play.google.com/store/apps/details?id=fm.aqar&hl=ln).

### سيارة Syarah (مرجع السيارات العمودي)
منصة سيارات مستعملة مضمونة: فحص 200 نقطة، ضمان، تجربة/إرجاع، تقسيط —
معيار حقول الثقة للسيارات (فحص/ضمان/حالة) لا معيار اتساع تصنيف.
المصدر: منشوراتها الرسمية
(https://www.facebook.com/syarah.KSA/posts/pfbid0RSYNsZtE4x69dhVSn1uVJb4pMhhbsAVUoPn63TuAgxnbVwrEZU4Eev7QuWyW9DAEl).

### خلاصة المعايرة (قرارات ملزمة للتصميم)
1. الكبار عندهم **عموديات قليلة عريضة وعمق فرعي**، لا 23 رئيسية متداخلة.
2. الجوالات عمودي مستقل عند الجميع؛ الإلكترونيات بلا جوالات.
3. المواشي والأليفة قسم واحد (حراج) — لا فئتان.
4. الكتب والدورات قسم واحد؛ العطور داخل الجمال لا الشخصية.
5. نوع الصفقة (بيع/إيجار) **حقل** لا فرعية؛ الفرعية لنوع العقار/المنتج.
6. فلاتر البحث = حقول النشر نفسها (دوبيزل) — مصدر تعريف واحد.
7. الدراجات النارية والقوارب وتأجير السيارات فرعيات سيارات قياسية.
8. غير مُتحقق: شجرات فرعية كاملة داخل تطبيقات المنافسين (لا وصول حي) —
   الأعماق أعلاه من أوصاف رسمية وصفحات عامة فقط.

---

## ٣) التصنيف النهائي (مواصفة التنفيذ)

### ٣.١ قواعد ملزمة
1. **مصدر حقيقة واحد**: تعريف التصنيف كله (فئات/فرعيات/حقول/خيارات/
   كتالوجات) في الباك إند (`backend/taxonomy.py` جديد يجمع seed_data +
   catalogs) ويُقدَّم عبر `/meta/categories` موسّعًا. تُحذف قوائم
   الخيارات الثابتة من الـBoxes/Cascades في الويب والموبايل؛ المكونات
   ترسم من التعريف الواصل فقط (مع بقاء منطق التفرع الشرطي معرّفًا في
   التعريف نفسه: `visible_when`).
2. **قيم مستقرة**: كل خيار له مفتاح إنجليزي ثابت (`automatic`) يُخزن في
   `custom_fields`؛ التسميات `{ar,en,ur,hi,bn,fr}` في جداول i18n
   الباك إند مفتاحها مفتاح الخيار لا النص العربي. الجداول في هذا
   المستند تعطي المفتاح + ar + en؛ ترجمات ur/hi/bn/fr تُشحن في نفس PR
   التنفيذ ويحرسها فحص تغطية (لا خيار بلا 6 لغات).
3. **الفلاتر = الحقول**: كل حقل له `filterable` ونوع تحكم مشتق من نوعه
   (select→قائمة، number→نطاق، boolean→مفتاح). واجهة البحث تولّد
   فلاترها من نفس التعريف؛ لا قائمة فلاتر مكتوبة يدويًا في أي عميل.
4. **التحقق خادمي**: `create_listing`/التعديل يتحققان من الفئة والفرعية
   وأن قيم الحقول المعروفة ضمن خياراتها (مع قبول القيم العربية القديمة
   عبر خريطة الأسماء المستعارة §٤ أثناء فترة الانتقال).
5. **الفرعية لنوع المنتج**، ونوع الصفقة/الإعلان حقل (`deal_type`/
   `post_type`) — لا فرعيات بيع/إيجار.
6. `Other`/`other` مخرج أخير في كل كتالوج وقائمة ماركات، مع حقل نصي
   حر اختياري `*_other` — لا يُحظر النشر لغياب عنصر كتالوج.
7. المزادات تبقى فئة (البنية الحالية مربوطة بها `server.py:3775`)؛
   تحويل «مزاد» إلى نوع إعلان عبر الفئات قرار Phase 4 موثق هنا لا يُنفذ الآن.

### ٣.٢ الفئات الرئيسية النهائية: 20 + `all` (من 23)
المحذوفة بالدمج: `pets` ← `livestock`، `books_courses` ← `books`
(تُعاد تسميتها «كتب ودورات»). لا مفاتيح رئيسية جديدة.

| # | key | ar | en | فرعيات نهائية |
|---|-----|----|----|---------------|
| 1 | cars | السيارات | Cars | cars_used, cars_new, motorcycles, boats, trucks, spare_parts, accessories, car_services, plates, car_rental |
| 2 | realestate | العقار | Real Estate | apartment, villa, duplex_townhouse, floor, house, room, land, building, shop, office, warehouse, farm_resthouse, chalet, compound_unit |
| 3 | phones | جوالات وتابلت | Phones & Tablets | smartphones, tablets, smart_watches, phone_accessories, phone_numbers |
| 4 | electronics | إلكترونيات | Electronics | laptops, desktops, monitors, tv, audio, cameras, appliances, ac_cooling, networking, printers |
| 5 | jobs | وظائف | Jobs | job_offer, job_seeker (الصناعة حقل+فلتر) |
| 6 | services | خدمات | Services | plumbing, electrical, ac, cleaning, pest_control, moving, drivers, delivery, construction, painting, carpentry, insulation_waterproofing, domestic_workers, tutoring, beauty, events, tech_support, digital_marketing_design, gardening, legal_accounting, car_transport |
| 7 | furniture | الأثاث والمنزل | Furniture & Home | majlis_sofas, bedroom, tables_chairs, wardrobes, kitchen, decor_antiques, carpets_curtains, office_furniture, kids_furniture, outdoor |
| 8 | livestock | مواشي وحيوانات وطيور | Livestock, Animals & Birds | camels, horses, sheep_goats, cattle, birds_poultry, falcons, cats, dogs, fish, rabbits_small, supplies_feed |
| 9 | personal | أزياء ومستلزمات شخصية | Fashion & Personal | men_clothes, women_clothes, kids_clothes, shoes, bags, watches, jewelry, glasses, collectibles |
| 10 | beauty_health | صحة وجمال | Beauty & Health | perfumes, cosmetics, skincare, haircare, health_supplements, medical_equipment |
| 11 | kids | أطفال ورضع | Kids & Babies | baby_gear, strollers_seats, kids_toys, kids_furniture, school_supplies, kids_bikes |
| 12 | games | ألعاب إلكترونية | Video Games | consoles, video_games, gaming_accessories, game_cards, board_games |
| 13 | sports | رياضة ولياقة | Sports & Fitness | fitness_equipment, bicycles, outdoor_camping, hunting_fishing, team_sports, sports_clothing |
| 14 | garden | نباتات وحدائق | Garden & Plants | plants, seeds_soil, garden_tools, irrigation, outdoor_furniture |
| 15 | books | كتب ودورات | Books & Courses | academic, schoolbooks, religious, novels_literature, children_books, magazines, online_courses, tutoring_courses |
| 16 | food | أطعمة ومأكولات | Food | homemade, sweets, honey_dates, groceries, coffee_tea, catering |
| 17 | business | أعمال ومشاريع | Business | shops_for_sale, company_assets, investment_partnership, franchises, commercial_licenses |
| 18 | equipment | معدات وآليات | Equipment & Machinery | construction_equipment, agri_equipment, generators, industrial, tools_workshop |
| 19 | tickets_events | تذاكر وفعاليات | Tickets & Events | concert_tickets, sports_tickets, travel_tickets, event_services |
| 20 | auctions | مزادات | Auctions | car_auctions, real_estate_auctions, antiques, rare_items |
| 99 | all | كل الحراج | Everything | misc |

مجموع الفرعيات النهائية: **153** (من 118، بلا أي مفتاح مكرر عبر الفئات —
يُفرض بفحص آلي في التنفيذ).

### ٣.٣ الحقول لكل فئة
الصيغة: `key(type, خيارات, *مطلوب, †قابل للفلترة)`. الأنواع:
select/number/text/boolean/date/url. الحقول المشتركة لكل إعلان (عنوان/
سعر/مدينة/صور) خارج `custom_fields` كما هي اليوم.

**cars** (الفرعيات cars_used/cars_new؛ بقية الفرعيات حقولها أدناه):
`brand(catalog†*)`, `model(catalog†*)`, `trim(catalog†)`,
`year(number†*)`, `kilometers(number†)`,
`transmission(select: automatic أوتوماتيك/Automatic, manual عادي/Manual †*)`,
`fuel_type(select: petrol بنزين, diesel ديزل, hybrid هايبرد, electric كهرباء, phev هايبرد قابل للشحن †*)`,
`drive_type(select: fwd دفع أمامي, rwd دفع خلفي, awd دفع رباعي مستمر, 4wd دبل †)`,
`body_type(select: sedan, suv, crossover, coupe, hatchback, pickup, van, convertible, wagon, minivan †)`,
`condition(select: new جديد, excellent ممتاز, very_good جيد جدًا, good جيد, needs_repair يحتاج صيانة, damaged مصدوم †*)`,
`color(select: white,black,silver,grey,blue,red,gold,brown,green,beige,other †)`,
`interior_color(select: نفس الألوان)`, `doors(number†)`, `seats(number†)`,
`engine_size(select: lt_1_5, 1_5_2_0, 2_1_3_0, 3_1_4_0, gt_4_0, electric †)`,
`cylinders(select: 3,4,5,6,8,10,12,electric †)`,
`regional_specs(select: gcc خليجي, saudi, emirati, egyptian مصري, american, canadian, european, japanese, korean, chinese, other †)`,
`seller_type(select: individual فرد, dealer معرض †*)`,
`ownership(select: owned ملك, lease_transfer للتنازل †)`,
`customs_status(select: paid مدفوع الجمرك, unpaid غير مدفوع)`,
`inspection_status(select: recent فحص حديث, expired منتهي, none لم يُفحص †)`,
`accident_history(select: none بدون حوادث, minor بسيطة, major كبيرة, unknown غير معروف †)`,
`service_history(select: documented موثق, partial جزئي, none غير متوفر)`,
`warranty(select: active ساري, expired منتهي, none بدون †)`,
`warranty_expiry(date)`, `finance_available(boolean†)`,
`export_available(boolean†)`, `vin(text)`, `inspection_report_url(url)`.
- motorcycles: `brand(catalog)`, `model(text*)`, `year†*`, `kilometers†`,
  `engine_cc(number†)`, `condition†*`.
- boats: `boat_type(select: yacht, fishing, speedboat, jet_ski, sailboat, other †*)`,
  `length_ft(number†)`, `year†`, `condition†*`.
- trucks: `brand(catalog)`, `truck_type(select: pickup, flatbed, box, tanker, dump, trailer, bus, other †*)`,
  `year†*`, `kilometers†`, `condition†*`.
- spare_parts/accessories: `part_type(text*)`, `compatible_brand(catalog†)`,
  `compatible_model(text)`, `condition(select: new, used †*)`.
- plates: `plate_number(text*)`, `plate_type(select: private, commercial, motorcycle †)`.
- car_rental: `brand(catalog)`, `model(text)`, `rental_period(select: daily, weekly, monthly †*)`,
  `driver_included(boolean†)`. car_services: `service_kind(select: inspection فحص, shipping نقل وشحن, insurance تأمين, detailing تلميع وحماية, maintenance صيانة, other †*)`.

**realestate**: `deal_type(select: sale للبيع, rent للإيجار, takeover للتقبيل †*)`,
`property_type(=الفرعية، لا يُكرر حقلًا)`, `area_m2(number†*)`,
`rooms(number†)`, `bathrooms(number†)`, `living_rooms(number)`,
`floor(number†)`, `total_floors(number)`, `age_years(number†)`,
`facade(select: north, south, east, west, corner زاوية, three, four †)`,
`street_width_m(number)`, `furnished(select: furnished مفروش, unfurnished, partial †)`,
`rent_period(select: daily, monthly, yearly †)`, `parking(number†)`,
`elevator(boolean†)`, `ac_type(select: central, split, window, none †)`,
`amenities(multi: pool, garden, maid_room, driver_room, roof, private_parking, security, gym, balcony, storage †)`,
`utilities(multi: electricity, water, sewage, fiber, gas)`,
`ownership_type(select: electronic_deed صك إلكتروني, contract عقد, grant منحة, off_plan على الخارطة, usufruct حق انتفاع, unknown †)`,
`completion_status(select: ready جاهز, off_plan على الخارطة, under_construction قيد الإنشاء †)`,
`installment_available(boolean†)`, `down_payment(number)`,
`available_from(date)`, `agent_license(text)`, `virtual_tour_url(url)`,
`listed_by(select: owner مالك, agent وسيط, developer مطور †)`.
أرض (land) تُخفي rooms/bathrooms/floor عبر `visible_when`.

**phones**: `brand(catalog†*)`, `model(catalog†*)`,
`storage(select: 32gb,64gb,128gb,256gb,512gb,1tb †)`,
`ram(select: 2gb..24gb †)`, `color(catalog/text†)`,
`condition(select: new_sealed جديد بكرتونه, like_new كالجديد, excellent, good, needs_repair †*)`,
`battery_health(number†, %)`، `sim_type(select: physical, esim, dual †)`,
`network(select: 5g, 4g, 3g †)`, `warranty(select: agent ضمان وكيل, store ضمان محل, expired, none †)`,
`repair_history(select: never لم يُفتح, repaired تمت صيانته, unknown †)`,
`accessories_included(multi: box, charger, cable, case, earbuds)`,
`region_version(select: gcc, egypt, global, other †)`.
- phone_numbers: `number_pattern(text*)`, `operator(select: stc, mobily, zain, etisalat_eg, vodafone_eg, orange_eg, we, du, ooredoo, other †*)`.
- smart_watches/tablets/accessories: brand/model/condition كما أعلاه مختصرة.

**electronics**: `brand(catalog†*)`, `model(text†*)`,
`condition(select: new_sealed, like_new, excellent, good, needs_repair †*)`,
`warranty(select: agent, store, expired, none †)` +
حسب الفرعية: laptops/desktops (`cpu(text†)`, `ram†`, `storage†`,
`gpu(text)`, `screen_size(number†)`), tv/monitors (`screen_size†`,
`resolution(select: hd,fhd,4k,8k †)`, `panel(select: led,oled,qled,mini_led)`),
appliances/ac_cooling (`appliance_type(catalog†*)`, `capacity(text)`,
`inverter(boolean†)`, `voltage(select: 110,220,dual)`),
cameras (`camera_type(select: dslr,mirrorless,action,drone,lens †)`,
`megapixels(number)`), audio (`audio_type(select: headphones,earbuds,speaker,soundbar,home_theater †)`).

**jobs**: `post_type(select: offer عرض وظيفة, seeker باحث عن عمل †*)`
(يطابق الفرعية)، `job_title(text*)`,
`industry(select: it, engineering, healthcare, education, sales_marketing, accounting_finance, hr, legal, media, hospitality, construction, manufacturing, logistics, customer_service, admin, domestic, agriculture, other †*)`,
`experience(select: none, 1_2, 3_5, 6_10, gt_10 †*)`,
`education(select: high_school, diploma, bachelor, master, phd, none †)`,
`employment_type(select: full_time, part_time, contract, internship, freelance, remote †*)`,
`salary_min(number†)`, `salary_max(number†)`, `skills(text)`,
`languages(multi: arabic, english, urdu, hindi, bengali, french, other)`,
`gender_preference(select: any, male, female)`,
`nationality_preference(text)`, `benefits(multi: housing, insurance, transport, meals, tickets)`,
`company_name(text)`, `company_size(select: 1_10,11_50,51_200,201_500,500_plus,individual)`,
`remote_allowed(select: yes, hybrid, no †)`,
`visa_status(select: provided, transfer نقل كفالة, not_required, unspecified †)`,
`application_deadline(date)`, `cv_required(boolean)`, `portfolio_url(url)`.
(حُذف salary_currency — عملة الدولة من السوق؛ workplace_city — مدينة الإعلان.)

**services**: `post_type(select: offer تقديم, request طلب †*)`,
`service_type(=الفرعية)`, `pricing_type(select: hourly, per_visit, per_task, per_m2, negotiable †*)`,
`rate(number)`, `experience(select: beginner, 1_3, 4_7, 8_plus †)`,
`certified(boolean†)`, `available_24_7(boolean†)`,
`frequency(select: once, weekly, monthly, on_demand, subscription)`,
`service_area(text)`, + حقول فرعية شرطية من الـBoxes الحالية
(delivery: pickup/dropoff؛ cleaning: property_size؛ tutoring:
subject/level؛ digital: deliverable) تُنقل كما هي بمفاتيح إنجليزية.

**furniture**: `furniture_type(catalog†*)`,
`condition(select: new, like_new, excellent, good, needs_restoration †*)`,
`material(select: natural_wood, mdf, metal, fabric, genuine_leather, faux_leather, plastic, glass, rattan, marble, other †)`,
`color(select†)`, `usage_duration(select: unused, lt_6m, 6m_1y, 1_3y, 3_5y, gt_5y †)`,
`dimensions(text)`, `pieces_count(number)`, `delivery_available(boolean†)`.

**livestock**: `animal_type(=الفرعية)`, `breed(catalog†*)` (سلالات
الـBoxes الحالية لكل نوع)، `age_months(number†)`,
`gender(select: male, female, pair, unspecified †)`,
`health_status(select: healthy سليم, under_treatment, vaccinated_full, vaccinated_partial, not_vaccinated, pregnant حامل/عشار †)`,
`weight_kg(number)`, `quantity(number†)`,
`purpose(select: sale, breeding تربية, slaughter ذبح, milk_production, pet زينة/أليف, racing سباق, show عرض †)`,
+ شرطي: birds (`cage_type(select: single, group, breeding, open_barn, closed_barn, battery †)`,
`flock_count(number)`)، horses (`training_level(select: untrained, beginner, intermediate, advanced, champion †)`,
`horse_usage(select: racing, breeding, riding, show, trade †)`)،
falcons (`falcon_type(text)`, `training_level`)، cats/dogs
(`vaccinated(boolean†)`, `trained(boolean)`, `pedigree(boolean†)`).

**personal**: `item_type(text*)`, `brand(catalog†)`, `size(text†)`,
`gender(select: men, women, kids, unisex †)`,
`condition(select: new_with_tags, new, like_new, excellent, good †*)`,
`color(select†)`, watches/jewelry (`material(select: gold, silver, steel, leather, other †)`,
`authenticity(select: original_with_box, original, replica †)` —
يُعرض تحذير سياسة عند replica)، collectibles (`collectible_type(text*)`,
`era(text)`).

**beauty_health**: `item_type(text*)`, `brand(catalog†)`,
`condition(select: new_sealed, new, used †*)`, `expiry_date(date)`,
`volume_ml(number)`, medical_equipment (`equipment_type(text*)`,
`condition†*`).

**kids**: `item_type(catalog†*)`,
`age_range(select: 0_6m, 6_12m, 1_2y, 3_5y, 6_9y, 10_plus †*)`,
`gender(select: boy, girl, unisex †)`, `brand(text†)`,
`condition(select: new, like_new, excellent, good †*)`.

**games**: `platform(select: ps5, ps4, xbox_series, xbox_one, switch, pc, mobile, retro, other †*)`,
`game_title(text†)`, `region(select: arabic, english, asian, european, american †)`,
`condition(select: new_sealed, like_new, excellent, good †*)`,
`account_included(boolean)` (مع تحذير سياسة)، consoles
(`storage†`, `controllers_count(number)`).

**sports**: `sport_type(select: fitness, cycling, camping, hunting, fishing, football, racket, water, other †*)`,
`brand(text†)`, `size(text)`, `condition†*`.

**garden**: `item_kind(select: plant, seeds, soil_fertilizer, tools, irrigation, outdoor_furniture †*)`,
`plant_type(text)`, `size(select: small, medium, large, xl †)`, `condition`.

**books**: `title(text*)`, `author(text)`,
`language(select: arabic, english, urdu, hindi, bengali, french, other †)`,
`condition(select: new, excellent, good †*)`,
`subject(select: academic, religious, novel, children, self_development, business, science, history, other †)`،
online/tutoring courses (`course_format(select: recorded, live, in_person †)`,
`level(select: beginner, intermediate, advanced †)`, `duration_hours(number)`,
`certificate(boolean†)`).

**food**: `food_type(select: homemade, sweets, honey, dates, coffee, tea, groceries, catering †*)`,
`weight(text)`, `production_date(date)`, `expiry_date(date)`,
`delivery_available(boolean†)`, `min_order(text)`.

**business**: `biz_kind(select: shop, company, assets, partnership, franchise, license †*)`,
`industry(select: نفس قائمة jobs.industry †)`, `monthly_revenue(number)`,
`monthly_rent(number)`, `years_operating(number)`, `staff_count(number)`.

**equipment**: `equipment_type(catalog†*)`, `brand(catalog†)`,
`year(number†)`, `hours_used(number†)`,
`condition(select: new, like_new, excellent, good, needs_repair, for_parts للقطع †*)`,
`deal_type(select: sale, rent, both †*)`,
`rental_period(select: daily, weekly, monthly, quarterly, yearly, per_project †)`,
`insurance_required(select: full, basic, none, negotiable)`,
`availability(select: now, within_week, scheduled, partially_booked)`.

**tickets_events**: `ticket_type(select: concert, sports, travel, theater, exhibition, other †*)`,
`event_name(text*)`, `event_date(date†*)`, `quantity(number†)`,
`seat_class(text)`, `transfer_method(select: electronic, paper, account †)`.

**auctions**: كما هي بنية المزاد الحالية (starting_bid/min_increment/
end_date في البنية لا حقولًا حرة) + `item_type(text*)`،
`condition(select: new, excellent, good, antique †)`.

**all/misc**: `item_type(text*)`, `condition(select: new, used †)`.

### ٣.٤ الكتالوجات: توسعة وبناء
كل كتالوج: ماركة/نوع ← موديل/سلالة ← (فئة/سعة/لون حيث ينطبق)،
`Other` في كل مستوى، تسميات ar+en للماركات (الموديلات لاتينية كما هي
في السوق)، ويُقدَّم عبر `/meta/catalog/{name}` موحدًا بدل روتس خاصة.

1. **cars (توسعة)**: إضافة ماركات بموديلاتها الخليجية/المصرية الشائعة:
   BYD (Atto 3, Han, Seal, Song Plus, Qin), Changan (CS35 Plus, CS55,
   CS75, CS95, Eado, Alsvin, Uni-T, Uni-K), Haval (Jolion, H6, H9,
   Dargo), Jetour (X70, X90, Dashing, T2), Chery (Tiggo 4/7/8 Pro,
   Arrizo 6), Mitsubishi (Pajero, Outlander, ASX, Eclipse Cross, L200,
   Attrage), Mazda (3, 6, CX-3, CX-5, CX-9, CX-30), Suzuki (Swift,
   Baleno, Jimny, Vitara, Ertiga, Dzire), Isuzu (D-Max, MU-X),
   Renault (Duster, Megane, Logan, Symbol, Koleos), Skoda (Octavia,
   Superb, Kodiaq, Karoq), Peugeot (208, 301, 308, 508, 2008, 3008,
   5008), Opel (Astra, Insignia, Crossland, Grandland), Volkswagen
   (Golf, Passat, Tiguan, Touareg, T-Roc, Polo), Volvo (XC40, XC60,
   XC90, S90), Infiniti (QX50, QX60, QX80, Q50), Cadillac (Escalade,
   XT5, XT6, CT5), Genesis (G70, G80, GV70, GV80), Tank (300, 500),
   Exeed (TXL, VX, LX), Omoda (C5, 5), Jaecoo (J7, J8), Zeekr (001, X),
   Deepal (S07, L07), Hongqi (H5, HS5), Lucid (Air), Subaru (Forester,
   Outback, XV), Fiat (500, Tipo), Seat/Cupra (Leon, Ateca, Formentor),
   Mini (Cooper, Countryman), Jaguar (F-Pace, XE), Bentley, Rolls-Royce,
   Ferrari, Lamborghini, McLaren, Aston Martin, Maserati (موديلات
   رئيسية فقط). الهدف: **≥55 ماركة، ≥320 موديلًا**. تُحذف قائمة
   `CAR_MAKES` العربية المنفصلة؛ الماركة قيمة كتالوج واحدة.
2. **phones (توسعة)**: Realme, Vivo, Infinix, Tecno, Nokia, Sony,
   Motorola, ZTE, Itel بموديلاتها الحالية الشائعة + تحديث Apple/Samsung
   لأحدث جيل. الهدف: **≥18 ماركة، ≥160 موديلًا**.
3. **electronics brands** حسب الفرعية: laptops (Apple, Dell, HP,
   Lenovo, ASUS, Acer, MSI, Microsoft, Huawei, Samsung, LG, Razer),
   tv (Samsung, LG, Sony, TCL, Hisense, Toshiba, Panasonic, Philips,
   Xiaomi), appliances (LG, Samsung, Toshiba, Panasonic, Hitachi,
   Sharp, Whirlpool, Bosch, Siemens, Midea, Haier, Carrier, Gree,
   Tornado, Fresh, ZANUSSI — أخيران مصريان), cameras (Canon, Nikon,
   Sony, Fujifilm, GoPro, DJI), audio (Sony, Bose, JBL, Apple,
   Samsung, Anker, Beats, Sennheiser).
4. **livestock breeds**: نقل `BREED_BY_TYPE` من الـBoxes إلى الباك إند
   كما هي (إبل/غنم/أبقار/خيل/طيور) + قطط (Persian, British Shorthair,
   Scottish Fold, Siamese, Maine Coon, Baladi, Other) + كلاب (German
   Shepherd, Golden Retriever, Labrador, Husky, Pomeranian, Baladi,
   Other) + صقور (حر، شاهين، جير، وكري).
5. **equipment**: نقل `EQUIPMENT_TYPES/BRANDS` من الـBoxes
   (Caterpillar, Komatsu, Hitachi, Volvo, JCB, Hyundai, Liebherr,
   Kobelco, Doosan, Bobcat, Case, Sany, XCMG, MAN, Scania, Iveco…).
6. **furniture types / kids item types / personal & beauty brands /
   sports types**: قوائم الـCascades الحالية منقولة + ماركات أزياء/عطور
   شائعة (Nike, Adidas, Zara, H&M, Gucci, Louis Vuitton, Chanel, Dior,
   Rolex, Omega, Casio, Seiko, Abdul Samad Al Qurashi, Arabian Oud,
   Ajmal, Lattafa, Armaf) مع `other`.
7. **jobs industries / services tree**: قوائم §٣.٣ نفسها ككتالوجات
   قابلة للتوسعة من الأدمن لاحقًا (لا تحرير أدمن في Phase 1).
8. **realestate**: لا كتالوج ماركات؛ `amenities/utilities` قوائم مغلقة
   أعلاه. أسماء الأحياء/المدن Phase 2.

### ٣.٥ أيقونات
أيقونة متجهية لكل رئيسية وفرعية مهمة: تُعرّف `icon` في التعريف
(أسماء Lucide الحالية للرئيسيات تبقى) وتُضاف للفرعيات الـ132 في شريحة
التنفيذ الخاصة بها؛ الرسم نفسه Phase 6، التعريف هنا.

---

## ٤) سلامة الترحيل (لا إعلان يصبح غير قابل للعثور)
### ٤.١ خريطة الفئات والفرعيات
| قديم | جديد | آلية |
|------|------|------|
| pets.* | livestock.{cats,dogs,birds_poultry,fish,supplies_feed} | إعادة كتابة + alias قراءة |
| pets.pet_accessories | livestock.supplies_feed | إعادة كتابة |
| books_courses.books/schoolbooks | books.academic/schoolbooks | إعادة كتابة |
| books_courses.online_courses | books.online_courses | إعادة كتابة |
| books.* | books.* (نفس المفاتيح) | بلا تغيير |
| electronics.mobiles | phones.smartphones | إعادة كتابة |
| electronics.tablets | phones.tablets | إعادة كتابة |
| electronics.gaming | games.consoles | إعادة كتابة |
| electronics.appliances | electronics.appliances (تبقى) | بلا تغيير |
| personal.perfumes | beauty_health.perfumes | إعادة كتابة |
| games.toys | kids.kids_toys | إعادة كتابة |
| kids.kids_furniture | kids.kids_furniture (تبقى؛ مرآة عرض في furniture) | بلا تغيير |
| equipment.trucks | cars.trucks | إعادة كتابة |
| equipment.construction | equipment.construction_equipment | إعادة كتابة |
| livestock.sheep | livestock.sheep_goats | إعادة كتابة |
| livestock.birds | livestock.birds_poultry | إعادة كتابة |
| livestock.supplies | livestock.supplies_feed | إعادة كتابة |
| realestate.apt_rent/apt_sale | realestate.apartment + deal_type=rent/sale | إعادة كتابة + حقن حقل |
| realestate.villa_rent/villa_sale | realestate.villa + deal_type | إعادة كتابة + حقن حقل |
| realestate.land/commercial/farms | land / shop+office (حسب property_type القديم، وإلا shop) / farm_resthouse | إعادة كتابة |
| furniture.majlis/tables/decor/office_furniture | majlis_sofas/tables_chairs/decor_antiques/office_furniture | إعادة كتابة |
| personal.men/women/kids_clothes… | نفس المفاتيح | بلا تغيير |
| services.* | نفس المفاتيح + جديدة | بلا تغيير |
| all.misc | all.misc | بلا تغيير |

### ٤.٢ قيم الحقول العربية القديمة
- جدول أسماء مستعارة شامل `LEGACY_VALUE_ALIASES`: كل قيمة عربية مخزنة
  اليوم (من seed_data options + كل قوائم الـBoxes/Cascades ويب وموبايل)
  ← مفتاحها الإنجليزي الجديد. يُبنى آليًا في شريحة التنفيذ باستخراج
  القوائم من الملفات الثمانية + seed_data، ويُراجع يدويًا للقيم
  الملتبسة (مثل «ممتاز» في حقول مختلفة → excellent في كلها؛ «نعم» →
  true للحقول boolean).
- **قراءة مزدوجة**: البحث/الفلاتر/اقتراح السعر يطابقون المفتاح الجديد
  وقيمه المستعارة معًا (`$in`) طوال فترة الانتقال.
- **إعادة كتابة خلفية**: سكربت ترحيل idempotent يعيد كتابة
  category/subcategory/custom_fields للإعلانات كلها، مع تقرير عدّ
  (قبل/بعد/غير مُطابَق) وحفظ القيم الأصلية في `custom_fields_legacy`
  لمرة واحدة. ما لا يُطابَق يبقى كما هو ويظهر في التقرير — لا حذف.
- **روابط/SEO**: صفحات الفئات القديمة (`/category/pets` إلخ) ترد
  301 للجديدة؛ خريطة الموقع تُولّد من التعريف الجديد فقط.
- **بحث محفوظ/تنبيهات**: أي بحث محفوظ بفئة قديمة يُترجم بنفس الخريطة
  عند القراءة.

---

## ٥) شرائح التنفيذ (بترتيبها، كل شريحة PR)
1. **1B تعريف الباك إند**: `backend/taxonomy.py` (الفئات/الفرعيات/
   الحقول/الخيارات بمفاتيح مستقرة + تسميات 6 لغات + visible_when +
   filterable) + توسعة `catalogs.py` (§٣.٤) + `/meta/categories`
   موسّع و`/meta/catalog/{name}` + فحوصات آلية (لا مفاتيح مكررة، كل
   خيار 6 لغات، كل فرعية لها أيقونة) + اختبارات. الملفات:
   `backend/taxonomy.py` (جديد)، `backend/catalogs.py`،
   `backend/i18n_data.py`، `backend/server.py`، `backend/tests/`.
2. **1C ترحيل البيانات**: `LEGACY_VALUE_ALIASES` + سكربت إعادة الكتابة
   + قراءة مزدوجة في البحث/اقتراح السعر + 301 للفئات القديمة +
   اختبارات ترحيل على عينات. الملفات: `backend/taxonomy_migration.py`
   (جديد)، `backend/server.py`، `backend/search_engine.py`، اختبارات.
3. **1D تحقق خادمي**: subcategory/قيم الحقول في create/update +
   قبول المستعار أثناء الانتقال. الملفات: `backend/server.py`، اختبارات.
4. **1E ويب — نشر من التعريف**: حذف قوائم الـBoxes/Cascades الثابتة،
   رسم الحقول/التفرع من التعريف، قيم مفاتيح. الملفات:
   `frontend/src/components/{CategoryCascades,JobsRealEstateBoxes,AuctionsServicesBoxes,AnimalsEquipmentBoxes}.js`،
   `frontend/src/pages/PostListing.js`.
5. **1F موبايل — نشر من التعريف**: نظير 1E. الملفات:
   `mobile/src/components/{CategoryCascadesMobile,*BoxesMobile}.js`،
   `mobile/src/screens/PostScreen.js`.
6. **1G فلاتر بحث مولّدة**: ويب+موبايل توليد الفلاتر من التعريف +
   باك إند قبول فلاتر `custom_fields` المعرّفة فقط (قائمة بيضاء من
   التعريف) مع مطابقة المستعار. الملفات: `backend/server.py`/
   `search_engine.py`، صفحات/شاشات البحث والفئة.
7. **1H عرض الإعلان والبطاقات**: تسميات القيم من التعريف بلغة
   المستخدم (ListingDetail ويب/موبايل + SEO/OG) بدل العربية الخام.
8. **1I إغلاق Phase 1**: إعادة مراجعة كاملة (عدّ فئات/فرعيات/حقول/
   كتالوجات مقابل هذه المواصفة، صفر قوائم ثابتة في العملاء، تقرير
   ترحيل نظيف) + تقرير إغلاق.

ملاحظة ترتيب: 1B→1C→1D باك إند أولًا (العملاء القدامى يستمروا في
العمل عبر المستعار)، ثم العملاء، ثم الفلاتر والعرض. لا شريحة تُدمج
قبل خضرة فحوصاتها؛ الدمج للمالك كالعادة.
