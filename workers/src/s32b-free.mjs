// S32b free growth (U-082/U-083) pure logic — Workers port of
// backend/free_growth.py + the S32b-expanded novel2 inspection
// templates. Workers/D1 is the source of truth; the Python module is
// the retired mirror. Everything here is completely free: no plan,
// subscription, fee or coin cost exists on any of these surfaces and
// earned referral coins are untouched.
//
// Honesty rules carried over exactly: a giveaway label only for an
// intentional labelled zero, meeting points are suggested public
// place TYPES (never verified places, never a protection claim).

const isRecord = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const cleanText = (v, max) => (typeof v === 'string'
  ? v.replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2060\ufeff]/g, '')
    .replace(/\s+/g, ' ').trim().slice(0, max)
  : '');

// ---------------------------------------------------------------- entities
export const ENTITY_KINDS = Object.freeze(['showroom', 'agency', 'store']);
export const ENTITY_ROLES = Object.freeze(['owner', 'manager', 'member']);
export const ENTITY_MAX_PER_USER = 3; // per country, anti-spam
export const ENTITY_MAX_MEMBERS = 50;
export const ENTITY_CATEGORIES_MAX = 8;
// Fields that must never appear on an entity: it is free, forever.
export const ENTITY_FORBIDDEN_FIELDS = Object.freeze([
  'plan', 'subscription', 'price', 'fee', 'billing', 'paid_until', 'trial',
]);

/** Normalized entity fields or { ok:false, code }. categoryKeys, when
 *  given (a Set/array of the country's category slugs), bounds the
 *  declared categories; an empty/absent set means "not checked here"
 *  (the route checks against D1 and fails closed). */
export function validateEntity(raw, categoryKeys) {
  if (!isRecord(raw)) return { ok: false, code: 'entity_invalid' };
  for (const field of ENTITY_FORBIDDEN_FIELDS) {
    const v = raw[field];
    if (v !== undefined && v !== null && v !== '' && v !== false) {
      return { ok: false, code: 'entity_free_only' };
    }
  }
  const kind = typeof raw.kind === 'string'
    ? raw.kind.trim().toLowerCase() : '';
  if (!ENTITY_KINDS.includes(kind)) {
    return { ok: false, code: 'entity_kind_invalid' };
  }
  const name = cleanText(raw.name, 100);
  if (name.length < 3) return { ok: false, code: 'entity_name_required' };
  const description = typeof raw.description === 'string'
    ? raw.description
      .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2060\ufeff]/g, '')
      .trim().slice(0, 1000)
    : '';
  const city = cleanText(raw.city, 80) || null;
  const keys = categoryKeys instanceof Set
    ? categoryKeys
    : Array.isArray(categoryKeys) ? new Set(categoryKeys) : null;
  const categories = [];
  const rawCats = Array.isArray(raw.categories) ? raw.categories : [];
  if (rawCats.length > 32) {
    return { ok: false, code: 'entity_categories_too_many' };
  }
  for (const c of rawCats) {
    const key = typeof c === 'string' ? c.trim().toLowerCase() : '';
    if (!key || categories.includes(key)) continue;
    if (keys && keys.size > 0 && !keys.has(key)) {
      return { ok: false, code: 'entity_category_invalid' };
    }
    categories.push(key);
  }
  if (categories.length > ENTITY_CATEGORIES_MAX) {
    return { ok: false, code: 'entity_categories_too_many' };
  }
  return {
    ok: true,
    fields: { kind, name, description, city, categories },
  };
}

/** Role matrix. Owner: everything. Manager: edit + invite/remove
 *  members + attach. Member: attach own listings (+ leave, handled
 *  as self-remove in the route). */
const ENTITY_MATRIX = {
  owner: new Set(['edit', 'invite', 'remove_member', 'set_role',
    'attach', 'audit', 'delete']),
  manager: new Set(['edit', 'invite', 'remove_member', 'attach', 'audit']),
  member: new Set(['attach']),
};
export function entityCan(role, action) {
  return ENTITY_MATRIX[role]?.has(action) === true;
}

