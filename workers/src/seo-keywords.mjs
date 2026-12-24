// i18n-data: Arabic below is keyword/stopword data, not UI copy.
// Listing keyword mechanism: title/description/attrs/category/city ->
// normalized Arabic + English opening keywords, meta keywords and a
// search_blob for FTS. Pure logic, no I/O. Country isolation: caller
// passes only that country's category/city names; nothing here widens
// across countries. Direct classifieds only: no payment/shipping terms
// are ever synthesized.
//
// NOTE for integration: normalizeArabic/tokenize duplicate the folding
// rules of workers/src/logic.mjs so this slice is testable standalone;
// on merge, import from logic.mjs and delete the local copies.

const INVISIBLE = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u00ad\u034f\u061c\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufe00-\ufe0f\ufeff]/g;
const DIACRITICS = /[\u0610-\u061a\u0640\u064b-\u065f\u0670\u06d6-\u06dc\u06df-\u06e4\u06e7\u06e8\u06ea-\u06ed\u08e2]/g;

export function normalizeArabic(text) {
  if (typeof text !== 'string') return '';
  let s = text.slice(0, 100000).normalize('NFKC')
    .replace(INVISIBLE, '').replace(DIACRITICS, '');
  s = s.replace(/[\u0660-\u0669]/g, (d) => String(d.charCodeAt(0) - 0x660));
  s = s.replace(/[\u06f0-\u06f9]/g, (d) => String(d.charCodeAt(0) - 0x6f0));
  return s
    .replace(/[\u0623\u0625\u0622]/g, '\u0627') // أ إ آ -> ا
    .replace(/\u0649/g, '\u064a')               // ى -> ي
    .replace(/\u0629/g, '\u0647')               // ة -> ه
    .replace(/\u0624/g, '\u0648')               // ؤ -> و
    .replace(/\u0626/g, '\u064a')               // ئ -> ي
    .toLowerCase();
}

export function tokenize(text) {
  return normalizeArabic(text).split(/[^\p{L}\p{N}]+/u).filter(Boolean).slice(0, 1000);
}

const isArabic = (t) => /[\u0600-\u06ff]/.test(t);

// Stopwords carry no opening-keyword value (normalized forms).
const STOP = new Set([
  'في', 'من', 'الي', 'على', 'عن', 'مع', 'او', 'و', 'ما', 'لا', 'لم', 'لن',
  'هو', 'هي', 'هذا', 'هذه', 'ذلك', 'كل', 'اي', 'بعد', 'قبل', 'عند', 'لدى',
  'بين', 'غير', 'جدا', 'فقط', 'ايضا', 'تم', 'يتم', 'كون', 'ذو', 'ذات',
  'the', 'a', 'an', 'and', 'or', 'for', 'with', 'in', 'on', 'of', 'to',
  'is', 'are', 'at', 'by', 'from', 'this', 'that', 'it', 'as', 'be',
]);

// Bilingual classifieds dictionary layer: canonical concept -> ar/en
// surface forms. Keys are normalized. This is DATA (extend from the
// taxonomy seed), not translation of user text: a listing mentioning
// سيارة also becomes findable as "car" and vice versa.
export const CONCEPTS = [
  ['سياره', 'car'], ['سيارات', 'cars'], ['عقار', 'real estate'],
  ['شقه', 'apartment'], ['فيلا', 'villa'], ['ارض', 'land'],
  ['جوال', 'mobile phone'], ['هاتف', 'phone'], ['ايفون', 'iphone'],
  ['سامسونج', 'samsung'], ['لابتوب', 'laptop'], ['كمبيوتر', 'computer'],
  ['اثاث', 'furniture'], ['كنب', 'sofa'], ['طاوله', 'table'],
  ['وظيفه', 'job'], ['وظائف', 'jobs'], ['خدمات', 'services'],
  ['للبيع', 'for sale'], ['للايجار', 'for rent'], ['مستعمل', 'used'],
  ['جديد', 'new'], ['مطلوب', 'wanted'], ['سعر', 'price'],
  ['رخيص', 'cheap'], ['قابل للتفاوض', 'negotiable'],
  ['تويوتا', 'toyota'], ['هيونداي', 'hyundai'], ['نيسان', 'nissan'],
  ['كامري', 'camry'], ['كورولا', 'corolla'], ['النترا', 'elantra'],
  ['سوناتا', 'sonata'], ['باترول', 'patrol'], ['لاندكروزر', 'land cruiser'],
  ['غرفه', 'room'], ['حمام', 'bathroom'], ['مطبخ', 'kitchen'],
  ['مكيف', 'air conditioner'], ['ثلاجه', 'fridge'], ['غساله', 'washing machine'],
  ['تلفزيون', 'tv'], ['ساعه', 'watch'], ['ذهب', 'gold'],
  ['دراجه', 'bicycle'], ['دباب', 'motorcycle'], ['قارب', 'boat'],
  ['حيوانات', 'pets'], ['قطط', 'cats'], ['كلاب', 'dogs'],
  ['ملابس', 'clothes'], ['احذيه', 'shoes'], ['العاب', 'games'],
  ['بلايستيشن', 'playstation'], ['اكس بوكس', 'xbox'],
];
const AR_TO_EN = new Map(CONCEPTS);
const EN_TO_AR = new Map(CONCEPTS.map(([ar, en]) => [en, ar]));

