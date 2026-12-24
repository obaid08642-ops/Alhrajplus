// i18n-data: Arabic below is keyword/stopword data, not UI copy.
// Canonical listing keyword mechanism (reconciled 2026-12-24 from the
// #537 batch29 implementation and the watch-2222 seo-next slice, which
// collided at this path with different shapes). ONE file, union of both:
//  - input accepts BOTH shapes: categoryAr/cityAr/attrs_json (#537) and
//    categoryNameAr/cityNameAr/attrsJson (seo-next callers phase7-seo.ts).
//  - ar/en = ranked opening phrases + tokens from REAL listing material
//    only (seo-next rule: no invented English; ar-only listing => en []).
//  - CONCEPTS bilingual expansion (#537) feeds searchBlob/metaKeywords
//    and expandedAr/expandedEn ONLY, never ar/en, so no caller can claim
//    an English alternate the listing does not contain.
//  - PII: attr keys matching PII_KEY are dropped in cleanAttrs (both
//    slices' contract); long digit runs (phone-like) never enter
//    searchBlob/metaKeywords. Country isolation: caller passes only that
//    country's category/city names; nothing widens across countries.
//  - Direct classifieds only: no payment/escrow/shipping/guarantee terms
//    are synthesized. normalizeArabic/tokenize re-exported from
//    logic.mjs (deletes #537's local duplicates, per its own NOTE).
import { normalizeArabic, tokenize } from './logic.mjs';
export { normalizeArabic, tokenize };

const AR_STOP = new Set(('في من الى على عن مع ان ما لا لم لن هو هي هذا هذه ذلك التي الذي كان يكون ' +
  'عند لدى بين غير كل ايضا فقط جدا اكثر اقل بعد قبل تحت فوق عندي لديه لديها به بها له لها فيه فيها ' +
  'او ام بل لكن حتى اذا لو كما كي لكي ثم قد لقد سوف يتم تم يكون تكون ذات نفس نحو خلال ضد حول دون ' +
  'البيع للبيع شراء اشتري بيع مطلوب عرض عروض سعر الاسعار جديد جديدة مستعمل مستعمله حاله حالة ممتازة ' +
  'للتواصل تواصل اتصل واتساب جوال رقم').split(/\s+/).map((w) => normalizeArabic(w)));
const EN_STOP = new Set(('the a an and or of in on at for to with by from is are was were be been ' +
  'this that it its as at sale sell selling buy buying wanted price cheap best new used good ' +
  'condition contact call whatsapp phone number please').split(/\s+/));

const PII_KEY = /(phone|mobile|whatsapp|email|contact|seller|owner|iban|national|passport|\u0647\u0627\u062a\u0641|\u062c\u0648\u0627\u0644|\u0648\u0627\u062a\u0633\u0627\u0628|\u0628\u0631\u064a\u062f)/i;
const clean = (v, max = 500) => (typeof v === 'string'
  ? v.replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069\ufeff]/g, ' ')
      .replace(/\s+/g, ' ').trim().slice(0, max)
  : '');
const hasArabic = (s) => /[\u0600-\u06ff]/.test(s);
const hasLatin = (s) => /[A-Za-z]{2,}/.test(s);

// Attrs arrive as a parsed object or a JSON string (attrs_json column).
// Bounded hard: at most 24 entries, scalar values only, short strings.
export function cleanAttrs(raw) {
  // Already-cleaned [{key, value}] arrays pass through re-bounded.
  if (Array.isArray(raw)) {
    return raw.slice(0, 24)
      .filter((a) => a && typeof a === 'object')
      .map((a) => ({ key: clean(a.key, 64), value: clean(a.value, 120) }))
      .filter((a) => a.key && a.value && !PII_KEY.test(a.key));
  }
  let obj = raw;
  if (typeof raw === 'string') {
    if (raw.length > 20000) return [];
    try { obj = JSON.parse(raw); } catch { return []; }
  }
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return [];
  const out = [];
  for (const [k, v] of Object.entries(obj).slice(0, 24)) {
    const key = clean(k, 64);
    if (!key || PII_KEY.test(key) || key === '__proto__' || key === 'constructor' || key === 'prototype') continue;
    let value = '';
    if (typeof v === 'string') value = clean(v, 120);
    else if (typeof v === 'number' && Number.isFinite(v)) value = String(v).slice(0, 32);
    else if (typeof v === 'boolean') value = v ? 'yes' : 'no';
    else continue;
    if (value) out.push({ key, value });
  }
  return out;
}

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

function tokens(text, lang) {
  const norm = lang === 'ar' ? normalizeArabic(text) : text.toLowerCase();
  return norm.split(/[^\p{L}\p{N}]+/u).filter((t) =>
    t.length >= (lang === 'ar' ? 2 : 3) && t.length <= 40 &&
    !/^\d+$/.test(t) &&
    (lang === 'ar' ? hasArabic(t) && !AR_STOP.has(t) : /^[a-z][a-z0-9-]*$/.test(t) && !EN_STOP.has(t)));
}

