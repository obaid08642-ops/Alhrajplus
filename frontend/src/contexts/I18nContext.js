import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import api from "@/lib/api";
import { dialectize } from "@/i18n/dialect";

// Only a plain ISO alpha-2 code may reach dialectize(); a poisoned or
// legacy hp_country value (bidi/control characters, objects from a storage
// shim, unbounded strings) must not steer or crash Arabic rendering.
const _dialectCountry = () => {
    try {
        const raw = localStorage.getItem("hp_country");
        if (typeof raw !== "string") return "";
        const code = raw.trim().toUpperCase();
        return /^[A-Z]{2}$/.test(code) ? code : "";
    } catch { return ""; }
};

const _SUPPORTED_LANGS = new Set(["ar", "en", "ur", "hi", "bn", "fr"]);
const _AVAILABLE = Object.freeze(["auto", "ar", "en", "ur", "hi", "bn", "fr"]);
// Bidi overrides/isolates, directional marks and C0/C1 controls can spoof
// rendered UI text (prices, names, safety notices); they never belong in a
// translation or a picked label. ZWJ/ZWNJ are kept: Urdu/Hindi/Bengali
// shaping needs them.
const _BIDI_CONTROL = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/g;
function _cleanText(value) {
    return typeof value === "string" ? value.replace(_BIDI_CONTROL, "") : value;
}
// Normalize any language-ish input ("EN-us", " en ", "ur_PK") to a supported
// base code, or "" when unsupported/poisoned. Non-strings never coerce:
// an object with a throwing toString must not crash language switching.
function _normalizeLang(value) {
    if (typeof value !== "string" || value.length > 35) return "";
    const cleaned = value.trim().toLowerCase().replace(/_/g, "-");
    if (!/^[a-z]{2,3}(?:-[a-z0-9]{1,8})*$/.test(cleaned)) return "";
    const base = cleaned.split("-")[0];
    return _SUPPORTED_LANGS.has(base) ? base : "";
}
function _safeDialect(text) {
    try {
        const out = dialectize(text, _dialectCountry());
        return typeof out === "string" && out ? out : text;
    } catch { return text; }
}

// Phase 9 slice B: per-language translation chunks. The canonical table
// (frontend/src/auto_translations.json) is split by
// tools/split_translations.py into src/i18n/auto_<lang>.json; each chunk is
// a separate webpack chunk fetched only when that language is active.
// Arabic (the default) needs no chunk at all: tr() returns the source text.
// Until a chunk lands, tr()/t() fall back to the Arabic source — the same
// fallback as a missing key — and the provider re-renders on load.
const AUTO_LOADERS = {
    en: () => import("@/i18n/auto_en.json"),
    ur: () => import("@/i18n/auto_ur.json"),
    hi: () => import("@/i18n/auto_hi.json"),
    bn: () => import("@/i18n/auto_bn.json"),
    fr: () => import("@/i18n/auto_fr.json"),
};
const _autoTables = Object.create(null); // lang -> {arabicSource: translation}
const _autoLoading = Object.create(null); // lang -> Promise
const _autoListeners = new Set();

// A translation chunk is data, not trusted code shape: copy it into a
// null-prototype table of bounded string->string entries. Getter bombs are
// skipped per entry, "__proto__"/"constructor" keys never land, bidi/control
// characters are stripped, and a non-object payload (stale HTML served as a
// chunk, a string/array) is a load failure the caller may retry instead of
// a poisoned table pinned until reload.
function _sanitizeAutoTable(raw) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
    let keys;
    try { keys = Object.keys(raw); } catch { return null; }
    const out = Object.create(null);
    for (const key of keys.slice(0, 60000)) {
        if (!key || key.length > 10000) continue;
        if (key === "__proto__" || key === "constructor" || key === "prototype") continue;
        let value;
        try { value = raw[key]; } catch { continue; }
        if (typeof value !== "string" || !value.trim() || value.length > 10000) continue;
        out[key] = _cleanText(value);
    }
    return out;
}

export function loadAutoTranslations(langInput) {
    // Normalized + allowlisted, never coerced: a corrupt stored language
    // such as "__proto__"/"toString"/"constructor" (or an object with a
    // throwing toString) must not resolve through Object.prototype or throw
    // at module init and blank the app. "EN-us" loads the English chunk.
    const lang = _normalizeLang(langInput);
    if (!lang || lang === "ar") return Promise.resolve(null);
    if (_autoTables[lang]) return Promise.resolve(_autoTables[lang]);
    if (!_autoLoading[lang]) {
        _autoLoading[lang] = Promise.resolve()
            .then(() => AUTO_LOADERS[lang]())
            .then((mod) => {
                let table = null;
                try { table = _sanitizeAutoTable(mod && (mod.default || mod)); } catch { table = null; }
                if (!table) {
                    delete _autoLoading[lang];
                    return null;
                }
                _autoTables[lang] = table;
                _autoListeners.forEach((fn) => { try { fn(lang); } catch (_) {} });
                return table;
            })
            .catch(() => {
                // Chunk fetch failed (offline, or stale HTML after a deploy
                // pointing at a gone chunk): Arabic fallback stays for now,
                // but forget the attempt so the next language switch /
                // provider effect retries instead of pinning Arabic until
                // a full page reload.
                delete _autoLoading[lang];
                return null;
            });
    }
    return _autoLoading[lang];
}

