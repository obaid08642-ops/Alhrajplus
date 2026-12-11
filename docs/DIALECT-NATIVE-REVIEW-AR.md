# حزمة مراجعة اللهجات للناطقين الأصليين — Alhrajplus

> مولّدة آليًا من الكود (`tools/gen_dialect_review_pack.py`) —
> لا تُحرَّر يدويًا. المراجع الناطق الأصلي يعلّم عمود الحكم
> في نسخته؛ التصحيحات المقبولة تدخل `backend/taxonomy.py`
> ثم تُعاد توليد هذه الحزمة. `--check` يفشل عند أي انحراف،
> فلا يخرج تجاوز لهجي غير مدرج هنا.

## كيف تُراجَع

لكل صف: هل الكلمة هي ما يقوله أهل الدولة فعلًا عند الشراء
والبيع؟ الحكم: «صحيح» / «الأصح: …» / «غير مستخدم». انتبه
خصوصًا للكلمات ذات المعنى المختلف بين الدول (مثال: سيكل
دراجة هوائية في الخليج ودراجة نارية عند البعض، مقابل
دراجة (عجلة) في مصر)، ولأي كلمة قد تُفهم بمعنى مسيء أو
مضحك محليًا. المرادفات البحثية لا تظهر للمستخدم؛ يكفي أن
تكون كلمات بحث حقيقية.

## الحصر

- تجاوزات تسمية حسب الدولة: 161 عنوانًا، 258 صف دولة (الإمارات 15، البحرين 7، مصر 151، الكويت 21، عُمان 7، قطر 7، السعودية 50).
- مرادفات بحث عربية: 87 عنوانًا، 261 مرادفًا.
- عناوين أقسام تفصيلية باللهجة: 5 مجموعات، 6 صف دولة.

## ١) تجاوزات التسمية حسب الدولة

