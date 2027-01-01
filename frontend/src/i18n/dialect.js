// Dynamic Arabic dialect layer (audit 2026-12-23, clause 16).
// Canonical UI keys are Gulf-leaning Arabic; taxonomy labels already switch
// per country (backend label_ar_by_country) but tr()/t() returned the Arabic
// source verbatim, so Egypt saw جوال/سوم/الممشى/قير and the Gulf saw // i18n-data: dialect translation map (dictionary data)
// موبايل/فابريكا. This layer rewrites ONLY rendered Arabic UI text, only // i18n-data: dialect translation map (dictionary data)
// when lang==="ar", keyed by the selected country. Keys, stored values,
// search synonyms and the brand name شاري are never touched. // i18n-data: dialect translation map (dictionary data)
// Ordered phrase rules first, then word rules with Arabic-letter boundaries
// so substrings inside other words (رسوم, التأكيد) never match. The [i18n-allow: dialect example in comment]
// boundary class is Arabic LETTERS only: ،؟؛ live inside U+0600-06FF [i18n-allow: dialect example in comment]
// and the old class treated them as letters, so no word before Arabic
// punctuation ever converted (owner screenshot class of bug). // i18n-data: dialect translation map (dictionary data)
export const GULF_COUNTRIES = ["SA", "AE", "KW", "QA", "BH", "OM"];