// Attr keys whose values are personal/contact data: never keywords.
const PII_KEY = /(phone|mobile|whatsapp|email|contact|seller|owner|iban|national|passport|هاتف|جوال|واتساب|بريد)/i;

function flattenAttrs(attrs, out = [], depth = 0) {
  if (depth > 3 || out.length >= 60 || !attrs || typeof attrs !== 'object') return out;
  for (const [k, v] of Object.entries(attrs)) {
    if (out.length >= 60) break;
    if (PII_KEY.test(k)) continue;
    if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') {
      out.push([k, String(v)]);
    } else if (Array.isArray(v)) {
      for (const item of v.slice(0, 10)) {
        if (typeof item === 'string' || typeof item === 'number') out.push([k, String(item)]);
      }
    } else if (v && typeof v === 'object') flattenAttrs(v, out, depth + 1);
  }
  return out;
}

const uniq = (arr) => [...new Set(arr.filter(Boolean))];

/**
 * extractKeywords(listing) where listing = {title, description, attrs
 * (object or JSON string), categoryAr, categoryEn, cityAr, cityEn,
 * condition}. Returns opening keywords (title-first, the phrases a
 * buyer actually opens a search with), meta keywords and search_blob.
 */
export function extractKeywords(listing = {}) {
  const title = typeof listing.title === 'string' ? listing.title : '';
  const desc = typeof listing.description === 'string' ? listing.description : '';
  let attrs = listing.attrs ?? listing.attrs_json ?? {};
  if (typeof attrs === 'string') { try { attrs = JSON.parse(attrs); } catch { attrs = {}; } }
  const attrPairs = flattenAttrs(attrs);
  const attrText = attrPairs.map(([k, v]) => `${k} ${v}`).join(' ');
  const placeText = [listing.categoryAr, listing.categoryEn, listing.cityAr,
    listing.cityEn, listing.condition].filter((x) => typeof x === 'string').join(' ');

  const titleToks = tokenize(title).filter((t) => t.length >= 2 && !STOP.has(t));
  const bodyToks = tokenize(`${desc} ${attrText} ${placeText}`)
    .filter((t) => t.length >= 2 && !STOP.has(t));

  // Concept expansion both directions over title+body tokens and
  // two-word phrases (e.g. قابل للتفاوض / land cruiser).
  const allText = ` ${normalizeArabic(`${title} ${desc} ${attrText} ${placeText}`).replace(/[^\p{L}\p{N}]+/gu, ' ')} `;
  const expandedAr = []; const expandedEn = [];
  for (const [ar, en] of CONCEPTS) {
    if (allText.includes(` ${ar} `)) expandedEn.push(en);
    if (allText.includes(` ${en} `)) expandedAr.push(ar);
  }

  const ar = uniq([...titleToks.filter(isArabic), ...expandedAr,
    ...bodyToks.filter(isArabic)]).slice(0, 40);
  const en = uniq([...titleToks.filter((t) => !isArabic(t)), ...expandedEn,
    ...bodyToks.filter((t) => !isArabic(t))]).slice(0, 40);

  // Opening phrases: title as-is (normalized), title+city,
  // category+city — the query shapes buyers open with, ar and en.
  const openingAr = uniq([
    normalizeArabic(title).trim(),
    [listing.categoryAr, listing.cityAr].filter(Boolean).join(' '),
    [titleToks.filter(isArabic).slice(0, 4).join(' '), listing.cityAr].filter(Boolean).join(' '),
  ].map((s) => normalizeArabic(s).trim())).filter((s) => s.length >= 3).slice(0, 6);
  const openingEn = uniq([
    [listing.categoryEn, listing.cityEn].filter(Boolean).join(' '),
    [...en.slice(0, 3), listing.cityEn].filter(Boolean).join(' '),
  ].map((s) => s.toLowerCase().trim())).filter((s) => s.length >= 3).slice(0, 6);

  const searchBlob = uniq([...ar, ...en, ...openingAr, ...openingEn,
    ...tokenize(attrText)]).join(' ').slice(0, 4000);
  return {
    ar, en,
    openingPhrases: { ar: openingAr, en: openingEn },
    metaKeywords: uniq([...ar.slice(0, 10), ...en.slice(0, 10)]).join(', '),
    searchBlob,
  };
}