export function entityPublicView(row, counts = {}) {
  const r = isRecord(row) ? row : {};
  let categories = [];
  if (Array.isArray(r.categories)) categories = r.categories;
  else if (typeof r.categories_json === 'string') {
    try {
      const parsed = JSON.parse(r.categories_json);
      if (Array.isArray(parsed)) {
        categories = parsed.filter((c) => typeof c === 'string').slice(0, 8);
      }
    } catch { categories = []; }
  }
  const count = (v) => (Number.isSafeInteger(v) && v >= 0 ? v : 0);
  return {
    id: r.id ?? null,
    slug: r.slug ?? null,
    kind: r.kind ?? null,
    name: r.name ?? null,
    description: typeof r.description === 'string' ? r.description : '',
    city: r.city ?? null,
    categories,
    country_code: r.country_code ?? null,
    owner_id: r.owner_id ?? null,
    status: r.status ?? 'active',
    member_count: count(counts.member_count),
    listing_count: count(counts.listing_count),
    created_at: r.created_at ?? null,
    // Explicit, machine-readable: no subscription/payment exists.
    free: true,
    subscription: null,
  };
}

/** URL slug from an entity name: latin/digit tokens only; an
 *  Arabic-only name yields '' and the route falls back to an
 *  id-derived slug (never a fabricated transliteration). */
export function entitySlug(name) {
  const s = typeof name === 'string' ? name.toLowerCase() : '';
  return s.replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 80)
    .replace(/-+$/g, '');
}

// ---------------------------------------------------------------- giveaway
export const GIVEAWAY_KINDS = Object.freeze(['giveaway', 'reuse', 'donation']);
export const GIVEAWAY_CONDITIONS = Object.freeze([
  'new', 'like_new', 'good', 'used', 'needs_repair',
]);
// Categories where a zero-price giveaway is not a thing: jobs/services
// are work, real estate / cars carry transfer law, auctions bid.
export const GIVEAWAY_BLOCKED_CATEGORIES = Object.freeze([
  'jobs', 'services', 'realestate', 'cars', 'auctions',
  'tickets_events', 'livestock', 'food',
]);
export const GIVEAWAY_MAX_ACTIVE_PER_USER = 10; // per country
export const GIVEAWAY_MAX_CLAIMS_PER_MONTH = 3; // accepted, anti-hoarding
export const GIVEAWAY_RELIST_BLOCK_DAYS = 90;

// Money-demand phrasing inside a "free" listing = bait. Deliberately
// narrow (explicit demand), so honest descriptions pass. Exact port
// of the Python regex.
const MONEY_DEMAND_RE =
  /(مقابل\s*(مبلغ|فلوس|مال|رسوم)|ادفع|حوّل\s*لي|حول\s*لي|سعر\s*البيع|للبيع\s*بـ|pay\s+me|send\s+money|for\s+sale\s+for)/i;

/** Normalized giveaway block or { ok:false, code }. The giver must
 *  pledge no-resale terms for the recipient; the caller forces the
 *  intentional labelled zero (price_type='free', price_minor=0). */
export function validateGiveaway(raw, category, title = '', description = '') {
  if (!isRecord(raw)) return { ok: false, code: 'giveaway_invalid' };
  const cat = typeof category === 'string'
    ? category.trim().toLowerCase() : '';
  if (GIVEAWAY_BLOCKED_CATEGORIES.includes(cat)) {
    return { ok: false, code: 'giveaway_category_not_allowed' };
  }
  const kind = typeof raw.kind === 'string' && raw.kind.trim()
    ? raw.kind.trim().toLowerCase() : 'giveaway';
  if (!GIVEAWAY_KINDS.includes(kind)) {
    return { ok: false, code: 'giveaway_kind_invalid' };
  }
  const condition = typeof raw.condition === 'string'
    ? raw.condition.trim().toLowerCase() : '';
  if (!GIVEAWAY_CONDITIONS.includes(condition)) {
    return { ok: false, code: 'giveaway_condition_required' };
  }
  if (raw.no_resale_pledge !== true) {
    return { ok: false, code: 'giveaway_pledge_required' };
  }
  const text = `${typeof title === 'string' ? title : ''}\n${
    typeof description === 'string' ? description : ''}`;
  if (MONEY_DEMAND_RE.test(text)) {
    return { ok: false, code: 'giveaway_money_demand' };
  }
  return {
    ok: true,
    fields: {
      kind,
      condition,
      pickup_only: raw.pickup_only !== false,
      no_resale_pledge: true,
      state: 'available',
    },
  };
}