// D1: persist the UI language on the profile so server-side notifications
// localize. Fire-and-forget: anonymous picks 401 and are swallowed; the
// choice is re-synced on login/register (AuthContext).
const _syncInFlight = new Set();
export function syncProfileLanguage(language) {
    const lang = _normalizeLang(language);
    if (!lang || _syncInFlight.has(lang)) return;
    _syncInFlight.add(lang);
    const done = () => _syncInFlight.delete(lang);
    let result;
    try {
        result = api.put("/users/me", { language: lang });
    } catch (_) { done(); return; }
    try {
        if (result && typeof result.then === "function") result.then(done, done);
        else done();
    } catch (_) { done(); }
}

const I18nCtx = createContext(null);
// Status/UI emoji cleanup (deferred item 3): Arabic source strings double as
// i18n keys, and many keys/values embed a status emoji (check-mark /
// warning-sign prefixed sentences). Renaming those keys would churn the canonical table, all
// five language chunks and the mobile table, and any missed call site would
// silently fall back to Arabic. Safest route: keep every key byte-identical
// (lookup happens on the original string) and strip pictographs from the
// *rendered* result only. Standalone UI glyphs are lucide icons at the call
// site; country flags and chat reaction/protocol emoji never pass through
// tr()/t(), so they are unaffected.
const STATUS_EMOJI = /[\u{1F000}-\u{1FAFF}\u25A0-\u27BF\u2B00-\u2BFF\u2300-\u23FF\u203C\u2049\u2122\u2139\u2194-\u21AA\u2934\u2935\u3030\u303D\u3297\u3299\uFE0F\u20E3]/gu;
const STATUS_EMOJI_LEAD = new RegExp(`^(\\s*)(?:${STATUS_EMOJI.source})+\\s?`, "u");
const STATUS_EMOJI_TAIL = new RegExp(`\\s?(?:${STATUS_EMOJI.source})+(\\s*)$`, "u");
export function stripStatusEmoji(text) {
    if (typeof text !== "string" || !text) return text;
    const cleaned = _cleanText(text);
    // Unbounded strings skip the pictograph/whitespace passes (linear but
    // pointless on a pasted blob); bidi/control stripping above still runs.
    if (cleaned.length > 20000) return cleaned;
    return cleaned
        .replace(STATUS_EMOJI_LEAD, "$1")
        .replace(STATUS_EMOJI_TAIL, "$1")
        .replace(STATUS_EMOJI, "")
        .replace(/[ \t]{2,}/g, " ")
        .replace(/ ([،,.!؟?؛;:])/g, "$1");
}