const EG_PHRASES = [
  ["صيانة وكالة", "صيانة توكيل"], ["للتقبيل", "للتنازل"], ["رقم الجوال", "رقم الموبايل"], ["إظهار رقم الجوال", "إظهار رقم الموبايل"], ["على السوم", "قابل للتفاوض"], ["للسوم", "للتفاوض"], // i18n-data: dialect translation map (dictionary data)
  ["الممشى الحالي", "العداد الحالي"], ["الممشى عند السجل", "العداد عند السجل"], ["الممشى غير مسجل", "العداد غير مسجل"], ["متوسط الممشى السنوي", "متوسط العداد السنوي"], // i18n-data: dialect translation map (dictionary data)
  ["الممشى (كم)", "العداد (كم)"], ["مشكلة في القير", "مشكلة في الفتيس"], ["لدول الخليج", "لمصر والخليج"], // i18n-data: dialect lexicon pairs, transformed per country
  ["شاري, بيع, شراء, السعودية, الخليج, إعلانات", "شاري, بيع, شراء, مصر, إعلانات"], // i18n-data: dialect translation map (dictionary data) ["لا توجد نتائج", "مفيش نتائج"], // i18n-data: dialect translation map (dictionary data)
  ["لا توجد إعلانات", "مفيش إعلانات"], ["لا توجد", "مفيش"], ["لا يوجد", "مفيش"], ["هل تريد", "عايز"], // i18n-data: dialect translation map (dictionary data)
  ["ابحث عن", "دوّر على"], ["ابحث في", "دوّر في"], ["أضف إعلانك", "ضيف إعلانك"], ["اختر الفئة", "اختار الفئة"], // i18n-data: dialect translation map (dictionary data)
  ["اختر المدينة", "اختار المدينة"], ["اختر الدولة", "اختار الدولة"], ["أدخل الرمز", "اكتب الكود"], ["رمز التحقق", "كود التحقق"], // i18n-data: dialect translation map (dictionary data)
  ["متاح الآن", "متاح دلوقتي"], ["غير متاح حالياً", "مش متاح دلوقتي"], ["غير متاح حاليًا", "مش متاح دلوقتي"], ["جاري التحميل", "بيحمّل"], // i18n-data: dialect translation map (dictionary data)
  ["حاول مرة أخرى", "جرّب تاني"], ["مرة أخرى", "تاني"], ["تواصل مع البائع", "كلّم البائع"], ["نقل الأثاث", "نقل العفش"], // i18n-data: dialect translation map (dictionary data)
  ["موقف سيارات", "جراج"], ["ناقل الحركة", "الفتيس"], ["إطارات السيارة", "كاوتش العربية"], ["رقم الهاتف", "رقم الموبايل"], // i18n-data: dialect translation map (dictionary data)
  ["هاتف محمول", "موبايل"], ["حاسوب محمول", "لابتوب"], ["أجهزة منزلية", "أجهزة البيت"], ["قريب منك", "قريب منك"], // i18n-data: dialect translation map (dictionary data)
  ["سجل الدخول", "سجّل دخولك"], ["إنشاء حساب", "اعمل حساب"], ["نسيت كلمة المرور", "نسيت الباسورد"], ["كلمة المرور", "الباسورد"], // i18n-data: dialect translation map (dictionary data)
  ["البريد الإلكتروني", "الإيميل"], ["عرض الكل", "شوف الكل"], ["عرض المزيد", "شوف أكتر"], ["المزيد من التفاصيل", "تفاصيل أكتر"], // i18n-data: dialect translation map (dictionary data)
  ["إضافة إلى المفضلة", "ضيف للمفضلة"], ["إزالة من المفضلة", "شيل من المفضلة"], ["إرسال رسالة", "ابعت رسالة"], ["أرسل رسالة", "ابعت رسالة"], // i18n-data: dialect translation map (dictionary data)
  ["اكتب رسالة", "اكتب رسالتك"], ["حدد موقعك", "حدّد مكانك"], ["الموقع الحالي", "مكانك الحالي"], ["استخدام موقعي", "استخدم مكاني"], // i18n-data: dialect translation map (dictionary data)
  ["في أقرب وقت", "في أسرع وقت"], ["بدون رسوم", "من غير رسوم"], ["مجاناً بالكامل", "ببلاش خالص"], ["لفترة محدودة", "لفترة قصيرة"], // i18n-data: dialect translation map (dictionary data)
  ["أحدث الإعلانات", "أجدد الإعلانات"], ["إعلانات مميزة", "إعلانات مميزة"], // i18n-data: dialect translation map (dictionary data)
];
const EG_WORDS = [
  ["جوالات", "موبايلات"], ["جوالك", "موبايلك"], ["جواله", "موبايله"], ["جوالها", "موبايلها"], ["هاتفك", "موبايلك"], ["هاتفه", "موبايله"], ["هاتفها", "موبايلها"], ["الجوال", "الموبايل"], ["جوال", "موبايل"], // i18n-data: dialect translation map (dictionary data)
  ["الممشى", "العداد"], ["القير", "الفتيس"], ["سياكل", "دراجات (عجل)"], ["سيكل", "دراجة (عجلة)"], // i18n-data: dialect translation map (dictionary data)
  ["دبابات", "موتوسيكلات"], ["دباب", "موتوسيكل"], ["وانيت", "بيك أب / ربع نقل"], ["كفرات", "كاوتش"], // i18n-data: dialect translation map (dictionary data)
  ["تقبيل", "تنازل"], ["السيارات", "العربيات"], ["سيارات", "عربيات"], // i18n-data: dialect translation map (dictionary data)
  ["السيارة", "العربية"], ["سيارة", "عربية"], ["سيارتك", "عربيتك"], ["موتر", "عربية"], // i18n-data: dialect translation map (dictionary data)
  ["الآن", "دلوقتي"], ["اليوم", "النهاردة"], ["غداً", "بكرة"], ["غدا", "بكرة"], // i18n-data: dialect translation map (dictionary data)
  ["أمس", "امبارح"], ["اختر", "اختار"], ["تريد", "عايز"], ["تريدين", "عايزة"], // i18n-data: dialect translation map (dictionary data)
  ["أريد", "عايز"], ["نريد", "عايزين"], ["وظائف", "وظايف"], ["راتب", "مرتب"], // i18n-data: dialect translation map (dictionary data)
  ["الراتب", "المرتب"], ["رواتب", "مرتبات"], ["سائقين", "سواقين"], ["سائق", "سواق"], // i18n-data: dialect translation map (dictionary data)
  ["المكيف", "التكييف"], ["مكيف", "تكييف"], ["الثلاجة", "التلاجة"], ["ثلاجة", "تلاجة"], // i18n-data: dialect translation map (dictionary data)
  ["غرف", "أوض"], ["غرفة", "أوضة"], ["مصعد", "أسانسير"], ["المصعد", "الأسانسير"], // i18n-data: dialect translation map (dictionary data)
  ["مسبح", "حمام سباحة"], ["طاولة", "ترابيزة"], ["الطاولة", "الترابيزة"], ["مرآة", "مراية"], // i18n-data: dialect translation map (dictionary data)
  ["حديقة", "جنينة"], ["الحديقة", "الجنينة"], ["الأثاث", "العفش"], ["أثاث", "عفش"], // i18n-data: dialect translation map (dictionary data)
  ["الملابس", "الهدوم"], ["ملابس", "هدوم"], ["أحذية", "جزم"], ["حذاء", "جزمة"], // i18n-data: dialect translation map (dictionary data)
  ["جيد", "كويس"], ["جيدة", "كويسة"], ["الهاتف", "التليفون"], ["هاتف", "تليفون"], // i18n-data: dialect translation map (dictionary data)
  ["هواتف", "تليفونات"], ["الحاسوب", "الكمبيوتر"], ["حاسوب", "كمبيوتر"], ["التلفاز", "التلفزيون"], // i18n-data: dialect translation map (dictionary data)
  ["تلفاز", "تلفزيون"], ["المحرك", "الموتور"], ["محرك", "موتور"], ["إطارات", "كاوتش"], // i18n-data: dialect translation map (dictionary data)
  ["دهانات", "نقاشة"], ["دهان", "نقاش"], ["فنيين", "صنايعية"], ["فني", "صنايعي"], // i18n-data: dialect translation map (dictionary data)
  ["الأدوات", "العدة"], ["أدوات", "عدة"], ["الرمز", "الكود"], ["رمز", "كود"], // i18n-data: dialect translation map (dictionary data)
  ["متوفر", "موجود"], ["متوفرة", "موجودة"], ["كثير", "كتير"], ["كثيرة", "كتيرة"], // i18n-data: dialect translation map (dictionary data)
  ["الجير", "الفتيس"], ["جير", "فتيس"], ["السيكل", "الدراجة"], ["السياكل", "الدراجات"], // i18n-data: dialect translation map (dictionary data)
  ["الدباب", "الموتوسيكل"], ["الدبابات", "الموتوسيكلات"], ["الوانيت", "البيك أب"], // i18n-data: dialect translation map (dictionary data)
  ["التقبيل", "التنازل"], ["ركنية", "ركنة"], ["ديوانية", "صالون"], ["تشليح", "سكراب"], // i18n-data: dialect translation map (dictionary data)
  ["سطحة", "ونش"], // i18n-data: dialect translation map (dictionary data)
];
const GULF_PHRASES = [
  ["بيانات الموبايل", "بيانات الجوال"], ["رقم الموبايل", "رقم الجوال"], ["دراجة أطفال (عجلة)", "سيكل أطفال"], ["دراجة (عجلة)", "سيكل"], // i18n-data: dialect translation map (dictionary data)
  ["لا توجد نتائج", "ما فيه نتائج"], ["لا توجد إعلانات", "ما فيه إعلانات"], ["لا توجد", "ما فيه"], ["لا يوجد", "ما فيه"], // i18n-data: dialect translation map (dictionary data)
  ["هل تريد", "تبغى"], ["متاح الآن", "متاح الحين"], ["غير متاح حالياً", "مو متاح الحين"], ["غير متاح حاليًا", "مو متاح الحين"], // i18n-data: dialect translation map (dictionary data)
  ["حاول مرة أخرى", "حاول مرة ثانية"], ["مرة أخرى", "مرة ثانية"], ["مش متاح", "مو متاح"], ["مفيش", "ما فيه"], // i18n-data: dialect translation map (dictionary data)
  ["عربية ملاكي", "سيارة"], ["رقم التليفون", "رقم الجوال"], ["خط اتصالات", "شريحة اتصالات"], ["حمام سباحة", "مسبح"], // i18n-data: dialect translation map (dictionary data)
  ["نقل العفش", "نقل الأثاث"], ["كلّم البائع", "تواصل مع البائع"], ["كلم البائع", "تواصل مع البائع"], ["ابعت رسالة", "أرسل رسالة"], // i18n-data: dialect translation map (dictionary data)
  ["شوف الكل", "عرض الكل"], ["شوف أكتر", "عرض المزيد"], ["تفاصيل أكتر", "المزيد من التفاصيل"], ["ضيف للمفضلة", "إضافة إلى المفضلة"], // i18n-data: dialect translation map (dictionary data)
  ["شيل من المفضلة", "إزالة من المفضلة"], ["اعمل حساب", "إنشاء حساب"], ["نسيت الباسورد", "نسيت كلمة المرور"], ["من غير رسوم", "بدون رسوم"], // i18n-data: dialect translation map (dictionary data)
  ["ببلاش خالص", "مجاناً بالكامل"], ["أجدد الإعلانات", "أحدث الإعلانات"], ["دوّر على", "ابحث عن"], ["دوّر في", "ابحث في"], // i18n-data: dialect translation map (dictionary data)
  ["ضيف إعلانك", "أضف إعلانك"], ["اختار الفئة", "اختر الفئة"], ["اختار المدينة", "اختر المدينة"], ["اكتب الكود", "أدخل الرمز"], // i18n-data: dialect translation map (dictionary data)
  ["كود التحقق", "رمز التحقق"], ["جرّب تاني", "حاول مرة أخرى"], ["بيحمّل", "جاري التحميل"], ["مانيوال", "قير عادي"], // i18n-data: dialect translation map (dictionary data)
  ["كارت الشاشة", "كرت الشاشة"], ["ديب فريزر", "فريزر"], // i18n-data: dialect translation map (dictionary data)
];
const GULF_WORDS = [
  ["موبايلات", "جوالات"], ["موبايلك", "جوالك"], ["موبايله", "جواله"], ["موبايلها", "جوالها"], ["موبايل", "جوال"], ["فابريكا", "وكالة"], ["كاوتش", "كفرات"], // i18n-data: dialect translation map (dictionary data)
  ["فتيس", "قير"], ["تلاجة", "ثلاجة"], ["أسانسير", "مصعد"], ["ميكروباص", "باص"], // i18n-data: dialect translation map (dictionary data)
  ["أتوبيس", "باص"], ["انتريهات", "مجالس"], ["انتريه", "مجلس"], ["سواقين", "سائقين"], // i18n-data: dialect translation map (dictionary data)
  ["صنايعية", "فنيين"], ["نقاشة", "دهانات"], ["كسر زيرو", "شبه جديد"], ["متبرشم", "جديد بالكرتون"], // i18n-data: dialect translation map (dictionary data)
  ["دلوقتي", "الحين"], ["عايز", "أبغى"], ["عايزة", "أبغى"], ["علشان", "عشان"], // i18n-data: dialect translation map (dictionary data)
  ["كده", "كذا"], ["عربيات", "سيارات"], ["العربيات", "السيارات"], ["عربيتك", "سيارتك"], // i18n-data: dialect translation map (dictionary data)
  ["النهاردة", "اليوم"], ["امبارح", "أمس"], ["اختار", "اختر"], ["وظايف", "وظائف"], // i18n-data: dialect translation map (dictionary data)
  ["مرتبات", "رواتب"], ["المرتب", "الراتب"], ["مرتب", "راتب"], ["سواق", "سائق"], // i18n-data: dialect translation map (dictionary data)
  ["التكييف", "المكيف"], ["تكييف", "مكيف"], ["أوض", "غرف"], ["أوضة", "غرفة"], // i18n-data: dialect translation map (dictionary data)
  ["الأسانسير", "المصعد"], ["ترابيزة", "طاولة"], ["الترابيزة", "الطاولة"], ["مراية", "مرآة"], // i18n-data: dialect translation map (dictionary data)
  ["جنينة", "حديقة"], ["الجنينة", "الحديقة"], ["العفش", "الأثاث"], ["عفش", "أثاث"], // i18n-data: dialect translation map (dictionary data)
  ["الهدوم", "الملابس"], ["هدوم", "ملابس"], ["جزم", "أحذية"], ["جزمة", "حذاء"], // i18n-data: dialect translation map (dictionary data)
  ["كويسة", "جيدة"], ["كويس", "جيد"], ["التليفون", "الهاتف"], ["تليفون", "هاتف"], // i18n-data: dialect translation map (dictionary data)
  ["تليفونات", "هواتف"], ["الكمبيوتر", "الحاسوب"], ["كمبيوتر", "حاسوب"], ["التلفزيون", "التلفاز"], // i18n-data: dialect translation map (dictionary data)
  ["تلفزيون", "تلفاز"], ["الموتور", "المحرك"], ["موتور", "محرك"], ["نقاش", "دهان"], // i18n-data: dialect translation map (dictionary data)
  ["صنايعي", "فني"], ["العدة", "الأدوات"], ["عدة", "أدوات"], ["الكود", "الرمز"], // i18n-data: dialect translation map (dictionary data)
  ["كود", "رمز"], ["الباسورد", "كلمة المرور"], ["الإيميل", "البريد الإلكتروني"], ["أكتر", "أكثر"], // i18n-data: dialect translation map (dictionary data)
  ["أوي", "مرة"], ["خالص", "تماماً"], ["لسه", "لسى"], ["إيه", "وش"], // i18n-data: dialect translation map (dictionary data)
  ["ليه", "ليش"], ["إزاي", "كيف"], ["فين", "وين"], ["امتى", "متى"], // i18n-data: dialect translation map (dictionary data)
  ["حاجة", "شيء"], ["شوية", "شوي"], ["كمان", "بعد"], ["الآن", "الحين"], // i18n-data: dialect translation map (dictionary data)
  ["حالاً", "الحين"], ["الموبايل", "الجوال"], ["الموبايلات", "الجوالات"], ["الفتيس", "القير"], // i18n-data: dialect translation map (dictionary data)
  ["الكاوتش", "الكفرات"], ["الفابريكا", "الوكالة"], ["الانتريهات", "المجالس"], ["الانتريه", "المجلس"], // i18n-data: dialect translation map (dictionary data)
  ["دبرياج", "كلتش"], ["اكصدام", "صدام"], ["فوانيس", "أنوار"], ["كرتونة", "كرتون"], // i18n-data: dialect translation map (dictionary data)
  ["رامات", "رام"], ["تكييفات", "مكيفات"], ["ستاير", "ستائر"], ["ركنة", "ركنية"], // i18n-data: dialect translation map (dictionary data)
  ["ريسبشن", "صالة"], ["ناصية", "زاوية"], ["سمسار", "وسيط عقاري"], ["روف", "سطح"], // i18n-data: dialect translation map (dictionary data)
  ["فريلانس", "عمل حر"], ["كورسات", "دورات"], ["فراخ", "دجاج"], ["معيز", "ماعز"], // i18n-data: dialect translation map (dictionary data)
  ["خرفان", "أغنام"], ["ميكب", "مكياج"], ["لوادر", "شيولات"], // i18n-data: dialect translation map (dictionary data)
];
// Per-country Gulf overrides (owner 2026-12-31): Saudi تبغى, Emirati [i18n-allow: dialect example in comment]
// تبغي, Kuwaiti/Qatari/Bahraini تبي/شنو, Omani تريد/تو — applied after [i18n-allow: dialect example in comment]
// the shared Gulf rules so each market reads in its own words.
const COUNTRY_WORDS = {
  SA: [], // i18n-data: dialect translation map (dictionary data)
  AE: [["جوالات", "موبايلات"], ["جوالك", "موبايلك"], ["جواله", "موبايله"], ["جوالها", "موبايلها"], ["الجوال", "الموبايل"], ["جوال", "موبايل"], ["تبغى", "تبغي"], ["أبغى", "أبغي"], ["نبغى", "نبغي"], ["وش", "شو"], ["كثير", "وايد"], ["جداً", "وايد"]], // i18n-data: dialect translation map (dictionary data)
  KW: [["جوالات", "هواتف"], ["جوالك", "هاتفك"], ["جواله", "هاتفه"], ["جوالها", "هاتفها"], ["الجوال", "الهاتف"], ["جوال", "هاتف"], ["تبغين", "تبين"], ["تبغى", "تبي"], ["أبغى", "أبي"], ["نبغى", "نبي"], ["وش", "شنو"], ["كثير", "وايد"], ["جداً", "وايد"]], // i18n-data: dialect translation map (dictionary data)
  QA: [["جوالات", "هواتف"], ["جوالك", "هاتفك"], ["جواله", "هاتفه"], ["جوالها", "هاتفها"], ["الجوال", "الهاتف"], ["جوال", "هاتف"], ["تبغين", "تبين"], ["تبغى", "تبي"], ["أبغى", "أبي"], ["نبغى", "نبي"], ["وش", "شنو"], ["كثير", "وايد"]], // i18n-data: dialect translation map (dictionary data)
  BH: [["جوالات", "هواتف"], ["جوالك", "هاتفك"], ["جواله", "هاتفه"], ["جوالها", "هاتفها"], ["الجوال", "الهاتف"], ["جوال", "هاتف"], ["تبغين", "تبين"], ["تبغى", "تبي"], ["أبغى", "أبي"], ["نبغى", "نبي"], ["وش", "شنو"], ["كثير", "وايد"]], // i18n-data: dialect translation map (dictionary data)
  OM: [["جوالات", "هواتف"], ["جوالك", "هاتفك"], ["جواله", "هاتفه"], ["جوالها", "هاتفها"], ["الجوال", "الهاتف"], ["جوال", "هاتف"], ["تبغين", "تريدين"], ["تبغى", "تريد"], ["أبغى", "أريد"], ["نبغى", "نريد"], ["وش", "إيش"], ["كثير", "واجد"], ["الحين", "تو"]], // i18n-data: dialect translation map (dictionary data)
};
// Brand / proper names that must survive both directions.
const PROTECTED = ["شاري", "Shaary", "اللغة العربية"]; // i18n-data: dialect translation map (dictionary data)

