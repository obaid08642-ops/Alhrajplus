// S32c buying agent (U-084/U-085): deterministic Arabic rule parser.
// No LLM, no AI key, no network: free text -> structured, editable
// search filters + honest match explanation. It never impersonates a
// seller, never sends a message, never promises availability/price,
// and degrades honestly (unmatched terms are reported, confidence is
// rule-count based, not a model score). Everything is free; earned
// referral coins are untouched. Country isolation is the caller's
// job: filters carry the resolved country and search stays in it.

export const BUYING_AGENT_DISCLOSURE = Object.freeze({
  is_ai_assisted: true,
  engine: 'deterministic_rules',
  llm_used: false,
  disclosure_ar: 'وكيل شراء آلي بقواعد عربية حتمية: يحول وصفك إلى فلاتر بحث قابلة للتعديل. ليس بائعًا، ولا يرسل رسائل نيابة عنك، ولا يعد بتوفر أو سعر.',
  disclosure_en: 'Automated buying agent using deterministic Arabic rules: it turns your description into editable search filters. It is not a seller, never messages on your behalf, and promises no availability or price.',
  degradation_ar: 'يعمل دون أي مفتاح ذكاء اصطناعي. ما لم تفهمه القواعد يظهر كلمات غير مطابقة بدل اختراع معنى.',
  degradation_en: 'Works with no AI key. Anything the rules do not understand is reported as unmatched instead of inventing meaning.',
});

const cleanText = (v, max = 500) => (typeof v === 'string'
  ? v.replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2060\ufeff]/g, '')
    .slice(0, max).trim() : '');

// Matching-only normalization (never shown back as the user's words):
// Arabic-Indic digits, diacritics/tatweel, alef/ya/ta-marbuta folding.
export function normalizeArabicForMatch(raw) {
  return cleanText(raw, 1000)
    .replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)))
    .replace(/[۰-۹]/g, (d) => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(d)))
    .replace(/[\u064b-\u0652\u0640]/g, '')
    .replace(/[إأآ]/g, 'ا').replace(/ى/g, 'ي').replace(/ة/g, 'ه')
    .replace(/ؤ/g, 'و').replace(/ئ/g, 'ي')
    .toLowerCase();
}

const WORD_NUMBERS = {
  واحد: 1, واحده: 1, اثنين: 2, اثنتين: 2, ثلاث: 3, ثلاثه: 3, اربع: 4,
  اربعه: 4, خمس: 5, خمسه: 5, ست: 6, سته: 6, سبع: 7, سبعه: 7,
  ثمان: 8, ثمانيه: 8, تسع: 9, تسعه: 9, عشر: 10, عشره: 10,
};
const numToken = (s) => {
  if (typeof s !== 'string') return null;
  const t = s.replace(/,/g, '').replace(/٬/g, '');
  if (/^\d+(\.\d+)?$/.test(t)) return Number(t);
  return Object.hasOwn(WORD_NUMBERS, t) ? WORD_NUMBERS[t] : null;
};
const multiplier = (unit) => {
  if (!unit) return 1;
  if (/^(الف|الاف|k)$/.test(unit)) return 1000;
  if (/^(مليون|ملايين)$/.test(unit)) return 1000000;
  return 1;
};