const TRANSLATIONS = {
    ar: {
        site_name: "شاري", tagline: "بيع و اشتري أي شيء",
        nav_home: "الرئيسية", nav_search: "بحث", nav_post: "إعلان", nav_messages: "الرسائل", nav_profile: "حسابي",
        cta_post: "أنشر إعلانك", cta_explore: "تصفّح الأقسام",
        sec_categories: "الأقسام", sec_categories_sub: "اختر الفئة قبل النشر",
        sec_nearby: "قريب منك", sec_nearby_sub: "إعلانات في مدينتك ومدن قريبة",
        sec_stories: "قصص حية",
        login: "تسجيل الدخول", register: "إنشاء حساب", logout: "خروج",
        email: "البريد الإلكتروني", password: "كلمة المرور", forgot_password: "نسيت كلمة المرور؟", reset_password: "إعادة تعيين",
        name: "الاسم الكامل", phone: "رقم الجوال", country: "الدولة", city: "المدينة",
        already_have_account: "لديك حساب؟", no_account: "ليس لديك حساب؟",
        post_title: "نشر إعلان جديد", choose_category: "اختر الفئة أولاً",
        listing_details: "تفاصيل الإعلان", upload_media: "ارفع الصور والفيديو",
        title: "العنوان", description: "الوصف", price: "السعر",
        publish: "نشر الإعلان", cancel: "إلغاء", next: "التالي", back: "رجوع",
        all_categories: "جميع الأقسام", view_all: "عرض الكل",
        search_placeholder: "ابحث عن أي شيء... (AI)",
        call: "اتصال", whatsapp: "واتساب", message: "مراسلة", chat_inapp: "مراسلة داخل التطبيق",
        similar_listings: "منتجات مماثلة", admin_panel: "لوحة الإدارة", ad_label: "إعلان مدفوع",
        not_available: "غير متاح حالياً", verified: "موثّق", good_price: "صفقة جيدة", ai_smart: "تحليل ذكي",
        loading: "جاري التحميل...", no_results: "لا توجد نتائج",
        my_listings: "إعلاناتي", favorites: "المفضلة",
        seller_info: "معلومات البائع", joined: "انضم في",
        show_phone: "إظهار رقم الجوال للمشترين", location_on_map: "الموقع على الخريطة",
        save: "حفظ", use_my_location: "استخدام موقعي الحالي",
        disclaimer_short: "تنبيه أمان",
        disclaimer_text: "شاري وسيط فقط لربط البائع بالمشتري ولا نتلقى أي مدفوعات. يُرجى توخي الحذر، التحقق من المنتج، والمقابلة في أماكن عامة آمنة عند إتمام الصفقة.",
        forgot_email_sent: "إذا كان البريد مسجلاً، تم إرسال رابط الاستعادة",
        new_password: "كلمة المرور الجديدة",
        referral_program: "برنامج الإحالة",
        your_referral_code: "كود الإحالة الخاص بك",
        invited_count: "عدد المدعوين",
        copy_link: "نسخ الرابط",
        view_layout: "طريقة العرض", layout_grid: "شبكة", layout_wide: "عريض",
        ai_price_suggest: "اقتراح السعر بالذكاء الاصطناعي",
        camera: "الكاميرا", gallery: "المعرض",
        zoom_in: "تكبير", zoom_out: "تصغير", close: "إغلاق",
        premium_locked: "النشر والتجديد مجانيان دائماً — Coins تُكسب فقط ولا تُشترى",
        Coins: "Coins", "تستخدم Coins لترويج إعلاناتك": "تستخدم Coins لترويج إعلاناتك", "آخر حركة": "آخر حركة",
    },
    en: {
        site_name: "Shaary", tagline: "Sell & Buy Anything",
        nav_home: "Home", nav_search: "Search", nav_post: "Post", nav_messages: "Messages", nav_profile: "Profile",
        cta_post: "Post Your Ad", cta_explore: "Browse Categories",
        sec_categories: "Categories", sec_categories_sub: "Choose category before posting",
        sec_nearby: "Near You", sec_nearby_sub: "Listings in your city and nearby",
        sec_stories: "Live Stories",
        login: "Login", register: "Sign Up", logout: "Logout",
        email: "Email", password: "Password", forgot_password: "Forgot password?", reset_password: "Reset Password",
        name: "Full Name", phone: "Phone", country: "Country", city: "City",
        already_have_account: "Have an account?", no_account: "No account?",
        post_title: "Post New Listing", choose_category: "Choose category first",
        listing_details: "Listing Details", upload_media: "Upload Photos & Videos",
        title: "Title", description: "Description", price: "Price",
        publish: "Publish Listing", cancel: "Cancel", next: "Next", back: "Back",
        all_categories: "All Categories", view_all: "View All",
        search_placeholder: "Search anything... (AI)",
        call: "Call", whatsapp: "WhatsApp", message: "Message", chat_inapp: "In-App Message",
        similar_listings: "Similar Listings", admin_panel: "Admin Panel", ad_label: "Sponsored",
        not_available: "Not Available", verified: "Verified", good_price: "Good Deal", ai_smart: "AI Insight",
        loading: "Loading...", no_results: "No results",
        my_listings: "My Listings", favorites: "Favorites",
        seller_info: "Seller Info", joined: "Joined",
        show_phone: "Show phone to buyers", location_on_map: "Location on Map",
        save: "Save", use_my_location: "Use my current location",
        disclaimer_short: "Safety Notice",
        disclaimer_text: "Shaary is only a marketplace platform connecting buyers and sellers. We do NOT process payments. Please verify the product, meet in public safe places, and exercise caution when completing the deal.",
        forgot_email_sent: "If email is registered, a reset link has been sent",
        new_password: "New Password",
        referral_program: "Referral Program",
        your_referral_code: "Your Referral Code",
        invited_count: "Invited Friends",
        copy_link: "Copy Link",
        view_layout: "Layout", layout_grid: "Grid", layout_wide: "Wide",
        ai_price_suggest: "AI Price Suggestion",
        camera: "Camera", gallery: "Gallery",
        zoom_in: "Zoom In", zoom_out: "Zoom Out", close: "Close",
        premium_locked: "Posting and renewing are always free — Coins are earned only, never bought",
        Coins: "Coins", "تستخدم Coins لترويج إعلاناتك": "Use Coins to boost your listings", "آخر حركة": "Latest activity",
    },
    ur: {
        site_name: "شاری", tagline: "خریدیں اور بیچیں",
        nav_home: "ہوم", nav_search: "تلاش", nav_post: "اشتہار", nav_messages: "پیغامات", nav_profile: "پروفائل",
        cta_post: "اشتہار شائع کریں", cta_explore: "زمرے دیکھیں",
        sec_categories: "زمرے", sec_categories_sub: "زمرہ منتخب کریں",
        sec_nearby: "آپ کے قریب", sec_nearby_sub: "آپ کے شہر کے اشتہارات",
        sec_stories: "لائیو کہانیاں",
        login: "لاگ ان", register: "رجسٹر", logout: "لاگ آؤٹ",
        email: "ای میل", password: "پاس ورڈ", forgot_password: "پاس ورڈ بھول گئے؟", reset_password: "ری سیٹ کریں",
        name: "نام", phone: "فون", country: "ملک", city: "شہر",
        already_have_account: "اکاؤنٹ ہے؟", no_account: "اکاؤنٹ نہیں؟",
        post_title: "نیا اشتہار", choose_category: "زمرہ منتخب کریں",
        listing_details: "تفصیلات", upload_media: "تصاویر اپلوڈ",
        title: "عنوان", description: "تفصیل", price: "قیمت",
        publish: "شائع کریں", cancel: "منسوخ", next: "اگلا", back: "واپس",
        all_categories: "تمام", view_all: "سب",
        search_placeholder: "تلاش کریں...",
        call: "کال", whatsapp: "واٹس ایپ", message: "پیغام", chat_inapp: "ایپ میں پیغام",
        similar_listings: "ملتے جلتے اشتہارات", admin_panel: "ایڈمن پینل", ad_label: "اشتہار",
        not_available: "دستیاب نہیں", verified: "تصدیق شدہ", good_price: "اچھی قیمت", ai_smart: "AI تجزیہ",
        loading: "لوڈ ہو رہا ہے...", no_results: "کوئی نتیجہ نہیں",
        my_listings: "میرے اشتہارات", favorites: "پسندیدہ",
        seller_info: "بائع معلومات", joined: "شامل ہوا",
        show_phone: "فون نمبر دکھائیں", location_on_map: "نقشے پر مقام",
        save: "محفوظ کریں", use_my_location: "میرا موجودہ مقام",
        disclaimer_short: "حفاظتی نوٹ",
        disclaimer_text: "شاری صرف خریدار اور فروخت کنندہ کو ملاتا ہے۔ ہم رقم وصول نہیں کرتے۔ احتیاط برتیں اور عوامی محفوظ مقام پر ملاقات کریں۔",
        forgot_email_sent: "اگر ای میل رجسٹرڈ ہے تو لنک بھیج دیا گیا",
        new_password: "نیا پاس ورڈ",
        referral_program: "ریفرل پروگرام",
        your_referral_code: "آپ کا کوڈ",
        invited_count: "مدعو دوست",
        copy_link: "لنک کاپی",
        view_layout: "ترتیب", layout_grid: "گرڈ", layout_wide: "چوڑا",
        ai_price_suggest: "AI قیمت تجویز",
        camera: "کیمرا", gallery: "گیلری",
        zoom_in: "زوم ان", zoom_out: "زوم آؤٹ", close: "بند",
        premium_locked: "پوسٹ کرنا اور تجدید ہمیشہ مفت ہے — Coins صرف کمائے جاتے ہیں، خریدے نہیں جاتے",
        Coins: "سکے", "تستخدم Coins لترويج إعلاناتك": "اپنی فہرستوں کو فروغ دینے کے لیے Coins استعمال کریں", "آخر حركة": "حالیہ سرگرمی",
    },
    hi: {
        site_name: "हराज प्लस", tagline: "खरीदें और बेचें",
        nav_home: "होम", nav_search: "खोज", nav_post: "पोस्ट", nav_messages: "संदेश", nav_profile: "प्रोफ़ाइल",
        cta_post: "विज्ञापन पोस्ट करें", cta_explore: "श्रेणियाँ देखें",
        sec_categories: "श्रेणियाँ", sec_categories_sub: "पहले श्रेणी चुनें",
        sec_nearby: "आपके पास", sec_nearby_sub: "आपके शहर में",
        sec_stories: "लाइव स्टोरीज़",
        login: "लॉग इन", register: "साइन अप", logout: "लॉग आउट",
        email: "ईमेल", password: "पासवर्ड", forgot_password: "पासवर्ड भूल गए?", reset_password: "रीसेट करें",
        name: "पूरा नाम", phone: "फ़ोन", country: "देश", city: "शहर",
        already_have_account: "खाता है?", no_account: "खाता नहीं?",
        post_title: "नया विज्ञापन", choose_category: "श्रेणी चुनें",
        listing_details: "विवरण", upload_media: "फ़ोटो/वीडियो",
        title: "शीर्षक", description: "विवरण", price: "कीमत",
        publish: "प्रकाशित करें", cancel: "रद्द", next: "अगला", back: "वापस",
        all_categories: "सभी", view_all: "सब देखें",
        search_placeholder: "कुछ भी खोजें...",
        call: "कॉल", whatsapp: "व्हाट्सएप", message: "संदेश", chat_inapp: "ऐप संदेश",
        similar_listings: "समान विज्ञापन", admin_panel: "एडमिन", ad_label: "विज्ञापन",
        not_available: "उपलब्ध नहीं", verified: "सत्यापित", good_price: "अच्छी कीमत", ai_smart: "AI विश्लेषण",
        loading: "लोड हो रहा है...", no_results: "कोई परिणाम नहीं",
        my_listings: "मेरे विज्ञापन", favorites: "पसंदीदा",
        seller_info: "विक्रेता जानकारी", joined: "शामिल हुए",
        show_phone: "फ़ोन दिखाएँ", location_on_map: "नक्शे पर स्थान",
        save: "सहेजें", use_my_location: "मेरा वर्तमान स्थान",
        disclaimer_short: "सुरक्षा सूचना",
        disclaimer_text: "हराज प्लस केवल खरीदार-विक्रेता प्लेटफ़ॉर्म है। हम भुगतान नहीं करते। सावधान रहें, सार्वजनिक स्थान पर मिलें।",
        forgot_email_sent: "यदि ईमेल पंजीकृत है, तो लिंक भेजा गया",
        new_password: "नया पासवर्ड",
        referral_program: "रेफ़रल प्रोग्राम", your_referral_code: "आपका कोड",
        invited_count: "आमंत्रित मित्र", copy_link: "लिंक कॉपी",
        view_layout: "लेआउट", layout_grid: "ग्रिड", layout_wide: "वाइड",
        ai_price_suggest: "AI मूल्य सुझाव",
        camera: "कैमरा", gallery: "गैलरी",
        zoom_in: "ज़ूम इन", zoom_out: "ज़ूम आउट", close: "बंद",
        premium_locked: "पोस्ट करना और रिन्यू करना हमेशा मुफ़्त है — Coins केवल कमाए जाते हैं, खरीदे नहीं जाते",
        Coins: "सिक्के", "تستخدم Coins لترويج إعلاناتك": "अपने विज्ञापनों को बढ़ावा देने के लिए Coins का उपयोग करें", "آخر حركة": "हाल की गतिविधि",
    },
    bn: {
        site_name: "শারি", tagline: "কিনুন ও বিক্রি করুন",
        nav_home: "হোম", nav_search: "অনুসন্ধান", nav_post: "পোস্ট", nav_messages: "বার্তা", nav_profile: "প্রোফাইল",
        cta_post: "বিজ্ঞাপন পোস্ট করুন", cta_explore: "বিভাগ দেখুন",
        sec_categories: "বিভাগ", sec_categories_sub: "প্রথমে বিভাগ নির্বাচন করুন",
        sec_nearby: "আপনার কাছে", sec_nearby_sub: "আপনার শহরে",
        sec_stories: "লাইভ স্টোরি",
        login: "লগ ইন", register: "নিবন্ধন", logout: "লগ আউট",
        email: "ইমেইল", password: "পাসওয়ার্ড", forgot_password: "পাসওয়ার্ড ভুলে গেছেন?", reset_password: "রিসেট",
        name: "পূর্ণ নাম", phone: "ফোন", country: "দেশ", city: "শহর",
        already_have_account: "অ্যাকাউন্ট আছে?", no_account: "অ্যাকাউন্ট নেই?",
        post_title: "নতুন বিজ্ঞাপন", choose_category: "বিভাগ নির্বাচন",
        listing_details: "বিস্তারিত", upload_media: "ছবি/ভিডিও",
        title: "শিরোনাম", description: "বিবরণ", price: "মূল্য",
        publish: "প্রকাশ করুন", cancel: "বাতিল", next: "পরবর্তী", back: "পিছনে",
        all_categories: "সব", view_all: "সব দেখুন",
        search_placeholder: "যেকোনো কিছু খুঁজুন...",
        call: "কল", whatsapp: "হোয়াটসঅ্যাপ", message: "বার্তা", chat_inapp: "অ্যাপ বার্তা",
        similar_listings: "অনুরূপ বিজ্ঞাপন", admin_panel: "অ্যাডমিন", ad_label: "বিজ্ঞাপন",
        not_available: "অনুপলব্ধ", verified: "যাচাইকৃত", good_price: "ভাল মূল্য", ai_smart: "AI বিশ্লেষণ",
        loading: "লোড হচ্ছে...", no_results: "কোন ফলাফল নেই",
        my_listings: "আমার বিজ্ঞাপন", favorites: "পছন্দের",
        seller_info: "বিক্রেতা তথ্য", joined: "যোগ দিয়েছেন",
        show_phone: "ফোন দেখান", location_on_map: "মানচিত্রে অবস্থান",
        save: "সংরক্ষণ", use_my_location: "আমার বর্তমান অবস্থান",
        disclaimer_short: "নিরাপত্তা নোটিশ",
        disclaimer_text: "শারি শুধুমাত্র ক্রেতা-বিক্রেতা প্ল্যাটফর্ম। আমরা পেমেন্ট গ্রহণ করি না। সতর্ক থাকুন, পাবলিক স্থানে দেখা করুন।",
        forgot_email_sent: "ইমেইল নিবন্ধিত থাকলে লিঙ্ক পাঠানো হয়েছে",
        new_password: "নতুন পাসওয়ার্ড",
        referral_program: "রেফারেল প্রোগ্রাম", your_referral_code: "আপনার কোড",
        invited_count: "আমন্ত্রিত বন্ধু", copy_link: "লিঙ্ক কপি",
        view_layout: "লেআউট", layout_grid: "গ্রিড", layout_wide: "প্রশস্ত",
        ai_price_suggest: "AI মূল্য পরামর্শ",
        camera: "ক্যামেরা", gallery: "গ্যালারি",
        zoom_in: "জুম ইন", zoom_out: "জুম আউট", close: "বন্ধ",
        premium_locked: "পোস্ট ও রিনিউ সবসময় ফ্রি — Coins শুধু অর্জন করা যায়, কেনা যায় না",
        Coins: "কয়েন", "تستخدم Coins لترويج إعلاناتك": "আপনার বিজ্ঞাপন প্রচার করতে Coins ব্যবহার করুন", "آخر حركة": "সাম্প্রতিক কার্যকলাপ",
    },
    fr: {
        site_name: "Shaary", tagline: "Acheter et Vendre",
        nav_home: "Accueil", nav_search: "Rechercher", nav_post: "Publier", nav_messages: "Messages", nav_profile: "Profil",
        cta_post: "Publier une annonce", cta_explore: "Catégories",
        sec_categories: "Catégories", sec_categories_sub: "Choisissez d'abord",
        sec_nearby: "Près de vous", sec_nearby_sub: "Annonces à proximité",
        sec_stories: "Stories",
        login: "Connexion", register: "S'inscrire", logout: "Déconnexion",
        email: "Email", password: "Mot de passe", forgot_password: "Mot de passe oublié?", reset_password: "Réinitialiser",
        name: "Nom complet", phone: "Téléphone", country: "Pays", city: "Ville",
        already_have_account: "Déjà un compte?", no_account: "Pas de compte?",
        post_title: "Nouvelle annonce", choose_category: "Choisir d'abord",
        listing_details: "Détails", upload_media: "Photos & Vidéos",
        title: "Titre", description: "Description", price: "Prix",
        publish: "Publier", cancel: "Annuler", next: "Suivant", back: "Retour",
        all_categories: "Toutes", view_all: "Tout voir",
        search_placeholder: "Rechercher...",
        call: "Appeler", whatsapp: "WhatsApp", message: "Message", chat_inapp: "Message app",
        similar_listings: "Annonces similaires", admin_panel: "Admin", ad_label: "Sponsorisé",
        not_available: "Non disponible", verified: "Vérifié", good_price: "Bonne affaire", ai_smart: "AI",
        loading: "Chargement...", no_results: "Aucun résultat",
        my_listings: "Mes annonces", favorites: "Favoris",
        seller_info: "Vendeur", joined: "Inscrit",
        show_phone: "Afficher téléphone", location_on_map: "Sur la carte",
        save: "Enregistrer", use_my_location: "Ma position actuelle",
        disclaimer_short: "Avis de sécurité",
        disclaimer_text: "Shaary est seulement une plateforme reliant acheteurs et vendeurs. Nous ne recevons aucun paiement. Soyez prudent, rencontrez en public.",
        forgot_email_sent: "Si l'email est enregistré, un lien a été envoyé",
        new_password: "Nouveau mot de passe",
        referral_program: "Parrainage", your_referral_code: "Votre code",
        invited_count: "Amis invités", copy_link: "Copier le lien",
        view_layout: "Disposition", layout_grid: "Grille", layout_wide: "Large",
        ai_price_suggest: "Suggestion IA prix",
        camera: "Caméra", gallery: "Galerie",
        zoom_in: "Zoom +", zoom_out: "Zoom -", close: "Fermer",
        premium_locked: "Publier et renouveler sont toujours gratuits — les Coins se gagnent, ils ne s'achètent pas",
        Coins: "Pièces", "تستخدم Coins لترويج إعلاناتك": "Utilisez les Coins pour booster vos annonces", "آخر حركة": "Dernière activité",
    },
};

