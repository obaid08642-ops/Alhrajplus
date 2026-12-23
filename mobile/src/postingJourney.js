// Phase 3 slice 3E: pure helpers for the mobile two-stage posting journey.
// Kept separate from PostScreen so draft mapping, readiness and title
// suggestion logic stay auditable (and mirror the web journey's rules).

import { declarationError, disclosureRequired } from "./trust";
export const PRICE_MODES = ["fixed", "negotiable", "on_request", "free"];

const isRecord = v => v !== null && typeof v === "object" && !Array.isArray(v);
const normKey = v => (typeof v === "string" ? v.trim().toLowerCase() : "");
const strOf = v => (typeof v === "string" ? v.trim() : "");
const DANGEROUS_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const findCategory = (categories, categoryKey) => (Array.isArray(categories) ? categories : [])
  .find(c => isRecord(c) && normKey(categoryKey) && normKey(c.key) === normKey(categoryKey));
const fieldsOf = cat => (Array.isArray(cat?.fields) ? cat.fields : [])
  .filter(f => isRecord(f) && typeof f.key === "string" && f.key);

export const DIAL_CODES = {
  SA: "+966", AE: "+971", KW: "+965", QA: "+974", BH: "+973",
  OM: "+968", EG: "+20", JO: "+962", LB: "+961", IQ: "+964",
  SY: "+963", YE: "+967", PS: "+970", MA: "+212", DZ: "+213",
  TN: "+216", LY: "+218", SD: "+249", TR: "+90", PK: "+92",
  IN: "+91", BD: "+880", ID: "+62", MY: "+60", US: "+1",
  GB: "+44", FR: "+33",
};

const strOrEmpty = v => (typeof v === "string" ? v : "");
const numOf = v => (typeof v === "number" && Number.isFinite(v) ? v
  : typeof v === "string" && v.trim() !== "" && Number.isFinite(Number(v.trim()))
    ? Number(v.trim()) : null);
const idOf = v => ((typeof v === "string" && v)
  || (typeof v === "number" && Number.isFinite(v)) ? v : null);
const flagOf = v => v === true || normKey(v) === "true";
const ownDial = cc => (typeof cc === "string"
  && Object.prototype.hasOwnProperty.call(DIAL_CODES, cc) ? cc : null);
const mediaOf = v => (Array.isArray(v)
  ? v.filter(x => isRecord(x) || (typeof x === "string" && x)) : []);
const LISTING_MODES = ["standard", "barter", "rental"];
const listingModeOf = v => (LISTING_MODES.includes(normKey(v)) ? normKey(v) : null);
const coordOf = (v, max) => { const n = numOf(v); return n !== null && Math.abs(n) <= max ? n : null; };