// Category/sector dictionary. Slugs are the taxonomy roots already in
// use (cars/phones/realestate/jobs/furniture/electronics).
const CATEGORIES = [
  ['cars', ['سياره', 'سيارات', 'عربيه', 'عربيات', 'مركبه', 'جيب', 'سيدان', 'هاتشباك', 'بيك اب', 'ونيت']],
  ['phones', ['جوال', 'جوالات', 'هاتف', 'هواتف', 'موبايل', 'ايفون', 'iphone', 'سامسونج', 'samsung']],
  ['realestate', ['شقه', 'شقق', 'فيلا', 'فلل', 'عقار', 'عقارات', 'ارض', 'دور', 'استوديو', 'دوبلكس', 'شاليه', 'محل تجاري']],
  ['jobs', ['وظيفه', 'وظائف', 'شغل', 'عمل في', 'توظيف']],
  ['furniture', ['كنب', 'كنبه', 'اثاث', 'طاوله', 'سرير', 'دولاب', 'مكتب خشبي']],
  ['electronics', ['لابتوب', 'كمبيوتر', 'تلفزيون', 'شاشه', 'ثلاجه', 'غساله', 'مكيف', 'بلايستيشن']],
];
const CITIES = [
  'الرياض', 'جده', 'مكه', 'المدينه', 'الدمام', 'الخبر', 'الظهران', 'الاحساء',
  'الطائف', 'تبوك', 'ابها', 'خميس مشيط', 'حائل', 'القصيم', 'بريده', 'ينبع',
  'دبي', 'ابوظبي', 'الشارقه', 'عجمان', 'الكويت', 'حولي', 'الدوحه', 'الريان',
  'المنامه', 'المحرق', 'مسقط', 'صلاله', 'القاهره', 'الجيزه', 'الاسكندريه',
  'المنصوره', 'طنطا', 'اسيوط', 'الاقصر', 'اسوان', 'بورسعيد', 'الاسماعيليه',
];
const STOP = new Set(['ابغى', 'ابغي', 'ابي', 'اريد', 'عايز', 'عاوز', 'بدي', 'ابحث', 'عن', 'في', 'من', 'الى', 'الي', 'مع', 'او', 'و', 'يكون', 'تكون', 'لها', 'له', 'بسعر', 'سعر', 'حدود', 'تقريبا', 'لو', 'سمحت', 'ممكن', 'عندك', 'متوفر', 'للبيع', 'شراء', 'اشتري', 'نظيفه', 'نظيف', 'حاله', 'جيده', 'ممتازه', 'افضل', 'احسن', 'رخيص', 'رخيصه', 'فاحدث', 'واحدث', 'بايع', 'احدث']);

/**
 * Parse free text into editable filters. Pure and deterministic:
 * same input -> same output, no randomness, no clock, no I/O.
 */
