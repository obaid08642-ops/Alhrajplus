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

export function makeClientId(prefix) {
  const safe = (typeof prefix === "string" ? prefix.trim() : "")
    .replace(/[^A-Za-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "") || "id";
  return `${safe}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

export function normalizeSearchText(value) {
  return String(value || "")
    .toLowerCase()
    .replace(/[ً-ٰٟ]/g, "") // i18n-data: Arabic normalization/matching literals, not UI copy
    .replace(/[إأآ]/g, "ا") // i18n-data: Arabic normalization/matching literals, not UI copy
    .replace(/ة/g, "ه") // i18n-data: Arabic normalization/matching literals, not UI copy
    .replace(/ى/g, "ي") // i18n-data: Arabic normalization/matching literals, not UI copy
    .trim();
}

export function fullCustomPhone(form, countryCode) {
  const raw = String(form?.custom_phone || "").trim();
  if (!raw) return "";
  if (raw.startsWith("+")) return raw.replace(/[^\d+]/g, ""); // i18n-data: Arabic normalization/matching literals, not UI copy
  const cc = form?.custom_phone_country || countryCode || "SA";
  return `${DIAL_CODES[cc] || "+966"}${raw.replace(/^0+/, "")}`;
}

// Map any stored contact shape (listing, draft, last-contact default) onto
// the form's phone fields without silently switching the source.
export function contactFormFields(source) {
  if (!source || typeof source !== "object") return {};
  const src = source.contact_phone_source || source.phone_source;
  const out = {};
  if (typeof source.show_phone === "boolean") out.show_phone = source.show_phone;
  if (src === "account" || src === "custom") out.phone_source = src;
  const custom = source.custom_phone || (src === "custom" ? source.contact_phone : "");
  if (custom) out.custom_phone = String(custom);
  if (source.custom_phone_country) out.custom_phone_country = source.custom_phone_country;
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
    Object.values(cf).some(v => !isEmptyValue(v) && v !== false)
  );
}

// Server draft payload (3C contract). Client-only state (picker selection,
// phone entry shape, story format) rides in ai_state so a resume on this
// device restores exactly; ids/names also travel as first-class fields so
// a web-created draft resumes here too.
export function buildDraftPayload(form, step, countryCode, extras = {}) {
  const mode = priceModeOf(form);
  const listingFormat = form.format === "story" || form.custom_fields?.is_story
    ? "story"
    : form.format === "auction" || form.custom_fields?.is_auction
      || form.category === "auctions" ? "auction" : "standard";
  const customFields = { ...(form.custom_fields || {}), price_mode: mode };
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
    if (form.price) customFields.starting_bid = Number(form.price);
    else delete customFields.starting_bid;
    delete customFields.starting_price;
  }
  delete customFields.negotiable;
  // Identifiers are publish-time only: never autosave a full
  // VIN/IMEI typed into a spec field into the draft.
  delete customFields.vin;
  delete customFields.imei;
  if (form.category === "jobs") {
    // One title: job_title mirrors the listing title; salary currency
    // is the market currency, never asked.
    if ((form.title || "").trim()) customFields.job_title = form.title.trim();
    if (form.currency) customFields.salary_currency = form.currency;
  }
  // Legacy duplicate salary/rate asks never travel (closure item 7).
  delete customFields.salary_range;
  delete customFields.expected_salary;
  delete customFields.requirements;
  if (customFields.pricing_type === "negotiable") {
    customFields.price_mode = "negotiable";
    delete customFields.pricing_type;
  }
  const price = mode === "free" ? 0
    : mode === "on_request" ? null
    : form.price === "" || form.price === null || form.price === undefined
      ? null : Number(form.price);
  return {
    title: form.title || "",
    description: form.description || "",
    price: Number.isFinite(price) ? price : null,
    currency: form.currency || null,
    category: form.category || "",
    subcategory: form.subcategory || "",
    custom_fields: customFields,
    images: (form.images || []).slice(0, 30),
    videos: (form.videos || []).slice(0, 5),
    region_id: form.region_id || null,
    city_id: form.city_id || null,
    district_id: form.district_id || null,
    location_id: form.location_id || null,
    city: form.city || "",
    district: form.district || "",
    region: form.region || "",
    lat: form.lat ?? null,
    lng: form.lng ?? null,
    show_phone: Boolean(form.show_phone),
    contact_phone_source: form.phone_source || "account",
    contact_phone: form.phone_source === "custom"
      ? fullCustomPhone(form, countryCode) : "",
    post_type: form.custom_fields?.post_type || form.post_type || null,
    // Batch 4: mandatory defect declaration autosaves with the
    // draft. IMEI/VIN never enter the draft (publish-time only).
    defects_declaration: form.defects_declaration || null,
    listing_mode: form.listing_mode || "standard",
    barter: form.listing_mode === "barter" ? (form.barter || null) : null,
    rental_terms: form.listing_mode === "rental"
      ? (form.rental_terms || null) : null,
    short_video: form.short_video?.enabled ? form.short_video : null,
    min_offer_amount: form.listing_mode === "standard"
      && form.min_offer_amount !== ""
      && form.min_offer_amount != null
      ? Number(form.min_offer_amount) : null,
    min_offer_visibility: form.min_offer_visibility || "public",
    listing_format: listingFormat,
    step: String(step || 1),
    ai_state: {
      publish_key: extras.publishKey || null,
      ai_review: extras.aiReview || null,
      mobile: {
        location: form.location || {},
        phone_source: form.phone_source || "account",
        custom_phone: form.custom_phone || "",
        custom_phone_country: form.custom_phone_country || countryCode || "SA",
        format: form.format || null,
      },
    },
  };
}

export function formFromDraft(draft, base) {
  if (!draft) return { ...base };
  const mobile = draft.ai_state?.mobile || {};
  return {
    ...base,
    category: draft.category || "",
    subcategory: draft.subcategory || "",
    title: draft.title || "",
    description: draft.description || "",
    price: draft.price === null || draft.price === undefined ? "" : String(draft.price),
    currency: draft.currency || base.currency,
    custom_fields: draft.custom_fields && typeof draft.custom_fields === "object"
      ? { ...draft.custom_fields } : {},
    images: Array.isArray(draft.images) ? draft.images : [],
    videos: Array.isArray(draft.videos) ? draft.videos : [],
    city: draft.city || "",
    district: draft.district || "",
    region: draft.region || "",
    region_id: draft.region_id || null,
    city_id: draft.city_id || null,
    district_id: draft.district_id || null,
    location_id: draft.location_id || null,
    location: mobile.location && typeof mobile.location === "object" ? mobile.location : {},
    lat: draft.lat ?? null,
    lng: draft.lng ?? null,
    format: mobile.format || (draft.listing_format && draft.listing_format !== "standard"
      ? draft.listing_format : null),
    defects_declaration: draft.defects_declaration
      ?? base.defects_declaration ?? null,
    listing_mode: draft.listing_mode || base.listing_mode || "standard",
    barter: draft.barter ?? base.barter ?? null,
    rental_terms: draft.rental_terms ?? base.rental_terms ?? null,
    short_video: draft.short_video ?? base.short_video ?? null,
    min_offer_amount: draft.min_offer_amount ?? base.min_offer_amount ?? "",
    min_offer_visibility: draft.min_offer_visibility
      ?? base.min_offer_visibility ?? "public",
    ...contactFormFields(draft),
    ...(mobile.phone_source ? { phone_source: mobile.phone_source } : {}),
    ...(mobile.custom_phone !== undefined ? { custom_phone: mobile.custom_phone } : {}),
    ...(mobile.custom_phone_country
      ? { custom_phone_country: mobile.custom_phone_country } : {}),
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
  const cf = form?.custom_fields || {};
  const isStory = form?.format === "story" || cf.is_story || form?.subcategory === "story";
  const items = [
    { key: "category", done: Boolean(form?.category) },
    {
      key: "subcategory",
      done: !cat?.subcategories?.length || Boolean(form?.subcategory),
    },
    { key: "title", done: (form?.title || "").trim().length >= 4 },
    { key: "description", done: (form?.description || "").trim().length >= 5 },
    { key: "location", done: Boolean(form?.city_id || form?.city) },
    { key: "taxonomy", done: !missingTaxonomy },
  ];
  if (isStory) items.push({ key: "video", done: (form?.videos || []).length > 0 });
  const isAuction = form?.category === "auctions" || form?.format === "auction" || cf.is_auction;
  if (isAuction) {
    items.push({ key: "price", done: Number(form?.price) > 0 });
  } else if (form?.category === "jobs") {
    items.push({ key: "price", done: Number(cf.salary_min) > 0 || Number(cf.salary_max) > 0, optional: true });
  } else if (form?.category === "services") {
    items.push({ key: "price", done: Number(cf.rate) > 0 || priceModeOf(form) === "negotiable", optional: true });
  } else if (form?.category) {
    const mode = priceModeOf(form);
    items.push({ key: "price", done: mode === "free" || mode === "on_request" || Number(form?.price) > 0 });
  }
  // Visibility-score facts folded into the checklist (no separate
  // score button/card): media + descriptive title are quality items.
  items.push({ key: "media", done: (form?.images || []).length + (form?.videos || []).length > 0, optional: true });
  items.push({ key: "descriptive_title", done: (form?.title || "").trim().length >= 12, optional: true });
  items.push({ key: "contact", done: !form?.show_phone || Boolean(form?.custom_phone || form?.phone_source === "account"), optional: true });
  if (disclosureRequired(form?.category, form?.subcategory, cf.post_type)) {
    items.push({ key: "disclosure",
      done: !declarationError(form?.defects_declaration, true) });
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