| العنوان | التسمية العامة | الدولة | التسمية باللهجة | حكم الناطق الأصلي |
|---|---|---|---|---|
| `cat:appliance_types.dishwasher` | غسالة صحون | مصر (EG) | غسالة أطباق |  |
| `cat:appliance_types.dryer` | نشافة | مصر (EG) | مجفف ملابس |  |
| `cat:appliance_types.freezer` | فريزر | مصر (EG) | ديب فريزر |  |
| `cat:appliance_types.refrigerator` | ثلاجة | مصر (EG) | تلاجة |  |
| `cat:appliance_types.vacuum` | مكنسة كهربائية | مصر (EG) | مكنسة |  |
| `cat:equipment_types.loaders` | شيولات | مصر (EG) | لوادر |  |
| `cat:furniture_types.corner_sofa` | ركن | مصر (EG) | ركنة |  |
| `cat:furniture_types.corner_sofa` | ركن | السعودية (SA) | ركنية |  |
| `cat:furniture_types.sofa_majlis` | كنب / مجلس | مصر (EG) | انتريه / صالون |  |
| `cat:furniture_types.wardrobe_type` | خزانة / دولاب | مصر (EG) | دولاب |  |
| `cat:furniture_types.wardrobe_type` | خزانة / دولاب | السعودية (SA) | دولاب |  |
| `field:accident_history` | سجل الحوادث | السعودية (SA) | الحوادث / الصدمات |  |
| `field:agency_maintenance` | صيانة وكالة | مصر (EG) | صيانات توكيل |  |
| `field:agency_maintenance` | صيانة وكالة | الكويت (KW) | سيرفس وكالة |  |
| `field:agent_license` | رقم ترخيص الوسيط | السعودية (SA) | رقم فال (مُدخل من المعلن) |  |
| `field:body_type` | هيكل السيارة | الإمارات (AE) | البدي |  |
| `field:body_type` | هيكل السيارة | البحرين (BH) | البدي |  |
| `field:body_type` | هيكل السيارة | مصر (EG) | الهيكل / الشكل |  |
| `field:body_type` | هيكل السيارة | الكويت (KW) | البدي |  |
| `field:body_type` | هيكل السيارة | عُمان (OM) | البدي |  |
| `field:body_type` | هيكل السيارة | قطر (QA) | البدي |  |
| `field:body_type` | هيكل السيارة | السعودية (SA) | البدي |  |
| `field:controllers_count` | عدد يدات التحكم | مصر (EG) | عدد الدراعات |  |
| `field:controllers_count` | عدد يدات التحكم | السعودية (SA) | عدد اليدات |  |
| `field:down_payment` | الدفعة المقدمة | مصر (EG) | المقدم |  |
| `field:drive_type` | نوع الدفع | مصر (EG) | الجرّ |  |
| `field:elevator` | مصعد | مصر (EG) | أسانسير |  |
| `field:expected_salary_max` | الراتب المتوقع إلى | مصر (EG) | المرتب المتوقع إلى |  |
| `field:expected_salary_min` | الراتب المتوقع من | مصر (EG) | المرتب المتوقع من |  |
| `field:furnished` | الفرش | السعودية (SA) | التأثيث |  |
| `field:gpu` | كرت الشاشة | مصر (EG) | كارت الشاشة |  |
| `field:inspection_status` | حالة الفحص | الإمارات (AE) | الفحص / التسجيل |  |
| `field:inspection_status` | حالة الفحص | مصر (EG) | الفحص الفني / الكشف |  |
| `field:inspection_status` | حالة الفحص | الكويت (KW) | الفحص |  |
| `field:inspection_status` | حالة الفحص | السعودية (SA) | الفحص الدوري |  |
| `field:installment_months` | مدة التقسيط (بالأشهر) | مصر (EG) | مدة التقسيط (شهر) |  |
| `field:kilometers` | الكيلومترات | الإمارات (AE) | الممشى |  |
| `field:kilometers` | الكيلومترات | البحرين (BH) | الممشى |  |
| `field:kilometers` | الكيلومترات | مصر (EG) | العداد |  |
| `field:kilometers` | الكيلومترات | الكويت (KW) | الممشى |  |
| `field:kilometers` | الكيلومترات | عُمان (OM) | الممشى |  |
| `field:kilometers` | الكيلومترات | قطر (QA) | الممشى |  |
| `field:kilometers` | الكيلومترات | السعودية (SA) | الممشى |  |
| `field:living_rooms` | عدد الصالات | مصر (EG) | عدد قطع الريسبشن |  |
| `field:monthly_installment` | القسط الشهري | مصر (EG) | القسط |  |
| `field:operator` | المشغل | مصر (EG) | الشبكة |  |
| `field:operator` | المشغل | السعودية (SA) | شركة الاتصالات |  |
| `field:over_amount` | الأوفر (علاوة التنازل) | مصر (EG) | أوفر |  |
| `field:paid_amount` | المدفوع (المسدد) | مصر (EG) | المدفوع |  |
| `field:paint_status` | حالة البدي والبوية | مصر (EG) | حالة الدهان |  |
| `field:parking` | مواقف السيارات | مصر (EG) | جراج |  |
| `field:ram` | الذاكرة (RAM) | مصر (EG) | الرامات |  |
| `field:ram` | الذاكرة (RAM) | السعودية (SA) | الرام |  |
| `field:registration_valid_until` | انتهاء الاستمارة | مصر (EG) | انتهاء الرخصة |  |
| `field:salary_max` | الراتب إلى | مصر (EG) | المرتب إلى |  |
| `field:salary_min` | الراتب من | مصر (EG) | المرتب من |  |
| `field:service_history` | سجل الصيانة | مصر (EG) | الصيانات (بالتوكيل) |  |
| `field:service_history` | سجل الصيانة | الكويت (KW) | السيرفس بالوكالة |  |
| `field:service_history` | سجل الصيانة | السعودية (SA) | الصيانة (بالوكالة) |  |
| `field:sim_type` | نوع الشريحة | مصر (EG) | الخط |  |
| `field:storage` | السعة | مصر (EG) | المساحة |  |
| `field:transferable_iqama` | نقل الكفالة / الإقامة | الإمارات (AE) | نقل كفالة / تعديل وضع |  |
| `field:transmission` | ناقل الحركة | الإمارات (AE) | الجير |  |
| `field:transmission` | ناقل الحركة | مصر (EG) | الفتيس |  |
| `field:transmission` | ناقل الحركة | الكويت (KW) | الجير |  |
| `field:transmission` | ناقل الحركة | السعودية (SA) | القير |  |
| `field:vacancies` | عدد الشواغر | مصر (EG) | العدد المطلوب |  |
| `field:vin` | رقم الهيكل VIN | الإمارات (AE) | رقم الشاصي |  |
| `field:vin` | رقم الهيكل VIN | البحرين (BH) | رقم الشاصي |  |
| `field:vin` | رقم الهيكل VIN | مصر (EG) | رقم الشاسيه |  |
| `field:vin` | رقم الهيكل VIN | الكويت (KW) | رقم الشاصي |  |
| `field:vin` | رقم الهيكل VIN | عُمان (OM) | رقم الشاصي |  |
| `field:vin` | رقم الهيكل VIN | قطر (QA) | رقم الشاصي |  |
| `field:vin` | رقم الهيكل VIN | السعودية (SA) | رقم الشاصي |  |
| `field:voltage` | الجهد | مصر (EG) | الفولت |  |
| `main:all` | كل الحراج | مصر (EG) | كل الإعلانات |  |
| `main:cars` | السيارات | مصر (EG) | العربيات |  |
| `main:equipment` | معدات وآليات | مصر (EG) | معدات |  |
| `main:food` | أطعمة ومأكولات | مصر (EG) | أكلات |  |
| `main:kids` | أطفال ورضع | مصر (EG) | أطفال وبيبي |  |
| `main:personal` | أزياء ومستلزمات شخصية | مصر (EG) | ملابس ومستلزمات شخصية |  |
| `main:phones` | جوالات وتابلت | الإمارات (AE) | موبايلات وتابلت |  |
| `main:phones` | جوالات وتابلت | البحرين (BH) | هواتف وتابلت |  |
| `main:phones` | جوالات وتابلت | مصر (EG) | موبايلات وتابلت |  |
| `main:phones` | جوالات وتابلت | الكويت (KW) | هواتف وتابلت |  |
| `main:phones` | جوالات وتابلت | عُمان (OM) | هواتف وتابلت |  |
| `main:phones` | جوالات وتابلت | قطر (QA) | هواتف وتابلت |  |
| `main:tickets_events` | تذاكر وفعاليات | مصر (EG) | تذاكر |  |
| `opt:ac_type.split` | سبليت | مصر (EG) | سبليت / تكييف منفصل |  |
| `opt:accessories_included.box` | العلبة | مصر (EG) | الكرتونة |  |
| `opt:accessories_included.box` | العلبة | السعودية (SA) | الكرتون |  |
| `opt:accessories_included.case` | جراب | الإمارات (AE) | كفر |  |
| `opt:accessories_included.case` | جراب | الكويت (KW) | كفر |  |
| `opt:accessories_included.case` | جراب | السعودية (SA) | كفر |  |
| `opt:amenities.balcony` | شرفة | مصر (EG) | بلكونة |  |
| `opt:amenities.balcony` | شرفة | السعودية (SA) | بلكونة |  |
| `opt:amenities.maid_room` | غرفة خادمة | مصر (EG) | غرفة مربية |  |
| `opt:amenities.roof` | سطح | مصر (EG) | روف |  |
| `opt:authenticity.replica` | تقليد | مصر (EG) | كوبي / هاي كوبي |  |
| `opt:body_type.pickup` | بيك أب | مصر (EG) | بيك أب / ربع نقل |  |
| `opt:body_type.pickup` | بيك أب | الكويت (KW) | وانيت |  |
| `opt:body_type.pickup` | بيك أب | السعودية (SA) | وانيت |  |
| `opt:body_type.van` | فان | مصر (EG) | ميكروباص / فان |  |
| `opt:body_type.van` | فان | السعودية (SA) | فان / باص |  |
| `opt:body_type.wagon` | ستيشن | مصر (EG) | ستيشن واجن |  |
| `opt:cage_type.open_barn` | حظيرة مفتوحة | مصر (EG) | حظيرة / زريبة |  |
| `opt:cage_type.open_barn` | حظيرة مفتوحة | السعودية (SA) | شبك / مراح |  |
| `opt:cars.condition.damaged` | مصدوم | مصر (EG) | مخبوطة / عاملة حادثة |  |
| `opt:cars.warranty.agent_warranty` | ضمان وكيل | مصر (EG) | ضمان الوكيل / التوكيل |  |
| `opt:cars.warranty.agent_warranty` | ضمان وكيل | الكويت (KW) | كفالة الوكالة |  |
| `opt:communication_method.phone` | هاتف | مصر (EG) | موبايل / تليفون |  |
| `opt:communication_method.phone` | هاتف | السعودية (SA) | جوال |  |
| `opt:condition.like_new` | كالجديد | مصر (EG) | كسر زيرو |  |
| `opt:condition.like_new` | كالجديد | السعودية (SA) | شبه جديد |  |
| `opt:condition.new_sealed` | جديد بكرتونه | مصر (EG) | جديد متبرشم / بالكرتونة |  |
| `opt:condition.new_with_tags` | جديد بالتاغ | مصر (EG) | جديد بالتكت |  |
| `opt:condition.used` | مستعمل | السعودية (SA) | مستخدم |  |
| `opt:drive_type.4wd` | دبل | مصر (EG) | دفع رباعي |  |
| `opt:employment_type.freelance` | عمل حر / فريلانس | مصر (EG) | فريلانس |  |
| `opt:employment_type.full_time` | دوام كامل | مصر (EG) | دوام كامل / فل تايم |  |
| `opt:employment_type.part_time` | دوام جزئي | مصر (EG) | دوام جزئي / بارت تايم |  |
| `opt:facade.corner` | زاوية | مصر (EG) | ناصية |  |
| `opt:furnished.furnished` | مفروش | السعودية (SA) | مؤثث / مفروش |  |
| `opt:furniture.material.rattan` | روطان | مصر (EG) | راتان / خيزران |  |
| `opt:furniture.size.double_bed` | مزدوج | مصر (EG) | زوجي |  |
| `opt:furniture.size.double_bed` | مزدوج | السعودية (SA) | نفرين |  |
| `opt:furniture.size.single_bed` | مفرد | مصر (EG) | فردي |  |
| `opt:furniture.size.single_bed` | مفرد | السعودية (SA) | نفر |  |
| `opt:health_status.pregnant` | حامل / عشار | مصر (EG) | عشار |  |
| `opt:health_status.pregnant` | حامل / عشار | السعودية (SA) | دفيع / مضاريع |  |
| `opt:listed_by.agent` | وسيط | مصر (EG) | سمسار / مكتب تسويق عقاري |  |
| `opt:listed_by.agent` | وسيط | السعودية (SA) | وسيط / مكتب عقار |  |
| `opt:location_room.living_room` | صالة | مصر (EG) | ليفينج / ريسبشن |  |
| `opt:location_room.majlis_room` | مجلس | مصر (EG) | صالون |  |
| `opt:location_room.majlis_room` | مجلس | الكويت (KW) | ديوانية |  |
| `opt:ownership_type.electronic_deed` | صك إلكتروني | الإمارات (AE) | سند ملكية |  |
| `opt:ownership_type.electronic_deed` | صك إلكتروني | البحرين (BH) | سند / صك |  |
| `opt:ownership_type.electronic_deed` | صك إلكتروني | مصر (EG) | عقد مسجل (شهر عقاري) |  |
| `opt:ownership_type.electronic_deed` | صك إلكتروني | الكويت (KW) | سند / صك |  |
| `opt:ownership_type.electronic_deed` | صك إلكتروني | عُمان (OM) | سند / صك |  |
| `opt:ownership_type.electronic_deed` | صك إلكتروني | قطر (QA) | سند / صك |  |
| `opt:ownership_type.off_plan` | على الخارطة | الإمارات (AE) | على الخارطة / قيد الإنشاء |  |
| `opt:ownership_type.off_plan` | على الخارطة | مصر (EG) | تحت الإنشاء / استلام مستقبلي |  |
| `opt:paint_status.exterior_respray` | رش خارجي | مصر (EG) | رش خارجي تجميلي |  |
| `opt:paint_status.factory_paint` | بدي وكالة | مصر (EG) | فابريكا بره وجوه |  |
| `opt:paint_status.interior_respray` | رش داخلي | مصر (EG) | رش دواخل |  |
| `opt:payment_method.apple_stc_pay` | Apple Pay / STC Pay | الإمارات (AE) | Apple Pay |  |
| `opt:payment_method.cash_on_delivery` | نقدي عند الاستلام | مصر (EG) | كاش عند الاستلام |  |
| `opt:plate_type.motorcycle` | دراجة نارية | مصر (EG) | موتوسيكل |  |
| `opt:plate_type.motorcycle` | دراجة نارية | الكويت (KW) | سيكل |  |
| `opt:plate_type.motorcycle` | دراجة نارية | السعودية (SA) | دباب |  |
| `opt:platform.mobile_platform` | جوال | مصر (EG) | موبايل |  |
| `opt:purpose.slaughter` | للذبح | السعودية (SA) | ذبائح |  |
| `opt:realestate.condition.needs_renovation` | يحتاج تجديد | مصر (EG) | يحتاج تشطيب / على المحارة |  |
| `opt:realestate.deal_type.takeover` | للتقبيل | مصر (EG) | للتنازل |  |
| `opt:service_kind.detailing` | تلميع وحماية | مصر (EG) | كار كير / تلميع |  |
| `opt:service_kind.shipping` | نقل وشحن | مصر (EG) | ونش إنقاذ / نقل |  |
| `opt:service_kind.shipping` | نقل وشحن | السعودية (SA) | سطحات نقل سيارات |  |
| `opt:services.level.intermediate` | متوسط | مصر (EG) | إعدادي |  |
| `opt:services.level.kindergarten` | تأسيس / روضة | مصر (EG) | حضانة / كي جي |  |
| `opt:sim_type.dual` | شريحتين | مصر (EG) | خطين |  |
| `opt:subject.computer_programming` | حاسب آلي / برمجة | مصر (EG) | كمبيوتر / برمجة |  |
| `opt:transferable_iqama.transferable` | إقامة قابلة للنقل | الإمارات (AE) | قابل للنقل / تعديل وضع |  |
| `opt:transmission.manual` | عادي | مصر (EG) | مانيوال |  |
| `opt:transmission.manual` | عادي | السعودية (SA) | قير عادي |  |
| `opt:truck_type.bus` | حافلة | مصر (EG) | أتوبيس / ميني باص |  |
| `opt:truck_type.bus` | حافلة | السعودية (SA) | باص |  |
| `opt:truck_type.flatbed` | سطحه | مصر (EG) | سطح / كبينه وسطح |  |
| `opt:utilities.fiber` | ألياف بصرية | مصر (EG) | فايبر / إنترنت فائق السرعة |  |
| `opt:utilities.fiber` | ألياف بصرية | السعودية (SA) | فايبر |  |
| `opt:vehicle_type.lorry` | ونيت / لوري | مصر (EG) | عربية ربع نقل / نص نقل |  |
| `opt:vehicle_type.lorry` | ونيت / لوري | الكويت (KW) | وانيت |  |
| `opt:vehicle_type.lorry` | ونيت / لوري | السعودية (SA) | ونيت |  |
| `opt:vehicle_type.sedan_car` | سيارة سيدان | مصر (EG) | عربية سيدان |  |
| `opt:vehicle_type.small_bike` | دباب صغير | مصر (EG) | موتوسيكل صغير |  |
| `opt:vehicle_type.small_bike` | دباب صغير | الكويت (KW) | سيكل صغير |  |
| `opt:warranty.agent_warranty` | ضمان وكيل | مصر (EG) | ضمان محلي / ضمان الوكيل |  |
| `opt:warranty.agent_warranty` | ضمان وكيل | الكويت (KW) | كفالة الوكالة |  |
| `opt:workplace_type.remote` | عن بُعد | مصر (EG) | عن بُعد / من البيت |  |
| `sub:ac_cooling` | مكيفات وتبريد | مصر (EG) | تكييفات |  |
| `sub:accessories` | إكسسوارات السيارات | مصر (EG) | إكسسوارات العربيات / كماليات |  |
| `sub:bags` | حقائب | مصر (EG) | شنط |  |
| `sub:bags` | حقائب | السعودية (SA) | شنط |  |
| `sub:bicycles` | دراجات هوائية | الإمارات (AE) | سياكل |  |
| `sub:bicycles` | دراجات هوائية | البحرين (BH) | سياكل |  |
| `sub:bicycles` | دراجات هوائية | مصر (EG) | دراجة (عجلة) |  |
| `sub:bicycles` | دراجات هوائية | الكويت (KW) | سياكل |  |
| `sub:bicycles` | دراجات هوائية | عُمان (OM) | سياكل |  |
| `sub:bicycles` | دراجات هوائية | قطر (QA) | سياكل |  |
| `sub:bicycles` | دراجات هوائية | السعودية (SA) | سياكل |  |
| `sub:birds_poultry` | طيور ودواجن | مصر (EG) | طيور ودواجن (فراخ) |  |
| `sub:building` | عمائر | مصر (EG) | عمارات |  |
| `sub:camels` | إبل | مصر (EG) | جمال |  |
| `sub:car_rental` | تأجير سيارات | مصر (EG) | تأجير عربيات |  |
| `sub:carpets_curtains` | سجاد وستائر | مصر (EG) | سجاد وستاير |  |
| `sub:cars_new` | سيارات جديدة | مصر (EG) | عربيات جديدة / زيرو |  |
| `sub:cars_used` | سيارات مستعملة | مصر (EG) | عربيات مستعملة |  |
| `sub:catering` | ضيافة ومناسبات | مصر (EG) | بوفيهات ومناسبات |  |
| `sub:cattle` | أبقار | مصر (EG) | بقر / عجول |  |
| `sub:cattle` | أبقار | السعودية (SA) | بقر |  |
| `sub:commercial_licenses` | تراخيص تجارية | مصر (EG) | سجل تجاري / تراخيص |  |
| `sub:commercial_licenses` | تراخيص تجارية | السعودية (SA) | سجلات تجارية |  |
| `sub:construction` | بناء وترميم | مصر (EG) | تشطيبات ومقاولات |  |
| `sub:construction` | بناء وترميم | السعودية (SA) | مقاولات وترميم |  |
| `sub:cosmetics` | مستحضرات تجميل | مصر (EG) | ميكب / مستحضرات تجميل |  |
| `sub:desktops` | حاسبات مكتبية | مصر (EG) | كمبيوتر مكتبي |  |
| `sub:desktops` | حاسبات مكتبية | السعودية (SA) | كمبيوترات مكتبية |  |
| `sub:domestic_care` | خدمة منزلية ورعاية | مصر (EG) | عمالة منزلية ورعاية |  |
| `sub:domestic_workers` | عمالة منزلية | مصر (EG) | خدمات منزلية / عاملات |  |
| `sub:drivers` | سائقين | مصر (EG) | سواقين |  |
| `sub:drivers_logistics` | سائقون وتوصيل ولوجستيات | مصر (EG) | سواقين وتوصيل ولوجستيات |  |
| `sub:floor` | أدوار | مصر (EG) | شقق |  |
| `sub:gardening` | بستنة | مصر (EG) | تنسيق حدائق |  |
| `sub:gardening` | بستنة | السعودية (SA) | تنسيق حدائق |  |
| `sub:groceries` | بقالة وخضار | مصر (EG) | بقالة وخضار وفاكهة |  |
| `sub:honey_dates` | عسل وتمور | مصر (EG) | عسل وبلح / تمر |  |
| `sub:horses` | خيل | مصر (EG) | خيول / حصان |  |
| `sub:house` | بيوت | مصر (EG) | بيوت / منازل |  |
| `sub:hunting_fishing` | صيد ورحلات | مصر (EG) | صيد |  |
| `sub:kids_bikes` | دراجات أطفال | الإمارات (AE) | سياكل أطفال |  |
| `sub:kids_bikes` | دراجات أطفال | البحرين (BH) | سياكل أطفال |  |
| `sub:kids_bikes` | دراجات أطفال | مصر (EG) | دراجة أطفال (عجلة) |  |
| `sub:kids_bikes` | دراجات أطفال | الكويت (KW) | سياكل أطفال |  |
| `sub:kids_bikes` | دراجات أطفال | عُمان (OM) | سياكل أطفال |  |
| `sub:kids_bikes` | دراجات أطفال | قطر (QA) | سياكل أطفال |  |
| `sub:kids_bikes` | دراجات أطفال | السعودية (SA) | سياكل أطفال |  |
| `sub:labor_production` | عمالة وإنتاج ومصانع | مصر (EG) | عمال وإنتاج ومصانع |  |
| `sub:laptops` | حاسبات محمولة | مصر (EG) | لابتوبات |  |
| `sub:laptops` | حاسبات محمولة | السعودية (SA) | لابتوبات |  |
| `sub:majlis_sofas` | مجالس وكنب | مصر (EG) | انتريهات وصالونات |  |
| `sub:majlis_sofas` | مجالس وكنب | الكويت (KW) | مجالس وديوانيات |  |
| `sub:motorcycles` | دراجات نارية | مصر (EG) | موتوسيكلات وسكوترات |  |
| `sub:motorcycles` | دراجات نارية | الكويت (KW) | سياكل |  |
| `sub:motorcycles` | دراجات نارية | السعودية (SA) | دبابات |  |
| `sub:online_courses` | دورات أونلاين | مصر (EG) | كورسات أونلاين |  |
| `sub:painting` | دهانات | مصر (EG) | نقاشة ودهانات |  |
| `sub:phone_accessories` | إكسسوارات الجوال | مصر (EG) | إكسسوارات الموبايل |  |
| `sub:phone_numbers` | أرقام مميزة | مصر (EG) | خطوط مميزة |  |
| `sub:plates` | لوحات مميزة | مصر (EG) | نمر مميزة |  |
| `sub:sales_retail` | مبيعات وتجزئة | مصر (EG) | مبيعات ومحلات |  |
| `sub:seeds_soil` | بذور وتربة | مصر (EG) | بذور وطمي / تربة |  |
| `sub:sheep_goats` | غنم وماعز | مصر (EG) | خرفان ومعيز |  |
| `sub:shoes` | أحذية | مصر (EG) | جزم / أحذية |  |
| `sub:shoes` | أحذية | السعودية (SA) | جزم |  |
| `sub:shops_for_sale` | محلات للبيع | مصر (EG) | محلات للتنازل / للبيع |  |
| `sub:shops_for_sale` | محلات للبيع | السعودية (SA) | محلات للتقبيل |  |
| `sub:smartphones` | هواتف ذكية | الإمارات (AE) | موبايلات |  |
| `sub:smartphones` | هواتف ذكية | مصر (EG) | موبايلات |  |
| `sub:smartphones` | هواتف ذكية | السعودية (SA) | جوالات |  |
| `sub:strollers_seats` | عربات وكراسي أطفال | مصر (EG) | عربيات أطفال |  |
| `sub:strollers_seats` | عربات وكراسي أطفال | السعودية (SA) | عربيات أطفال |  |
| `sub:technicians_crafts` | فنيون وحرفيون وصيانة | مصر (EG) | صنايعية وفنيين وصيانة |  |
| `sub:trucks` | شاحنات ومعدات ثقيلة | مصر (EG) | نقل ومعدات ثقيلة |  |
| `sub:tutoring` | تدريس خصوصي | مصر (EG) | دروس خصوصية |  |
| `sub:tutoring_courses` | دورات تدريبية | مصر (EG) | كورسات |  |
| `sub:wardrobes` | خزائن | مصر (EG) | دواليب |  |
| `sub:wardrobes` | خزائن | السعودية (SA) | دواليب |  |
| `sub:warehouse` | مستودعات | مصر (EG) | مخازن |  |