export function parseBuyingIntent(rawText, country) {
  const text = cleanText(rawText, 500);
  const cc = typeof country === 'string' && /^[A-Za-z]{2}$/.test(country.trim())
    ? country.trim().toUpperCase() : null;
  let norm = ` ${normalizeArabicForMatch(text)} `;
  const matched = [];
  const filters = {
    q: '', category: null, city_text: null, min_price: null,
    max_price: null, condition: null, year_min: null, year_max: null,
    kilometers_max: null, rooms_min: null, verified_only: false,
    photo_only: false, sort: 'newest',
  };
  const consume = (re, field, labelAr, apply) => {
    const m = norm.match(re);
    if (!m) return false;
    apply(m);
    matched.push({ field, label_ar: labelAr, span: m[0].trim().slice(0, 80) });
    norm = norm.replace(m[0], ' ');
    return true;
  };

  // Mileage first: "ممشى اقل من ١٠٠ الف" must not become a price.
  consume(/(?:ممشي|ممشى|عداد|كيلومترات|كم)\s*(?:اقل من|تحت|بحد اقصي|ما يتجاوز)?\s*([\d,]+|واحد|اثنين|ثلاث|اربع|خمس|ست|سبع|ثمان|تسع|عشر)\s*(الف|مليون)?\s*(?:كم|كيلو)?/,
    'kilometers_max', 'حد أقصى للممشى', (m) => {
      const n = numToken(m[1]);
      if (n !== null) filters.kilometers_max = Math.round(n * multiplier(m[2]));
    });
  // Rooms (real estate): "٣ غرف" / "ثلاث غرف".
  consume(/([\d]+|واحد|واحده|اثنين|ثلاث|ثلاثه|اربع|اربعه|خمس|خمسه|ست|سته|سبع|سبعه)\s*(?:غرف|غرفه|اوض|اوضه)/,
    'rooms_min', 'عدد غرف لا يقل عن', (m) => {
      const n = numToken(m[1]);
      if (n !== null && n >= 1 && n <= 30) filters.rooms_min = n;
    });
  // Year: "موديل 2020" / "من ٢٠١٩" / "2021 فأحدث".
  consume(/(?:موديل|سنه الصنع|صنع)\s*(19\d\d|20[0-4]\d)(?:\s*(?:فاحدث|واحدث))?/, 'year_min',
    'سنة صنع من', (m) => { filters.year_min = Number(m[1]); });
  if (filters.year_min === null) {
    consume(/(19\d\d|20[0-4]\d)\s*(?:فاحدث|واحدث|او احدث|\+)/, 'year_min',
      'سنة صنع من', (m) => { filters.year_min = Number(m[1]); });
  }
  // Price range then bounds. Amounts may carry الف/مليون multipliers.
  const AMT = '([\\d,]+(?:\\.\\d+)?)\\s*(الف|الاف|مليون|ملايين)?';
  consume(new RegExp(`بين\\s*${AMT}\\s*و\\s*${AMT}`), 'price_range',
    'نطاق سعر', (m) => {
      const a = numToken(m[1]) * multiplier(m[2]);
      const b = numToken(m[3]) * multiplier(m[4]);
      filters.min_price = Math.round(Math.min(a, b));
      filters.max_price = Math.round(Math.max(a, b));
    });
  if (filters.max_price === null) {
    consume(new RegExp(`(?:تحت|اقل من|بحد اقصي|لا يتجاوز|ما يزيد عن|حتي|لغايه|اقصي سعر)\\s*${AMT}`),
      'max_price', 'سعر لا يتجاوز', (m) => {
        filters.max_price = Math.round(numToken(m[1]) * multiplier(m[2]));
      });
  }
  if (filters.min_price === null) {
    consume(new RegExp(`(?:فوق|اكثر من|اعلي من|يبدا من|ابتداء من)\\s*${AMT}`),
      'min_price', 'سعر لا يقل عن', (m) => {
        filters.min_price = Math.round(numToken(m[1]) * multiplier(m[2]));
      });
  }
  if (filters.max_price === null && filters.min_price === null) {
    consume(new RegExp(`(?:ميزانيتي|ميزانيه|بحدود|حوالي)\\s*${AMT}`),
      'max_price', 'ميزانية تقريبية كحد أقصى', (m) => {
        filters.max_price = Math.round(numToken(m[1]) * multiplier(m[2]));
      });
  }
  // Category / sector (first dictionary hit wins; order is fixed).
  for (const [slug, words] of CATEGORIES) {
    const hit = words.find((w) => norm.includes(` ${w}`) || norm.includes(`${w} `));
    if (hit) {
      filters.category = slug;
      matched.push({ field: 'category', label_ar: 'الفئة', span: hit });
      norm = norm.replace(hit, ' ');
      break;
    }
  }
  // City as text (search has no city-name param; it rides in q and is
  // shown editable -- never silently mapped to a guessed location id).
  for (const city of CITIES) {
    if (norm.includes(city)) {
      filters.city_text = city;
      matched.push({ field: 'city_text', label_ar: 'المدينة (نص بحث)', span: city });
      norm = norm.replace(city, ' ');
      break;
    }
  }
  consume(/\b(جديد|جديده|كسر زيرو|بالكرتون)\b/, 'condition', 'الحالة: جديد',
    () => { filters.condition = 'new'; });
  if (filters.condition === null) {
    consume(/\b(مستعمل|مستعمله|استعمال)\b/, 'condition', 'الحالة: مستعمل',
      () => { filters.condition = 'used'; });
  }
  consume(/(بائع موثق|موثق|موثقه)/, 'verified_only', 'بائع موثق فقط',
    () => { filters.verified_only = true; });
  consume(/(بصور|مع صور|فيه صور)/, 'photo_only', 'بصور فقط',
    () => { filters.photo_only = true; });
  consume(/(الارخص|ارخص اولا|من الاقل سعرا)/, 'sort', 'الترتيب: الأرخص',
    () => { filters.sort = 'price_asc'; });
  if (filters.sort === 'newest') {
    consume(/(الاحدث|جديد النشر|اخر الاعلانات)/, 'sort', 'الترتيب: الأحدث',
      () => { filters.sort = 'newest'; });
  }
  // Remaining meaningful tokens become keyword search; the rest is
  // reported unmatched instead of being silently dropped or invented.
  const tokens = norm.split(/[^0-9a-z\u0600-\u06ff]+/)
    .map((t) => t.trim()).filter(Boolean);
  const keywords = [];
  const unmatched = [];
  for (const t of tokens) {
    if (STOP.has(t) || /^\d+$/.test(t)) { if (!STOP.has(t)) unmatched.push(t); continue; }
    if (t.length >= 2 && keywords.length < 8 && !keywords.includes(t)) keywords.push(t);
    else if (t.length >= 2) unmatched.push(t);
  }
  filters.q = [filters.city_text, ...keywords].filter(Boolean).join(' ').slice(0, 200);
  const sector = filters.category === 'cars' ? 'cars'
    : filters.category === 'jobs' ? 'jobs'
      : filters.category === 'realestate' ? 'realestate' : null;
  const warnings = [];
  if (sector === 'realestate' && cc === 'SA') {
    warnings.push({
      code: 'sa_realestate_regulated',
      label_ar: 'إعلانات العقار السعودية محجوبة حاليًا حتى اكتمال الامتثال التنظيمي؛ البحث قد لا يعرض نتائج منشورة.',
      label_en: 'Saudi real-estate ads are currently blocked until regulatory compliance completes; search may show no published results.',
    });
  }
  if (!matched.length && !keywords.length) {
    warnings.push({
      code: 'nothing_understood',
      label_ar: 'لم تفهم القواعد وصفك؛ عدّل الفلاتر يدويًا أو أعد الصياغة.',
      label_en: 'The rules did not understand your description; edit filters manually or rephrase.',
    });
  }
  return {
    disclosure: BUYING_AGENT_DISCLOSURE,
    country_code: cc,
    sector,
    filters,
    search_params: searchParamsFor(filters, cc),
    matched,
    keywords,
    unmatched_terms: unmatched.slice(0, 20),
    // Honest rule-count confidence, never a fake model probability.
    confidence: matched.length >= 3 ? 'high_rules'
      : matched.length >= 1 ? 'medium_rules' : 'low_rules',
    warnings,
    editable: true,
    free: true,
  };
}

