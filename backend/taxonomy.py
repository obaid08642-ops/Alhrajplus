"""
Single source of truth for the marketplace taxonomy (Phase 1, slice T1).

Spec: docs/PHASE1-TAXONOMY-DESIGN-AR.md
  - 20 main categories + `all`, 205 subcategories (185 after Phase 1 +
    jobs sector rebuild Phase 4 slice 4J-1: job_offer/job_seeker replaced
    by 22 professional sectors), zero duplicated
    subcategory keys (machine-checked in tests/test_taxonomy.py).
  - Every select/multi option has a stable English key (stored in
    `custom_fields`) and labels in all 6 languages (ar/en/ur/hi/bn/fr).
    No option ships without all 6 — enforced by validate_taxonomy().
  - Fields carry `filterable` + `visible_when` so search filters and the
    posting form are generated from this same definition (filter parity).
  - Old -> new category/subcategory migration map + LEGACY_VALUE_ALIASES
    for Arabic option values stored by legacy clients.

Consumers:
  - seed_data.CATEGORIES is derived from here in the legacy public shape
    (options = Arabic label strings) so current clients keep working.
  - i18n_data.localize_categories adds localized `options` (index-aligned
    with `options_ar`) plus `options_detail` [{key, label}] for new
    clients that store stable keys.
  - /meta/catalog/{name} serves CATALOGS below (cars/phones delegate to
    catalogs.py, already expanded — not duplicated here).

Deviation from the design table, recorded: the design listed
`kids_furniture` under both furniture and kids, which contradicts its own
zero-duplicated-keys rule. The furniture mirror is keyed
`children_furniture` (same labels); `kids_furniture` stays in kids.
Count stays 153.
"""
from __future__ import annotations

LANGS = ("ar", "en", "ur", "hi", "bn", "fr")


def _l(t):
    """(ar, en, ur, hi, bn, fr) tuple -> labels dict."""
    return dict(zip(LANGS, t))


def _opt(key, labels=None, countries=None):
    o = {"key": key, "labels": _l(labels) if labels else OPTION_LABELS[key]}
    if countries:
        o["countries"] = list(countries)
    return o


def _opts(*keys):
    return [_opt(k) for k in keys]


def _field(key, ftype, options=None, required=False, filterable=False,
           catalog=None, subcategories=None, visible_when=None, labels=None,
           min=None, max=None, placeholder=None, countries=None):
    f = {
        "key": key,
        "type": ftype,  # select|multi|number|text|boolean|date|datetime|url|catalog
        "labels": _l(labels) if labels else FIELD_LABELS[key],
        "required": required,
        "filterable": filterable,
    }
    if options is not None:
        f["options"] = options
    if catalog:
        f["catalog"] = catalog
    if subcategories:
        f["subcategories"] = list(subcategories)
    if visible_when:
        f["visible_when"] = visible_when
    if min is not None:
        f["min"] = min
    if max is not None:
        f["max"] = max
    if placeholder:
        f["placeholder"] = placeholder
    if countries:
        # Country-scoped field (dialect spec §2): visible/validated only
        # for these countries; absence = all countries.
        f["countries"] = list(countries)
    return f


# ============================================================================
# Shared option-label vocabulary. Key = stable stored value.
# ============================================================================
OPTION_LABELS = {k: _l(v) for k, v in {
    # generic
    "other": ("آخر", "Other", "دیگر", "अन्य", "অন্যান্য", "Autre"),
    "yes": ("نعم", "Yes", "ہاں", "हाँ", "হ্যাঁ", "Oui"),
    "no": ("لا", "No", "نہیں", "नहीं", "না", "Non"),
    "unknown": ("غير معروف", "Unknown", "نامعلوم", "अज्ञात", "অজানা", "Inconnu"),
    "unspecified": ("غير محدد", "Unspecified", "غیر متعین", "अनिर्दिष्ट", "অনির্দিষ্ট", "Non précisé"),
    "negotiable": ("حسب الاتفاق", "Negotiable", "قابل گفتگو", "बातचीत योग्य", "আলোচনা সাপেক্ষ", "Négociable"),
    # conditions
    "new": ("جديد", "New", "نیا", "नया", "নতুন", "Neuf"),
    "new_sealed": ("جديد بكرتونه", "New (Sealed)", "نیا (سیل بند)", "नया (सीलबंद)", "নতুন (সিল)", "Neuf scellé"),
    "new_with_tags": ("جديد بالتاغ", "New with Tags", "ٹیگ کے ساتھ نیا", "टैग सहित नया", "ট্যাগসহ নতুন", "Neuf avec étiquettes"),
    "like_new": ("كالجديد", "Like New", "تقریباً نیا", "लगभग नया", "প্রায় নতুন", "Comme neuf"),
    "excellent": ("ممتاز", "Excellent", "بہترین", "उत्कृष्ट", "চমৎকার", "Excellent"),
    "very_good": ("جيد جدًا", "Very Good", "بہت اچھا", "बहुत अच्छा", "খুব ভালো", "Très bon"),
    "good": ("جيد", "Good", "اچھا", "अच्छा", "ভালো", "Bon"),
    "used": ("مستعمل", "Used", "استعمال شدہ", "इस्तेमाल किया हुआ", "ব্যবহৃত", "Occasion"),
    "needs_repair": ("يحتاج صيانة", "Needs Repair", "مرمت درکار", "मरम्मत आवश्यक", "মেরামত প্রয়োজন", "Réparation nécessaire"),
    "needs_restoration": ("يحتاج ترميم", "Needs Restoration", "بحالی درکار", "बहाली आवश्यक", "সংস্কার প্রয়োজন", "À restaurer"),
    "damaged": ("مصدوم", "Damaged / Accident", "حادثہ زدہ", "क्षतिग्रस्त", "ক্ষতিগ্রস্ত", "Accidenté"),
    "for_parts": ("للقطع / الفك", "For Parts", "پرزوں کے لیے", "पुर्जों के लिए", "যন্ত্রাংশের জন্য", "Pour pièces"),
    "antique": ("تحفة / أثري", "Antique", "قدیم", "प्राचीन", "প্রাচীন", "Antiquité"),
    # colors
    "white": ("أبيض", "White", "سفید", "सफ़ेद", "সাদা", "Blanc"),
    "black": ("أسود", "Black", "کالا", "काला", "কালো", "Noir"),
    "silver": ("فضي", "Silver", "چاندی", "रजत", "রূপালী", "Argent"),
    "grey": ("رمادي", "Grey", "سرمئی", "ग्रे", "ধূসর", "Gris"),
    "blue": ("أزرق", "Blue", "نیلا", "नीला", "নীল", "Bleu"),
    "red": ("أحمر", "Red", "سرخ", "लाल", "লাল", "Rouge"),
    "gold": ("ذهبي", "Gold", "سنہری", "स्वर्ण", "সোনালী", "Or"),
    "brown": ("بني", "Brown", "بھورا", "भूरा", "বাদামী", "Marron"),
    "green": ("أخضر", "Green", "سبز", "हरा", "সবুজ", "Vert"),
    "beige": ("بيج", "Beige", "بیج", "बेज", "বেজ", "Beige"),
    # cars
    "automatic": ("أوتوماتيك", "Automatic", "آٹومیٹک", "ऑटोमेटिक", "অটোমেটিক", "Automatique"),
    "manual": ("عادي", "Manual", "مینوئل", "मैनुअल", "ম্যানুয়াল", "Manuel"),
    "petrol": ("بنزين", "Petrol", "پیٹرول", "पेट्रोल", "পেট্রোল", "Essence"),
    "diesel": ("ديزل", "Diesel", "ڈیزل", "डीज़ल", "ডিজেল", "Diesel"),
    "hybrid": ("هايبرد", "Hybrid", "ہائبرڈ", "हाइब्रिड", "হাইব্রিড", "Hybride"),
    "electric": ("كهرباء", "Electric", "الیکٹرک", "इलेक्ट्रिक", "ইলেকট্রিক", "Électrique"),
    "phev": ("هايبرد قابل للشحن", "Plug-in Hybrid", "پلگ ان ہائبرڈ", "प्लग-इन हाइब्रिड", "প্লাগ-ইন হাইব্রিড", "Hybride rechargeable"),
    "fwd": ("دفع أمامي", "Front-Wheel Drive", "اگلا ڈرائیو", "फ्रंट-व्हील ड्राइव", "সামনের চাকা চালিত", "Traction avant"),
    "rwd": ("دفع خلفي", "Rear-Wheel Drive", "پچھلا ڈرائیو", "रियर-व्हील ड्राइव", "পেছনের চাকা চালিত", "Propulsion arrière"),
    "awd": ("دفع رباعي مستمر", "All-Wheel Drive", "آل وہیل ڈرائیو", "ऑल-व्हील ड्राइव", "অল-হুইল ড্রাইভ", "Transmission intégrale"),
    "4wd": ("دبل", "4x4", "4x4", "4x4", "4x4", "4x4"),
    "sedan": ("سيدان", "Sedan", "سیڈان", "सेडान", "সেডান", "Berline"),
    "suv": ("SUV", "SUV", "SUV", "SUV", "SUV", "SUV"),
    "crossover": ("كروس أوفر", "Crossover", "کراس اوور", "क्रॉसओवर", "ক্রসওভার", "Crossover"),
    "coupe": ("كوبيه", "Coupe", "کوپے", "कूपे", "কুপে", "Coupé"),
    "hatchback": ("هاتشباك", "Hatchback", "ہیچ بیک", "हैचबैक", "হ্যাচব্যাক", "Hayon"),
    "pickup": ("بيك أب", "Pickup", "پک اپ", "पिकअप", "পিকআপ", "Pickup"),
    "van": ("فان", "Van", "وین", "वैन", "ভ্যান", "Fourgonnette"),
    "convertible": ("كابريوليه", "Convertible", "کیبریولیٹ", "कन्वर्टिबल", "কনভার্টিবল", "Cabriolet"),
    "wagon": ("ستيشن", "Wagon", "ویگن", "वैगन", "ওয়াগন", "Break"),
    "minivan": ("ميني فان", "Minivan", "منی وین", "मिनीवैन", "মিনিভ্যান", "Monospace"),
    "lt_1_5": ("أقل من 1.5L", "Under 1.5L", "1.5L سے کم", "1.5L से कम", "1.5L এর কম", "Moins de 1.5L"),
    "1_5_2_0": ("1.5L-2.0L", "1.5L-2.0L", "1.5L-2.0L", "1.5L-2.0L", "1.5L-2.0L", "1.5L-2.0L"),
    "2_1_3_0": ("2.1L-3.0L", "2.1L-3.0L", "2.1L-3.0L", "2.1L-3.0L", "2.1L-3.0L", "2.1L-3.0L"),
    "3_1_4_0": ("3.1L-4.0L", "3.1L-4.0L", "3.1L-4.0L", "3.1L-4.0L", "3.1L-4.0L", "3.1L-4.0L"),
    "gt_4_0": ("أكثر من 4.0L", "Over 4.0L", "4.0L سے زیادہ", "4.0L से अधिक", "4.0L এর বেশি", "Plus de 4.0L"),
    "gcc": ("خليجي", "GCC Specs", "خلیجی", "GCC स्पेक्स", "GCC স্পেস", "Spécifications GCC"),
    "saudi": ("سعودي", "Saudi Specs", "سعودی", "सऊदी स्पेक्स", "সৌদি স্পেস", "Spécifications saoudiennes"),
    "emirati": ("إماراتي", "Emirati Specs", "اماراتی", "अमीराती स्पेक्स", "আমিরাতি স্পেস", "Spécifications émiraties"),
    "egyptian": ("مصري", "Egyptian Specs", "مصری", "मिस्र स्पेक्स", "মিশরীয় স্পেস", "Spécifications égyptiennes"),
    "american": ("أمريكي", "American", "امریکی", "अमेरिकी", "আমেরিকান", "Américain"),
    "canadian": ("كندي", "Canadian", "کینیڈین", "कनाडाई", "কানাডিয়ান", "Canadien"),
    "european": ("أوروبي", "European", "یورپی", "यूरोपीय", "ইউরোপীয়", "Européen"),
    "japanese": ("ياباني", "Japanese", "جاپانی", "जापानी", "জাপানি", "Japonais"),
    "korean": ("كوري", "Korean", "کورین", "कोरियाई", "কোরীয়", "Coréen"),
    "chinese": ("صيني", "Chinese", "چینی", "चीनी", "চীনা", "Chinois"),
    "individual": ("فرد", "Individual", "انفرادی", "व्यक्तिगत", "ব্যক্তি", "Particulier"),
    "dealer": ("معرض", "Dealer", "ڈیلر", "डीलर", "ডিলার", "Concessionnaire"),
    "owned": ("ملك", "Owned", "ملکیت", "स्वामित्व", "মালিকানা", "En propriété"),
    "lease_transfer": ("للتنازل", "Lease Transfer", "لیز منتقلی", "लीज़ ट्रांसफ़र", "লিজ হস্তান্তর", "Cession de bail"),
    "paid": ("مدفوع الجمرك", "Customs Paid", "کسٹم ادا", "कस्टम भुगतान", "কাস্টমস পরিশোধিত", "Dédouané"),
    "unpaid": ("غير مدفوع الجمرك", "Customs Unpaid", "کسٹم غیر ادا", "कस्टम बकाया", "কাস্টমস অপরিশোধিত", "Non dédouané"),
    "recent": ("فحص حديث", "Recent Inspection", "حالیہ معائنہ", "हालिया निरीक्षण", "সাম্প্রতিক পরিদর্শন", "Contrôle récent"),
    "expired": ("منتهي", "Expired", "ختم شدہ", "समाप्त", "মেয়াদোত্তীর্ণ", "Expiré"),
    "none": ("لا يوجد", "None", "کوئی نہیں", "कोई नहीं", "নেই", "Aucun"),
    "minor": ("بسيطة", "Minor", "معمولی", "मामूली", "সামান্য", "Mineur"),
    "major": ("كبيرة", "Major", "بڑا", "बड़ा", "বড়", "Majeur"),
    "documented": ("موثق", "Documented", "دستاویزی", "दस्तावेज़ित", "নথিভুক্ত", "Documenté"),
    "partial": ("جزئي", "Partial", "جزوی", "आंशिक", "আংশিক", "Partiel"),
    "active": ("ساري", "Active", "فعال", "सक्रिय", "সক্রিয়", "En cours"),
    "yacht": ("يخت", "Yacht", "یاٹ", "यॉट", "ইয়ট", "Yacht"),
    "fishing": ("قارب صيد", "Fishing Boat", "ماہی گیری کشتی", "मछली पकड़ने की नाव", "মাছ ধরার নৌকা", "Bateau de pêche"),
    "speedboat": ("قارب سريع", "Speedboat", "اسپیڈ بوٹ", "स्पीडबोट", "স্পিডবোট", "Bateau rapide"),
    "jet_ski": ("جت سكي", "Jet Ski", "جیٹ اسکی", "जेट स्की", "জেট স্কি", "Jet-ski"),
    "sailboat": ("قارب شراعي", "Sailboat", "بادبانی کشتی", "पाल नौका", "পালতোলা নৌকা", "Voilier"),
    "flatbed": ("سطحه", "Flatbed", "فلیٹ بیڈ", "फ्लैटबेड", "ফ্ল্যাটবেড", "Plateau"),
    "box": ("صندوق", "Box Truck", "باکس ٹرک", "बॉक्स ट्रक", "বক্স ট্রাক", "Camion caisse"),
    "tanker": ("صهريج", "Tanker", "ٹینکر", "टैंकर", "ট্যাংকার", "Citerne"),
    "dump": ("قلاب", "Dump Truck", "ڈمپ ٹرک", "डंप ट्रक", "ডাম্প ট্রাক", "Benne"),
    "trailer": ("مقطورة", "Trailer", "ٹریلر", "ट्रेलर", "ট্রেলার", "Remorque"),
    "bus": ("حافلة", "Bus", "بس", "बस", "বাস", "Bus"),
    "private": ("خاصة", "Private", "نجی", "निजी", "ব্যক্তিগত", "Privée"),
    "commercial": ("تجارية", "Commercial", "تجارتی", "वाणिज्यिक", "বাণিজ্যিক", "Commerciale"),
    "motorcycle": ("دراجة نارية", "Motorcycle", "موٹر سائیکل", "मोटरसाइकिल", "মোটরসাইকেল", "Moto"),
    "daily": ("يومي", "Daily", "روزانہ", "दैनिक", "দৈনিক", "Quotidien"),
    "weekly": ("أسبوعي", "Weekly", "ہفتہ وار", "साप्ताहिक", "সাপ্তাহিক", "Hebdomadaire"),
    "monthly": ("شهري", "Monthly", "ماہانہ", "मासिक", "মাসিক", "Mensuel"),
    "yearly": ("سنوي", "Yearly", "سالانہ", "वार्षिक", "বার্ষিক", "Annuel"),
    "quarterly": ("ربع سنوي", "Quarterly", "سہ ماہی", "त्रैमासिक", "ত্রৈমাসিক", "Trimestriel"),
    "per_project": ("حسب المشروع", "Per Project", "فی منصوبہ", "प्रति परियोजना", "প্রকল্প অনুযায়ী", "Par projet"),
    "inspection": ("فحص", "Inspection", "معائنہ", "निरीक्षण", "পরিদর্শন", "Contrôle"),
    "shipping": ("نقل وشحن", "Shipping", "نقل و حمل", "शिपिंग", "শিপিং", "Transport"),
    "insurance": ("تأمين", "Insurance", "انشورنس", "बीमा", "বীমা", "Assurance"),
    "detailing": ("تلميع وحماية", "Detailing & Protection", "ڈیٹیلنگ", "डिटेलिंग", "ডিটেইলিং", "Polissage & protection"),
    "maintenance": ("صيانة", "Maintenance", "دیکھ بھال", "रखरखाव", "রক্ষণাবেক্ষণ", "Entretien"),
    # real estate
    "sale": ("للبيع", "For Sale", "برائے فروخت", "बिक्री के लिए", "বিক্রয়ের জন্য", "À vendre"),
    "rent": ("للإيجار", "For Rent", "کرایہ پر", "किराये पर", "ভাড়ার জন্য", "À louer"),
    "takeover": ("للتقبيل", "Lease Takeover", "لیز منتقلی", "लीज़ अधिग्रहण", "লিজ গ্রহণ", "Reprise de bail"),
    "both": ("للبيع أو الإيجار", "Sale or Rent", "فروخت یا کرایہ", "बिक्री या किराया", "বিক্রি বা ভাড়া", "Vente ou location"),
    "north": ("شمالية", "North", "شمالی", "उत्तर", "উত্তর", "Nord"),
    "south": ("جنوبية", "South", "جنوبی", "दक्षिण", "দক্ষিণ", "Sud"),
    "east": ("شرقية", "East", "مشرقی", "पूर्व", "পূর্ব", "Est"),
    "west": ("غربية", "West", "مغربی", "पश्चिम", "পশ্চিম", "Ouest"),
    "corner": ("زاوية", "Corner", "کونا", "कोना", "কোণ", "Angle"),
    "three": ("ثلاث واجهات", "3 Facades", "تین اطراف", "3 दिशाएँ", "3 দিক", "3 façades"),
    "four": ("أربع واجهات", "4 Facades", "چار اطراف", "4 दिशाएँ", "4 দিক", "4 façades"),
    "furnished": ("مفروش", "Furnished", "فرنشڈ", "सुसज्जित", "সজ্জিত", "Meublé"),
    "unfurnished": ("غير مفروش", "Unfurnished", "غیر فرنشڈ", "असुसज्जित", "অসজ্জিত", "Non meublé"),
    "central": ("مركزي", "Central", "مرکزی", "केंद्रीय", "কেন্দ্রীয়", "Central"),
    "split": ("سبليت", "Split", "اسپلٹ", "स्प्लिट", "স্প্লিট", "Split"),
    "window": ("شباك", "Window", "ونڈو", "विंडो", "উইন্ডো", "Fenêtre"),
    "pool": ("مسبح", "Pool", "سوئمنگ پول", "पूल", "সুইমিং পুল", "Piscine"),
    "garden": ("حديقة", "Garden", "باغ", "बगीचा", "বাগান", "Jardin"),
    "maid_room": ("غرفة خادمة", "Maid Room", "ملازمہ کا کمرہ", "नौकरानी कक्ष", "কাজের লোকের ঘর", "Chambre de bonne"),
    "driver_room": ("غرفة سائق", "Driver Room", "ڈرائیور کا کمرہ", "ड्राइवर कक्ष", "চালকের ঘর", "Chambre chauffeur"),
    "roof": ("سطح", "Roof", "چھت", "छत", "ছাদ", "Toit"),
    "private_parking": ("موقف خاص", "Private Parking", "نجی پارکنگ", "निजी पार्किंग", "ব্যক্তিগত পার্কিং", "Parking privé"),
    "security": ("أمن وحراسة", "Security", "سیکیورٹی", "सुरक्षा", "নিরাপত্তা", "Sécurité"),
    "gym": ("نادي رياضي", "Gym", "جم", "जिम", "জিম", "Salle de sport"),
    "balcony": ("شرفة", "Balcony", "بالکونی", "बालकनी", "বারান্দা", "Balcon"),
    "storage": ("مخزن", "Storage", "اسٹور", "स्टोरेज", "স্টোরেজ", "Rangement"),
    "electricity": ("كهرباء", "Electricity", "بجلی", "बिजली", "বিদ্যুৎ", "Électricité"),
    "water": ("ماء", "Water", "پانی", "पानी", "পানি", "Eau"),
    "sewage": ("صرف صحي", "Sewage", "سیوریج", "सीवेज", "পয়ঃনিষ্কাশন", "Assainissement"),
    "fiber": ("ألياف بصرية", "Fiber Internet", "فائبر", "फाइबर", "ফাইবার", "Fibre"),
    "gas": ("غاز", "Gas", "گیس", "गैस", "গ্যাস", "Gaz"),
    "electronic_deed": ("صك إلكتروني", "Electronic Deed", "الیکٹرانک دستاویز", "इलेक्ट्रॉनिक दस्तावेज़", "ইলেকট্রনিক দলিল", "Acte électronique"),
    "contract": ("عقد", "Contract", "کنٹریکٹ", "अनुबंध", "চুক্তি", "Contrat"),
    "grant": ("منحة", "Grant", "گرانٹ", "अनुदान", "অনুদান", "Concession"),
    "off_plan": ("على الخارطة", "Off-Plan", "آف پلان", "ऑफ-प्लान", "অফ-প্ল্যান", "Sur plan"),
    "usufruct": ("حق انتفاع", "Usufruct", "حقِ انتفاع", "उपभोग अधिकार", "ভোগদখল অধিকার", "Usufruit"),
    "ready": ("جاهز", "Ready", "تیار", "तैयार", "প্রস্তুত", "Prêt"),
    "under_construction": ("قيد الإنشاء", "Under Construction", "زیر تعمیر", "निर्माणाधीन", "নির্মাণাধীন", "En construction"),
    "owner": ("مالك", "Owner", "مالک", "मालिक", "মালিক", "Propriétaire"),
    "agent": ("وسيط", "Agent", "ایجنٹ", "एजेंट", "এজেন্ট", "Agent"),
    "developer": ("مطور", "Developer", "ڈویلپر", "डेवलपर", "ডেভেলপার", "Promoteur"),
    # phones / electronics
    "physical": ("شريحة عادية", "Physical SIM", "فزیکل سم", "फिजिकल सिम", "ফিজিক্যাল সিম", "SIM physique"),
    "esim": ("eSIM", "eSIM", "eSIM", "eSIM", "eSIM", "eSIM"),
    "dual": ("شريحتين", "Dual SIM", "ڈوئل سم", "डुअल सिम", "ডুয়াল সিম", "Double SIM"),
    "never": ("لم يُفتح", "Never Opened/Repaired", "کبھی نہیں کھلا", "कभी नहीं खुला", "কখনো খোলা হয়নি", "Jamais ouvert"),
    "repaired": ("تمت صيانته", "Repaired Before", "مرمت شدہ", "मरम्मत हुई", "মেরামত হয়েছে", "Déjà réparé"),
    "box": ("العلبة", "Box", "باکس", "बॉक्स", "বক্স", "Boîte"),
    "charger": ("شاحن", "Charger", "چارجر", "चार्जर", "চার্জার", "Chargeur"),
    "cable": ("كيبل", "Cable", "کیبل", "केबल", "কেবল", "Câble"),
    "case": ("جراب", "Case", "کیس", "केस", "কেস", "Coque"),
    "earbuds": ("سماعات", "Earbuds", "ایئربڈز", "ईयरबड्स", "ইয়ারবাড", "Écouteurs"),
    "global": ("عالمي", "Global", "عالمی", "वैश्विक", "গ্লোবাল", "Global"),
    "egypt": ("مصر", "Egypt", "مصر", "मिस्र", "মিশর", "Égypte"),
    "store": ("ضمان محل", "Store Warranty", "اسٹور وارنٹی", "स्टोर वारंटी", "স্টোর ওয়ারেন্টি", "Garantie magasin"),
    "agent_warranty": ("ضمان وكيل", "Agent Warranty", "ایجنٹ وارنٹی", "एजेंट वारंटी", "এজেন্ট ওয়ারেন্টি", "Garantie agent"),
    "hd": ("HD", "HD", "HD", "HD", "HD", "HD"),
    "fhd": ("FHD", "FHD", "FHD", "FHD", "FHD", "FHD"),
    "4k": ("4K", "4K", "4K", "4K", "4K", "4K"),
    "8k": ("8K", "8K", "8K", "8K", "8K", "8K"),
    "led": ("LED", "LED", "LED", "LED", "LED", "LED"),
    "oled": ("OLED", "OLED", "OLED", "OLED", "OLED", "OLED"),
    "qled": ("QLED", "QLED", "QLED", "QLED", "QLED", "QLED"),
    "mini_led": ("Mini-LED", "Mini-LED", "Mini-LED", "Mini-LED", "Mini-LED", "Mini-LED"),
    "dslr": ("DSLR", "DSLR", "DSLR", "DSLR", "DSLR", "DSLR"),
    "mirrorless": ("بدون مرآة", "Mirrorless", "مرر لیس", "मिररलेस", "মিররলেস", "Hybride"),
    "action": ("كاميرا أكشن", "Action Camera", "ایکشن کیمرہ", "एक्शन कैमरा", "অ্যাকশন ক্যামেরা", "Caméra d'action"),
    "drone": ("درون", "Drone", "ڈرون", "ड्रोन", "ড্রোন", "Drone"),
    "lens": ("عدسة", "Lens", "لینس", "लेंस", "লেন্স", "Objectif"),
    "headphones": ("سماعات رأس", "Headphones", "ہیڈ فونز", "हेडफोन", "হেডফোন", "Casque"),
    "speaker": ("سماعة خارجية", "Speaker", "اسپیکر", "स्पीकर", "স্পিকার", "Enceinte"),
    "soundbar": ("ساوند بار", "Soundbar", "ساؤنڈ بار", "साउंडबार", "সাউন্ডবার", "Barre de son"),
    "home_theater": ("مسرح منزلي", "Home Theater", "ہوم تھیٹر", "होम थिएटर", "হোম থিয়েটার", "Home cinéma"),
    "home_use": ("منزلي", "Home Use", "گھریلو", "घरेलू", "বাসাবাড়ি", "Usage domestique"),
    "commercial_use": ("تجاري / مطعم", "Commercial / Restaurant", "تجارتی", "वाणिज्यिक", "বাণিজ্যিক", "Commercial"),
    "office_use": ("مكتبي", "Office Use", "دفتری", "कार्यालय", "অফিস", "Bureau"),
    "industrial_use": ("صناعي", "Industrial Use", "صنعتی", "औद्योगिक", "শিল্প", "Industriel"),
    # jobs
    "offer": ("عرض", "Offer", "پیشکش", "प्रस्ताव", "অফার", "Offre"),
    "seeker": ("باحث عن عمل", "Job Seeker", "ملازمت کی تلاش", "नौकरी तलाश", "চাকরি প্রত্যাশী", "Chercheur d'emploi"),
    "request": ("طلب", "Request", "درخواست", "अनुरोध", "অনুরোধ", "Demande"),
    "it": ("تقنية المعلومات", "IT", "آئی ٹی", "आईटी", "আইটি", "Informatique"),
    "engineering": ("هندسة", "Engineering", "انجینئرنگ", "इंजीनियरिंग", "ইঞ্জিনিয়ারিং", "Ingénierie"),
    "healthcare": ("طب وصحة", "Healthcare", "صحت", "स्वास्थ्य", "স্বাস্থ্য", "Santé"),
    "education": ("تعليم", "Education", "تعلیم", "शिक्षा", "শিক্ষা", "Éducation"),
    "sales_marketing": ("مبيعات وتسويق", "Sales & Marketing", "سیلز و مارکیٹنگ", "बिक्री और मार्केटिंग", "বিক্রয় ও বিপণন", "Ventes & Marketing"),
    "accounting_finance": ("محاسبة ومالية", "Accounting & Finance", "اکاؤنٹنگ و مالیات", "लेखा एवं वित्त", "হিসাব ও অর্থ", "Comptabilité & Finance"),
    "hr": ("موارد بشرية", "Human Resources", "ایچ آر", "मानव संसाधन", "মানবসম্পদ", "Ressources humaines"),
    "legal": ("قانون", "Legal", "قانونی", "विधि", "আইন", "Juridique"),
    "media": ("إعلام", "Media", "میڈیا", "मीडिया", "মিডিয়া", "Médias"),
    "hospitality": ("ضيافة", "Hospitality", "مہمان نوازی", "हॉस्पिटैलिटी", "আতিথেয়তা", "Hôtellerie"),
    "construction_ind": ("بناء ومقاولات", "Construction", "تعمیرات", "निर्माण", "নির্মাণ", "Construction"),
    "manufacturing": ("صناعة وإنتاج", "Manufacturing", "صنعت و پیداوار", "विनिर्माण", "উৎপাদন", "Industrie"),
    "logistics": ("نقل ولوجستيات", "Logistics", "نقل و حمل", "रसद", "পরিবহন", "Logistique"),
    "customer_service": ("خدمة عملاء", "Customer Service", "کسٹمر سروس", "ग्राहक सेवा", "গ্রাহক সেবা", "Service client"),
    "admin": ("إداري ومكتبي", "Administrative", "انتظامی", "प्रशासनिक", "প্রশাসনিক", "Administratif"),
    "domestic": ("عمالة منزلية", "Domestic Work", "گھریلو ملازمت", "घरेलू काम", "গৃহকর্ম", "Emploi domestique"),
    "agriculture": ("زراعة", "Agriculture", "زراعت", "कृषि", "কৃষি", "Agriculture"),
    "design_creative": ("تصميم وإبداع", "Design & Creative", "ڈیزائن", "डिज़ाइन", "ডিজাইন", "Design & Création"),
    "security_ind": ("أمن وحراسة", "Security", "سیکیورٹی", "सुरक्षा", "নিরাপত্তা", "Sécurité"),
    "retail": ("تجزئة ومتاجر", "Retail", "خردہ فروشی", "खुदरा", "খুচরা", "Commerce de détail"),
    "realestate_ind": ("عقارات", "Real Estate", "جائیداد", "रियल एस्टेट", "রিয়েল এস্টেট", "Immobilier"),
    "exp_none": ("بدون خبرة", "No Experience", "بغیر تجربہ", "बिना अनुभव", "অভিজ্ঞতা ছাড়া", "Sans expérience"),
    "1_2": ("1-2 سنة", "1-2 years", "1-2 سال", "1-2 साल", "1-2 বছর", "1-2 ans"),
    "3_5": ("3-5 سنوات", "3-5 years", "3-5 سال", "3-5 साल", "3-5 বছর", "3-5 ans"),
    "6_10": ("6-10 سنوات", "6-10 years", "6-10 سال", "6-10 साल", "6-10 বছর", "6-10 ans"),
    "gt_10": ("أكثر من 10 سنوات", "10+ years", "10 سال سے زیادہ", "10+ साल", "10+ বছর", "10+ ans"),
    "high_school": ("ثانوي", "High School", "ہائی اسکول", "हाई स्कूल", "উচ্চ মাধ্যমিক", "Lycée"),
    "diploma": ("دبلوم", "Diploma", "ڈپلومہ", "डिप्लोमा", "ডিপ্লোমা", "Diplôme"),
    "bachelor": ("بكالوريوس", "Bachelor", "بیچلر", "स्नातक", "স্নাতক", "Licence"),
    "master": ("ماجستير", "Master", "ماسٹرز", "स्नातकोत्तर", "স্নাতকোত্তর", "Master"),
    "phd": ("دكتوراه", "PhD", "ڈاکٹریٹ", "पीएच.डी.", "পিএইচডি", "Doctorat"),
    "full_time": ("دوام كامل", "Full-time", "فل ٹائم", "पूर्णकालिक", "পূর্ণকালীন", "Temps plein"),
    "part_time": ("دوام جزئي", "Part-time", "پارٹ ٹائم", "अंशकालिक", "খণ্ডকালীন", "Temps partiel"),
    "internship": ("تدريب", "Internship", "ٹریننگ", "इंटर्नशिप", "ইন্টার্নশিপ", "Stage"),
    "freelance": ("عمل حر / فريلانس", "Freelance", "فری لانس", "फ्रीलांस", "ফ্রিল্যান্স", "Freelance"),
    "remote": ("عن بُعد", "Remote", "ریموٹ", "रिमोट", "রিমোট", "À distance"),
    "seasonal": ("موسمي", "Seasonal", "موسمی", "मौसमी", "মৌসুমি", "Saisonnier"),
    "volunteer": ("تطوع", "Volunteer", "رضاکار", "स्वयंसेवक", "স্বেচ্ছাসেবী", "Bénévolat"),
    "arabic": ("عربي", "Arabic", "عربی", "अरबी", "আরবি", "Arabe"),
    "english": ("إنجليزي", "English", "انگریزی", "अंग्रेज़ी", "ইংরেজি", "Anglais"),
    "urdu": ("أردو", "Urdu", "اردو", "उर्दू", "উর্দু", "Ourdou"),
    "hindi": ("هندي", "Hindi", "ہندی", "हिंदी", "হিন্দি", "Hindi"),
    "bengali": ("بنغالي", "Bengali", "بنگالی", "बंगाली", "বাংলা", "Bengali"),
    "french": ("فرنسي", "French", "فرانسیسی", "फ़्रांसीसी", "ফরাসি", "Français"),
    "any": ("لا يهم", "Any", "کوئی فرق نہیں", "कोई भी", "যেকোনো", "Indifférent"),
    "male": ("ذكر", "Male", "مرد", "पुरुष", "পুরুষ", "Homme"),
    "female": ("أنثى", "Female", "خاتون", "महिला", "নারী", "Femme"),
    "pair": ("زوج", "Pair", "جوڑا", "जोड़ी", "জোড়া", "Paire"),
    "housing": ("سكن", "Housing", "رہائش", "आवास", "আবাসন", "Logement"),
    "transport": ("مواصلات", "Transport", "نقل و حمل", "परिवहन", "পরিবহন", "Transport"),
    "meals": ("وجبات", "Meals", "کھانا", "भोजन", "খাবার", "Repas"),
    "tickets": ("تذاكر سفر", "Flight Tickets", "ٹکٹ", "टिकट", "টিকিট", "Billets"),
    "hybrid_work": ("هجين", "Hybrid", "ہائبرڈ", "हाइब्रिड", "হাইব্রিড", "Hybride"),
    "provided": ("تأشيرة متوفرة", "Visa Provided", "ویزا فراہم کیا جائے گا", "वीज़ा प्रदान किया जाएगा", "ভিসা প্রদান করা হবে", "Visa fourni"),
    "transfer": ("نقل كفالة", "Sponsorship Transfer", "کفالت منتقلی", "कफ़ाला ट्रांसफ़र", "কাফালা হস্তান্তর", "Transfert de parrainage"),
    "not_required": ("لا تتطلب", "Not Required", "درکار نہیں", "आवश्यक नहीं", "প্রয়োজন নেই", "Non requis"),
    "morning": ("دوام صباحي", "Morning Shift", "صبح کی شفٹ", "सुबह की शिफ्ट", "সকালের শিফট", "Matin"),
    "evening": ("دوام مسائي", "Evening Shift", "شام کی شفٹ", "शाम की शिफ्ट", "সন্ধ্যার শিফট", "Soir"),
    "two_shifts": ("دوامين", "Two Shifts", "دو شفٹ", "दो शिफ्ट", "দুই শিফট", "Deux équipes"),
    "weekend": ("نهاية الأسبوع", "Weekend", "ہفتہ وار چھٹی", "सप्ताहांत", "সাপ্তাহিক ছুটি", "Week-end"),
    "flexible": ("مرن / متغير", "Flexible", "لچکدار", "लचीला", "নমনীয়", "Flexible"),
    "entry": ("مبتدئ", "Entry Level", "ابتدائی", "शुरुआती स्तर", "প্রবেশ স্তর", "Débutant"),
    "junior": ("مهنية مبكرة", "Junior", "جونیئر", "जूनियर", "জুনিয়র", "Junior"),
    "mid": ("متوسط", "Mid-level", "درمیانہ", "मध्य स्तर", "মধ্যম", "Intermédiaire"),
    "senior": ("متقدم", "Senior", "سینئر", "वरिष्ठ", "সিনিয়র", "Senior"),
    "lead": ("قيادي", "Lead", "لیڈ", "लीड", "লিড", "Lead"),
    "manager": ("مدير", "Manager", "مینیجر", "प्रबंधक", "ব্যবস্থাপক", "Manager"),
    "director": ("تنفيذي", "Director / VP", "ایگزیکٹو", "निदेशक", "পরিচালক", "Directeur"),
    "expert": ("خبير", "Expert", "ماہر", "विशेषज्ञ", "বিশেষজ্ঞ", "Expert"),
    # jobs rebuild (Phase 4 slice 4J-1): sectors/fields vocabulary
    "sales": ("مبيعات", "Sales", "سیلز", "बिक्री", "বিক্রয়", "Ventes"),
    "marketing": ("تسويق", "Marketing", "مارکیٹنگ", "मार्केटिंग", "মার্কেটিং", "Marketing"),
    "temporary": ("مؤقت", "Temporary", "عارضی", "अस्थायी", "অস্থায়ী", "Temporaire"),
    "on_site": ("في مقر العمل", "On-site", "مقام پر", "कार्यस्थल पर", "কর্মস্থলে", "Sur site"),
    "field_based": ("ميداني", "Field-based", "میدانی", "क्षेत्र आधारित", "মাঠভিত্তিক", "Terrain"),
    "disclosed": ("راتب معلن", "Salary Disclosed", "تنخواہ ظاہر", "वेतन घोषित", "বেতন ঘোষিত", "Salaire affiché"),
    "after_interview": ("يُحدد بعد المقابلة", "Set After Interview", "انٹرویو کے بعد", "साक्षात्कार के बाद", "সাক্ষাৎকারের পর", "Après entretien"),
    "company": ("شركة", "Company", "کمپنی", "कंपनी", "কোম্পানি", "Entreprise"),
    "recruitment_agency": ("مكتب توظيف", "Recruitment Agency", "بھرتی ایجنسی", "भर्ती एजेंसी", "নিয়োগ সংস্থা", "Agence de recrutement"),
    "government": ("جهة حكومية", "Government", "سرکاری ادارہ", "सरकारी संस्था", "সরকারি প্রতিষ্ঠান", "Secteur public"),
    "startup": ("شركة ناشئة", "Startup", "اسٹارٹ اپ", "स्टार्टअप", "স্টার্টআপ", "Startup"),
    "includes_allowances": ("شامل البدلات", "Includes Allowances", "الاؤنسز شامل", "भत्ते शामिल", "ভাতাসহ", "Allocations incluses"),
    "basic_only": ("راتب أساسي فقط", "Basic Salary Only", "صرف بنیادی تنخواہ", "केवल मूल वेतन", "শুধু মূল বেতন", "Salaire de base uniquement"),
    "plus_commission": ("راتب + عمولة", "Salary + Commission", "تنخواہ + کمیشن", "वेतन + कमीशन", "বেতন + কমিশন", "Salaire + commission"),
    "commission_only": ("عمولة فقط", "Commission Only", "صرف کمیشن", "केवल कमीशन", "শুধু কমিশন", "Commission uniquement"),
    "includes_housing": ("شامل السكن", "Includes Housing", "رہائش شامل", "आवास शामिल", "আবাসনসহ", "Logement inclus"),
    "includes_transport": ("شامل المواصلات", "Includes Transport", "نقل شامل", "परिवहन शामिल", "পরিবহনসহ", "Transport inclus"),
    "commission": ("عمولة", "Commission", "کمیشن", "कमीशन", "কমিশন", "Commission"),
    "bonuses": ("مكافآت", "Bonuses", "بونس", "बोनस", "বোনাস", "Primes"),
    "social_insurance": ("تأمينات اجتماعية", "Social Insurance", "سماجی بیمہ", "सामाजिक बीमा", "সামাজিক বিমা", "Assurance sociale"),
    "training": ("تدريب وتطوير", "Training & Development", "تربیت", "प्रशिक्षण", "প্রশিক্ষণ", "Formation"),
    "overtime": ("بدل عمل إضافي", "Overtime Pay", "اوور ٹائم", "ओवरटाइम वेतन", "ওভারটাইম বেতন", "Heures supplémentaires"),
    "immediate": ("فورًا", "Immediately", "فوری طور پر", "तुरंत", "অবিলম্বে", "Immédiatement"),
    "one_week": ("أسبوع", "One Week", "ایک ہفتہ", "एक सप्ताह", "এক সপ্তাহ", "Une semaine"),
    "two_weeks": ("أسبوعان", "Two Weeks", "دو ہفتے", "दो सप्ताह", "দুই সপ্তাহ", "Deux semaines"),
    "one_month": ("شهر", "One Month", "ایک ماہ", "एक महीना", "এক মাস", "Un mois"),
    "two_months": ("شهران", "Two Months", "دو ماہ", "दो महीने", "দুই মাস", "Deux mois"),
    "three_months": ("ثلاثة أشهر", "Three Months", "تین ماہ", "तीन महीने", "তিন মাস", "Trois mois"),
    "transferable": ("إقامة قابلة للنقل", "Transferable Iqama", "قابل منتقلی اقامہ", "हस्तांतरणीय इक़ामा", "হস্তান্তরযোগ্য ইকামা", "Iqama transférable"),
    "not_transferable": ("إقامة غير قابلة للنقل", "Non-transferable Iqama", "غیر قابل منتقلی اقامہ", "अहस्तांतरणीय इक़ामा", "অহস্তান্তরযোগ্য ইকামা", "Iqama non transférable"),
    "new_visa": ("تأشيرة / إقامة جديدة", "New Visa / Iqama", "نیا ویزا / اقامہ", "नया वीज़ा / इक़ामा", "নতুন ভিসা / ইকামা", "Nouveau visa / iqama"),
    "night_shift": ("دوام ليلي", "Night Shift", "رات کی شفٹ", "रात्रि शिफ्ट", "রাতের শিফট", "Nuit"),
    "rotating_shifts": ("مناوبات متناوبة", "Rotating Shifts", "گردشی شفٹیں", "घूर्णन शिफ्ट", "ঘূর্ণায়মান শিফট", "Équipes tournantes"),
    "basic": ("أساسي", "Basic", "بنیادی", "मूल", "মৌলিক", "De base"),
    "fluent": ("بطلاقة", "Fluent", "روانی سے", "धाराप्रवाह", "সাবলীল", "Courant"),
    "native": ("لغة أم", "Native", "مادری زبان", "मातृभाषा", "মাতৃভাষা", "Langue maternelle"),
    "driving_license": ("رخصة قيادة", "Driving License", "ڈرائیونگ لائسنس", "ड्राइविंग लाइसेंस", "ড্রাইভিং লাইসেন্স", "Permis de conduire"),
    "heavy_vehicle_license": ("رخصة نقل ثقيل", "Heavy Vehicle License", "بھاری گاڑی لائسنس", "भारी वाहन लाइसेंस", "ভারী যান লাইসেন্স", "Permis poids lourd"),
    "motorcycle_license": ("رخصة دراجة نارية", "Motorcycle License", "موٹر سائیکل لائسنس", "मोटरसाइकिल लाइसेंस", "মোটরসাইকেল লাইসেন্স", "Permis moto"),
    "health_practitioner_license": ("ترخيص ممارس صحي", "Health Practitioner License", "صحت پیشہ ور لائسنس", "स्वास्थ्य चिकित्सक लाइसेंस", "স্বাস্থ্য পেশাদার লাইসেন্স", "Licence de santé"),
    "lawyer_license": ("ترخيص محاماة", "Lawyer License", "وکیل لائسنس", "वकील लाइसेंस", "আইনজীবী লাইসেন্স", "Licence d'avocat"),
    "teacher_license": ("رخصة / إجازة تدريس", "Teaching License", "تدریسی لائسنس", "शिक्षण लाइसेंस", "শিক্ষকতা লাইসেন্স", "Licence d'enseignement"),
    "forklift_license": ("رخصة رافعة شوكية", "Forklift License", "فورک لفٹ لائسنس", "फोर्कलिफ्ट लाइसेंस", "ফর্কলিফট লাইসেন্স", "Permis chariot élévateur"),
    "welding_certificate": ("شهادة لحام", "Welding Certificate", "ویلڈنگ سرٹیفکیٹ", "वेल्डिंग प्रमाणपत्र", "ওয়েল্ডিং সার্টিফিকেট", "Certificat de soudure"),
    "food_safety_certificate": ("شهادة سلامة غذاء", "Food Safety Certificate", "خوراک حفاظت سرٹیفکیٹ", "खाद्य सुरक्षा प्रमाणपत्र", "খাদ্য নিরাপত্তা সার্টিফিকেট", "Certificat sécurité alimentaire"),
    "security_license": ("ترخيص أمني", "Security License", "سیکیورٹی لائسنس", "सुरक्षा लाइसेंस", "নিরাপত্তা লাইসেন্স", "Licence de sécurité"),
    # skills catalog vocabulary (multi-select tags)
    "communication": ("تواصل", "Communication", "مواصلات", "संचार", "যোগাযোগ", "Communication"),
    "teamwork": ("عمل جماعي", "Teamwork", "ٹیم ورک", "टीम वर्क", "দলগত কাজ", "Travail d'équipe"),
    "leadership": ("قيادة", "Leadership", "قیادت", "नेतृत्व", "নেতৃত্ব", "Leadership"),
    "negotiation": ("تفاوض", "Negotiation", "مذاکرات", "बातचीत", "আলোচনা", "Négociation"),
    "excel": ("إكسل", "Excel", "ایکسل", "एक्सेल", "এক্সেল", "Excel"),
    "word_processing": ("وورد", "Word", "ورڈ", "वर्ड", "ওয়ার্ড", "Word"),
    "powerpoint": ("بوربوينت", "PowerPoint", "پاورپوائنٹ", "पावरपॉइंट", "পাওয়ারপয়েন্ট", "PowerPoint"),
    "computer_skills": ("حاسب آلي", "Computer Skills", "کمپیوٹر مہارت", "कंप्यूटर कौशल", "কম্পিউটার দক্ষতা", "Informatique"),
    "typing": ("كتابة سريعة", "Fast Typing", "تیز ٹائپنگ", "तेज़ टाइपिंग", "দ্রুত টাইপিং", "Saisie rapide"),
    "data_entry": ("إدخال بيانات", "Data Entry", "ڈیٹا انٹری", "डेटा एंट्री", "ডেটা এন্ট্রি", "Saisie de données"),
    "accounting": ("محاسبة", "Accounting", "اکاؤنٹنگ", "लेखांकन", "হিসাবরক্ষণ", "Comptabilité"),
    "bookkeeping": ("مسك دفاتر", "Bookkeeping", "کھاتہ داری", "बहीखाता", "বুককিপিং", "Tenue de livres"),
    "financial_analysis": ("تحليل مالي", "Financial Analysis", "مالی تجزیہ", "वित्तीय विश्लेषण", "আর্থিক বিশ্লেষণ", "Analyse financière"),
    "social_media": ("سوشيال ميديا", "Social Media", "سوشل میڈیا", "सोशल मीडिया", "সোশ্যাল মিডিয়া", "Réseaux sociaux"),
    "seo": ("تحسين محركات البحث SEO", "SEO", "SEO", "SEO", "SEO", "SEO"),
    "graphic_design": ("تصميم جرافيك", "Graphic Design", "گرافک ڈیزائن", "ग्राफ़िक डिज़ाइन", "গ্রাফিক ডিজাইন", "Design graphique"),
    "video_editing": ("مونتاج فيديو", "Video Editing", "ویڈیو ایڈیٹنگ", "वीडियो संपादन", "ভিডিও সম্পাদনা", "Montage vidéo"),
    "photography": ("تصوير", "Photography", "فوٹوگرافی", "फोटोग्राफी", "ফটোগ্রাফি", "Photographie"),
    "programming": ("برمجة", "Programming", "پروگرامنگ", "प्रोग्रामिंग", "প্রোগ্রামিং", "Programmation"),
    "web_development": ("تطوير ويب", "Web Development", "ویب ڈویلپمنٹ", "वेब विकास", "ওয়েব ডেভেলপমেন্ট", "Développement web"),
    "mobile_development": ("تطوير تطبيقات", "Mobile Development", "موبائل ڈویلپمنٹ", "मोबाइल विकास", "মোবাইল ডেভেলপমেন্ট", "Développement mobile"),
    "networking": ("شبكات", "Networking", "نیٹ ورکنگ", "नेटवर्किंग", "নেটওয়ার্কিং", "Réseaux"),
    "it_support": ("دعم فني", "IT Support", "آئی ٹی سپورٹ", "आईटी समर्थन", "আইটি সহায়তা", "Support informatique"),
    "teaching": ("تدريس", "Teaching", "تدریس", "शिक्षण", "শিক্ষকতা", "Enseignement"),
    "nursing": ("تمريض", "Nursing", "نرسنگ", "नर्सिंग", "নার্সিং", "Soins infirmiers"),
    "pharmacy_skill": ("صيدلة", "Pharmacy", "فارمیسی", "फार्मेसी", "ফার্মেসি", "Pharmacie"),
    "medical_coding": ("ترميز طبي", "Medical Coding", "طبی کوڈنگ", "चिकित्सा कोडिंग", "মেডিকেল কোডিং", "Codage médical"),
    "cooking": ("طبخ", "Cooking", "کھانا پکانا", "खाना बनाना", "রান্না", "Cuisine"),
    "barista": ("باريستا", "Barista", "باریسٹا", "बारिस्टा", "বারিস্তা", "Barista"),
    "cashier": ("كاشير", "Cashier", "کیشئر", "कैशियर", "ক্যাশিয়ার", "Caissier"),
    "driving": ("قيادة", "Driving", "ڈرائیونگ", "ड्राइविंग", "ড্রাইভিং", "Conduite"),
    "delivery_skill": ("توصيل", "Delivery", "ڈیلیوری", "डिलीवरी", "ডেলিভারি", "Livraison"),
    "forklift_operation": ("تشغيل رافعة شوكية", "Forklift Operation", "فورک لفٹ چلانا", "फोर्कलिफ्ट संचालन", "ফর্কলিফট পরিচালনা", "Conduite de chariot"),
    "warehouse_management": ("إدارة مخازن", "Warehouse Management", "گودام انتظام", "गोदाम प्रबंधन", "গুদাম ব্যবস্থাপনা", "Gestion d'entrepôt"),
    "inventory": ("جرد ومخزون", "Inventory", "انوینٹری", "इन्वेंट्री", "মজুদ", "Inventaire"),
    "electrical_maintenance": ("صيانة كهرباء", "Electrical Maintenance", "بجلی دیکھ بھال", "विद्युत रखरखाव", "বৈদ্যুতিক রক্ষণাবেক্ষণ", "Maintenance électrique"),
    "plumbing_skill": ("سباكة", "Plumbing", "پلمبنگ", "प्लंबिंग", "প্লাম্বিং", "Plomberie"),
    "carpentry_skill": ("نجارة", "Carpentry", "بڑھئی", "बढ़ईगीरी", "কাঠমিস্ত্রি", "Menuiserie"),
    "welding": ("لحام", "Welding", "ویلڈنگ", "वेल्डिंग", "ওয়েল্ডিং", "Soudure"),
    "painting_skill": ("دهانات", "Painting", "رنگ سازی", "पेंटिंग", "রং করা", "Peinture"),
    "ac_maintenance": ("صيانة تكييف", "AC Maintenance", "اے سی دیکھ بھال", "एसी रखरखाव", "এসি রক্ষণাবেক্ষণ", "Maintenance climatisation"),
    "auto_mechanics": ("ميكانيكا سيارات", "Auto Mechanics", "آٹو میکینکس", "ऑटो मैकेनिक्स", "অটো মেকানিক্স", "Mécanique auto"),
    "tailoring_skill": ("خياطة", "Tailoring", "سلائی", "सिलाई", "সেলাই", "Couture"),
    "hairdressing": ("حلاقة وتصفيف شعر", "Hairdressing", "حجامت", "केश सज्जा", "চুল কাটা", "Coiffure"),
    "makeup": ("مكياج", "Makeup", "میک اپ", "मेकअप", "মেকআপ", "Maquillage"),
    "cleaning_skill": ("تنظيف", "Cleaning", "صفائی", "सफाई", "পরিষ্কার", "Nettoyage"),
    "childcare": ("رعاية أطفال", "Childcare", "بچوں کی دیکھ بھال", "बाल देखभाल", "শিশু যত্ন", "Garde d'enfants"),
    "elderly_care": ("رعاية مسنين", "Elderly Care", "بزرگوں کی دیکھ بھال", "बुजुर्ग देखभाल", "বৃদ্ধ যত্ন", "Soins aux aînés"),
    "legal_drafting": ("صياغة قانونية", "Legal Drafting", "قانونی مسودہ", "कानूनी प्रारूपण", "আইনি খসড়া", "Rédaction juridique"),
    "realestate_sales": ("مبيعات عقارية", "Real Estate Sales", "رئیل اسٹیٹ سیلز", "रियल एस्टेट बिक्री", "রিয়েল এস্টেট বিক্রয়", "Vente immobilière"),
    "project_management": ("إدارة مشاريع", "Project Management", "پراجیکٹ مینجمنٹ", "परियोजना प्रबंधन", "প্রকল্প ব্যবস্থাপনা", "Gestion de projet"),
    "quality_control": ("مراقبة جودة", "Quality Control", "کوالٹی کنٹرول", "गुणवत्ता नियंत्रण", "মান নিয়ন্ত্রণ", "Contrôle qualité"),
    "machine_operation": ("تشغيل ماكينات", "Machine Operation", "مشین چلانا", "मशीन संचालन", "মেশিন পরিচালনা", "Conduite de machines"),
    # services
    "hourly": ("بالساعة", "Per Hour", "فی گھنٹہ", "प्रति घंटा", "প্রতি ঘণ্টা", "À l'heure"),
    "per_visit": ("بالزيارة", "Per Visit", "فی وزٹ", "प्रति दौरा", "প্রতি পরিদর্শন", "Par visite"),
    "per_task": ("بالقطعة / المهمة", "Per Task", "فی کام", "प्रति कार्य", "প্রতি কাজ", "Par tâche"),
    "per_m2": ("بالمتر المربع", "Per m²", "فی مربع میٹر", "प्रति वर्ग मीटर", "প্রতি বর্গ মিটার", "Par m²"),
    "subscription": ("اشتراك", "Subscription", "سبسکرپشن", "सब्सक्रिप्शन", "সাবস্ক্রিপশন", "Abonnement"),
    "beginner": ("مبتدئ", "Beginner", "ابتدائی", "शुरुआती", "শিক্ষানবিশ", "Débutant"),
    "1_3": ("1-3 سنوات", "1-3 years", "1-3 سال", "1-3 साल", "1-3 বছর", "1-3 ans"),
    "4_7": ("4-7 سنوات", "4-7 years", "4-7 سال", "4-7 साल", "4-7 বছর", "4-7 ans"),
    "8_plus": ("8+ سنوات", "8+ years", "8+ سال", "8+ साल", "8+ বছর", "8+ ans"),
    "once": ("مرة واحدة", "One-time", "ایک بار", "एक बार", "একবার", "Une fois"),
    "on_demand": ("حسب الطلب", "On Demand", "آن ڈیمانڈ", "मांग पर", "চাহিদা অনুযায়ী", "À la demande"),
    "biweekly": ("كل أسبوعين", "Every Two Weeks", "ہر دو ہفتے", "हर दो सप्ताह", "প্রতি দুই সপ্তাহ", "Toutes les 2 semaines"),
    "now": ("الآن", "Now", "ابھی", "अभी", "এখন", "Maintenant"),
    "scheduled": ("تحديد وقت لاحق", "Schedule Later", "بعد میں مقرر", "बाद में तय", "পরে নির্ধারণ", "Planifier"),
    "small_bike": ("دباب صغير", "Small Bike", "چھوٹی بائیک", "छोटी बाइक", "ছোট বাইক", "Petite moto"),
    "sedan_car": ("سيارة سيدان", "Sedan Car", "سیڈان کار", "सेडान कार", "সেডান গাড়ি", "Berline"),
    "suv_car": ("سيارة SUV", "SUV", "SUV", "SUV", "SUV", "SUV"),
    "lorry": ("ونيت / لوري", "Lorry", "لاری", "लॉरी", "লরি", "Camionnette"),
    "big_truck": ("شاحنة كبيرة", "Large Truck", "بڑا ٹرک", "बड़ा ट्रक", "বড় ট্রাক", "Gros camion"),
    "refrigerated_truck": ("شاحنة مبردة", "Refrigerated Truck", "ریفریجریٹڈ ٹرک", "रेफ्रिजरेटेड ट्रक", "রেফ্রিজারেটেড ট্রাক", "Camion frigorifique"),
    "light_load": ("خفيف (أقل من 50 كجم)", "Light (under 50kg)", "ہلکا (50 کلو سے کم)", "हल्का (50kg से कम)", "হালকা (50kg-এর কম)", "Léger (moins de 50 kg)"),
    "medium_load": ("متوسط (50-200 كجم)", "Medium (50-200kg)", "درمیانہ (50-200 کلو)", "मध्यम (50-200kg)", "মাঝারি (50-200kg)", "Moyen (50-200 kg)"),
    "heavy_load": ("ثقيل (200-1000 كجم)", "Heavy (200-1000kg)", "بھاری (200-1000 کلو)", "भारी (200-1000kg)", "ভারী (200-1000kg)", "Lourd (200-1000 kg)"),
    "very_heavy_load": ("ثقيل جداً (+1000 كجم)", "Very Heavy (1000kg+)", "بہت بھاری (+1000 کلو)", "बहुत भारी (1000kg+)", "খুব ভারী (1000kg+)", "Très lourd (1000 kg+)"),
    "documents": ("وثائق / مستندات", "Documents", "دستاویزات", "दस्तावेज़", "নথি", "Documents"),
    "small_parcels": ("طرود صغيرة", "Small Parcels", "چھوٹے پارسل", "छोटे पार्सल", "ছোট পার্সেল", "Petits colis"),
    "furniture_pkg": ("أثاث", "Furniture", "فرنیچر", "फर्नीचर", "আসবাব", "Mobilier"),
    "large_appliances": ("أجهزة كبيرة", "Large Appliances", "بڑے آلات", "बड़े उपकरण", "বড় যন্ত্র", "Gros électroménager"),
    "commercial_goods": ("بضائع تجارية", "Commercial Goods", "تجارتی سامان", "वाणिज्यिक सामान", "বাণিজ্যিক পণ্য", "Marchandises"),
    "half_day": ("نصف يوم (4 ساعات)", "Half Day (4h)", "آدھا دن (4 گھنٹے)", "आधा दिन (4 घंटे)", "অর্ধদিন (4 ঘণ্টা)", "Demi-journée (4 h)"),
    "full_day": ("يوم كامل (8 ساعات)", "Full Day (8h)", "پورا دن (8 گھنٹے)", "पूरा दिन (8 घंटे)", "পূর্ণদিন (8 ঘণ্টা)", "Journée complète (8 h)"),
    "multi_day": ("أكثر من يوم", "More Than a Day", "ایک دن سے زیادہ", "एक दिन से अधिक", "একদিনের বেশি", "Plus d'un jour"),
    "one_hour": ("ساعة", "One Hour", "ایک گھنٹہ", "एक घंटा", "এক ঘণ্টা", "Une heure"),
    "two_hours": ("ساعتان", "Two Hours", "دو گھنٹے", "दो घंटे", "দুই ঘণ্টা", "Deux heures"),
    "materials_by_provider": ("مواد التنظيف من المزود", "Materials by Provider", "مواد فراہم کنندہ سے", "सामग्री प्रदाता से", "উপকরণ সরবরাহকারীর", "Produits fournis"),
    "materials_by_client": ("العميل يوفّر المواد", "Materials by Client", "مواد گاہک سے", "सामग्री ग्राहक से", "উপকরণ গ্রাহকের", "Produits du client"),
    "website": ("موقع ويب", "Website", "ویب سائٹ", "वेबसाइट", "ওয়েবসাইট", "Site web"),
    "mobile_app": ("تطبيق جوال", "Mobile App", "موبائل ایپ", "मोबाइल ऐप", "মোবাইল অ্যাপ", "Application mobile"),
    "branding": ("تصميم هوية / لوقو", "Branding / Logo", "برانڈنگ", "ब्रांडिंग", "ব্র্যান্ডিং", "Identité / Logo"),
    "ui_ux": ("تصميم UI/UX", "UI/UX Design", "UI/UX ڈیزائن", "UI/UX डिज़ाइन", "UI/UX ডিজাইন", "Design UI/UX"),
    "motion_graphics": ("موشن جرافيك", "Motion Graphics", "موشن گرافکس", "मोशन ग्राफिक्स", "মোশন গ্রাফিক্স", "Motion design"),
    "digital_marketing": ("تسويق رقمي", "Digital Marketing", "ڈیجیٹل مارکیٹنگ", "डिजिटल मार्केटिंग", "ডিজিটাল মার্কেটিং", "Marketing digital"),
    "feasibility": ("دراسة جدوى", "Feasibility Study", "فزیبلٹی اسٹڈی", "व्यवहार्यता अध्ययन", "সম্ভাব্যতা সমীক্ষা", "Étude de faisabilité"),
    "business_consulting": ("استشارات أعمال", "Business Consulting", "کاروباری مشاورت", "व्यापार परामर्श", "ব্যবসায়িক পরামর্শ", "Conseil d'affaires"),
    "translation": ("ترجمة محتوى", "Translation", "ترجمہ", "अनुवाद", "অনুবাদ", "Traduction"),
    "content_writing": ("كتابة محتوى", "Content Writing", "مواد تحریر", "सामग्री लेखन", "কন্টেন্ট লেখা", "Rédaction"),
    "math": ("رياضيات", "Mathematics", "ریاضی", "गणित", "গণিত", "Mathématiques"),
    "science": ("علوم / فيزياء / كيمياء", "Science / Physics / Chemistry", "سائنس", "विज्ञान", "বিজ্ঞান", "Sciences"),
    "biology": ("أحياء", "Biology", "حیاتیات", "जीवविज्ञान", "জীববিজ্ঞান", "Biologie"),
    "computer_programming": ("حاسب آلي / برمجة", "Computer / Programming", "کمپیوٹر / پروگرامنگ", "कंप्यूटर / प्रोग्रामिंग", "কম্পিউটার / প্রোগ্রামিং", "Informatique"),
    "design_subject": ("تصميم", "Design", "ڈیزائن", "डिज़ाइन", "ডিজাইন", "Design"),
    "music": ("موسيقى", "Music", "موسیقی", "संगीत", "সঙ্গীত", "Musique"),
    "quran": ("تحفيظ قرآن", "Quran Memorization", "حفظ قرآن", "कुरान हिफ़्ज़", "কুরআন হিফজ", "Mémorisation du Coran"),
    "primary_foundation": ("تأسيس ابتدائي", "Primary Foundation", "ابتدائی بنیاد", "प्राथमिक आधार", "প্রাথমিক ভিত্তি", "Fondation primaire"),
    "foreign_languages": ("لغات أجنبية", "Foreign Languages", "غیر ملکی زبانیں", "विदेशी भाषाएँ", "বিদেশি ভাষা", "Langues étrangères"),
    "kindergarten": ("تأسيس / روضة", "Kindergarten", "کنڈرگارٹن", "किंडरगार्टन", "কিন্ডারগার্টেন", "Maternelle"),
    "primary": ("ابتدائي", "Primary", "پرائمری", "प्राथमिक", "প্রাথমিক", "Primaire"),
    "intermediate": ("متوسط", "Intermediate", "درمیانہ", "माध्यमिक", "মাধ্যমিক", "Collège"),
    "secondary": ("ثانوي", "Secondary", "ثانوی", "उच्च माध्यमिक", "উচ্চ মাধ্যমিক", "Lycée"),
    "university": ("جامعي", "University", "یونیورسٹی", "विश्वविद्यालय", "বিশ্ববিদ্যালয়", "Université"),
    "prep_skills": ("تحضيري / مهارات", "Prep / Skills", "تیاری / مہارتیں", "तैयारी / कौशल", "প্রস্তুতি / দক্ষতা", "Préparation / Compétences"),
    "adults": ("كبار", "Adults", "بالغ", "वयस्क", "প্রাপ্তবয়স্ক", "Adultes"),
    "online": ("أونلاين", "Online", "آن لائن", "ऑनलाइन", "অনলাইন", "En ligne"),
    "at_student_home": ("حضوري في منزل الطالب", "At Student's Home", "طالب علم کے گھر", "छात्र के घर", "শিক্ষার্থীর বাড়িতে", "Chez l'élève"),
    "at_teacher_place": ("حضوري في مكان المعلم", "At Teacher's Place", "استاد کے پاس", "शिक्षक के यहाँ", "শিক্ষকের কাছে", "Chez l'enseignant"),
    "hybrid_mode": ("هجين", "Hybrid", "ہائبرڈ", "हाइब्रिड", "হাইব্রিড", "Hybride"),
    "recorded": ("مسجل", "Recorded", "ریکارڈ شدہ", "रिकॉर्डेड", "রেকর্ড করা", "Enregistré"),
    "live": ("مباشر", "Live", "لائیو", "लाइव", "লাইভ", "En direct"),
    "in_person": ("حضوري", "In Person", "حضوری", "उपस्थिति", "সশরীরে", "Présentiel"),
    "advanced": ("متقدم", "Advanced", "اعلیٰ", "उन्नत", "উন্নত", "Avancé"),
    # furniture / materials / sizes
    "natural_wood": ("خشب طبيعي", "Natural Wood", "قدرتی لکڑی", "प्राकृतिक लकड़ी", "প্রাকৃতিক কাঠ", "Bois naturel"),
    "mdf": ("خشب MDF", "MDF", "MDF", "MDF", "MDF", "MDF"),
    "metal": ("معدن", "Metal", "دھات", "धातु", "ধাতু", "Métal"),
    "fabric": ("قماش", "Fabric", "کپڑا", "कपड़ा", "কাপড়", "Tissu"),
    "genuine_leather": ("جلد طبيعي", "Genuine Leather", "اصلی چمڑا", "असली चमड़ा", "খাঁটি চামড়া", "Cuir véritable"),
    "faux_leather": ("جلد صناعي", "Faux Leather", "مصنوعی چمڑا", "कृत्रिम चमड़ा", "কৃত্রিম চামড়া", "Similicuir"),
    "plastic": ("بلاستيك", "Plastic", "پلاسٹک", "प्लास्टिक", "প্লাস্টিক", "Plastique"),
    "glass": ("زجاج", "Glass", "شیشہ", "कांच", "কাচ", "Verre"),
    "rattan": ("روطان", "Rattan", "رتن", "रतन", "বেত", "Rotin"),
    "marble": ("رخام", "Marble", "سنگ مرمر", "संगमरमर", "মার্বেল", "Marbre"),
    "unused": ("جديد - لم يستخدم", "Unused", "غیر استعمال شدہ", "अप्रयुक्त", "অব্যবহৃত", "Jamais utilisé"),
    "lt_6m": ("أقل من 6 أشهر", "Under 6 Months", "6 ماہ سے کم", "6 महीने से कम", "6 মাসের কম", "Moins de 6 mois"),
    "6m_1y": ("6 شهور - سنة", "6 Months - 1 Year", "6 ماہ - 1 سال", "6 महीने - 1 साल", "6 মাস - 1 বছর", "6 mois - 1 an"),
    "1_3y": ("1-3 سنوات", "1-3 Years", "1-3 سال", "1-3 साल", "1-3 বছর", "1-3 ans"),
    "3_5y": ("3-5 سنوات", "3-5 Years", "3-5 سال", "3-5 साल", "3-5 বছর", "3-5 ans"),
    "gt_5y": ("أكثر من 5 سنوات", "Over 5 Years", "5 سال سے زیادہ", "5 साल से अधिक", "5 বছরের বেশি", "Plus de 5 ans"),
    "small": ("صغير", "Small", "چھوٹا", "छोटा", "ছোট", "Petit"),
    "medium": ("متوسط", "Medium", "درمیانہ", "मध्यम", "মাঝারি", "Moyen"),
    "large": ("كبير", "Large", "بڑا", "बड़ा", "বড়", "Grand"),
    "xl": ("ضخم", "Extra Large", "بہت بڑا", "बहुत बड़ा", "অতি বড়", "Très grand"),
    "single_bed": ("مفرد", "Single", "سنگل", "सिंगल", "সিঙ্গেল", "Simple"),
    "double_bed": ("مزدوج", "Double", "ڈبل", "डबल", "ডাবল", "Double"),
    "king": ("كينج", "King", "کنگ", "किंग", "কিং", "King"),
    "queen": ("كوين", "Queen", "کوئین", "क्वीन", "কুইন", "Queen"),
    "majlis_room": ("مجلس", "Majlis", "مجلس", "मजलिस", "মজলিস", "Majlis"),
    "living_room": ("صالة", "Living Room", "رہائشی کمرہ", "बैठक", "বসার ঘর", "Salon"),
    "bedroom_room": ("غرفة نوم", "Bedroom", "بیڈ روم", "शयनकक्ष", "শয়নকক্ষ", "Chambre"),
    "kids_room": ("غرفة أطفال", "Kids Room", "بچوں کا کمرہ", "बच्चों का कमरा", "শিশুদের ঘর", "Chambre d'enfant"),
    "kitchen_room": ("مطبخ", "Kitchen", "کچن", "रसोई", "রান্নাঘর", "Cuisine"),
    "office_room": ("مكتب", "Office", "آفس", "ऑफ़िस", "অফিস", "Bureau"),
    "outdoor_area": ("خارجي / حديقة", "Outdoor / Garden", "بیرونی / باغ", "बाहरी / बगीचा", "বাইরে / বাগান", "Extérieur / Jardin"),
    "entrance": ("مدخل", "Entrance", "داخلہ", "प्रवेश", "প্রবেশদ্বার", "Entrée"),
    # livestock
    "healthy": ("سليم", "Healthy", "صحت مند", "स्वस्थ", "সুস্থ", "En bonne santé"),
    "under_treatment": ("تحت العلاج", "Under Treatment", "زیر علاج", "उपचाराधीन", "চিকিৎসাধীন", "En traitement"),
    "vaccinated_full": ("كامل التطعيمات", "Fully Vaccinated", "مکمل ویکسین", "पूरी तरह टीकाकृत", "সম্পূর্ণ টিকা", "Vacciné complètement"),
    "vaccinated_partial": ("جزئي التطعيم", "Partially Vaccinated", "جزوی ویکسین", "आंशिक टीकाकृत", "আংশিক টিকা", "Vacciné partiellement"),
    "not_vaccinated": ("غير ملقح", "Not Vaccinated", "ویکسین نہیں", "टीका नहीं", "টিকা নেই", "Non vacciné"),
    "pregnant": ("حامل / عشار", "Pregnant", "حاملہ", "गर्भवती", "গর্ভবতী", "Gestante"),
    "breeding": ("للتربية", "For Breeding", "افزائش کے لیے", "प्रजनन के लिए", "প্রজননের জন্য", "Pour élevage"),
    "slaughter": ("للذبح", "For Slaughter", "ذبح کے لیے", "वध के लिए", "জবাইয়ের জন্য", "Pour abattage"),
    "milk_production": ("للحليب / الإنتاج", "Milk Production", "دودھ کی پیداوار", "दूध उत्पादन", "দুধ উৎপাদন", "Production laitière"),
    "pet": ("للزينة / الأليف", "Pet / Ornamental", "پالتو", "पालतू", "পোষা", "Animal de compagnie"),
    "racing": ("سباق", "Racing", "دوڑ", "दौड़", "দৌড়", "Course"),
    "show": ("عرض / جمال", "Show / Beauty", "نمائش", "प्रदर्शन", "প্রদর্শনী", "Exposition"),
    "single_cage": ("قفص مفرد", "Single Cage", "انفرادی پنجرہ", "एकल पिंजरा", "একক খাঁচা", "Cage individuelle"),
    "group_cage": ("قفص جماعي", "Group Cage", "اجتماعی پنجرہ", "समूह पिंजरा", "দলগত খাঁচা", "Cage collective"),
    "breeding_cage": ("قفص تربية", "Breeding Cage", "افزائش پنجرہ", "प्रजनन पिंजरा", "প্রজনন খাঁচা", "Cage d'élevage"),
    "open_barn": ("حظيرة مفتوحة", "Open Barn", "کھلا باڑا", "खुला बाड़ा", "খোলা খামার", "Grange ouverte"),
    "closed_barn": ("حظيرة مغلقة", "Closed Barn", "بند باڑا", "बंद बाड़ा", "বন্ধ খামার", "Grange fermée"),
    "ground_barn": ("حظيرة أرضية", "Ground Barn", "زمینی باڑا", "ज़मीनी बाड़ा", "মাটির খামার", "Grange au sol"),
    "battery_cage": ("حظيرة بطاريات", "Battery Cage", "بیٹری پنجرہ", "बैटरी पिंजरा", "ব্যাটারি খাঁচা", "Cage batterie"),
    "untrained": ("غير مدرب", "Untrained", "غیر تربیت یافتہ", "अप्रशिक्षित", "অপ্রশিক্ষিত", "Non dressé"),
    "champion": ("بطل سباقات", "Race Champion", "چیمپئن", "चैंपियन", "চ্যাম্পিয়ন", "Champion"),
    "riding": ("ركوب / رياضة", "Riding / Sport", "سواری", "सवारी", "চড়া", "Équitation"),
    "trade": ("تجارة", "Trade", "تجارت", "व्यापार", "বাণিজ্য", "Commerce"),
    # personal / beauty
    "men": ("رجالي", "Men", "مردانہ", "पुरुष", "পুরুষ", "Hommes"),
    "women": ("نسائي", "Women", "خواتین", "महिला", "মহিলা", "Femmes"),
    "kids_gender": ("أطفال", "Kids", "بچے", "बच्चे", "শিশু", "Enfants"),
    "unisex": ("للجنسين", "Unisex", "یونیسکس", "यूनिसेक्स", "ইউনিসেক্স", "Unisexe"),
    "boy": ("ولد", "Boy", "لڑکا", "लड़का", "ছেলে", "Garçon"),
    "girl": ("بنت", "Girl", "لڑکی", "लड़की", "মেয়ে", "Fille"),
    "steel": ("ستيل", "Steel", "اسٹیل", "स्टील", "স্টিল", "Acier"),
    "leather_mat": ("جلد", "Leather", "چمڑا", "चमड़ा", "চামড়া", "Cuir"),
    "original_with_box": ("أصلي مع العلبة", "Original with Box", "اصل باکس کے ساتھ", "मूल बॉक्स सहित", "আসল বক্সসহ", "Original avec boîte"),
    "original": ("أصلي", "Original", "اصل", "मूल", "আসল", "Original"),
    "replica": ("تقليد", "Replica", "نقل", "प्रतिकृति", "রেপ্লিকা", "Réplique"),
    # kids age ranges
    "0_6m": ("0-6 شهور", "0-6 Months", "0-6 ماہ", "0-6 महीने", "0-6 মাস", "0-6 mois"),
    "6_12m": ("6-12 شهر", "6-12 Months", "6-12 ماہ", "6-12 महीने", "6-12 মাস", "6-12 mois"),
    "1_2y": ("1-2 سنة", "1-2 Years", "1-2 سال", "1-2 साल", "1-2 বছর", "1-2 ans"),
    "3_5y_age": ("3-5 سنوات", "3-5 Years", "3-5 سال", "3-5 साल", "3-5 বছর", "3-5 ans"),
    "6_9y": ("6-9 سنوات", "6-9 Years", "6-9 سال", "6-9 साल", "6-9 বছর", "6-9 ans"),
    "10_plus": ("10+ سنوات", "10+ Years", "10+ سال", "10+ साल", "10+ বছর", "10+ ans"),
    # games / sports / garden / books / food / business / equipment / tickets
    "ps5": ("PS5", "PS5", "PS5", "PS5", "PS5", "PS5"),
    "ps4": ("PS4", "PS4", "PS4", "PS4", "PS4", "PS4"),
    "xbox_series": ("Xbox Series X/S", "Xbox Series X/S", "Xbox Series X/S", "Xbox Series X/S", "Xbox Series X/S", "Xbox Series X/S"),
    "xbox_one": ("Xbox One", "Xbox One", "Xbox One", "Xbox One", "Xbox One", "Xbox One"),
    "switch": ("Nintendo Switch", "Nintendo Switch", "Nintendo Switch", "Nintendo Switch", "Nintendo Switch", "Nintendo Switch"),
    "pc": ("PC", "PC", "PC", "PC", "PC", "PC"),
    "mobile_platform": ("جوال", "Mobile", "موبائل", "मोबाइल", "মোবাইল", "Mobile"),
    "retro": ("كلاسيكي / ريترو", "Retro", "ریٹرو", "रेट्रो", "রেট্রো", "Rétro"),
    "asian": ("آسيوي", "Asian", "ایشیائی", "एशियाई", "এশীয়", "Asiatique"),
    "fitness_sport": ("لياقة", "Fitness", "فٹنس", "फिटनेस", "ফিটনেস", "Fitness"),
    "cycling": ("دراجات", "Cycling", "سائیکلنگ", "साइक्लिंग", "সাইক্লিং", "Cyclisme"),
    "camping": ("تخييم", "Camping", "کیمپنگ", "कैंपिंग", "ক্যাম্পিং", "Camping"),
    "hunting": ("صيد", "Hunting", "شکار", "शिकार", "শিকার", "Chasse"),
    "football": ("كرة قدم", "Football", "فٹ بال", "फुटबॉल", "ফুটবল", "Football"),
    "racket": ("مضارب", "Racket Sports", "ریکیٹ", "रैकेट", "র‍্যাকেট", "Raquette"),
    "water_sport": ("رياضات مائية", "Water Sports", "آبی کھیل", "जल खेल", "জলক্রীড়া", "Sports nautiques"),
    "plant": ("نبات", "Plant", "پودا", "पौधा", "গাছ", "Plante"),
    "seeds": ("بذور وأشتال", "Seeds & Seedlings", "بیج", "बीज", "বীজ", "Graines"),
    "soil_fertilizer": ("تربة وأسمدة", "Soil & Fertilizer", "مٹی و کھاد", "मिट्टी और खाद", "মাটি ও সার", "Terre & engrais"),
    "garden_tools_kind": ("أدوات حدائق", "Garden Tools", "باغ کے اوزار", "बगीचे के औज़ार", "বাগানের সরঞ্জাম", "Outils de jardin"),
    "irrigation_kind": ("نظام ري", "Irrigation", "آبپاشی", "सिंचाई", "সেচ", "Irrigation"),
    "outdoor_furniture_kind": ("أثاث خارجي", "Outdoor Furniture", "بیرونی فرنیچر", "बाहरी फर्नीचर", "বাইরের আসবাব", "Mobilier extérieur"),
    "academic_subject": ("دراسي", "Academic", "تعلیمی", "अकादमिक", "একাডেমিক", "Académique"),
    "religious_subject": ("ديني", "Religious", "مذہبی", "धार्मिक", "ধর্মীয়", "Religieux"),
    "novel_subject": ("روايات", "Novels", "ناولز", "उपन्यास", "উপন্যাস", "Romans"),
    "children_subject": ("أطفال", "Children", "بچے", "बच्चे", "শিশু", "Enfants"),
    "self_development": ("تطوير ذات", "Self-Development", "خود ترقی", "आत्म-विकास", "আত্মউন্নয়ন", "Développement personnel"),
    "business_subject": ("أعمال", "Business", "کاروبار", "व्यापार", "ব্যবসা", "Affaires"),
    "science_subject": ("علوم", "Science", "سائنس", "विज्ञान", "বিজ্ঞান", "Sciences"),
    "history_subject": ("تاريخ", "History", "تاریخ", "इतिहास", "ইতিহাস", "Histoire"),
    "homemade_food": ("أكلات منزلية", "Homemade Food", "گھریلو کھانا", "घर का खाना", "ঘরোয়া খাবার", "Fait maison"),
    "sweets_food": ("حلويات", "Sweets", "مٹھائیاں", "मिठाई", "মিষ্টি", "Douceurs"),
    "honey": ("عسل", "Honey", "شہد", "शहद", "মধু", "Miel"),
    "dates": ("تمور", "Dates", "کھجوریں", "खजूर", "খেজুর", "Dattes"),
    "coffee": ("قهوة", "Coffee", "کافی", "कॉफ़ी", "কফি", "Café"),
    "tea": ("شاي", "Tea", "چائے", "चाय", "চা", "Thé"),
    "groceries_food": ("بقالة", "Groceries", "کریانہ", "किराना", "মুদি", "Épicerie"),
    "catering_food": ("ضيافة ومناسبات", "Catering", "کیٹرنگ", "केटरिंग", "ক্যাটারিং", "Traiteur"),
    "shop_biz": ("محل قائم", "Operating Shop", "چلتی دکان", "चलती दुकान", "চালু দোকান", "Commerce en activité"),
    "company_biz": ("شركة", "Company", "کمپنی", "कंपनी", "কোম্পানি", "Entreprise"),
    "assets_biz": ("أصول/معدات شركة", "Company Assets", "کمپنی اثاثے", "कंपनी संपत्ति", "কোম্পানির সম্পদ", "Actifs d'entreprise"),
    "partnership": ("شراكة", "Partnership", "شراکت", "साझेदारी", "অংশীদারিত্ব", "Partenariat"),
    "franchise": ("امتياز تجاري", "Franchise", "فرنچائز", "फ्रेंचाइज़ी", "ফ্র্যাঞ্চাইজি", "Franchise"),
    "license_biz": ("ترخيص تجاري", "Commercial License", "تجارتی لائسنس", "वाणिज्यिक लाइसेंस", "বাণিজ্যিক লাইসেন্স", "Licence commerciale"),
    "full_insurance": ("تأمين شامل", "Full Insurance", "مکمل انشورنس", "पूर्ण बीमा", "সম্পূর্ণ বীমা", "Assurance complète"),
    "basic_insurance": ("تأمين أساسي", "Basic Insurance", "بنیادی انشورنس", "बुनियादी बीमा", "মৌলিক বীমা", "Assurance de base"),
    "available_now": ("متاح الآن", "Available Now", "ابھی دستیاب", "अभी उपलब्ध", "এখন উপলব্ধ", "Disponible maintenant"),
    "within_week": ("متاح خلال أسبوع", "Within a Week", "ایک ہفتے میں", "एक सप्ताह में", "এক সপ্তাহে", "Sous une semaine"),
    "partially_booked": ("محجوز جزئياً", "Partially Booked", "جزوی بک", "आंशिक बुक", "আংশিক বুক", "Partiellement réservé"),
    "workshop_location": ("داخل الورشة", "In Workshop", "ورکشاپ میں", "वर्कशॉप में", "ওয়ার্কশপে", "En atelier"),
    "worksite_location": ("في موقع العمل", "At Worksite", "کام کی جگہ", "कार्यस्थल पर", "কর্মস্থলে", "Sur chantier"),
    "storage_location": ("موقع تخزين", "Storage Site", "اسٹوریج", "भंडारण", "সংরক্ষণাগার", "Stockage"),
    "mobile_location": ("متنقل / حسب الطلب", "Mobile / On Demand", "موبائل", "मोबाइल", "ভ্রাম্যমাণ", "Mobile"),
    "concert": ("حفل موسيقي", "Concert", "کنسرٹ", "कॉन्सर्ट", "কনসার্ট", "Concert"),
    "sports_event": ("مباراة رياضية", "Sports Match", "کھیل مقابلہ", "खेल मैच", "খেলার ম্যাচ", "Match sportif"),
    "travel_ticket": ("تذكرة سفر", "Travel Ticket", "سفری ٹکٹ", "यात्रा टिकट", "ভ্রমণ টিকিট", "Billet de voyage"),
    "theater": ("مسرحية/سينما", "Theater / Cinema", "تھیٹر", "थिएटर", "থিয়েটার", "Théâtre / Cinéma"),
    "exhibition": ("معرض/مؤتمر", "Exhibition / Conference", "نمائش", "प्रदर्शनी", "প্রদর্শনী", "Exposition"),
    "electronic_transfer": ("إلكتروني", "Electronic", "الیکٹرانک", "इलेक्ट्रॉनिक", "ইলেকট্রনিক", "Électronique"),
    "paper": ("ورقي", "Paper", "کاغذی", "कागज़ी", "কাগজের", "Papier"),
    "account_transfer": ("تحويل حساب", "Account Transfer", "اکاؤنٹ منتقلی", "खाता स्थानांतरण", "অ্যাকাউন্ট হস্তান্তর", "Transfert de compte"),
    "bank_transfer": ("تحويل بنكي", "Bank Transfer", "بینک منتقلی", "बैंक ट्रांसफ़र", "ব্যাংক ট্রান্সফার", "Virement bancaire"),
    "cash_on_delivery": ("نقدي عند الاستلام", "Cash on Delivery", "ڈلیوری پر نقد", "डिलीवरी पर नकद", "ডেলিভারিতে নগদ", "Paiement à la livraison"),
    "card_payment": ("بطاقة ائتمانية", "Credit Card", "کریڈٹ کارڈ", "क्रेडिट कार्ड", "ক্রেডিট কার্ড", "Carte de crédit"),
    "cash_only": ("كاش حصراً", "Cash Only", "صرف نقد", "केवल नकद", "শুধু নগদ", "Espèces uniquement"),
    "pickup_from_seller": ("استلام من البائع", "Pickup from Seller", "بیچنے والے سے وصولی", "विक्रेता से प्राप्ति", "বিক্রেতার কাছ থেকে সংগ্রহ", "Retrait chez le vendeur"),
    "ship_city": ("شحن داخل المدينة", "Shipping in City", "شہر میں شپنگ", "शहर में शिपिंग", "শহরে শিপিং", "Livraison en ville"),
    "ship_country": ("شحن داخل الدولة", "Shipping in Country", "ملک میں شپنگ", "देश में शिपिंग", "দেশে শিপিং", "Livraison nationale"),
    "ship_international": ("شحن دولي", "International Shipping", "بین الاقوامی شپنگ", "अंतरराष्ट्रीय शिपिंग", "আন্তর্জাতিক শিপিং", "Livraison internationale"),
    "collectors": ("للهواة / للجمع", "For Collectors", "جمع کنندگان کے لیے", "संग्राहकों के लिए", "সংগ্রাহকদের জন্য", "Pour collectionneurs"),
    # competitor gap-fill 2026-12-10
    "residential": ("سكنية", "Residential", "رہائشی", "आवासीय", "আবাসিক", "Résidentiel"),
    "mixed_use": ("سكني تجاري", "Mixed Use", "مخلوط استعمال", "मिश्रित उपयोग", "মিশ্র ব্যবহার", "Usage mixte"),
    "agricultural": ("زراعية", "Agricultural", "زرعی", "कृषि", "কৃষি", "Agricole"),
    "industrial": ("صناعية", "Industrial", "صنعتی", "औद्योगिक", "শিল্প", "Industriel"),
    "red_brick": ("على الطوب", "Red Brick (Unfinished)", "نامکمل", "अधूरा निर्माण", "অসমাপ্ত", "Gros œuvre"),
    "semi_finished": ("نصف تشطيب", "Semi-Finished", "نیم مکمل", "आधा तैयार", "আধা-সমাপ্ত", "Semi-fini"),
    "full_finished": ("تشطيب كامل", "Fully Finished", "مکمل فنشنگ", "पूरी फिनिशिंग", "সম্পূর্ণ ফিনিশিং", "Finition complète"),
    "super_lux": ("سوبر لوكس", "Super Lux", "سپر لکس", "सुपर लक्स", "সুপার লাক্স", "Super Luxe"),
    "ultra_lux": ("ألترا لوكس", "Ultra Lux", "الٹرا لکس", "अल्ट्रा लक्स", "আল্ট্রা লাক্স", "Ultra Luxe"),
    "sunroof": ("فتحة سقف", "Sunroof", "سن روف", "सनरूफ", "সানরুফ", "Toit ouvrant"),
    "leather_seats": ("مقاعد جلد", "Leather Seats", "چمڑے کی سیٹیں", "लेदर सीटें", "চামড়ার আসন", "Sièges en cuir"),
    "camera_360": ("كاميرا 360", "360 Camera", "360 کیمرہ", "360 कैमरा", "360 ক্যামেরা", "Caméra 360"),
    "parking_sensors": ("حساسات ركن", "Parking Sensors", "پارکنگ سینسر", "पार्किंग सेंसर", "পার্কিং সেন্সর", "Capteurs de stationnement"),
    "cruise_control": ("مثبت سرعة", "Cruise Control", "کروز کنٹرول", "क्रूज़ कंट्रोल", "ক্রুজ কন্ট্রোল", "Régulateur de vitesse"),
    "apple_carplay": ("Apple CarPlay", "Apple CarPlay", "Apple CarPlay", "Apple CarPlay", "Apple CarPlay", "Apple CarPlay"),
    "android_auto": ("Android Auto", "Android Auto", "Android Auto", "Android Auto", "Android Auto", "Android Auto"),
    "heated_seats": ("مقاعد مدفأة", "Heated Seats", "گرم سیٹیں", "हीटेड सीटें", "হিটেড আসন", "Sièges chauffants"),
    "blind_spot": ("نقطة عمياء", "Blind Spot Monitor", "بلائنڈ اسپاٹ", "ब्लाइंड स्पॉट", "ব্লাইন্ড স্পট", "Angle mort"),
    "lane_assist": ("مساعد الحارة", "Lane Assist", "لین اسسٹ", "लेन असिस्ट", "লেন অ্যাসিস্ট", "Aide au maintien de voie"),
    "keyless_entry": ("دخول بدون مفتاح", "Keyless Entry", "کی لیس انٹری", "कीलेस एंट्री", "কিলেস এন্ট্রি", "Accès sans clé"),
    "remote_start": ("تشغيل عن بُعد", "Remote Start", "ریموٹ اسٹارٹ", "रिमोट स्टार्ट", "রিমোট স্টার্ট", "Démarrage à distance"),
    "home_charging": ("شحن منزلي", "Home Charging", "گھریلو چارجنگ", "होम चार्जिंग", "হোম চার্জিং", "Recharge à domicile"),
    "fast_charging": ("شحن سريع", "Fast Charging", "فاسٹ چارجنگ", "फास्ट चार्जिंग", "ফাস্ট চার্জিং", "Recharge rapide"),
    "type2": ("Type 2", "Type 2", "Type 2", "Type 2", "Type 2", "Type 2"),
    "ccs2": ("CCS2", "CCS2", "CCS2", "CCS2", "CCS2", "CCS2"),
    "ccs1": ("CCS1", "CCS1", "CCS1", "CCS1", "CCS1", "CCS1"),
    "gbt": ("GB/T", "GB/T", "GB/T", "GB/T", "GB/T", "GB/T"),
    "tesla_nacs": ("Tesla / NACS", "Tesla / NACS", "Tesla / NACS", "Tesla / NACS", "Tesla / NACS", "Tesla / NACS"),
    "auction": ("مزادات عقارية", "Real Estate Auctions", "رئیل اسٹیٹ نیلامی", "रियल एस्टेट नीलामी", "রিয়েল এস্টেট নিলাম", "Enchères immobilières"),
    "brokerage": ("وساطة عقارية", "Real Estate Brokerage", "رئیل اسٹیٹ بروکریج", "रियल एस्टेट ब्रोकरेज", "রিয়েল এস্টেট ব্রোকারেজ", "Courtage immobilier"),
    "property_management": ("إدارة أملاك", "Property Management", "پراپرٹی مینجمنٹ", "संपत्ति प्रबंधन", "সম্পত্তি ব্যবস্থাপনা", "Gestion immobilière"),
    "facilities_management": ("إدارة مرافق", "Facilities Management", "سہولیات مینجمنٹ", "सुविधा प्रबंधन", "সুবিধা ব্যবস্থাপনা", "Gestion des installations"),
    "ccs": ("CCS", "CCS", "CCS", "CCS", "CCS", "CCS"),
    "chademo": ("CHAdeMO", "CHAdeMO", "CHAdeMO", "CHAdeMO", "CHAdeMO", "CHAdeMO"),
    "sport_bike": ("رياضية", "Sport", "اسپورٹس", "स्पोर्ट", "স্পোর্ট", "Sportive"),
    "cruiser": ("كروزر", "Cruiser", "کروزر", "क्रूज़र", "ক্রুজার", "Custom"),
    "scooter": ("سكوتر", "Scooter", "اسکوٹر", "स्कूटर", "স্কুটার", "Scooter"),
    "offroad": ("طرق وعرة", "Off-Road", "آف روڈ", "ऑफ-रोड", "অফ-রোড", "Tout-terrain"),
    "touring": ("سياحية", "Touring", "ٹورنگ", "टूरिंग", "ট্যুরিং", "Touring"),
    "restored": ("مرممة", "Restored", "بحال شدہ", "बहाल", "পুনরুদ্ধারকৃত", "Restaurée"),
    "modified": ("معدلة", "Modified", "ترمیم شدہ", "संशोधित", "পরিবর্তিত", "Modifiée"),
    "oud_instrument": ("عود", "Oud", "عود", "ऊद", "উদ", "Oud"),
    "piano": ("بيانو", "Piano", "پیانو", "पियानو", "পিয়ানো", "Piano"),
    "guitar": ("جيتار", "Guitar", "گٹار", "गिटार", "গিটার", "Guitare"),
    "violin": ("كمان", "Violin", "وائلن", "वायलिन", "বেহালা", "Violon"),
    "drums": ("طبول وإيقاع", "Drums & Percussion", "ڈرم", "ड्रम", "ড্রাম", "Batterie & Percussions"),
    "keyboard_instrument": ("أورج وكيبورد", "Keyboard / Organ", "کی بورڈ", "कीबोर्ड", "কীবোর্ড", "Clavier / Orgue"),
    "wind_instrument": ("آلات نفخ", "Wind Instruments", "ہوا کے آلات", "वायु वाद्य", "বায়ু বাদ্যযন্ত্র", "Instruments à vent"),
    "adoption": ("تبني", "Adoption", "گود لینا", "गोद लेना", "দত্তক", "Adoption"),
    "lost_item": ("مفقود", "Lost", "گمشدہ", "खोया", "হারানো", "Perdu"),
    "found_item": ("موجود", "Found", "ملا ہوا", "मिला", "পাওয়া গেছে", "Trouvé"),
    "annual": ("سنوي", "Annual", "سالانہ", "वार्षिक", "বার্ষিক", "Annuel"),
    "driving_transport": ("قيادة ونقل", "Driving & Transport", "ڈرائیونگ و نقل و حمل", "ड्राइविंग और परिवहन", "ড্রাইভিং ও পরিবহন", "Conduite & Transport"),
    "banking": ("بنوك", "Banking", "بینکنگ", "बैंकिंग", "ব্যাংকিং", "Banque"),
    "oil_gas_energy": ("نفط وغاز وطاقة", "Oil, Gas & Energy", "تیل، گیس و توانائی", "तेल, गैस और ऊर्जा", "তেল, গ্যাস ও শক্তি", "Pétrole, Gaz & Énergie"),
    "beauty_wellness": ("جمال وعافية", "Beauty & Wellness", "خوبصورتی و صحت", "सौंदर्य और कल्याण", "সৌন্দর্য ও সুস্থতা", "Beauté & Bien-être"),
    "textiles_garment": ("منسوجات وملابس", "Textiles & Garments", "ٹیکسٹائل و ملبوسات", "वस्त्र और परिधान", "টেক্সটাইল ও পোশাক", "Textile & Confection"),
    "food_beverage": ("أغذية ومشروبات", "Food & Beverage", "کھانا و مشروبات", "खाद्य और पेय", "খাদ্য ও পানীয়", "Agroalimentaire"),
    "secretarial_admin": ("سكرتارية وإدارة", "Secretarial & Admin", "سیکرٹری و انتظامیہ", "सचिवीय और प्रशासन", "সচিবালয় ও প্রশাসন", "Secrétariat & Administration"),
}.items()}

# ============================================================================
# Field labels (by field key; category-specific overrides inline where needed)
# ============================================================================
FIELD_LABELS = {k: _l(v) for k, v in {
    "brand": ("الماركة", "Brand", "برانڈ", "ब्रांड", "ব্র্যান্ড", "Marque"),
    "model": ("الموديل", "Model", "ماڈل", "मॉडल", "মডেল", "Modèle"),
    "trim": ("الفئة", "Trim", "ٹرم", "ट्रिम", "ট্রিম", "Finition"),
    "year": ("سنة الصنع", "Year", "سن تیاری", "वर्ष", "বছর", "Année"),
    "kilometers": ("الكيلومترات", "Kilometers", "کلومیٹر", "किलोमीटर", "কিলোমিটার", "Kilomètres"),
    "transmission": ("ناقل الحركة", "Transmission", "ٹرانسمیشن", "ट्रांसमिशन", "ট্রান্সমিশন", "Transmission"),
    "fuel_type": ("نوع الوقود", "Fuel Type", "ایندھن", "ईंधन", "জ্বালানি", "Carburant"),
    "drive_type": ("نوع الدفع", "Drive Type", "ڈرائیو قسم", "ड्राइव प्रकार", "ড্রাইভ ধরন", "Transmission"),
    "body_type": ("هيكل السيارة", "Body Type", "باڈی ٹائپ", "बॉडी टाइप", "বডি টাইপ", "Carrosserie"),
    "condition": ("الحالة", "Condition", "حالت", "स्थिति", "অবস্থা", "État"),
    "color": ("اللون", "Color", "رنگ", "रंग", "রঙ", "Couleur"),
    "interior_color": ("لون الداخلية", "Interior Color", "اندرونی رنگ", "आंतरिक रंग", "ভেতরের রঙ", "Couleur intérieure"),
    "doors": ("عدد الأبواب", "Doors", "دروازے", "दरवाज़े", "দরজা", "Portes"),
    "seats": ("عدد المقاعد", "Seats", "نشستیں", "सीटें", "আসন", "Places"),
    "engine_size": ("سعة المحرك", "Engine Size", "انجن سائز", "इंजन आकार", "ইঞ্জিন আকার", "Cylindrée"),
    "cylinders": ("عدد السلندرات", "Cylinders", "سلنڈر", "सिलेंडर", "সিলিন্ডার", "Cylindres"),
    "regional_specs": ("المواصفات الإقليمية", "Regional Specs", "علاقائی خصوصیات", "क्षेत्रीय स्पेक्स", "আঞ্চলিক স্পেস", "Spécifications régionales"),
    "seller_type": ("البائع", "Seller Type", "بیچنے والا", "विक्रेता", "বিক্রেতা", "Vendeur"),
    "ownership": ("الملكية", "Ownership", "ملکیت", "स्वामित्व", "মালিকানা", "Propriété"),
    "customs_status": ("حالة الجمرك", "Customs Status", "کسٹم اسٹیٹس", "कस्टम स्थिति", "কাস্টমস অবস্থা", "Statut douanier"),
    "inspection_status": ("حالة الفحص", "Inspection Status", "معائنہ حالت", "निरीक्षण स्थिति", "পরিদর্শন অবস্থা", "Contrôle technique"),
    "accident_history": ("سجل الحوادث", "Accident History", "حادثات ریکارڈ", "दुर्घटना इतिहास", "দুর্ঘটনার ইতিহাস", "Historique d'accidents"),
    "service_history": ("سجل الصيانة", "Service History", "سروس ریکارڈ", "सेवा इतिहास", "সার্ভিস ইতিহাস", "Historique d'entretien"),
    "warranty": ("الضمان", "Warranty", "وارنٹی", "वारंटी", "ওয়ারেন্টি", "Garantie"),
    "warranty_expiry": ("انتهاء الضمان", "Warranty Expiry", "وارنٹی ختم", "वारंटी समाप्ति", "ওয়ারেন্টি মেয়াদ", "Fin de garantie"),
    "finance_available": ("تمويل متاح", "Finance Available", "مالیات دستیاب", "वित्त उपलब्ध", "অর্থায়ন উপলব্ধ", "Financement disponible"),
    "export_available": ("تصدير متاح", "Export Available", "برآمد دستیاب", "निर्यात उपलब्ध", "রপ্তানি উপলব্ধ", "Export possible"),
    "vin": ("رقم الهيكل VIN", "VIN", "VIN", "VIN", "VIN", "VIN"),
    "inspection_report_url": ("رابط تقرير الفحص", "Inspection Report URL", "معائنہ رپورٹ لنک", "निरीक्षण रिपोर्ट लिंक", "পরিদর্শন রিপোর্ট লিংক", "Lien du rapport"),
    "engine_cc": ("سعة المحرك (cc)", "Engine (cc)", "انجن (cc)", "इंजन (cc)", "ইঞ্জিন (cc)", "Cylindrée (cc)"),
    "boat_type": ("نوع القارب", "Boat Type", "کشتی قسم", "नाव प्रकार", "নৌকার ধরন", "Type de bateau"),
    "length_ft": ("الطول (قدم)", "Length (ft)", "لمبائی (فٹ)", "लंबाई (फुट)", "দৈর্ঘ্য (ফুট)", "Longueur (pieds)"),
    "truck_type": ("نوع الشاحنة", "Truck Type", "ٹرک قسم", "ट्रक प्रकार", "ট্রাকের ধরন", "Type de camion"),
    "part_type": ("نوع القطعة", "Part Type", "پرزہ قسم", "पुर्जा प्रकार", "যন্ত্রাংশের ধরন", "Type de pièce"),
    "compatible_brand": ("ماركة السيارة المتوافقة", "Compatible Brand", "موافق برانڈ", "संगत ब्रांड", "সামঞ্জস্যপূর্ণ ব্র্যান্ড", "Marque compatible"),
    "compatible_model": ("الموديل المتوافق", "Compatible Model", "موافق ماڈل", "संगत मॉडल", "সামঞ্জস্যপূর্ণ মডেল", "Modèle compatible"),
    "plate_number": ("رقم اللوحة", "Plate Number", "نمبر پلیٹ", "नंबर प्लेट", "নম্বর প্লেট", "Numéro de plaque"),
    "plate_type": ("نوع اللوحة", "Plate Type", "پلیٹ قسم", "प्लेट प्रकार", "প্লেটের ধরন", "Type de plaque"),
    "rental_period": ("فترة الإيجار", "Rental Period", "کرایہ مدت", "किराये की अवधि", "ভাড়ার সময়কাল", "Durée de location"),
    "driver_included": ("شامل سائق", "Driver Included", "ڈرائیور شامل", "ड्राइवर सहित", "চালকসহ", "Chauffeur inclus"),
    "service_kind": ("نوع الخدمة", "Service Kind", "سروس قسم", "सेवा प्रकार", "সেবার ধরন", "Type de service"),
    "deal_type": ("نوع الصفقة", "Deal Type", "معاملہ قسم", "सौदा प्रकार", "লেনদেনের ধরন", "Type d'offre"),
    "post_type": ("نوع الإعلان", "Post Type", "اشتہار قسم", "विज्ञापन प्रकार", "বিজ্ঞাপনের ধরন", "Type d'annonce"),
    "area_m2": ("المساحة (م²)", "Area (m²)", "رقبہ (م²)", "क्षेत्रफल (m²)", "আয়তন (m²)", "Surface (m²)"),
    "rooms": ("عدد الغرف", "Rooms", "کمروں کی تعداد", "कमरों की संख्या", "কক্ষ সংখ্যা", "Nombre de pièces"),
    "bathrooms": ("عدد الحمامات", "Bathrooms", "باتھ روم", "बाथरूम", "বাথরুম", "Salles de bain"),
    "living_rooms": ("عدد الصالات", "Living Rooms", "رہائشی کمرے", "बैठक कक्ष", "বসার ঘর", "Séjours"),
    "floor": ("الدور", "Floor", "منزل", "मंज़िल", "তলা", "Étage"),
    "total_floors": ("إجمالي الأدوار", "Total Floors", "کل منزلیں", "कुल मंज़िलें", "মোট তলা", "Nombre d'étages"),
    "age_years": ("عمر العقار (سنوات)", "Age (years)", "عمر (سال)", "आयु (वर्ष)", "বয়স (বছর)", "Âge (ans)"),
    "facade": ("الواجهة", "Facade", "اطراف", "मुख", "দিক", "Façade"),
    "street_width_m": ("عرض الشارع (م)", "Street Width (m)", "گلی چوڑائی (م)", "सड़क चौड़ाई (m)", "রাস্তার প্রস্থ (m)", "Largeur de rue (m)"),
    "furnished": ("الفرش", "Furnishing", "فرنشنگ", "सज्जा", "সজ্জা", "Ameublement"),
    "rent_period": ("فترة الإيجار", "Rent Period", "کرایہ مدت", "किराये की अवधि", "ভাড়ার সময়কাল", "Durée de location"),
    "parking": ("مواقف السيارات", "Parking Spaces", "پارکنگ", "पार्किंग", "পার্কিং", "Places de parking"),
    "elevator": ("مصعد", "Elevator", "لفٹ", "लिफ्ट", "লিফট", "Ascenseur"),
    "ac_type": ("التكييف", "Air Conditioning", "اے سی", "एसी", "এসি", "Climatisation"),
    "amenities": ("المرافق", "Amenities", "سہولیات", "सुविधाएँ", "সুবিধা", "Équipements"),
    "utilities": ("الخدمات المتوفرة", "Utilities", "خدمات", "उपयोगिताएँ", "পরিষেবা", "Services"),
    "ownership_type": ("نوع الملكية", "Ownership Type", "ملکیت قسم", "स्वामित्व प्रकार", "মালিকানার ধরন", "Type de propriété"),
    "completion_status": ("حالة الإنجاز", "Completion Status", "تکمیل حالت", "पूर्णता स्थिति", "সমাপ্তির অবস্থা", "État d'achèvement"),
    "installment_available": ("تقسيط متاح", "Installments Available", "اقساط دستیاب", "किश्तें उपलब्ध", "কিস্তি উপলব্ধ", "Paiement en versements"),
    "down_payment": ("الدفعة المقدمة", "Down Payment", "پیشگی ادائیگی", "अग्रिम भुगतान", "অগ্রিম পরিশোধ", "Acompte"),
    "available_from": ("متاح من تاريخ", "Available From", "دستیاب از", "उपलब्ध तिथि", "উপলব্ধ তারিখ", "Disponible dès"),
    "agent_license": ("رقم ترخيص الوسيط", "Agent License No.", "ایجنٹ لائسنس", "एजेंट लाइसेंस", "এজেন্ট লাইসেন্স", "Licence d'agent"),
    "virtual_tour_url": ("رابط الجولة الافتراضية", "Virtual Tour URL", "ورچوئل ٹور لنک", "वर्चुअल टूर लिंक", "ভার্চুয়াল ট্যুর লিংক", "Lien visite virtuelle"),
    "listed_by": ("المعلن", "Listed By", "اشتہار دہندہ", "विज्ञापनदाता", "বিজ্ঞাপনদাতা", "Publié par"),
    "storage": ("السعة", "Storage", "اسٹوریج", "स्टोरेज", "স্টোরেজ", "Stockage"),
    "ram": ("الذاكرة (RAM)", "RAM", "ریم", "रैम", "র‍্যাম", "RAM"),
    "battery_health": ("صحة البطارية %", "Battery Health %", "بیٹری صحت %", "बैटरी स्वास्थ्य %", "ব্যাটারি স্বাস্থ্য %", "Santé batterie %"),
    "sim_type": ("نوع الشريحة", "SIM Type", "سم قسم", "सिम प्रकार", "সিম ধরন", "Type de SIM"),
    "network": ("الشبكة", "Network", "نیٹ ورک", "नेटवर्क", "নেটওয়ার্ক", "Réseau"),
    "repair_history": ("سجل الصيانة", "Repair History", "مرمت ریکارڈ", "मरम्मत इतिहास", "মেরামত ইতিহাস", "Historique de réparation"),
    "accessories_included": ("الملحقات المشمولة", "Included Accessories", "شامل لوازمات", "शामिल एक्सेसरीज़", "অন্তর্ভুক্ত আনুষাঙ্গিক", "Accessoires inclus"),
    "region_version": ("نسخة المنطقة", "Region Version", "علاقائی ورژن", "क्षेत्र संस्करण", "আঞ্চলিক সংস্করণ", "Version régionale"),
    "number_pattern": ("الرقم", "Number", "نمبر", "नंबर", "নম্বর", "Numéro"),
    "operator": ("المشغل", "Operator", "آپریٹر", "ऑपरेटर", "অপারেটর", "Opérateur"),
    "cpu": ("المعالج", "CPU", "سی پی یو", "CPU", "সিপিইউ", "Processeur"),
    "gpu": ("كرت الشاشة", "GPU", "جی پی یو", "GPU", "জিপিইউ", "Carte graphique"),
    "screen_size": ("حجم الشاشة (بوصة)", "Screen Size (inch)", "اسکرین سائز (انچ)", "स्क्रीन आकार (इंच)", "স্ক্রিন আকার (ইঞ্চি)", "Taille d'écran (pouces)"),
    "resolution": ("الدقة", "Resolution", "ریزولوشن", "रिज़ॉल्यूशन", "রেজোলিউশন", "Résolution"),
    "panel": ("نوع الشاشة", "Panel Type", "پینل قسم", "पैनल प्रकार", "প্যানেল ধরন", "Type de dalle"),
    "appliance_type": ("نوع الجهاز", "Appliance Type", "آلہ قسم", "उपकरण प्रकार", "যন্ত্রের ধরন", "Type d'appareil"),
    "capacity": ("السعة", "Capacity", "صلاحیت", "क्षमता", "ধারণক্ষমতা", "Capacité"),
    "inverter": ("موفر للطاقة (Inverter)", "Inverter", "انورٹر", "इन्वर्टर", "ইনভার্টার", "Inverter"),
    "voltage": ("الجهد", "Voltage", "وولٹیج", "वोल्टेज", "ভোল্টেজ", "Voltage"),
    "camera_type": ("نوع الكاميرا", "Camera Type", "کیمرہ قسم", "कैमरा प्रकार", "ক্যামেরার ধরন", "Type d'appareil photo"),
    "megapixels": ("الميجابكسل", "Megapixels", "میگا پکسل", "मेगापिक्सेल", "মেগাপিক্সেল", "Mégapixels"),
    "audio_type": ("نوع الصوتيات", "Audio Type", "آڈیو قسم", "ऑडियो प्रकार", "অডিও ধরন", "Type audio"),
    "usage": ("الاستخدام", "Usage", "استعمال", "उपयोग", "ব্যবহার", "Usage"),
    "origin": ("بلد الصنع", "Country of Origin", "اصل ملک", "मूल देश", "উৎপত্তির দেশ", "Pays d'origine"),
    "job_title": ("المسمى الوظيفي", "Job Title", "عہدہ", "पदनाम", "পদবি", "Intitulé du poste"),
    "industry": ("المجال", "Industry", "شعبہ", "क्षेत्र", "শিল্প", "Secteur"),
    "workplace_type": ("مكان العمل", "Workplace Type", "کام کی جگہ", "कार्यस्थल प्रकार", "কর্মস্থলের ধরন", "Lieu de travail"),
    "vacancies": ("عدد الشواغر", "Vacancies", "آسامیوں کی تعداد", "रिक्तियों की संख्या", "শূন্যপদের সংখ্যা", "Nombre de postes"),
    "employer_type": ("نوع جهة التوظيف", "Employer Type", "آجر کی قسم", "नियोक्ता प्रकार", "নিয়োগকর্তার ধরন", "Type d'employeur"),
    "salary_mode": ("وضع الراتب", "Salary Mode", "تنخواہ وضع", "वेतन मोड", "বেতনের ধরন", "Mode de salaire"),
    "salary_currency": ("عملة الراتب", "Salary Currency", "تنخواہ کرنسی", "वेतन मुद्रा", "বেতনের মুদ্রা", "Devise du salaire"),
    "salary_includes": ("الراتب يشمل", "Salary Includes", "تنخواہ شامل", "वेतन में शामिल", "বেতনে অন্তর্ভুক্ত", "Salaire inclus"),
    "expected_salary_min": ("الراتب المتوقع من", "Expected Salary From", "متوقع تنخواہ سے", "अपेक्षित वेतन से", "প্রত্যাশিত বেতন থেকে", "Salaire attendu min"),
    "expected_salary_max": ("الراتب المتوقع إلى", "Expected Salary To", "متوقع تنخواہ تک", "अपेक्षित वेतन तक", "প্রত্যাশিত বেতন পর্যন্ত", "Salaire attendu max"),
    "notice_period": ("فترة الإشعار", "Notice Period", "نوٹس مدت", "नोटिस अवधि", "নোটিশের সময়কাল", "Préavis"),
    "licenses": ("رخص وشهادات", "Licenses & Certificates", "لائسنس و سرٹیفکیٹ", "लाइसेंस और प्रमाणपत्र", "লাইসেন্স ও সার্টিফিকেট", "Licences et certificats"),
    "skills_other": ("مهارات أخرى", "Other Skills", "دیگر مہارتیں", "अन्य कौशल", "অন্যান্য দক্ষতা", "Autres compétences"),
    "english_level": ("مستوى الإنجليزية", "English Level", "انگریزی سطح", "अंग्रेज़ी स्तर", "ইংরেজির স্তর", "Niveau d'anglais"),
    "transferable_iqama": ("نقل الكفالة / الإقامة", "Sponsorship / Iqama Transfer", "کفالت / اقامہ منتقلی", "कफ़ाला / इक़ामा स्थानांतरण", "কাফালা / ইকামা হস্তান্তর", "Transfert de parrainage / iqama"),
    "start_date": ("تاريخ بدء العمل", "Start Date", "آغاز تاریخ", "प्रारंभ तिथि", "শুরুর তারিখ", "Date de début"),
    "urgent_hiring": ("تعيين فوري", "Urgent Hiring", "فوری بھرتی", "तत्काल भर्ती", "জরুরি নিয়োগ", "Recrutement urgent"),
    "experience": ("سنوات الخبرة", "Experience", "تجربہ", "अनुभव", "অভিজ্ঞতা", "Expérience"),
    "experience_level": ("مستوى الخبرة", "Experience Level", "تجربہ سطح", "अनुभव स्तर", "অভিজ্ঞতার স্তর", "Niveau d'expérience"),
    "education": ("المؤهل العلمي", "Education", "تعلیم", "योग्यता", "যোগ্যতা", "Diplôme"),
    "employment_type": ("نوع الدوام", "Employment Type", "ملازمت قسم", "रोजगार प्रकार", "চাকরির ধরন", "Type d'emploi"),
    "salary_min": ("الراتب من", "Salary From", "تنخواہ سے", "वेतन से", "বেতন থেকে", "Salaire min"),
    "salary_max": ("الراتب إلى", "Salary To", "تنخواہ تک", "वेतन तक", "বেতন পর্যন্ত", "Salaire max"),
    "skills": ("المهارات", "Skills", "مہارتیں", "कौशल", "দক্ষতা", "Compétences"),
    "languages": ("اللغات", "Languages", "زبانیں", "भाषाएँ", "ভাষা", "Langues"),
    "gender_preference": ("الجنس المطلوب", "Gender Preference", "جنس ترجیح", "लिंग वरीयता", "লিঙ্গ পছন্দ", "Sexe souhaité"),
    "nationality_preference": ("الجنسية المفضلة", "Nationality Preference", "قومیت ترجیح", "राष्ट्रीयता वरीयता", "জাতীয়তা পছন্দ", "Nationalité souhaitée"),
    "benefits": ("المميزات", "Benefits", "مراعات", "लाभ", "সুবিধা", "Avantages"),
    "company_name": ("اسم الشركة", "Company Name", "کمپنی نام", "कंपनी नाम", "কোম্পানির নাম", "Nom de l'entreprise"),
    "company_size": ("حجم الشركة", "Company Size", "کمپنی سائز", "कंपनी आकार", "কোম্পানির আকার", "Taille d'entreprise"),
    "remote_allowed": ("العمل عن بُعد", "Remote Work", "ریموٹ کام", "रिमोट कार्य", "রিমোট কাজ", "Télétravail"),
    "visa_status": ("حالة التأشيرة", "Visa Status", "ویزا حالت", "वीज़ा स्थिति", "ভিসা অবস্থা", "Statut visa"),
    "application_deadline": ("آخر موعد للتقديم", "Application Deadline", "درخواست آخری تاریخ", "आवेदन अंतिम तिथि", "আবেদনের শেষ তারিখ", "Date limite"),
    "cv_required": ("السيرة الذاتية مطلوبة", "CV Required", "سی وی درکار", "CV आवश्यक", "সিভি প্রয়োজন", "CV requis"),
    "portfolio_url": ("رابط الأعمال/السيرة", "Portfolio URL", "پورٹ فولیو لنک", "पोर्टफोलियो लिंक", "পোর্টফোলিও লিংক", "Lien portfolio"),
    "work_schedule": ("جدول العمل", "Work Schedule", "کام شیڈول", "कार्य अनुसूची", "কাজের সময়সূচি", "Horaires"),
    "pricing_type": ("طريقة التسعير", "Pricing Type", "قیمت قسم", "मूल्य निर्धारण", "মূল্য ধরন", "Type de tarification"),
    "rate": ("السعر", "Rate", "نرخ", "दर", "মূল্য", "Tarif"),
    "certified": ("حاصل على شهادات", "Certified", "تصدیق شدہ", "प्रमाणित", "প্রত্যয়িত", "Certifié"),
    "available_24_7": ("متاح 24/7", "Available 24/7", "24/7 دستیاب", "24/7 उपलब्ध", "24/7 উপলব্ধ", "Disponible 24/7"),
    "frequency": ("تكرار الخدمة", "Frequency", "تعدد", "आवृत्ति", "ফ্রিকোয়েন্সি", "Fréquence"),
    "service_area": ("منطقة الخدمة", "Service Area", "سروس علاقہ", "सेवा क्षेत्र", "সেবা এলাকা", "Zone de service"),
    "schedule_type": ("متى تحتاج الخدمة؟", "When Needed", "کب درکار", "कब चाहिए", "কখন প্রয়োজন", "Quand"),
    "delivery_date": ("التاريخ", "Date", "تاریخ", "तिथि", "তারিখ", "Date"),
    "delivery_time_window": ("الوقت", "Time Window", "وقت", "समय", "সময়", "Créneau"),
    "pickup_location": ("نقطة الالتقاط", "Pickup Location", "پک اپ مقام", "पिकअप स्थान", "পিকআপ স্থান", "Lieu de ramassage"),
    "dropoff_location": ("نقطة الوصول", "Dropoff Location", "ڈراپ مقام", "ड्रॉप स्थान", "ড্রপ স্থান", "Lieu de livraison"),
    "vehicle_type": ("نوع المركبة", "Vehicle Type", "گاڑی قسم", "वाहन प्रकार", "যানবাহনের ধরন", "Type de véhicule"),
    "load_type": ("حجم / وزن الحمولة", "Load Size/Weight", "بوجھ سائز", "भार आकार", "বোঝার আকার", "Charge"),
    "price_estimate": ("السعر المقترح", "Price Estimate", "تجویز قیمت", "मूल्य अनुमान", "মূল্য অনুমান", "Prix estimé"),
    "distance_km": ("المسافة التقريبية (كم)", "Distance (km)", "فاصلہ (کلومیٹر)", "दूरी (km)", "দূরত্ব (km)", "Distance (km)"),
    "delivery_recurrence": ("التكرار", "Recurrence", "تکرار", "पुनरावृत्ति", "পুনরাবৃত্তি", "Récurrence"),
    "package_type": ("نوع الشحنة", "Package Type", "پیکج قسم", "पैकेज प्रकार", "প্যাকেজ ধরন", "Type de colis"),
    "property_size": ("حجم العقار", "Property Size", "جائیداد سائز", "संपत्ति आकार", "সম্পত্তির আকার", "Taille du bien"),
    "service_duration": ("مدة الخدمة", "Service Duration", "سروس مدت", "सेवा अवधि", "সেবার সময়কাল", "Durée du service"),
    "preferred_time": ("الوقت المفضل", "Preferred Time", "ترجیحی وقت", "पसंदीदा समय", "পছন্দের সময়", "Heure préférée"),
    "materials_included": ("المواد مشمولة", "Materials Included", "مواد شامل", "सामग्री शामिल", "উপকরণ অন্তর্ভুক্ত", "Produits inclus"),
    "project_type": ("نوع المشروع", "Project Type", "منصوبہ قسم", "परियोजना प्रकार", "প্রকল্পের ধরন", "Type de projet"),
    "delivery_time": ("مدة التنفيذ", "Delivery Time", "ترسیل وقت", "डिलीवरी समय", "ডেলিভারি সময়", "Délai de livraison"),
    "revisions": ("المراجعات", "Revisions", "نظرثانی", "संशोधन", "সংশোধন", "Révisions"),
    "budget_range": ("نطاق الميزانية", "Budget Range", "بجٹ حد", "बजट सीमा", "বাজেট সীমা", "Budget"),
    "communication_method": ("وسيلة التواصل", "Communication Method", "رابطہ طریقہ", "संचार माध्यम", "যোগাযোগ মাধ্যম", "Moyen de communication"),
    "subject": ("المادة / الموضوع", "Subject", "مضمون", "विषय", "বিষয়", "Matière"),
    "level": ("المستوى", "Level", "سطح", "स्तर", "স্তর", "Niveau"),
    "session_duration": ("مدة الجلسة", "Session Duration", "سیشن مدت", "सत्र अवधि", "সেশন সময়কাল", "Durée de séance"),
    "sessions_count": ("عدد الجلسات", "Sessions Count", "سیشنز تعداد", "सत्र संख्या", "সেশন সংখ্যা", "Nombre de séances"),
    "delivery_mode": ("طريقة التدريس", "Delivery Mode", "تدریس طریقہ", "शिक्षण माध्यम", "শিক্ষণ মাধ্যম", "Mode d'enseignement"),
    "edu_schedule": ("المواعيد", "Schedule", "اوقات", "समय", "সময়সূচি", "Horaires"),
    "furniture_type": ("نوع الأثاث", "Furniture Type", "فرنیچر قسم", "फर्नीचर प्रकार", "আসবাবের ধরন", "Type de mobilier"),
    "material": ("الخامة", "Material", "میٹریل", "सामग्री", "উপাদান", "Matériau"),
    "usage_duration": ("مدة الاستخدام", "Usage Duration", "استعمال مدت", "उपयोग अवधि", "ব্যবহারের সময়কাল", "Durée d'utilisation"),
    "dimensions": ("الأبعاد", "Dimensions", "ابعاد", "आयाम", "মাত্রা", "Dimensions"),
    "pieces_count": ("عدد القطع", "Pieces Count", "ٹکڑوں تعداد", "टुकड़ों की संख्या", "টুকরার সংখ্যা", "Nombre de pièces"),
    "delivery_available": ("توصيل متاح", "Delivery Available", "ڈلیوری دستیاب", "डिलीवरी उपलब्ध", "ডেলিভারি উপলব্ধ", "Livraison disponible"),
    "size": ("المقاس / الحجم", "Size", "سائز", "आकार", "আকার", "Taille"),
    "location_room": ("المكان", "Room / Location", "کمرہ", "कमरा", "ঘর", "Pièce"),
    "breed": ("السلالة", "Breed", "نسل", "नस्ल", "প্রজাতি", "Race"),
    "age_months": ("العمر (بالأشهر)", "Age (months)", "عمر (ماہ)", "आयु (महीने)", "বয়স (মাস)", "Âge (mois)"),
    "gender": ("الجنس", "Gender", "جنس", "लिंग", "লিঙ্গ", "Sexe"),
    "health_status": ("الحالة الصحية", "Health Status", "صحت حالت", "स्वास्थ्य स्थिति", "স্বাস্থ্য অবস্থা", "État de santé"),
    "weight_kg": ("الوزن (كجم)", "Weight (kg)", "وزن (کلو)", "वज़न (kg)", "ওজন (kg)", "Poids (kg)"),
    "quantity": ("العدد", "Quantity", "تعداد", "मात्रा", "পরিমাণ", "Quantité"),
    "purpose": ("الغرض", "Purpose", "مقصد", "उद्देश्य", "উদ্দেশ্য", "But"),
    "cage_type": ("نوع القفص / السكن", "Cage / Housing Type", "پنجرہ قسم", "पिंजरा प्रकार", "খাঁচার ধরন", "Type de cage"),
    "flock_count": ("عدد الطيور بالمجموعة", "Flock Count", "پرندوں تعداد", "झुंड संख्या", "ঝাঁকের সংখ্যা", "Nombre d'oiseaux"),
    "training_level": ("مستوى التدريب", "Training Level", "تربیت سطح", "प्रशिक्षण स्तर", "প্রশিক্ষণ স্তর", "Niveau de dressage"),
    "horse_usage": ("الاستخدام", "Usage", "استعمال", "उपयोग", "ব্যবহার", "Usage"),
    "falcon_type": ("نوع الصقر", "Falcon Type", "باز قسم", "बाज़ प्रकार", "বাজপাখির ধরন", "Type de faucon"),
    "vaccinated": ("ملقّح", "Vaccinated", "ویکسین شدہ", "टीकाकृत", "টিকা দেওয়া", "Vacciné"),
    "trained": ("مدرب", "Trained", "تربیت یافتہ", "प्रशिक्षित", "প্রশিক্ষিত", "Dressé"),
    "pedigree": ("نسب موثق", "Pedigree", "نسب نامہ", "वंशावली", "বংশতালিকা", "Pedigree"),
    "item_type": ("نوع المنتج", "Item Type", "مصنوعات قسم", "वस्तु प्रकार", "পণ্যের ধরন", "Type d'article"),
    "authenticity": ("الأصالة", "Authenticity", "اصلیت", "प्रामाणिकता", "খাঁটিত্ব", "Authenticité"),
    "collectible_type": ("نوع المقتنيات", "Collectible Type", "جمع قسم", "संग्रह प्रकार", "সংগ্রহের ধরন", "Type de collection"),
    "era": ("الحقبة", "Era", "دور", "युग", "যুগ", "Époque"),
    "expiry_date": ("تاريخ الانتهاء", "Expiry Date", "ختم تاریخ", "समाप्ति तिथि", "মেয়াদ শেষের তারিখ", "Date d'expiration"),
    "volume_ml": ("الحجم (مل)", "Volume (ml)", "حجم (مل)", "आयतन (ml)", "আয়তন (ml)", "Volume (ml)"),
    "equipment_type": ("نوع المعدة", "Equipment Type", "آلہ قسم", "उपकरण प्रकार", "যন্ত্রের ধরন", "Type d'équipement"),
    "age_range": ("الفئة العمرية", "Age Range", "عمر گروپ", "आयु वर्ग", "বয়সের পরিসর", "Tranche d'âge"),
    "platform": ("المنصة", "Platform", "پلیٹ فارم", "प्लेटफ़ॉर्म", "প্ল্যাটফর্ম", "Plateforme"),
    "game_title": ("اسم اللعبة", "Game Title", "گیم نام", "गेम नाम", "গেমের নাম", "Titre du jeu"),
    "region": ("المنطقة", "Region", "علاقہ", "क्षेत्र", "অঞ্চল", "Région"),
    "account_included": ("يشمل حساب", "Account Included", "اکاؤنٹ شامل", "खाता शामिल", "অ্যাকাউন্টসহ", "Compte inclus"),
    "controllers_count": ("عدد يدات التحكم", "Controllers Count", "کنٹرولر تعداد", "कंट्रोलर संख्या", "কন্ট্রোলার সংখ্যা", "Nombre de manettes"),
    "sport_type": ("نوع الرياضة", "Sport Type", "کھیل قسم", "खेल प्रकार", "খেলার ধরন", "Type de sport"),
    "item_kind": ("نوع المنتج", "Item Kind", "مصنوعات قسم", "वस्तु प्रकार", "পণ্যের ধরন", "Type d'article"),
    "plant_type": ("نوع النبات", "Plant Type", "پودا قسم", "पौधा प्रकार", "গাছের ধরন", "Type de plante"),
    "title": ("الاسم / العنوان", "Title", "عنوان", "शीर्षक", "শিরোনাম", "Titre"),
    "author": ("المؤلف", "Author", "مصنف", "लेखक", "লেখক", "Auteur"),
    "language": ("اللغة", "Language", "زبان", "भाषा", "ভাষা", "Langue"),
    "course_format": ("شكل الدورة", "Course Format", "کورس شکل", "पाठ्यक्रम प्रारूप", "কোর্সের ধরন", "Format du cours"),
    "duration_hours": ("المدة (ساعات)", "Duration (hours)", "مدت (گھنٹے)", "अवधि (घंटे)", "সময়কাল (ঘণ্টা)", "Durée (heures)"),
    "certificate": ("شهادة", "Certificate", "سرٹیفکیٹ", "प्रमाणपत्र", "সার্টিফিকেট", "Certificat"),
    "food_type": ("النوع", "Food Type", "کھانا قسم", "खाद्य प्रकार", "খাবারের ধরন", "Type d'aliment"),
    "weight": ("الوزن/الكمية", "Weight/Quantity", "وزن/مقدار", "वज़न/मात्रा", "ওজন/পরিমাণ", "Poids/Quantité"),
    "production_date": ("تاريخ الإنتاج", "Production Date", "پیداوار تاریخ", "उत्पादन तिथि", "উৎপাদনের তারিখ", "Date de production"),
    "min_order": ("الحد الأدنى للطلب", "Minimum Order", "کم از کم آرڈر", "न्यूनतम ऑर्डर", "সর্বনিম্ন অর্ডার", "Commande minimum"),
    "biz_kind": ("نوع العرض", "Business Kind", "کاروبار قسم", "व्यापार प्रकार", "ব্যবসার ধরন", "Type d'activité"),
    "monthly_revenue": ("الدخل الشهري التقريبي", "Monthly Revenue", "ماہانہ آمدنی", "मासिक आय", "মাসিক আয়", "Revenu mensuel"),
    "monthly_rent": ("الإيجار الشهري", "Monthly Rent", "ماہانہ کرایہ", "मासिक किराया", "মাসিক ভাড়া", "Loyer mensuel"),
    "years_operating": ("سنوات التشغيل", "Years Operating", "آپریٹنگ سال", "संचालन वर्ष", "পরিচালনার বছর", "Années d'activité"),
    "staff_count": ("عدد الموظفين", "Staff Count", "عملہ تعداد", "कर्मचारी संख्या", "কর্মী সংখ্যা", "Nombre d'employés"),
    "hours_used": ("ساعات التشغيل", "Hours Used", "استعمال گھنٹے", "उपयोग घंटे", "ব্যবহারের ঘণ্টা", "Heures d'utilisation"),
    "insurance_required": ("التأمين مطلوب؟", "Insurance Required", "انشورنس درکار", "बीमा आवश्यक", "বীমা প্রয়োজন", "Assurance requise"),
    "availability": ("التوافر", "Availability", "دستیابی", "उपलब्धता", "উপলব্ধতা", "Disponibilité"),
    "location_type": ("موقع المعدة", "Equipment Location", "آلہ مقام", "उपकरण स्थान", "যন্ত্রের অবস্থান", "Emplacement"),
    "ticket_type": ("نوع التذكرة", "Ticket Type", "ٹکٹ قسم", "टिकट प्रकार", "টিকিটের ধরন", "Type de billet"),
    "event_name": ("اسم الفعالية", "Event Name", "تقریب نام", "कार्यक्रम नाम", "ইভেন্টের নাম", "Nom de l'événement"),
    "event_date": ("تاريخ الفعالية", "Event Date", "تقریب تاریخ", "कार्यक्रम तिथि", "ইভেন্টের তারিখ", "Date de l'événement"),
    "seat_class": ("فئة المقعد", "Seat Class", "نشست درجہ", "सीट श्रेणी", "আসনের শ্রেণি", "Catégorie de siège"),
    "transfer_method": ("طريقة النقل", "Transfer Method", "منتقلی طریقہ", "स्थानांतरण विधि", "হস্তান্তর পদ্ধতি", "Mode de transfert"),
    "starting_bid": ("سعر البداية", "Starting Bid", "ابتدائی بولی", "शुरुआती बोली", "শুরুর দর", "Mise de départ"),
    "min_increment": ("أقل زيادة", "Min Increment", "کم از کم اضافہ", "न्यूनतम वृद्धि", "সর্বনিম্ন বৃদ্ধি", "Enchère minimum"),
    "end_date": ("تاريخ انتهاء المزاد", "Auction End Date", "نیلامی ختم تاریخ", "नीलामी समाप्ति", "নিলাম শেষের তারিখ", "Date de fin"),
    "category_type": ("نوع التصنيف", "Category Type", "زمرہ قسم", "श्रेणी प्रकार", "বিভাগের ধরন", "Type de catégorie"),
    "auction_duration": ("مدة المزاد", "Auction Duration", "نیلامی مدت", "नीलामी अवधि", "নিলামের সময়কাল", "Durée de l'enchère"),
    "shipping_option": ("خيار الشحن", "Shipping Option", "شپنگ آپشن", "शिपिंग विकल्प", "শিপিং বিকল্প", "Option de livraison"),
    "payment_method": ("طريقة الدفع", "Payment Method", "ادائیگی طریقہ", "भुगतान विधि", "পরিশোধ পদ্ধতি", "Mode de paiement"),
    "land_use": ("استخدام الأرض", "Land Use", "زمین کا استعمال", "भूमि उपयोग", "জমির ব্যবহার", "Usage du terrain"),
    "finishing_level": ("مستوى التشطيب", "Finishing Level", "فنشنگ سطح", "फिनिशिंग स्तर", "ফিনিশিং স্তর", "Niveau de finition"),
    "installment_years": ("سنوات التقسيط", "Installment Years", "اقساط کے سال", "किस्त के वर्ष", "কিস্তির বছর", "Années de versement"),
    "delivery_date": ("تاريخ التسليم", "Delivery Date", "ترسیل کی تاریخ", "डिलीवरी तिथि", "ডেলিভারির তারিখ", "Date de livraison"),
    "compound_name": ("اسم الكمبوند / المشروع", "Compound / Project Name", "کمپاؤنڈ / پروجیکٹ نام", "कंपाउंड / प्रोजेक्ट नाम", "কম্পাউন্ড / প্রকল্পের নাম", "Nom du compound / projet"),
    "monthly_installment": ("القسط الشهري", "Monthly Installment", "ماہانہ قسط", "मासिक किस्त", "মাসিক কিস্তি", "Mensualité"),
    "installment_months": ("مدة التقسيط (بالأشهر)", "Installment Term (months)", "اقساط کی مدت (مہینے)", "किस्त अवधि (महीने)", "কিস্তির মেয়াদ (মাস)", "Durée des versements (mois)"),
    "over_amount": ("الأوفر (علاوة التنازل)", "Takeover Premium (Over)", "منتقلی پریمیم (اوور)", "हस्तांतरण प्रीमियम (ओवर)", "হস্তান্তর প্রিমিয়াম (ওভার)", "Prime de reprise (over)"),
    "paid_amount": ("المدفوع (المسدد)", "Amount Already Paid", "ادا شدہ رقم", "पहले से भुगतान राशि", "ইতিমধ্যে পরিশোধিত", "Montant déjà payé"),
    "features": ("المميزات والإضافات", "Features & Options", "خصوصیات", "सुविधाएँ", "বৈশিষ্ট্য", "Équipements & Options"),
    "ev_range_km": ("مدى البطارية (كم)", "EV Range (km)", "بیٹری رینج (کلومیٹر)", "बैटरी रेंज (किमी)", "ব্যাটারি রেঞ্জ (কিমি)", "Autonomie (km)"),
    "charging_type": ("نوع الشحن", "Charging Type", "چارجنگ قسم", "चार्जिंग प्रकार", "চার্জিং ধরন", "Type de recharge"),
    "ev_battery_health": ("صحة البطارية (%)", "Battery Health (%)", "بیٹری صحت (%)", "बैटरी स्वास्थ्य (%)", "ব্যাটারির স্বাস্থ্য (%)", "Santé de la batterie (%)"),
    "ev_battery_capacity_kwh": ("سعة البطارية (kWh)", "Battery Capacity (kWh)", "بیٹری گنجائش (kWh)", "बैटरी क्षमता (kWh)", "ব্যাটারির ধারণক্ষমতা (kWh)", "Capacité de la batterie (kWh)"),
    "ev_charging_port": ("منفذ الشحن", "Charging Port", "چارجنگ پورٹ", "चार्जिंग पोर्ट", "চার্জিং পোর্ট", "Port de recharge"),
    "ev_fast_charge_minutes": ("شحن سريع 10-80% (دقيقة)", "Fast Charge 10-80% (min)", "فاسٹ چارج 10-80% (منٹ)", "फास्ट चार्ज 10-80% (मिनट)", "ফাস্ট চার্জ 10-80% (মিনিট)", "Recharge rapide 10-80 % (min)"),
    "ev_battery_warranty_until": ("ضمان البطارية حتى", "Battery Warranty Until", "بیٹری وارنٹی تک", "बैटरी वारंटी तक", "ব্যাটারির ওয়ারেন্টি পর্যন্ত", "Garantie batterie jusqu'au"),
    "fal_license_type": ("نوع ترخيص فال", "FAL Licence Type", "فال لائسنس قسم", "FAL लाइसेंस प्रकार", "FAL লাইসেন্সের ধরন", "Type de licence FAL"),
    "fal_expiry_date": ("انتهاء ترخيص فال", "FAL Licence Expiry", "فال لائسنس ختم", "FAL लाइसेंस समाप्ति", "FAL লাইসেন্সের মেয়াদ", "Expiration de la licence FAL"),
    "ad_license_number": ("رقم ترخيص الإعلان العقاري", "Real Estate Ad Licence No.", "اشتہار لائسنس نمبر", "विज्ञापन लाइसेंस नंबर", "বিজ্ঞাপন লাইসেন্স নম্বর", "N° de licence d'annonce"),
    "deed_number": ("رقم الصك", "Deed Number", "دستاویز نمبر", "दस्तावेज़ नंबर", "দলিল নম্বর", "Numéro d'acte"),
    "plan_number": ("رقم المخطط", "Plan Number", "پلان نمبر", "प्लान नंबर", "প্ল্যান নম্বর", "Numéro de plan"),
    "property_boundaries": ("حدود العقار", "Property Boundaries", "جائیداد کی حدود", "संपत्ति सीमाएँ", "সম্পত্তির সীমানা", "Limites du bien"),
    "developer_name": ("اسم المطور", "Developer Name", "ڈویلپر کا نام", "डेवलपर का नाम", "ডেভেলপারের নাম", "Nom du promoteur"),
    "motorcycle_type": ("نوع الدراجة", "Motorcycle Type", "موٹر سائیکل قسم", "मोटरसाइकिल प्रकार", "মোটরসাইকেলের ধরন", "Type de moto"),
    "originality": ("الأصالة", "Originality", "اصلیت", "मौलिकता", "মৌলিকতা", "Originalité"),
    "running": ("تعمل", "Running", "چلتی ہے", "चलती है", "চলে", "Roulante"),
    "instrument_type": ("نوع الآلة", "Instrument Type", "آلے کی قسم", "वाद्य प्रकार", "বাদ্যযন্ত্রের ধরন", "Type d'instrument"),
    "salary_period": ("فترة الراتب", "Salary Period", "تنخواہ مدت", "वेतन अवधि", "বেতনের সময়কাল", "Période de salaire"),
    "negotiable": ("قابل للتفاوض", "Negotiable", "قابل گفتگو", "बातचीत योग्य", "আলোচনা সাপেক্ষ", "Négociable"),
}.items()}

# ============================================================================
# Main categories + subcategories: (key, ar, en, ur, hi, bn, fr, icon)
# Order follows the design table. Icons are Lucide names; web+mobile
# registries are generated from here by tools/gen_category_icons.py (6A).
# ============================================================================
_MAIN_DEFS = [
    ("cars", 1, "CarFront", ("السيارات", "Cars", "گاڑیاں", "कारें", "গাড়ি", "Voitures")),
    ("realestate", 2, "House", ("العقار", "Real Estate", "جائیداد", "रियल एस्टेट", "রিয়েল এস্টেট", "Immobilier")),
    ("phones", 3, "Smartphone", ("جوالات وتابلت", "Phones & Tablets", "موبائل و ٹیبلٹ", "फ़ोन और टैबलेट", "ফোন ও ট্যাবলেট", "Téléphones & Tablettes")),
    ("electronics", 4, "Laptop", ("إلكترونيات", "Electronics", "الیکٹرانکس", "इलेक्ट्रॉनिक्स", "ইলেকট্রনিক্স", "Électronique")),
    ("jobs", 5, "Briefcase", ("وظائف", "Jobs", "ملازمتیں", "नौकरियाँ", "চাকরি", "Emplois")),
    ("services", 6, "Wrench", ("خدمات", "Services", "خدمات (سروسز)", "सेवाएँ", "সেবা", "Services")),
    ("furniture", 7, "Sofa", ("الأثاث والمنزل", "Furniture & Home", "فرنیچر و گھر", "फर्नीचर और घर", "আসবাব ও বাড়ি", "Mobilier & Maison")),
    ("livestock", 8, "PawPrint", ("مواشي وحيوانات وطيور", "Livestock, Animals & Birds", "مویشی و جانور", "पशुधन और जानवर", "গবাদিপশু ও প্রাণী", "Bétail & Animaux")),
    ("personal", 9, "ShoppingBag", ("أزياء ومستلزمات شخصية", "Fashion & Personal", "فیشن و ذاتی", "फैशन और व्यक्तिगत", "ফ্যাশন ও ব্যক্তিগত", "Mode & Personnel")),
    ("beauty_health", 10, "HeartPulse", ("صحة وجمال", "Beauty & Health", "خوبصورتی و صحت", "सुंदरता और स्वास्थ्य", "সৌন্দর্য ও স্বাস্থ্য", "Beauté & Santé")),
    ("kids", 11, "Baby", ("أطفال ورضع", "Kids & Babies", "بچے", "बच्चे", "শিশু", "Enfants & Bébés")),
    ("games", 12, "Gamepad2", ("ألعاب إلكترونية", "Video Games", "ویڈیو گیمز", "वीडियो गेम", "ভিডিও গেম", "Jeux vidéo")),
    ("sports", 13, "Dumbbell", ("رياضة ولياقة", "Sports & Fitness", "کھیل و فٹنس", "खेल और फिटनेस", "খেলাধুলা ও ফিটনেস", "Sports & Fitness")),
    ("garden", 14, "Sprout", ("نباتات وحدائق", "Garden & Plants", "باغ و پودے", "बगीचा और पौधे", "বাগান ও গাছ", "Jardin & Plantes")),
    ("books", 15, "BookOpen", ("كتب ودورات", "Books & Courses", "کتابیں و کورسز", "किताबें और पाठ्यक्रम", "বই ও কোর্স", "Livres & Cours")),
    ("food", 16, "UtensilsCrossed", ("أطعمة ومأكولات", "Food", "کھانا", "खाना", "খাবার", "Alimentation")),
    ("business", 17, "Building", ("أعمال ومشاريع", "Business", "کاروبار", "व्यापार", "ব্যবসা", "Affaires")),
    ("equipment", 18, "Forklift", ("معدات وآليات", "Equipment & Machinery", "آلات و مشینری", "उपकरण और मशीनरी", "যন্ত্রপাতি", "Équipements & Machines")),
    ("tickets_events", 19, "Ticket", ("تذاكر وفعاليات", "Tickets & Events", "ٹکٹ و تقریبات", "टिकट और कार्यक्रम", "টিকিট ও ইভেন্ট", "Billets & Événements")),
    ("auctions", 20, "Gavel", ("مزادات", "Auctions", "نیلامیاں", "नीलामी", "নিলাম", "Enchères")),
    ("all", 99, "Shapes", ("كل الفئات", "All categories", "تمام زمرے", "सभी श्रेणियाँ", "সমস্ত বিভাগ", "Toutes les catégories")),
]

_SUB_DEFS = {
    "cars": [
        ("cars_used", "سيارات مستعملة", "Used Cars", "استعمال شدہ گاڑیاں", "इस्तेमाल की गई कारें", "ব্যবহৃত গাড়ি", "Voitures d'occasion", "Car"),
        ("cars_new", "سيارات جديدة", "New Cars", "نئی گاڑیاں", "नई कारें", "নতুন গাড়ি", "Voitures neuves", "CarFront"),
        ("motorcycles", "دراجات نارية", "Motorcycles", "موٹر سائیکلیں", "मोटरसाइकिल", "মোটরসাইকেল", "Motos", "Bike"),
        ("boats", "قوارب ويخوت", "Boats & Yachts", "کشتیاں", "नावें", "নৌকা", "Bateaux", "Sailboat"),
        ("trucks", "شاحنات ومعدات ثقيلة", "Trucks & Heavy", "ٹرک", "ट्रक", "ট্রাক", "Camions", "Truck"),
        ("spare_parts", "قطع غيار", "Spare Parts", "اسپیئر پارٹس", "स्पेयर पार्ट्स", "যন্ত্রাংশ", "Pièces détachées", "Cog"),
        ("accessories", "إكسسوارات السيارات", "Car Accessories", "کار لوازمات", "कार एक्सेसरीज़", "গাড়ির আনুষাঙ্গিক", "Accessoires auto", "Sparkles"),
        ("car_services", "خدمات السيارات", "Car Services", "کار سروسز", "कार सेवाएँ", "গাড়ি সেবা", "Services auto", "Wrench"),
        ("plates", "لوحات مميزة", "Plates", "نمبر پلیٹس", "नंबर प्लेट", "নম্বর প্লেট", "Plaques", "RectangleHorizontal"),
        ("car_rental", "تأجير سيارات", "Car Rental", "کار کرایہ", "कार किराया", "গাড়ি ভাড়া", "Location de voitures", "KeyRound"),
        ("tuk_tuk", "تكاتك", "Tuk-Tuks", "رکشے", "टुक-टुक", "টুকটুক", "Tuk-tuks", "CarTaxiFront"),
        ("damaged_scrap", "مصدومة وتشليح", "Damaged & Scrap", "خراب و اسکریپ", "क्षतिग्रस्त और स्क्रैप", "ক্ষতিগ্রস্ত ও স্ক্র্যাপ", "Accidentées & Épaves", "Car"),
        ("classic_cars", "سيارات تراثية وكلاسيك", "Classic Cars", "کلاسک گاڑیاں", "क्लासिक कारें", "ক্লাসিক গাড়ি", "Voitures de collection", "CarFront"),
        ("tires_batteries", "كاوتش وبطاريات وزيوت", "Tires, Batteries & Oils", "ٹائر، بیٹریاں و تیل", "टायर, बैटरी और तेल", "টায়ার, ব্যাটারি ও তেল", "Pneus, Batteries & Huiles", "CircleDot"),
        ("caravans_trailers", "كرفانات ومقطورات", "Caravans & Trailers", "کاروان و ٹریلرز", "कारवां और ट्रेलर", "ক্যারাভান ও ট্রেলার", "Caravanes & Remorques", "Caravan"),
    ],
    "realestate": [
        ("apartment", "شقق", "Apartments", "اپارٹمنٹس", "अपार्टमेंट", "অ্যাপার্টমেন্ট", "Appartements", "Building"),
        ("villa", "فلل", "Villas", "ولاز", "विला", "ভিলা", "Villas", "Home"),
        ("duplex_townhouse", "دوبلكس وتاون هاوس", "Duplex & Townhouse", "ڈوپلیکس", "डुप्लेक्स", "ডুপ্লেক্স", "Duplex", "HousePlus"),
        ("floor", "أدوار", "Floors", "منزلیں", "मंज़िलें", "তলা", "Étages", "Layers"),
        ("house", "بيوت", "Houses", "گھر", "घर", "বাড়ি", "Maisons", "House"),
        ("room", "غرف", "Rooms", "کمرے", "कमरे", "ঘর", "Chambres", "DoorOpen"),
        ("land", "أراضي", "Land", "زمینیں", "ज़मीन", "জমি", "Terrains", "Map"),
        ("building", "عمائر", "Buildings", "عمارتیں", "इमारतें", "ভবন", "Immeubles", "Building2"),
        ("shop", "محلات", "Shops", "دکانیں", "दुकानें", "দোকান", "Boutiques", "Store"),
        ("office", "مكاتب", "Offices", "آفسز", "कार्यालय", "অফিস", "Bureaux", "Briefcase"),
        ("warehouse", "مستودعات", "Warehouses", "گودام", "गोदाम", "গুদাম", "Entrepôts", "Warehouse"),
        ("resthouse", "استراحات", "Rest Houses", "آرام گاہیں", "विश्राम गृह", "বিশ্রামাগার", "Maisons de repos", "Palmtree"),
        ("farm", "مزارع", "Farms", "فارمز", "खेत", "খামার", "Fermes", "Tractor"),
        ("chalet", "شاليهات", "Chalets", "شیلے", "शैले", "শ্যালে", "Chalets", "Palmtree"),
        ("compound_unit", "وحدات كمباوند", "Compound Units", "کمپاؤنڈ یونٹس", "कंपाउंड इकाइयाँ", "কম্পাউন্ড ইউনিট", "Unités en compound", "Fence"),
        ("penthouse", "بنتهاوس", "Penthouses", "پینٹ ہاؤس", "पेंटहाउस", "পেন্টহাউস", "Penthouses", "Building"),
        ("studio", "استوديو", "Studios", "اسٹوڈیو", "स्टूडियो", "স্টুডিও", "Studios", "DoorOpen"),
        ("twin_house", "توين هاوس", "Twin Houses", "ٹوئن ہاؤس", "ट्विन हाउस", "টুইন হাউস", "Twin Houses", "HousePlus"),
        ("hotel_apartment", "شقق فندقية", "Hotel Apartments", "ہوٹل اپارٹمنٹس", "होटल अपार्टमेंट", "হোটেল অ্যাপার্টমেন্ট", "Appartements hôteliers", "Building2"),
        ("clinic", "عيادات", "Clinics", "کلینکس", "क्लिनिक", "ক্লিনিক", "Cliniques", "Stethoscope"),
        ("showroom", "معارض", "Showrooms", "شورومز", "शोरूम", "শোরুম", "Showrooms", "Store"),
    ],
    "phones": [
        ("smartphones", "هواتف ذكية", "Smartphones", "اسمارٹ فونز", "स्मार्टफोन", "স্মার্টফোন", "Smartphones", "Smartphone"),
        ("tablets", "تابلت", "Tablets", "ٹیبلٹس", "टैबलेट", "ট্যাবলেট", "Tablettes", "Tablet"),
        ("smart_watches", "ساعات ذكية", "Smart Watches", "اسمارٹ واچز", "स्मार्ट वॉच", "স্মার্ট ওয়াচ", "Montres connectées", "Watch"),
        ("phone_accessories", "إكسسوارات الجوال", "Phone Accessories", "موبائل لوازمات", "फ़ोन एक्सेसरीज़", "ফোনের আনুষাঙ্গিক", "Accessoires téléphone", "Headphones"),
        ("phone_numbers", "أرقام مميزة", "Special Numbers", "خصوصی نمبرز", "विशेष नंबर", "বিশেষ নম্বর", "Numéros spéciaux", "Hash"),
    ],
    "electronics": [
        ("laptops", "حاسبات محمولة", "Laptops", "لیپ ٹاپس", "लैपटॉप", "ল্যাপটপ", "Ordinateurs portables", "Laptop"),
        ("desktops", "حاسبات مكتبية", "Desktops", "ڈیسک ٹاپس", "डेस्कटॉप", "ডেস্কটপ", "Ordinateurs de bureau", "Monitor"),
        ("monitors", "شاشات", "Monitors", "مانیٹرز", "मॉनिटर", "মনিটর", "Écrans", "MonitorDot"),
        ("tv", "تلفزيونات", "TVs", "ٹی وی", "टीवी", "টিভি", "Téléviseurs", "Tv"),
        ("audio", "صوتيات وسماعات", "Audio", "آڈیو", "ऑडियो", "অডিও", "Audio", "Speaker"),
        ("cameras", "كاميرات", "Cameras", "کیمرے", "कैमरे", "ক্যামেরা", "Appareils photo", "Camera"),
        ("appliances", "أجهزة منزلية", "Home Appliances", "گھریلو آلات", "घरेलू उपकरण", "গৃহস্থালি যন্ত্র", "Électroménager", "Refrigerator"),
        ("ac_cooling", "مكيفات وتبريد", "AC & Cooling", "اے سی و کولنگ", "एसी और कूलिंग", "এসি ও শীতলীকরণ", "Climatisation", "Snowflake"),
        ("networking", "شبكات واتصالات", "Networking", "نیٹ ورکنگ", "नेटवर्किंग", "নেটওয়ার্কিং", "Réseau", "Wifi"),
        ("printers", "طابعات", "Printers", "پرنٹرز", "प्रिंटर", "প্রিন্টার", "Imprimantes", "Printer"),
        ("musical_instruments", "آلات موسيقية", "Musical Instruments", "موسیقی کے آلات", "वाद्य यंत्र", "বাদ্যযন্ত্র", "Instruments de musique", "Music"),
    ],
    # Phase 4 slice 4J-1: professional sectors (incl. trades/crafts).
    # Intent (offer/seeker) is post_type, never a subcategory.
    "jobs": [
        ("sales_retail", "مبيعات وتجزئة", "Sales & Retail", "سیلز و ریٹیل", "बिक्री और खुदरा", "বিক্রয় ও খুচরা", "Ventes & Commerce", "ShoppingBag"),
        ("customer_service", "خدمة عملاء وكول سنتر", "Customer Service & Call Center", "کسٹمر سروس و کال سینٹر", "ग्राहक सेवा और कॉल सेंटर", "গ্রাহক সেবা ও কল সেন্টার", "Service client & Centre d'appels", "Headphones"),
        ("admin_secretarial", "إدارة وسكرتارية", "Admin & Secretarial", "انتظامی و سیکرٹری", "प्रशासन और सचिवालय", "প্রশাসন ও সচিবালয়", "Administration & Secrétariat", "ClipboardList"),
        ("accounting_finance", "محاسبة ومالية وبنوك", "Accounting, Finance & Banking", "اکاؤنٹنگ، مالیات و بینک", "लेखा, वित्त और बैंकिंग", "হিসাব, অর্থ ও ব্যাংকিং", "Comptabilité, Finance & Banque", "Calculator"),
        ("marketing_media_design", "تسويق وإعلام وتصميم", "Marketing, Media & Design", "مارکیٹنگ، میڈیا و ڈیزائن", "मार्केटिंग, मीडिया और डिज़ाइन", "মার্কেটিং, মিডিয়া ও ডিজাইন", "Marketing, Médias & Design", "Megaphone"),
        ("it_software", "تقنية معلومات وبرمجة", "IT & Software", "آئی ٹی و سافٹ ویئر", "आईटी और सॉफ़्टवेयर", "আইটি ও সফটওয়্যার", "Informatique & Logiciel", "Laptop"),
        ("engineering_construction", "هندسة ومقاولات", "Engineering & Construction", "انجینئرنگ و تعمیرات", "इंजीनियरिंग और निर्माण", "ইঞ্জিনিয়ারিং ও নির্মাণ", "Ingénierie & Construction", "HardHat"),
        ("medical_healthcare", "طب وتمريض وصيدلة", "Medical, Nursing & Pharmacy", "طبی، نرسنگ و فارمیسی", "चिकित्सा, नर्सिंग और फार्मेसी", "চিকিৎসা, নার্সিং ও ফার্মেসি", "Médical, Soins & Pharmacie", "Stethoscope"),
        ("education_training", "تعليم وتدريب", "Education & Training", "تعلیم و تربیت", "शिक्षा और प्रशिक्षण", "শিক্ষা ও প্রশিক্ষণ", "Éducation & Formation", "GraduationCap"),
        ("hospitality_restaurants", "فندقة ومطاعم وكافيهات", "Hospitality, Restaurants & Cafés", "مہمان نوازی، ریستوران و کیفے", "आतिथ्य, रेस्तरां और कैफ़े", "আতিথেয়তা, রেস্তোরাঁ ও ক্যাফে", "Hôtellerie, Restaurants & Cafés", "UtensilsCrossed"),
        ("drivers_logistics", "سائقون وتوصيل ولوجستيات", "Drivers, Delivery & Logistics", "ڈرائیور، ڈیلیوری و لاجسٹکس", "चालक, डिलीवरी और लॉजिस्टिक्स", "চালক, ডেলিভারি ও লজিস্টিকস", "Chauffeurs, Livraison & Logistique", "Truck"),
        ("technicians_crafts", "فنيون وحرفيون وصيانة", "Technicians, Crafts & Maintenance", "ٹیکنیشن، دستکار و دیکھ بھال", "तकनीशियन, शिल्प और रखरखाव", "টেকনিশিয়ান, কারিগর ও রক্ষণাবেক্ষণ", "Techniciens, Artisans & Maintenance", "Wrench"),
        ("labor_production", "عمالة وإنتاج ومصانع", "Labor, Production & Factories", "مزدوری، پیداوار و فیکٹریاں", "श्रम, उत्पादन और कारखाने", "শ্রম, উৎপাদন ও কারখানা", "Main-d'œuvre, Production & Usines", "Factory"),
        ("security_guards", "أمن وحراسة", "Security & Guards", "سیکیورٹی و گارڈز", "सुरक्षा और गार्ड", "নিরাপত্তা ও প্রহরী", "Sécurité & Gardiennage", "ShieldCheck"),
        ("human_resources", "موارد بشرية", "Human Resources", "انسانی وسائل", "मानव संसाधन", "মানবসম্পদ", "Ressources humaines", "Users"),
        ("legal", "قانون ومحاماة", "Legal & Law", "قانون و وکالت", "कानून और वकालत", "আইন ও ওকালতি", "Juridique & Droit", "Scale"),
        ("realestate_jobs", "وظائف عقارية", "Real Estate Jobs", "رئیل اسٹیٹ ملازمتیں", "रियल एस्टेट नौकरियाँ", "রিয়েল এস্টেট চাকরি", "Emplois immobiliers", "Building2"),
        ("automotive_mechanics", "سيارات وميكانيكا", "Automotive & Mechanics", "آٹوموٹو و میکینکس", "ऑटोमोटिव और मैकेनिक्स", "অটোমোটিভ ও মেকানিক্স", "Automobile & Mécanique", "Cog"),
        ("beauty_care", "تجميل وعناية", "Beauty & Care", "خوبصورتی و نگہداشت", "सौंदर्य और देखभाल", "সৌন্দর্য ও যত্ন", "Beauté & Soins", "Sparkles"),
        ("agriculture", "زراعة", "Agriculture", "زراعت", "कृषि", "কৃষি", "Agriculture", "Sprout"),
        ("domestic_care", "خدمة منزلية ورعاية", "Domestic Service & Care", "گھریلو خدمت و نگہداشت", "घरेलू सेवा और देखभाल", "গৃহসেবা ও যত্ন", "Service domestique & Soins", "HeartHandshake"),
        ("general_jobs", "وظائف عامة وأخرى", "General & Other Jobs", "عام و دیگر ملازمتیں", "सामान्य और अन्य नौकरियाँ", "সাধারণ ও অন্যান্য চাকরি", "Emplois généraux & autres", "Briefcase"),
    ],
    "services": [
        ("plumbing", "سباكة", "Plumbing", "پلمبنگ", "नलसाज़ी", "প্লাম্বিং", "Plomberie", "Wrench"),
        ("electrical", "كهرباء", "Electrical", "بجلی", "बिजली", "বিদ্যুৎ", "Électricité", "Zap"),
        ("ac", "تكييف وتبريد", "AC & Cooling", "اے سی و کولنگ", "एसी और कूलिंग", "এসি ও শীতলীকরণ", "Climatisation", "Snowflake"),
        ("cleaning", "نظافة", "Cleaning", "صفائی", "सफाई", "পরিষ্কার", "Nettoyage", "Sparkles"),
        ("pest_control", "مكافحة حشرات", "Pest Control", "کیڑے کنٹرول", "कीट नियंत्रण", "কীটপতঙ্গ নিয়ন্ত্রণ", "Désinsectisation", "Bug"),
        ("moving", "نقل عفش", "Moving", "منتقلی", "मूविंग", "স্থানান্তর", "Déménagement", "Truck"),
        ("drivers", "سائقين", "Drivers", "ڈرائیورز", "ड्राइवर", "চালক", "Chauffeurs", "Car"),
        ("delivery", "توصيل ونقل", "Delivery", "ڈلیوری", "डिलीवरी", "ডেলিভারি", "Livraison", "Package"),
        ("construction", "بناء وترميم", "Construction & Renovation", "تعمیر و مرمت", "निर्माण और नवीनीकरण", "নির্মাণ ও সংস্কার", "Construction", "HardHat"),
        ("painting", "دهانات", "Painting", "پینٹنگ", "पेंटिंग", "রঙ করা", "Peinture", "PaintRoller"),
        ("carpentry", "نجارة", "Carpentry", "بڑھئی", "बढ़ईगीरी", "ছুতার", "Menuiserie", "Hammer"),
        ("insulation_waterproofing", "عزل وعوازل", "Insulation & Waterproofing", "انسولیشن", "इन्सुलेशन", "ইনসুলেশন", "Isolation", "Shield"),
        ("domestic_workers", "عمالة منزلية", "Domestic Workers", "گھریلو ملازمین", "घरेलू कर्मचारी", "গৃহকর্মী", "Employés de maison", "Home"),
        ("tutoring", "تدريس خصوصي", "Tutoring", "ٹیوشن", "ट्यूशन", "টিউশন", "Tutorat", "GraduationCap"),
        ("beauty", "تجميل", "Beauty", "بیوٹی", "ब्यूटी", "সৌন্দর্য", "Beauté", "Scissors"),
        ("events", "تنظيم فعاليات", "Events", "تقریبات", "इवेंट्स", "ইভেন্ট", "Événements", "PartyPopper"),
        ("tech_support", "صيانة كمبيوتر وأجهزة", "Tech Support", "ٹیک سپورٹ", "तकनीकी सहायता", "টেক সাপোর্ট", "Support technique", "MonitorCog"),
        ("digital_marketing_design", "تسويق وتصميم رقمي", "Digital Marketing & Design", "ڈیجیٹل مارکیٹنگ و ڈیزائن", "डिजिटल मार्केटिंग और डिज़ाइन", "ডিজিটাল মার্কেটিং ও ডিজাইন", "Marketing & Design digital", "Megaphone"),
        ("gardening", "بستنة", "Gardening", "باغبانی", "बागवानी", "বাগান", "Jardinage", "Leaf"),
        ("legal_accounting", "قانون ومحاسبة", "Legal & Accounting", "قانون و اکاؤنٹنگ", "विधि और लेखा", "আইন ও হিসাব", "Juridique & Comptabilité", "Scale"),
        ("car_transport", "نقل سيارات", "Car Transport", "کار نقل و حمل", "कार परिवहन", "গাড়ি পরিবহন", "Transport de voitures", "CarTaxiFront"),
        ("business_services", "خدمات شركات", "Business Services", "کاروباری خدمات", "व्यावसायिक सेवाएँ", "ব্যবসায়িক সেবা", "Services aux entreprises", "Briefcase"),
        ("photography_video", "تصوير وفيديو", "Photography & Video", "فوٹوگرافی و ویڈیو", "फोटोग्राफी और वीडियो", "ফটোগ্রাফি ও ভিডিও", "Photo & Vidéo", "Camera"),
        ("appliance_repair", "صيانة أجهزة منزلية", "Appliance Repair", "آلات کی مرمت", "उपकरण मरम्मत", "যন্ত্র মেরামত", "Réparation d'électroménager", "Wrench"),
        ("tailoring", "خياطة وتفصيل", "Tailoring", "سلائی", "सिलाई", "সেলাই", "Couture", "Scissors"),
        ("translation", "ترجمة", "Translation", "ترجمہ", "अनुवाद", "অনুবাদ", "Traduction", "Languages"),
        ("consulting", "استشارات", "Consulting", "مشاورت", "परामर्श", "পরামর্শ", "Conseil", "Lightbulb"),
        ("health_wellness", "صحة وعافية", "Health & Wellness", "صحت و تندرستی", "स्वास्थ्य और कल्याण", "স্বাস্থ্য ও সুস্থতা", "Santé & Bien-être", "Heart"),
    ],
    "furniture": [
        ("majlis_sofas", "مجالس وكنب", "Majlis & Sofas", "مجلس و صوفے", "मजलिस और सोफा", "মজলিস ও সোফা", "Majlis & Canapés", "Sofa"),
        ("bedroom", "غرف نوم", "Bedroom", "بیڈ روم", "बेडरूम", "শয়নকক্ষ", "Chambre", "BedDouble"),
        ("tables_chairs", "طاولات وكراسي", "Tables & Chairs", "میز و کرسیاں", "मेज़ और कुर्सियाँ", "টেবিল ও চেয়ার", "Tables & Chaises", "Table"),
        ("wardrobes", "خزائن", "Wardrobes", "الماریاں", "अलमारी", "আলমারি", "Armoires", "DoorClosed"),
        ("kitchen", "أثاث مطبخ", "Kitchen Furniture", "کچن فرنیچر", "रसोई फर्नीचर", "রান্নাঘরের আসবাব", "Mobilier de cuisine", "UtensilsCrossed"),
        ("decor_antiques", "تحف وديكور", "Decor & Antiques", "ڈیکور و نوادرات", "सजावट और प्राचीन", "সাজসজ্জা ও প্রাচীন", "Décor & Antiquités", "Lamp"),
        ("carpets_curtains", "سجاد وستائر", "Carpets & Curtains", "قالین و پردے", "कालीन और पर्दे", "কার্পেট ও পর্দা", "Tapis & Rideaux", "Blinds"),
        ("office_furniture", "أثاث مكتبي", "Office Furniture", "آفس فرنیچر", "ऑफिस फर्नीचर", "অফিস আসবাব", "Mobilier de bureau", "Armchair"),
        ("children_furniture", "أثاث أطفال", "Kids Furniture", "بچوں کا فرنیچر", "बच्चों का फर्नीचर", "শিশু আসবাব", "Mobilier enfant", "Baby"),
        ("outdoor", "أثاث خارجي", "Outdoor Furniture", "بیرونی فرنیچر", "बाहरी फर्नीचर", "বাইরের আসবাব", "Mobilier extérieur", "Sun"),
        ("lighting", "إضاءة وثريات", "Lighting & Chandeliers", "روشنی و فانوس", "रोशनी और झूमर", "আলো ও ঝাড়বাতি", "Éclairage & Lustres", "Lamp"),
        ("home_accessories", "مستلزمات منزل ومطبخ", "Home & Kitchen Accessories", "گھر و کچن لوازمات", "घर और रसोई सामान", "ঘর ও রান্নাঘরের সামগ্রী", "Accessoires maison & cuisine", "UtensilsCrossed"),
    ],
    "livestock": [
        ("camels", "إبل", "Camels", "اونٹ", "ऊँट", "উট", "Chameaux", "PawPrint"),
        ("horses", "خيل", "Horses", "گھوڑے", "घोड़े", "ঘোড়া", "Chevaux", "PawPrint"),
        ("sheep_goats", "غنم وماعز", "Sheep & Goats", "بھیڑ بکریاں", "भेड़ बकरी", "ভেড়া ছাগল", "Moutons & Chèvres", "PawPrint"),
        ("cattle", "أبقار", "Cattle", "گائے", "गाय", "গরু", "Bovins", "Beef"),
        ("buffalo", "جاموس", "Buffalo", "بھینس", "भैंस", "মহিষ", "Buffles", "Beef"),
        ("birds_poultry", "طيور ودواجن", "Birds & Poultry", "پرندے و مرغیاں", "पक्षी और मुर्गियाँ", "পাখি ও হাঁস-মুরগি", "Oiseaux & Volailles", "Bird"),
        ("falcons", "صقور", "Falcons", "باز", "बाज़", "বাজপাখি", "Faucons", "Bird"),
        ("cats", "قطط", "Cats", "بلیاں", "बिल्लियाँ", "বিড়াল", "Chats", "Cat"),
        ("dogs", "كلاب", "Dogs", "کتے", "कुत्ते", "কুকুর", "Chiens", "Dog"),
        ("fish", "أسماك", "Fish", "مچھلی", "मछली", "মাছ", "Poissons", "Fish"),
        ("rabbits_small", "أرانب وحيوانات صغيرة", "Rabbits & Small Animals", "خرگوش", "खरगोश", "খরগোশ", "Lapins", "Rabbit"),
        ("supplies_feed", "مستلزمات وأعلاف", "Supplies & Feed", "لوازمات و چارہ", "आपूर्ति और चारा", "সরবরাহ ও খাদ্য", "Fournitures & Aliments", "Package"),
        ("turtles", "سلاحف", "Turtles", "کچھوے", "कछुए", "কচ্ছপ", "Tortues", "Turtle"),
    ],
    "personal": [
        ("men_clothes", "ملابس رجالية", "Men's Clothing", "مردانہ کپڑے", "पुरुषों के कपड़े", "পুরুষ পোশাক", "Vêtements hommes", "Shirt"),
        ("women_clothes", "ملابس نسائية", "Women's Clothing", "خواتین کے کپڑے", "महिलाओं के कपड़े", "মহিলা পোশাক", "Vêtements femmes", "Shirt"),
        ("kids_clothes", "ملابس أطفال", "Kids' Clothing", "بچوں کے کپڑے", "बच्चों के कपड़े", "শিশু পোশাক", "Vêtements enfants", "Baby"),
        ("shoes", "أحذية", "Shoes", "جوتے", "जूते", "জুতা", "Chaussures", "Footprints"),
        ("bags", "حقائب", "Bags", "بیگز", "बैग", "ব্যাগ", "Sacs", "ShoppingBag"),
        ("watches", "ساعات", "Watches", "گھڑیاں", "घड़ियाँ", "ঘড়ি", "Montres", "Watch"),
        ("jewelry", "مجوهرات", "Jewelry", "زیورات", "गहने", "গহনা", "Bijoux", "Gem"),
        ("glasses", "نظارات", "Glasses", "عینکیں", "चश्मा", "চশমা", "Lunettes", "Glasses"),
        ("collectibles", "مقتنيات", "Collectibles", "جمع اشیاء", "संग्रह", "সংগ্রহ", "Collections", "Archive"),
    ],
    "beauty_health": [
        ("perfumes", "عطور", "Perfumes", "عطر", "इत्र", "সুগন্ধি", "Parfums", "Sparkles"),
        ("cosmetics", "مستحضرات تجميل", "Cosmetics", "کاسمیٹکس", "कॉस्मेटिक्स", "কসমেটিকস", "Cosmétiques", "Brush"),
        ("skincare", "العناية بالبشرة", "Skincare", "جلد کی دیکھ بھال", "त्वचा देखभाल", "ত্বকের যত্ন", "Soins de la peau", "Droplet"),
        ("haircare", "العناية بالشعر", "Haircare", "بالوں کی دیکھ بھال", "बाल देखभाल", "চুলের যত্ন", "Soins capillaires", "Scissors"),
        ("health_supplements", "مكملات غذائية", "Health Supplements", "غذائی سپلیمنٹس", "पूरक आहार", "সাপ্লিমেন্ট", "Compléments", "Pill"),
        ("medical_equipment", "أجهزة طبية", "Medical Equipment", "طبی آلات", "चिकित्सा उपकरण", "চিকিৎসা যন্ত্র", "Équipement médical", "Stethoscope"),
    ],
    "kids": [
        ("baby_gear", "مستلزمات رضع", "Baby Gear", "بچوں کا سامان", "बच्चों का सामान", "শিশুর সামগ্রী", "Équipement bébé", "Baby"),
        ("strollers_seats", "عربات وكراسي أطفال", "Strollers & Seats", "اسٹرولرز", "स्ट्रॉलर", "স্ট্রলার", "Poussettes & Sièges", "Baby"),
        ("kids_toys", "ألعاب أطفال", "Kids Toys", "کھلونے", "खिलौने", "খেলনা", "Jouets", "Blocks"),
        ("kids_furniture", "أثاث أطفال", "Kids Furniture", "بچوں کا فرنیچر", "बच्चों का फर्नीचर", "শিশু আসবাব", "Mobilier enfant", "BedSingle"),
        ("school_supplies", "مستلزمات مدرسية", "School Supplies", "اسکول سامان", "स्कूल सामान", "স্কুল সামগ্রী", "Fournitures scolaires", "Backpack"),
        ("kids_bikes", "دراجات أطفال", "Kids Bikes", "بچوں کی سائیکلیں", "बच्चों की साइकिल", "শিশুদের সাইকেল", "Vélos enfants", "Bike"),
        ("baby_clothes", "ملابس رضع", "Baby Clothes", "بچوں کے کپڑے", "शिशु कपड़े", "শিশুর পোশাক", "Vêtements bébé", "Baby"),
    ],
    "games": [
        ("consoles", "أجهزة ألعاب", "Consoles", "گیم کنسولز", "गेम कंसोल", "গেম কনসোল", "Consoles", "Gamepad2"),
        ("video_games", "ألعاب فيديو", "Video Games", "ویڈیو گیمز", "वीडियो गेम", "ভিডিও গেম", "Jeux vidéo", "Disc3"),
        ("gaming_accessories", "ملحقات ألعاب", "Gaming Accessories", "گیمنگ لوازمات", "गेमिंग एक्सेसरीज़", "গেমিং আনুষাঙ্গিক", "Accessoires gaming", "Joystick"),
        ("game_cards", "بطاقات ألعاب", "Game Cards", "گیم کارڈز", "गेम कार्ड", "গেম কার্ড", "Cartes de jeux", "CreditCard"),
        ("board_games", "ألعاب طاولة", "Board Games", "بورڈ گیمز", "बोर्ड गेम", "বোর্ড গেম", "Jeux de société", "Dices"),
    ],
    "sports": [
        ("fitness_equipment", "أجهزة لياقة", "Fitness Equipment", "فٹنس آلات", "फिटनेस उपकरण", "ফিটনেস যন্ত্র", "Équipement fitness", "Dumbbell"),
        ("bicycles", "دراجات هوائية", "Bicycles", "سائیکلیں", "साइकिल", "সাইকেল", "Vélos", "Bike"),
        ("outdoor_camping", "تخييم ورحلات", "Outdoor & Camping", "آؤٹ ڈور و کیمپنگ", "आउटडोर और कैंपिंग", "আউটডোর ও ক্যাম্পিং", "Plein air & Camping", "Tent"),
        ("hunting_fishing", "صيد ورحلات", "Hunting & Fishing", "شکار و ماہی گیری", "शिकार और मछली", "শিকার ও মাছ ধরা", "Chasse & Pêche", "Fish"),
        ("team_sports", "رياضات جماعية", "Team Sports", "ٹیم کھیل", "टीम खेल", "টিম খেলা", "Sports d'équipe", "Trophy"),
        ("sports_clothing", "ملابس رياضية", "Sports Clothing", "کھیلوں کے کپڑے", "खेल कपड़े", "খেলার পোশাক", "Vêtements de sport", "Shirt"),
        ("e_bikes_scooters", "دراجات وسكوترات كهربائية", "E-Bikes & Scooters", "الیکٹرک سائیکلیں و اسکوٹر", "ई-बाइक और स्कूटर", "ই-বাইক ও স্কুটার", "Vélos & Trottinettes électriques", "Zap"),
    ],
    "garden": [
        ("plants", "نباتات", "Plants", "پودے", "पौधे", "গাছ", "Plantes", "Leaf"),
        ("seeds_soil", "بذور وتربة", "Seeds & Soil", "بیج و مٹی", "बीज और मिट्टी", "বীজ ও মাটি", "Graines & Terre", "Sprout"),
        ("garden_tools", "أدوات حدائق", "Garden Tools", "باغ کے اوزار", "बगीचे के औज़ार", "বাগানের সরঞ্জাম", "Outils de jardin", "Shovel"),
        ("irrigation", "أنظمة ري", "Irrigation", "آبپاشی نظام", "सिंचाई", "সেচ", "Irrigation", "Droplets"),
        ("outdoor_furniture", "أثاث حدائق", "Garden Furniture", "باغ فرنیچر", "बगीचा फर्नीचर", "বাগানের আসবাব", "Mobilier de jardin", "Armchair"),
    ],
    "books": [
        ("academic", "كتب دراسية وجامعية", "Academic Books", "تعلیمی کتابیں", "अकादमिक किताबें", "একাডেমিক বই", "Livres académiques", "BookOpen"),
        ("schoolbooks", "كتب مدرسية", "Schoolbooks", "اسکول کتابیں", "स्कूल किताबें", "স্কুল বই", "Manuels scolaires", "Book"),
        ("religious", "كتب دينية", "Religious Books", "مذہبی کتابیں", "धार्मिक किताबें", "ধর্মীয় বই", "Livres religieux", "BookMarked"),
        ("novels_literature", "روايات وأدب", "Novels & Literature", "ناولز و ادب", "उपन्यास और साहित्य", "উপন্যাস ও সাহিত্য", "Romans & Littérature", "BookHeart"),
        ("children_books", "كتب أطفال", "Children Books", "بچوں کی کتابیں", "बच्चों की किताबें", "শিশুদের বই", "Livres enfants", "BookOpen"),
        ("magazines", "مجلات", "Magazines", "میگزین", "पत्रिकाएँ", "ম্যাগাজিন", "Magazines", "Newspaper"),
        ("online_courses", "دورات أونلاين", "Online Courses", "آن لائن کورسز", "ऑनलाइन पाठ्यक्रम", "অনলাইন কোর্স", "Cours en ligne", "MonitorPlay"),
        ("tutoring_courses", "دورات تدريبية", "Training Courses", "تربیتی کورسز", "प्रशिक्षण पाठ्यक्रम", "প্রশিক্ষণ কোর্স", "Formations", "GraduationCap"),
        ("stationery", "قرطاسية ومستلزمات مكتبية", "Stationery & Office Supplies", "اسٹیشنری و آفس سامان", "स्टेशनरी और कार्यालय सामान", "স্টেশনারি ও অফিস সামগ্রী", "Papeterie & Fournitures de bureau", "PenLine"),
    ],
    "food": [
        ("homemade", "أكلات منزلية", "Homemade Food", "گھریلو کھانا", "घर का खाना", "ঘরোয়া খাবার", "Fait maison", "ChefHat"),
        ("sweets", "حلويات", "Sweets", "مٹھائیاں", "मिठाई", "মিষ্টি", "Douceurs", "CakeSlice"),
        ("honey_dates", "عسل وتمور", "Honey & Dates", "شہد و کھجوریں", "शहद और खजूर", "মধু ও খেজুর", "Miel & Dattes", "Hexagon"),
        ("groceries", "بقالة وخضار", "Groceries", "کریانہ", "किराना", "মুদি", "Épicerie", "ShoppingBasket"),
        ("coffee_tea", "قهوة وشاي", "Coffee & Tea", "کافی و چائے", "कॉफ़ी और चाय", "কফি ও চা", "Café & Thé", "Coffee"),
        ("catering", "ضيافة ومناسبات", "Catering", "کیٹرنگ", "केटरिंग", "ক্যাটারিং", "Traiteur", "UtensilsCrossed"),
        ("fresh_produce", "خضار وفواكه طازجة", "Fresh Produce", "تازہ سبزیاں و پھل", "ताज़ी सब्ज़ियाँ और फल", "তাজা সবজি ও ফল", "Fruits & Légumes frais", "Apple"),
    ],
    "business": [
        ("shops_for_sale", "محلات للبيع", "Shops for Sale", "دکانیں برائے فروخت", "बिक्री के लिए दुकानें", "বিক্রয়ের দোকান", "Commerces à vendre", "Store"),
        ("company_assets", "أصول شركات", "Company Assets", "کمپنی اثاثے", "कंपनी संपत्ति", "কোম্পানির সম্পদ", "Actifs d'entreprise", "Building"),
        ("investment_partnership", "استثمار وشراكة", "Investment & Partnership", "سرمایہ کاری و شراکت", "निवेश और साझेदारी", "বিনিয়োগ ও অংশীদারিত্ব", "Investissement & Partenariat", "TrendingUp"),
        ("franchises", "امتياز تجاري", "Franchises", "فرنچائز", "फ्रेंचाइज़ी", "ফ্র্যাঞ্চাইজি", "Franchises", "Network"),
        ("commercial_licenses", "تراخيص تجارية", "Commercial Licenses", "تجارتی لائسنس", "वाणिज्यिक लाइसेंस", "বাণিজ্যিক লাইসেন্স", "Licences commerciales", "FileBadge"),
    ],
    "equipment": [
        ("construction_equipment", "معدات بناء", "Construction Equipment", "تعمیراتی آلات", "निर्माण उपकरण", "নির্মাণ যন্ত্র", "Équipement de construction", "HardHat"),
        ("agri_equipment", "معدات زراعية", "Agricultural Equipment", "زرعی آلات", "कृषि उपकरण", "কৃষি যন্ত্র", "Équipement agricole", "Tractor"),
        ("generators", "مولدات", "Generators", "جنریٹرز", "जनरेटर", "জেনারেটর", "Générateurs", "Zap"),
        ("industrial", "معدات صناعية", "Industrial Equipment", "صنعتی آلات", "औद्योगिक उपकरण", "শিল্প যন্ত্র", "Équipement industriel", "Factory"),
        ("tools_workshop", "أدوات وورش", "Tools & Workshop", "اوزار و ورکشاپ", "औज़ार और वर्कशॉप", "সরঞ্জাম ও ওয়ার্কশপ", "Outils & Atelier", "Wrench"),
        ("restaurant_equipment", "معدات مطاعم وكافيهات", "Restaurant & Café Equipment", "ریستوران آلات", "रेस्तरां उपकरण", "রেস্তোরাঁর যন্ত্র", "Équipement de restaurant", "ChefHat"),
    ],
    "tickets_events": [
        ("concert_tickets", "تذاكر حفلات", "Concert Tickets", "کنسرٹ ٹکٹ", "कॉन्सर्ट टिकट", "কনসার্ট টিকিট", "Billets de concert", "Ticket"),
        ("sports_tickets", "تذاكر رياضية", "Sports Tickets", "کھیل ٹکٹ", "खेल टिकट", "খেলার টিকিট", "Billets de sport", "Trophy"),
        ("travel_tickets", "تذاكر سفر", "Travel Tickets", "سفری ٹکٹ", "यात्रा टिकट", "ভ্রমণ টিকিট", "Billets de voyage", "Plane"),
        ("event_services", "خدمات فعاليات", "Event Services", "تقریب خدمات", "कार्यक्रम सेवाएँ", "ইভেন্ট সেবা", "Services événementiels", "PartyPopper"),
        ("vouchers_coupons", "كوبونات وقسائم", "Vouchers & Coupons", "واؤچر و کوپن", "वाउचर और कूपन", "ভাউচার ও কুপন", "Bons & Coupons", "TicketPercent"),
    ],
    "auctions": [
        ("car_auctions", "مزاد سيارات", "Car Auctions", "گاڑیوں کی نیلامی", "कार नीलामी", "গাড়ি নিলাম", "Enchères voitures", "Car"),
        ("real_estate_auctions", "مزاد عقارات", "Real Estate Auctions", "جائیداد نیلامی", "रियल एस्टेट नीलामी", "সম্পত্তি নিলাম", "Enchères immobilier", "Building2"),
        ("antiques", "تحف ومقتنيات", "Antiques", "نوادرات", "प्राचीन वस्तुएँ", "প্রাচীন সামগ্রী", "Antiquités", "Gem"),
        ("rare_items", "نوادر", "Rare Items", "نایاب اشیاء", "दुर्लभ वस्तुएँ", "বিরল সামগ্রী", "Objets rares", "Sparkles"),
    ],
    "all": [
        ("misc", "متفرقات", "Miscellaneous", "متفرق", "विविध", "বিবিধ", "Divers", "Shapes"),
        ("free_stuff", "مجاني", "Free Stuff", "مفت اشیاء", "मुफ़्त सामान", "বিনামূল্যে", "Gratuit", "Gift"),
        ("lost_found", "مفقودات", "Lost & Found", "گمشدہ و پائی اشیاء", "खोया-पाया", "হারানো-পাওয়া", "Objets perdus & trouvés", "Search"),
    ],
}

# ============================================================================
# Catalogs (design §3.4 items 3-7). Cars/phones stay in catalogs.py.
# Entry shape: {"key": stable slug, "labels": {6 langs}}. Brand names are
# Latin in every language except Arabic-origin brands (ar label given).
# ============================================================================
def _brand(name, ar=None):
    labels = {lang: name for lang in LANGS}
    if ar:
        labels["ar"] = ar
    return {"key": name, "labels": labels}


def _entry(key, labels, countries=None):
    e = {"key": key, "labels": _l(labels)}
    if countries:
        e["countries"] = list(countries)
    return e


def _brands(*names):
    return [_brand(n) for n in names] + [_opt("other")]


CATALOGS = {
    "electronics_brands": {
        "kind": "brands_by_subcategory",
        "groups": {
            "laptops": _brands("Apple", "Dell", "HP", "Lenovo", "ASUS", "Acer", "MSI", "Microsoft", "Huawei", "Samsung", "LG", "Razer"),
            "desktops": _brands("Apple", "Dell", "HP", "Lenovo", "ASUS", "Acer", "MSI", "Microsoft", "Huawei", "Samsung", "LG", "Razer"),
            "monitors": _brands("Samsung", "LG", "Dell", "HP", "ASUS", "Acer", "MSI", "BenQ", "ViewSonic"),
            "tv": _brands("Samsung", "LG", "Sony", "TCL", "Hisense", "Toshiba", "Panasonic", "Philips", "Xiaomi"),
            "audio": _brands("Sony", "Bose", "JBL", "Apple", "Samsung", "Anker", "Beats", "Sennheiser"),
            "cameras": _brands("Canon", "Nikon", "Sony", "Fujifilm", "GoPro", "DJI"),
            # design list + harvested Boxes appliance brands (Daewoo, Sony,
            # Hoover, Westpoint, GE) merged, no duplicates
            "appliances": _brands("LG", "Samsung", "Toshiba", "Panasonic", "Hitachi", "Sharp",
                                  "Whirlpool", "Bosch", "Siemens", "Midea", "Haier", "Carrier",
                                  "Gree", "Tornado", "Fresh", "ZANUSSI", "Daewoo", "Sony",
                                  "Hoover", "Westpoint", "GE"),
            "ac_cooling": _brands("LG", "Samsung", "Carrier", "Gree", "Midea", "Haier", "Toshiba",
                                  "Panasonic", "Sharp", "Tornado", "Fresh", "ZANUSSI"),
            "networking": _brands("TP-Link", "Huawei", "Cisco", "Netgear", "ASUS", "D-Link", "Ubiquiti"),
            "printers": _brands("HP", "Canon", "Epson", "Brother", "Samsung", "Xerox"),
        },
    },
    # harvested from CategoryCascades APPLIANCE_OPTIONS.appliance_type
    "appliance_types": {
        "kind": "types",
        "entries": [
            _entry("refrigerator", ("ثلاجة", "Refrigerator", "ریفریجریٹر", "रेफ्रिजरेटर", "রেফ্রিজারেটর", "Réfrigérateur")),
            _entry("washing_machine", ("غسالة ملابس", "Washing Machine", "واشنگ مشین", "वॉशिंग मशीन", "ওয়াশিং মেশিন", "Machine à laver")),
            _entry("dryer", ("نشافة", "Dryer", "ڈرائر", "ड्रायर", "ড্রায়ার", "Sèche-linge")),
            _entry("dishwasher", ("غسالة صحون", "Dishwasher", "ڈش واشر", "डिशवॉशर", "ডিশওয়াশার", "Lave-vaisselle")),
            _entry("electric_oven", ("فرن كهربائي", "Electric Oven", "الیکٹرک اوون", "इलेक्ट्रिक ओवन", "ইলেকট্রিক ওভেন", "Four électrique")),
            _entry("gas_oven", ("فرن غاز", "Gas Oven", "گیس اوون", "गैस ओवन", "গ্যাস ওভেন", "Four à gaz")),
            _entry("microwave", ("ميكروويف", "Microwave", "مائیکروویو", "माइक्रोवेव", "মাইক্রোওয়েভ", "Micro-ondes")),
            _entry("split_ac", ("مكيف سبليت", "Split AC", "اسپلٹ اے سی", "स्प्लिट एसी", "স্প্লিট এসি", "Clim split")),
            _entry("window_ac", ("مكيف شباك", "Window AC", "ونڈو اے سی", "विंडो एसी", "উইন্ডো এসি", "Clim fenêtre")),
            _entry("freezer", ("فريزر", "Freezer", "فریزر", "फ्रीज़र", "ফ্রিজার", "Congélateur")),
            _entry("blender", ("خلاط", "Blender", "بلینڈر", "ब्लेंडर", "ব্লেন্ডার", "Mixeur")),
            _entry("food_processor", ("محضرة طعام", "Food Processor", "فوڈ پروسیسر", "फूड प्रोसेसर", "ফুড প্রসেসর", "Robot de cuisine")),
            _entry("vacuum", ("مكنسة كهربائية", "Vacuum Cleaner", "ویکیوم کلینر", "वैक्यूम क्लीनर", "ভ্যাকুয়াম ক্লিনার", "Aspirateur")),
            _entry("water_heater", ("سخان مياه", "Water Heater", "واٹر ہیٹر", "वॉटर हीटर", "ওয়াটার হিটার", "Chauffe-eau")),
            _entry("fan", ("مروحة", "Fan", "پنکھا", "पंखा", "পাখা", "Ventilateur")),
            _entry("television", ("تلفزيون", "Television", "ٹی وی", "टीवी", "টিভি", "Télévision")),
            _opt("other"),
        ],
    },
    # harvested BREED_BY_TYPE (AnimalsEquipmentBoxes) + design cats/dogs/falcons
    "livestock_breeds": {
        "kind": "breeds_by_subcategory",
        "groups": {
            "camels": [
                _entry("majahim", ("المجاهيم", "Majahim", "مجاہیم", "मजाहीम", "মাজাহিম", "Majahim")),
                _entry("wadh", ("الوضح", "Wadh", "وضح", "वध", "ওয়াদহ", "Wadh")),
                _entry("maghatir", ("المغاتير", "Maghatir", "مغاتیر", "मगातीर", "মাগাতির", "Maghatir")),
                _entry("sufr", ("الصفر", "Sufr", "صفر", "सुफ़्र", "সুফর", "Sufr")),
                _entry("shaal", ("الشعل", "Sha'al", "شعل", "शअल", "শাআল", "Sha'al")),
                _entry("aseel_camel", ("أصيل", "Aseel", "اصیل", "असील", "আসিল", "Aseel")),
                _entry("heela", ("حيلة", "Heela", "حیلہ", "हीला", "হিলা", "Heela")),
                _opt("other"),
            ],
            "sheep_goats": [
                _entry("naimi", ("نعيمي", "Naimi", "نعیمی", "नैमी", "নাইমি", "Naimi")),
                _entry("najdi", ("نجدي", "Najdi", "نجدی", "नजदी", "নাজদি", "Najdi")),
                _entry("harri", ("حري", "Harri", "حری", "हरी", "হারি", "Harri")),
                _entry("sawakni", ("صواكني", "Sawakni", "صواکنی", "सवाकनी", "সাওয়াকনি", "Sawakni")),
                _entry("awassi", ("عواس", "Awassi", "عواس", "अवासी", "আওয়াসি", "Awassi")),
                _entry("sawakni_alt", ("السواكني", "Al-Sawakni", "السواکنی", "अल-सवाकनी", "আল-সাওয়াকনি", "Al-Sawakni")),
                _entry("habsi", ("الحبسي", "Al-Habsi", "الحبسی", "अल-हबसी", "আল-হাবসি", "Al-Habsi")),
                _entry("barbari", ("البربري", "Barbari", "بربری", "बरबरी", "বারবারি", "Barbari")),
                # Egypt breeds (dialect spec §2): country-scoped entries
                _entry("rahmani", ("رحماني", "Rahmani", "رحمانی", "रहमानी", "রাহমানি", "Rahmani"), countries=["EG"]),
                _entry("osimi", ("أوسيمي", "Osimi", "اوسیمی", "ओसिमी", "ওসিমি", "Osimi"), countries=["EG"]),
                _entry("barqi", ("برقي", "Barqi", "برقی", "बरकी", "বারকি", "Barqi"), countries=["EG"]),
                _entry("saeedi_sheep", ("صعيدي", "Saeedi", "صعیدی", "सईदी", "সাইদি", "Saeedi"), countries=["EG"]),
                _opt("other"),
            ],
            "cattle": [
                _entry("holstein", ("هولشتاين", "Holstein", "ہولسٹین", "होल्स्टीन", "হোলস্টাইন", "Holstein")),
                _entry("jersey", ("جيرسي", "Jersey", "جرسی", "जर्सी", "জার্সি", "Jersey")),
                _entry("baladi_cattle", ("بقر بلدي", "Baladi Cattle", "بلدی گائے", "बलदी गाय", "বালাদি গরু", "Bovin Baladi")),
                _entry("indian_cattle", ("بقر هندي", "Indian Cattle", "ہندی گائے", "भारतीय गाय", "ভারতীয় গরু", "Bovin indien")),
                _entry("angus", ("أنغوس", "Angus", "اینگس", "एंगस", "অ্যাঙ্গাস", "Angus")),
                _entry("brown_swiss", ("براون سويس", "Brown Swiss", "براؤن سوئس", "ब्राउन स्विस", "ব্রাউন সুইস", "Brown Swiss")),
                _entry("charolais", ("شاروليه", "Charolais", "چارولے", "शारोले", "শারোলে", "Charolais")),
                _entry("crossbred_cattle", ("خليط", "Crossbred", "مخلوط", "संकर", "সংকর", "Croisé"), countries=["EG"]),
                _opt("other"),
            ],
            "buffalo": [
                _entry("baladi_buffalo", ("جاموس بلدي", "Baladi Buffalo", "بلدی بھینس", "बलदी भैंस", "বালাদি মহিষ", "Buffle Baladi"), countries=["EG"]),
                _entry("crossbred_buffalo", ("جاموس خليط", "Crossbred Buffalo", "مخلوط بھینس", "संकर भैंस", "সংকর মহিষ", "Buffle croisé"), countries=["EG"]),
                _entry("italian_buffalo", ("جاموس إيطالي", "Italian Buffalo", "اطالوی بھینس", "इतालवी भैंस", "ইতালীয় মহিষ", "Buffle italien"), countries=["EG"]),
                _opt("other"),
            ],
            "horses": [
                _entry("arabian", ("عربي أصيل", "Purebred Arabian", "عربی اصیل", "अरबी घोड़ा", "আরবি ঘোড়া", "Pur-sang arabe")),
                _entry("waho", ("خيل واهو", "WAHO Arabian", "واہو", "वाहो", "ওয়াহো", "WAHO")),
                _entry("thoroughbred", ("إنجليزي ثوروبريد", "Thoroughbred", "تھروبریڈ", "थॉरोब्रेड", "থরোব্রেড", "Pur-sang anglais")),
                _entry("quarter_horse", ("كوارتر", "Quarter Horse", "کوارٹر", "क्वार्टर", "কোয়ার্টার", "Quarter Horse")),
                _entry("arabi_horse", ("آرابي", "Arabi", "آرابی", "अरबी", "আরাবি", "Arabi")),
                _entry("crossbred_horse", ("مهجن", "Crossbred", "مخلوط نسل", "संकर", "সংকর", "Croisé")),
                _opt("other"),
            ],
            "birds_poultry": [
                _entry("baladi_chicken", ("دجاج بلدي", "Baladi Chicken", "بلدی مرغی", "बलदी मुर्गी", "বালাদি মুরগি", "Poulet Baladi")),
                _entry("broiler_chicken", ("دجاج لاحم", "Broiler Chicken", "برائلر", "ब्रॉयलर", "ব্রয়লার", "Poulet de chair")),
                _entry("layer_chicken", ("دجاج بياض", "Layer Chicken", "انڈے دینے والی مرغی", "अंडा मुर्गी", "ডিম পাড়া মুরগি", "Poule pondeuse")),
                _entry("racing_pigeon", ("حمام زاجل", "Racing Pigeon", "ریسنگ کبوتر", "रेसिंग कबूतर", "রেসিং পায়রা", "Pigeon voyageur")),
                _entry("ornamental_pigeon", ("حمام زينة", "Ornamental Pigeon", "آرائشی کبوتر", "सजावटी कबूतर", "সাজের পায়রা", "Pigeon d'ornement")),
                _entry("duck", ("بط", "Duck", "بطخ", "बत्तख", "হাঁস", "Canard")),
                _entry("goose", ("إوز", "Goose", "ہنس", "हंस", "রাজহাঁস", "Oie")),
                _entry("turkey", ("ديك رومي", "Turkey", "ٹرکی", "टर्की", "টার্কি", "Dinde")),
                _entry("canary", ("كناري", "Canary", "کنیری", "कैनरी", "ক্যানারি", "Canari")),
                _entry("parrot", ("ببغاء", "Parrot", "طوطا", "तोता", "তোতা", "Perroquet")),
                _entry("falcon_generic", ("صقر", "Falcon", "باز", "बाज़", "বাজপাখি", "Faucon")),
                _entry("goldfinch", ("حسون", "Goldfinch", "حسون", "गोल्डफिंच", "গোল্ডফিঞ্চ", "Chardonneret")),
                _entry("fayoumi", ("فيومي", "Fayoumi", "فیومی", "फ़य्यूमी", "ফাইয়ুমি", "Fayoumi"), countries=["EG"]),
                _opt("other"),
            ],
            "falcons": [
                _entry("hurr", ("حر", "Hurr (Saker)", "حر", "हुर्र", "হুর", "Hurr")),
                _entry("shaheen", ("شاهين", "Shaheen (Peregrine)", "شاہین", "शाहीन", "শাহিন", "Shaheen")),
                _entry("gyr", ("جير", "Gyr", "گیر", "ग्यर", "গির", "Gerfaut")),
                _entry("wakri", ("وكري", "Wakri", "وکری", "वकरी", "ওয়াকরি", "Wakri")),
                _opt("other"),
            ],
            "cats": [
                _entry("persian_cat", ("شيرازي", "Persian", "فارسی بلی", "फ़ारसी बिल्ली", "পারসিয়ান বিড়াল", "Persan")),
                _entry("british_shorthair", ("بريتش شورت هير", "British Shorthair", "برطانوی شارٹ ہیئر", "ब्रिटिश शॉर्टहेयर", "ব্রিটিশ শর্টহেয়ার", "British Shorthair")),
                _entry("scottish_fold", ("سكوتش فولد", "Scottish Fold", "اسکاٹش فولڈ", "स्कॉटिश फोल्ड", "স্কটিশ ফোল্ড", "Scottish Fold")),
                _entry("siamese_cat", ("سيامي", "Siamese", "سیامی", "स्यामीज़", "সিয়ামিজ", "Siamois")),
                _entry("maine_coon", ("ماين كون", "Maine Coon", "مین کون", "मेन कून", "মেইন কুন", "Maine Coon")),
                _entry("baladi_cat", ("بلدي", "Baladi", "بلدی", "बलदी", "বালাদি", "Baladi")),
                _opt("other"),
            ],
            "dogs": [
                _entry("german_shepherd", ("جيرمن شيبرد", "German Shepherd", "جرمن شیفرڈ", "जर्मन शेफर्ड", "জার্মান শেফার্ড", "Berger allemand")),
                _entry("golden_retriever", ("جولدن ريتريفر", "Golden Retriever", "گولڈن ریٹریور", "गोल्डन रिट्रीवर", "গোল্ডেন রিট্রিভার", "Golden Retriever")),
                _entry("labrador", ("لابرادور", "Labrador", "لیبراڈور", "लैब्राडोर", "ল্যাব্রাডর", "Labrador")),
                _entry("husky", ("هاسكي", "Husky", "ہسکی", "हस्की", "হাস্কি", "Husky")),
                _entry("pomeranian", ("بوميرانيان", "Pomeranian", "پومیرینین", "पोमेरेनियन", "পোমেরানিয়ান", "Pomeranian")),
                _entry("baladi_dog", ("بلدي", "Baladi", "بلدی", "बलदी", "বালাদি", "Baladi")),
                _opt("other"),
            ],
            "rabbits_small": [
                _entry("rabbit_breed", ("أرانب", "Rabbits", "خرگوش", "खरगोश", "খরগোশ", "Lapins")),
                _entry("hamster", ("هامستر", "Hamster", "ہیمسٹر", "हैम्स्टर", "হ্যামস্টার", "Hamster")),
                _entry("reptiles", ("زواحف", "Reptiles", "رینگنے والے", "सरीसृप", "সরীসৃপ", "Reptiles")),
                _entry("ornamental_fish_small", ("أسماك زينة", "Ornamental Fish", "آرائشی مچھلی", "सजावटी मछली", "সাজের মাছ", "Poissons d'ornement")),
                _entry("guinea_pig", ("خنزير غينيا", "Guinea Pig", "گنی پگ", "गिनी पिग", "গিনিপিগ", "Cochon d'Inde")),
                _opt("other"),
            ],
        },
    },
    # harvested EQUIPMENT_TYPES / EQUIPMENT_BRANDS
    "equipment_types": {
        "kind": "types",
        "entries": [
            _entry("excavators", ("حفارات", "Excavators", "کھدائی مشینیں", "खुदाई मशीन", "খননযন্ত্র", "Excavatrices")),
            _entry("loaders", ("شيولات", "Loaders", "لوڈرز", "लोडर", "লোডার", "Chargeuses")),
            _entry("cranes", ("رافعات", "Cranes", "کرینیں", "क्रेन", "ক্রেন", "Grues")),
            _entry("construction_machinery", ("معدات بناء", "Construction Machinery", "تعمیراتی آلات", "निर्माण मशीनरी", "নির্মাণ যন্ত্র", "Machines de construction")),
            _entry("generators_type", ("مولدات", "Generators", "جنریٹرز", "जनरेटर", "জেনারেটর", "Générateurs")),
            _entry("trucks_type", ("شاحنات", "Trucks", "ٹرک", "ट्रक", "ট্রাক", "Camions")),
            _entry("concrete_mixers", ("خلاطات خرسانة", "Concrete Mixers", "کنکریٹ مکسر", "कंक्रीट मिक्सर", "কংক্রিট মিক্সার", "Bétonnières")),
            _entry("air_compressors", ("ضواغط هواء", "Air Compressors", "ایئر کمپریسر", "एयर कंप्रेसर", "এয়ার কম্প্রেসর", "Compresseurs d'air")),
            _entry("water_pumps", ("ضخ مياه", "Water Pumps", "واٹر پمپ", "वॉटर पंप", "ওয়াটার পাম্প", "Pompes à eau")),
            _entry("finishing_machinery", ("آليات تشطيب", "Finishing Machinery", "فنشنگ مشینری", "फिनिशिंग मशीनरी", "ফিনিশিং যন্ত্র", "Machines de finition")),
            _opt("other"),
        ],
    },
    "equipment_brands": {
        "kind": "brands",
        "entries": _brands("Caterpillar (CAT)", "Komatsu", "Hitachi", "Volvo", "JCB", "Hyundai",
                           "Liebherr", "Kobelco", "Doosan", "Bobcat", "Case", "Sany", "XCMG",
                           "Mitsubishi", "Atlas Copco", "Mercedes-Benz", "MAN", "Scania", "Iveco"),
    },
    # harvested FURNITURE_OPTIONS.type
    "furniture_types": {
        "kind": "types",
        "entries": [
            _entry("sofa_majlis", ("كنب / مجلس", "Sofa / Majlis", "صوفہ / مجلس", "सोफा / मजलिस", "সোফা / মজলিস", "Canapé / Majlis")),
            _entry("bed", ("سرير", "Bed", "بستر", "बिस्तर", "বিছানা", "Lit")),
            _entry("wardrobe_type", ("خزانة / دولاب", "Wardrobe", "الماری", "अलमारी", "আলমারি", "Armoire")),
            _entry("dining_table", ("طاولة طعام", "Dining Table", "کھانے کی میز", "भोजन मेज़", "খাবার টেবিল", "Table à manger")),
            _entry("coffee_table", ("طاولة قهوة", "Coffee Table", "کافی ٹیبل", "कॉफ़ी टेबल", "কফি টেবিল", "Table basse")),
            _entry("chairs_type", ("كراسي", "Chairs", "کرسیاں", "कुर्सियाँ", "চেয়ার", "Chaises")),
            _entry("desk", ("مكتب", "Desk", "میز", "डेस्क", "ডেস্ক", "Bureau")),
            _entry("corner_sofa", ("ركن", "Corner Sofa", "کارنر صوفہ", "कॉर्नर सोफा", "কোনার সোফা", "Canapé d'angle")),
            _entry("decor_type", ("تحفة / ديكور", "Decor", "ڈیکور", "सजावट", "সাজসজ্জা", "Décor")),
            _entry("carpet_type", ("سجاد", "Carpet", "قالین", "कालीन", "কার্পেট", "Tapis")),
            _entry("curtains_type", ("ستائر", "Curtains", "پردے", "पर्दे", "পর্দা", "Rideaux")),
            _entry("full_bedroom_set", ("غرفة نوم كاملة", "Full Bedroom Set", "مکمل بیڈ روم سیٹ", "पूरा बेडरूम सेट", "সম্পূর্ণ শয়নকক্ষ সেট", "Chambre complète")),
            _opt("other"),
        ],
    },
    # harvested from legacy seed kids item_type options
    "kids_item_types": {
        "kind": "types",
        "entries": [
            _entry("kids_clothing_type", ("ملابس", "Clothing", "کپڑے", "कपड़े", "পোশাক", "Vêtements")),
            _entry("kids_toys_type", ("ألعاب", "Toys", "کھلونے", "खिलौने", "খেলনা", "Jouets")),
            _entry("kids_furniture_type", ("أثاث (مهد/سرير)", "Furniture (Crib/Bed)", "فرنیچر", "फर्नीचर", "আসবাব", "Mobilier")),
            _entry("stroller_type", ("عربة أطفال", "Stroller", "اسٹرولر", "स्ट्रॉलर", "স্ট্রলার", "Poussette")),
            _entry("car_seat_type", ("كرسي سيارة", "Car Seat", "کار سیٹ", "कार सीट", "কার সিট", "Siège auto")),
            _entry("diapers_supplies", ("حفاضات ومستلزمات", "Diapers & Supplies", "ڈائپر و سامان", "डायपर और सामान", "ডায়াপার ও সামগ্রী", "Couches & Fournitures")),
            _entry("kids_books_type", ("كتب أطفال", "Kids Books", "بچوں کی کتابیں", "बच्चों की किताबें", "শিশুদের বই", "Livres enfants")),
            _entry("baby_feeding", ("أدوات تغذية ورضاعة", "Feeding & Nursing", "کھلانے و دودھ پلانے کا سامان", "खिलाने और स्तनपान सामान", "খাওয়ানো ও স্তন্যপান সামগ্রী", "Alimentation & Allaitement")),
            _entry("baby_walker", ("مشايات", "Baby Walkers", "بچوں کے واکر", "बेबी वॉकर", "বেবি ওয়াকার", "Trotteurs")),
            _entry("high_chair", ("كراسي طعام أطفال", "High Chairs", "بچوں کی کھانے کی کرسیاں", "हाई चेयर", "হাই চেয়ার", "Chaises hautes")),
            _opt("other"),
        ],
    },
    # design §3.4.6 brand lists
    "fashion_brands": {
        "kind": "brands",
        "entries": _brands("Nike", "Adidas", "Zara", "H&M", "Gucci", "Louis Vuitton", "Chanel",
                           "Dior", "Rolex", "Omega", "Casio", "Seiko"),
    },
    "beauty_brands": {
        "kind": "brands",
        "entries": [
            _brand("Abdul Samad Al Qurashi", "عبدالصمد القرشي"),
            _brand("Arabian Oud", "العربية للعود"),
            _brand("Ajmal", "أجمل"),
            _brand("Lattafa", "لطافة"),
            _brand("Armaf", "أرماف"),
            _brand("Chanel"), _brand("Dior"), _opt("other"),
        ],
    },
    # harvested from legacy seed sports sport_type options
    "sports_types": {
        "kind": "types",
        "entries": [
            _entry("bicycle_type", ("دراجة هوائية", "Bicycle", "سائیکل", "साइकिल", "সাইকেল", "Vélo")),
            _entry("ebike_type", ("دراجة كهربائية", "Electric Bike", "الیکٹرک سائیکل", "इलेक्ट्रिक साइकिल", "ইলেকট্রিক সাইকেল", "Vélo électrique")),
            _entry("fitness_type", ("أجهزة لياقة", "Fitness Equipment", "فٹنس آلات", "फिटनेस उपकरण", "ফিটনেস যন্ত্র", "Équipement fitness")),
            _entry("sports_clothing_type", ("ملابس رياضية", "Sports Clothing", "کھیلوں کے کپڑے", "खेल कपड़े", "খেলার পোশাক", "Vêtements de sport")),
            _entry("sports_shoes_type", ("أحذية رياضية", "Sports Shoes", "کھیلوں کے جوتے", "खेल जूते", "খেলার জুতা", "Chaussures de sport")),
            _entry("camping_gear_type", ("أدوات تخييم", "Camping Gear", "کیمپنگ سامان", "कैंपिंग सामान", "ক্যাম্পিং সামগ্রী", "Équipement camping")),
            _entry("balls_rackets_type", ("كرات ومضارب", "Balls & Rackets", "گیندیں و ریکیٹ", "गेंद और रैकेट", "বল ও র‍্যাকেট", "Ballons & Raquettes")),
            _opt("other"),
        ],
    },
}


def _catalog_entries(name):
    cat = CATALOGS[name]
    if "entries" in cat:
        return cat["entries"]
    out, seen = [], set()
    for group in cat["groups"].values():
        for e in group:
            if e["key"] not in seen:
                seen.add(e["key"])
                out.append(e)
    return out

# ============================================================================
# Fields per category (design §3.3). † in design = filterable=True here.
# Harvested Boxes fields not in the design table are marked "# harvested".
# ============================================================================
def _unit_opts(*vals):
    return [_opt(v.lower().replace(" ", ""), (v,) * 6) for v in vals]


_COLORS = _opts("white", "black", "silver", "grey", "blue", "red", "gold",
                "brown", "green", "beige", "other")
_CONDITION_FULL = _opts("new", "excellent", "very_good", "good", "needs_repair")
_CONDITION_SEALED = _opts("new_sealed", "like_new", "excellent", "good", "needs_repair")
_WARRANTY_AGENT = [_opt("agent_warranty"), _opt("store"), _opt("expired"), _opt("none")]
_INDUSTRY_KEYS = ["it", "engineering", "healthcare", "education", "sales",
                  "marketing", "sales_marketing",
                  "accounting_finance", "hr", "legal", "media", "hospitality",
                  "construction_ind", "manufacturing", "logistics", "customer_service",
                  "admin", "domestic", "agriculture", "design_creative", "security_ind",
                  "retail", "realestate_ind", "driving_transport", "banking",
                  "oil_gas_energy", "beauty_wellness", "textiles_garment",
                  "food_beverage", "secretarial_admin", "other"]
# industry option keys stored without the _ind suffix where design names differ
_INDUSTRY_OPTS = [
    _opt("construction" if k == "construction_ind" else
         "security" if k == "security_ind" else
         "realestate" if k == "realestate_ind" else k, OPTION_LABELS[k]["ar"] and
         tuple(OPTION_LABELS[k][lang] for lang in LANGS))
    for k in _INDUSTRY_KEYS
]
_STORAGE_OPTS = _unit_opts("32GB", "64GB", "128GB", "256GB", "512GB", "1TB", "2TB")
_RAM_OPTS = _unit_opts("2GB", "3GB", "4GB", "6GB", "8GB", "12GB", "16GB", "24GB", "32GB")

# Jobs skills vocabulary (Phase 4 slice 4J-1): filterable multi-select tags;
# free tags land in skills_other, normalized server-side (cap 8 total).
_SKILL_KEYS = [
    "communication", "teamwork", "leadership", "negotiation", "sales",
    "customer_service", "excel", "word_processing", "powerpoint",
    "computer_skills", "typing", "data_entry", "accounting", "bookkeeping",
    "financial_analysis", "marketing", "social_media", "seo",
    "digital_marketing", "content_writing", "graphic_design",
    "video_editing", "photography", "programming", "web_development",
    "mobile_development", "networking", "it_support", "teaching", "nursing",
    "pharmacy_skill", "medical_coding", "cooking", "barista", "cashier",
    "driving", "delivery_skill", "forklift_operation", "warehouse_management",
    "inventory", "electrical_maintenance", "plumbing_skill",
    "carpentry_skill", "welding", "painting_skill", "ac_maintenance",
    "auto_mechanics", "tailoring_skill", "hairdressing", "makeup",
    "cleaning_skill", "childcare", "elderly_care", "legal_drafting",
    "realestate_sales", "project_management", "quality_control",
    "machine_operation", "translation", "agriculture",
]
_SKILL_OPTS = _opts(*_SKILL_KEYS)
_CURRENCY_OPTS = [_brand(c, ar) for c, ar in (
    ("SAR", "ريال سعودي"), ("AED", "درهم إماراتي"), ("KWD", "دينار كويتي"),
    ("QAR", "ريال قطري"), ("BHD", "دينار بحريني"), ("OMR", "ريال عماني"),
    ("EGP", "جنيه مصري"), ("USD", "دولار أمريكي"))]

_FIELDS = {
    "cars": [
        _field("brand", "catalog", required=True, filterable=True, catalog="cars",
               subcategories=["cars_used", "cars_new", "motorcycles", "trucks", "car_rental",
                       "tuk_tuk", "damaged_scrap", "classic_cars", "caravans_trailers"]),
        _field("model", "catalog", required=True, filterable=True, catalog="cars",
               subcategories=["cars_used", "cars_new"]),
        _field("model", "text", required=True, filterable=True,
               subcategories=["motorcycles", "trucks", "tuk_tuk", "damaged_scrap",
                              "classic_cars", "caravans_trailers"]),
        _field("model", "text", filterable=True,
               subcategories=["car_rental", "boats"]),
        # Boats are not car brands: free-text maker, optional.
        _field("brand", "text", filterable=True, subcategories=["boats"]),
        _field("trim", "catalog", filterable=True, catalog="cars",
               subcategories=["cars_used", "cars_new"]),
        _field("year", "number", required=True, filterable=True, min=1920, max=2027,
               subcategories=["cars_used", "cars_new", "motorcycles", "trucks",
                              "tuk_tuk", "damaged_scrap", "classic_cars",
                              "caravans_trailers"]),
        _field("year", "number", filterable=True, min=1970, max=2027, subcategories=["boats"]),
        _field("kilometers", "number", filterable=True,
               subcategories=["cars_used", "cars_new", "motorcycles", "trucks",
                              "tuk_tuk", "damaged_scrap", "classic_cars"]),
        _field("transmission", "select", _opts("automatic", "manual"), required=True,
               filterable=True, subcategories=["cars_used", "cars_new"]),
        _field("fuel_type", "select", _opts("petrol", "diesel", "hybrid", "electric", "phev"),
               required=True, filterable=True, subcategories=["cars_used", "cars_new"]),
        _field("drive_type", "select", _opts("fwd", "rwd", "awd", "4wd"), filterable=True,
               subcategories=["cars_used", "cars_new"]),
        _field("body_type", "select",
               _opts("sedan", "suv", "crossover", "coupe", "hatchback", "pickup", "van",
                     "convertible", "wagon", "minivan"),
               filterable=True, subcategories=["cars_used", "cars_new"]),
        _field("condition", "select", _CONDITION_FULL + [_opt("damaged")], required=True,
               filterable=True, subcategories=["cars_used", "cars_new", "motorcycles", "boats", "trucks",
                                               "tuk_tuk", "damaged_scrap", "classic_cars",
                                               "caravans_trailers"]),
        _field("color", "select", _COLORS, filterable=True, subcategories=["cars_used", "cars_new"]),
        _field("interior_color", "select", _COLORS, subcategories=["cars_used", "cars_new"]),
        _field("doors", "number", filterable=True, subcategories=["cars_used", "cars_new"]),
        _field("seats", "number", filterable=True, subcategories=["cars_used", "cars_new"]),
        _field("engine_size", "select", _opts("lt_1_5", "1_5_2_0", "2_1_3_0", "3_1_4_0", "gt_4_0", "electric"),
               filterable=True, subcategories=["cars_used", "cars_new"]),
        _field("cylinders", "select",
               _unit_opts("3", "4", "5", "6", "8", "10", "12") + [_opt("electric")],
               filterable=True, subcategories=["cars_used", "cars_new"]),
        _field("regional_specs", "select",
               _opts("gcc", "saudi", "emirati", "egyptian", "american", "canadian",
                     "european", "japanese", "korean", "chinese", "other"),
               filterable=True, subcategories=["cars_used", "cars_new"]),
        _field("seller_type", "select", _opts("individual", "dealer"), required=True,
               filterable=True, subcategories=["cars_used", "cars_new"]),
        _field("ownership", "select", _opts("owned", "lease_transfer"), filterable=True,
               subcategories=["cars_used", "cars_new"]),
        _field("customs_status", "select", _opts("paid", "unpaid"),
               subcategories=["cars_used", "cars_new"]),
        _field("inspection_status", "select", [_opt("recent"), _opt("expired"),
               _opt("none", ("لم يُفحص", "Not Inspected", "معائنہ نہیں", "निरीक्षण नहीं", "পরিদর্শন হয়নি", "Non contrôlé"))],
               filterable=True, subcategories=["cars_used", "cars_new"]),
        _field("accident_history", "select",
               [_opt("none", ("بدون حوادث", "No Accidents", "کوئی حادثہ نہیں", "कोई दुर्घटना नहीं", "দুর্ঘটনা নেই", "Sans accident")),
                _opt("minor"), _opt("major"), _opt("unknown")],
               filterable=True, subcategories=["cars_used", "cars_new"]),
        _field("service_history", "select",
               [_opt("documented"), _opt("partial"),
                _opt("none", ("غير متوفر", "Not Available", "دستیاب نہیں", "उपलब्ध नहीं", "উপলব্ধ নেই", "Non disponible"))],
               subcategories=["cars_used", "cars_new"]),
        _field("warranty", "select", [_opt("active"), _opt("expired"), _opt("none")],
               filterable=True, subcategories=["cars_used", "cars_new"]),
        _field("warranty_expiry", "date", subcategories=["cars_used", "cars_new"],
               visible_when={"field": "warranty", "in": ["active"]}),
        _field("finance_available", "boolean", filterable=True, subcategories=["cars_used", "cars_new"]),
        _field("export_available", "boolean", filterable=True, subcategories=["cars_used", "cars_new"]),
        _field("inspection_report_url", "url", subcategories=["cars_used", "cars_new"]),
        _field("engine_cc", "number", filterable=True, subcategories=["motorcycles"]),
        _field("boat_type", "select", _opts("yacht", "fishing", "speedboat", "jet_ski", "sailboat", "other"),
               required=True, filterable=True, subcategories=["boats"]),
        _field("length_ft", "number", filterable=True, subcategories=["boats"]),
        _field("truck_type", "select",
               _opts("pickup", "flatbed", "box", "tanker", "dump", "trailer", "bus", "other"),
               required=True, filterable=True, subcategories=["trucks"]),
        _field("part_type", "text", required=True,
               subcategories=["spare_parts", "accessories", "tires_batteries"]),
        _field("compatible_brand", "catalog", filterable=True, catalog="cars",
               subcategories=["spare_parts", "accessories", "tires_batteries"]),
        _field("compatible_model", "text",
               subcategories=["spare_parts", "accessories", "tires_batteries"]),
        _field("condition", "select", _opts("new", "used"), required=True, filterable=True,
               subcategories=["spare_parts", "accessories", "tires_batteries"]),
        # UX journey closure 2026-12-12: parts buyers filter by OEM
        # number, fitment year range and original vs aftermarket.
        _field("oem_part_number", "text", filterable=True,
               subcategories=["spare_parts", "accessories"],
               labels=("رقم القطعة OEM", "OEM Part Number", "OEM پارٹ نمبر",
                       "OEM पार्ट नंबर", "OEM পার্ট নম্বর", "Référence OEM")),
        _field("compatible_year_from", "number", filterable=True, min=1950, max=2027,
               subcategories=["spare_parts", "accessories", "tires_batteries"],
               labels=("سنة التوافق من", "Compatible Year From", "مطابقت سال از",
                       "अनुकूल वर्ष से", "উপযোগী বছর থেকে", "Année compatible dès")),
        _field("compatible_year_to", "number", filterable=True, min=1950, max=2027,
               subcategories=["spare_parts", "accessories", "tires_batteries"],
               labels=("سنة التوافق إلى", "Compatible Year To", "مطابقت سال تا",
                       "अनुकूल वर्ष तक", "উপযোগী বছর পর্যন্ত", "Année compatible jusqu'à")),
        _field("part_origin", "select", filterable=True,
               subcategories=["spare_parts", "accessories"],
               options=[
                   _opt("oem_original", ("أصلية وكالة", "Original OEM", "اصل OEM",
                        "मूल OEM", "আসল OEM", "OEM d'origine")),
                   _opt("aftermarket", ("تجاري / بديل", "Aftermarket", "آفٹر مارکیٹ",
                        "आफ्टरमार्केट", "আফটারমার্কেট", "Adaptable")),
                   _opt("used_original", ("أصلية مستعملة", "Used Original", "استعمال شدہ اصل",
                        "उपयोग किया मूल", "ব্যবহৃত আসল", "Occasion d'origine")),
               ],
               labels=("أصل القطعة", "Part Origin", "پرزے کی اصل",
                       "पार्ट का मूल", "পার্টের উৎস", "Origine de la pièce")),
        _field("part_side", "select", filterable=True,
               subcategories=["spare_parts", "accessories"],
               options=[
                   _opt("left_side", ("يسار", "Left", "بائیں", "बाएँ", "বাম", "Gauche")),
                   _opt("right_side", ("يمين", "Right", "دائیں", "दाएँ", "ডান", "Droite")),
                   _opt("pair_side", ("زوج (يمين ويسار)", "Pair (Left + Right)", "جوڑا",
                        "जोड़ी", "জোড়া", "Paire")),
                   _opt("front_side", ("أمامي", "Front", "سامنے", "सामने", "সামনে", "Avant")),
                   _opt("rear_side", ("خلفي", "Rear", "پیچھے", "पीछे", "পিছনে", "Arrière")),
               ],
               labels=("الجهة", "Side", "طرف", "पक्ष", "পাশ", "Côté")),
        # Tires/batteries: size + production date are the price drivers.
        _field("tire_width_mm", "number", filterable=True, min=100, max=400,
               subcategories=["tires_batteries"],
               labels=("عرض الإطار (مم)", "Tire Width (mm)", "ٹائر چوڑائی (ملی میٹر)",
                       "टायर चौड़ाई (मिमी)", "টায়ারের প্রস্থ (মিমি)", "Largeur du pneu (mm)")),
        _field("tire_profile", "number", filterable=True, min=20, max=90,
               subcategories=["tires_batteries"],
               labels=("ارتفاع الإطار %", "Tire Profile %", "ٹائر پروفائل %",
                       "टायर प्रोफ़ाइल %", "টায়ার প্রোফাইল %", "Profil du pneu %")),
        _field("rim_size_inch", "number", filterable=True, min=10, max=30,
               subcategories=["tires_batteries"],
               labels=("مقاس الجنط (بوصة)", "Rim Size (inch)", "رم سائز (انچ)",
                       "रिम आकार (इंच)", "রিমের আকার (ইঞ্চি)", "Taille de jante (pouces)")),
        _field("tire_production_week", "number", filterable=True, min=1, max=53,
               subcategories=["tires_batteries"],
               labels=("أسبوع الإنتاج", "Production Week", "پیداوار ہفتہ",
                       "उत्पादन सप्ताह", "উৎপাদন সপ্তাহ", "Semaine de production")),
        _field("tire_production_year", "number", filterable=True, min=2000, max=2027,
               subcategories=["tires_batteries"],
               labels=("سنة الإنتاج", "Production Year", "پیداوار سال",
                       "उत्पादन वर्ष", "উৎপাদন বছর", "Année de production")),
        _field("tread_remaining_pct", "number", filterable=True, min=0, max=100,
               subcategories=["tires_batteries"],
               labels=("المتبقي من النقشة %", "Tread Remaining %", "باقی ٹریڈ %",
                       "शेष ट्रेड %", "অবশিষ্ট ট্রেড %", "Bande restante %")),
        _field("battery_capacity_ah", "number", filterable=True, min=1, max=300,
               subcategories=["tires_batteries"],
               labels=("سعة البطارية (Ah)", "Battery Capacity (Ah)", "بیٹری گنجائش (Ah)",
                       "बैटरी क्षमता (Ah)", "ব্যাটারি ক্ষমতা (Ah)", "Capacité batterie (Ah)")),
        _field("battery_cca", "number", filterable=True, min=50, max=2000,
               subcategories=["tires_batteries"],
               labels=("تيار التشغيل CCA", "Cold Cranking Amps (CCA)", "CCA",
                       "CCA", "CCA", "CCA")),
        _field("plate_number", "text", required=True, subcategories=["plates"]),
        _field("plate_type", "select", _opts("private", "commercial", "motorcycle"),
               filterable=True, subcategories=["plates"]),
        _field("rental_period", "select", _opts("daily", "weekly", "monthly"),
               required=True, filterable=True, subcategories=["car_rental"]),
        _field("driver_included", "boolean", filterable=True, subcategories=["car_rental"]),
        _field("service_kind", "select",
               _opts("inspection", "shipping", "insurance", "detailing", "maintenance", "other"),
               required=True, filterable=True, subcategories=["car_services"]),
        # competitor gap-fill 2026-12-10
        _field("motorcycle_type", "select",
               _opts("sport_bike", "cruiser", "scooter", "offroad", "touring"),
               filterable=True, subcategories=["motorcycles"]),
        _field("originality", "select", [_opt("original"), _opt("restored"), _opt("modified")],
               filterable=True, subcategories=["classic_cars"]),
        _field("running", "boolean", filterable=True, subcategories=["damaged_scrap"]),
        _field("down_payment", "number", filterable=True,
               subcategories=["cars_used", "cars_new"]),
        _field("monthly_installment", "number", filterable=True,
               subcategories=["cars_used", "cars_new"]),
        _field("installment_months", "number", filterable=True,
               min=1, max=360, subcategories=["cars_used", "cars_new"]),
        _field("features", "multi",
               _opts("sunroof", "leather_seats", "camera_360", "parking_sensors",
                     "cruise_control", "apple_carplay", "android_auto", "heated_seats",
                     "blind_spot", "lane_assist", "keyless_entry", "remote_start"),
               filterable=True, subcategories=["cars_used", "cars_new"]),
        _field("ev_range_km", "number", filterable=True,
               subcategories=["cars_used", "cars_new"],
               visible_when={"field": "fuel_type", "in": ["electric", "phev"]}),
        _field("charging_type", "select",
               _opts("home_charging", "fast_charging", "type2", "ccs", "chademo"),
               filterable=True, subcategories=["cars_used", "cars_new"],
               visible_when={"field": "fuel_type", "in": ["electric", "phev"]}),
        # Reaudit 2026-12-12 EV completion: battery health/capacity,
        # port, fast-charge time, battery warranty (declared values).
        _field("ev_battery_health", "number", filterable=True, min=0, max=100,
               subcategories=["cars_used", "cars_new"],
               visible_when={"field": "fuel_type", "in": ["electric", "phev"]}),
        _field("ev_battery_capacity_kwh", "number", filterable=True,
               min=1, max=300, subcategories=["cars_used", "cars_new"],
               visible_when={"field": "fuel_type", "in": ["electric", "phev"]}),
        _field("ev_charging_port", "select",
               _opts("type2", "ccs2", "ccs1", "chademo", "gbt", "tesla_nacs"),
               filterable=True, subcategories=["cars_used", "cars_new"],
               visible_when={"field": "fuel_type", "in": ["electric", "phev"]}),
        _field("ev_fast_charge_minutes", "number", filterable=True,
               min=1, max=600, subcategories=["cars_used", "cars_new"],
               visible_when={"field": "fuel_type", "in": ["electric", "phev"]}),
        _field("ev_battery_warranty_until", "date",
               subcategories=["cars_used", "cars_new"],
               visible_when={"field": "fuel_type", "in": ["electric", "phev"]}),
    ],
    "realestate": [
        _field("deal_type", "select", _opts("sale", "rent", "takeover"), required=True, filterable=True),
        _field("area_m2", "number", required=True, filterable=True),
        _field("rooms", "number", filterable=True,
               visible_when={"subcategory_not_in": ["land", "warehouse", "shop", "office"]}),
        _field("bathrooms", "number", filterable=True,
               visible_when={"subcategory_not_in": ["land", "warehouse"]}),
        _field("living_rooms", "number",
               visible_when={"subcategory_not_in": ["land", "warehouse", "shop", "office", "room"]}),
        _field("floor", "number", filterable=True,
               visible_when={"subcategory_not_in": ["land", "villa", "house", "resthouse", "farm", "chalet", "warehouse"]}),
        _field("total_floors", "number",
               visible_when={"subcategory_in": ["building", "apartment", "duplex_townhouse", "compound_unit"]}),
        _field("age_years", "number", filterable=True,
               visible_when={"subcategory_not_in": ["land"]}),
        _field("facade", "select", _opts("north", "south", "east", "west", "corner", "three", "four"),
               filterable=True),
        _field("street_width_m", "number"),
        _field("furnished", "select", _opts("furnished", "unfurnished", "partial"), filterable=True,
               visible_when={"subcategory_not_in": ["land", "warehouse"]}),
        _field("rent_period", "select", _opts("daily", "monthly", "yearly"), filterable=True,
               visible_when={"field": "deal_type", "in": ["rent", "takeover"]}),
        _field("parking", "number", filterable=True,
               visible_when={"subcategory_not_in": ["land"]}),
        _field("elevator", "boolean", filterable=True,
               visible_when={"subcategory_in": ["apartment", "building", "office", "compound_unit", "duplex_townhouse"]}),
        _field("ac_type", "select", [_opt("central"), _opt("split"), _opt("window"), _opt("none")],
               filterable=True, visible_when={"subcategory_not_in": ["land", "warehouse", "resthouse", "farm"]}),
        _field("amenities", "multi",
               _opts("pool", "garden", "maid_room", "driver_room", "roof", "private_parking",
                     "security", "gym", "balcony", "storage"),
               filterable=True),
        _field("utilities", "multi", _opts("electricity", "water", "sewage", "fiber", "gas")),
        _field("ownership_type", "select",
               _opts("electronic_deed", "contract", "grant", "off_plan", "usufruct", "unknown"),
               filterable=True),
        _field("completion_status", "select", _opts("ready", "off_plan", "under_construction"),
               filterable=True),
        _field("installment_available", "boolean", filterable=True),
        _field("down_payment", "number",
               visible_when={"field": "installment_available", "in": [True]}),
        _field("available_from", "date"),
        _field("agent_license", "text"),
        _field("virtual_tour_url", "url"),
        _field("listed_by", "select", _opts("owner", "agent", "developer"), filterable=True),
        # harvested (JobsRealEstateBoxes RE condition)
        # competitor gap-fill 2026-12-10
        _field("land_use", "select",
               _opts("residential", "commercial", "mixed_use", "agricultural", "industrial"),
               filterable=True, subcategories=["land"]),
        _field("finishing_level", "select",
               _opts("red_brick", "semi_finished", "full_finished", "super_lux", "ultra_lux"),
               filterable=True,
               visible_when={"subcategory_not_in": ["land", "warehouse", "farm"]}),
        _field("installment_years", "number", filterable=True,
               visible_when={"field": "installment_available", "in": [True]}),
        _field("monthly_installment", "number", filterable=True,
               visible_when={"field": "installment_available", "in": [True]}),
        # Takeover (تنازل) decision numbers: أوفر + المدفوع are the cash
        # a buyer must hand the seller; only meaningful on takeover.
        _field("over_amount", "number", filterable=True,
               visible_when={"field": "deal_type", "in": ["takeover"]}),
        _field("paid_amount", "number", filterable=True,
               visible_when={"field": "deal_type", "in": ["takeover"]}),
        _field("delivery_date", "date", filterable=True),
        _field("compound_name", "text", filterable=True),
        _field("developer_name", "text", filterable=True),
        # Reaudit 2026-12-12 Saudi FAL full set (SA-scoped below):
        # licence type/expiry, ad licence, deed/plan, boundaries.
        _field("fal_license_type", "select",
               _opts("brokerage", "marketing", "property_management",
                     "facilities_management", "auction"), filterable=True),
        _field("fal_expiry_date", "date"),
        _field("ad_license_number", "text"),
        _field("deed_number", "text"),
        _field("plan_number", "text"),
        _field("property_boundaries", "text"),
        _field("condition", "select",
               _opts("new", "excellent", "very_good", "good") + [
                   _opt("needs_renovation", ("يحتاج تجديد", "Needs Renovation", "تزئین درکار", "नवीनीकरण आवश्यक", "সংস্কার প্রয়োজন", "À rénover")),
                   _opt("for_demolition", ("للهدم", "For Demolition", "مسماہی کے لیے", "विध्वंस के लिए", "ভাঙার জন্য", "À démolir"))],
               filterable=True, visible_when={"subcategory_not_in": ["land"]}),
    ],
    "phones": [
        _field("brand", "catalog", required=True, filterable=True, catalog="phones",
               subcategories=["smartphones", "tablets", "smart_watches"]),
        _field("model", "catalog", required=True, filterable=True, catalog="phones",
               subcategories=["smartphones", "tablets"]),
        _field("model", "text", filterable=True, subcategories=["smart_watches", "phone_accessories"]),
        _field("brand", "text", filterable=True, subcategories=["phone_accessories"]),
        _field("storage", "select", _STORAGE_OPTS, filterable=True,
               subcategories=["smartphones", "tablets"]),
        _field("ram", "select", _RAM_OPTS, filterable=True, subcategories=["smartphones", "tablets"]),
        _field("color", "text", filterable=True,
               subcategories=["smartphones", "tablets", "smart_watches", "phone_accessories"]),
        _field("condition", "select", _CONDITION_SEALED, required=True, filterable=True,
               subcategories=["smartphones", "tablets", "smart_watches", "phone_accessories"]),
        _field("battery_health", "number", filterable=True, min=0, max=100,
               subcategories=["smartphones", "tablets"]),
        _field("sim_type", "select", _opts("physical", "esim", "dual"), filterable=True,
               subcategories=["smartphones", "tablets"]),
        _field("network", "select", _unit_opts("5G", "4G", "3G"), filterable=True,
               subcategories=["smartphones", "tablets"]),
        _field("warranty", "select", _WARRANTY_AGENT, filterable=True,
               subcategories=["smartphones", "tablets", "smart_watches"]),
        _field("repair_history", "select", _opts("never", "repaired", "unknown"), filterable=True,
               subcategories=["smartphones", "tablets"]),
        _field("accessories_included", "multi", _opts("box", "charger", "cable", "case", "earbuds"),
               subcategories=["smartphones", "tablets"]),
        _field("region_version", "select", [_opt("gcc"), _opt("egypt"), _opt("global"), _opt("other")],
               filterable=True, subcategories=["smartphones", "tablets"]),
        _field("down_payment", "number", filterable=True,
               subcategories=["smartphones", "tablets"]),
        _field("monthly_installment", "number", filterable=True,
               subcategories=["smartphones", "tablets"]),
        _field("installment_months", "number", filterable=True,
               min=1, max=360, subcategories=["smartphones", "tablets"]),
        _field("number_pattern", "text", required=True, subcategories=["phone_numbers"]),
        _field("operator", "select",
               [_brand(n) for n in ("STC", "Mobily", "Zain", "Etisalat EG", "Vodafone EG",
                                    "Orange EG", "WE", "du", "Ooredoo")] + [_opt("other")],
               required=True, filterable=True, subcategories=["phone_numbers"]),
    ],
    "electronics": [
        _field("brand", "catalog", required=True, filterable=True, catalog="electronics_brands"),
        _field("model", "text", required=True, filterable=True),
        _field("condition", "select", _CONDITION_SEALED, required=True, filterable=True),
        _field("warranty", "select", _WARRANTY_AGENT, filterable=True),
        _field("cpu", "text", filterable=True, subcategories=["laptops", "desktops"]),
        _field("ram", "select", _RAM_OPTS, filterable=True, subcategories=["laptops", "desktops"]),
        _field("storage", "select", _STORAGE_OPTS, filterable=True,
               subcategories=["laptops", "desktops"]),
        _field("gpu", "text", subcategories=["laptops", "desktops"]),
        _field("screen_size", "number", filterable=True,
               subcategories=["laptops", "desktops", "monitors", "tv"]),
        _field("resolution", "select", _opts("hd", "fhd", "4k", "8k"), filterable=True,
               subcategories=["tv", "monitors"]),
        _field("panel", "select", _opts("led", "oled", "qled", "mini_led"),
               subcategories=["tv", "monitors"]),
        _field("appliance_type", "catalog", required=True, filterable=True,
               catalog="appliance_types", subcategories=["appliances", "ac_cooling"]),
        _field("capacity", "text", subcategories=["appliances", "ac_cooling"]),
        _field("inverter", "boolean", filterable=True, subcategories=["appliances", "ac_cooling"]),
        _field("voltage", "select", _unit_opts("110V", "220V") + [
            _opt("dual_voltage", ("110V/220V", "110V/220V", "110V/220V", "110V/220V", "110V/220V", "110V/220V"))],
            subcategories=["appliances", "ac_cooling"]),
        _field("usage", "select", _opts("home_use", "commercial_use", "office_use", "industrial_use"),
               subcategories=["appliances", "ac_cooling"]),  # harvested
        _field("origin", "text", subcategories=["appliances", "ac_cooling"]),  # harvested
        _field("camera_type", "select", _opts("dslr", "mirrorless", "action", "drone", "lens"),
               filterable=True, subcategories=["cameras"]),
        _field("megapixels", "number", subcategories=["cameras"]),
        _field("instrument_type", "select",
               _opts("oud_instrument", "piano", "guitar", "violin", "drums",
                     "keyboard_instrument", "wind_instrument", "other"),
               filterable=True, subcategories=["musical_instruments"]),
        _field("audio_type", "select",
               [_opt("headphones"), _opt("earbuds"), _opt("speaker"), _opt("soundbar"),
                _opt("home_theater")],
               filterable=True, subcategories=["audio"]),
    ],
    # Phase 4 slice 4J-1: intent variants via visible_when post_type —
    # offer-only (company/vacancies/deadline/CV/benefits/kafala offer),
    # seeker-only (expected salary/notice/available-from/portfolio),
    # shared (title/experience/education/employment/workplace/skills/
    # languages/licenses). industry is derived from the sector
    # subcategory (never asked twice); negotiable is not a jobs field.
    "jobs": [
        _field("post_type", "select", [_opt("offer", ("عرض وظيفة", "Job Offered", "ملازمت کی پیشکش", "नौकरी की पेशकश", "চাকরির অফার", "Offre d'emploi")),
                                       _opt("seeker")],
               required=True, filterable=True),
        _field("job_title", "text", required=True),
        _field("industry", "select", _INDUSTRY_OPTS, filterable=True),
        _field("experience", "select", [_opt("exp_none"), _opt("1_2"), _opt("3_5"), _opt("6_10"), _opt("gt_10")],
               required=True, filterable=True),
        _field("experience_level", "select",
               _opts("entry", "junior", "mid", "senior", "lead", "manager", "director"),
               filterable=True),  # derived from experience
        _field("education", "select",
               [_opt("high_school"), _opt("diploma"), _opt("bachelor"), _opt("master"),
                _opt("phd"), _opt("none", ("بدون مؤهل", "No Degree", "بغیر ڈگری", "बिना डिग्री", "ডিগ্রি ছাড়া", "Sans diplôme"))],
               filterable=True),
        _field("employment_type", "select",
               [_opt("full_time"), _opt("part_time"), _opt("contract"),
                _opt("temporary"), _opt("internship"), _opt("freelance"),
                _opt("seasonal"), _opt("volunteer")],
               required=True, filterable=True),
        _field("workplace_type", "select",
               [_opt("on_site"), _opt("remote"), _opt("hybrid"),
                _opt("field_based")],
               required=True, filterable=True),
        _field("vacancies", "number", filterable=True, min=1, max=10000,
               visible_when={"field": "post_type", "in": ["offer"]}),
        _field("salary_mode", "select",
               [_opt("disclosed"), _opt("after_interview"), _opt("negotiable")],
               filterable=True,
               visible_when={"field": "post_type", "in": ["offer"]}),
        # No-fee job rule: employer offers must disclose salary
        # (required only where visible: post_type=offer).
        _field("salary_min", "number", filterable=True, required=True,
               visible_when={"field": "post_type", "in": ["offer"]}),
        _field("salary_max", "number", filterable=True,
               visible_when={"field": "post_type", "in": ["offer"]}),
        _field("expected_salary_min", "number", filterable=True,
               visible_when={"field": "post_type", "in": ["seeker"]}),
        _field("expected_salary_max", "number", filterable=True,
               visible_when={"field": "post_type", "in": ["seeker"]}),
        _field("salary_period", "select",
               _opts("monthly", "annual", "weekly", "daily", "hourly"),
               filterable=True),
        _field("salary_currency", "select", _CURRENCY_OPTS, filterable=True),
        _field("salary_includes", "multi",
               _opts("includes_allowances", "basic_only", "plus_commission",
                     "commission_only", "includes_housing",
                     "includes_transport"),
               visible_when={"field": "post_type", "in": ["offer"]}),
        _field("skills", "multi", _SKILL_OPTS, filterable=True),
        _field("skills_other", "text"),
        _field("languages", "multi", _opts("arabic", "english", "urdu", "hindi", "bengali", "french", "other"),
               filterable=True),
        _field("english_level", "select",
               [_opt("basic"), _opt("intermediate"), _opt("fluent"),
                _opt("native")],
               filterable=True),
        _field("licenses", "multi",
               _opts("driving_license", "heavy_vehicle_license",
                     "motorcycle_license", "health_practitioner_license",
                     "lawyer_license", "teacher_license", "forklift_license",
                     "welding_certificate", "food_safety_certificate",
                     "security_license"),
               filterable=True),
        _field("employer_type", "select",
               [_opt("company"), _opt("recruitment_agency"), _opt("individual"),
                _opt("government"), _opt("startup")],
               filterable=True,
               visible_when={"field": "post_type", "in": ["offer"]}),
        _field("company_name", "text",
               visible_when={"field": "post_type", "in": ["offer"]}),
        _field("company_size", "select",
               _unit_opts("1-10", "11-50", "51-200", "201-500", "500+") + [_opt("individual")],
               visible_when={"field": "post_type", "in": ["offer"]}),
        _field("benefits", "multi",
               [_opt("housing"), _opt("insurance"), _opt("social_insurance"),
                _opt("transport"), _opt("meals"), _opt("tickets"),
                _opt("commission"), _opt("bonuses"), _opt("training"),
                _opt("overtime")],
               filterable=True,
               visible_when={"field": "post_type", "in": ["offer"]}),
        _field("application_deadline", "date", filterable=True,
               visible_when={"field": "post_type", "in": ["offer"]}),
        _field("start_date", "date",
               visible_when={"field": "post_type", "in": ["offer"]}),
        _field("urgent_hiring", "boolean", filterable=True,
               visible_when={"field": "post_type", "in": ["offer"]}),
        _field("cv_required", "boolean",
               visible_when={"field": "post_type", "in": ["offer"]}),
        _field("gender_preference", "select", _opts("any", "male", "female"),
               visible_when={"field": "post_type", "in": ["offer"]}),
        _field("nationality_preference", "text",
               visible_when={"field": "post_type", "in": ["offer"]}),
        _field("available_from", "date", filterable=True,
               visible_when={"field": "post_type", "in": ["seeker"]}),
        _field("notice_period", "select",
               _opts("immediate", "one_week", "two_weeks", "one_month",
                     "two_months", "three_months"),
               filterable=True,
               visible_when={"field": "post_type", "in": ["seeker"]}),
        _field("portfolio_url", "url",
               visible_when={"field": "post_type", "in": ["seeker"]}),
        _field("work_schedule", "select",
               _opts("morning", "evening", "night_shift", "two_shifts",
                     "rotating_shifts", "weekend", "flexible")),
    ],
    "services": [
        _field("post_type", "select",
               [_opt("offer", ("تقديم خدمة", "Offer Service", "سروس فراہم کریں", "सेवा प्रदान करें", "সেবা প্রদান", "Proposer un service")),
                _opt("request", ("طلب خدمة", "Request Service", "سروس درکار", "सेवा अनुरोध", "সেবা চাই", "Demander un service"))],
               required=True, filterable=True),
        _field("pricing_type", "select",
               [_opt("hourly"), _opt("per_visit"), _opt("per_task"), _opt("per_m2"),
                _opt("subscription"), _opt("negotiable")],
               required=True, filterable=True),
        _field("rate", "number"),
        _field("experience", "select", [_opt("beginner"), _opt("1_3"), _opt("4_7"), _opt("8_plus")],
               filterable=True),
        _field("certified", "boolean", filterable=True),
        _field("available_24_7", "boolean", filterable=True),
        _field("frequency", "select",
               [_opt("once"), _opt("weekly"), _opt("biweekly"), _opt("monthly"),
                _opt("on_demand"), _opt("subscription")]),
        _field("service_area", "text"),
        # harvested conditional blocks (AuctionsServicesBoxes SVC_OPTIONS)
        _field("schedule_type", "select", _opts("now", "scheduled"), required=True,
               subcategories=["delivery", "moving", "car_transport"]),
        _field("delivery_date", "date", subcategories=["delivery", "moving", "car_transport"],
               visible_when={"field": "schedule_type", "in": ["scheduled"]}),
        _field("delivery_time_window", "select",
               _unit_opts("8-12", "12-16", "16-20", "20-24", "0-6"),
               subcategories=["delivery", "moving", "car_transport"],
               visible_when={"field": "schedule_type", "in": ["scheduled"]}),
        _field("pickup_location", "text", required=True,
               subcategories=["delivery", "moving", "car_transport"]),
        _field("dropoff_location", "text", required=True,
               subcategories=["delivery", "moving", "car_transport"]),
        _field("vehicle_type", "select",
               _opts("small_bike", "sedan_car", "suv_car", "pickup", "lorry", "big_truck",
                     "refrigerated_truck"),
               required=True, subcategories=["delivery", "moving", "car_transport"]),
        _field("load_type", "select", _opts("light_load", "medium_load", "heavy_load", "very_heavy_load"),
               subcategories=["delivery", "moving", "car_transport"]),
        _field("price_estimate", "number", subcategories=["delivery", "moving", "car_transport"]),
        _field("distance_km", "number", subcategories=["delivery", "moving", "car_transport"]),
        _field("delivery_recurrence", "select", [_opt("once"), _opt("daily"), _opt("weekly"), _opt("monthly")],
               subcategories=["delivery", "moving", "car_transport"]),
        _field("package_type", "select",
               [_opt("documents"), _opt("small_parcels"), _opt("furniture_pkg"),
                _opt("large_appliances"), _opt("commercial_goods"), _opt("other")],
               subcategories=["delivery", "moving", "car_transport"]),
        _field("property_size", "select",
               [_opt("studio", ("استوديو", "Studio", "اسٹوڈیو", "स्टूडियो", "স্টুডিও", "Studio"))] +
               _unit_opts("1", "2", "3", "4", "5+"),
               subcategories=["cleaning", "pest_control", "domestic_workers"]),
        _field("service_duration", "select",
               [_opt("one_hour"), _opt("two_hours"), _opt("half_day"), _opt("full_day"), _opt("multi_day")],
               required=True, subcategories=["cleaning", "pest_control", "domestic_workers"]),
        _field("preferred_time", "select",
               [_opt("morning"), _opt("evening"), _opt("weekend"), _opt("flexible")],
               subcategories=["cleaning", "pest_control", "domestic_workers"]),
        _field("materials_included", "select",
               [_opt("materials_by_provider"), _opt("materials_by_client"), _opt("negotiable")],
               subcategories=["cleaning", "pest_control"]),
        _field("project_type", "select",
               [_opt("website"), _opt("mobile_app"), _opt("branding"), _opt("ui_ux"),
                _opt("motion_graphics"), _opt("digital_marketing"), _opt("feasibility"),
                _opt("business_consulting"), _opt("translation"), _opt("content_writing"), _opt("other")],
               subcategories=["digital_marketing_design", "tech_support", "legal_accounting"]),
        _field("delivery_time", "select",
               [_opt("24h", ("24 ساعة", "24 Hours", "24 گھنٹے", "24 घंटे", "24 ঘণ্টা", "24 heures")),
                _opt("3_days", ("3 أيام", "3 Days", "3 دن", "3 दिन", "3 দিন", "3 jours")),
                _opt("1_week", ("أسبوع", "1 Week", "ایک ہفتہ", "1 सप्ताह", "1 সপ্তাহ", "1 semaine")),
                _opt("2_weeks", ("أسبوعان", "2 Weeks", "دو ہفتے", "2 सप्ताह", "2 সপ্তাহ", "2 semaines")),
                _opt("1_month", ("شهر", "1 Month", "ایک ماہ", "1 महीना", "1 মাস", "1 mois")),
                _opt("gt_1_month", ("أكثر من شهر", "Over a Month", "ایک ماہ سے زیادہ", "एक महीने से अधिक", "এক মাসের বেশি", "Plus d'un mois")),
                _opt("per_project")],
               subcategories=["digital_marketing_design", "tech_support", "legal_accounting"]),
        _field("revisions", "select",
               [_opt("one_revision", ("مراجعة واحدة", "One Revision", "ایک نظرثانی", "एक संशोधन", "একটি সংশোধন", "Une révision")),
                _opt("2_3_revisions", ("2-3 مراجعات", "2-3 Revisions", "2-3 نظرثانی", "2-3 संशोधन", "2-3 সংশোধন", "2-3 révisions")),
                _opt("until_satisfied", ("حتى الرضا التام", "Until Satisfied", "اطمینان تک", "संतुष्टि तक", "সন্তুষ্টি পর্যন্ত", "Jusqu'à satisfaction")),
                _opt("unspecified")],
               subcategories=["digital_marketing_design", "tech_support", "legal_accounting"]),
        _field("budget_range", "select",
               [_opt("lt_500", ("أقل من 500", "Under 500", "500 سے کم", "500 से कम", "500 এর কম", "Moins de 500"))] +
               _unit_opts("500-1000", "1000-3000", "3000-5000", "5000-10000") + [
                _opt("gt_10000", ("أكثر من 10000", "Over 10000", "10000 سے زیادہ", "10000 से अधिक", "10000 এর বেশি", "Plus de 10000")),
                _opt("per_offer", ("حسب العرض", "Per Offer", "پیشکش کے مطابق", "प्रस्ताव अनुसार", "অফার অনুযায়ী", "Selon offre"))],
               subcategories=["digital_marketing_design", "tech_support", "legal_accounting"]),
        _field("communication_method", "select",
               [_brand(n) for n in ("WhatsApp", "Zoom / Google Meet", "Email", "Slack / Discord")] + [
                _opt("phone", ("هاتف", "Phone", "فون", "फ़ोन", "ফোন", "Téléphone")),
                _opt("in_person")],
               subcategories=["digital_marketing_design", "tech_support", "legal_accounting", "tutoring"]),
        _field("subject", "select",
               [_opt("math"), _opt("science"), _opt("biology"), _opt("english"), _opt("arabic"),
                _opt("computer_programming"), _opt("design_subject"), _opt("music"), _opt("quran"),
                _opt("primary_foundation"), _opt("foreign_languages"), _opt("other")],
               subcategories=["tutoring"]),
        _field("level", "select",
               [_opt("kindergarten"), _opt("primary"), _opt("intermediate"), _opt("secondary"),
                _opt("university"), _opt("prep_skills"), _opt("adults")],
               subcategories=["tutoring"]),
        _field("session_duration", "select",
               [_opt("30_min", ("30 دقيقة", "30 Minutes", "30 منٹ", "30 मिनट", "30 মিনিট", "30 minutes")),
                _opt("45_min", ("45 دقيقة", "45 Minutes", "45 منٹ", "45 मिनट", "45 মিনিট", "45 minutes")),
                _opt("one_hour"), _opt("90_min", ("ساعة ونصف", "90 Minutes", "ڈیڑھ گھنٹہ", "90 मिनट", "90 মিনিট", "90 minutes")),
                _opt("two_hours")],
               subcategories=["tutoring"]),
        _field("sessions_count", "select",
               [_opt("one_session", ("جلسة واحدة", "One Session", "ایک سیشن", "एक सत्र", "একটি সেশন", "Une séance")),
                _opt("5_sessions", ("5 جلسات", "5 Sessions", "5 سیشنز", "5 सत्र", "5 সেশন", "5 séances")),
                _opt("10_sessions", ("10 جلسات", "10 Sessions", "10 سیشنز", "10 सत्र", "10 সেশন", "10 séances")),
                _opt("20_sessions", ("20 جلسة", "20 Sessions", "20 سیشنز", "20 सत्र", "20 সেশন", "20 séances")),
                _opt("monthly_subscription", ("شهري (اشتراك)", "Monthly Subscription", "ماہانہ سبسکرپشن", "मासिक सब्सक्रिप्शन", "মাসিক সাবস্ক্রিপশন", "Abonnement mensuel")),
                _opt("negotiable")],
               subcategories=["tutoring"]),
        _field("delivery_mode", "select",
               [_opt("online"), _opt("at_student_home"), _opt("at_teacher_place"), _opt("hybrid_mode")],
               subcategories=["tutoring"]),
        _field("edu_schedule", "select",
               [_opt("morning"), _opt("evening"), _opt("weekend"), _opt("daily"), _opt("flexible")],
               subcategories=["tutoring"]),
    ],
    "furniture": [
        _field("furniture_type", "catalog", required=True, filterable=True, catalog="furniture_types"),
        _field("condition", "select",
               [_opt("new"), _opt("like_new"), _opt("excellent"), _opt("good"), _opt("needs_restoration")],
               required=True, filterable=True),
        _field("material", "select",
               _opts("natural_wood", "mdf", "metal", "fabric", "genuine_leather", "faux_leather",
                     "plastic", "glass", "rattan", "marble", "other"),
               filterable=True),
        _field("color", "select", _COLORS, filterable=True),
        _field("usage_duration", "select",
               [_opt("unused"), _opt("lt_6m"), _opt("6m_1y"), _opt("1_3y"), _opt("3_5y"), _opt("gt_5y")],
               filterable=True),
        _field("dimensions", "text"),
        _field("pieces_count", "number"),
        _field("delivery_available", "boolean", filterable=True),
        _field("size", "select",
               [_opt("small"), _opt("medium"), _opt("large"), _opt("xl"),
                _opt("single_bed"), _opt("double_bed"), _opt("king"), _opt("queen")],
               filterable=True),  # harvested
        _field("location_room", "select",
               [_opt("majlis_room"), _opt("living_room"), _opt("bedroom_room"), _opt("kids_room"),
                _opt("kitchen_room"), _opt("office_room"), _opt("outdoor_area"), _opt("entrance"),
                _opt("other")]),  # harvested
    ],
    "livestock": [
        _field("breed", "catalog", required=True, filterable=True, catalog="livestock_breeds",
               subcategories=["camels", "horses", "sheep_goats", "cattle", "buffalo",
                              "birds_poultry", "falcons", "cats", "dogs", "rabbits_small"]),
        _field("age_months", "number", filterable=True,
               subcategories=["camels", "horses", "sheep_goats", "cattle", "birds_poultry",
                              "falcons", "cats", "dogs", "fish", "rabbits_small", "turtles"]),
        _field("gender", "select", [_opt("male"), _opt("female"), _opt("pair"), _opt("unspecified")],
               filterable=True,
               subcategories=["camels", "horses", "sheep_goats", "cattle", "birds_poultry",
                              "falcons", "cats", "dogs", "fish", "rabbits_small", "turtles"]),
        _field("health_status", "select",
               [_opt("healthy"), _opt("under_treatment"), _opt("vaccinated_full"),
                _opt("vaccinated_partial"), _opt("not_vaccinated"), _opt("pregnant")],
               filterable=True,
               subcategories=["camels", "horses", "sheep_goats", "cattle", "birds_poultry",
                              "falcons", "cats", "dogs", "fish", "rabbits_small", "turtles"]),
        _field("weight_kg", "number"),
        _field("quantity", "number", filterable=True),
        _field("purpose", "select",
               [_opt("sale"), _opt("breeding"), _opt("slaughter"), _opt("milk_production"),
                _opt("pet"), _opt("racing"), _opt("show"), _opt("adoption")],
               filterable=True,
               subcategories=["camels", "horses", "sheep_goats", "cattle", "birds_poultry",
                              "falcons", "cats", "dogs", "fish", "rabbits_small", "turtles"]),
        _field("cage_type", "select",
               [_opt("single_cage"), _opt("group_cage"), _opt("breeding_cage"), _opt("open_barn"),
                _opt("closed_barn"), _opt("ground_barn"), _opt("battery_cage")],
               filterable=True, subcategories=["birds_poultry"]),
        _field("flock_count", "number", subcategories=["birds_poultry"]),
        _field("training_level", "select",
               [_opt("untrained"), _opt("beginner"), _opt("intermediate"), _opt("advanced"),
                _opt("champion")],
               filterable=True, subcategories=["horses", "falcons"]),
        _field("horse_usage", "select",
               [_opt("racing"), _opt("breeding"), _opt("riding"), _opt("show"), _opt("trade")],
               filterable=True, subcategories=["horses"]),
        _field("falcon_type", "text", subcategories=["falcons"]),
        _field("vaccinated", "boolean", filterable=True, subcategories=["cats", "dogs"]),
        _field("trained", "boolean", subcategories=["cats", "dogs"]),
        _field("pedigree", "boolean", filterable=True, subcategories=["cats", "dogs", "horses"]),
    ],
    "personal": [
        _field("item_type", "text", required=True),
        _field("brand", "catalog", filterable=True, catalog="fashion_brands"),
        _field("size", "text", filterable=True,
               subcategories=["men_clothes", "women_clothes", "kids_clothes", "shoes"]),
        _field("gender", "select", [_opt("men"), _opt("women"), _opt("kids_gender"), _opt("unisex")],
               filterable=True),
        _field("condition", "select",
               [_opt("new_with_tags"), _opt("new"), _opt("like_new"), _opt("excellent"), _opt("good")],
               required=True, filterable=True),
        _field("color", "select", _COLORS, filterable=True),
        _field("material", "select",
               [_opt("gold"), _opt("silver"), _opt("steel"), _opt("leather_mat"), _opt("other")],
               filterable=True, subcategories=["watches", "jewelry"]),
        _field("authenticity", "select", _opts("original_with_box", "original", "replica"),
               filterable=True, subcategories=["watches", "jewelry", "bags"]),
        # UX journey closure 2026-12-12: karat + weight are the price
        # drivers for gold/jewelry in EG/Gulf — structured + filterable.
        _field("gold_karat", "select", filterable=True, subcategories=["jewelry"],
               options=_unit_opts("24K", "22K", "21K", "18K", "14K", "9K"),
               labels=("العيار", "Gold Karat", "سونے کا قیراط", "सोने का कैरेट",
                       "সোনার ক্যারাট", "Carat de l'or")),
        _field("weight_grams", "number", filterable=True, min=0, max=100000,
               subcategories=["jewelry"],
               labels=("الوزن (غرام)", "Weight (grams)", "وزن (گرام)",
                       "वजन (ग्राम)", "ওজন (গ্রাম)", "Poids (grammes)")),
        _field("stones", "text", subcategories=["jewelry"],
               labels=("الأحجار", "Stones", "پتھر", "रत्न", "পাথর", "Pierres")),
        _field("collectible_type", "text", required=True, subcategories=["collectibles"]),
        _field("era", "text", subcategories=["collectibles"]),
    ],
    "beauty_health": [
        _field("item_type", "text", required=True),
        _field("brand", "catalog", filterable=True, catalog="beauty_brands"),
        _field("condition", "select", [_opt("new_sealed"), _opt("new"), _opt("used")],
               required=True, filterable=True),
        _field("expiry_date", "date"),
        _field("volume_ml", "number"),
        _field("equipment_type", "text", required=True, subcategories=["medical_equipment"]),
    ],
    "kids": [
        _field("item_type", "catalog", required=True, filterable=True, catalog="kids_item_types"),
        _field("age_range", "select",
               [_opt("0_6m"), _opt("6_12m"), _opt("1_2y"), _opt("3_5y_age"), _opt("6_9y"), _opt("10_plus")],
               required=True, filterable=True),
        _field("gender", "select", [_opt("boy"), _opt("girl"), _opt("unisex")], filterable=True),
        _field("brand", "text", filterable=True),
        _field("condition", "select", [_opt("new"), _opt("like_new"), _opt("excellent"), _opt("good")],
               required=True, filterable=True),
    ],
    "games": [
        _field("platform", "select",
               [_opt("ps5"), _opt("ps4"), _opt("xbox_series"), _opt("xbox_one"), _opt("switch"),
                _opt("pc"), _opt("mobile_platform"), _opt("retro"), _opt("other")],
               required=True, filterable=True),
        _field("game_title", "text", filterable=True, subcategories=["video_games", "game_cards"]),
        _field("region", "select", [_opt("arabic"), _opt("english"), _opt("asian"),
                                    _opt("european"), _opt("american")],
               filterable=True),
        _field("condition", "select", [_opt("new_sealed"), _opt("like_new"), _opt("excellent"), _opt("good")],
               required=True, filterable=True),
        _field("account_included", "boolean"),
        _field("storage", "select", _STORAGE_OPTS, filterable=True, subcategories=["consoles"]),
        _field("controllers_count", "number", subcategories=["consoles"]),
    ],
    "sports": [
        _field("sport_type", "catalog", required=True, filterable=True, catalog="sports_types"),
        _field("brand", "text", filterable=True),
        _field("size", "text"),
        _field("condition", "select", [_opt("new"), _opt("like_new"), _opt("excellent"), _opt("good")],
               required=True, filterable=True),
    ],
    "garden": [
        _field("item_kind", "select",
               [_opt("plant"), _opt("seeds"), _opt("soil_fertilizer"), _opt("garden_tools_kind"),
                _opt("irrigation_kind"), _opt("outdoor_furniture_kind")],
               required=True, filterable=True),
        _field("plant_type", "text", subcategories=["plants", "seeds_soil"]),
        _field("size", "select", [_opt("small"), _opt("medium"), _opt("large"), _opt("xl")],
               filterable=True),
        _field("condition", "select", [_opt("new"), _opt("like_new"), _opt("excellent"), _opt("good")],
               filterable=True),
    ],
    "books": [
        _field("title", "text", required=True,
               subcategories=["academic", "schoolbooks", "religious", "novels_literature",
                              "children_books", "magazines"]),
        _field("author", "text",
               subcategories=["academic", "schoolbooks", "religious", "novels_literature",
                              "children_books", "magazines"]),
        _field("language", "select",
               [_opt("arabic"), _opt("english"), _opt("urdu"), _opt("hindi"), _opt("bengali"),
                _opt("french"), _opt("other")],
               filterable=True),
        _field("condition", "select", [_opt("new"), _opt("excellent"), _opt("good")],
               required=True, filterable=True,
               subcategories=["academic", "schoolbooks", "religious", "novels_literature",
                              "children_books", "magazines"]),
        _field("subject", "select",
               [_opt("academic_subject"), _opt("religious_subject"), _opt("novel_subject"),
                _opt("children_subject"), _opt("self_development"), _opt("business_subject"),
                _opt("science_subject"), _opt("history_subject"), _opt("other")],
               filterable=True),
        _field("course_format", "select", [_opt("recorded"), _opt("live"), _opt("in_person")],
               filterable=True, subcategories=["online_courses", "tutoring_courses"]),
        _field("level", "select", [_opt("beginner"), _opt("intermediate"), _opt("advanced")],
               filterable=True, subcategories=["online_courses", "tutoring_courses"]),
        _field("duration_hours", "number", subcategories=["online_courses", "tutoring_courses"]),
        _field("certificate", "boolean", filterable=True,
               subcategories=["online_courses", "tutoring_courses"]),
    ],
    "food": [
        _field("food_type", "select",
               [_opt("homemade_food"), _opt("sweets_food"), _opt("honey"), _opt("dates"),
                _opt("coffee"), _opt("tea"), _opt("groceries_food"), _opt("catering_food")],
               required=True, filterable=True),
        _field("weight", "text"),
        _field("production_date", "date"),
        _field("expiry_date", "date"),
        _field("delivery_available", "boolean", filterable=True),
        _field("min_order", "text"),
    ],
    "business": [
        _field("biz_kind", "select",
               [_opt("shop_biz"), _opt("company_biz"), _opt("assets_biz"), _opt("partnership"),
                _opt("franchise"), _opt("license_biz")],
               required=True, filterable=True),
        _field("industry", "select", _INDUSTRY_OPTS, filterable=True),
        _field("monthly_revenue", "number"),
        _field("monthly_rent", "number"),
        _field("years_operating", "number"),
        _field("staff_count", "number"),
    ],
    "equipment": [
        _field("equipment_type", "catalog", required=True, filterable=True, catalog="equipment_types"),
        _field("brand", "catalog", filterable=True, catalog="equipment_brands"),
        _field("year", "number", filterable=True, min=1970, max=2027),
        _field("hours_used", "number", filterable=True),
        _field("condition", "select",
               [_opt("new"), _opt("like_new"), _opt("excellent"), _opt("good"),
                _opt("needs_repair"), _opt("for_parts")],
               required=True, filterable=True),
        _field("deal_type", "select", [_opt("sale"), _opt("rent"), _opt("both")],
               required=True, filterable=True),
        _field("rental_period", "select",
               [_opt("daily"), _opt("weekly"), _opt("monthly"), _opt("quarterly"),
                _opt("yearly"), _opt("per_project")],
               filterable=True, visible_when={"field": "deal_type", "in": ["rent", "both"]}),
        _field("insurance_required", "select",
               [_opt("full_insurance"), _opt("basic_insurance"), _opt("none"), _opt("negotiable")],
               visible_when={"field": "deal_type", "in": ["rent", "both"]}),
        _field("availability", "select",
               [_opt("available_now"), _opt("within_week"), _opt("scheduled"), _opt("partially_booked")]),
        _field("location_type", "select",
               [_opt("workshop_location"), _opt("worksite_location"), _opt("storage_location"),
                _opt("mobile_location")]),  # harvested
    ],
    "tickets_events": [
        _field("ticket_type", "select",
               [_opt("concert"), _opt("sports_event"), _opt("travel_ticket"), _opt("theater"),
                _opt("exhibition"), _opt("other")],
               required=True, filterable=True),
        _field("event_name", "text", required=True),
        _field("event_date", "date", required=True, filterable=True),
        _field("quantity", "number", filterable=True),
        _field("seat_class", "text"),
        _field("transfer_method", "select",
               [_opt("electronic_transfer"), _opt("paper"), _opt("account_transfer")],
               filterable=True),
    ],
    "auctions": [
        _field("starting_bid", "number", required=True),
        _field("min_increment", "number", required=True),
        _field("end_date", "datetime", required=True),
        _field("item_type", "text", required=True),
        _field("condition", "select",
               [_opt("new"), _opt("like_new"), _opt("excellent"), _opt("good"),
                _opt("collectors"), _opt("needs_restoration"), _opt("antique")],
               filterable=True),
        # harvested auction box fields (parity for 1E/1F)
        _field("category_type", "select",
               [_opt("cars_cat", ("سيارات", "Cars", "گاڑیاں", "कारें", "গাড়ি", "Voitures")),
                _opt("realestate_cat", ("عقارات", "Real Estate", "جائیداد", "रियल एस्टेट", "রিয়েল এস্টেট", "Immobilier")),
                _opt("luxury_watches", ("ساعات وإكسسوارات فاخرة", "Luxury Watches & Accessories", "لگژری گھڑیاں", "लक्ज़री घड़ियाँ", "বিলাসবহুল ঘড়ি", "Montres de luxe")),
                _opt("jewelry_cat", ("مجوهرات", "Jewelry", "زیورات", "गहने", "গহনা", "Bijoux")),
                _opt("antiques_cat", ("تحف وأنتيكات", "Antiques", "نوادرات", "प्राचीन", "প্রাচীন", "Antiquités")),
                _opt("rare_coins", ("نوادر وعملات", "Rare Items & Coins", "نوادر و سکے", "दुर्लभ और सिक्के", "বিরল ও মুদ্রা", "Rares & Monnaies")),
                _opt("electronics_cat", ("إلكترونيات", "Electronics", "الیکٹرانکس", "इलेक्ट्रॉनिक्स", "ইলেকট্রনিক্স", "Électronique")),
                _opt("art_handmade", ("فن وأعمال يدوية", "Art & Handmade", "فن و دستکاری", "कला और हस्तशिल्प", "শিল্প ও হস্তশিল্প", "Art & Artisanat")),
                _opt("luxury_fashion", ("أزياء فاخرة", "Luxury Fashion", "لگژری فیشن", "लक्ज़री फैशन", "বিলাসবহুল ফ্যাশন", "Mode de luxe")),
                _opt("plates_cat", ("لوحات سيارات مميزة", "Special Plates", "خصوصی پلیٹس", "विशेष प्लेट", "বিশেষ প্লেট", "Plaques spéciales")),
                _opt("livestock_cat", ("ماشية وخيل", "Livestock & Horses", "مویشی و گھوڑے", "पशुधन और घोड़े", "গবাদিপশু ও ঘোড়া", "Bétail & Chevaux")),
                _opt("other")],
               filterable=True),
        _field("auction_duration", "select",
               [_opt("3_days", ("3 أيام", "3 Days", "3 دن", "3 दिन", "3 দিন", "3 jours")),
                _opt("5_days", ("5 أيام", "5 Days", "5 دن", "5 दिन", "5 দিন", "5 jours")),
                _opt("7_days", ("7 أيام", "7 Days", "7 دن", "7 दिन", "7 দিন", "7 jours")),
                _opt("custom_date", ("حسب التاريخ المحدد", "Custom Date", "مقررہ تاریخ", "निर्धारित तिथि", "নির্ধারিত তারিখ", "Date personnalisée"))]),
        # UX journey closure 2026-12-12: legacy auction subcategories
        # inherit the identity fields of the underlying category (a car
        # auction asks brand/model/year/km; a property auction asks
        # deal/area/rooms). Format-over-category remains the main path.
        _field("brand", "catalog", filterable=True, catalog="cars",
               subcategories=["car_auctions"]),
        _field("model", "catalog", filterable=True, catalog="cars",
               subcategories=["car_auctions"]),
        _field("year", "number", filterable=True, min=1920, max=2027,
               subcategories=["car_auctions"]),
        _field("kilometers", "number", filterable=True,
               subcategories=["car_auctions"]),
        _field("transmission", "select", _opts("automatic", "manual"),
               filterable=True, subcategories=["car_auctions"]),
        _field("fuel_type", "select",
               _opts("petrol", "diesel", "hybrid", "electric", "phev"),
               filterable=True, subcategories=["car_auctions"]),
        _field("deal_type", "select", _opts("sale", "rent", "takeover"),
               filterable=True, subcategories=["real_estate_auctions"]),
        _field("area_m2", "number", filterable=True,
               subcategories=["real_estate_auctions"]),
        _field("rooms", "number", filterable=True,
               subcategories=["real_estate_auctions"]),
        _field("bathrooms", "number", filterable=True,
               subcategories=["real_estate_auctions"]),
        _field("provenance", "text", subcategories=["antiques", "rare_items"],
               labels=("المصدر / تاريخ القطعة", "Provenance", "ماخذ",
                       "उत्पत्ति", "উৎস", "Provenance")),
        _field("certified", "boolean", filterable=True,
               subcategories=["antiques", "rare_items"],
               labels=("موثّقة بشهادة", "Certified", "تصدیق شدہ",
                       "प्रमाणित", "প্রত্যয়িত", "Certifié")),
        _field("shipping_option", "select",
               [_opt("pickup_from_seller"), _opt("ship_city"), _opt("ship_country"),
                _opt("ship_international"), _opt("negotiable")]),
        _field("payment_method", "select",
               [_opt("bank_transfer"), _opt("cash_on_delivery"),
                _opt("apple_stc_pay", ("Apple Pay / STC Pay",) * 6),
                _opt("card_payment"), _opt("cash_only")]),
    ],
    "all": [
        _field("item_type", "text", required=True),
        _field("condition", "select", _opts("new", "used"), filterable=True),
        _field("post_type", "select", _opts("lost_item", "found_item"),
               required=True, filterable=True, subcategories=["lost_found"]),
    ],
}

# negotiable is a global price flag on every listing (competitor gap-fill),
# except jobs: salary negotiability is salary_mode (Phase 4 slice 4J-1).
for _cat_key, _cat_fields in _FIELDS.items():
    if _cat_key != "jobs":
        _cat_fields.append(_field("negotiable", "boolean", filterable=True))

# industries / services_tree catalogs derive from the definitions above
CATALOGS["industries"] = {"kind": "types", "entries": list(_INDUSTRY_OPTS)}
CATALOGS["services_tree"] = {
    "kind": "types",
    "entries": [
        {"key": s[0], "labels": _l(s[1:7])} for s in _SUB_DEFS["services"]
    ],
}

# Brand-list completion (2027-01-01): electronics/appliance/equipment/
# fashion/beauty brands from backend/catalog_expansion.py, merged
# before the explicit 'other' row, de-duplicated.
try:
    from catalog_expansion import TAXONOMY_BRAND_ADDITIONS as _BRAND_ADD
except ImportError:
    try:
        from backend.catalog_expansion import TAXONOMY_BRAND_ADDITIONS as _BRAND_ADD
    except ImportError:
        _BRAND_ADD = {}
for (_cat_name, _group), _brands in _BRAND_ADD.items():
    _cat = CATALOGS.get(_cat_name)
    if not isinstance(_cat, dict) or not _brands:
        continue
    if _cat.get("groups") is not None:
        _entries = _cat["groups"].setdefault(_group, [])
    else:
        _entries = _cat.setdefault("entries", [])
    _seen = {e.get("key") for e in _entries if isinstance(e, dict)}
    _other = [e for e in _entries if isinstance(e, dict) and e.get("key") == "other"]
    _entries[:] = [e for e in _entries
                   if not (isinstance(e, dict) and e.get("key") == "other")]
    for _brand in _brands:
        if _brand not in _seen:
            _entries.append({"key": _brand, "labels": {
                "ar": _brand, "en": _brand, "ur": _brand,
                "hi": _brand, "bn": _brand, "fr": _brand}})
            _seen.add(_brand)
    _entries.extend(_other or [{"key": "other", "labels": {
        "ar": "آخر", "en": "Other", "ur": "دیگر",
        "hi": "अन्य", "bn": "অন্যান্য", "fr": "Autre"}}])
del _BRAND_ADD


# ============================================================================
# Country-scoped fields (dialect spec §2, 2026-12-10). `countries` on a field
# = visible/validated only there; absence = all countries. Labels ar are the
# generic form; per-country wording lives in AR_COUNTRY_OVERRIDES below.
# None are required: country fields must never break existing posting flows.
# ============================================================================
GULF_COUNTRIES = ["SA", "AE", "KW", "QA", "BH", "OM"]
ALL_COUNTRIES = GULF_COUNTRIES + ["EG"]

_COUNTRY_FIELDS = {
    "cars": [
        _field("registration_valid_until", "date", filterable=True,
               labels=("انتهاء الاستمارة", "Registration Valid Until",
                       "رجسٹریشن ختم", "पंजीकरण समाप्ति", "রেজিস্ট্রেশন মেয়াদ",
                       "Validité d'immatriculation")),
        _field("traffic_department", "text", countries=["EG"],
               labels=("المرور", "Traffic Department", "ٹریفک محکمہ",
                       "यातायात विभाग", "ট্রাফিক বিভাগ", "Service des immatriculations")),
        _field("ownership_transfer_method", "select", filterable=True,
               countries=["EG"],
               options=[
                   _opt("registered_contract", ("عقد مسجل شهر عقاري", "Registered Contract",
                        "رجسٹرڈ معاہدہ", "पंजीकृत अनुबंध", "নিবন্ধিত চুক্তি", "Contrat enregistré")),
                   _opt("sale_power_of_attorney", ("توكيل بيع", "Sale Power of Attorney",
                        "فروخت کا مختار نامہ", "बिक्री मुख्तारनामा", "বিক্রয় পাওয়ার অব অ্যাটর্নি", "Procuration de vente")),
                   _opt("management_power_of_attorney", ("توكيل إدارة", "Management Power of Attorney",
                        "انتظامی مختار نامہ", "प्रबंधन मुख्तारनामा", "ব্যবস্থাপনা পাওয়ার অব অ্যাটর্নি", "Procuration de gestion")),
                   _opt("preliminary_contract", ("عقد ابتدائي", "Preliminary Contract",
                        "ابتدائی معاہدہ", "प्रारंभिक अनुबंध", "প্রাথমিক চুক্তি", "Contrat préliminaire")),
               ],
               labels=("طريقة نقل الملكية", "Ownership Transfer Method",
                       "ملکیت منتقلی کا طریقہ", "स्वामित्व हस्तांतरण विधि",
                       "মালিকানা হস্তান্তর পদ্ধতি", "Mode de transfert de propriété")),
        _field("paint_status", "select", filterable=True,
               options=[
                   _opt("factory_paint", ("بدي وكالة", "Factory Paint", "فیکٹری پینٹ",
                        "फैक्टरी पेंट", "ফ্যাক্টরি পেইন্ট", "Peinture d'origine")),
                   _opt("exterior_respray", ("رش خارجي", "Exterior Respray", "بیرونی رش",
                        "बाहरी रीस्प्रे", "বাইরের রিস্প্রে", "Repeint extérieur")),
                   _opt("interior_respray", ("رش داخلي", "Interior Respray", "اندرونی رش",
                        "भीतरी रीस्प्रे", "ভেতরের রিস্প্রে", "Repeint intérieur")),
                   _opt("bodywork", ("سمكرة", "Bodywork", "باڈی ورک", "बॉडीवर्क",
                        "বডিওয়ার্ক", "Carrosserie")),
               ],
               labels=("حالة البدي والبوية", "Paint & Body Status", "پینٹ حالت",
                       "पेंट स्थिति", "পেইন্ট অবস্থা", "État de la peinture")),
        _field("first_owner", "boolean", filterable=True,
               labels=("أول مالك", "First Owner", "پہلا مالک", "पहला मालिक",
                       "প্রথম মালিক", "Premier propriétaire")),
        _field("agency_maintenance", "boolean", filterable=True,
               labels=("صيانة وكالة", "Agency Maintenance", "ایجنسی دیکھ بھال",
                       "एजेंसी रखरखाव", "এজেন্সি রক্ষণাবেক্ষণ", "Entretien en concession")),
        _field("plate_distinctive", "boolean", filterable=True,
               countries=GULF_COUNTRIES,
               labels=("لوحة مميزة", "Distinctive Plate", "ممتاز پلیٹ",
                       "विशेष प्लेट", "বিশেষ প্লেট", "Plaque distinctive")),
        _field("lease_final_payment", "number", countries=["SA"],
               visible_when={"field": "ownership", "in": ["lease_transfer"]},
               labels=("الدفعة الأخيرة (تنازل)", "Final Lease Payment",
                       "آخری ادائیگی", "अंतिम भुगतान", "শেষ কিস্তি", "Dernier paiement")),
    ],
    "phones": [
        _field("first_owner", "boolean", filterable=True,
               labels=("أول مالك", "First Owner", "پہلا مالک", "पहला मालिक",
                       "প্রথম মালিক", "Premier propriétaire")),
        _field("customs_paid", "boolean", filterable=True, countries=["EG"],
               labels=("مدفوع الضريبة", "Tax Paid", "ٹیکس ادا شدہ", "कर भुगतान",
                       "কর পরিশোধিত", "Taxe payée")),
        _field("warranty_region", "select", filterable=True,
               options=[
                   _opt("local_warranty", ("ضمان محلي", "Local Warranty", "مقامی وارنٹی",
                        "स्थानीय वारंटी", "স্থানীয় ওয়ারেন্টি", "Garantie locale")),
                   _opt("international_warranty", ("ضمان دولي", "International Warranty",
                        "بین الاقوامی وارنٹی", "अंतरराष्ट्रीय वारंटी", "আন্তর্জাতিক ওয়ারেন্টি",
                        "Garantie internationale")),
                   _opt("uae_warranty", ("ضمان إماراتي", "UAE Warranty", "اماراتی وارنٹی",
                        "UAE वारंटी", "UAE ওয়ারেন্টি", "Garantie EAU")),
               ],
               labels=("نوع الضمان", "Warranty Type", "وارنٹی قسم", "वारंटी प्रकार",
                       "ওয়ারেন্টি ধরন", "Type de garantie")),
    ],
    "electronics": [
        _field("warranty_region", "select", filterable=True,
               options=[
                   _opt("local_warranty", ("ضمان محلي", "Local Warranty", "مقامی وارنٹی",
                        "स्थानीय वारंटी", "স্থানীয় ওয়ারেন্টি", "Garantie locale")),
                   _opt("international_warranty", ("ضمان دولي", "International Warranty",
                        "بین الاقوامی وارنٹی", "अंतरराष्ट्रीय वारंटी", "আন্তর্জাতিক ওয়ারেন্টি",
                        "Garantie internationale")),
                   _opt("uae_warranty", ("ضمان إماراتي", "UAE Warranty", "اماراتی وارنٹی",
                        "UAE वारंटी", "UAE ওয়ারেন্টি", "Garantie EAU")),
               ],
               labels=("نوع الضمان", "Warranty Type", "وارنٹی قسم", "वारंटी प्रकार",
                       "ওয়ারেন্টি ধরন", "Type de garantie")),
        _field("appliance_capacity_eg", "text", countries=["EG"],
               subcategories=["appliances"],
               labels=("القدم / اللتر", "Capacity (ft/L)", "گنجائش", "क्षमता",
                       "ধারণক্ষমতা", "Capacité")),
        _field("gas_cylinder", "boolean", filterable=True, countries=["EG"],
               subcategories=["appliances"],
               labels=("أنبوبة بوتاجاز بالمنظم", "Gas Cylinder with Regulator",
                       "گیس سلنڈر", "गैस सिलेंडर", "গ্যাস সিলিন্ডার", "Bouteille de gaz")),
    ],
    "realestate": [
        _field("tenant_type", "select", filterable=True, countries=GULF_COUNTRIES,
               options=[
                   _opt("families", ("عوائل", "Families", "خاندان", "परिवार", "পরিবার", "Familles")),
                   _opt("bachelors", ("عزاب", "Bachelors", "کنوارے", "कुंवारे", "ব্যাচেলর", "Célibataires")),
                   _opt("female_employees", ("موظفات", "Female Employees", "خواتین ملازمین",
                        "महिला कर्मचारी", "নারী কর্মী", "Employées")),
                   _opt("workers", ("عمال", "Workers", "مزدور", "मज़दूर", "শ্রমিক", "Ouvriers")),
                   _opt("companies", ("شركات", "Companies", "کمپنیاں", "कंपनियाँ", "কোম্পানি", "Entreprises")),
               ],
               labels=("نوع السكن", "Tenant Type", "کرایہ دار قسم", "किरायेदार प्रकार",
                       "ভাড়াটে ধরন", "Type de locataire")),
        _field("rent_payment_terms", "select", filterable=True,
               countries=GULF_COUNTRIES,
               options=[
                   _opt("one_payment", ("دفعة واحدة", "One Payment", "ایک ادائیگی",
                        "एक भुगतान", "এক কিস্তি", "Un paiement")),
                   _opt("two_payments", ("دفعتين", "Two Payments", "دو ادائیگیاں",
                        "दो भुगतान", "দুই কিস্তি", "Deux paiements")),
                   _opt("monthly_payment", ("شهري", "Monthly", "ماہانہ", "मासिक",
                        "মাসিক", "Mensuel")),
               ],
               labels=("طريقة دفع الإيجار", "Rent Payment Terms", "کرایہ ادائیگی",
                       "किराया भुगतान", "ভাড়া পরিশোধ", "Paiement du loyer")),
        _field("ejar_registered", "boolean", filterable=True, countries=["SA"],
               labels=("موثق في إيجار", "Ejar Registered", "ایجار میں درج",
                       "एजार पंजीकृत", "এজার নিবন্ধিত", "Enregistré Ejar")),
        _field("trakheesi_permit", "text", countries=["AE"],
               labels=("رقم تصريح الإعلان", "Advert Permit No.", "اشتہار اجازت نمبر",
                       "विज्ञापन परमिट नंबर", "বিজ্ঞাপন পারমিট নম্বর", "N° de permis d'annonce")),
        _field("ownership_document_eg", "select", filterable=True, countries=["EG"],
               options=[
                   _opt("registered_deed", ("عقد مسجل شهر عقاري", "Registered Deed",
                        "رجسٹرڈ دستاویز", "पंजीकृत दस्तावेज़", "নিবন্ধিত দলিল", "Acte enregistré")),
                   _opt("registrable", ("قابل للتسجيل", "Registrable", "قابل رجسٹریشن",
                        "पंजीकरण योग्य", "নিবন্ধনযোগ্য", "Enregistrable")),
                   _opt("signature_validity", ("صحة توقيع", "Signature Validity Ruling",
                        "دستخط درستگی", "हस्ताक्षर वैधता", "স্বাক্ষর বৈধতা", "Validité de signature")),
                   _opt("ownership_chain", ("تسلسل ملكية", "Ownership Chain",
                        "ملکیت سلسلہ", "स्वामित्व श्रृंखला", "মালিকানা শৃঙ্খল", "Chaîne de propriété")),
                   _opt("land_share_doc", ("حصة في الأرض", "Land Share", "زمین میں حصہ",
                        "भूमि हिस्सा", "জমির অংশ", "Part de terrain")),
                   _opt("freehold", ("تمليك", "Freehold", "ملکیت", "स्वामित्व",
                        "মালিকানা", "Pleine propriété")),
               ],
               labels=("سند الملكية", "Ownership Document", "ملکیت دستاویز",
                       "स्वामित्व दस्तावेज़", "মালিকানা দলিল", "Titre de propriété")),
        _field("old_rent", "boolean", filterable=True, countries=["EG"],
               labels=("إيجار قديم", "Old Rent Law", "پرانا کرایہ قانون",
                       "पुराना किराया कानून", "পুরনো ভাড়া আইন", "Ancien loyer")),
        _field("land_share", "boolean", filterable=True, countries=["EG"],
               labels=("حصة في الأرض", "Land Share Included", "زمین میں حصہ شامل",
                       "भूमि हिस्सा शामिल", "জমির অংশসহ", "Part de terrain incluse")),
        _field("utilities_meters", "multi", filterable=True, countries=["EG"],
               options=[
                   _opt("old_electricity_meter", ("عداد كهرباء قديم", "Old Electricity Meter",
                        "پرانا بجلی میٹر", "पुराना बिजली मीटर", "পুরনো বিদ্যুৎ মিটার", "Ancien compteur électrique")),
                   _opt("card_electricity_meter", ("عداد كهرباء كارت", "Card Electricity Meter",
                        "کارڈ بجلی میٹر", "कार्ड बिजली मीटर", "কার্ড বিদ্যুৎ মিটার", "Compteur électrique à carte")),
                   _opt("gas_meter", ("عداد غاز", "Gas Meter", "گیس میٹر", "गैस मीटर",
                        "গ্যাস মিটার", "Compteur de gaz")),
                   _opt("water_meter", ("عداد مياه", "Water Meter", "پانی میٹر", "पानी मीटर",
                        "পানির মিটার", "Compteur d'eau")),
                   _opt("water_motor", ("موتور مياه", "Water Pump Motor", "پانی موٹر",
                        "पानी मोटर", "পানির মোটর", "Pompe à eau")),
               ],
               labels=("العدادات والمرافق", "Meters & Utilities", "میٹر و سہولیات",
                       "मीटर और सुविधाएँ", "মিটার ও সুবিধা", "Compteurs & services")),
        _field("view_orientation", "select", filterable=True, countries=["EG"],
               options=[
                   _opt("sea_facing", ("بحري", "Sea/North Facing", "شمالی رخ", "उत्तरमुखी",
                        "উত্তরমুখী", "Exposition nord")),
                   _opt("southern", ("قبلي", "South Facing", "جنوبی رخ", "दक्षिणमुखी",
                        "দক্ষিণমুখী", "Exposition sud")),
                   _opt("eastern", ("شرقي", "East Facing", "مشرقی رخ", "पूर्वमुखी",
                        "পূর্বমুখী", "Exposition est")),
                   _opt("western", ("غربي", "West Facing", "مغربی رخ", "पश्चिममुखी",
                        "পশ্চিমমুখী", "Exposition ouest")),
                   _opt("open_view", ("فيو مفتوح", "Open View", "کھلا منظر", "खुला दृश्य",
                        "খোলা দৃশ্য", "Vue dégagée")),
                   _opt("unobstructed", ("غير مجروح", "Unobstructed", "بلا رکاوٹ",
                        "अबाधित", "বাধাহীন", "Sans vis-à-vis")),
               ],
               labels=("الواجهة والفيو", "Orientation & View", "رخ و منظر",
                       "दिशा और दृश्य", "মুখ ও দৃশ্য", "Orientation & vue")),
        _field("deed_type_gulf", "select", filterable=True, countries=GULF_COUNTRIES,
               options=[
                   _opt("electronic_deed", ("صك إلكتروني", "Electronic Deed", "الیکٹرانک دستاویز",
                        "इलेक्ट्रॉनिक दस्तावेज़", "ইলেকট্রনিক দলিল", "Acte électronique")),
                   _opt("paper_deed", ("صك ورقي", "Paper Deed", "کاغذی دستاویز",
                        "कागज़ी दस्तावेज़", "কাগজের দলিল", "Acte papier")),
                   _opt("hujjat_istihkam", ("حجة استحكام", "Hujjat Istihkam", "حجت استحکام",
                        "हुज्जत इस्तिहकाम", "হুজ্জত ইস্তিহকাম", "Hujjat Istihkam")),
                   _opt("grant_deed", ("منحة", "Grant", "گرانٹ", "अनुदान", "অনুদান", "Concession")),
               ],
               labels=("نوع الصك", "Deed Type", "دستاویز قسم", "दस्तावेज़ प्रकार",
                       "দলিল ধরন", "Type d'acte")),
    ],
    "jobs": [
        # Kafala/iqama transfer (Gulf only, both intents: employer offers
        # transfer/new visa; seeker states iqama transferability).
        _field("transferable_iqama", "select", filterable=True,
               countries=GULF_COUNTRIES,
               options=[_opt("transferable"), _opt("not_transferable"),
                        _opt("new_visa"), _opt("not_required")],
               labels=("نقل الكفالة / الإقامة", "Sponsorship / Iqama Transfer",
                       "کفالت / اقامہ منتقلی", "कफ़ाला / इक़ामा स्थानांतरण",
                       "কাফালা / ইকামা হস্তান্তর",
                       "Transfert de parrainage / iqama")),
        _field("saudization", "boolean", filterable=True, countries=["SA"],
               visible_when={"field": "post_type", "in": ["offer"]},
               labels=("للسعوديين فقط", "Saudis Only", "صرف سعودیوں کے لیے",
                       "केवल सऊदियों के लिए", "শুধু সৌদিদের জন্য", "Saoudiens uniquement")),
    ],
    "services": [
        _field("domestic_worker_nationality", "select", filterable=True,
               countries=GULF_COUNTRIES, subcategories=["domestic_workers"],
               options=[
                   _opt("filipina", ("فلبينية", "Filipina", "فلپائنی", "फ़िलिपिना", "ফিলিপিনা", "Philippine")),
                   _opt("indonesian", ("إندونيسية", "Indonesian", "انڈونیشیائی", "इंडोनेशियाई", "ইন্দোনেশীয়", "Indonésienne")),
                   _opt("ethiopian", ("إثيوبية", "Ethiopian", "ایتھوپیائی", "इथियोपियाई", "ইথিওপীয়", "Éthiopienne")),
                   _opt("sri_lankan", ("سريلانكية", "Sri Lankan", "سری لنکن", "श्रीलंकाई", "শ্রীলঙ্কান", "Sri-lankaise")),
                   _opt("bangladeshi", ("بنغلاديشية", "Bangladeshi", "بنگلہ دیشی", "बांग्लादेशी", "বাংলাদেশি", "Bangladaise")),
                   _opt("kenyan", ("كينية", "Kenyan", "کینیائی", "केन्याई", "কেনীয়", "Kényane")),
                   _opt("ugandan", ("أوغندية", "Ugandan", "یوگنڈائی", "युगांडाई", "উগান্ডান", "Ougandaise")),
                   _opt("other"),
               ],
               labels=("جنسية العاملة", "Worker Nationality", "کارکن قومیت",
                       "कर्मचारी राष्ट्रीयता", "কর্মী জাতীয়তা", "Nationalité de l'employée")),
    ],
    "livestock": [
        _field("livestock_age_class", "select", filterable=True,
               countries=GULF_COUNTRIES, subcategories=["sheep_goats", "camels"],
               options=[
                   _opt("huwar", ("حوار", "Huwar (calf)", "حوار", "हुवार", "হুয়ার", "Huwar")),
                   _opt("mafroud", ("مفرود", "Mafroud", "مفرود", "मफ़रूद", "মাফরুদ", "Mafroud")),
                   _opt("hiqqi", ("حقي", "Hiqqi", "حقی", "हिक्की", "হিক্কি", "Hiqqi")),
                   _opt("laqqi", ("لقي", "Laqqi", "لقی", "लक्की", "লাক্কি", "Laqqi")),
                   _opt("jadha", ("جذع", "Jadha", "جذع", "जधा", "জাধা", "Jadha")),
                   _opt("thani", ("ثني", "Thani", "ثنی", "थनी", "থানি", "Thani")),
                   _opt("ruba", ("رباع", "Ruba", "رباع", "रुबा", "রুবা", "Ruba")),
                   _opt("sadis", ("سديس", "Sadis", "سدیس", "सदीस", "সাদিস", "Sadis")),
                   _opt("jamea", ("جامع", "Jamea", "جامع", "जामे", "জামে", "Jamea")),
               ],
               labels=("السن (بالأسنان)", "Age Class (by teeth)", "عمر درجہ",
                       "आयु वर्ग", "বয়স শ্রেণি", "Classe d'âge")),
        _field("livestock_state", "select", filterable=True,
               subcategories=["sheep_goats", "cattle", "buffalo", "camels"],
               options=[
                   _opt("dafee", ("دفيع", "Dafee (pregnant)", "دفیع", "दफ़ी", "দাফি", "Dafee")),
                   _opt("madaree", ("مضاريع", "Madaree", "مضاریع", "मदारिअ", "মাদারি", "Madaree")),
                   _opt("raghouth", ("رغوث", "Raghouth (nursing)", "رغوث", "रग़ूथ", "রাগুথ", "Raghouth")),
                   _opt("mutabee", ("متابيع", "Mutabee (with young)", "متابیع", "मुताबी", "মুতাবি", "Mutabee")),
                   _opt("matafeel", ("مطافيل", "Matafeel", "مطافیل", "मताफ़ील", "মাতাফিল", "Matafeel")),
                   _opt("pregnant_ashar", ("عشار", "Pregnant", "حاملہ", "गर्भवती", "গর্ভবতী", "Gestante")),
                   _opt("delivered", ("والدة", "Delivered", "زچہ", "प्रसूत", "প্রসূত", "A mis bas")),
               ],
               labels=("الحالة الإنتاجية", "Production State", "پیداواری حالت",
                       "उत्पादन स्थिति", "উৎপাদন অবস্থা", "État de production")),
        _field("falcon_passport", "boolean", filterable=True,
               countries=["SA", "AE", "QA", "KW"], subcategories=["falcons"],
               labels=("جواز / تصريح الصقر", "Falcon Passport/Permit", "باز پاسپورٹ",
                       "बाज़ पासपोर्ट", "বাজপাখি পাসপোর্ট", "Passeport du faucon")),
        _field("horse_lineage", "select", filterable=True, subcategories=["horses"],
               options=[
                   _opt("waho", ("واهو", "WAHO", "واہو", "वाहो", "ওয়াহো", "WAHO")),
                   _opt("shaabi", ("شعبي", "Shaabi (local)", "شعبی", "शाबी", "শাবি", "Shaabi")),
                   _opt("english_lineage", ("إنجليزي", "English", "انگریزی", "अंग्रेज़ी", "ইংরেজি", "Anglais")),
                   _opt("arabian_lineage", ("عربي أصيل", "Purebred Arabian", "عربی اصیل",
                        "अरबी", "আরবি", "Pur-sang arabe")),
                   _opt("crossbred_lineage", ("مهجن", "Crossbred", "مخلوط", "संकर", "সংকর", "Croisé")),
               ],
               labels=("النسب", "Lineage", "نسب", "वंश", "বংশ", "Lignée")),
    ],
    "furniture": [
        _field("furniture_set_type_eg", "select", filterable=True, countries=["EG"],
               options=[
                   _opt("entree_set", ("انتريه", "Entree Set", "انٹری سیٹ", "एंट्री सेट",
                        "এন্ট্রি সেট", "Salon entrée")),
                   _opt("salon_set", ("صالون", "Salon Set", "صالون سیٹ", "सैलून सेट",
                        "স্যালন সেট", "Salon")),
                   _opt("dining_set", ("سفرة", "Dining Set", "کھانے کا سیٹ", "भोजन सेट",
                        "খাবার সেট", "Salle à manger")),
                   _opt("bedroom_set_eg", ("نوم", "Bedroom Set", "بیڈ روم سیٹ", "शयनकक्ष सेट",
                        "শয়নকক্ষ সেট", "Chambre")),
                   _opt("kids_set_eg", ("أطفال", "Kids Set", "بچوں کا سیٹ", "बच्चों का सेट",
                        "শিশু সেট", "Chambre enfant")),
                   _opt("kitchen_set_eg", ("مطبخ", "Kitchen Set", "باورچی خانہ سیٹ", "रसोई सेट",
                        "রান্নাঘর সেট", "Cuisine")),
               ],
               labels=("نوع الطقم", "Set Type", "سیٹ قسم", "सेट प्रकार", "সেট ধরন",
                       "Type d'ensemble")),
    ],
    "books": [
        _field("school_curriculum", "select", filterable=True, countries=["EG"],
               options=[
                   _opt("general_curriculum", ("عام", "General", "عام", "सामान्य", "সাধারণ", "Général")),
                   _opt("azhari", ("أزهري", "Azhari", "ازہری", "अज़हरी", "আজহারি", "Azhari")),
                   _opt("languages_curriculum", ("لغات", "Languages", "زبانیں", "भाषाएँ", "ভাষা", "Langues")),
                   _opt("international_curriculum", ("إنترناشونال", "International",
                        "بین الاقوامی", "अंतरराष्ट्रीय", "আন্তর্জাতিক", "International")),
               ],
               labels=("نوع التعليم", "Curriculum Type", "نصاب قسم", "पाठ्यक्रम प्रकार",
                       "পাঠ্যক্রম ধরন", "Type de cursus")),
        _field("exam_system", "select", filterable=True, countries=["SA"],
               options=[
                   _opt("qudurat", ("قدرات", "Qudurat (GAT)", "قدرات", "कुदुरात", "কুদুরাত", "Qudurat")),
                   _opt("tahsili", ("تحصيلي", "Tahsili (SAAT)", "تحصیلی", "तहसीली", "তাহসিলি", "Tahsili")),
                   _opt("step_exam", ("ستيب", "STEP", "اسٹیپ", "स्टेप", "স্টেপ", "STEP")),
               ],
               labels=("اختبارات قياس", "Qiyas Exams", "قیاس امتحانات", "क़ियास परीक्षा",
                       "কিয়াস পরীক্ষা", "Examens Qiyas")),
    ],
    "food": [
        _field("dates_variety", "select", filterable=True, subcategories=["honey_dates"],
               options=[
                   _opt("sukkari", ("سكري", "Sukkari", "سکری", "सुक्करी", "সুক্কারি", "Sukkari"), countries=GULF_COUNTRIES),
                   _opt("ajwa", ("عجوة", "Ajwa", "عجوہ", "अजवा", "আজওয়া", "Ajwa"), countries=GULF_COUNTRIES),
                   _opt("khalas_dates", ("خلاص", "Khalas", "خلاص", "खलास", "খালাস", "Khalas"), countries=GULF_COUNTRIES),
                   _opt("saqai", ("صقعي", "Saqai", "صقعی", "सक़ई", "সাকাই", "Saqai"), countries=GULF_COUNTRIES),
                   _opt("anbara", ("عنبرة", "Anbara", "عنبرہ", "अंबरा", "আমবারা", "Anbara"), countries=GULF_COUNTRIES),
                   _opt("zaghloul", ("زغلول", "Zaghloul", "زغلول", "ज़ग़लूल", "জাগলুল", "Zaghloul"), countries=["EG"]),
                   _opt("samani_dates", ("سماني", "Samani", "سمانی", "समानी", "সামানি", "Samani"), countries=["EG"]),
                   _opt("hayani", ("حياني", "Hayani", "حیانی", "हयानी", "হায়ানি", "Hayani"), countries=["EG"]),
               ],
               labels=("نوع التمر", "Date Variety", "کھجور قسم", "खजूर प्रकार",
                       "খেজুর ধরন", "Variété de dattes")),
        _field("honey_type", "select", filterable=True, subcategories=["honey_dates"],
               options=[
                   _opt("sidr_honey", ("سدر", "Sidr", "سدر", "सिदर", "সিদর", "Sidr")),
                   _opt("talh_honey", ("طلح", "Talh", "طلح", "तलह", "তালহ", "Talh")),
                   _opt("clover_honey", ("برسيم", "Clover", "برسیم", "बरसीम", "বারসিম", "Trèfle")),
                   _opt("citrus_honey", ("موالح", "Citrus", "ترشاوہ", "खट्टे फल", "সাইট্রাস", "Agrumes")),
               ],
               labels=("نوع العسل", "Honey Type", "شہد قسم", "शहद प्रकार",
                       "মধু ধরন", "Type de miel")),
    ],
    "personal": [
        _field("abaya_style", "select", filterable=True, countries=GULF_COUNTRIES,
               subcategories=["women_clothes"],
               options=[
                   _opt("abaya", ("عباية", "Abaya", "عبایا", "अबाया", "আবায়া", "Abaya")),
                   _opt("jalabiya", ("جلابية", "Jalabiya", "جلابیہ", "जलाबिया", "জালাবিয়া", "Jalabiya")),
                   _opt("farasha", ("فراشة", "Farasha", "فراشہ", "फ़राशा", "ফারাশা", "Farasha")),
               ],
               labels=("نوع العباية / الجلابية", "Abaya / Jalabiya Style", "عبایا قسم",
                       "अबाया प्रकार", "আবায়া ধরন", "Style abaya")),
        _field("thobe_size", "text", countries=GULF_COUNTRIES,
               subcategories=["men_clothes"],
               labels=("مقاس الثوب", "Thobe Size", "ثوب سائز", "थोब आकार",
                       "থোব আকার", "Taille du thobe")),
    ],
}

for _cat_key, _extra_fields in _COUNTRY_FIELDS.items():
    _FIELDS[_cat_key].extend(_extra_fields)


def _scope_existing_fields():
    """Country-scope / extend pre-existing fields per dialect spec §1-§2."""
    def find(cat, key):
        return [f for f in _FIELDS[cat] if f["key"] == key]

    # agent_license: FAL (SA) / Gulf licence; AE uses trakheesi_permit, EG n/a
    for f in find("realestate", "agent_license"):
        f["countries"] = ["SA", "KW", "QA", "BH", "OM"]
    for _fal_key in ("fal_license_type", "fal_expiry_date",
                     "ad_license_number", "deed_number", "plan_number",
                     "property_boundaries"):
        for f in find("realestate", _fal_key):
            f["countries"] = ["SA"]
    # inspection_status gains the periodic-renewal state (spec §2: expand,
    # don't duplicate as periodic_inspection_valid)
    for f in find("cars", "inspection_status"):
        if "needs_renewal" not in {o["key"] for o in f["options"]}:
            f["options"].append(_opt("needs_renewal", (
                "يحتاج تجديد", "Needs Renewal", "تجدید درکار", "नवीनीकरण चाहिए",
                "নবায়ন প্রয়োজন", "À renouveler")))
    # cars warranty gains the agent-warranty option the dialect table assumes
    for f in find("cars", "warranty"):
        if "agent_warranty" not in {o["key"] for o in f.get("options") or []}:
            f["options"].append(_opt("agent_warranty"))
    # finishing_level: Egypt plaster/lux steps (spec §2)
    for f in find("realestate", "finishing_level"):
        keys = {o["key"] for o in f["options"]}
        if "plaster" not in keys:
            f["options"].insert(1, _opt("plaster", (
                "محارة", "Plastered", "پلستر", "प्लास्टर", "প্লাস্টার", "Enduit")))
        if "lux" not in keys:
            f["options"].append(_opt("lux", (
                "تشطيب لوكس", "Lux Finish", "لکس فنش", "लक्स फिनिश",
                "লাক্স ফিনিশ", "Finition Lux")))
    # ownership lease-transfer + deed grant: Gulf-only options
    for f in find("cars", "ownership"):
        for o in f["options"]:
            if o["key"] == "lease_transfer":
                o["countries"] = list(GULF_COUNTRIES)
    for f in find("realestate", "ownership_type"):
        for o in f["options"]:
            if o["key"] == "grant":
                o["countries"] = list(GULF_COUNTRIES)
    # payment methods are country infrastructure (spec §1.7)
    for f in find("auctions", "payment_method"):
        for o in f["options"]:
            if o["key"] == "apple_stc_pay":
                o["countries"] = list(GULF_COUNTRIES)
        keys = {o["key"] for o in f["options"]}
        if "vodafone_cash" not in keys:
            f["options"].append(_opt("vodafone_cash", (
                "فودافون كاش", "Vodafone Cash", "ووڈافون کیش", "वोडाफ़ोन कैश",
                "ভোডাফোন ক্যাশ", "Vodafone Cash"), countries=["EG"]))
        if "instapay" not in keys:
            f["options"].append(_opt("instapay", (
                "إنستاباي", "InstaPay", "انسٹا پے", "इंस्टापे", "ইনস্টাপে",
                "InstaPay"), countries=["EG"]))
        if "knet" not in keys:
            f["options"].append(_opt("knet", (
                "كي نت KNET", "KNET", "کے نیٹ", "KNET", "KNET", "KNET"),
                countries=["KW"]))

    # --- UX journey closure 2026-12-12: unscoped-field leakage scoping.
    # Fields with no subcategories list rendered on EVERY subcategory
    # (brake pad asked paint status; land asked furnished/amenities;
    # phone number asked first-owner/customs). Scope them to the
    # subcategories where the question is meaningful. Search filters
    # and detail specs inherit the same scoping by construction.
    def scope(cat, keys, subs):
        for key in keys:
            for f in find(cat, key):
                f["subcategories"] = list(subs)

    _car_whole = ["cars_used", "cars_new", "classic_cars", "damaged_scrap"]
    scope("cars", ["registration_valid_until", "traffic_department",
                   "ownership_transfer_method", "paint_status",
                   "first_owner"], _car_whole)
    scope("cars", ["agency_maintenance"],
          ["cars_used", "cars_new", "classic_cars"])
    scope("cars", ["plate_distinctive"],
          ["plates", "cars_used", "cars_new", "classic_cars"])
    scope("cars", ["lease_final_payment"], ["cars_used", "cars_new"])
    scope("phones", ["first_owner", "customs_paid", "warranty_region"],
          ["smartphones", "tablets", "smart_watches"])

    _re_all = [s[0] for s in _SUB_DEFS["realestate"]]
    def re_except(*excluded):
        return [x for x in _re_all if x not in excluded]

    scope("realestate", ["facade"],
          re_except("room", "hotel_apartment", "studio"))
    scope("realestate", ["street_width_m"],
          ["land", "villa", "house", "building", "shop", "warehouse",
           "farm", "resthouse", "chalet", "showroom", "compound_unit",
           "twin_house", "duplex_townhouse"])
    scope("realestate", ["amenities"],
          ["apartment", "villa", "duplex_townhouse", "floor", "house",
           "building", "resthouse", "chalet", "compound_unit",
           "penthouse", "studio", "twin_house", "hotel_apartment"])
    scope("realestate", ["utilities"], re_except("room", "hotel_apartment"))
    scope("realestate", ["ownership_type", "deed_number",
                         "ownership_document_eg", "deed_type_gulf"],
          re_except("room", "hotel_apartment"))
    scope("realestate", ["completion_status"],
          re_except("land", "farm", "resthouse", "room"))
    scope("realestate", ["installment_available", "installment_years",
                         "monthly_installment", "down_payment"],
          re_except("room", "hotel_apartment", "resthouse"))
    scope("realestate", ["virtual_tour_url"], re_except("land", "farm"))
    scope("realestate", ["delivery_date"],
          ["apartment", "building", "villa", "duplex_townhouse",
           "compound_unit", "penthouse", "studio", "twin_house", "house",
           "shop", "office", "warehouse", "clinic", "showroom",
           "hotel_apartment", "floor"])
    scope("realestate", ["compound_name"],
          ["apartment", "villa", "duplex_townhouse", "compound_unit",
           "penthouse", "studio", "twin_house", "hotel_apartment",
           "building", "floor", "house"])
    scope("realestate", ["developer_name"],
          ["apartment", "villa", "duplex_townhouse", "compound_unit",
           "penthouse", "studio", "twin_house", "hotel_apartment",
           "building", "floor", "house", "shop", "office", "clinic",
           "showroom"])
    scope("realestate", ["plan_number", "property_boundaries"],
          ["land", "villa", "house", "building", "farm", "resthouse",
           "chalet", "warehouse", "shop", "showroom", "twin_house",
           "duplex_townhouse", "compound_unit"])
    scope("realestate", ["tenant_type"],
          ["apartment", "villa", "duplex_townhouse", "floor", "house",
           "room", "building", "compound_unit", "penthouse", "studio",
           "twin_house", "hotel_apartment", "chalet", "resthouse"])
    scope("realestate", ["rent_payment_terms", "ejar_registered"],
          re_except("land", "farm"))
    scope("realestate", ["old_rent"],
          ["apartment", "house", "villa", "floor", "building", "room",
           "studio", "duplex_townhouse", "twin_house"])
    scope("realestate", ["land_share"],
          ["apartment", "building", "duplex_townhouse", "floor",
           "compound_unit", "penthouse", "studio", "twin_house",
           "house", "villa"])
    scope("realestate", ["utilities_meters"],
          re_except("land", "farm", "hotel_apartment", "room"))
    scope("realestate", ["view_orientation"],
          ["apartment", "penthouse", "studio", "compound_unit",
           "hotel_apartment", "chalet", "resthouse", "villa",
           "duplex_townhouse", "twin_house", "floor", "house",
           "office", "clinic"])


_scope_existing_fields()


# ============================================================================
# Field prominence contract (Phase 3 slice 3B, design §8).
#
# Every field carries prominence/group/order (+ derive_from/suggest_from
# where the value must not be asked twice). Posting clients render
# `primary` in the basics section and collapse secondary/advanced under
# "more details"; required non-derived fields are always primary, so
# validation and visibility can never disagree. Assignment lives in one
# table here (not 351 _field calls) and is machine-checked by
# validate_taxonomy(): completeness, valid values, required=>primary
# unless derived/suggested, and a per-subcategory primary cap matching
# the §4.2 reference scenarios.
#
# derive_from: value computed server-side, never asked (experience_level
#   from experience; negotiable from the unified price_mode; auction
#   end_date from auction_duration).
# suggest_from: prefilled from another source, user confirms/edits
#   (seller_type from account type, book title / event name from the
#   listing title, post_type from the posting intent, min_increment
#   from starting_bid, appliance_type from subcategory).
# Deviation recorded: design §5#17 wanted appliance_type derived from
# subcategory, but subcategory (appliances vs ac_cooling) does not
# determine the appliance kind (fridge vs washer) — deriving would
# destroy filter data. It stays primary (the §8.2 "type key") with
# suggest_from=subcategory instead.
# ============================================================================
PROMINENCES = ("primary", "secondary", "advanced")
FIELD_GROUPS = ("identity", "specs", "condition", "commerce",
                "logistics", "compliance")
# Unified price mode (design §5#8): one question replaces the
# empty-price-means-سوم + negotiable pair. Clients send price_mode in
# custom_fields (system key); the server derives `negotiable` from it.
PRICE_MODES = ("fixed", "negotiable", "on_request", "free")
PRIMARY_FIELD_CAP = 11  # taxonomy primary visible per subcategory/country

_PRIMARY_FIELDS = {
    "cars": {"brand", "model", "trim", "year", "kilometers", "transmission",
             "fuel_type", "body_type", "condition", "color", "engine_cc",
             "boat_type", "truck_type", "part_type", "compatible_brand",
             "plate_number", "rental_period", "service_kind",
             "motorcycle_type", "oem_part_number", "tire_width_mm",
             "rim_size_inch"},
    "realestate": {"deal_type", "area_m2", "rooms", "bathrooms", "furnished",
                   "floor", "age_years", "parking", "land_use"},
    "phones": {"brand", "model", "storage", "ram", "color", "condition",
               "battery_health", "warranty", "number_pattern", "operator"},
    "electronics": {"brand", "model", "condition", "warranty",
                    "appliance_type", "cpu", "storage", "screen_size",
                    "camera_type", "instrument_type", "audio_type"},
    "jobs": {"post_type", "job_title", "experience", "education",
             "employment_type", "workplace_type", "salary_min",
             "salary_max", "salary_period"},
    "services": {"post_type", "pricing_type", "rate", "experience",
                 "service_area", "schedule_type", "pickup_location",
                 "dropoff_location", "vehicle_type", "service_duration",
                 "subject", "project_type"},
    "furniture": {"furniture_type", "condition", "material", "color",
                  "size", "delivery_available"},
    "livestock": {"breed", "age_months", "gender", "health_status",
                  "quantity"},
    "personal": {"item_type", "brand", "size", "condition", "color",
                 "collectible_type", "gold_karat", "weight_grams"},
    "beauty_health": {"item_type", "brand", "condition", "expiry_date",
                      "volume_ml", "equipment_type"},
    "kids": {"item_type", "age_range", "condition", "brand"},
    "games": {"platform", "game_title", "condition", "storage",
              "controllers_count"},
    "sports": {"sport_type", "brand", "size", "condition"},
    "garden": {"item_kind", "plant_type", "size", "condition"},
    "books": {"title", "author", "condition", "subject", "course_format",
              "level"},
    "food": {"food_type", "weight", "production_date", "expiry_date",
             "delivery_available", "min_order", "dates_variety",
             "honey_type"},
    "business": {"biz_kind", "industry", "monthly_revenue", "monthly_rent",
                 "years_operating"},
    "equipment": {"equipment_type", "brand", "year", "hours_used",
                  "condition", "deal_type"},
    "tickets_events": {"ticket_type", "event_name", "event_date",
                       "quantity", "seat_class"},
    "auctions": {"item_type", "condition", "starting_bid",
                 "auction_duration", "brand", "model", "year",
                 "deal_type", "area_m2"},
    "all": {"item_type", "condition", "post_type"},
}

# Rare identifiers / links / permits / sensitive preferences (§8.1).
_ADVANCED_FIELDS = {
    "inspection_report_url", "virtual_tour_url", "agent_license",
    "trakheesi_permit", "portfolio_url", "traffic_department",
    "gender_preference", "nationality_preference", "experience_level",
    "industry",
}

_FIELD_GROUP_BY_KEY = {}
for _g, _keys in {
    "identity": {"brand", "model", "trim", "item_type", "furniture_type",
                 "employer_type", "company_name", "company_size",
                 "equipment_type", "sport_type", "item_kind", "food_type",
                 "biz_kind", "ticket_type", "boat_type", "truck_type",
                 "part_type", "compatible_brand", "compatible_model",
                 "plate_number", "plate_type", "service_kind",
                 "motorcycle_type", "breed", "job_title", "industry",
                 "title", "author", "event_name", "game_title", "platform",
                 "appliance_type", "camera_type", "instrument_type",
                 "audio_type", "collectible_type", "plant_type",
                 "number_pattern", "operator", "subject", "project_type",
                 "land_use", "category_type", "deal_type", "post_type"},
    "condition": {"condition", "health_status", "warranty",
                  "warranty_expiry", "warranty_region", "battery_health",
                  "repair_history", "accident_history", "inspection_status",
                  "service_history", "paint_status", "usage_duration",
                  "first_owner", "agency_maintenance", "vaccinated",
                  "trained", "training_level", "pedigree", "horse_lineage",
                  "falcon_passport", "livestock_state", "authenticity",
                  "originality", "running", "expiry_date",
                  "production_date", "age_years", "finishing_level",
                  "completion_status"},
    "commerce": {"negotiable", "down_payment", "monthly_installment",
                 "salary_mode", "salary_currency", "salary_includes",
                 "expected_salary_min", "expected_salary_max", "benefits",
                 "installment_available", "installment_years",
                 "installment_months", "over_amount", "paid_amount",
                 "finance_available", "lease_final_payment", "salary_min",
                 "salary_max", "salary_period", "pricing_type", "rate",
                 "price_estimate", "budget_range", "starting_bid",
                 "min_increment", "monthly_revenue", "monthly_rent",
                 "seller_type", "listed_by", "ownership", "ownership_type",
                 "customs_status", "customs_paid", "export_available",
                 "rent_period", "rent_payment_terms", "tenant_type",
                 "old_rent", "min_order", "quantity"},
    "logistics": {"delivery_available", "shipping_option", "service_area",
                  "workplace_type", "vacancies", "notice_period",
                  "start_date", "urgent_hiring",
                  "pickup_location", "dropoff_location", "distance_km",
                  "delivery_date", "delivery_time", "delivery_time_window",
                  "delivery_recurrence", "delivery_mode", "available_from",
                  "delivery_date", "transfer_method", "location_type",
                  "location_room", "parking", "elevator", "compound_name",
                  "frequency", "available_24_7", "remote_allowed",
                  "communication_method", "preferred_time", "work_schedule",
                  "edu_schedule", "session_duration", "sessions_count",
                  "service_duration", "auction_duration", "end_date",
                  "application_deadline", "event_date", "rental_period",
                  "driver_included", "availability"},
    "compliance": {"inspection_report_url", "agent_license",
                   "fal_license_type", "fal_expiry_date",
                   "ad_license_number", "deed_number", "plan_number",
                   "property_boundaries", "certified",
                   "licenses", "transferable_iqama",
                   "trakheesi_permit", "ejar_registered", "deed_type_gulf",
                   "ownership_document_eg", "land_share",
                   "registration_valid_until", "traffic_department",
                   "ownership_transfer_method", "plate_distinctive",
                   "saudization", "certified",
                   "insurance_required", "gender_preference",
                   "nationality_preference",
                   "domestic_worker_nationality", "school_curriculum",
                   "exam_system", "certificate", "cv_required",
                   "portfolio_url", "virtual_tour_url"},
}.items():
    for _k in _keys:
        _FIELD_GROUP_BY_KEY[_k] = _g

# (category, field) -> (derive_from, suggest_from); "*" = every category.
_DERIVE_SUGGEST = {
    ("jobs", "experience_level"): ("experience", None),
    ("jobs", "industry"): ("subcategory", None),
    ("*", "negotiable"): ("price_mode", None),
    ("auctions", "end_date"): ("auction_duration", None),
    ("cars", "seller_type"): (None, "profile:account_type"),
    ("books", "title"): (None, "listing_title"),
    ("tickets_events", "event_name"): (None, "listing_title"),
    ("jobs", "post_type"): (None, "intent"),
    ("services", "post_type"): (None, "intent"),
    ("all", "post_type"): (None, "intent"),
    ("auctions", "min_increment"): (None, "starting_bid"),
    ("electronics", "appliance_type"): (None, "subcategory"),
}


def _apply_prominence():
    for cat_key, fields in _FIELDS.items():
        primary = _PRIMARY_FIELDS.get(cat_key, set())
        for idx, f in enumerate(fields):
            derive, suggest = _DERIVE_SUGGEST.get(
                (cat_key, f["key"]),
                _DERIVE_SUGGEST.get(("*", f["key"]), (None, None)))
            if derive:
                f["derive_from"] = derive
            if suggest:
                f["suggest_from"] = suggest
            if f["key"] in _ADVANCED_FIELDS:
                f["prominence"] = "advanced"
            elif f["key"] in primary or (f["required"] and not derive
                                          and not suggest):
                f["prominence"] = "primary"
            else:
                f["prominence"] = "secondary"
            f["group"] = _FIELD_GROUP_BY_KEY.get(f["key"], "specs")
            f["order"] = idx


_apply_prominence()


# ============================================================================
# Assembled taxonomy
# ============================================================================
TAXONOMY = []
for _key, _order, _icon, _labels in _MAIN_DEFS:
    TAXONOMY.append({
        "key": _key,
        "order": _order,
        "icon": _icon,
        "labels": _l(_labels),
        "subcategories": [
            {"key": s[0], "labels": _l(s[1:7]), "icon": s[7]}
            for s in _SUB_DEFS[_key]
        ],
        "fields": _FIELDS[_key],
    })

CATEGORY_KEYS = [c["key"] for c in TAXONOMY]
_CATEGORIES_BY_KEY = {c["key"]: c for c in TAXONOMY}
_SUBCATEGORY_OWNER = {}
for _c in TAXONOMY:
    for _s in _c["subcategories"]:
        _SUBCATEGORY_OWNER[_s["key"]] = _c["key"]

# Jobs sector (subcategory) <-> legacy industry field (Phase 4 slice 4J-1).
# industry is derived from the sector on write so saved searches / filters
# on the old field keep working; migration maps stored industry -> sector.
JOB_SECTOR_TO_INDUSTRY = {
    "sales_retail": "sales", "customer_service": "customer_service",
    "admin_secretarial": "admin", "accounting_finance": "accounting_finance",
    "marketing_media_design": "marketing", "it_software": "it",
    "engineering_construction": "engineering",
    "medical_healthcare": "healthcare", "education_training": "education",
    "hospitality_restaurants": "hospitality",
    "drivers_logistics": "driving_transport",
    "technicians_crafts": "manufacturing", "labor_production": "manufacturing",
    "security_guards": "security", "human_resources": "hr",
    "legal": "legal", "realestate_jobs": "realestate",
    "automotive_mechanics": "manufacturing", "beauty_care": "beauty_wellness",
    "agriculture": "agriculture", "domestic_care": "domestic",
    "general_jobs": "other",
}
INDUSTRY_TO_JOB_SECTOR = {
    "it": "it_software", "engineering": "engineering_construction",
    "healthcare": "medical_healthcare", "education": "education_training",
    "sales": "sales_retail", "marketing": "marketing_media_design",
    "sales_marketing": "sales_retail",
    "accounting_finance": "accounting_finance", "hr": "human_resources",
    "legal": "legal", "media": "marketing_media_design",
    "hospitality": "hospitality_restaurants",
    "construction": "engineering_construction",
    "manufacturing": "labor_production", "logistics": "drivers_logistics",
    "customer_service": "customer_service", "admin": "admin_secretarial",
    "domestic": "domestic_care", "agriculture": "agriculture",
    "design_creative": "marketing_media_design",
    "security": "security_guards", "retail": "sales_retail",
    "realestate": "realestate_jobs",
    "driving_transport": "drivers_logistics",
    "banking": "accounting_finance",
    "oil_gas_energy": "engineering_construction",
    "beauty_wellness": "beauty_care",
    "textiles_garment": "labor_production",
    "food_beverage": "hospitality_restaurants",
    "secretarial_admin": "admin_secretarial", "other": "general_jobs",
}


# ============================================================================
# Dialect labels per country (spec: phase1-dialect-labels.md §1 + §3.1).
# Addressing: "main:<key>", "sub:<key>" (globally unique), "field:<key>" or
# "field:<cat>.<key>", "opt:<field>.<value>" or "opt:<cat>.<field>.<value>",
# "cat:<catalog>.<entry>". Merged into label_ar_by_country on each node;
# generic labels["ar"] and legacy options_ar are NEVER touched.
# ============================================================================
AR_COUNTRY_OVERRIDES = {
    # --- cars ---
    "main:cars": {"EG": "العربيات"},
    "sub:cars_used": {"EG": "عربيات مستعملة"},
    "sub:cars_new": {"EG": "عربيات جديدة / زيرو"},
    "sub:motorcycles": {"SA": "دبابات", "EG": "موتوسيكلات وسكوترات", "KW": "سياكل"},
    "sub:trucks": {"EG": "نقل ومعدات ثقيلة"},
    "sub:accessories": {"EG": "إكسسوارات العربيات / كماليات"},
    "sub:car_rental": {"EG": "تأجير عربيات"},
    "field:kilometers": {"SA": "الممشى", "KW": "الممشى", "AE": "الممشى",
                         "QA": "الممشى", "BH": "الممشى", "OM": "الممشى",
                         "EG": "العداد"},
    "field:transmission": {"SA": "القير", "KW": "الجير", "AE": "الجير", "EG": "الفتيس"},
    "opt:transmission.manual": {"SA": "قير عادي", "EG": "مانيوال"},
    "field:drive_type": {"EG": "الجرّ"},
    "opt:drive_type.4wd": {"EG": "دفع رباعي"},
    "field:body_type": {"SA": "البدي", "KW": "البدي", "AE": "البدي",
                        "QA": "البدي", "BH": "البدي", "OM": "البدي",
                        "EG": "الهيكل / الشكل"},
    "opt:body_type.pickup": {"SA": "وانيت", "KW": "وانيت", "EG": "بيك أب / ربع نقل"},
    "opt:body_type.van": {"SA": "فان / باص", "EG": "ميكروباص / فان"},
    "opt:body_type.wagon": {"EG": "ستيشن واجن"},
    "opt:cars.condition.damaged": {"EG": "مخبوطة / عاملة حادثة"},
    "field:inspection_status": {"SA": "الفحص الدوري", "KW": "الفحص",
                                "AE": "الفحص / التسجيل", "EG": "الفحص الفني / الكشف"},
    "field:accident_history": {"SA": "الحوادث / الصدمات"},
    "field:service_history": {"SA": "الصيانة (بالوكالة)", "KW": "السيرفس بالوكالة",
                              "EG": "الصيانات (بالتوكيل)"},
    "opt:cars.warranty.agent_warranty": {"KW": "كفالة الوكالة", "EG": "ضمان الوكيل / التوكيل"},
    "opt:plate_type.motorcycle": {"SA": "دباب", "EG": "موتوسيكل", "KW": "سيكل"},
    "sub:plates": {"EG": "نمر مميزة"},
    "opt:truck_type.flatbed": {"EG": "سطح / كبينه وسطح"},
    "opt:truck_type.bus": {"SA": "باص", "EG": "أتوبيس / ميني باص"},
    "opt:service_kind.detailing": {"EG": "كار كير / تلميع"},
    "opt:service_kind.shipping": {"SA": "سطحات نقل سيارات", "EG": "ونش إنقاذ / نقل"},
    "field:paint_status": {"EG": "حالة الدهان"},
    "opt:paint_status.factory_paint": {"EG": "فابريكا بره وجوه"},
    "opt:paint_status.exterior_respray": {"EG": "رش خارجي تجميلي"},
    "opt:paint_status.interior_respray": {"EG": "رش دواخل"},
    "field:registration_valid_until": {"EG": "انتهاء الرخصة"},
    "field:agency_maintenance": {"KW": "سيرفس وكالة", "EG": "صيانات توكيل"},
    # --- real estate ---
    "sub:floor": {"EG": "شقق"},
    "sub:house": {"EG": "بيوت / منازل"},
    "sub:building": {"EG": "عمارات"},
    "sub:warehouse": {"EG": "مخازن"},
    "opt:realestate.deal_type.takeover": {"EG": "للتنازل"},
    "field:living_rooms": {"EG": "عدد قطع الريسبشن"},
    "opt:facade.corner": {"EG": "ناصية"},
    "field:furnished": {"SA": "التأثيث"},
    "opt:furnished.furnished": {"SA": "مؤثث / مفروش"},
    "field:parking": {"EG": "جراج"},
    "field:elevator": {"EG": "أسانسير"},
    "opt:ac_type.split": {"EG": "سبليت / تكييف منفصل"},
    "opt:amenities.maid_room": {"EG": "غرفة مربية"},
    "opt:amenities.roof": {"EG": "روف"},
    "opt:amenities.balcony": {"SA": "بلكونة", "EG": "بلكونة"},
    "opt:utilities.fiber": {"SA": "فايبر", "EG": "فايبر / إنترنت فائق السرعة"},
    "opt:ownership_type.electronic_deed": {"EG": "عقد مسجل (شهر عقاري)",
                                           "AE": "سند ملكية", "KW": "سند / صك",
                                           "QA": "سند / صك", "BH": "سند / صك",
                                           "OM": "سند / صك"},
    "opt:ownership_type.off_plan": {"EG": "تحت الإنشاء / استلام مستقبلي",
                                    "AE": "على الخارطة / قيد الإنشاء"},
    "field:agent_license": {"SA": "رقم فال (مُدخل من المعلن)"},
    "opt:listed_by.agent": {"SA": "وسيط / مكتب عقار", "EG": "سمسار / مكتب تسويق عقاري"},
    "opt:realestate.condition.needs_renovation": {"EG": "يحتاج تشطيب / على المحارة"},
    "field:down_payment": {"EG": "المقدم"},
    "field:monthly_installment": {"EG": "القسط"},
    "field:installment_months": {"EG": "مدة التقسيط (شهر)"},
    "field:over_amount": {"EG": "أوفر"},
    "field:paid_amount": {"EG": "المدفوع"},
    # --- phones / electronics ---
    "main:phones": {"EG": "موبايلات وتابلت", "AE": "موبايلات وتابلت",
                    "KW": "هواتف وتابلت", "QA": "هواتف وتابلت",
                    "BH": "هواتف وتابلت", "OM": "هواتف وتابلت"},
    "sub:smartphones": {"SA": "جوالات", "AE": "موبايلات", "EG": "موبايلات"},
    "sub:phone_accessories": {"EG": "إكسسوارات الموبايل"},
    "sub:phone_numbers": {"EG": "خطوط مميزة"},
    "field:sim_type": {"EG": "الخط"},
    "opt:sim_type.dual": {"EG": "خطين"},
    "field:storage": {"EG": "المساحة"},
    "field:ram": {"SA": "الرام", "EG": "الرامات"},
    "opt:condition.new_sealed": {"EG": "جديد متبرشم / بالكرتونة"},
    "opt:condition.like_new": {"SA": "شبه جديد", "EG": "كسر زيرو"},
    "opt:warranty.agent_warranty": {"KW": "كفالة الوكالة",
                                    "EG": "ضمان محلي / ضمان الوكيل"},
    "opt:accessories_included.box": {"SA": "الكرتون", "EG": "الكرتونة"},
    "opt:accessories_included.case": {"SA": "كفر", "KW": "كفر", "AE": "كفر"},
    "field:operator": {"SA": "شركة الاتصالات", "EG": "الشبكة"},
    "sub:laptops": {"SA": "لابتوبات", "EG": "لابتوبات"},
    "sub:desktops": {"SA": "كمبيوترات مكتبية", "EG": "كمبيوتر مكتبي"},
    "sub:ac_cooling": {"EG": "تكييفات"},
    "cat:appliance_types.refrigerator": {"EG": "تلاجة"},
    "cat:appliance_types.dryer": {"EG": "مجفف ملابس"},
    "cat:appliance_types.dishwasher": {"EG": "غسالة أطباق"},
    "cat:appliance_types.freezer": {"EG": "ديب فريزر"},
    "cat:appliance_types.vacuum": {"EG": "مكنسة"},
    "field:gpu": {"EG": "كارت الشاشة"},
    "field:voltage": {"EG": "الفولت"},
    # --- jobs / services ---
    "opt:employment_type.freelance": {"EG": "فريلانس"},
    "sub:technicians_crafts": {"EG": "صنايعية وفنيين وصيانة"},
    "sub:drivers_logistics": {"EG": "سواقين وتوصيل ولوجستيات"},
    "sub:labor_production": {"EG": "عمال وإنتاج ومصانع"},
    "sub:sales_retail": {"EG": "مبيعات ومحلات"},
    "sub:domestic_care": {"EG": "عمالة منزلية ورعاية"},
    "field:salary_min": {"EG": "المرتب من"},
    "field:salary_max": {"EG": "المرتب إلى"},
    "field:expected_salary_min": {"EG": "المرتب المتوقع من"},
    "field:expected_salary_max": {"EG": "المرتب المتوقع إلى"},
    "field:vacancies": {"EG": "العدد المطلوب"},
    "field:transferable_iqama": {"AE": "نقل كفالة / تعديل وضع"},
    "opt:transferable_iqama.transferable": {"AE": "قابل للنقل / تعديل وضع"},
    "opt:workplace_type.remote": {"EG": "عن بُعد / من البيت"},
    "opt:employment_type.full_time": {"EG": "دوام كامل / فل تايم"},
    "opt:employment_type.part_time": {"EG": "دوام جزئي / بارت تايم"},
    "sub:drivers": {"EG": "سواقين"},
    "sub:domestic_workers": {"EG": "خدمات منزلية / عاملات"},
    "sub:tutoring": {"EG": "دروس خصوصية"},
    "sub:construction": {"SA": "مقاولات وترميم", "EG": "تشطيبات ومقاولات"},
    "sub:painting": {"EG": "نقاشة ودهانات"},
    "sub:gardening": {"SA": "تنسيق حدائق", "EG": "تنسيق حدائق"},
    "opt:vehicle_type.small_bike": {"EG": "موتوسيكل صغير", "KW": "سيكل صغير"},
    "opt:vehicle_type.lorry": {"SA": "ونيت", "KW": "وانيت",
                               "EG": "عربية ربع نقل / نص نقل"},
    "opt:vehicle_type.sedan_car": {"EG": "عربية سيدان"},
    "opt:services.level.intermediate": {"EG": "إعدادي"},
    "opt:services.level.kindergarten": {"EG": "حضانة / كي جي"},
    "opt:subject.computer_programming": {"EG": "كمبيوتر / برمجة"},
    "opt:communication_method.phone": {"SA": "جوال", "EG": "موبايل / تليفون"},
    # --- furniture ---
    "sub:majlis_sofas": {"EG": "انتريهات وصالونات", "KW": "مجالس وديوانيات"},
    "sub:wardrobes": {"SA": "دواليب", "EG": "دواليب"},
    "sub:carpets_curtains": {"EG": "سجاد وستاير"},
    "cat:furniture_types.sofa_majlis": {"EG": "انتريه / صالون"},
    "cat:furniture_types.wardrobe_type": {"SA": "دولاب", "EG": "دولاب"},
    "cat:furniture_types.corner_sofa": {"SA": "ركنية", "EG": "ركنة"},
    "opt:furniture.size.single_bed": {"SA": "نفر", "EG": "فردي"},
    "opt:furniture.size.double_bed": {"SA": "نفرين", "EG": "زوجي"},
    "opt:location_room.majlis_room": {"EG": "صالون", "KW": "ديوانية"},
    "opt:location_room.living_room": {"EG": "ليفينج / ريسبشن"},
    "opt:furniture.material.rattan": {"EG": "راتان / خيزران"},
    # --- livestock ---
    "sub:camels": {"EG": "جمال"},
    "sub:horses": {"EG": "خيول / حصان"},
    "sub:sheep_goats": {"EG": "خرفان ومعيز"},
    "sub:cattle": {"SA": "بقر", "EG": "بقر / عجول"},
    "sub:birds_poultry": {"EG": "طيور ودواجن (فراخ)"},
    "opt:health_status.pregnant": {"SA": "دفيع / مضاريع", "EG": "عشار"},
    "opt:purpose.slaughter": {"SA": "ذبائح"},
    "opt:cage_type.open_barn": {"SA": "شبك / مراح", "EG": "حظيرة / زريبة"},
    # --- other categories ---
    "main:personal": {"EG": "ملابس ومستلزمات شخصية"},
    "sub:shoes": {"SA": "جزم", "EG": "جزم / أحذية"},
    "sub:bags": {"SA": "شنط", "EG": "شنط"},
    "opt:condition.new_with_tags": {"EG": "جديد بالتكت"},
    "opt:authenticity.replica": {"EG": "كوبي / هاي كوبي"},
    "sub:cosmetics": {"EG": "ميكب / مستحضرات تجميل"},
    "main:kids": {"EG": "أطفال وبيبي"},
    "sub:strollers_seats": {"SA": "عربيات أطفال", "EG": "عربيات أطفال"},
    "sub:kids_bikes": {"SA": "سياكل أطفال", "KW": "سياكل أطفال",
                       "AE": "سياكل أطفال", "QA": "سياكل أطفال",
                       "BH": "سياكل أطفال", "OM": "سياكل أطفال",
                       "EG": "دراجة أطفال (عجلة)"},
    "field:controllers_count": {"SA": "عدد اليدات", "EG": "عدد الدراعات"},
    "opt:platform.mobile_platform": {"EG": "موبايل"},
    "sub:bicycles": {"SA": "سياكل", "KW": "سياكل", "AE": "سياكل",
                     "QA": "سياكل", "BH": "سياكل", "OM": "سياكل",
                     "EG": "دراجة (عجلة)"},
    "sub:hunting_fishing": {"EG": "صيد"},
    "sub:seeds_soil": {"EG": "بذور وطمي / تربة"},
    "sub:online_courses": {"EG": "كورسات أونلاين"},
    "sub:tutoring_courses": {"EG": "كورسات"},
    "main:food": {"EG": "أكلات"},
    "sub:honey_dates": {"EG": "عسل وبلح / تمر"},
    "sub:groceries": {"EG": "بقالة وخضار وفاكهة"},
    "sub:catering": {"EG": "بوفيهات ومناسبات"},
    "sub:shops_for_sale": {"SA": "محلات للتقبيل", "EG": "محلات للتنازل / للبيع"},
    "sub:commercial_licenses": {"SA": "سجلات تجارية", "EG": "سجل تجاري / تراخيص"},
    "main:equipment": {"EG": "معدات"},
    "cat:equipment_types.loaders": {"EG": "لوادر"},
    "main:tickets_events": {"EG": "تذاكر"},
    "opt:payment_method.apple_stc_pay": {"AE": "Apple Pay"},
    "opt:payment_method.cash_on_delivery": {"EG": "كاش عند الاستلام"},
    "opt:condition.used": {"SA": "مستخدم"},
}

# Search synonyms (spec §3.3): every dialect form finds the listing in any
# country; country isolation of the listing scope itself is untouched.
SEARCH_SYNONYMS_AR = {
    "sub:motorcycles": ["دباب", "موتوسيكل", "سيكل", "دراجة نارية", "سكوتر"],
    "main:cars": ["سيارة", "عربية", "موتر", "سيارات", "عربيات"],
    "main:phones": ["جوال", "موبايل", "هاتف", "جوالات", "موبايلات"],
    "sub:smartphones": ["جوالات", "موبايلات", "هواتف ذكية"],
    "sub:tires_batteries": ["كفرات", "كاوتش", "تواير", "إطارات"],
    "field:transmission": ["قير", "فتيس", "جير", "ناقل الحركة"],
    "field:kilometers": ["ممشى", "عداد", "كيلومترات"],
    "sub:resthouse": ["استراحة", "شاليه"],
    "sub:chalet": ["شاليه", "استراحة"],
    "sub:shop": ["محل", "دكان"],
    "main:jobs": ["وظيفة", "شغل", "وظائف", "مطلوب موظفين", "فرص عمل"],
    "sub:technicians_crafts": ["صنايعي", "حرفي", "فني صيانة", "صنايعية"],
    "sub:drivers_logistics": ["سواق", "سائق", "مندوب توصيل", "دليفري", "كابتن توصيل"],
    "sub:medical_healthcare": ["تمريض", "صيدلي", "طبيب", "ممرض"],
    "sub:accounting_finance": ["محاسب", "محاسبة", "كاشير محاسبة"],
    "sub:it_software": ["برمجة", "مبرمج", "تقنية", "مطور"],
    "sub:hospitality_restaurants": ["شيف", "طباخ", "باريستا", "ويتر", "كابتن صالة"],
    "sub:security_guards": ["حارس أمن", "سيكيورتي", "أفراد أمن"],
    "sub:labor_production": ["عامل", "عمالة", "عمال إنتاج", "مشغل ماكينة"],
    "sub:sales_retail": ["بائع", "سيلز", "مندوب مبيعات", "كاشير"],
    "sub:domestic_care": ["عاملة منزلية", "خادمة", "مربية", "جليسة"],
    "field:transferable_iqama": ["نقل كفالة", "كفالة", "إقامة قابلة للنقل"],
    "opt:workplace_type.remote": ["عن بعد", "ريموت", "من المنزل", "من البيت", "أونلاين"],
    "opt:post_type.seeker": ["باحث عن عمل", "أبحث عن عمل", "بدور على شغل"],
    "opt:post_type.offer": ["وظيفة شاغرة", "مطلوب موظف", "فرصة عمل"],
    "opt:condition.like_new": ["كسر زيرو", "شبه جديد", "كالجديد"],
    "opt:condition.new_sealed": ["متبرشم", "بكرتونه", "بالكرتونة"],
    "opt:condition.used": ["مستعمل", "مستخدم"],
    "opt:paint_status.factory_paint": ["فابريكا", "وكالة", "بدي وكالة"],
    "sub:majlis_sofas": ["كنب", "انتريه", "صالون", "مجلس"],
    "sub:wardrobes": ["دولاب", "خزانة", "دواليب", "خزائن"],
    "sub:camels": ["إبل", "جمال", "بعارين"],
    "sub:sheep_goats": ["غنم", "خرفان", "ضان", "ماعز", "معيز"],
    "sub:buffalo": ["جاموس", "جاموسة"],
    "sub:falcons": ["صقور", "صقر"],
    "sub:floor": ["أدوار", "دور"],
    "cat:appliance_types.refrigerator": ["ثلاجة", "تلاجة"],
    "cat:appliance_types.dishwasher": ["غسالة صحون", "غسالة أطباق"],
    "field:elevator": ["مصعد", "أسانسير"],
    "opt:amenities.balcony": ["بلكونة", "شرفة"],
    "field:parking": ["جراج", "موقف", "مواقف"],
    "sub:building": ["عمارة", "عمائر", "عمارات"],
    "sub:warehouse": ["مستودع", "مخزن", "مستودعات", "مخازن"],
    "sub:tutoring": ["دروس خصوصية", "تدريس خصوصي"],
    "sub:bicycles": ["عجل", "دراجة هوائية", "سيكل", "سياكل"],
    "sub:kids_bikes": ["عجل أطفال", "سياكل أطفال", "دراجات أطفال"],
    "opt:body_type.pickup": ["وانيت", "بيك أب", "ربع نقل"],
    "field:storage": ["مساحة", "سعة"],
    "main:all": ["كل الفئات", "كل الإعلانات"],
    "sub:plates": ["لوحات", "نمر", "لوحة مميزة"],
    "field:inspection_status": ["فحص دوري", "فحص فني", "كشف"],
    "opt:realestate.deal_type.takeover": ["تقبيل", "تنازل"],
    "sub:drivers": ["سائقين", "سواقين"],
    "field:controllers_count": ["دراعات", "يدات"],
    "cat:equipment_types.loaders": ["شيول", "لودر", "شيولات", "لوادر"],
    "field:down_payment": ["مقدم", "دفعة مقدمة"],
    "field:monthly_installment": ["قسط شهري", "القسط"],
    "field:installment_months": ["مدة التقسيط", "عدد الأقساط", "مدة القسط"],
    "field:over_amount": ["أوفر", "اوفر"],
    "field:paid_amount": ["المدفوع", "المسدد"],
    "opt:sim_type.dual": ["خطين", "شريحتين"],
    "field:operator": ["شبكة", "شركة اتصالات", "مشغل"],
    "sub:laptops": ["لابتوب", "حاسب محمول", "لابتوبات"],
    "sub:ac_cooling": ["مكيفات", "تكييفات"],
    "opt:accessories_included.case": ["جراب", "كفر"],
    "opt:accessories_included.box": ["كرتونة", "كرتون", "علبة"],
    "field:ram": ["رام", "رامات", "ذاكرة"],
    "sub:phone_numbers": ["أرقام مميزة", "خطوط مميزة"],
    "opt:body_type.van": ["فان", "ميكروباص", "باص"],
    "opt:truck_type.bus": ["حافلة", "باص", "أتوبيس"],
    "field:body_type": ["بدي", "هيكل"],
    "opt:drive_type.4wd": ["دبل", "دفع رباعي", "دفلك"],
    "sub:trucks": ["شاحنات", "نقل", "جامبو"],
    "sub:domestic_workers": ["عمالة منزلية", "عاملات", "خدمات منزلية"],
    "sub:construction": ["مقاولات", "تشطيبات", "ترميم"],
    "sub:painting": ["دهانات", "نقاشة"],
    "cat:furniture_types.sofa_majlis": ["كنب", "مجلس", "انتريه", "صالون"],
    "opt:location_room.majlis_room": ["مجلس", "صالون", "ديوانية"],
    "sub:horses": ["خيل", "خيول", "حصان"],
    "sub:cattle": ["أبقار", "بقر", "عجول"],
    "sub:birds_poultry": ["دواجن", "فراخ", "طيور"],
    "main:equipment": ["معدات", "آليات"],
    "sub:shops_for_sale": ["محلات للتقبيل", "محلات للتنازل", "محلات للبيع"],
    "opt:authenticity.replica": ["تقليد", "كوبي", "هاي كوبي"],
    "sub:bags": ["حقائب", "شنط"],
    "sub:shoes": ["أحذية", "جزم"],
}

# Subcategory country scoping: hidden outside these countries in payloads,
# rejected on create there (spec §1-§2: plates/falcons/floor in EG,
# resthouse is a Gulf concept, buffalo is Egypt-only).
SUBCATEGORY_COUNTRIES = {
    "plates": GULF_COUNTRIES,
    "falcons": GULF_COUNTRIES,
    "floor": GULF_COUNTRIES,
    "resthouse": GULF_COUNTRIES,
    "buffalo": ["EG"],
}


def _resolve_override_targets(address):
    """Nodes an override/synonym address applies to (may be several)."""
    kind, _, rest = address.partition(":")
    if kind == "main":
        cat = _CATEGORIES_BY_KEY.get(rest)
        return [cat] if cat else []
    if kind == "sub":
        return [s for c in TAXONOMY for s in c["subcategories"] if s["key"] == rest]
    if kind == "field":
        cat_key, _, field_key = rest.rpartition(".")
        cats = [_CATEGORIES_BY_KEY.get(cat_key)] if cat_key else TAXONOMY
        return [f for c in cats if c for f in c["fields"]
                if f["key"] == (field_key or rest)]
    if kind == "opt":
        parts = rest.split(".")
        if len(parts) == 3:
            cat_key, field_key, value = parts
            cats = [_CATEGORIES_BY_KEY.get(cat_key)]
        else:
            field_key, value = parts
            cats = TAXONOMY
        return [o for c in cats if c for f in c["fields"] if f["key"] == field_key
                for o in (f.get("options") or []) if o["key"] == value]
    if kind == "cat":
        catalog, _, entry_key = rest.partition(".")
        if catalog not in CATALOGS:
            return []
        return [e for e in _catalog_entries(catalog) if e["key"] == entry_key]
    return []


def _apply_country_overrides():
    for address, by_country in AR_COUNTRY_OVERRIDES.items():
        for node in _resolve_override_targets(address):
            node.setdefault("label_ar_by_country", {}).update(by_country)
    for address, synonyms in SEARCH_SYNONYMS_AR.items():
        for node in _resolve_override_targets(address):
            existing = node.setdefault("search_synonyms_ar", [])
            for syn in synonyms:
                if syn not in existing:
                    existing.append(syn)
    for sub_key, countries in SUBCATEGORY_COUNTRIES.items():
        for node in _resolve_override_targets(f"sub:{sub_key}"):
            node["countries"] = list(countries)


_apply_country_overrides()


def ar_label(node, country=None):
    """Arabic label for a taxonomy node in `country` (fallback generic)."""
    if not isinstance(node, dict):
        return ""
    if isinstance(country, str) and country:
        overrides = node.get("label_ar_by_country")
        override = overrides.get(country) if isinstance(overrides, dict) else None
        if isinstance(override, str) and override:
            return override
    labels = node.get("labels")
    label = labels.get("ar", "") if isinstance(labels, dict) else ""
    return label if isinstance(label, str) else ""


def node_visible_in_country(node, country):
    """True when node has no country scope or includes `country`.
    country=None (generic/admin payload) sees everything."""
    if not isinstance(node, dict):
        return False
    countries = node.get("countries")
    if not countries:
        return True
    if country is None:
        return True
    # A stored string scope ("EG") must match exactly, never as a
    # substring ("G" / "EG" in "EGYPT" leaked across markets).
    if isinstance(countries, str):
        return country == countries
    if isinstance(countries, (list, tuple, set, frozenset)):
        return country in countries
    return False


def search_synonym_terms(category_key, subcategory_key, custom_fields):
    """All dialect label variants + synonyms for a listing's taxonomy nodes.

    Injected into search_blob so دباب finds an Egyptian موتوسيكل listing and
    vice versa. Values may be stable keys or legacy Arabic strings.
    """
    terms = []

    def add(node):
        if not node:
            return
        labels = node.get("labels") or {}
        if labels.get("ar"):
            terms.append(labels["ar"])
        terms.extend((node.get("label_ar_by_country") or {}).values())
        terms.extend(node.get("search_synonyms_ar") or [])

    cat = _CATEGORIES_BY_KEY.get(resolve_category_key(category_key)) if category_key else None
    add(cat)
    if cat and subcategory_key:
        for s in cat["subcategories"]:
            if s["key"] == subcategory_key:
                add(s)
    if cat and isinstance(custom_fields, dict):
        for f in cat["fields"]:
            if f["key"] not in custom_fields:
                continue
            value = custom_fields[f["key"]]
            values = value if isinstance(value, list) else [value]
            for o in f.get("options") or []:
                if o["key"] in values or (o.get("labels") or {}).get("ar") in values:
                    add(o)
            if f.get("catalog") in CATALOGS:
                for e in _catalog_entries(f["catalog"]):
                    if e["key"] in values or (e.get("labels") or {}).get("ar") in values:
                        add(e)
    return terms


def synonym_groups():
    """Normalized-term -> set of equivalent normalized terms (query expansion).

    Built from every node carrying synonyms/overrides: generic ar label +
    country overrides + synonyms form one equivalence group. Normalization
    mirrors search_engine.normalize_arabic without importing it (cycle).
    """
    import re as _re
    tashkeel = _re.compile(r"[\u064B-\u0652\u0670\u0640]")
    letter_map = str.maketrans({"أ": "ا", "إ": "ا", "آ": "ا", "ٱ": "ا",
                                "ى": "ي", "ئ": "ي", "ؤ": "و", "ة": "ه"})

    def norm(text):
        s = tashkeel.sub("", str(text or "")).translate(letter_map).lower().strip()
        return _re.sub(r"\s+", " ", s)

    groups = {}

    def add_node(node):
        terms = set()
        labels = node.get("labels") or {}
        if labels.get("ar"):
            terms.add(norm(labels["ar"]))
        for v in (node.get("label_ar_by_country") or {}).values():
            terms.add(norm(v))
        for v in node.get("search_synonyms_ar") or []:
            terms.add(norm(v))
        terms.discard("")
        if len(terms) < 2:
            return
        for term in terms:
            groups.setdefault(term, set()).update(terms)
            # single-token members also expand from their head token
            for token in term.split():
                if len(token) >= 2:
                    groups.setdefault(token, set()).update(terms)

    for cat in TAXONOMY:
        add_node(cat)
        for s in cat["subcategories"]:
            add_node(s)
        for f in cat["fields"]:
            add_node(f)
            for o in f.get("options") or []:
                add_node(o)
    for name in CATALOGS:
        for e in _catalog_entries(name):
            add_node(e)
    return groups


def get_category(key):
    return _CATEGORIES_BY_KEY.get(key) if isinstance(key, str) else None


def subcategory_owner(sub_key):
    return _SUBCATEGORY_OWNER.get(sub_key) if isinstance(sub_key, str) else None


# ============================================================================
# Migration map (design §4.1) — every legacy category/subcategory resolves.
# SUBCATEGORY_MIGRATION[(old_cat, old_sub)] = (new_cat, new_sub, extra_fields)
# ============================================================================
CATEGORY_MIGRATION = {
    "pets": "livestock",
    "books_courses": "books",
}

_SUB_MIGRATION_OVERRIDES = {
    ("realestate", "apt_rent"): ("realestate", "apartment", {"deal_type": "rent"}),
    ("realestate", "apt_sale"): ("realestate", "apartment", {"deal_type": "sale"}),
    ("realestate", "villa_rent"): ("realestate", "villa", {"deal_type": "rent"}),
    ("realestate", "villa_sale"): ("realestate", "villa", {"deal_type": "sale"}),
    ("realestate", "commercial"): ("realestate", "shop", {}),
    ("realestate", "farms"): ("realestate", "farm", {}),
    ("electronics", "mobiles"): ("phones", "smartphones", {}),
    ("electronics", "tablets"): ("phones", "tablets", {}),
    ("electronics", "gaming"): ("games", "consoles", {}),
    ("furniture", "majlis"): ("furniture", "majlis_sofas", {}),
    ("furniture", "tables"): ("furniture", "tables_chairs", {}),
    ("furniture", "decor"): ("furniture", "decor_antiques", {}),
    ("livestock", "sheep"): ("livestock", "sheep_goats", {}),
    ("livestock", "birds"): ("livestock", "birds_poultry", {}),
    ("livestock", "rabbits"): ("livestock", "rabbits_small", {}),
    ("livestock", "supplies"): ("livestock", "supplies_feed", {}),
    ("personal", "perfumes"): ("beauty_health", "perfumes", {}),
    ("books", "novels"): ("books", "novels_literature", {}),
    ("games", "toys"): ("kids", "kids_toys", {}),
    ("sports", "fitness"): ("sports", "fitness_equipment", {}),
    ("sports", "outdoor"): ("sports", "outdoor_camping", {}),
    ("pets", "cats"): ("livestock", "cats", {}),
    ("pets", "dogs"): ("livestock", "dogs", {}),
    ("pets", "birds"): ("livestock", "birds_poultry", {}),
    ("pets", "fish"): ("livestock", "fish", {}),
    ("pets", "pet_accessories"): ("livestock", "supplies_feed", {}),
    ("business", "investment"): ("business", "investment_partnership", {}),
    ("equipment", "construction"): ("equipment", "construction_equipment", {}),
    ("equipment", "trucks"): ("cars", "trucks", {}),
    ("books_courses", "books"): ("books", "academic", {}),
    ("books_courses", "online_courses"): ("books", "online_courses", {}),
    ("books_courses", "schoolbooks"): ("books", "schoolbooks", {}),
    # Phase 4 slice 4J-1: intent-as-subcategory -> sector + post_type.
    ("jobs", "job_offer"): ("jobs", "general_jobs", {"post_type": "offer"}),
    ("jobs", "job_seeker"): ("jobs", "general_jobs", {"post_type": "seeker"}),
}

# Complete legacy inventory (118 subcategories across 23 mains, measured
# from the pre-Phase-1 seed_data). Identity entries are generated; the
# overrides above replace them. Kept explicit so a future taxonomy edit
# cannot silently orphan a legacy key — tests assert full coverage.
_LEGACY_SUBCATEGORIES = {
    "cars": ["cars_used", "cars_new", "trucks", "spare_parts", "accessories", "car_services", "plates"],
    "realestate": ["apt_rent", "apt_sale", "villa_rent", "villa_sale", "land", "commercial", "farms"],
    "electronics": ["mobiles", "laptops", "tablets", "audio", "tv", "appliances", "gaming"],
    "jobs": ["job_offer", "job_seeker"],
    "services": ["plumbing", "electrical", "ac", "cleaning", "moving", "drivers", "delivery",
                 "construction", "painting", "carpentry", "tutoring", "beauty", "events",
                 "tech_support", "gardening"],
    "furniture": ["majlis", "bedroom", "tables", "wardrobes", "kitchen", "decor", "office_furniture"],
    "livestock": ["camels", "horses", "sheep", "cattle", "birds", "cats", "dogs", "fish",
                  "rabbits", "supplies"],
    "personal": ["men_clothes", "women_clothes", "kids_clothes", "perfumes", "watches",
                 "jewelry", "bags", "shoes", "glasses"],
    "auctions": ["car_auctions", "real_estate_auctions", "antiques", "rare_items"],
    "books": ["academic", "religious", "novels", "magazines"],
    "games": ["consoles", "video_games", "toys", "board_games"],
    "garden": ["plants", "garden_tools", "outdoor_furniture"],
    "sports": ["fitness", "bicycles", "outdoor", "team_sports"],
    "kids": ["baby_gear", "kids_toys", "kids_furniture"],
    "phones": ["smartphones", "tablets", "phone_accessories", "smart_watches"],
    "pets": ["cats", "dogs", "birds", "fish", "pet_accessories"],
    "beauty_health": ["cosmetics", "perfumes", "skincare", "haircare", "health_supplements"],
    "food": ["homemade", "sweets", "honey_dates", "groceries"],
    "business": ["shops_for_sale", "company_assets", "investment"],
    "equipment": ["construction", "agri_equipment", "generators", "trucks"],
    "books_courses": ["books", "online_courses", "schoolbooks"],
    "tickets_events": ["concert_tickets", "sports_tickets", "travel_tickets"],
    "all": ["misc"],
}

SUBCATEGORY_MIGRATION = {}
for _old_cat, _subs in _LEGACY_SUBCATEGORIES.items():
    for _old_sub in _subs:
        SUBCATEGORY_MIGRATION[(_old_cat, _old_sub)] = _SUB_MIGRATION_OVERRIDES.get(
            (_old_cat, _old_sub),
            (CATEGORY_MIGRATION.get(_old_cat, _old_cat), _old_sub, {}),
        )


# farm_resthouse was a live Phase-1 subcategory split into resthouse+farm
# (competitor gap-fill); old listings resolve to resthouse by default.
SUBCATEGORY_MIGRATION[("realestate", "farm_resthouse")] = ("realestate", "resthouse", {})


def resolve_category_key(key):
    """Legacy main-category key -> current key (identity if already current)."""
    if not key:
        return key
    key = str(key).strip().lower()
    if key in _CATEGORIES_BY_KEY:
        return key
    return CATEGORY_MIGRATION.get(key, key)


def resolve_subcategory(category_key, subcategory_key):
    """(old_cat, old_sub) -> (new_cat, new_sub, extra_fields) or None."""
    if not subcategory_key:
        return None
    hit = SUBCATEGORY_MIGRATION.get((str(category_key or "").strip().lower(),
                                     str(subcategory_key).strip().lower()))
    if hit:
        return hit
    owner = _SUBCATEGORY_OWNER.get(str(subcategory_key).strip().lower())
    if owner:
        return (owner, str(subcategory_key).strip().lower(), {})
    return None


# ============================================================================
# LEGACY_VALUE_ALIASES: stored Arabic value -> stable key, per field key.
# Auto-built from every option's Arabic label + catalog Arabic labels, then
# extended with harvested legacy variants (seed_data options + the 8
# Boxes/Cascades files, web; mobile mirrors the same lists).
# ============================================================================
def _build_legacy_aliases():
    aliases = {}

    def put(field_key, legacy_value, stable_key):
        if legacy_value and legacy_value != stable_key:
            aliases.setdefault(field_key, {})[legacy_value] = stable_key

    for cat in TAXONOMY:
        for f in cat["fields"]:
            for o in f.get("options") or []:
                put(f["key"], o["labels"]["ar"], o["key"])
            if f.get("catalog") and f["catalog"] in CATALOGS:
                for e in _catalog_entries(f["catalog"]):
                    put(f["key"], e["labels"]["ar"], e["key"])
            if f["type"] == "boolean":
                put(f["key"], "نعم", True)
                put(f["key"], "لا", False)
    return aliases


_MANUAL_LEGACY_ALIASES = {
    "condition": {
        "جديدة": "new", "مستعملة": "used", "ممتازة": "excellent",
        "تحتاج إصلاحات": "needs_repair", "مستعمل ممتاز": "excellent",
        "مستعمل جيد": "good", "جديد بالكرتون": "new_sealed",
        "جديد بالعلبة": "new_sealed", "جديد ومغلّف": "new_sealed",
        "مفتوح غير مستعمل": "like_new", "شبه جديد": "like_new",
        "يحتاج ترميم": "needs_restoration", "للترميم": "needs_restoration",
        "للهواة / للجمع": "collectors", "جيد جداً": "very_good",
    },
    "transmission": {"عادي (يدوي)": "manual"},
    "fuel_type": {"كهربائي": "electric"},
    "body_type": {"SUV": "suv"},
    "color": {"آخر": "other"},
    "seller_type": {},
    "customs_status": {"مدفوع": "paid", "معروض للتنازل": "unpaid"},
    "seal_status": {"مدفوع": "paid", "معروض للتنازل": "unpaid"},
    "inspection_status": {"فحص منتهي": "expired", "لم يتم الفحص": "none"},
    "accident_history": {"حوادث بسيطة": "minor", "حوادث كبيرة": "major"},
    "service_history": {"غير متوفر": "none"},
    "engine_size": {"كهربائي": "electric"},
    "cylinders": {"كهربائي": "electric"},
    "regional_specs": {"أخرى": "other"},
    "finance_available": {"غير محدد": "unspecified"},
    "listing_type": {"للبيع": "sale", "للإيجار": "rent", "تحويل بنكي": "bank_transfer",
                     "أقساط": "installments"},
    "deal_type": {"للبيع": "sale", "للإيجار": "rent", "للتقبيل": "takeover",
                  "للبيع أو الإيجار": "both"},
    "rental_or_sale": {"للبيع": "sale", "للإيجار": "rent", "للبيع أو الإيجار": "both"},
    "property_type": {
        "شقة": "apartment", "فيلا": "villa", "بيت": "house", "بيت شعبي": "house",
        "عمارة": "building", "عمارة كاملة": "building", "عمارة سكنية": "building",
        "دور": "floor", "غرفة": "room", "استراحة": "farm_resthouse",
        "محل": "shop", "محل تجاري": "shop", "مكتب": "office", "مستودع": "warehouse",
        "مستودع / مخزن": "warehouse", "أرض": "land", "أرض سكنية": "land",
        "أرض تجارية": "land", "أرض زراعية": "land", "مزرعة": "farm_resthouse",
        "دوبلكس": "duplex_townhouse", "بنتهاوس": "apartment", "استوديو": "apartment",
        "مجمع تجاري": "shop", "شاليه": "chalet", "شاليه / استراحة": "chalet",
        "روف": "apartment",
    },
    "furnished": {"نعم": "furnished", "لا": "unfurnished", "جزئياً": "partial",
                  "مفروشة بالكامل": "furnished", "مفروشة جزئياً": "partial",
                  "غير مفروشة": "unfurnished", "مع أجهزة فقط": "partial"},
    "furnishing": {"مفروشة بالكامل": "furnished", "مفروشة جزئياً": "partial",
                   "غير مفروشة": "unfurnished", "مع أجهزة فقط": "partial"},
    "parking": {"متوفر": True, "غير متوفر": False, "غير محدد": "unspecified"},
    "elevator": {"نعم": True, "لا": False},
    "ac_type": {"غير متوفر": "none"},
    "air_conditioning": {"مركزي": "central", "سبليت": "split", "شباك": "window",
                         "غير متوفر": "none"},
    "ownership_type": {"غير محدد": "unknown"},
    "ownership_document": {"متوفرة": "available", "غير متوفرة": "unavailable",
                           "للمراجعة": "under_review"},
    "amenities": {"مصعد": "elevator", "غير محدد": "unspecified"},
    "utilities": {"غير محدد": "unspecified"},
    "installment_available": {"غير محدد": "unspecified"},
    "warranty": {"مع ضمان": "agent_warranty", "ضمان منتهي": "expired",
                 "ضمان منتهٍ": "expired", "بدون ضمان": "none", "لا يوجد": "none",
                 "نعم": "agent_warranty", "لا": "none", "منتهي": "expired"},
    # Mobile-only furniture brand values (1F mirror verification: present
    # in CategoryCascadesMobile FURNITURE_OPTS.brand, absent from web).
    "brand": {"آخر": "other", "أخرى": "other", "ساكو (SACO)": "SACO",
              "محلي": "local", "مستورد": "imported",
              "صناعة يدوية": "handmade"},
    "make": {"آخر": "Other", "بيك أب": "Other"},
    "storage": {"آخر": "other"},
    "post_type": {"عرض وظيفة": "offer", "باحث عن عمل": "seeker",
                  "تقديم خدمة": "offer", "طلب خدمة": "request"},
    "industry": {"آخر": "other", "أخرى": "other", "تعليم وتدريس": "education",
                 "إعلام وصحافة": "media", "ضيافة وسياحة": "hospitality",
                 "بناء": "construction", "صناعة": "manufacturing",
                 "إداري": "admin"},
    "field": {"آخر": "other", "أخرى": "other", "تعليم وتدريس": "education",
              "إعلام وصحافة": "media", "ضيافة وسياحة": "hospitality",
              "بناء ومقاولات": "construction", "صناعة وإنتاج": "manufacturing",
              "إداري ومكتبي": "admin", "تصميم وإبداع": "design_creative",
              "أمن وحراسة": "security", "تجزئة ومتاجر": "retail",
              "عقارات": "realestate", "زراعة": "agriculture"},
    "experience": {"بدون خبرة": "exp_none"},
    "experience_years": {"بدون خبرة": "exp_none", "1-2 سنة": "1_2", "3-5 سنوات": "3_5",
                         "6-10 سنوات": "6_10", "أكثر من 10": "gt_10"},
    "experience_level": {"مبتدئ (Entry)": "entry", "مهنية مبكرة (Junior)": "junior",
                         "متوسط (Mid-level)": "mid", "متوسط (Mid)": "mid",
                         "متقدم (Senior)": "senior", "قيادي (Lead)": "lead",
                         "مدير (Manager)": "manager", "تنفيذي (Director / VP)": "director",
                         "مبتدئ (Junior)": "junior", "خبير (Expert)": "expert"},
    "education": {"غير محدد": "none"},
    "education_level": {"ثانوي": "high_school", "دبلوم": "diploma",
                        "بكالوريوس": "bachelor", "ماجستير": "master",
                        "دكتوراه": "phd", "غير محدد": "none"},
    "workplace_type": {"عن بُعد": "remote", "ريموت": "remote",
                       "من المنزل": "remote", "هجين": "hybrid",
                       "حضوري": "on_site", "في مقر العمل": "on_site",
                       "ميداني": "field_based"},
    "transferable_iqama": {"نقل كفالة": "transferable",
                           "تأشيرة متوفرة": "new_visa",
                           "لا تتطلب": "not_required",
                           "غير محدد": "not_required"},
    "salary_mode": {"يُحدد بعد المقابلة": "after_interview",
                    "حسب الاتفاق": "negotiable", "قابل للتفاوض": "negotiable"},
    "employment_type": {"عقد محدد المدة": "contract", "تدريب / Internship": "internship",
                        "فريلانس / عمل حر": "freelance", "موسمي": "seasonal",
                        "تطوع": "volunteer"},
    "job_type": {"دوام كامل": "full_time", "دوام جزئي": "part_time",
                 "عقد محدد المدة": "contract", "تدريب / Internship": "internship",
                 "فريلانس / عمل حر": "freelance", "موسمي": "seasonal", "تطوع": "volunteer"},
    "gender_preference": {"لا يهم": "any"},
    "company_size": {"فرد/مستقل": "individual"},
    "remote_allowed": {"نعم": "yes", "هجين": "hybrid_work", "لا": "no"},
    "location_type": {"في الموقع (On-site)": "no", "عن بُعد (Remote)": "yes",
                      "هجين (Hybrid)": "hybrid_work",
                      "داخل الورشة": "workshop_location", "في موقع العمل": "worksite_location",
                      "موقع تخزين": "storage_location", "متنقل / حسب الطلب": "mobile_location"},
    "visa_status": {"تأشيرة متوفرة": "provided", "نقل كفالة": "transfer",
                    "لا تتطلب": "not_required", "غير محدد": "unspecified"},
    "cv_required": {"نعم": True, "لا": False},
    "company_verified": {"نعم": True, "لا": False},
    "service_type": {
        "سباكة": "plumbing", "كهرباء": "electrical", "تكييف": "ac", "نظافة": "cleaning",
        "تنظيف": "cleaning", "نقل عفش": "moving", "سائق": "drivers", "توصيل": "delivery",
        "توصيل / نقل": "delivery", "بناء": "construction", "دهان": "painting",
        "نجارة": "carpentry", "تدريس": "tutoring", "تعليم": "tutoring",
        "تجميل": "beauty", "تنظيم فعاليات": "events", "صيانة أجهزة": "tech_support",
        "صيانة": "tech_support", "بستنة": "gardening", "تصميم": "digital_marketing_design",
        "برمجة": "digital_marketing_design", "خدمات منزلية": "cleaning",
        "خدمات أعمال": "legal_accounting", "آخر": "other",
    },
    "frequency": {"اشتراك دائم": "subscription"},
    "pricing_type": {"بالقطعة/المهمة": "per_task", "متر مربع": "per_m2",
                     "اشتراك شهري": "subscription"},
    "certified": {"نعم": True, "لا": False},
    "available_24_7": {"نعم": True, "لا": False},
    "schedule_type": {"الآن": "now", "تحديد وقت لاحق": "scheduled"},
    "delivery_time_window": {"8 ص - 12 ظ": "8-12", "12 ظ - 4 م": "12-16",
                             "4 م - 8 م": "16-20", "8 م - 12 ل": "20-24",
                             "ليلاً (12 - 6 ص)": "0-6"},
    "vehicle_type": {"دباب صغير": "small_bike", "سيارة سيدان": "sedan_car",
                     "سيارة SUV": "suv_car", "بيك أب": "pickup", "ونيت / لوري": "lorry",
                     "شاحنة كبيرة": "big_truck", "شاحنة مبردة": "refrigerated_truck"},
    "load_type": {"خفيف (أقل من 50 كجم)": "light_load", "متوسط (50-200 كجم)": "medium_load",
                  "ثقيل (200-1000 كجم)": "heavy_load", "ثقيل جداً (+1000 كجم)": "very_heavy_load"},
    "delivery_recurrence": {"لمرة واحدة": "once", "يومي": "daily",
                            "أسبوعي": "weekly", "شهري": "monthly"},
    "package_type": {"وثائق / مستندات": "documents", "طرود صغيرة": "small_parcels",
                     "أثاث": "furniture_pkg", "أجهزة كبيرة": "large_appliances",
                     "بضائع تجارية": "commercial_goods", "أخرى": "other"},
    "rooms": {"استوديو": "studio", "غرفة 1": "1", "غرفة 2": "2", "غرفة 3": "3",
              "غرفة 4": "4", "غرفة 5+": "5+"},
    "service_duration": {"ساعة": "one_hour", "ساعتان": "two_hours",
                         "نصف يوم (4 ساعات)": "half_day", "يوم كامل (8 ساعات)": "full_day",
                         "أكثر من يوم": "multi_day"},
    "preferred_time": {"صباحاً (6 - 12)": "morning", "ظهراً (12 - 4)": "evening",
                       "مساءً (4 - 9)": "evening", "ليلاً (9+)": "evening", "مرن": "flexible"},
    "materials_included": {"نعم — مواد التنظيف من المزود": "materials_by_provider",
                           "لا — العميل يوفّر المواد": "materials_by_client",
                           "حسب الاتفاق": "negotiable"},
    "project_type": {"آخر": "other"},
    "delivery_time": {"24 ساعة": "24h", "3 أيام": "3_days", "أسبوع": "1_week",
                      "أسبوعان": "2_weeks", "شهر": "1_month", "أكثر من شهر": "gt_1_month",
                      "حسب المشروع": "per_project"},
    "revisions": {"مراجعة واحدة": "one_revision", "2-3 مراجعات": "2_3_revisions",
                  "حتى الرضا التام": "until_satisfied", "غير محدد": "unspecified"},
    "budget_range": {"أقل من 500": "lt_500", "أكثر من 10000": "gt_10000",
                     "حسب العرض": "per_offer"},
    "communication_method": {"هاتف": "phone", "حضوري": "in_person"},
    "subject": {"آخر": "other"},
    "edu_subject": {"رياضيات": "math", "علوم / فيزياء / كيمياء": "science",
                    "أحياء": "biology", "إنجليزي": "english", "عربي": "arabic",
                    "حاسب آلي / برمجة": "computer_programming", "تصميم": "design_subject",
                    "موسيقى": "music", "تحفيظ قرآن": "quran",
                    "تأسيس ابتدائي": "primary_foundation", "لغات أجنبية": "foreign_languages",
                    "آخر": "other"},
    "level": {"تأسيس / روضة": "kindergarten", "ابتدائي": "primary", "متوسط": "intermediate",
              "ثانوي": "secondary", "جامعي": "university", "تحضيري / مهارات": "prep_skills",
              "كبار": "adults"},
    "edu_level": {"تأسيس / روضة": "kindergarten", "ابتدائي": "primary", "متوسط": "intermediate",
                  "ثانوي": "secondary", "جامعي": "university", "تحضيري / مهارات": "prep_skills",
                  "كبار": "adults"},
    "session_duration": {"30 دقيقة": "30_min", "45 دقيقة": "45_min", "ساعة": "one_hour",
                         "ساعة ونصف": "90_min", "ساعتان": "two_hours"},
    "sessions_count": {"جلسة واحدة": "one_session", "5 جلسات": "5_sessions",
                       "10 جلسات": "10_sessions", "20 جلسة": "20_sessions",
                       "شهري (اشتراك)": "monthly_subscription", "حسب الاتفاق": "negotiable"},
    "delivery_mode": {"أونلاين (Zoom / Meet)": "online",
                      "حضوري في منزل الطالب": "at_student_home",
                      "حضوري في مكان المعلم": "at_teacher_place", "هجين": "hybrid_mode"},
    "edu_schedule": {"صباحي": "morning", "مسائي": "evening", "نهاية الأسبوع": "weekend",
                     "يومي": "daily", "مرن": "flexible"},
    "furniture_type": {"كنب": "sofa_majlis", "سرير": "bed", "خزانة": "wardrobe_type",
                       "طاولة": "dining_table", "كراسي": "chairs_type", "مكتب": "desk",
                       "ركن": "corner_sofa", "تحفة": "decor_type", "سجاد": "carpet_type",
                       "ستائر": "curtains_type", "آخر": "other"},
    "material": {"خشب": "natural_wood", "جلد": "genuine_leather", "آخر": "other"},
    "usage_duration": {"جديد - لم يستخدم": "unused"},
    "size": {"مفرد": "single_bed", "مزدوج": "double_bed", "كينج": "king", "كوين": "queen"},
    "location_room": {"مجلس": "majlis_room", "صالة": "living_room", "غرفة نوم": "bedroom_room",
                      "غرفة أطفال": "kids_room", "مطبخ": "kitchen_room", "مكتب": "office_room",
                      "خارجي / حديقة": "outdoor_area", "مدخل": "entrance", "آخر": "other"},
    "animal_type": {"إبل": "camels", "أغنام": "sheep_goats", "أبقار": "cattle",
                    "خيول": "horses", "طيور": "birds_poultry", "حيوانات أليفة": "cats",
                    "قطة": "cats", "كلب": "dogs", "طائر": "birds_poultry",
                    "أرنب": "rabbits_small", "هامستر": "rabbits_small", "سمك": "fish",
                    "زواحف": "rabbits_small", "مستلزمات/أكل": "supplies_feed", "آخر": "other"},
    "pet_type": {"قطة": "cats", "كلب": "dogs", "طائر": "birds_poultry",
                 "أرنب": "rabbits_small", "هامستر": "rabbits_small", "سمك": "fish",
                 "زواحف": "rabbits_small", "مستلزمات/أكل": "supplies_feed", "آخر": "other"},
    "breed": {"آخر": "other", "قطط": "other", "كلاب": "other", "أرانب": "rabbit_breed",
              "هامستر": "hamster", "زواحف": "reptiles", "أسماك زينة": "ornamental_fish_small",
              "خنزير غينيا": "guinea_pig", "شيرازي": "persian_cat"},
    "gender": {"غير محدد": "unspecified", "ولد": "boy", "بنت": "girl", "محايد": "unisex"},
    "health_status": {"سليم تماماً": "healthy", "معافى من الأمراض": "healthy",
                      "بحاجة لفحص": "under_treatment", "حامل / عشار": "pregnant"},
    "vaccinated": {"نعم — كامل التطعيمات": True, "نعم — جزئي": True, "نعم": True,
                   "لا": False, "غير معروف": "unknown"},
    "purpose": {"للبيع": "sale", "للتربية": "breeding", "للذبح": "slaughter",
                "للمزاد": "sale", "للحليب / الإنتاج": "milk_production",
                "للزينة / الأليف": "pet"},
    "age": {"صغير (أقل من 6 شهور)": "lt_6m", "متوسط (6 شهور - سنة)": "6m_1y",
            "كبير (أكثر من سنة)": "gt_1y", "بالأشهر — حدد": "by_months",
            "بالسنوات — حدد": "by_years"},
    "cage_type": {"قفص مفرد": "single_cage", "قفص جماعي": "group_cage",
                  "قفص تربية": "breeding_cage", "حظيرة مفتوحة": "open_barn",
                  "حظيرة مغلقة": "closed_barn", "حظيرة أرضية": "ground_barn",
                  "حظيرة بطاريات": "battery_cage"},
    "training_level": {"غير مدرب": "untrained", "مبتدئ": "beginner", "متوسط": "intermediate",
                       "متقدم": "advanced", "بطل سباقات": "champion"},
    "horse_usage": {"سباق": "racing", "تربية": "breeding", "ركوب / رياضة": "riding",
                    "عرض / جمال": "show", "تجارة": "trade"},
    "item_type": {"آخر": "other", "عطر": "perfumes", "مكياج": "cosmetics",
                  "كريم/سيروم": "skincare", "أدوات شعر": "haircare",
                  "مكمّل غذائي": "health_supplements", "أجهزة منزلية صحية": "medical_equipment",
                  "ملابس": "kids_clothing_type", "ألعاب": "kids_toys_type",
                  "أثاث (مهد/سرير)": "kids_furniture_type", "عربة أطفال": "stroller_type",
                  "كرسي سيارة": "car_seat_type", "حفاضات ومستلزمات": "diapers_supplies",
                  "كتب أطفال": "kids_books_type"},
    "age_range": {"حديث الولادة": "0_6m", "0-1 سنة": "6_12m", "1-3 سنوات": "1_2y",
                  "3-5 سنوات": "3_5y_age", "5-10 سنوات": "6_9y", "10+": "10_plus"},
    "game_type": {"جهاز كونسول": "consoles", "لعبة فيديو": "video_games",
                  "ملحقات (يد تحكم/سماعة)": "gaming_accessories", "لعبة طاولة": "board_games",
                  "لعبة أطفال": "kids_toys", "كرت اشتراك": "game_cards"},
    "platform": {"Xbox Series X/S": "xbox_series", "Xbox One": "xbox_one",
                 "Nintendo Switch": "switch", "Mobile": "mobile_platform", "آخر": "other",
                 "PS5": "ps5", "PS4": "ps4", "PC": "pc"},
    "region": {"عربي": "arabic", "إنجليزي": "english", "آسيوي": "asian",
               "أوروبي": "european", "أمريكي": "american"},
    "sport_type": {"آخر": "other"},
    "item_kind": {"نبات": "plant", "بذور وأشتال": "seeds", "تربة وأسمدة": "soil_fertilizer",
                  "أدوات حدائق": "garden_tools_kind", "نظام ري": "irrigation_kind",
                  "أثاث خارجي": "outdoor_furniture_kind"},
    "language": {"عربي": "arabic", "إنجليزي": "english", "آخر": "other", "أخرى": "other"},
    "kind": {"كتاب ورقي": "academic", "كتاب إلكتروني": "academic",
             "كورس أونلاين": "online_courses", "كتب مدرسية/جامعية": "schoolbooks",
             "روايات": "novels_literature", "ديني": "religious"},
    "food_type": {"أكلات شعبية": "homemade_food", "حلويات": "sweets_food", "عسل": "honey",
                  "تمور": "dates", "مخللات": "groceries_food", "خضار/فواكه": "groceries_food",
                  "خبز ومخبوزات": "homemade_food", "آخر": "other"},
    "biz_kind": {"محل قائم للبيع": "shop_biz", "تنازل/خلو رجل": "shop_biz",
                 "شراكة": "partnership", "استثمار": "partnership",
                 "أصول/معدات شركة": "assets_biz"},
    "equipment_type": {"لودر": "loaders", "حفار": "excavators", "شيول": "loaders",
                       "كرين": "cranes", "خلاطة": "concrete_mixers", "ضاغطة": "air_compressors",
                       "جرّار زراعي": "construction_machinery", "مولد كهرباء": "generators_type",
                       "شاحنة": "trucks_type", "آخر": "other"},
    "availability": {"متاح الآن": "available_now", "متاح خلال أسبوع": "within_week",
                     "متاح حسب الجدول": "scheduled", "محجوز جزئياً": "partially_booked"},
    "insurance_required": {"نعم — تأمين شامل": "full_insurance",
                           "نعم — تأمين أساسي": "basic_insurance", "لا": "none",
                           "حسب الاتفاق": "negotiable"},
    "rental_period": {"ربع سنوي": "quarterly", "حسب المشروع": "per_project"},
    "ticket_type": {"حفل موسيقي": "concert", "مباراة رياضية": "sports_event",
                    "مسرحية/سينما": "theater", "معرض/مؤتمر": "exhibition",
                    "تذكرة طيران": "travel_ticket", "آخر": "other"},
    "category_type": {"أخرى": "other"},
    "auction_duration": {"3 أيام": "3_days", "5 أيام": "5_days", "7 أيام": "7_days",
                         "حسب التاريخ المحدد": "custom_date"},
    "shipping_option": {"حسب الاتفاق": "negotiable"},
    "payment_method": {"كاش": "cash_only", "بنكي / تمويل": "bank_transfer",
                       "كاش + بنكي": "bank_transfer", "أقساط من المالك": "installments",
                       "تحويل بنكي شهري": "bank_transfer", "حسب الاتفاق": "negotiable"},
    "mileage": {"أقل من 10,000 كم": "lt_10000", "10,000 - 50,000 كم": "10000_50000",
                "50,000 - 100,000 كم": "50000_100000", "100,000 - 200,000 كم": "100000_200000",
                "أكثر من 200,000 كم": "gt_200000"},
    "appliance_type": {"آخر": "other"},
    "power": {"موفر للطاقة (Inverter)": True, "موفر للطاقة": True, "عادي": False,
              "غير محدد": "unspecified"},
    "inverter": {"موفر للطاقة (Inverter)": True, "موفر للطاقة": True, "عادي": False},
    "usage": {"منزلي": "home_use", "تجاري / مطعم": "commercial_use",
              "مكتبي": "office_use", "صناعي": "industrial_use"},
    "voltage": {"غير محدد": "unspecified", "110V/220V": "dual_voltage"},
    "origin": {"كوريا الجنوبية": "south_korea", "اليابان": "japan", "ألمانيا": "germany",
               "الصين": "china", "تركيا": "turkey", "إيطاليا": "italy",
               "أمريكا": "usa", "السعودية": "saudi_arabia", "الإمارات": "uae",
               "تايلاند": "thailand", "آخر": "other"},
    "building_age": {"تحت الإنشاء": "under_construction", "جديد (0-1 سنة)": "0_1y",
                     "2-5 سنوات": "2_5y", "6-10 سنوات": "6_10y",
                     "11-20 سنة": "11_20y", "أكثر من 20 سنة": "gt_20y"},
    "salary_currency": {"ر.س": "SAR", "د.إ": "AED", "د.ك": "KWD", "ر.ق": "QAR",
                        "د.ب": "BHD", "ر.ع": "OMR"},
}

# Arabic car-make names stored by the legacy seed `make` select -> catalog name
_CAR_MAKE_ALIASES = {
    "تويوتا": "Toyota", "نيسان": "Nissan", "هوندا": "Honda", "هيونداي": "Hyundai",
    "كيا": "Kia", "مرسيدس": "Mercedes-Benz", "أودي": "Audi", "لكزس": "Lexus",
    "فورد": "Ford", "شفروليه": "Chevrolet", "دودج": "Dodge", "كرايسلر": "Chrysler",
    "جيب": "Jeep", "كاديلاك": "Cadillac", "لينكولن": "Lincoln", "بيوك": "Buick",
    "بنتلي": "Bentley", "رولز رويس": "Rolls-Royce", "فيراري": "Ferrari",
    "لامبورغيني": "Lamborghini", "بورش": "Porsche", "مازيراتي": "Maserati",
    "أستون مارتن": "Aston Martin", "جاكوار": "Jaguar", "لاند روفر": "Land Rover",
    "فولفو": "Volvo", "ميتسوبيشي": "Mitsubishi", "سوزوكي": "Suzuki",
    "إنفينيتي": "Infiniti", "أكورا": "Acura", "تسلا": "Tesla", "جيلي": "Geely",
    "شيري": "Chery", "هافال": "Haval", "جينيسيس": "Genesis", "ماكلارين": "McLaren",
    "بوغاتي": "Bugatti",
}
_MANUAL_LEGACY_ALIASES.setdefault("make", {}).update(_CAR_MAKE_ALIASES)
_MANUAL_LEGACY_ALIASES.setdefault("brand", {}).update(_CAR_MAKE_ALIASES)

LEGACY_VALUE_ALIASES = _build_legacy_aliases()
for _fk, _mapping in _MANUAL_LEGACY_ALIASES.items():
    LEGACY_VALUE_ALIASES.setdefault(_fk, {}).update(_mapping)


def legacy_alias_values(field_key, stable_key):
    """Stable key + all legacy stored values meaning it (dual-read $in)."""
    return [stable_key] + [v for v, k in LEGACY_VALUE_ALIASES.get(field_key, {}).items()
                           if k == stable_key]


# ============================================================================
# Legacy public shape (seed_data.CATEGORIES) derived from the taxonomy.
# Old clients: fields[].options = Arabic label strings, stored as-is.
# New clients: fields[].options_detail = [{key, label_ar, label_en}] and
# `catalog` / `visible_when` / `filterable` / `subcategories` metadata.
# ============================================================================
def _legacy_options(field):
    """(options_ar list, options_detail list) for a field, deduped by label."""
    pairs = []
    if field["type"] == "boolean":
        pairs = [("نعم", True), ("لا", False)]
    elif field.get("options"):
        pairs = [(o["labels"]["ar"], o["key"]) for o in field["options"]]
    elif field.get("catalog") in CATALOGS:
        pairs = [(e["labels"]["ar"], e["key"]) for e in _catalog_entries(field["catalog"])]
    elif field.get("catalog") == "cars" and field["key"] == "brand":
        from catalogs import car_brands
        pairs = [(b, b) for b in car_brands()]
    elif field.get("catalog") == "phones" and field["key"] == "brand":
        from catalogs import phone_brands
        pairs = [(b, b) for b in phone_brands()]
    seen, options, detail = set(), [], []
    node_by_key = {}
    if field.get("options"):
        node_by_key = {o["key"]: o for o in field["options"]}
    elif field.get("catalog") in CATALOGS:
        node_by_key = {e["key"]: e for e in _catalog_entries(field["catalog"])}
    for ar_label, key in pairs:
        if ar_label in seen:
            continue
        seen.add(ar_label)
        options.append(ar_label)
        node = node_by_key.get(key) or {}
        labels = node.get("labels") or {}
        if isinstance(key, bool):
            # Boolean yes/no options carry real localized labels;
            # without this every non-Arabic client showed «نعم».
            labels = OPTION_LABELS["yes" if key else "no"]
        entry = {
            "key": key,
            "label_ar": ar_label,
            "label_en": labels.get("en", ar_label),
            "labels": labels or {"ar": ar_label, "en": ar_label},
        }
        for meta in ("label_ar_by_country", "search_synonyms_ar", "countries"):
            if node.get(meta):
                entry[meta] = node[meta]
        detail.append(entry)
    return options, detail


_LEGACY_TYPE = {"boolean": "select", "multi": "select", "catalog": "select"}


def _legacy_field(field):
    options, detail = _legacy_options(field)
    ftype = _LEGACY_TYPE.get(field["type"], field["type"])
    # car/phone model+trim cascades render themselves; generic legacy
    # renderer keeps the old free-text model behaviour
    if field.get("catalog") in ("cars", "phones") and field["key"] in ("model", "trim"):
        ftype = "text" if field["key"] == "model" else "select"
        options, detail = [], []
    out = {
        "key": field["key"],
        "label_ar": field["labels"]["ar"],
        "label_en": field["labels"]["en"],
        "labels": field["labels"],
        "type": ftype,
        "field_type": field["type"],
        "required": field["required"],
        "filterable": field["filterable"],
        # Phase 3 slice 3B prominence contract (design §8.1).
        "prominence": field.get("prominence", "secondary"),
        "group": field.get("group", "specs"),
        "order": field.get("order", 0),
    }
    for meta in ("derive_from", "suggest_from"):
        if field.get(meta):
            out[meta] = field[meta]
    if options:
        out["options"] = options
        out["options_detail"] = detail
    if field.get("catalog"):
        out["catalog"] = field["catalog"]
    if field.get("subcategories"):
        out["subcategories"] = field["subcategories"]
    if field.get("visible_when"):
        out["visible_when"] = field["visible_when"]
    for meta in ("countries", "label_ar_by_country", "search_synonyms_ar"):
        if field.get(meta):
            out[meta] = field[meta]
    for extra in ("min", "max", "placeholder"):
        if extra in field:
            out[extra] = field[extra]
    return out


def build_legacy_categories():
    """CATEGORIES in the exact legacy shape, derived from TAXONOMY.

    Same field key defined for disjoint subcategories (e.g. cars model)
    merges into one legacy field with unioned subcategories/options.
    """
    out = []
    for cat in TAXONOMY:
        merged = {}
        order = []
        for f in cat["fields"]:
            lf = _legacy_field(f)
            if lf["key"] not in merged:
                merged[lf["key"]] = lf
                order.append(lf["key"])
                continue
            cur = merged[lf["key"]]
            # Additive (slice 1E): keep every per-subcategory definition so
            # new clients can render the exact variant (e.g. cars model is
            # a catalog cascade for cars_used but free text for
            # motorcycles). The merged union above stays for old clients.
            if "variants" not in cur:
                cur["variants"] = [{
                    k: (list(v) if isinstance(v, list) else v)
                    for k, v in cur.items()
                }]
            cur["variants"].append(lf)
            cur["required"] = cur["required"] or lf["required"]
            cur["filterable"] = cur["filterable"] or lf["filterable"]
            if "subcategories" in cur or "subcategories" in lf:
                subs = list(dict.fromkeys(
                    (cur.get("subcategories") or []) + (lf.get("subcategories") or [])))
                if subs:
                    cur["subcategories"] = subs
            if lf.get("options"):
                existing = set(cur.get("options") or [])
                cur.setdefault("options", [])
                cur.setdefault("options_detail", [])
                for opt, det in zip(lf["options"], lf["options_detail"]):
                    if opt not in existing:
                        cur["options"].append(opt)
                        cur["options_detail"].append(det)
        entry = {
            "key": cat["key"],
            "name_ar": cat["labels"]["ar"],
            "name_en": cat["labels"]["en"],
            "labels": cat["labels"],
            "icon": cat["icon"],
            "order": cat["order"],
            "subcategories": [],
            "fields": [merged[k] for k in order],
        }
        for meta in ("label_ar_by_country", "search_synonyms_ar"):
            if cat.get(meta):
                entry[meta] = cat[meta]
        for s in cat["subcategories"]:
            sub = {"key": s["key"], "name_ar": s["labels"]["ar"],
                   "name_en": s["labels"]["en"], "labels": s["labels"],
                   "icon": s["icon"]}
            for meta in ("countries", "label_ar_by_country", "search_synonyms_ar"):
                if s.get(meta):
                    sub[meta] = s[meta]
            entry["subcategories"].append(sub)
        out.append(entry)
    return out


def catalog_payload(name, lang="ar", brand=None, model=None, country=None):
    """Unified /meta/catalog/{name} payload. None if unknown catalog.

    Cars/phones cascade (slice 1E): ?brand= returns models, ?brand=&model=
    returns trims (cars) or storage/color variants (phones), so posting
    clients consume one catalog endpoint instead of the legacy
    /meta/car-* and /meta/phone-* routes.
    """
    if not isinstance(name, str):
        return None
    if not isinstance(brand, str):
        brand = None
    if not isinstance(model, str):
        model = None
    if lang not in LANGS:
        lang = "ar"
    if name in ("cars", "phones"):
        import catalogs as _catalogs
        if brand and model:
            if name == "cars":
                trims = _catalogs.car_trims(brand, model)
                return {"name": name, "kind": "trims", "brand": brand,
                        "model": model,
                        "entries": [{"key": t, "label": t} for t in trims]}
            variants = _catalogs.phone_variants(brand, model)
            return {"name": name, "kind": "variants", "brand": brand,
                    "model": model,
                    "storage": variants.get("storage") or [],
                    "color": variants.get("color") or []}
        if brand:
            models = (_catalogs.car_models(brand) if name == "cars"
                      else _catalogs.phone_models(brand))
            return {"name": name, "kind": "models", "brand": brand,
                    "entries": [{"key": m, "label": m} for m in models]}
        brands = _catalogs.car_brands() if name == "cars" else _catalogs.phone_brands()
        payload = {"name": name, "kind": "brands",
                   "entries": [{"key": b, "label": b} for b in brands]}
        if name == "cars":
            payload["years"] = _catalogs.years_window(30)
        return payload
    cat = CATALOGS.get(name)
    if not cat:
        return None

    def render(entries):
        out = []
        for e in entries:
            if not node_visible_in_country(e, country):
                continue
            label = e["labels"].get(lang) or e["labels"]["en"]
            if lang == "ar":
                label = ar_label(e, country) or label
            entry = {"key": e["key"], "label": label, "labels": e["labels"]}
            for meta in ("search_synonyms_ar", "countries"):
                if e.get(meta):
                    entry[meta] = e[meta]
            # Smoke16-B country scope: only this market's Arabic
            # label variant, never every country's map.
            _by_country = e.get("label_ar_by_country")
            if isinstance(_by_country, dict) and country \
                    and _by_country.get(country):
                entry["label_ar_by_country"] = {
                    country: _by_country[country]}
            out.append(entry)
        return out

    if "entries" in cat:
        return {"name": name, "kind": cat["kind"], "entries": render(cat["entries"])}
    return {"name": name, "kind": cat["kind"],
            "groups": {g: render(entries) for g, entries in cat["groups"].items()}}


def legacy_map_payload():
    """Legacy -> taxonomy maps for edit flows (slice 1E).

    Lets a client open a pre-Phase-1 listing and display its stored
    category/subcategory/field keys/Arabic option values as the stable
    taxonomy equivalents. Field-key aliases live in taxonomy_validation
    (imported lazily to avoid a cycle).
    """
    from taxonomy_validation import LEGACY_FIELD_KEY_ALIASES
    return {
        "category_migration": dict(CATEGORY_MIGRATION),
        "subcategory_migration": {
            f"{old_cat}.{old_sub}": {
                "category": new_cat, "subcategory": new_sub,
                "extra_fields": dict(extra),
            }
            for (old_cat, old_sub), (new_cat, new_sub, extra)
            in SUBCATEGORY_MIGRATION.items()
        },
        "field_key_aliases": dict(LEGACY_FIELD_KEY_ALIASES),
        "value_aliases": {
            field: dict(mapping)
            for field, mapping in LEGACY_VALUE_ALIASES.items()
        },
    }


# ============================================================================
# Machine checks (tests + Phase 1 closure re-review)
# ============================================================================
def _labels_problems(where, labels, problems):
    for lang in LANGS:
        if not (labels or {}).get(lang):
            problems.append(f"{where}: missing {lang} label")


def validate_taxonomy():
    problems = []
    if len(TAXONOMY) != 21:
        problems.append(f"mains+all = {len(TAXONOMY)}, expected 21")
    sub_keys = [s["key"] for c in TAXONOMY for s in c["subcategories"]]
    if len(sub_keys) != 205:
        problems.append(f"subcategories = {len(sub_keys)}, expected 205")
    dupes = sorted({k for k in sub_keys if sub_keys.count(k) > 1})
    if dupes:
        problems.append(f"duplicated subcategory keys: {dupes}")
    for cat in TAXONOMY:
        _labels_problems(f"category {cat['key']}", cat["labels"], problems)
        sub_set = {s["key"] for s in cat["subcategories"]}
        for s in cat["subcategories"]:
            _labels_problems(f"subcategory {cat['key']}.{s['key']}", s["labels"], problems)
            if not s.get("icon"):
                problems.append(f"subcategory {cat['key']}.{s['key']}: missing icon")
        field_keys = {f["key"] for f in cat["fields"]}
        for f in cat["fields"]:
            where = f"field {cat['key']}.{f['key']}"
            _labels_problems(where, f["labels"], problems)
            if f["type"] in ("select", "multi") and not f.get("options"):
                problems.append(f"{where}: {f['type']} without options")
            if f["type"] == "catalog" and f.get("catalog") not in CATALOGS \
                    and f.get("catalog") not in ("cars", "phones"):
                problems.append(f"{where}: unknown catalog {f.get('catalog')}")
            for o in f.get("options") or []:
                _labels_problems(f"{where} option {o['key']}", o["labels"], problems)
            for sub in f.get("subcategories") or []:
                if sub not in sub_set:
                    problems.append(f"{where}: unknown subcategory {sub}")
            vw = f.get("visible_when") or {}
            if vw.get("field") and vw["field"] not in field_keys:
                problems.append(f"{where}: visible_when unknown field {vw['field']}")
            for sub in (vw.get("subcategory_in") or []) + (vw.get("subcategory_not_in") or []):
                if sub not in sub_set:
                    problems.append(f"{where}: visible_when unknown subcategory {sub}")
            if f["filterable"] and f["type"] not in (
                    "select", "multi", "number", "boolean", "catalog", "date", "text"):
                problems.append(f"{where}: filterable with unfilterable type {f['type']}")
            # Phase 3 slice 3B prominence contract (design §8.1).
            if f.get("prominence") not in PROMINENCES:
                problems.append(f"{where}: prominence {f.get('prominence')!r} invalid")
            if f.get("group") not in FIELD_GROUPS:
                problems.append(f"{where}: group {f.get('group')!r} invalid")
            if not isinstance(f.get("order"), int):
                problems.append(f"{where}: order missing/not int")
            if f["required"] and not f.get("derive_from") \
                    and not f.get("suggest_from") \
                    and f.get("prominence") != "primary":
                problems.append(
                    f"{where}: required field not primary and not "
                    f"derived/suggested")
            for src_key in ("derive_from", "suggest_from"):
                src = f.get(src_key)
                if src and src.split(":")[0] not in (
                        "experience", "price_mode", "auction_duration",
                        "profile", "listing_title", "intent",
                        "starting_bid", "subcategory"):
                    problems.append(f"{where}: {src_key} {src!r} unknown")
        # Primary cap per subcategory/country (design §4.2 scenarios):
        # initially-visible primary fields (visible_when field-triggered
        # ones excluded, matching the audit's counting method).
        for s in cat["subcategories"]:
            for cc in ("SA", "EG"):
                if not node_visible_in_country(s, cc):
                    continue
                count = 0
                for f in cat["fields"]:
                    if f.get("prominence") != "primary":
                        continue
                    if f.get("subcategories") and \
                            s["key"] not in f["subcategories"]:
                        continue
                    if not node_visible_in_country(f, cc):
                        continue
                    vw = f.get("visible_when") or {}
                    if vw.get("field"):
                        continue
                    if vw.get("subcategory_in") and \
                            s["key"] not in vw["subcategory_in"]:
                        continue
                    if vw.get("subcategory_not_in") and \
                            s["key"] in vw["subcategory_not_in"]:
                        continue
                    count += 1
                if count > PRIMARY_FIELD_CAP:
                    problems.append(
                        f"category {cat['key']}.{s['key']} ({cc}): "
                        f"{count} primary fields > cap {PRIMARY_FIELD_CAP}")
    for name, cat in CATALOGS.items():
        groups = cat.get("groups") or {"": cat.get("entries") or []}
        for group, entries in groups.items():
            keys = [e["key"] for e in entries]
            if len(keys) != len(set(keys)):
                problems.append(f"catalog {name}/{group}: duplicated entry keys")
            for e in entries:
                _labels_problems(f"catalog {name} entry {e['key']}", e["labels"], problems)
    for (old_cat, old_sub), (new_cat, new_sub, _extra) in SUBCATEGORY_MIGRATION.items():
        if _SUBCATEGORY_OWNER.get(new_sub) != new_cat:
            problems.append(
                f"migration {old_cat}.{old_sub} -> {new_cat}.{new_sub}: target missing")
    for old_cat, subs in _LEGACY_SUBCATEGORIES.items():
        for old_sub in subs:
            if (old_cat, old_sub) not in SUBCATEGORY_MIGRATION:
                problems.append(f"legacy {old_cat}.{old_sub} has no migration entry")
    # Dialect layer (spec §3.1): overrides/synonyms/countries well-formed.
    valid_countries = set(ALL_COUNTRIES)

    def _dialect_problems(where, node):
        generic = (node.get("labels") or {}).get("ar")
        for cc, label in (node.get("label_ar_by_country") or {}).items():
            if cc not in valid_countries:
                problems.append(f"{where}: override for invalid country {cc}")
            if not str(label or "").strip():
                problems.append(f"{where}: empty override for {cc}")
            elif label == generic:
                problems.append(f"{where}: override for {cc} equals generic label")
        countries = node.get("countries")
        if countries is not None:
            if not countries:
                problems.append(f"{where}: empty countries list")
            for cc in countries or []:
                if cc not in valid_countries:
                    problems.append(f"{where}: invalid country {cc} in countries")
        for syn in node.get("search_synonyms_ar") or []:
            if not str(syn or "").strip():
                problems.append(f"{where}: empty search synonym")

    for address in list(AR_COUNTRY_OVERRIDES) + list(SEARCH_SYNONYMS_AR):
        if not _resolve_override_targets(address):
            problems.append(f"dialect address {address}: no target node")
    for cat in TAXONOMY:
        _dialect_problems(f"category {cat['key']}", cat)
        for s in cat["subcategories"]:
            _dialect_problems(f"subcategory {cat['key']}.{s['key']}", s)
        for f in cat["fields"]:
            _dialect_problems(f"field {cat['key']}.{f['key']}", f)
            for o in f.get("options") or []:
                _dialect_problems(f"field {cat['key']}.{f['key']} option {o['key']}", o)
    for name in CATALOGS:
        for e in _catalog_entries(name):
            _dialect_problems(f"catalog {name} entry {e['key']}", e)
    return problems


def taxonomy_counts():
    fields = [f for c in TAXONOMY for f in c["fields"]]
    options = [o for f in fields for o in (f.get("options") or [])]
    catalog_entries = sum(len(_catalog_entries(n)) for n in CATALOGS)
    return {
        "mains": len([c for c in TAXONOMY if c["key"] != "all"]),
        "subcategories": sum(len(c["subcategories"]) for c in TAXONOMY),
        "fields": len(fields),
        "filterable_fields": len([f for f in fields if f["filterable"]]),
        "options": len(options),
        "catalogs": len(CATALOGS),
        "catalog_entries": catalog_entries,
        "country_scoped_fields": len([f for f in fields if f.get("countries")]),
        "label_override_rows": len(AR_COUNTRY_OVERRIDES),
        "synonym_rows": len(SEARCH_SYNONYMS_AR),
        "legacy_alias_fields": len(LEGACY_VALUE_ALIASES),
        "legacy_alias_values": sum(len(v) for v in LEGACY_VALUE_ALIASES.values()),
    }


# ============================================================================
# Listing display (Phase 1 slice 1H): spec rows from the definition.
#
# One resolver shared by SEO bot HTML / JSON-LD (server.py) so crawlers
# and AI fetchers read the same labeled specs humans see. Clients render
# from /meta/categories metadata with the same rules. Stable keys and
# legacy Arabic stored values both resolve; unknown legacy keys are
# shown humanely, never dropped; system keys (3D model, auction
# internals) are not specs.
# ============================================================================

SPEC_SKIP_KEYS = {
    "model_3d_url", "end_time", "auction_end_at", "bid_increment",
    "current_bid", "is_auction", "is_story", "buy_now_price",
    "reserve_price", "price_mode",
    # Contact details are never specs: a legacy custom_fields phone /
    # whatsapp / email must not leak into bot HTML / JSON-LD spec rows
    # (contact stays behind the platform's masked/contact flow).
    "contact_phone", "whatsapp", "email", "seller_phone", "phone",
    # Masked identifiers render only via the labelled trust block;
    # a legacy full VIN must never ride spec rows / bot HTML.
    "vin", "imei",
}

# Legacy custom_fields keys holding a taxonomy field's value on old
# listings — same map web/mobile buildSpecRows use, so bot HTML and
# the apps resolve (and dedupe) identically instead of the bot
# showing a humanized duplicate row ("Car Year") beside the real one.
SPEC_LEGACY_KEY_FALLBACKS = {
    "brand": ("car_brand", "phone_brand", "make"),
    "model": ("car_model", "phone_model"),
    "trim": ("car_trim",),
    "year": ("car_year",),
    "storage": ("phone_storage",),
    "color": ("phone_color",),
    "employment_type": ("job_type",),
    "education": ("education_level",),
    "industry": ("field",),
    "area_m2": ("area",),
    "deal_type": ("listing_type", "rental_or_sale"),
    "furnished": ("furnishing",),
}


def node_label(node, lang="ar", country=None):
    """Localized (+ dialect for ar) label of a taxonomy node."""
    if not isinstance(node, dict) or not node:
        return ""
    labels = node.get("labels")
    labels = labels if isinstance(labels, dict) else {}
    if lang == "ar":
        label = ar_label(node, country) or labels.get("en", "")
    else:
        label = (labels.get(lang) if isinstance(lang, str) else None) \
            or labels.get("en") or labels.get("ar", "")
    return label if isinstance(label, str) else ""


def category_label(category_key, lang="ar", country=None):
    cat = get_category(resolve_category_key(category_key)) if category_key else None
    if cat:
        return node_label(cat, lang, country)
    return category_key if isinstance(category_key, str) else ""


def subcategory_label(category_key, subcategory_key, lang="ar", country=None):
    resolved = resolve_subcategory(category_key, subcategory_key)
    if resolved:
        cat = get_category(resolved[0])
        for s in (cat or {}).get("subcategories", []):
            if s["key"] == resolved[1]:
                return node_label(s, lang, country)
    return subcategory_key if isinstance(subcategory_key, str) else ""


def _spec_value_label(field, value, lang, country):
    """Display string for one stored value (stable key or legacy Arabic)."""
    if isinstance(value, bool):
        return node_label({"labels": OPTION_LABELS["yes" if value else "no"]},
                          lang, country)
    if isinstance(value, (int, float)):
        # Huge JSON ints overflow float(); inf/nan must never render
        # as spec text on a public listing page.
        if isinstance(value, float) and value != value or value in (float("inf"), float("-inf")):
            return ""
        if abs(value) > 10 ** 15:
            return ""
        return str(int(value)) if float(value).is_integer() else str(value)
    if not isinstance(value, str):
        return ""  # nested dict/list is not a displayable spec value
    text = value.strip()
    if not text:
        return ""
    # Option/catalog node match by stable key or legacy Arabic label.
    nodes = list(field.get("options") or []) if field else []
    if field and field.get("catalog") in CATALOGS:
        nodes += _catalog_entries(field["catalog"])
    for node in nodes:
        if node["key"] == text or (node.get("labels") or {}).get("ar") == text:
            return node_label(node, lang, country) or text
    if field:
        target = LEGACY_VALUE_ALIASES.get(field["key"], {}).get(text)
        if isinstance(target, bool):
            return _spec_value_label(field, target, lang, country)
        if target is not None:
            for node in nodes:
                if node["key"] == target:
                    return node_label(node, lang, country) or str(target)
            if target in OPTION_LABELS:
                return node_label({"labels": OPTION_LABELS[target]}, lang, country)
            # Catalog name (e.g. تويوتا -> Toyota): Arabic pages keep the
            # seller's Arabic, other languages get the catalog name.
            return text if lang == "ar" else str(target)
        if text in OPTION_LABELS:
            return node_label({"labels": OPTION_LABELS[text]}, lang, country)
    return text


def listing_spec_rows(listing, lang="ar", country=None):
    """[{key, label, value}] display specs for a listing, taxonomy order.

    `country` defaults to the listing's own country so dialect labels
    match the market the listing belongs to. `*_other` free text merges
    into its parent row. Empty/False values are omitted (prior detail
    page behaviour); unknown legacy keys follow, humanized.
    """
    if not isinstance(listing, dict):
        return []
    if lang not in LANGS:
        lang = "ar"
    country = country or listing.get("country_code")
    if not isinstance(country, str):
        country = None
    cf = listing.get("custom_fields") or {}
    if not isinstance(cf, dict) or not cf:
        return []
    cat = get_category(resolve_category_key(listing.get("category"))) \
        if listing.get("category") else None
    subcategory = listing.get("subcategory")
    rows, seen = [], set()

    def emit(key, label, raw, field=None):
        if raw is None or raw is False or raw == "" or raw == []:
            return
        values = raw if isinstance(raw, list) else [raw]
        parts = [_spec_value_label(field, v, lang, country) for v in values]
        other = cf.get(f"{key}_other")
        if not isinstance(other, (str, int, float)) or isinstance(other, bool):
            other = None
        if other and str(other).strip() and str(other).strip() not in parts:
            # "other" escape hatch: the free text is the real value.
            parts = [p for p in parts if p not in ("آخر", "Other")]
            if str(other).strip() not in parts:
                parts.append(str(other).strip())
        parts = [p for p in parts if p]
        if parts:
            # group/prominence/order ride along (additive) so detail
            # templates can section rows without re-deriving taxonomy
            # metadata; unknown legacy keys land in "other", last.
            rows.append({
                "key": key, "label": label,
                "value": ("، " if lang == "ar" else ", ").join(parts),
                "group": (field or {}).get("group", "other"),
                "prominence": (field or {}).get("prominence", "secondary"),
                "order": (field or {}).get("order", 999),
            })

    if cat:
        known_subs = {sub["key"] for sub in cat.get("subcategories") or []}

        def applicable(field):
            # Stale cross-variant values (engine_cc stored on a sedan,
            # vacancies on a seeker post) are not facts about THIS
            # listing. Unknown/legacy subcategory keeps the union so
            # stored values stay visible; a missing controlling value
            # never hides a field.
            subs = field.get("subcategories") or []
            if subs and subcategory in known_subs \
                    and subcategory not in subs:
                return False
            vw = field.get("visible_when") or {}
            if vw.get("subcategory_in") and subcategory in known_subs \
                    and subcategory not in vw["subcategory_in"]:
                return False
            if vw.get("subcategory_not_in") and subcategory in known_subs \
                    and subcategory in vw["subcategory_not_in"]:
                return False
            if vw.get("field") and vw.get("in") is not None:
                controlling = cf.get(vw["field"])
                if controlling not in (None, "", False) and str(
                        controlling) not in {str(w) for w in vw["in"]}:
                    return False
            return True

        # Applicable variant first, then the rest, taxonomy order kept.
        fields = sorted(
            cat["fields"],
            key=lambda f: 0 if applicable(f) else 1)
        applicable_keys = {f["key"] for f in fields if applicable(f)}
        for field in fields:
            key = field["key"]
            if key in SPEC_SKIP_KEYS:
                # Even a (future) taxonomy field named like a contact /
                # system key never renders as a spec row.
                seen.add(key)
                continue
            if key in seen:
                continue
            if not applicable(field):
                if key not in applicable_keys:
                    # Hide the stale value entirely (no humanized
                    # duplicate from the unknown-key pass either).
                    seen.add(key)
                    seen.update(SPEC_LEGACY_KEY_FALLBACKS.get(key, ()))
                continue
            seen.add(key)
            seen.update(SPEC_LEGACY_KEY_FALLBACKS.get(key, ()))
            raw = cf.get(key)
            if raw in (None, "", False, []):
                for legacy in SPEC_LEGACY_KEY_FALLBACKS.get(key, ()):
                    if cf.get(legacy) not in (None, "", False, []):
                        raw = cf.get(legacy)
                        break
            emit(key, node_label(field, lang, country), raw, field)
    for key in sorted(cf):
        if key in seen or key in SPEC_SKIP_KEYS or key.endswith("_other"):
            continue
        seen.add(key)
        emit(key, key.replace("_", " ").strip().title(), cf.get(key))
    return rows


# ---------------------------------------------------------------------------
# Card facts (Phase 4 slice 4D-3): one short comparison line per card,
# curated per category (year·km·gear for cars, rooms·area for realestate,
# storage·condition for phones, employment·experience for jobs, ...).
# Server-computed so option/dialect labels resolve exactly like the spec
# table; clients only join the strings. Keys double as the closed set the
# slim list projection is allowed to fetch from custom_fields.
# ---------------------------------------------------------------------------
CARD_FACT_KEYS = {
    "cars": ("year", "kilometers", "transmission", "fuel_type"),
    "realestate": ("rooms", "bathrooms", "area_m2", "furnished"),
    "phones": ("storage", "ram", "condition", "battery_health"),
    "electronics": ("condition", "storage", "screen_size", "warranty"),
    "jobs": ("employment_type", "experience", "workplace_type"),
    "services": ("experience", "service_area", "schedule_type"),
    "furniture": ("condition", "material", "size", "delivery_available"),
    "livestock": ("breed", "age_months", "gender", "quantity"),
    "personal": ("brand", "size", "condition"),
    "beauty_health": ("brand", "condition", "volume_ml"),
    "kids": ("age_range", "brand", "condition"),
    "games": ("platform", "condition", "storage"),
    "sports": ("sport_type", "size", "condition"),
    "garden": ("plant_type", "item_kind", "size", "condition"),
    "books": ("author", "condition", "level"),
    "food": ("weight", "min_order", "delivery_available"),
    "business": ("years_operating", "monthly_rent"),
    "equipment": ("year", "hours_used", "condition"),
    "tickets_events": ("event_date", "quantity", "seat_class"),
    "auctions": ("condition", "shipping_option"),
    "all": ("condition", "item_type"),
}
# Union fetched by the slim projection (closed, small), including
# legacy fallback keys so old listings' cards resolve like detail.
CARD_FACT_FIELD_KEYS = tuple(sorted(
    {key for keys in CARD_FACT_KEYS.values() for key in keys}
    | {legacy for keys in CARD_FACT_KEYS.values() for key in keys
       for legacy in SPEC_LEGACY_KEY_FALLBACKS.get(key, ())}))


def _card_fact_text(key, raw, field, lang, country):
    """Short card string for one fact value, or "" to skip it."""
    if raw is None or raw is False or raw == "" or raw == []:
        return ""
    ar = lang == "ar"
    # Booleans only earn card space when true (delivery available, ...);
    # the field label itself is the fact («التوصيل متاح»).
    if isinstance(raw, bool):
        return node_label(field, lang, country) if field else ""
    num = None
    if isinstance(raw, (int, float)):
        num = float(raw)
    elif isinstance(raw, str):
        try:
            num = float(raw.replace(",", "").strip())
        except ValueError:
            num = None
    if num is not None:
        n = int(num) if num.is_integer() else num
        if key == "kilometers":
            if num >= 1000:
                k = round(num / 1000)
                return f"{k} ألف كم" if ar else f"{k}k km"
            return f"{n} كم" if ar else f"{n} km"
        if key == "area_m2":
            return f"{n} م²" if ar else f"{n} m²"
        if key == "rooms":
            return (f"{n} غرفة" if n == 1 else f"{n} غرف") if ar \
                else (f"{n} room" if n == 1 else f"{n} rooms")
        if key == "bathrooms":
            return f"{n} حمام" if ar else f"{n} baths"
        if key == "battery_health":
            return f"بطارية {n}%" if ar else f"Battery {n}%"
        if key == "age_months":
            if num >= 12:
                y = round(num / 12)
                return f"{y} سنة" if ar else f"{y} yr"
            return f"{n} شهور" if ar else f"{n} mo"
        if key == "hours_used":
            return f"{n:,} ساعة" if ar else f"{n:,} hrs"
        if key == "volume_ml":
            return f"{n} مل" if ar else f"{n} ml"
        if key == "screen_size":
            return f"{n} بوصة" if ar else f"{n} in"
        if key == "quantity":
            return f"العدد {n}" if ar else f"Qty {n}"
        if key == "years_operating":
            return f"{n} سنوات تشغيل" if ar else f"{n} yrs operating"
        if key == "monthly_rent":
            return f"إيجار {n:,}" if ar else f"Rent {n:,}"
        if key == "year":
            return str(int(num))
    text = _spec_value_label(field, raw, lang, country)
    if key == "event_date":
        text = text[:10]
    # Card space is precious: drop paragraph-length free text.
    return text if 0 < len(text) <= 28 else ""


def card_facts(listing, lang="ar", country=None, limit=4):
    """[str] short type facts for a listing card (Phase 4 slice 4D-3).

    Dialect follows the listing's own country, language the viewer's.
    Legacy Arabic stored values resolve through the same alias path as
    the spec table. Unknown categories fall back to condition/item_type.
    """
    if not isinstance(listing, dict):
        return []
    if isinstance(limit, bool) or not isinstance(limit, int):
        limit = 4
    if limit <= 0:
        return []
    limit = min(limit, 50)
    if lang not in LANGS:
        lang = "ar"
    country = country or listing.get("country_code")
    if not isinstance(country, str):
        country = None
    cf = listing.get("custom_fields") or {}
    if not isinstance(cf, dict) or not cf:
        return []
    cat_key = resolve_category_key(listing.get("category")) \
        if listing.get("category") else "all"
    keys = CARD_FACT_KEYS.get(cat_key) or CARD_FACT_KEYS["all"]
    cat = get_category(cat_key) if cat_key else None
    fields = {}
    for field in (cat or {}).get("fields") or []:
        fields.setdefault(field["key"], field)
    facts = []
    for key in keys:
        raw = cf.get(key)
        if raw in (None, "", False, []):
            # Legacy stored key (car_year, area, ...) — same fallback
            # the spec table uses, so cards and detail agree.
            for legacy in SPEC_LEGACY_KEY_FALLBACKS.get(key, ()):
                if cf.get(legacy) not in (None, "", False, []):
                    raw = cf.get(legacy)
                    break
        if raw in (None, "", False, []):
            continue
        text = _card_fact_text(key, raw, fields.get(key),
                               lang, country)
        if text and text not in facts:
            facts.append(text)
        if len(facts) >= limit:
            break
    return facts


# ---------------------------------------------------------------------------
# Listing detail templates (per-type quick facts + grouped spec sections).
#
# Canonical selection/grouping for the detail page order
# gallery -> title/price -> quick facts -> description -> grouped specs ->
# location -> seller -> similar -> comments. Web/mobile mirror these
# constants (frontend/src/lib/listingDetailFacts.js,
# mobile/src/listingDetailFacts.js); this module is the source the SEO
# bot HTML / JSON-LD path and the parity tests check against.
#
# Honest-empty contract: a fact/row exists only when the seller stored a
# value (empty/False already dropped by listing_spec_rows); missing
# fields and empty groups are hidden, never placeholder-filled.
# ---------------------------------------------------------------------------
DETAIL_QUICK_FACT_LIMIT = 8
# Richer than the 4-fact card line: the scan strip under the price.
# Curated order per type; subcategory variants (motorcycle engine_cc,
# land_use, plate_number, ...) enter through the primary fill below.
DETAIL_QUICK_FACT_KEYS = {
    "cars": ("year", "kilometers", "transmission", "fuel_type",
             "body_type", "condition", "color", "drive_type"),
    "realestate": ("deal_type", "rooms", "bathrooms", "area_m2",
                   "floor", "furnished", "parking", "age_years"),
    "jobs": ("employment_type", "workplace_type", "experience",
             "education", "vacancies", "application_deadline",
             "work_schedule", "urgent_hiring"),
    "phones": ("storage", "ram", "condition", "battery_health",
               "warranty", "network", "sim_type", "color"),
    "electronics": ("storage", "condition", "warranty", "screen_size",
                    "cpu", "ram", "brand", "model"),
}
# Never quick facts: title duplicates (brand/model/job_title/...),
# badge duplicates (post_type), price-area duplicates (salary_* is the
# job price line), and system keys. deal_type is curated for
# realestate above (rent vs sale is the first scan fact) but skipped
# as generic fill for other types where a badge already carries it.
DETAIL_QUICK_FACT_SKIP = {
    "post_type", "price_mode", "salary_min", "salary_max",
    "salary_period", "salary_currency", "salary_mode",
    "expected_salary_min", "expected_salary_max",
    "brand", "model", "trim", "job_title", "company_name",
    "title", "event_name", "game_title",
}
DETAIL_SPEC_GROUP_ORDER = ("identity", "specs", "condition", "commerce",
                           "logistics", "compliance", "other")
_PROMINENCE_RANK = {"primary": 0, "secondary": 1, "advanced": 2}

# Group section titles: generic + per-type overrides for the four deep
# templates. Arabic title is the i18n key clients pass through tr()/t();
# the other five languages mirror frontend/src/auto_translations.json.
_DETAIL_GROUP_TITLES = {
    "identity": _l(("بيانات أساسية", "Basics", "بنیادی معلومات",
                    "मूल जानकारी", "মৌলিক তথ্য", "Informations de base")),
    "specs": _l(("المواصفات", "Specifications", "تفصیلات", "विनिर्देश",
                 "বৈশিষ্ট্যসমূহ", "Spécifications")),
    "condition": _l(("الحالة والضمان", "Condition & warranty",
                     "حالت اور وارنٹی", "स्थिति और वारंटी",
                     "অবস্থা ও ওয়ারেন্টি", "État et garantie")),
    "commerce": _l(("البيع والدفع", "Sale & payment",
                    "فروخت اور ادائیگی", "बिक्री और भुगतान",
                    "বিক্রয় ও পেমেন্ট", "Vente et paiement")),
    "logistics": _l(("التسليم والتوفر", "Delivery & availability",
                     "ترسیل اور دستیابی", "डिलीवरी और उपलब्धता",
                     "ডেলিভারি ও প্রাপ্যতা", "Livraison et disponibilité")),
    "compliance": _l(("المستندات والتراخيص", "Documents & permits",
                      "دستاویزات اور اجازت نامے", "दस्तावेज़ और परमिट",
                      "নথি ও অনুমতি", "Documents et permis")),
    "other": _l(("معلومات إضافية", "Additional information",
                 "اضافی معلومات", "अतिरिक्त जानकारी",
                 "অতিরিক্ত তথ্য", "Informations supplémentaires")),
}
_DETAIL_GROUP_TITLES_BY_CATEGORY = {
    "cars": {
        "identity": _l(("بيانات المركبة", "Vehicle details",
                        "گاڑی کی تفصیلات", "वाहन विवरण",
                        "যানবাহনের তথ্য", "Détails du véhicule")),
        "specs": _l(("المواصفات الفنية", "Technical specifications",
                     "تکنیکی تفصیلات", "तकनीकी विनिर्देश",
                     "প্রযুক্তিগত বৈশিষ্ট্য",
                     "Caractéristiques techniques")),
        "condition": _l(("الحالة والفحص", "Condition & inspection",
                         "حالت اور معائنہ", "स्थिति और निरीक्षण",
                         "অবস্থা ও পরিদর্শন", "État et inspection")),
    },
    "realestate": {
        "identity": _l(("بيانات العقار", "Property details",
                        "جائیداد کی تفصیلات", "संपत्ति विवरण",
                        "সম্পত্তির তথ্য", "Détails du bien")),
        "specs": _l(("مواصفات العقار", "Property specifications",
                     "جائیداد کی خصوصیات", "संपत्ति विनिर्देश",
                     "সম্পত্তির বৈশিষ্ট্য", "Caractéristiques du bien")),
        "condition": _l(("حالة العقار والتشطيب",
                         "Property condition & finishing",
                         "جائیداد کی حالت اور تکمیل",
                         "संपत्ति की स्थिति और फिनिशिंग",
                         "সম্পত্তির অবস্থা ও ফিনিশিং",
                         "État et finitions du bien")),
        "logistics": _l(("المبنى والمرافق", "Building & facilities",
                         "عمارت اور سہولتیں", "भवन और सुविधाएँ",
                         "ভবন ও সুবিধা", "Bâtiment et équipements")),
    },
    "jobs": {
        "identity": _l(("بيانات الوظيفة", "Job details",
                        "ملازمت کی تفصیلات", "नौकरी विवरण",
                        "চাকরির তথ্য", "Détails du poste")),
        "specs": _l(("المتطلبات", "Requirements", "تقاضے",
                     "आवश्यकताएँ", "প্রয়োজনীয়তা", "Exigences")),
        "commerce": _l(("الراتب والمزايا", "Salary & benefits",
                        "تنخواہ اور مراعات", "वेतन और लाभ",
                        "বেতন ও সুবিধা", "Salaire et avantages")),
        "logistics": _l(("مكان ومواعيد العمل", "Workplace & schedule",
                         "کام کی جگہ اور اوقات",
                         "कार्यस्थल और समय-सारणी",
                         "কর্মস্থল ও সময়সূচি",
                         "Lieu et horaires de travail")),
    },
    "phones": {
        "identity": _l(("بيانات الجهاز", "Device details",
                        "آلے کی تفصیلات", "डिवाइस विवरण",
                        "ডিভাইসের তথ্য", "Détails de l'appareil")),
        "specs": _l(("المواصفات الفنية", "Technical specifications",
                     "تکنیکی تفصیلات", "तकनीकी विनिर्देश",
                     "প্রযুক্তিগত বৈশিষ্ট্য",
                     "Caractéristiques techniques")),
    },
}
# Arabic dialect variants of section titles, keyed
# (category, group) -> {country: title}; same idea as
# AR_COUNTRY_OVERRIDES for field labels.
_DETAIL_GROUP_TITLE_DIALECT = {
    ("cars", "identity"): {"EG": "بيانات العربية"},
    ("cars", "condition"): {"EG": "الحالة والكشف"},
    ("phones", "identity"): {"EG": "بيانات الموبايل",
                             "SA": "بيانات الجوال"},
    ("realestate", "logistics"): {"EG": "العمارة والمرافق"},
    ("jobs", "commerce"): {"EG": "المرتب والمزايا"},
}


def detail_group_title(category_key, group, lang="ar", country=None):
    """Localized (dialect for ar) spec-section title."""
    titles = _DETAIL_GROUP_TITLES_BY_CATEGORY.get(category_key, {})
    labels = titles.get(group) or _DETAIL_GROUP_TITLES.get(group) \
        or _DETAIL_GROUP_TITLES["other"]
    if lang == "ar" and country:
        dialect = _DETAIL_GROUP_TITLE_DIALECT.get(
            (category_key, group), {}).get(str(country).upper())
        if dialect:
            return dialect
    return labels.get(lang) or labels.get("en") or labels.get("ar", "")


def _quick_fact_rows(category_key, rows, limit):
    by_key = {}
    for row in rows:
        by_key.setdefault(row["key"], row)
    facts, seen = [], set()
    for key in DETAIL_QUICK_FACT_KEYS.get(category_key, ()):
        row = by_key.get(key)
        if row and key not in seen:
            facts.append(row)
            seen.add(key)
        if len(facts) >= limit:
            return facts
    # Primary fill: taxonomy-primary rows not already shown, in
    # taxonomy order — this is how subcategory variants (engine_cc,
    # land_use, number_pattern, ...) reach the strip.
    primary = sorted(
        (r for r in rows if r.get("prominence") == "primary"
         and r["key"] not in seen
         and r["key"] not in DETAIL_QUICK_FACT_SKIP),
        key=lambda r: r.get("order", 999))
    for row in primary:
        if len(facts) >= limit:
            break
        facts.append(row)
        seen.add(row["key"])
    return facts


def listing_detail_sections(listing, lang="ar", country=None,
                            quick_limit=DETAIL_QUICK_FACT_LIMIT):
    """{quick_facts, groups} detail template data for one listing.

    quick_facts: curated per-type rows (primary fill), capped.
    groups: [{key, title, rows}] in DETAIL_SPEC_GROUP_ORDER, rows
    primary-first then taxonomy order; empty groups omitted. Values
    and labels resolve exactly like listing_spec_rows (dialect follows
    the listing's country, language the viewer's).
    """
    if not isinstance(listing, dict):
        return {"quick_facts": [], "groups": []}
    if lang not in LANGS:
        lang = "ar"
    country = country or listing.get("country_code")
    if not isinstance(country, str):
        country = None
    category_key = resolve_category_key(listing.get("category")) \
        if listing.get("category") else None
    rows = listing_spec_rows(listing, lang, country)
    grouped = {}
    for row in rows:
        group = row.get("group") or "other"
        if group not in DETAIL_SPEC_GROUP_ORDER:
            group = "other"
        grouped.setdefault(group, []).append(row)
    groups = []
    for group in DETAIL_SPEC_GROUP_ORDER:
        members = grouped.get(group)
        if not members:
            continue
        members = sorted(
            members,
            key=lambda r: (_PROMINENCE_RANK.get(r.get("prominence"), 1),
                           r.get("order", 999)))
        groups.append({
            "key": group,
            "title": detail_group_title(category_key, group, lang, country),
            "rows": members,
        })
    return {
        "quick_facts": _quick_fact_rows(category_key, rows, quick_limit),
        "groups": groups,
    }
