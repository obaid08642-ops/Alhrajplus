// Dynamic Arabic dialect layer (audit 2026-12-23, clause 16).
// Canonical UI keys are Gulf-leaning Arabic; taxonomy labels already switch
// per country (backend label_ar_by_country) but tr()/t() returned the Arabic
// source verbatim, so Egypt saw جوال/سوم/الممشى/قير and the Gulf saw // i18n-data: dialect translation map (dictionary data)
// موبايل/فابريكا. This layer rewrites ONLY rendered Arabic UI text, only // i18n-data: dialect translation map (dictionary data)
// when lang==="ar", keyed by the selected country. Keys, stored values,
// search synonyms and the brand name الحراج بلس are never touched. // i18n-data: dialect translation map (dictionary data)
// Ordered phrase rules first, then word rules with Arabic-letter boundaries
// so substrings inside other words (رسوم, التأكيد) never match. // i18n-data: dialect translation map (dictionary data)

// --- watch-0542 hardening helpers (correct-data behaviour preserved) ---
const recOf = (v) => (v && typeof v === "object" && !Array.isArray(v) ? v : {});
const arrOf = (v) => (Array.isArray(v) ? v : []);
const fieldOf = (v, key) => { try { return recOf(v)[key]; } catch (_) { return undefined; } };
const textOf = (v, cap = 200) => (typeof v === "string" || typeof v === "number"
  ? String(v).replace(/[\u0000-\u001F\u007F]/g, " ").slice(0, cap) : "");
const finiteOf = (v, fb = 0) => (typeof v === "number" && Number.isFinite(v) ? v : fb);
const clampOf = (v, lo, hi, fb = lo) => Math.min(hi, Math.max(lo, finiteOf(v, fb)));
const countOf = (v) => Math.round(clampOf(v, 0, 1000000000));
const idOf = (v) => { const s = textOf(v, 128).trim(); return s && !/[\s/\\?#]/.test(s) ? s : ""; };
const rowsOf = (v, key = "id") => { // non-array/null-row/duplicate/missing-id sanitization
  const seen = new Set(); const out = [];
  for (const row of arrOf(v)) {
    if (!row || typeof row !== "object" || Array.isArray(row)) continue;
    const k = idOf(fieldOf(row, key));
    if (!k || seen.has(k)) continue; seen.add(k);
    out.push(row); if (out.length >= 500) break;
  }
  return out;
};
const tOf = (fn) => (typeof fn === "function"
  ? (s) => { try { const r = fn(s); return typeof r === "string" && r ? r.slice(0, 500) : textOf(s, 500); } catch (_) { return textOf(s, 500); } }
  : (s) => textOf(s, 500));
const fnOf = (fn) => (typeof fn === "function" ? fn : () => {});
const urlOf = (v) => { // scheme whitelist: unknown never opened raw
  const u = textOf(v, 2048).trim();
  return /^(https?:\/\/|tel:|mailto:)/i.test(u) ? u : "";
};
// double-tap guard: same action key inside the window is dropped
const lastTapAt = new Map();
const tapGuard = (key, ms = 600) => {
  const now = Date.now();
  if (now - (lastTapAt.get(key) || 0) < ms) return false;
  lastTapAt.set(key, now); return true;
};

export const GULF_COUNTRIES = Object.freeze(["SA", "AE", "KW", "QA", "BH", "OM"]);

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

// Bounded work: rendered UI strings are short; anything beyond the cap
// is returned untouched instead of running ~40 split/regex scans over a
// huge hostile string on every render.
const MAX_DIALECT_CHARS = 10000;

function rulePairsOf(rules) {
  // Sanitized rule rows: non-array/null/duplicate/malformed pairs skipped.
  const seen = new Set(); const out = [];
  for (const row of arrOf(rules)) {
    if (!Array.isArray(row) || row.length < 2) continue;
    const from = textOf(row[0], 200);
    const to = textOf(row[1], 200);
    if (!from || seen.has(from)) continue;
    seen.add(from); out.push([from, to]);
    if (out.length >= 500) break;
  }
  return out;
}

function applyRules(text, phrases, words) {
  // Placeholder-collision guard: strip the sentinel control char from the
  // input first, so crafted text containing it cannot be rewritten into
  // a protected brand name by the restore step below.
  let out = text.replace(/\u0001/g, "");
  const held = [];
  for (const name of PROTECTED) {
    if (out.includes(name)) { held.push(name); out = out.split(name).join("\u0001" + (held.length - 1) + "\u0001"); }
  }
  for (const [from, to] of rulePairsOf(phrases)) out = out.split(from).join(to);
  for (const [from, to] of rulePairsOf(words)) {
    // Optional attached prefix (و/ف/ب/ل) is preserved: وفابريكا -> ووكالة. // i18n-data: dialect translation map (dictionary data)
    const re = new RegExp("(^|[^\\u0600-\\u06FF])(و|ف|ب|ل)?" + from + "(?![\\u0600-\\u06FF])", "g"); // i18n-data: dialect translation map (dictionary data)
    out = out.replace(re, "$1$2" + to);
  }
  held.forEach((name, i) => { out = out.split("\u0001" + i + "\u0001").join(name); });
  return out;
}

// Country whitelist: only a short real string code is considered;
// unknown/malformed values (objects, symbols, huge strings whose String()
// used to throw or scan unboundedly) resolve to "" = neutral source.
export function dialectCountryOf(country) {
  if (typeof country !== "string" || country.length > 32) return "";
  const cc = country.trim().toUpperCase();
  return cc === "EG" || GULF_COUNTRIES.includes(cc) ? cc : "";
}

export function isGulfCountry(country) {
  return GULF_COUNTRIES.includes(dialectCountryOf(country));
}

export function dialectize(text, country) {
  if (typeof text !== "string" || !text) return text;
  if (text.length > MAX_DIALECT_CHARS) return text; // oversized: untouched
  const cc = dialectCountryOf(country);
  if (cc === "EG") return applyRules(text, EG_PHRASES, EG_WORDS);
  if (GULF_COUNTRIES.includes(cc)) return applyRules(text, GULF_PHRASES, GULF_WORDS);
  return text; // unknown country: neutral source, never guess a dialect
}