/** Map structured filters to the real GET /api/listings params. */
export function searchParamsFor(filters, country) {
  const f = filters && typeof filters === 'object' ? filters : {};
  const p = {};
  const cc = typeof country === 'string' && /^[A-Za-z]{2}$/.test(country.trim())
    ? country.trim().toUpperCase() : null;
  if (cc) p.country_code = cc;
  if (typeof f.q === 'string' && f.q.trim()) p.q = f.q.trim().slice(0, 200);
  if (typeof f.category === 'string' && /^[a-z0-9_-]{1,64}$/.test(f.category)) {
    p.category = f.category;
  }
  // Browse price bounds are MINOR units (price_minor column): user
  // filters stay major, search_params convert by ISO exponent
  // (KW/BH/OM three digits, SA/AE/QA/EG two).
  const minorFactor = ['KW', 'BH', 'OM'].includes(cc) ? 1000 : 100;
  for (const k of ['min_price', 'max_price']) {
    if (typeof f[k] === 'number' && Number.isFinite(f[k]) && f[k] >= 0) {
      p[k] = Math.round(f[k] * minorFactor);
    }
  }
  if (f.verified_only === true) p.verified_only = 'true';
  if (f.photo_only === true) p.photo_only = 'true';
  if (['newest', 'price_asc', 'price_desc', 'popular'].includes(f.sort)) {
    p.sort = f.sort;
  }
  // Taxonomy filterable keys (backend/taxonomy.py): year/kilometers
  // for cars, rooms for real estate, condition across sectors.
  if (Number.isInteger(f.year_min)) p['cf[year][min]'] = f.year_min;
  if (Number.isInteger(f.year_max)) p['cf[year][max]'] = f.year_max;
  if (Number.isInteger(f.kilometers_max)) {
    p['cf[kilometers][max]'] = f.kilometers_max;
  }
  if (Number.isInteger(f.rooms_min)) p['cf[rooms][min]'] = f.rooms_min;
  if (f.condition === 'new' || f.condition === 'used') {
    p['cf[condition]'] = f.condition;
  }
  return p;
}