const RTL_LANGS = ["ar", "ur"];

// Module-level mutable language state. Updated by I18nProvider on every render.
// Allows `tr()` to be imported and called from any component (even those that don't call useI18n()).
// React re-renders consumers when language changes, so tr() will see the latest lang.
function detectDeviceLanguage() {
    try {
        if (typeof navigator === "undefined") return "ar";
        // Bounded, string-only candidates. The old DEVICE_LANG_MAP[base]
        // truthiness lookup returned Object.prototype / the Object
        // constructor for a device reporting "__proto__"/"constructor",
        // and a throwing navigator getter crashed module init.
        const listed = navigator.languages;
        const candidates = [
            ...(Array.isArray(listed) ? listed.slice(0, 32) : []),
            navigator.language,
        ];
        for (const raw of candidates) {
            const lang = _normalizeLang(raw);
            if (lang) return lang;
        }
    } catch (_) { /* fall through to the Arabic default */ }
    return "ar";
}

// Blocked storage (privacy/iframe contexts) throws on access; language
// seeding must fall back to device detection instead of crashing boot.
function _safeGet(key) {
    try {
        const value = localStorage.getItem(key);
        return typeof value === "string" && value.length <= 128 ? value : null;
    } catch (_) { return null; }
}
function _safeSet(key, value) {
    if (typeof value !== "string") return;
    try { localStorage.setItem(key, value); } catch (_) {}
}
function _safeRemove(key) { try { localStorage.removeItem(key); } catch (_) {} }