/** Labelled intentional-zero block for cards/detail, or null. Only a
 *  stored 0068 giveaway row (kind + free price type + zero minor)
 *  earns the label; a legacy missing/symbolic price never does. */
export function giveawayPublicBlock(row) {
  const r = isRecord(row) ? row : {};
  const kind = r.giveaway_kind;
  if (!GIVEAWAY_KINDS.includes(kind)) return null;
  if (r.price_type !== 'free') return null;
  if (!(r.price_minor === 0 || r.price_minor === null
        || r.price_minor === undefined)) return null;
  return {
    kind,
    condition: GIVEAWAY_CONDITIONS.includes(r.giveaway_condition)
      ? r.giveaway_condition : null,
    pickup_only: true,
    state: r.giveaway_state === 'claimed' ? 'claimed' : 'available',
    intentional_zero_price: true,
  };
}

export function normalizeTitle(text) {
  const s = typeof text === 'string' ? text : '';
  return s
    .replace(/[\u064b-\u065f\u0670\u0640]/g, '')
    .replace(/[أإآٱ]/g, 'ا').replace(/ى/g, 'ي').replace(/ة/g, 'ه')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .replace(/\s+/g, ' ').trim();
}

/** Recipient re-listing the claimed item (same normalized title) for
 *  money inside the block window is refused at create time. */
export function relistBlocked(newTitle, claimedTitles) {
  const target = normalizeTitle(newTitle);
  if (!target || !Array.isArray(claimedTitles)) return false;
  return claimedTitles.some((t) => normalizeTitle(t) === target);
}