/** Validate client-edited filters before compare/draft use. */
export function cleanEditedFilters(raw) {
  const f = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const intOrNull = (v, lo, hi) => (typeof v === 'number'
    && Number.isFinite(v) && v >= lo && v <= hi ? Math.round(v) : null);
  const out = {
    q: cleanText(f.q, 200),
    category: typeof f.category === 'string'
      && /^[a-z0-9_-]{1,64}$/.test(f.category) ? f.category : null,
    city_text: cleanText(f.city_text, 60) || null,
    min_price: intOrNull(f.min_price, 0, 1e12),
    max_price: intOrNull(f.max_price, 0, 1e12),
    condition: f.condition === 'new' || f.condition === 'used'
      ? f.condition : null,
    year_min: intOrNull(f.year_min, 1920, 2100),
    year_max: intOrNull(f.year_max, 1920, 2100),
    kilometers_max: intOrNull(f.kilometers_max, 0, 5000000),
    rooms_min: intOrNull(f.rooms_min, 1, 50),
    verified_only: f.verified_only === true,
    photo_only: f.photo_only === true,
    sort: ['newest', 'price_asc', 'price_desc', 'popular'].includes(f.sort)
      ? f.sort : 'newest',
  };
  if (out.min_price !== null && out.max_price !== null
      && out.min_price > out.max_price) {
    [out.min_price, out.max_price] = [out.max_price, out.min_price];
  }
  return out;
}

// --- Sector depth (U-085), all free, no paid integration ------------

export const CAR_CHECKLIST = Object.freeze([
  ['papers_vin', 'مطابقة الأوراق ورقم الهيكل مع البائع', 'Papers and VIN match the seller'],
  ['engine', 'تشغيل المحرك دون أصوات أو دخان غير طبيعي', 'Engine starts without abnormal noise or smoke'],
  ['gearbox', 'ناقل الحركة سلس في كل الغيارات', 'Gearbox shifts smoothly'],
  ['body_paint', 'الهيكل والدهان والحوادث الظاهرة', 'Body, paint and visible accident damage'],
  ['tyres_brakes', 'الإطارات والفرامل آمنة', 'Tyres and brakes safe'],
  ['ac_electrics', 'المكيف والكهرباء والعدادات تعمل', 'AC, electrics and gauges work'],
  ['odometer', 'قراءة العداد متسقة مع الحالة والصيانة المعلنة', 'Odometer consistent with condition and declared service'],
  ['test_drive', 'تجربة قيادة في مكان آمن قبل أي دفع', 'Test drive somewhere safe before any payment'],
].map(([key, label_ar, label_en]) => Object.freeze({ key, label_ar, label_en })));

// Seller-declared history keys already in taxonomy attrs. Declared by
// the seller, NEVER officially verified (no VIN/history provider).
export const CAR_DECLARED_HISTORY_KEYS = Object.freeze([
  'accident_history', 'service_history', 'repair_history',
  'inspection_status', 'paint_status', 'ownership', 'kilometers',
  'year', 'transmission', 'fuel_type',
]);

export function carDeclaredHistory(attrs) {
  const a = attrs && typeof attrs === 'object' && !Array.isArray(attrs)
    ? attrs : {};
  const declared = {};
  for (const k of CAR_DECLARED_HISTORY_KEYS) {
    const v = a[k];
    if (typeof v === 'string' && v.trim()) declared[k] = cleanText(v, 120);
    else if (typeof v === 'number' && Number.isFinite(v)) declared[k] = v;
  }
  return {
    declared,
    source: 'seller_declared',
    officially_verified: false,
    label_ar: 'تاريخ معلن من البائع — غير موثق رسميًا، تحقق بنفسك قبل الشراء',
    label_en: 'Seller-declared history — not officially verified; check it yourself before buying',
  };
}

// Job screening-question templates. Screening itself already exists
// (max 2 questions, saved via PUT /listings/{id}/screening-questions);
// these are free starting points the employer edits before saving.
export const SCREENING_TEMPLATES = Object.freeze([
  { id: 'experience_years', sector: 'general',
    label_ar: 'سنوات الخبرة', label_en: 'Years of experience',
    question_ar: 'كم سنة خبرة لديك في هذا المجال؟ اذكر أحدث جهة عمل.',
    question_en: 'How many years of experience do you have in this field? Name your most recent employer.' },
  { id: 'availability', sector: 'general',
    label_ar: 'موعد المباشرة', label_en: 'Start availability',
    question_ar: 'متى تستطيع مباشرة العمل؟ وهل لديك التزامات حالية؟',
    question_en: 'When can you start, and do you have current commitments?' },
  { id: 'work_location', sector: 'general',
    label_ar: 'مكان العمل', label_en: 'Work location',
    question_ar: 'هل تستطيع العمل في مدينة الوظيفة المعلنة؟',
    question_en: 'Can you work in the advertised job city?' },
  { id: 'driving_licence', sector: 'transport',
    label_ar: 'رخصة قيادة', label_en: 'Driving licence',
    question_ar: 'هل لديك رخصة قيادة سارية؟ ما نوعها وتاريخ انتهائها؟',
    question_en: 'Do you hold a valid driving licence? What type and expiry?' },
  { id: 'shift_work', sector: 'retail_hospitality',
    label_ar: 'عمل بنظام الورديات', label_en: 'Shift work',
    question_ar: 'هل يناسبك العمل بنظام الورديات بما فيها عطلة نهاية الأسبوع؟',
    question_en: 'Are you available for shift work including weekends?' },
  { id: 'portfolio', sector: 'creative_tech',
    label_ar: 'أعمال سابقة', label_en: 'Previous work',
    question_ar: 'شارك رابطًا أو وصفًا لأحدث عمل مشابه أنجزته.',
    question_en: 'Share a link or description of your most recent similar work.' },
].map((t) => Object.freeze(t)));