// Mirror the language choice to cookies so the service worker's
// offline fallback page can honour it: a worker cannot read
// localStorage, but the navigation request carries cookies.
// Language code + manual flag only, nothing identifying.
function _mirrorLangCookies(lang, manual) {
    try {
        const secure = window.location.protocol === "https:" ? "; Secure" : "";
        const attrs = "; Path=/; Max-Age=31536000; SameSite=Lax" + secure;
        document.cookie = "hp_lang=" + lang + attrs;
        document.cookie = "hp_lang_manual=" + (manual ? "1" : "0") + attrs;
    } catch (_) { /* blocked cookies only cost the offline page its stored language */ }
}

const _storedLang = typeof window !== "undefined" ? _normalizeLang(_safeGet("hp_lang")) : "";
const _manualLang = typeof window !== "undefined" && _safeGet("hp_lang_manual") === "1" && !!_storedLang;
// Only a supported language may seed module state; anything else in
// localStorage (corrupt/tampered/legacy) falls back to device detection.
let _currentLang = _manualLang ? _storedLang : detectDeviceLanguage();
// Preload the active language chunk immediately (no-op for Arabic).
loadAutoTranslations(_currentLang);

export function tr(text) {
    if (text == null) return text;
    if (typeof text !== "string") return text;
    if (_currentLang === "ar") return stripStatusEmoji(_safeDialect(text));
    const trimmed = text.trim();
    if (!trimmed) return text;
    // Sanitized null-prototype tables: dynamic text like "toString" can
    // never resolve through Object.prototype into the UI. Unbounded text
    // skips the lookup entirely.
    const translated = trimmed.length <= 10000 ? _autoTables[_currentLang]?.[trimmed] : undefined;
    // Missing key / missing language / empty or emoji-only translation all
    // fall back to the Arabic source, exactly as before the split.
    if (typeof translated === "string" && translated) {
        const cleaned = stripStatusEmoji(translated);
        if (cleaned.trim()) {
            const lead = text.match(/^\s*/)[0];
            const tail = text.match(/\s*$/)[0];
            return lead + cleaned + tail;
        }
    }
    return stripStatusEmoji(text);
}