// ------------------------------------------------------- meeting points
// Suggested public place TYPES only. We hold no verified directory of
// specific places and claim no protection/guarantee for any of them;
// the disclaimer rides every payload in both languages.
const S32B_DATA = {
  "templates": {
    "cars": [
      [
        "papers_match",
        "أوراق السيارة مطابقة للبائع ورقم الهيكل",
        "Papers match the seller and VIN"
      ],
      [
        "engine_start",
        "تشغيل المحرك دون أصوات أو دخان غير طبيعي",
        "Engine starts without abnormal noise or smoke"
      ],
      [
        "gearbox",
        "ناقل الحركة يعمل بسلاسة في كل الغيارات",
        "Gearbox shifts smoothly through all gears"
      ],
      [
        "body_paint",
        "فحص الهيكل والدهان والحوادث الظاهرة",
        "Body, paint and visible accident damage checked"
      ],
      [
        "tyres_brakes",
        "الإطارات والفرامل بحالة آمنة",
        "Tyres and brakes in safe condition"
      ],
      [
        "ac_electrics",
        "المكيف والكهرباء والعدادات تعمل",
        "AC, electrics and gauges work"
      ]
    ],
    "phones": [
      [
        "imei_match",
        "رقم IMEI مطابق للعلبة أو الفاتورة",
        "IMEI matches the box or invoice"
      ],
      [
        "screen",
        "الشاشة سليمة دون كسور أو بقع",
        "Screen intact, no cracks or spots"
      ],
      [
        "battery",
        "صحة البطارية مقبولة ومعروضة في الإعدادات",
        "Battery health acceptable and shown in settings"
      ],
      [
        "cameras",
        "الكاميرات والسماعات والميكروفون تعمل",
        "Cameras, speakers and microphone work"
      ],
      [
        "unlocked_reset",
        "الهاتف مفتوح وممسوح من حساب المالك",
        "Phone unlocked and removed from owner's account"
      ]
    ],
    "electronics": [
      [
        "powers_on",
        "الجهاز يعمل ويقلع بشكل طبيعي",
        "Device powers on and boots normally"
      ],
      [
        "screen_display",
        "الشاشة والعرض دون عيوب ظاهرة",
        "Screen/display has no visible defects"
      ],
      [
        "ports_buttons",
        "المنافذ والأزرار كلها تعمل",
        "All ports and buttons work"
      ],
      [
        "accessories",
        "الملحقات المتفق عليها موجودة",
        "Agreed accessories are present"
      ],
      [
        "serial_match",
        "الرقم التسلسلي مطابق للفاتورة",
        "Serial number matches the invoice"
      ]
    ],
    "realestate": [
      [
        "deed_match",
        "الصك أو العقد مطابق للعقار والمالك",
        "Deed/contract matches the property and owner"
      ],
      [
        "rooms_area",
        "الغرف والمساحة مطابقة للإعلان",
        "Rooms and area match the listing"
      ],
      [
        "water_electric",
        "الماء والكهرباء والصرف تعمل",
        "Water, electricity and drainage work"
      ],
      [
        "leaks_cracks",
        "لا تسريبات أو تشققات ظاهرة",
        "No visible leaks or cracks"
      ],
      [
        "boundaries",
        "الحدود والمواقف والمداخل واضحة",
        "Boundaries, parking and entrances are clear"
      ]
    ],
    "furniture": [
      [
        "structure",
        "الهيكل ثابت دون كسور أو اهتزاز",
        "Frame solid, no breaks or wobble"
      ],
      [
        "surface",
        "السطح والقماش دون بقع أو تمزق ظاهر",
        "Surface/fabric has no visible stains or tears"
      ],
      [
        "parts_complete",
        "كل القطع والبراغي موجودة",
        "All parts and fittings present"
      ],
      [
        "dimensions",
        "المقاسات مطابقة للإعلان",
        "Dimensions match the listing"
      ]
    ],
    "livestock": [
      [
        "health_visible",
        "الحيوان نشيط دون علامات مرض ظاهرة",
        "Animal active, no visible illness"
      ],
      [
        "papers",
        "أوراق الملكية والتطعيم مطابقة",
        "Ownership/vaccination papers match"
      ],
      [
        "age_breed",
        "العمر والسلالة كما هو معلن",
        "Age and breed as advertised"
      ],
      [
        "transport",
        "وسيلة نقل آمنة متفق عليها",
        "Safe transport agreed"
      ]
    ],
    "kids": [
      [
        "safety_parts",
        "لا قطع صغيرة أو حواف خطرة على الطفل",
        "No small parts or dangerous edges"
      ],
      [
        "clean",
        "نظيف ومعقم وجاهز للاستخدام",
        "Clean and ready to use"
      ],
      [
        "complete",
        "كل القطع والملحقات موجودة",
        "All parts/accessories present"
      ],
      [
        "age_fit",
        "مناسب لعمر الطفل المعلن",
        "Fits the stated age range"
      ]
    ],
    "sports": [
      [
        "frame_sound",
        "الهيكل سليم دون شرخ أو اعوجاج",
        "Frame sound, no cracks or bends"
      ],
      [
        "moving_parts",
        "الأجزاء المتحركة تعمل بسلاسة",
        "Moving parts work smoothly"
      ],
      [
        "size_fit",
        "المقاس مناسب ومطابق للإعلان",
        "Size fits and matches the listing"
      ]
    ],
    "business": [
      [
        "powers_on",
        "المعدة تعمل تحت الحمل فعليًا",
        "Equipment works under real load"
      ],
      [
        "serial_papers",
        "الرقم التسلسلي والأوراق مطابقة",
        "Serial number and papers match"
      ],
      [
        "maintenance",
        "سجل الصيانة معروض كما هو معلن",
        "Maintenance record as advertised"
      ],
      [
        "consumables",
        "المواد المستهلكة المتفق عليها موجودة",
        "Agreed consumables present"
      ]
    ],
    "books": [
      [
        "edition",
        "الطبعة والعنوان مطابقان للإعلان",
        "Edition/title match the listing"
      ],
      [
        "pages_complete",
        "الصفحات كاملة دون نقص أو تلف",
        "Pages complete, no damage"
      ],
      [
        "no_marks",
        "لا كتابات أو تمييز يخالف الوصف",
        "No markings beyond the description"
      ]
    ],
    "garden": [
      [
        "plant_health",
        "النبات حي دون ذبول أو آفات ظاهرة",
        "Plant alive, no wilt or pests"
      ],
      [
        "size_match",
        "الحجم مطابق للصور والإعلان",
        "Size matches photos/listing"
      ],
      [
        "tools_work",
        "الأدوات تعمل وحوافها سليمة",
        "Tools work, edges intact"
      ]
    ],
    "beauty_health": [
      [
        "sealed_expiry",
        "مغلق وتاريخ الانتهاء صالح وواضح",
        "Sealed, expiry date valid and clear"
      ],
      [
        "original",
        "المنتج أصلي والتغليف مطابق",
        "Genuine product, packaging matches"
      ],
      [
        "no_open_use",
        "غير مفتوح ولم يُستخدم",
        "Unopened and unused"
      ]
    ],
    "personal": [
      [
        "authentic",
        "الأصالة والعلامة كما هو معلن",
        "Authenticity/brand as advertised"
      ],
      [
        "condition_match",
        "الحالة مطابقة للصور دون عيوب خفية",
        "Condition matches photos, no hidden flaws"
      ],
      [
        "size_match",
        "المقاس مطابق للإعلان",
        "Size matches the listing"
      ]
    ],
    "services": [
      [
        "identity_agree",
        "هوية مقدم الخدمة ونطاق العمل متفق عليهما كتابة",
        "Provider identity and scope agreed in writing"
      ],
      [
        "price_clear",
        "السعر النهائي وما يشمله واضح قبل البدء",
        "Final price and inclusions clear before starting"
      ],
      [
        "no_advance",
        "لا دفع مقدم كامل قبل إنجاز العمل",
        "No full advance payment before the work"
      ],
      [
        "public_first_meet",
        "أول لقاء في مكان عام إن أمكن",
        "First meeting in a public place if possible"
      ]
    ],
    "jobs": [
      [
        "company_real",
        "الشركة حقيقية ومقرها أو سجلها قابل للتحقق",
        "Company is real and verifiable"
      ],
      [
        "no_fees",
        "لا رسوم توظيف أو تدريب تُطلب منك أبدًا",
        "No hiring/training fees are ever asked of you"
      ],
      [
        "contract",
        "العقد والراتب وساعات العمل مكتوبة قبل البدء",
        "Contract, salary and hours in writing first"
      ],
      [
        "interview_place",
        "المقابلة في مقر الشركة أو مكان عام",
        "Interview at company premises or a public place"
      ]
    ],
    "tickets_events": [
      [
        "ticket_valid",
        "التذكرة صالحة للفعالية والتاريخ المعلنين",
        "Ticket valid for the stated event/date"
      ],
      [
        "transfer_official",
        "النقل يتم عبر القناة الرسمية للفعالية",
        "Transfer via the event's official channel"
      ],
      [
        "no_duplicate",
        "التذكرة غير مستخدمة ولا مكررة",
        "Ticket unused and not duplicated"
      ]
    ],
    "food": [
      [
        "expiry_clear",
        "تاريخ الإنتاج والانتهاء واضح وصالح",
        "Production/expiry dates clear and valid"
      ],
      [
        "storage",
        "التخزين والتبريد كانا سليمين",
        "Storage/refrigeration were proper"
      ],
      [
        "sealed",
        "التغليف سليم ومغلق",
        "Packaging intact and sealed"
      ]
    ],
    "generic": [
      [
        "as_described",
        "السلعة مطابقة لوصف الإعلان وصوره",
        "Item matches the listing description and photos"
      ],
      [
        "works",
        "السلعة تعمل أو تؤدي غرضها كما هو معلن",
        "Item works / serves its stated purpose"
      ],
      [
        "no_hidden_damage",
        "لا عيوب خفية ظاهرة عند الفحص",
        "No hidden defects visible on inspection"
      ],
      [
        "accessories",
        "الملحقات المتفق عليها موجودة",
        "Agreed accessories are present"
      ]
    ]
  },
  "aliases": {
    "equipment": "business",
    "games": "electronics",
    "auctions": "generic",
    "all": "generic"
  },
  "points": [
    [
      "mall_entrance",
      "مدخل مول أو مركز تجاري",
      "Mall / shopping-centre entrance",
      "مكان عام مضاء وبه حركة ناس — تحقق من مواعيد العمل بنفسك",
      "Public, lit, busy — check opening hours yourself"
    ],
    [
      "metro_station",
      "محطة مترو أو قطار",
      "Metro / train station",
      "عند المدخل الرئيسي في وقت نشط، لا في موقف فارغ",
      "At the main entrance at a busy time, not an empty car park"
    ],
    [
      "bank_branch_area",
      "أمام فرع بنك في وقت العمل",
      "In front of a bank branch during working hours",
      "منطقة عامة مراقبة عادة — لا تدخل ولا تشارك بياناتك البنكية",
      "Usually a watched public area — never share bank details"
    ],
    [
      "university_gate",
      "بوابة جامعة أو مدرسة",
      "University / school gate",
      "عند البوابة الخارجية فقط وفي وقت الدوام",
      "Outside the gate only, during working hours"
    ],
    [
      "hospital_entrance",
      "مدخل مستشفى",
      "Hospital entrance",
      "منطقة استقبال عامة تعمل غالبًا على مدار الساعة",
      "Public reception area, often open around the clock"
    ],
    [
      "fuel_station",
      "محطة وقود على طريق رئيسي",
      "Fuel station on a main road",
      "مناسبة لمعاينة سيارة في مكان مضاء وبه عاملون",
      "Good for inspecting a car somewhere lit and staffed"
    ],
    [
      "police_station_front",
      "أمام مركز شرطة",
      "In front of a police station",
      "مكان عام — وجوده لا يعني أن المنصة أو الشرطة تحمي الصفقة",
      "A public place — its presence does not mean the platform or the police protect the deal"
    ],
    [
      "public_park_gate",
      "بوابة حديقة عامة نهارًا",
      "Public park gate in daytime",
      "نهارًا فقط وعند بوابة بها حركة، لا داخل مكان منعزل",
      "Daytime only, at a busy gate — never somewhere isolated"
    ]
  ],
  "disclaimer_ar": "هذه أنواع أماكن عامة مقترحة فقط، ليست أماكن موثقة من المنصة ولا تضمن المنصة حماية أو سلامة أي لقاء أو صفقة. تحقق بنفسك من المكان ومواعيده، وقابل في مكان عام مضاء واصطحب شخصًا معك.",
  "disclaimer_en": "These are suggested public place types only — not places verified by the platform, and the platform guarantees no protection or safety for any meeting or deal. Check the place and its hours yourself, meet somewhere public and lit, and bring someone with you."
};

export function meetingPointsPayload(countryCode) {
  return {
    country_code: countryCode,
    points: S32B_DATA.points.map(([code, label_ar, label_en, tip_ar, tip_en]) => ({
      code, label_ar, label_en, tip_ar, tip_en,
    })),
    verified_places: false,
    protection_claim: false,
    disclaimer_ar: S32B_DATA.disclaimer_ar,
    disclaimer_en: S32B_DATA.disclaimer_en,
    safety_url: '/safety',
  };
}

/** Category meetup/inspection checklist. Every S32b category has its
 *  own template; aliases share one; anything else is generic. */
export function inspectionTemplate(category) {
  const cat = typeof category === 'string'
    ? category.trim().toLowerCase() : '';
  const key = Object.hasOwn(S32B_DATA.templates, cat) ? cat
    : (S32B_DATA.aliases[cat] ?? 'generic');
  return {
    category: cat || 'generic',
    template: key,
    items: (S32B_DATA.templates[key] ?? []).map(([k, label_ar, label_en]) => ({
      key: k, label_ar, label_en,
    })),
    answers: ['pass', 'fail', 'na'],
  };
}
export const CHECKLIST_CATEGORIES = Object.freeze(
  Object.keys(S32B_DATA.templates));