export function sectorPanel(sector, country, env) {
  const cc = typeof country === 'string' && /^[A-Za-z]{2}$/.test(country.trim())
    ? country.trim().toUpperCase() : null;
  if (sector === 'cars') {
    return {
      sector, country_code: cc, free: true,
      checklist: CAR_CHECKLIST,
      declared_history: carDeclaredHistory(null),
      note_ar: 'قائمة فحص للمعاينة بنفسك؛ لا يوجد تكامل فحص أو تاريخ رسمي مدفوع أو مجاني هنا.',
      note_en: 'A checklist for inspecting it yourself; no official inspection/history integration exists here.',
    };
  }
  if (sector === 'jobs') {
    return {
      sector, country_code: cc, free: true,
      screening_templates: SCREENING_TEMPLATES,
      screening_max_questions: 2,
      note_ar: 'قوالب أسئلة فرز مجانية يحررها صاحب العمل قبل الحفظ؛ الحفظ عبر مسار أسئلة الفرز الموجود (حد أقصى سؤالان).',
      note_en: 'Free screening-question templates the employer edits before saving via the existing screening route (max 2 questions).',
    };
  }
  if (sector === 'realestate') {
    const saBlocked = cc === 'SA'
      && !(env && env.SA_REAL_ESTATE_REGA_COMPLIANT === 'true');
    return {
      sector, country_code: cc, free: true,
      sa_regulated_blocked: saBlocked,
      checklist: [
        { key: 'deed_contract', label_ar: 'الصك أو العقد مطابق للعقار والمالك', label_en: 'Deed/contract matches property and owner' },
        { key: 'rooms_area', label_ar: 'الغرف والمساحة مطابقة للإعلان', label_en: 'Rooms and area match the listing' },
        { key: 'utilities', label_ar: 'الماء والكهرباء والصرف تعمل', label_en: 'Water, electricity and drainage work' },
        { key: 'licence_declared', label_ar: 'رقم ترخيص المعلن إن وجد — معلن منه لا موثق رسميًا هنا', label_en: 'Advertiser licence number if shown — declared, not officially verified here' },
      ],
      note_ar: saBlocked
        ? 'العقار السعودي يبقى محجوبًا قانونيًا حتى اكتمال الامتثال وزرع علم المالك؛ لا ادعاء ترخيص.'
        : 'عمق عقاري عام بلا ادعاء ترخيص؛ تحقق من ترخيص المعلن عبر القنوات الرسمية في بلدك.',
      note_en: saBlocked
        ? 'Saudi real estate stays legally blocked until compliance completes and the owner plants the flag; no licence claim.'
        : 'General real-estate depth with no licence claim; verify the advertiser licence via official channels in your country.',
    };
  }
  return null;
}

/**
 * Deterministic comparison of real listing rows against the filters.
 * Scores are transparent rule points with reasons, never a verdict
 * that a listing is "best" or safe.
 */
