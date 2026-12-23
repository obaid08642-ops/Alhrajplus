// Dynamic Arabic dialect layer (audit 2026-12-23, clause 16).
// Canonical UI keys are Gulf-leaning Arabic; taxonomy labels already switch
// per country (backend label_ar_by_country) but tr()/t() returned the Arabic
// source verbatim, so Egypt saw جوال/سوم/الممشى/قير and the Gulf saw // i18n-data: dialect translation map (dictionary data)
// موبايل/فابريكا. This layer rewrites ONLY rendered Arabic UI text, only // i18n-data: dialect translation map (dictionary data)
// when lang==="ar", keyed by the selected country. Keys, stored values,
// search synonyms and the brand name الحراج بلس are never touched. // i18n-data: dialect translation map (dictionary data)
// Ordered phrase rules first, then word rules with Arabic-letter boundaries
// so substrings inside other words (رسوم, التأكيد) never match. // i18n-data: dialect translation map (dictionary data)
export const GULF_COUNTRIES = ["SA", "AE", "KW", "QA", "BH", "OM"];

const EG_PHRASES = [
  ["رقم الجوال", "رقم الموبايل"], ["إظهار رقم الجوال", "إظهار رقم الموبايل"], // i18n-data: dialect translation map (dictionary data)
  ["على السوم", "قابل للتفاوض"], ["للسوم", "للتفاوض"], // i18n-data: dialect translation map (dictionary data)
  ["الممشى الحالي", "العداد الحالي"], ["الممشى عند السجل", "العداد عند السجل"], // i18n-data: dialect translation map (dictionary data)
  ["الممشى غير مسجل", "العداد غير مسجل"], ["متوسط الممشى السنوي", "متوسط العداد السنوي"], // i18n-data: dialect translation map (dictionary data)
  ["الممشى (كم)", "العداد (كم)"], ["مشكلة في القير", "مشكلة في الفتيس"], // i18n-data: dialect translation map (dictionary data)
  ["لدول الخليج", "لمصر والخليج"], ["حراج, بيع, شراء, السعودية, الخليج", "إعلانات, بيع, شراء, مصر"], // i18n-data: dialect translation map (dictionary data)
];
const EG_WORDS = [
  ["جوالات", "موبايلات"], ["جوالك", "موبايلك"], ["الجوال", "الموبايل"], // i18n-data: dialect translation map (dictionary data)
  ["جوال", "موبايل"], ["الممشى", "العداد"], ["القير", "الفتيس"], // i18n-data: dialect translation map (dictionary data)
  ["سياكل", "دراجات (عجل)"], ["سيكل", "دراجة (عجلة)"], ["دبابات", "موتوسيكلات"], // i18n-data: dialect translation map (dictionary data)
  ["دباب", "موتوسيكل"], ["وانيت", "بيك أب / ربع نقل"], ["كفرات", "كاوتش"], // i18n-data: dialect translation map (dictionary data)
  ["تقبيل", "تنازل"], ["استراحة", "شاليه"], ["موتر", "عربية"], // i18n-data: dialect translation map (dictionary data)
];
const GULF_PHRASES = [
  ["بيانات الموبايل", "بيانات الجوال"], ["رقم الموبايل", "رقم الجوال"], // i18n-data: dialect translation map (dictionary data)
  ["دراجة أطفال (عجلة)", "سيكل أطفال"], ["دراجة (عجلة)", "سيكل"], // i18n-data: dialect translation map (dictionary data)
];
const GULF_WORDS = [
  ["موبايلات", "جوالات"], ["موبايل", "جوال"], ["فابريكا", "وكالة"], // i18n-data: dialect translation map (dictionary data)
  ["كاوتش", "كفرات"], ["فتيس", "قير"], ["تلاجة", "ثلاجة"], // i18n-data: dialect translation map (dictionary data)
  ["أسانسير", "مصعد"], ["ميكروباص", "باص"], ["أتوبيس", "باص"], // i18n-data: dialect translation map (dictionary data)
  ["انتريهات", "مجالس"], ["انتريه", "مجلس"], ["سواقين", "سائقين"], // i18n-data: dialect translation map (dictionary data)
  ["صنايعية", "فنيين"], ["نقاشة", "دهانات"], ["كسر زيرو", "شبه جديد"], // i18n-data: dialect translation map (dictionary data)
  ["متبرشم", "جديد بالكرتون"], ["دلوقتي", "الحين"], ["عايز", "تبغى"], // i18n-data: dialect translation map (dictionary data)
  ["علشان", "عشان"], ["كده", "كذا"], // i18n-data: dialect translation map (dictionary data)
];
// Brand / proper names that must survive both directions.
const PROTECTED = ["الحراج بلس", "Haraj Plus"]; // i18n-data: dialect translation map (dictionary data)

function applyRules(text, phrases, words) {
  let out = text;
  const held = [];
  for (const name of PROTECTED) {
    if (out.includes(name)) { held.push(name); out = out.split(name).join("\u0001" + (held.length - 1) + "\u0001"); }
  }
  for (const [from, to] of phrases) out = out.split(from).join(to);
  for (const [from, to] of words) {
    // Optional attached prefix (و/ف/ب/ل) is preserved: وفابريكا -> ووكالة. // i18n-data: dialect translation map (dictionary data)
    const re = new RegExp("(^|[^\\u0600-\\u06FF])(و|ف|ب|ل)?" + from + "(?![\\u0600-\\u06FF])", "g"); // i18n-data: dialect translation map (dictionary data)
    out = out.replace(re, "$1$2" + to);
  }
  held.forEach((name, i) => { out = out.split("\u0001" + i + "\u0001").join(name); });
  return out;
}

export function dialectize(text, country) {
  if (typeof text !== "string" || !text) return text;
  const cc = String(country || "").toUpperCase().trim();
  if (cc === "EG") return applyRules(text, EG_PHRASES, EG_WORDS);
  if (GULF_COUNTRIES.includes(cc)) return applyRules(text, GULF_PHRASES, GULF_WORDS);
  return text; // unknown country: neutral source, never guess a dialect
}