// Shared key lookup for the provider t() and the useI18n() fallback.
// Own-property checks only: t("constructor")/t("__proto__") previously
// resolved through Object.prototype and returned a function/object for
// React to crash on. Non-string keys pass through untouched (never coerced,
// so a throwing toString cannot crash rendering).
function _translateKey(lang, key) {
    if (typeof key !== "string" || !key) return key;
    const table = TRANSLATIONS[lang];
    const direct = table && Object.prototype.hasOwnProperty.call(table, key) ? table[key] : undefined;
    if (typeof direct === "string" && direct) {
        const cleaned = stripStatusEmoji(lang === "ar" ? _safeDialect(direct) : direct);
        if (cleaned.trim()) return cleaned;
    }
    const trimmed = key.trim();
    const auto = trimmed && trimmed.length <= 10000 ? _autoTables[lang]?.[trimmed] : undefined;
    if (typeof auto === "string" && auto) {
        const cleaned = stripStatusEmoji(lang === "ar" ? _safeDialect(auto) : auto);
        if (cleaned.trim()) return cleaned;
    }
    const arabic = Object.prototype.hasOwnProperty.call(TRANSLATIONS.ar, key) ? TRANSLATIONS.ar[key] : undefined;
    const resolved = typeof arabic === "string" && arabic ? arabic : key;
    return stripStatusEmoji(lang === "ar" ? _safeDialect(resolved) : resolved);
}