export function compareListings(items, filters) {
  const f = cleanEditedFilters(filters);
  const rows = (Array.isArray(items) ? items : []).slice(0, 4)
    .filter((i) => i && typeof i === 'object');
  const prices = rows.map((r) => (typeof r.price === 'number'
    && Number.isFinite(r.price) && r.price > 0 ? r.price : null))
    .filter((p) => p !== null);
  const minPrice = prices.length ? Math.min(...prices) : null;
  return rows.map((r) => {
    const reasons = [];
    let score = 0;
    const price = typeof r.price === 'number' && Number.isFinite(r.price)
      ? r.price : null;
    if (price !== null && f.max_price !== null) {
      if (price <= f.max_price) { score += 2; reasons.push('within_budget'); }
      else reasons.push('over_budget');
    }
    if (price !== null && minPrice !== null && price === minPrice
        && prices.length > 1) { score += 1; reasons.push('lowest_price_in_set'); }
    const attrs = r.attrs && typeof r.attrs === 'object' ? r.attrs : {};
    const year = typeof attrs.year === 'number' ? attrs.year
      : /^\d{4}$/.test(String(attrs.year || '')) ? Number(attrs.year) : null;
    if (f.year_min !== null && year !== null) {
      if (year >= f.year_min) { score += 1; reasons.push('year_matches'); }
      else reasons.push('year_below_requested');
    }
    const km = typeof attrs.kilometers === 'number' ? attrs.kilometers : null;
    if (f.kilometers_max !== null && km !== null) {
      if (km <= f.kilometers_max) { score += 1; reasons.push('mileage_matches'); }
      else reasons.push('mileage_above_requested');
    }
    const rooms = typeof attrs.rooms === 'number' ? attrs.rooms : null;
    if (f.rooms_min !== null && rooms !== null) {
      if (rooms >= f.rooms_min) { score += 1; reasons.push('rooms_match'); }
      else reasons.push('rooms_below_requested');
    }
    return {
      id: typeof r.id === 'string' ? r.id : null,
      title: cleanText(r.title, 200),
      price, currency_code: cleanText(r.currency_code, 8) || null,
      city: cleanText(r.city, 100) || null,
      status: cleanText(r.status, 32) || null,
      attrs: Object.fromEntries(Object.entries(attrs)
        .filter(([k, v]) => /^[a-z0-9_]{1,48}$/.test(k)
          && (typeof v === 'string' || typeof v === 'number'))
        .slice(0, 30)
        .map(([k, v]) => [k, typeof v === 'string' ? cleanText(v, 120) : v])),
      rule_score: score,
      reasons,
      declared_history: r.category === 'cars'
        ? carDeclaredHistory(attrs) : undefined,
    };
  }).sort((a, b) => b.rule_score - a.rule_score);
}

/**
 * Seller-message DRAFT only. auto_send is always false; the user
 * reviews/edits and sends it themselves through normal chat. No
 * impersonation, no price/availability promise, no off-platform push.
 */
export function draftSellerMessage(input) {
  const i = input && typeof input === 'object' ? input : {};
  const title = cleanText(i.listing_title, 160);
  const f = cleanEditedFilters(i.filters);
  const questions = [];
  if (i.sector === 'cars' || f.category === 'cars') {
    questions.push('هل سجل الحوادث والصيانة المعلن في الإعلان ما زال دقيقًا؟',
      'هل يمكن معاينة السيارة وتجربتها في مكان آمن؟');
  } else if (i.sector === 'realestate' || f.category === 'realestate') {
    questions.push('هل يمكن معاينة العقار؟ وهل بيانات الصك أو العقد متاحة للاطلاع عند المعاينة؟');
  } else if (i.sector === 'jobs' || f.category === 'jobs') {
    questions.push('هل الوظيفة ما زالت شاغرة؟ وما الخطوة التالية للتقديم؟');
  } else {
    questions.push('هل السلعة ما زالت متوفرة؟ وهل يمكن معاينتها قبل الشراء؟');
  }
  if (f.max_price !== null) {
    questions.push(`ميزانيتي بحدود ${f.max_price}؛ هل السعر المعلن نهائي أم قابل للتفاوض؟`);
  }
  const draft = [
    'السلام عليكم،',
    title ? `أستفسر عن إعلانك: «${title}».` : 'أستفسر عن إعلانك.',
    ...questions,
    'شكرًا لك.',
  ].join('\n');
  return {
    draft_ar: draft,
    auto_send: false,
    sent: false,
    disclosure: BUYING_AGENT_DISCLOSURE,
    note_ar: 'مسودة فقط: راجعها وعدّلها وأرسلها بنفسك من المحادثة. لن تُرسل تلقائيًا.',
    note_en: 'Draft only: review, edit and send it yourself from chat. It is never sent automatically.',
  };
}