export function makeClientId(prefix) {
  const safe = (typeof prefix === "string" ? prefix.trim() : "")
    .replace(/[^A-Za-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "") || "id";
  return `${safe}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

export function normalizeSearchText(value) {
  return (typeof value === "string" ? value
    : typeof value === "number" && Number.isFinite(value) ? String(value) : "")
    .toLowerCase()
    .replace(/[ً-ٰٟ]/g, "") // i18n-data: Arabic normalization/matching literals, not UI copy
    .replace(/[إأآ]/g, "ا") // i18n-data: Arabic normalization/matching literals, not UI copy
    .replace(/ة/g, "ه") // i18n-data: Arabic normalization/matching literals, not UI copy
    .replace(/ى/g, "ي") // i18n-data: Arabic normalization/matching literals, not UI copy
    .trim();
}

export function fullCustomPhone(form, countryCode) {
  const f = isRecord(form) ? form : {};
  const raw = (typeof f.custom_phone === "string" ? f.custom_phone
    : typeof f.custom_phone === "number" && Number.isFinite(f.custom_phone)
      ? String(f.custom_phone) : "").trim();
  if (!raw) return "";
  if (raw.startsWith("+")) {
    const digits = raw.replace(/\D/g, "");
    return digits ? `+${digits}` : "";
  }
  const local = raw.replace(/\D/g, "").replace(/^0+/, "");
  if (!local) return "";
  const cc = ownDial(f.custom_phone_country) || ownDial(countryCode);
  // Unknown dial country: return the local number as entered rather
  // than silently prefixing Saudi +966 to another country's number.
  return cc ? `${DIAL_CODES[cc]}${local}` : local;
}

// Map any stored contact shape (listing, draft, last-contact default) onto
// the form's phone fields without silently switching the source.
export function contactFormFields(source) {
  if (!isRecord(source)) return {};
  const src = source.contact_phone_source || source.phone_source;
  const out = {};
  if (typeof source.show_phone === "boolean") out.show_phone = source.show_phone;
  if (src === "account" || src === "custom") out.phone_source = src;
  const custom = source.custom_phone || (src === "custom" ? source.contact_phone : "");
  if (typeof custom === "string" && custom) out.custom_phone = custom;
  else if (typeof custom === "number" && Number.isFinite(custom)) out.custom_phone = String(custom);
  const cc = ownDial(source.custom_phone_country);
  if (cc) out.custom_phone_country = cc;
  return out;
}

export function allowedPriceModes(categoryKey) {
  // "free" hidden for cars/real-estate; on_request stays (closure item 5).
  if (["cars", "realestate"].includes(normKey(categoryKey))) {
    return ["fixed", "negotiable", "on_request"];
  }
  return [...PRICE_MODES];
}

const isEmptyValue = v => v === undefined || v === null || v === ""
  || (Array.isArray(v) && !v.length);

export const SYSTEM_CF_KEYS = [
  "is_story", "is_auction", "is_deal", "model_3d_url",
  "price_mode", "post_type",
  "auction_duration", "end_date", "min_increment", "bid_increment",
  "reserve_price", "buy_now_price", "starting_bid",
];

export function fieldApplicable(field, subcategoryKey) {
  if (field?.subcategories && !Array.isArray(field.subcategories)) return false;
  const subs = Array.isArray(field?.subcategories) ? field.subcategories : [];
  if (!subs.length) return true;
  if (!subcategoryKey) return true;
  const wanted = normKey(subcategoryKey);
  return Boolean(wanted) && subs.some(k => normKey(k) === wanted);
}

export function valueValidForField(field, value) {
  if (isEmptyValue(value)) return true;
  if (field?.options_detail && !Array.isArray(field.options_detail)) return false;
  const detail = (Array.isArray(field?.options_detail) ? field.options_detail : [])
    .filter(d => isRecord(d) && (typeof d.key === "string" || typeof d.key === "number"));
  if (Array.isArray(field?.options_detail) && field.options_detail.length && !detail.length) return false;
  if (!detail.length) {
    const type = normKey(field?.field_type) || normKey(field?.type);
    if (type === "number") {
      if (typeof value === "number") return Number.isFinite(value);
      return typeof value === "string" && value.trim() !== ""
        && Number.isFinite(Number(value.trim()));
    }
    if (type === "boolean") {
      return typeof value === "boolean" || ["true", "false"].includes(normKey(value));
    }
    return true;
  }
  const known = new Set(detail.map(d => String(d.key)));
  const knownValue = v => (typeof v === "string" || typeof v === "number") && known.has(String(v));
  if (Array.isArray(value)) return value.every(knownValue);
  return knownValue(value);
}

// Preserve typed fields still valid under the new category; report
// dropped keys so the UI warns only when something is lost (item 1/12).
export function preserveCompatibleFields(input) {
  const { categories, categoryKey, subcategoryKey, customFields } = isRecord(input) ? input : {};
  const cat = findCategory(categories, categoryKey);
  const fieldsByKey = new Map(fieldsOf(cat).map(f => [f.key, f]));
  const kept = {};
  const dropped = [];
  for (const [key, value] of Object.entries(isRecord(customFields) ? customFields : {})) {
    if (DANGEROUS_KEYS.has(key)) { if (!isEmptyValue(value)) dropped.push(key); continue; }
    if (isEmptyValue(value)) continue;
    if (SYSTEM_CF_KEYS.includes(key)) { kept[key] = value; continue; }
    if (["service_type", "animal_type", "property_type"].includes(key)) continue;
    const field = fieldsByKey.get(key);
    if (field && fieldApplicable(field, subcategoryKey)
        && valueValidForField(field, value)) {
      kept[key] = value;
    } else if (key.endsWith("_other")
        && fieldsByKey.has(key.slice(0, -"_other".length))) {
      kept[key] = value;
    } else {
      dropped.push(key);
    }
  }
  return { fields: kept, dropped };
}

export function droppedFieldLabels(dropped, categories) {
  const labelOf = key => {
    for (const c of Array.isArray(categories) ? categories : []) {
      const f = fieldsOf(c).find(x => x.key === key);
      if (f) return strOf(f.label) || strOf(f.label_ar) || key;
    }
    return key;
  };
  return (Array.isArray(dropped) ? dropped : [])
    .filter(k => typeof k === "string" && k).map(labelOf);
}

export function validateAiFieldSuggestion(input) {
  const { categories, categoryKey, subcategoryKey, suggestion } = isRecord(input) ? input : {};
  if (!isRecord(suggestion) || typeof suggestion.key !== "string" || !suggestion.key
      || isEmptyValue(suggestion.value)) return false;
  const cat = findCategory(categories, categoryKey);
  const field = fieldsOf(cat).find(f => f.key === suggestion.key);
  if (!field) return false;
  if (!fieldApplicable(field, subcategoryKey)) return false;
  return valueValidForField(field, suggestion.value);
}

export function priceModeOf(form) {
  const cf = isRecord(form?.custom_fields) ? form.custom_fields : {};
  const mode = normKey(cf.price_mode);
  if (PRICE_MODES.includes(mode)) return mode;
  if (cf.negotiable === true || normKey(cf.negotiable) === "yes") return "negotiable";
  return "fixed";
}

export function isMeaningfulDraft(form) {
  if (!isRecord(form)) return false;
  const cf = isRecord(form.custom_fields) ? form.custom_fields : {};
  const hasText = v => Boolean(strOf(v));
  const hasScalar = v => hasText(v) || (typeof v === "number" && Number.isFinite(v) && v !== 0);
  return Boolean(
    hasScalar(form.category) || hasText(form.title) || hasText(form.description) ||
    hasScalar(form.price) || hasScalar(form.city) || hasScalar(form.city_id) ||
    (Array.isArray(form.images) && form.images.length) ||
    (Array.isArray(form.videos) && form.videos.length) ||
    Object.values(cf).some(v => hasScalar(v) || v === true
      || (Array.isArray(v) && v.length > 0))
  );
}

// Server draft payload (3C contract). Client-only state (picker selection,
// phone entry shape, story format) rides in ai_state so a resume on this
// device restores exactly; ids/names also travel as first-class fields so
// a web-created draft resumes here too.
export function buildDraftPayload(form, step, countryCode, extras = {}) {
  const f = isRecord(form) ? form : {};
  const ex = isRecord(extras) ? extras : {};
  const mode = priceModeOf(f);
  const cfIn = isRecord(f.custom_fields) ? f.custom_fields : {};
  const listingFormat = f.format === "story" || flagOf(cfIn.is_story)
    ? "story"
    : f.format === "auction" || flagOf(cfIn.is_auction)
      || normKey(f.category) === "auctions" ? "auction" : "standard";
  const customFields = { ...cfIn, price_mode: mode };
  if (listingFormat === "auction") {
    // Duration is the single source; end is derived server-side unless
    // the seller picked a custom date. No negotiable on auctions.
    if (!customFields.auction_duration && !customFields.end_date) {
      customFields.auction_duration = "7_days"; // default actually set
    }
    if (customFields.auction_duration && customFields.auction_duration !== "custom_date") {
      delete customFields.end_date;
    }
    delete customFields.end_time; // never a stale end_time copy
    delete customFields.price_mode;
    const bid = numOf(f.price);
    if (bid !== null && bid > 0) customFields.starting_bid = bid;
    else delete customFields.starting_bid;
    delete customFields.starting_price;
  }
  delete customFields.negotiable;
  // Identifiers are publish-time only: never autosave a full
  // VIN/IMEI typed into a spec field into the draft.
  delete customFields.vin;
  delete customFields.imei;
  if (normKey(f.category) === "jobs") {
    // One title: job_title mirrors the listing title; salary currency
    // is the market currency, never asked.
    if (strOf(f.title)) customFields.job_title = strOf(f.title);
    if (strOf(f.currency)) customFields.salary_currency = strOf(f.currency);
  }
  // Legacy duplicate salary/rate asks never travel (closure item 7).
  delete customFields.salary_range;
  delete customFields.expected_salary;
  delete customFields.requirements;
  if (normKey(customFields.pricing_type) === "negotiable") {
    customFields.price_mode = "negotiable";
    delete customFields.pricing_type;
  }
  const rawPrice = numOf(f.price);
  const price = mode === "free" ? 0
    : mode === "on_request" ? null
    : rawPrice !== null && rawPrice >= 0 ? rawPrice : null;
  const phoneSource = f.phone_source === "custom" ? "custom" : "account";
  const listingMode = listingModeOf(f.listing_mode) || "standard";
  const minOffer = numOf(f.min_offer_amount);
  const stepNum = numOf(step);
  return {
    title: strOrEmpty(f.title),
    description: strOrEmpty(f.description),
    price,
    currency: strOf(f.currency) || null,
    category: strOf(f.category),
    subcategory: strOf(f.subcategory),
    custom_fields: customFields,
    images: mediaOf(f.images).slice(0, 30),
    videos: mediaOf(f.videos).slice(0, 5),
    region_id: idOf(f.region_id),
    city_id: idOf(f.city_id),
    district_id: idOf(f.district_id),
    location_id: idOf(f.location_id),
    city: strOrEmpty(f.city),
    district: strOrEmpty(f.district),
    region: strOrEmpty(f.region),
    lat: coordOf(f.lat, 90),
    lng: coordOf(f.lng, 180),
    show_phone: flagOf(f.show_phone),
    contact_phone_source: phoneSource,
    contact_phone: phoneSource === "custom" ? fullCustomPhone(f, countryCode) : "",
    post_type: strOf(cfIn.post_type) || strOf(f.post_type) || null,
    // Batch 4: mandatory defect declaration autosaves with the
    // draft. IMEI/VIN never enter the draft (publish-time only).
    defects_declaration: isRecord(f.defects_declaration) ? f.defects_declaration : null,
    listing_mode: listingMode,
    barter: listingMode === "barter" && isRecord(f.barter) ? f.barter : null,
    rental_terms: listingMode === "rental" && isRecord(f.rental_terms)
      ? f.rental_terms : null,
    short_video: isRecord(f.short_video) && flagOf(f.short_video.enabled)
      ? f.short_video : null,
    min_offer_amount: listingMode === "standard"
      && minOffer !== null && minOffer >= 0 ? minOffer : null,
    min_offer_visibility: strOf(f.min_offer_visibility) || "public",
    listing_format: listingFormat,
    step: stepNum !== null && stepNum >= 1 ? String(Math.trunc(stepNum)) : "1",
    ai_state: {
      publish_key: strOf(ex.publishKey) || null,
      ai_review: isRecord(ex.aiReview) || Array.isArray(ex.aiReview) ? ex.aiReview : null,
      mobile: {
        location: isRecord(f.location) ? f.location : {},
        phone_source: phoneSource,
        custom_phone: strOrEmpty(f.custom_phone),
        custom_phone_country: ownDial(f.custom_phone_country)
          || ownDial(countryCode) || null,
        format: ["story", "auction"].includes(f.format) ? f.format : null,
      },
    },
  };
}

export function formFromDraft(draft, base) {
  const b = isRecord(base) ? base : {};
  if (!isRecord(draft)) return { ...b };
  const mobile = isRecord(draft.ai_state?.mobile) ? draft.ai_state.mobile : {};
  const recordOr = (v, fallback) => (isRecord(v) ? v
    : isRecord(fallback) ? fallback : null);
  const draftPrice = numOf(draft.price);
  const draftMinOffer = numOf(draft.min_offer_amount);
  const baseMinOffer = numOf(b.min_offer_amount);
  return {
    ...b,
    category: strOf(draft.category),
    subcategory: strOf(draft.subcategory),
    title: strOrEmpty(draft.title),
    description: strOrEmpty(draft.description),
    price: draftPrice === null ? "" : String(draftPrice),
    currency: strOf(draft.currency) || b.currency,
    custom_fields: isRecord(draft.custom_fields) ? { ...draft.custom_fields } : {},
    images: mediaOf(draft.images),
    videos: mediaOf(draft.videos),
    city: strOrEmpty(draft.city),
    district: strOrEmpty(draft.district),
    region: strOrEmpty(draft.region),
    region_id: idOf(draft.region_id),
    city_id: idOf(draft.city_id),
    district_id: idOf(draft.district_id),
    location_id: idOf(draft.location_id),
    location: isRecord(mobile.location) ? mobile.location : {},
    lat: coordOf(draft.lat, 90),
    lng: coordOf(draft.lng, 180),
    format: ["story", "auction"].includes(mobile.format) ? mobile.format
      : ["story", "auction"].includes(draft.listing_format)
        ? draft.listing_format : null,
    defects_declaration: recordOr(draft.defects_declaration, b.defects_declaration),
    listing_mode: listingModeOf(draft.listing_mode)
      || listingModeOf(b.listing_mode) || "standard",
    barter: recordOr(draft.barter, b.barter),
    rental_terms: recordOr(draft.rental_terms, b.rental_terms),
    short_video: recordOr(draft.short_video, b.short_video),
    min_offer_amount: draftMinOffer !== null ? draftMinOffer
      : baseMinOffer !== null ? baseMinOffer : "",
    min_offer_visibility: strOf(draft.min_offer_visibility)
      || strOf(b.min_offer_visibility) || "public",
    ...contactFormFields(draft),
    ...(mobile.phone_source === "account" || mobile.phone_source === "custom"
      ? { phone_source: mobile.phone_source } : {}),
    ...(typeof mobile.custom_phone === "string"
      ? { custom_phone: mobile.custom_phone } : {}),
    ...(ownDial(mobile.custom_phone_country)
      ? { custom_phone_country: ownDial(mobile.custom_phone_country) } : {}),
  };
}

// Factual title suggestion from chosen specs. Never applied silently —
// the screen shows it as a tappable chip and only fills an empty title
// or replaces after an explicit tap.
export function suggestedTitle(form, cat, sub, labels = {}) {
  const safeLabels = isRecord(labels) ? labels : {};
  const cf = isRecord(form?.custom_fields) ? form.custom_fields : {};
  const nameOf = node => strOf(node?.name) || strOf(node?.name_ar);
  const raw = (...keys) => {
    for (const k of keys) {
      const v = cf[k];
      if (typeof v === "string" && v.trim()) return v.trim();
      if (typeof v === "number" && Number.isFinite(v)) return String(v);
    }
    return "";
  };
  const category = normKey(form?.category);
  const parts = [];
  if (category === "realestate") {
    parts.push(nameOf(sub));
    if (raw("rooms")) parts.push(`${raw("rooms")} ${strOf(safeLabels.rooms)}`.trim());
    if (raw("area_m2", "area")) parts.push(`${raw("area_m2", "area")} ${strOf(safeLabels.areaUnit)}`.trim());
  } else if (category === "jobs") {
    parts.push(raw("job_title"), nameOf(sub));
  } else if (["cars", "phones", "electronics", "equipment"].includes(category)) {
    parts.push(raw("brand"), raw("model"), raw("trim"), raw("year"), raw("storage"));
  } else {
    parts.push(nameOf(sub), raw("brand"), raw("model"),
      raw("item_type", "furniture_type", "equipment_type", "sport_type"));
  }
  const clean = parts.filter(p => typeof p === "string" && p)
    .filter(p => !/^[a-z][a-z0-9_]*$/.test(p) || p.length > 12 || /\d/.test(p));
  const title = clean.join(" ").replace(/\s+/g, " ").trim();
  if (title.length >= 4) return title.slice(0, 120);
  const fallback = [nameOf(sub), nameOf(cat)].filter(Boolean).join(" — ");
  return fallback.length >= 4 ? fallback.slice(0, 120) : "";
}

export function generatedDescription(lines) {
  return (Array.isArray(lines) ? lines : [])
    .filter(l => typeof l === "string" && l.trim()).join("\n").slice(0, 4000);
}

// Honest readiness: only publish-required items count. `missingTaxonomy`
// is the first missing required taxonomy field (or null) from the renderer.
export function readinessItems(form, cat, missingTaxonomy) {
  const f = isRecord(form) ? form : {};
  const cf = isRecord(f.custom_fields) ? f.custom_fields : {};
  const category = normKey(f.category);
  const isStory = f.format === "story" || flagOf(cf.is_story)
    || normKey(f.subcategory) === "story";
  const price = numOf(f.price);
  const items = [
    { key: "category", done: Boolean(category) },
    {
      key: "subcategory",
      done: !(Array.isArray(cat?.subcategories) && cat.subcategories.length)
        || Boolean(strOf(f.subcategory)),
    },
    { key: "title", done: strOf(f.title).length >= 4 },
    { key: "description", done: strOf(f.description).length >= 5 },
    { key: "location", done: Boolean(idOf(f.city_id) || strOf(f.city)) },
    { key: "taxonomy", done: !missingTaxonomy },
  ];
  if (isStory) items.push({ key: "video", done: mediaOf(f.videos).length > 0 });
  const isAuction = category === "auctions" || f.format === "auction" || flagOf(cf.is_auction);
  if (isAuction) {
    items.push({ key: "price", done: price !== null && price > 0 });
  } else if (category === "jobs") {
    const lo = numOf(cf.salary_min); const hi = numOf(cf.salary_max);
    items.push({ key: "price", done: (lo !== null && lo > 0) || (hi !== null && hi > 0), optional: true });
  } else if (category === "services") {
    const rate = numOf(cf.rate);
    items.push({ key: "price", done: (rate !== null && rate > 0) || priceModeOf(f) === "negotiable", optional: true });
  } else if (category) {
    const mode = priceModeOf(f);
    items.push({ key: "price", done: mode === "free" || mode === "on_request" || (price !== null && price > 0) });
  }
  // Visibility-score facts folded into the checklist (no separate
  // score button/card): media + descriptive title are quality items.
  items.push({ key: "media", done: mediaOf(f.images).length + mediaOf(f.videos).length > 0, optional: true });
  items.push({ key: "descriptive_title", done: strOf(f.title).length >= 12, optional: true });
  items.push({ key: "contact", done: !flagOf(f.show_phone) || Boolean(strOf(f.custom_phone) || f.phone_source === "account"), optional: true });
  if (disclosureRequired(category, strOf(f.subcategory), strOf(cf.post_type))) {
    items.push({ key: "disclosure",
      done: !declarationError(f.defects_declaration, true) });
  }
  return items;
}

export function sellerTypeDefault(user) {
  const raw = normKey(user?.account_type) || normKey(user?.seller_type) || normKey(user?.type);
  if (["dealer", "business", "store", "showroom", "company", "معرض", "تاجر"].includes(raw)) { // i18n-data: Arabic normalization/matching literals, not UI copy
    return "dealer";
  }
  return "individual";
}