// pickName/pickLabel over backend records: getter-safe, string-only,
// bidi/control-cleaned and bounded, so a poisoned record cannot crash
// rendering (object/function values) or spoof a name. Empty/bidi-only
// values fall through to the next language instead of rendering blank.
function _cleanNameValue(value) {
    if (typeof value !== "string") return "";
    const cleaned = _cleanText(value);
    if (!cleaned.trim()) return "";
    return cleaned.length > 1000 ? cleaned.slice(0, 1000) : cleaned;
}
function _pickField(obj, lang, field) {
    if (!obj || typeof obj !== "object" || Array.isArray(obj)) return "";
    const get = (name) => { try { return obj[name]; } catch (_) { return undefined; } };
    const direct = _cleanNameValue(get(field)); // pre-translated by backend
    if (direct) return direct;
    const order = lang === "ar" ? [`${field}_ar`, `${field}_en`] : [`${field}_en`, `${field}_ar`];
    for (const name of order) {
        const value = _cleanNameValue(get(name));
        if (value) return value;
    }
    return field === "label" ? _cleanNameValue(get("key")) : "";
}

export function I18nProvider({ children }) {
    // One state object read once: manual only counts when the stored
    // language is actually usable, so isAutoLanguage never claims a manual
    // choice that fell back to device detection.
    const [state, setState] = useState(() => {
        const stored = _normalizeLang(_safeGet("hp_lang"));
        const manual = _safeGet("hp_lang_manual") === "1" && !!stored;
        return { lang: manual ? stored : detectDeviceLanguage(), manual };
    });
    const lang = state.lang;
    const manualLanguage = state.manual;
    const manualRef = useRef(manualLanguage);
    manualRef.current = manualLanguage;
    _currentLang = lang;
    const setLangValue = useCallback((nextLang, nextManual) => {
        setState((current) => {
            const manual = nextManual === undefined ? current.manual : nextManual;
            return current.lang === nextLang && current.manual === manual
                ? current
                : { lang: nextLang, manual };
        });
    }, []);
    // Re-render once the active language chunk arrives so tr()/t() pick it up.
    const [autoVersion, setAutoVersion] = useState(0);
    useEffect(() => {
        let active = true;
        const onLoad = (loaded) => { if (active && loaded === lang) setAutoVersion((v) => v + 1); };
        _autoListeners.add(onLoad);
        // Race: the chunk may have landed between this render and the
        // effect registering its listener (module preload + cached chunk),
        // in which case no notification will ever fire for it. If the table
        // is already here, re-render once so this paint picks it up. (When
        // it landed before the render, this is one harmless extra render.)
        if (_autoTables[lang]) setAutoVersion((v) => v + 1);
        else loadAutoTranslations(lang);
        return () => { active = false; _autoListeners.delete(onLoad); };
    }, [lang]);
    useEffect(() => {
        try {
            document.documentElement.lang = lang;
            document.documentElement.dir = RTL_LANGS.includes(lang) ? "rtl" : "ltr";
        } catch (_) { /* a hostile/missing document must not break the provider */ }
        _safeSet("hp_lang", lang);
        _currentLang = lang;
    }, [lang]);
    useEffect(() => { _mirrorLangCookies(lang, manualLanguage); }, [lang, manualLanguage]);
    useEffect(() => {
        const syncDeviceLanguage = () => {
            // A manual choice made in this tab wins even when storage is
            // blocked and the flag never persisted (focus used to revert
            // the language to the device default in that case).
            if (manualRef.current) return;
            const stored = _normalizeLang(_safeGet("hp_lang"));
            if (_safeGet("hp_lang_manual") === "1" && stored) {
                setLangValue(stored, true);
                return;
            }
            setLangValue(detectDeviceLanguage(), false);
        };
        const registrations = [];
        const listen = (target, type) => {
            try {
                target.addEventListener(type, syncDeviceLanguage);
                registrations.push([target, type]);
            } catch (_) { /* one hostile target must not block the rest */ }
        };
        listen(window, "focus");
        listen(window, "storage");
        listen(document, "visibilitychange");
        return () => {
            for (const [target, type] of registrations) {
                try { target.removeEventListener(type, syncDeviceLanguage); } catch (_) {}
            }
        };
    }, [setLangValue]);
    const t = useCallback((key) => _translateKey(lang, key), [lang]);
    const isRTL = RTL_LANGS.includes(lang);
    // helper: pick best name from object {name, name_ar, name_en}
    // Backend now returns a pre-translated `name` field when ?lang= is passed
    const pickName = useCallback((obj) => _pickField(obj, lang, "name"), [lang]);
    const pickLabel = useCallback((field) => _pickField(field, lang, "label"), [lang]);
    const chooseLanguage = useCallback((next) => {
        if (typeof next !== "string") return;
        if (next.trim().toLowerCase() === "auto") {
            const detected = detectDeviceLanguage();
            const changed = manualLanguage || detected !== lang;
            _safeRemove("hp_lang_manual");
            setLangValue(detected, false);
            if (changed) syncProfileLanguage(detected);
            return;
        }
        const normalized = _normalizeLang(next);
        if (!normalized) return;
        if (normalized === lang && manualLanguage && _safeGet("hp_lang_manual") === "1") return;
        _safeSet("hp_lang_manual", "1");
        setLangValue(normalized, true);
        syncProfileLanguage(normalized);
    }, [lang, manualLanguage, setLangValue]);
    // Memoized so consumers do not re-render on every provider render;
    // autoVersion is a dependency so a landed chunk still propagates.
    const value = useMemo(
        () => ({ lang, setLang: chooseLanguage, t, tr, isRTL, pickName, pickLabel, isAutoLanguage: !manualLanguage, available: _AVAILABLE }),
        [lang, chooseLanguage, t, isRTL, pickName, pickLabel, manualLanguage, autoVersion],
    );
    return (
        <I18nCtx.Provider value={value}>
            {children}
        </I18nCtx.Provider>
    );
}

