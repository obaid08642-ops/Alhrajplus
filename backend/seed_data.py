"""
شاري - Seed Data
الفئات الكاملة + المدن + الإعدادات الافتراضية
"""

# ============================================================
# COUNTRIES with phone codes & cities & districts
# ============================================================
COUNTRIES = [
    {
        "code": "SA",
        "name_ar": "السعودية",
        "name_en": "Saudi Arabia",
        "phone_code": "+966",
        "phone_length": 9,
        "currency": "ر.س",
        "currency_code": "SAR",
        "flag": "🇸🇦",
        "cities": [
            {"name_ar": "الرياض", "name_en": "Riyadh", "districts": ["العليا", "الياسمين", "النخيل", "الملز", "الروضة", "الرحاب", "النرجس", "الندى", "السليمانية", "العزيزية", "الشفا", "بدر", "العقيق", "النفل", "الفيحاء", "اليرموك", "حطين", "قرطبة", "الواحة", "العارض"]},
            {"name_ar": "جدة", "name_en": "Jeddah", "districts": ["الشاطئ", "الحمراء", "الروضة", "السلامة", "الفيصلية", "الزهراء", "النزهة", "الأندلس", "النعيم", "البساتين", "الصفا", "المروة", "الواحة", "الفيحاء", "أبحر الشمالية", "أبحر الجنوبية", "الحمدانية", "الكورنيش"]},
            {"name_ar": "مكة المكرمة", "name_en": "Makkah", "districts": ["العزيزية", "الششة", "الكعكية", "النسيم", "العتيبية", "بطحاء قريش", "النوارية", "الزاهر", "الراقي", "الزهراء"]},
            {"name_ar": "المدينة المنورة", "name_en": "Madinah", "districts": ["العزيزية", "قباء", "العاقول", "السلام", "الخالدية", "العنبرية", "الحرة الشرقية", "الحرة الغربية", "الجامعة"]},
            {"name_ar": "الدمام", "name_en": "Dammam", "districts": ["الشاطئ", "الفيصلية", "النور", "الجلوية", "الفردوس", "الإسكان", "الراكة", "الفيحاء", "الواحة", "النخيل"]},
            {"name_ar": "الخبر", "name_en": "Khobar", "districts": ["العقربية", "الراكة", "الثقبة", "اليرموك", "الكورنيش", "الخبر الشمالية", "الخبر الجنوبية"]},
            {"name_ar": "الظهران", "name_en": "Dhahran", "districts": ["الدوحة", "تهامة", "هجر", "الكوثر"]},
            {"name_ar": "الطائف", "name_en": "Taif", "districts": ["الشهداء", "الفيصلية", "الحوية", "العقيق", "السداد"]},
            {"name_ar": "تبوك", "name_en": "Tabuk", "districts": ["العزيزية", "الفيصلية", "السلام", "الورود", "المروج"]},
            {"name_ar": "أبها", "name_en": "Abha", "districts": ["المنسك", "العرين", "السامر", "الموظفين"]},
            {"name_ar": "خميس مشيط", "name_en": "Khamis Mushait", "districts": ["الرصراص", "العزيزية", "الفيصلية"]},
            {"name_ar": "نجران", "name_en": "Najran", "districts": ["الفيصلية", "الفهد", "الخالدية"]},
            {"name_ar": "جازان", "name_en": "Jazan", "districts": ["الشاطئ", "الكورنيش", "السلامة"]},
            {"name_ar": "حائل", "name_en": "Hail", "districts": ["الشنان", "الزهراء", "العزيزية"]},
            {"name_ar": "بريدة", "name_en": "Buraydah", "districts": ["الصفراء", "النفل", "الإسكان"]},
            {"name_ar": "عنيزة", "name_en": "Unaizah", "districts": ["النزهة", "الورود", "الفهد"]},
            {"name_ar": "الأحساء", "name_en": "Al-Ahsa", "districts": ["الهفوف", "المبرز", "الجشة"]},
            {"name_ar": "حفر الباطن", "name_en": "Hafr Al-Batin", "districts": ["الخالدية", "النموذجية", "الفيصلية"]},
            {"name_ar": "ينبع", "name_en": "Yanbu", "districts": ["شرم ينبع", "الفيحاء", "السلام"]},
            {"name_ar": "القطيف", "name_en": "Qatif", "districts": ["الواحة", "الجش", "تاروت"]},
            {"name_ar": "عرعر", "name_en": "Arar", "districts": ["العزيزية", "النموذجية", "الفيصلية"]},
            {"name_ar": "الخرج", "name_en": "Al-Kharj", "districts": ["الفيصلية", "العزيزية", "المنتزه"]},
            {"name_ar": "الباحة", "name_en": "Al-Baha", "districts": ["الزرقاء", "العقيق", "السحابة"]},
            {"name_ar": "الجبيل", "name_en": "Jubail", "districts": ["الفناتير", "اللؤلؤ", "البلدة"]},
            {"name_ar": "سكاكا", "name_en": "Sakaka", "districts": ["الفيصلية", "العزيزية", "الشلهوب"]},
            {"name_ar": "القريات", "name_en": "Qurayyat", "districts": ["العزيزية", "الواحة"]},
            {"name_ar": "رفحاء", "name_en": "Rafha", "districts": ["المنتزه", "النموذجية"]},
            {"name_ar": "تبرجل", "name_en": "Tabarjal", "districts": ["تبرجل"]},
            {"name_ar": "ضباء", "name_en": "Duba", "districts": ["ضباء"]},
            {"name_ar": "الوجه", "name_en": "Al-Wajh", "districts": ["الوجه"]},
            {"name_ar": "بدر", "name_en": "Badr", "districts": ["بدر"]},
            {"name_ar": "العلا", "name_en": "Al-Ula", "districts": ["العلا", "مغيراء"]},
            {"name_ar": "خيبر", "name_en": "Khaybar", "districts": ["خيبر"]},
            {"name_ar": "املج", "name_en": "Umluj", "districts": ["املج"]},
            {"name_ar": "محايل عسير", "name_en": "Muhayil", "districts": ["محايل"]},
            {"name_ar": "بيشة", "name_en": "Bisha", "districts": ["بيشة", "النماص"]},
            {"name_ar": "صبيا", "name_en": "Sabya", "districts": ["صبيا"]},
            {"name_ar": "أبو عريش", "name_en": "Abu Arish", "districts": ["أبو عريش"]},
            {"name_ar": "صامطة", "name_en": "Samtah", "districts": ["صامطة"]},
            {"name_ar": "الدوادمي", "name_en": "Al-Dawadmi", "districts": ["الدوادمي"]},
            {"name_ar": "شقراء", "name_en": "Shaqra", "districts": ["شقراء"]},
            {"name_ar": "وادي الدواسر", "name_en": "Wadi Al-Dawasir", "districts": ["وادي الدواسر"]},
            {"name_ar": "السليل", "name_en": "Al-Sulayyil", "districts": ["السليل"]},
            {"name_ar": "العقير", "name_en": "Al-Uqair", "districts": ["العقير"]},
        ]
    },
    {
        "code": "AE", "name_ar": "الإمارات", "name_en": "UAE", "phone_code": "+971", "phone_length": 9,
        "currency": "د.إ", "currency_code": "AED", "flag": "🇦🇪",
        "cities": [
            {"name_ar": "دبي", "name_en": "Dubai", "districts": ["الجميرا", "ديرة", "بر دبي", "المرابع العربية", "وسط المدينة", "الخليج التجاري", "نخلة جميرا", "دبي مارينا", "الكرامة", "البرشاء"]},
            {"name_ar": "أبوظبي", "name_en": "Abu Dhabi", "districts": ["الكورنيش", "الريم", "ياس", "السعديات", "الخالدية", "المشرف", "المرور"]},
            {"name_ar": "الشارقة", "name_en": "Sharjah", "districts": ["النهدة", "المجاز", "الناصرية", "الزاهية"]},
            {"name_ar": "العين", "name_en": "Al-Ain", "districts": ["الجيمي", "المعتمدية", "الفلج هزاع"]},
            {"name_ar": "عجمان", "name_en": "Ajman", "districts": ["الراشدية", "الجرف", "النخيل"]},
            {"name_ar": "رأس الخيمة", "name_en": "Ras Al-Khaimah", "districts": ["النخيل", "الحمرة", "النعيم"]},
            {"name_ar": "الفجيرة", "name_en": "Fujairah", "districts": ["مدينة الفجيرة", "دبا الفجيرة"]},
            {"name_ar": "أم القيوين", "name_en": "Umm Al-Quwain", "districts": ["السلمى", "الراس"]},
        ]
    },
    {
        "code": "KW", "name_ar": "الكويت", "name_en": "Kuwait", "phone_code": "+965", "phone_length": 8,
        "currency": "د.ك", "currency_code": "KWD", "flag": "🇰🇼",
        "cities": [
            {"name_ar": "مدينة الكويت", "name_en": "Kuwait City", "districts": ["السالمية", "حولي", "بيان", "السرة", "الجابرية"]},
            {"name_ar": "الفروانية", "name_en": "Farwaniya", "districts": ["العارضية", "الرقعي", "الأندلس"]},
            {"name_ar": "الأحمدي", "name_en": "Ahmadi", "districts": ["فهد الأحمد", "الفنطاس", "المهبولة"]},
            {"name_ar": "الجهراء", "name_en": "Jahra", "districts": ["تيماء", "النعيم", "الواحة"]},
            {"name_ar": "مبارك الكبير", "name_en": "Mubarak Al-Kabeer", "districts": ["العدان", "القرين", "أبو فطيرة"]},
        ]
    },
    {
        "code": "QA", "name_ar": "قطر", "name_en": "Qatar", "phone_code": "+974", "phone_length": 8,
        "currency": "ر.ق", "currency_code": "QAR", "flag": "🇶🇦",
        "cities": [
            {"name_ar": "الدوحة", "name_en": "Doha", "districts": ["الكورنيش", "اللؤلؤة", "الوكرة", "الريان", "أم صلال"]},
            {"name_ar": "الريان", "name_en": "Al-Rayyan", "districts": ["الغرافة", "أبو هامور", "اللقطة"]},
            {"name_ar": "الوكرة", "name_en": "Al-Wakrah", "districts": ["الوكرة", "الوكير"]},
            {"name_ar": "الخور", "name_en": "Al-Khor", "districts": ["الخور", "الذخيرة"]},
        ]
    },
    {
        "code": "BH", "name_ar": "البحرين", "name_en": "Bahrain", "phone_code": "+973", "phone_length": 8,
        "currency": "د.ب", "currency_code": "BHD", "flag": "🇧🇭",
        "cities": [
            {"name_ar": "المنامة", "name_en": "Manama", "districts": ["العدلية", "السيف", "الجفير"]},
            {"name_ar": "المحرق", "name_en": "Muharraq", "districts": ["عراد", "الحد"]},
            {"name_ar": "الرفاع", "name_en": "Riffa", "districts": ["الرفاع الشرقي", "الرفاع الغربي"]},
            {"name_ar": "مدينة عيسى", "name_en": "Isa Town", "districts": ["مدينة عيسى"]},
        ]
    },
    {
        "code": "OM", "name_ar": "عُمان", "name_en": "Oman", "phone_code": "+968", "phone_length": 8,
        "currency": "ر.ع", "currency_code": "OMR", "flag": "🇴🇲",
        "cities": [
            {"name_ar": "مسقط", "name_en": "Muscat", "districts": ["السيب", "بوشر", "روي", "مطرح", "العذيبة"]},
            {"name_ar": "صلالة", "name_en": "Salalah", "districts": ["الحافة", "الدهاريز"]},
            {"name_ar": "صحار", "name_en": "Sohar", "districts": ["مجز الصغرى", "الصرة"]},
            {"name_ar": "نزوى", "name_en": "Nizwa", "districts": ["نزوى", "بهلاء"]},
        ]
    },
    {
        "code": "EG", "name_ar": "مصر", "name_en": "Egypt", "phone_code": "+20", "phone_length": 10,
        "currency": "ج.م", "currency_code": "EGP", "flag": "🇪🇬",
        "cities": [
            {"name_ar": "القاهرة", "name_en": "Cairo", "districts": ["مدينة نصر", "المعادي", "مصر الجديدة", "الزمالك", "وسط البلد", "الدقي", "المهندسين", "حلوان", "شبرا", "العباسية", "روكسي", "السيدة زينب", "الجيزة", "6 أكتوبر", "الشيخ زايد", "التجمع الخامس", "التجمع الأول", "مدينتي", "الرحاب", "العاصمة الإدارية"]},
            {"name_ar": "الإسكندرية", "name_en": "Alexandria", "districts": ["سيدي جابر", "ميامي", "العصافرة", "سموحة", "محرم بك", "العجمي", "بورسعيد", "الإبراهيمية", "كامب شيزار", "كفر عبده", "ستانلي", "روشدي", "بولكلي", "كليوباترا"]},
            {"name_ar": "الجيزة", "name_en": "Giza", "districts": ["الهرم", "الدقي", "العجوزة", "المهندسين", "فيصل", "إمبابة", "بولاق الدكرور", "أوسيم", "البدرشين"]},
            {"name_ar": "شرم الشيخ", "name_en": "Sharm El Sheikh", "districts": ["خليج نعمة", "هضبة أم السيد", "الهضبة", "خليج القرش"]},
            {"name_ar": "الغردقة", "name_en": "Hurghada", "districts": ["الممشى", "السقالة", "الدهار", "العربية", "النصر"]},
            {"name_ar": "بورسعيد", "name_en": "Port Said", "districts": ["العرب", "المناخ", "الزهور", "الضواحي"]},
            {"name_ar": "السويس", "name_en": "Suez", "districts": ["الأربعين", "السويس", "عتاقة"]},
            {"name_ar": "الإسماعيلية", "name_en": "Ismailia", "districts": ["السلام", "النميس", "الشيخ زايد"]},
            {"name_ar": "أسوان", "name_en": "Aswan", "districts": ["السد العالي", "إدفو", "كوم أمبو"]},
            {"name_ar": "الأقصر", "name_en": "Luxor", "districts": ["الكرنك", "إسنا", "أرمنت"]},
            {"name_ar": "أسيوط", "name_en": "Asyut", "districts": ["شرق", "غرب", "ديروط"]},
            {"name_ar": "المنصورة", "name_en": "Mansoura", "districts": ["جامعة المنصورة", "طلخا", "ميت غمر"]},
            {"name_ar": "طنطا", "name_en": "Tanta", "districts": ["السيد البدوي", "السنطة", "بسيون"]},
            {"name_ar": "الزقازيق", "name_en": "Zagazig", "districts": ["السلام", "البنوك", "الجامعة"]},
            {"name_ar": "المنيا", "name_en": "Minya", "districts": ["شرق النيل", "غرب النيل", "ملوي"]},
            {"name_ar": "بني سويف", "name_en": "Beni Suef", "districts": ["شرق", "غرب", "ببا"]},
            {"name_ar": "سوهاج", "name_en": "Sohag", "districts": ["شرق", "غرب", "أخميم"]},
            {"name_ar": "قنا", "name_en": "Qena", "districts": ["نقادة", "قوص", "أبوتشت"]},
            {"name_ar": "كفر الشيخ", "name_en": "Kafr el-Sheikh", "districts": ["كفر الشيخ", "دسوق", "بلطيم"]},
            {"name_ar": "الدقهلية", "name_en": "Dakahlia", "districts": ["المنصورة", "ميت غمر", "السنبلاوين"]},
            {"name_ar": "البحيرة", "name_en": "Beheira", "districts": ["دمنهور", "كفر الدوار", "إيتاي البارود"]},
            {"name_ar": "مرسى مطروح", "name_en": "Marsa Matruh", "districts": ["العلمين", "سيدي براني", "السلوم"]},
            {"name_ar": "العاصمة الإدارية", "name_en": "New Capital", "districts": ["الحي السكني الأول", "الحي الحكومي", "حي R3", "حي R7"]},
            {"name_ar": "الفيوم", "name_en": "Fayoum", "districts": ["الفيوم", "إطسا", "سنورس", "طامية", "يوسف الصديق", "إبشواي"]},
            {"name_ar": "دمياط", "name_en": "Damietta", "districts": ["دمياط", "رأس البر", "فارسكور", "كفر سعد", "الزرقا"]},
            {"name_ar": "القليوبية", "name_en": "Qalyubia", "districts": ["بنها", "قليوب", "الخانكة", "شبرا الخيمة", "العبور", "قها"]},
            {"name_ar": "المنوفية", "name_en": "Monufia", "districts": ["شبين الكوم", "منوف", "أشمون", "تلا", "بركة السبع", "السادات"]},
            {"name_ar": "البحر الأحمر", "name_en": "Red Sea", "districts": ["سفاجا", "القصير", "مرسى علم", "حلايب", "شلاتين"]},
            {"name_ar": "شمال سيناء", "name_en": "North Sinai", "districts": ["العريش", "بئر العبد", "الشيخ زويد", "رفح"]},
            {"name_ar": "جنوب سيناء", "name_en": "South Sinai", "districts": ["الطور", "دهب", "نويبع", "طابا", "سانت كاترين"]},
            {"name_ar": "الوادي الجديد", "name_en": "New Valley", "districts": ["الخارجة", "الداخلة", "باريس", "الفرافرة", "بلاط"]},
            {"name_ar": "مطروح", "name_en": "Matrouh", "districts": ["مطروح", "السلوم", "النجيلة", "سيوة"]},
            {"name_ar": "العاشر من رمضان", "name_en": "10th of Ramadan", "districts": ["الحي الأول", "الحي الثاني", "المنطقة الصناعية"]},
            {"name_ar": "السادس من أكتوبر", "name_en": "6th of October", "districts": ["الحي الأول", "الحي الثاني", "الحي الثالث", "الحي السابع", "الشيخ زايد", "حدائق الأهرام"]},
            {"name_ar": "الشرقية", "name_en": "Sharqia", "districts": ["الزقازيق", "العاشر من رمضان", "بلبيس", "أبو حماد", "كفر صقر", "ههيا"]},
            {"name_ar": "الغربية", "name_en": "Gharbia", "districts": ["طنطا", "المحلة الكبرى", "كفر الزيات", "زفتى", "السنطة", "بسيون"]},
            {"name_ar": "بلطيم", "name_en": "Baltim", "districts": ["بلطيم", "المصيف"]},
            {"name_ar": "إدفو", "name_en": "Edfu", "districts": ["إدفو"]},
            {"name_ar": "نقادة", "name_en": "Naqada", "districts": ["نقادة"]},
            {"name_ar": "الخصوص", "name_en": "Khusus", "districts": ["الخصوص"]},
        ]
    },
]