// Ranked keyword phrases: multi-word opening phrases first (what people
// actually type: "<thing> للبيع في <city>", "<category> <city>"), then
// single tokens by frequency across title (x3) + attrs (x2) + desc (x1).
export function extractKeywords(input = {}) {
  const title = clean(input.title, 300);
  const description = clean(input.description, 2000);
  const categoryAr = clean(input.categoryNameAr ?? input.categoryAr, 120);
  const categoryEn = clean(input.categoryNameEn ?? input.categoryEn, 120);
  const cityAr = clean(input.cityNameAr ?? input.cityAr, 120);
  const cityEn = clean(input.cityNameEn ?? input.cityEn, 120);
  const attrs = cleanAttrs(input.attrs ?? input.attrsJson ?? input.attrs_json);

  const score = { ar: new Map(), en: new Map() };
  const add = (lang, text, weight) => {
    for (const t of tokens(text, lang)) score[lang].set(t, (score[lang].get(t) ?? 0) + weight);
  };
  add('ar', title, 3); add('en', title, 3);
  add('ar', description, 1); add('en', description, 1);
  for (const a of attrs) {
    add('ar', a.value, 2); add('en', a.value, 2);
    add('en', a.key.replace(/[_-]+/g, ' '), 1);
  }
  const ranked = (lang) => [...score[lang].entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([t]) => t).slice(0, 14);

  const arPhrases = [];
  const enPhrases = [];
  const titleAr = hasArabic(title) ? title : '';
  const titleEn = hasLatin(title) ? title : '';
  if (titleAr && cityAr) arPhrases.push(`${titleAr} للبيع في ${cityAr}`);
  if (categoryAr && cityAr) arPhrases.push(`${categoryAr} للبيع في ${cityAr}`);
  if (titleAr && categoryAr) arPhrases.push(`${titleAr} ${categoryAr}`);
  if (titleEn && cityEn) enPhrases.push(`${titleEn} for sale in ${cityEn}`);
  if (categoryEn && cityEn) enPhrases.push(`${categoryEn} for sale in ${cityEn}`);
  if (titleEn && categoryEn) enPhrases.push(`${titleEn} ${categoryEn}`);

  const dedupe = (list) => [...new Set(list.map((s) => s.trim()).filter(Boolean))].slice(0, 20);
  const ar = dedupe([...arPhrases, ...ranked('ar')]);
  const en = dedupe([...enPhrases, ...ranked('en')]);

  // Composed <title>: opening phrase first, then category/city context,
  // capped like a search-result title. Falls back to the raw title.
  const seoTitleAr = clean([titleAr || title, cityAr ? `للبيع في ${cityAr}` : '',
    categoryAr && categoryAr !== titleAr ? categoryAr : ''].filter(Boolean).join(' | '), 160) || title;
  const seoTitleEn = (titleEn || categoryEn)
    ? clean([titleEn || categoryEn, cityEn ? `for sale in ${cityEn}` : '',
        categoryEn && categoryEn !== titleEn ? categoryEn : ''].filter(Boolean).join(' | '), 160)
    : '';
  // Meta description: seller text first; only when it is missing/short do
  // we compose one from real fields (never invented claims/prices here).
  const descAr = description.length >= 50 ? clean(description, 300)
    : clean([titleAr || title, categoryAr, cityAr ? `في ${cityAr}` : '', description]
        .filter(Boolean).join(' — '), 300);
  // #537 concept expansion over title+desc+attrs+place (normalized),
  // both directions; feeds searchBlob/meta only (see header).
  const placeText = [categoryAr, categoryEn, cityAr, cityEn,
    clean(input.condition, 64)].filter(Boolean).join(' ');
  const attrText = attrs.map((a) => `${a.key} ${a.value}`).join(' ');
  const allText = ` ${normalizeArabic(`${title} ${description} ${attrText} ${placeText}`).replace(/[^\p{L}\p{N}]+/gu, ' ')} `;
  const expandedAr = []; const expandedEn = [];
  for (const [arC, enC] of CONCEPTS) {
    if (allText.includes(` ${arC} `)) expandedEn.push(enC);
    if (allText.includes(` ${enC} `)) expandedAr.push(arC);
  }
  const noPiiDigits = (t) => !/^\d{7,}$/.test(t);
  const searchBlob = [...new Set([...ar, ...en, ...expandedAr, ...expandedEn,
    ...tokenize(attrText).filter(noPiiDigits)])].join(' ').slice(0, 4000);
  const metaKeywords = [...new Set([...ar.slice(0, 10), ...en.slice(0, 10),
    ...expandedEn.slice(0, 5)])].filter(noPiiDigits).join(', ');
  return { ar, en, attrs, seoTitleAr, seoTitleEn, metaDescriptionAr: descAr,
    openingAr: arPhrases[0] ?? '', openingEn: enPhrases[0] ?? '',
    openingPhrases: { ar: arPhrases, en: enPhrases },
    expandedAr, expandedEn, metaKeywords, searchBlob };
}