function _fallbackSetLang(next) {
    if (typeof next !== "string") return;
    if (next.trim().toLowerCase() === "auto") {
        _safeRemove("hp_lang_manual");
        _currentLang = detectDeviceLanguage();
        _mirrorLangCookies(_currentLang, false);
    } else {
        const normalized = _normalizeLang(next);
        if (!normalized) return;
        _safeSet("hp_lang_manual", "1");
        _safeSet("hp_lang", normalized);
        _currentLang = normalized;
        _mirrorLangCookies(normalized, true);
    }
    loadAutoTranslations(_currentLang);
    syncProfileLanguage(_currentLang);
}
function _fallbackI18n() {
    const lang = _currentLang;
    return {
        lang,
        setLang: _fallbackSetLang,
        t: (key) => _translateKey(lang, key),
        tr,
        isRTL: RTL_LANGS.includes(lang),
        pickName: (obj) => _pickField(obj, lang, "name"),
        pickLabel: (field) => _pickField(field, lang, "label"),
        isAutoLanguage: true,
        available: _AVAILABLE,
    };
}

// Outside a provider this used to return null (destructuring consumers
// crash); a poisoned context value was trusted as-is. Clean provider
// values keep identity; anything else is repaired fail-closed.
export const useI18n = () => {
    const ctx = useContext(I18nCtx);
    if (!ctx || typeof ctx !== "object") return _fallbackI18n();
    try {
        const lang = _normalizeLang(ctx.lang);
        const availableClean = Array.isArray(ctx.available)
            && ctx.available.length <= _AVAILABLE.length
            && ctx.available.every((entry) => _AVAILABLE.includes(entry));
        const clean = !!lang && ctx.lang === lang
            && typeof ctx.t === "function" && typeof ctx.tr === "function"
            && typeof ctx.setLang === "function"
            && typeof ctx.pickName === "function" && typeof ctx.pickLabel === "function"
            && typeof ctx.isRTL === "boolean" && ctx.isRTL === RTL_LANGS.includes(lang)
            && typeof ctx.isAutoLanguage === "boolean" && availableClean;
        if (clean) return ctx;
        const repairedLang = lang || _currentLang;
        return {
            lang: repairedLang,
            setLang: typeof ctx.setLang === "function" ? ctx.setLang : _fallbackSetLang,
            t: typeof ctx.t === "function" ? ctx.t : (key) => _translateKey(repairedLang, key),
            tr: typeof ctx.tr === "function" ? ctx.tr : tr,
            isRTL: RTL_LANGS.includes(repairedLang),
            pickName: typeof ctx.pickName === "function" ? ctx.pickName : (obj) => _pickField(obj, repairedLang, "name"),
            pickLabel: typeof ctx.pickLabel === "function" ? ctx.pickLabel : (field) => _pickField(field, repairedLang, "label"),
            isAutoLanguage: typeof ctx.isAutoLanguage === "boolean" ? ctx.isAutoLanguage : true,
            available: _AVAILABLE,
        };
    } catch (_) {
        return _fallbackI18n();
    }
};