# ============================================================
# CATEGORIES — derived from backend/taxonomy.py (single source of truth,
# Phase 1). Legacy public shape preserved: options are Arabic label
# strings; options_detail carries stable keys for new clients.
# 20 mains + all, 153 subcategories. See docs/PHASE1-TAXONOMY-DESIGN-AR.md.
# ============================================================
from taxonomy import build_legacy_categories as _build_legacy_categories

CATEGORIES = _build_legacy_categories()


# ============================================================
# Default Theme Settings (changeable from Admin)
# ============================================================
# Shaary identity defaults (batch 1; mirrors workers THEME_DEFAULTS).
# Legacy sky/navy/gold values stored by old deployments are rejected
# by the workers validator and both clients, never re-served over
# the identity.
DEFAULT_THEME = {
    "primary_color": "#FF6A00",
    "primary_hover": "#E65F00",
    "secondary_color": "#161616",
    "accent_color": "#C6F432",
    "font_arabic_heading": "-apple-system, BlinkMacSystemFont, system-ui, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, 'Noto Sans Arabic', sans-serif",
    "font_arabic_body": "-apple-system, BlinkMacSystemFont, system-ui, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, 'Noto Sans Arabic', sans-serif",
    "font_latin_heading": "-apple-system, BlinkMacSystemFont, system-ui, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, 'Noto Sans Arabic', sans-serif",
    "font_latin_body": "-apple-system, BlinkMacSystemFont, system-ui, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, 'Noto Sans Arabic', sans-serif",
    "logo_text": "شاري",
    "logo_suffix": ".net",
    "site_name": "شاري",
    "tagline_ar": "بيع و اشتري | جديد أو مستعمل",
    "tagline_en": "Buy & Sell | New or Used",
}