## ٢) مرادفات البحث العربية

| العنوان | التسمية العامة | المرادفات | حكم الناطق الأصلي |
|---|---|---|---|
| `cat:appliance_types.dishwasher` | غسالة صحون | غسالة صحون، غسالة أطباق |  |
| `cat:appliance_types.refrigerator` | ثلاجة | ثلاجة، تلاجة |  |
| `cat:equipment_types.loaders` | شيولات | شيول، لودر، شيولات، لوادر |  |
| `cat:furniture_types.sofa_majlis` | كنب / مجلس | كنب، مجلس، انتريه، صالون |  |
| `field:body_type` | هيكل السيارة | بدي، هيكل |  |
| `field:controllers_count` | عدد يدات التحكم | دراعات، يدات |  |
| `field:down_payment` | الدفعة المقدمة | مقدم، دفعة مقدمة |  |
| `field:elevator` | مصعد | مصعد، أسانسير |  |
| `field:inspection_status` | حالة الفحص | فحص دوري، فحص فني، كشف |  |
| `field:installment_months` | مدة التقسيط (بالأشهر) | مدة التقسيط، عدد الأقساط، مدة القسط |  |
| `field:kilometers` | الكيلومترات | ممشى، عداد، كيلومترات |  |
| `field:monthly_installment` | القسط الشهري | قسط شهري، القسط |  |
| `field:operator` | المشغل | شبكة، شركة اتصالات، مشغل |  |
| `field:over_amount` | الأوفر (علاوة التنازل) | أوفر، اوفر |  |
| `field:paid_amount` | المدفوع (المسدد) | المدفوع، المسدد |  |
| `field:parking` | مواقف السيارات | جراج، موقف، مواقف |  |
| `field:ram` | الذاكرة (RAM) | رام، رامات، ذاكرة |  |
| `field:storage` | السعة | مساحة، سعة |  |
| `field:transferable_iqama` | نقل الكفالة / الإقامة | نقل كفالة، كفالة، إقامة قابلة للنقل |  |
| `field:transmission` | ناقل الحركة | قير، فتيس، جير، ناقل الحركة |  |
| `field:vin` | رقم الهيكل VIN | شاصي، شاسيه، رقم الهيكل |  |
| `main:all` | كل الحراج | كل الحراج، كل الإعلانات |  |
| `main:cars` | السيارات | سيارة، عربية، موتر، سيارات، عربيات |  |
| `main:equipment` | معدات وآليات | معدات، آليات |  |
| `main:jobs` | وظائف | وظيفة، شغل، وظائف، مطلوب موظفين، فرص عمل |  |
| `main:phones` | جوالات وتابلت | جوال، موبايل، هاتف، جوالات، موبايلات |  |
| `opt:accessories_included.box` | العلبة | كرتونة، كرتون، علبة |  |
| `opt:accessories_included.case` | جراب | جراب، كفر |  |
| `opt:amenities.balcony` | شرفة | بلكونة، شرفة |  |
| `opt:authenticity.replica` | تقليد | تقليد، كوبي، هاي كوبي |  |
| `opt:body_type.pickup` | بيك أب | وانيت، بيك أب، ربع نقل |  |
| `opt:body_type.van` | فان | فان، ميكروباص، باص |  |
| `opt:condition.like_new` | كالجديد | كسر زيرو، شبه جديد، كالجديد |  |
| `opt:condition.new_sealed` | جديد بكرتونه | متبرشم، بكرتونه، بالكرتونة |  |
| `opt:condition.used` | مستعمل | مستعمل، مستخدم |  |
| `opt:drive_type.4wd` | دبل | دبل، دفع رباعي، دفلك |  |
| `opt:location_room.majlis_room` | مجلس | مجلس، صالون، ديوانية |  |
| `opt:paint_status.factory_paint` | بدي وكالة | فابريكا، وكالة، بدي وكالة |  |
| `opt:post_type.offer` | تقديم خدمة / عرض وظيفة | وظيفة شاغرة، مطلوب موظف، فرصة عمل |  |
| `opt:post_type.seeker` | باحث عن عمل | باحث عن عمل، أبحث عن عمل، بدور على شغل |  |
| `opt:realestate.deal_type.takeover` | للتقبيل | تقبيل، تنازل |  |
| `opt:sim_type.dual` | شريحتين | خطين، شريحتين |  |
| `opt:truck_type.bus` | حافلة | حافلة، باص، أتوبيس |  |
| `opt:workplace_type.remote` | عن بُعد | عن بعد، ريموت، من المنزل، من البيت، أونلاين |  |
| `sub:ac_cooling` | مكيفات وتبريد | مكيفات، تكييفات |  |
| `sub:accounting_finance` | محاسبة ومالية وبنوك | محاسب، محاسبة، كاشير محاسبة |  |
| `sub:bags` | حقائب | حقائب، شنط |  |
| `sub:bicycles` | دراجات هوائية | عجل، دراجة هوائية، سيكل، سياكل |  |
| `sub:birds_poultry` | طيور ودواجن | دواجن، فراخ، طيور |  |
| `sub:buffalo` | جاموس | جاموس، جاموسة |  |
| `sub:building` | عمائر | عمارة، عمائر، عمارات |  |
| `sub:camels` | إبل | إبل، جمال، بعارين |  |
| `sub:cattle` | أبقار | أبقار، بقر، عجول |  |
| `sub:chalet` | شاليهات | شاليه، استراحة |  |
| `sub:construction` | بناء وترميم | مقاولات، تشطيبات، ترميم |  |
| `sub:domestic_care` | خدمة منزلية ورعاية | عاملة منزلية، خادمة، مربية، جليسة |  |
| `sub:domestic_workers` | عمالة منزلية | عمالة منزلية، عاملات، خدمات منزلية |  |
| `sub:drivers` | سائقين | سائقين، سواقين |  |
| `sub:drivers_logistics` | سائقون وتوصيل ولوجستيات | سواق، سائق، مندوب توصيل، دليفري، كابتن توصيل |  |
| `sub:falcons` | صقور | صقور، صقر |  |
| `sub:floor` | أدوار | أدوار، دور |  |
| `sub:horses` | خيل | خيل، خيول، حصان |  |
| `sub:hospitality_restaurants` | فندقة ومطاعم وكافيهات | شيف، طباخ، باريستا، ويتر، كابتن صالة |  |
| `sub:it_software` | تقنية معلومات وبرمجة | برمجة، مبرمج، تقنية، مطور |  |
| `sub:kids_bikes` | دراجات أطفال | عجل أطفال، سياكل أطفال، دراجات أطفال |  |
| `sub:labor_production` | عمالة وإنتاج ومصانع | عامل، عمالة، عمال إنتاج، مشغل ماكينة |  |
| `sub:laptops` | حاسبات محمولة | لابتوب، حاسب محمول، لابتوبات |  |
| `sub:majlis_sofas` | مجالس وكنب | كنب، انتريه، صالون، مجلس |  |
| `sub:medical_healthcare` | طب وتمريض وصيدلة | تمريض، صيدلي، طبيب، ممرض |  |
| `sub:motorcycles` | دراجات نارية | دباب، موتوسيكل، سيكل، دراجة نارية، سكوتر |  |
| `sub:painting` | دهانات | دهانات، نقاشة |  |
| `sub:phone_numbers` | أرقام مميزة | أرقام مميزة، خطوط مميزة |  |
| `sub:plates` | لوحات مميزة | لوحات، نمر، لوحة مميزة |  |
| `sub:resthouse` | استراحات | استراحة، شاليه |  |
| `sub:sales_retail` | مبيعات وتجزئة | بائع، سيلز، مندوب مبيعات، كاشير |  |
| `sub:security_guards` | أمن وحراسة | حارس أمن، سيكيورتي، أفراد أمن |  |
| `sub:sheep_goats` | غنم وماعز | غنم، خرفان، ضان، ماعز، معيز |  |
| `sub:shoes` | أحذية | أحذية، جزم |  |
| `sub:shop` | محلات | محل، دكان |  |
| `sub:shops_for_sale` | محلات للبيع | محلات للتقبيل، محلات للتنازل، محلات للبيع |  |
| `sub:smartphones` | هواتف ذكية | جوالات، موبايلات، هواتف ذكية |  |
| `sub:technicians_crafts` | فنيون وحرفيون وصيانة | صنايعي، حرفي، فني صيانة، صنايعية |  |
| `sub:tires_batteries` | كاوتش وبطاريات وزيوت | كفرات، كاوتش، تواير، إطارات |  |
| `sub:trucks` | شاحنات ومعدات ثقيلة | شاحنات، نقل، جامبو |  |
| `sub:tutoring` | تدريس خصوصي | دروس خصوصية، تدريس خصوصي |  |
| `sub:wardrobes` | خزائن | دولاب، خزانة، دواليب، خزائن |  |
| `sub:warehouse` | مستودعات | مستودع، مخزن، مستودعات، مخازن |  |

## ٣) عناوين الأقسام التفصيلية باللهجة

| الفئة / القسم | الدولة | العنوان باللهجة | حكم الناطق الأصلي |
|---|---|---|---|
| `cars` / `condition` | مصر (EG) | الحالة والكشف |  |
| `cars` / `identity` | مصر (EG) | بيانات العربية |  |
| `jobs` / `commerce` | مصر (EG) | المرتب والمزايا |  |
| `phones` / `identity` | مصر (EG) | بيانات الموبايل |  |
| `phones` / `identity` | السعودية (SA) | بيانات الجوال |  |
| `realestate` / `logistics` | مصر (EG) | العمارة والمرافق |  |

## ما لا تغطيه هذه الحزمة

- ترجمات ur/hi/bn/fr: مدققة آليًا ضد البدائل الإنجليزية
  وU+FFFD (`tools/audit_translation_quality.py`)، ومراجعتها
  البشرية بند مالك منفصل.
- أسماء المدن والأحياء: بيانات مواقع، لا لهجات واجهة.