function applyRules(text, phrases, words) {
  let out = text;
  // Phrases first, THEN protect brand names for the word pass:
  // protecting first made every phrase containing a protected name
  // unmatchable (the EG keywords phrase starting with the brand
  // name never fired, discovery audit 2027-01-01).
  for (const [from, to] of phrases) out = out.split(from).join(to);
  const held = [];
  for (const name of PROTECTED) {
    if (out.includes(name)) { held.push(name); out = out.split(name).join("\u0001" + (held.length - 1) + "\u0001"); }
  }
  for (const [from, to] of words) {
    // Optional attached prefix (و/ف/ب/ل) is preserved: وفابريكا -> ووكالة. // i18n-data: dialect translation map (dictionary data)
    const re = new RegExp("(^|[^\\u0621-\\u0652\\u066E-\\u06D3])(و|ف|ب|ل)?" + from + "(?![\\u0621-\\u0652\\u066E-\\u06D3])", "g"); // i18n-data: dialect translation map (dictionary data)
    out = out.replace(re, "$1$2" + to);
  }
  held.forEach((name, i) => { out = out.split("\u0001" + i + "\u0001").join(name); });
  return out;
}

export function dialectize(text, country) {
  if (typeof text !== "string" || !text) return text;
  const cc = String(country || "").toUpperCase().trim();
  if (cc === "EG") return applyRules(text, EG_PHRASES, EG_WORDS);
  if (GULF_COUNTRIES.includes(cc)) return applyRules(applyRules(text, GULF_PHRASES, GULF_WORDS), [], COUNTRY_WORDS[cc] || []);
  return text; // unknown country: neutral source, never guess a dialect
}
