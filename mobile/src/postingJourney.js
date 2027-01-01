// Phase 3 slice 3E: pure helpers for the mobile two-stage posting journey.
// Kept separate from PostScreen so draft mapping, readiness and title
// suggestion logic stay auditable (and mirror the web journey's rules).

import { declarationError, disclosureRequired } from "./trust";
import { sanitizeCaptionUrl } from "./captions";
export const PRICE_MODES = Object.freeze(["fixed", "negotiable", "on_request", "free"]);

const isRecord = v => v !== null && typeof v === "object" && !Array.isArray(v);
const normKey = v => (typeof v === "string" ? v.trim().toLowerCase() : "");
const strOf = v => (typeof v === "string" ? v.trim() : "");
const DANGEROUS_KEYS = new Set(["__proto__", "constructor", "prototype"]);
// Getter-safe bounded snapshots: malformed form/draft payloads degrade
// field-by-field instead of throwing or travelling unbounded into a draft.
const fieldOf = (obj, key) => {
  try { return obj == null ? undefined : obj[key]; } catch (_) { return undefined; }
};
const capStr = (v, max) => (typeof v === "string" ? v.slice(0, max) : "");
const snapRecord = (v, maxKeys = 200) => {
  if (!isRecord(v)) return {};
  let keys = [];
  try { keys = Object.keys(v).slice(0, maxKeys); } catch (_) { return {}; }
  const out = {};
  for (const k of keys) {
    if (k.length > 128 || DANGEROUS_KEYS.has(k)) continue;
    out[k] = fieldOf(v, k);
  }
  return out;
};
const cleanValue = (v, depth = 0) => {
  if (typeof v === "string") return v.slice(0, 5000);
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  if (v === null || typeof v === "boolean") return v;
  if (depth >= 3) return null;
  if (Array.isArray(v)) return v.slice(0, 100).map((x) => cleanValue(x, depth + 1));
  if (isRecord(v)) {
    const s = snapRecord(v, 50);
    for (const k of Object.keys(s)) s[k] = cleanValue(s[k], depth + 1);
    return s;
  }
  return null;
};
// VIN/IMEI are publish-time only in any casing: never autosave them.
const cleanCustomFields = (cf) => {
  const s = snapRecord(cf, 500);
  const out = {};
  for (const k of Object.keys(s)) {
    const nk = normKey(k);
    if (nk === "vin" || nk === "imei") continue;
    out[k] = cleanValue(s[k]);
  }
  return out;
};
const findCategory = (categories, categoryKey) => (Array.isArray(categories) ? categories.slice(0, 500) : [])
  .find(c => isRecord(c) && normKey(categoryKey) && normKey(fieldOf(c, "key")) === normKey(categoryKey));
const fieldsOf = cat => {
  const raw = fieldOf(cat, "fields");
  return (Array.isArray(raw) ? raw.slice(0, 200) : [])
    .filter(f => isRecord(f) && typeof fieldOf(f, "key") === "string" && fieldOf(f, "key"));
};

export const DIAL_CODES = Object.freeze({
  SA: "+966", AE: "+971", KW: "+965", QA: "+974", BH: "+973",
  OM: "+968", EG: "+20", JO: "+962", LB: "+961", IQ: "+964",
  SY: "+963", YE: "+967", PS: "+970", MA: "+212", DZ: "+213",
  TN: "+216", LY: "+218", SD: "+249", TR: "+90", PK: "+92",
  IN: "+91", BD: "+880", ID: "+62", MY: "+60", US: "+1",
  GB: "+44", FR: "+33",
});

const strOrEmpty = v => (typeof v === "string" ? v : "");
const numOf = v => (typeof v === "number" && Number.isFinite(v) ? v
  : typeof v === "string" && v.trim() !== "" && Number.isFinite(Number(v.trim()))
    ? Number(v.trim()) : null);
const idOf = v => ((typeof v === "string" && v)
  || (typeof v === "number" && Number.isFinite(v)) ? v : null);
const flagOf = v => v === true || normKey(v) === "true";
const ownDial = cc => (typeof cc === "string"
  && Object.prototype.hasOwnProperty.call(DIAL_CODES, cc) ? cc : null);
const mediaOf = v => {
  const out = [];
  for (const x of (Array.isArray(v) ? v.slice(0, 200) : [])) {
    if (isRecord(x)) {
      const s = snapRecord(x, 50);
      for (const k of Object.keys(s)) if (typeof s[k] === "string") s[k] = s[k].slice(0, 2048);
      out.push(s);
    } else if (typeof x === "string" && x) out.push(x.slice(0, 2048));
  }
  return out;
};

// Seller-supplied WebVTT captions, positional with videos[] (web
// parity). Invalid entries become empty slots, never a hostile
// URL; trailing empties are dropped.
export const captionsOf = v => {
  const out = (Array.isArray(v) ? v.slice(0, 5) : [])
    .map((c) => sanitizeCaptionUrl(typeof c === "string" ? c : "") || "");
  while (out.length && !out[out.length - 1]) out.pop();
  return out;
};
const LISTING_MODES = Object.freeze(["standard", "barter", "rental"]);
const listingModeOf = v => (LISTING_MODES.includes(normKey(v)) ? normKey(v) : null);
const coordOf = (v, max) => { const n = numOf(v); return n !== null && Math.abs(n) <= max ? n : null; };

export function makeClientId(prefix) {
  const safe = (typeof prefix === "string" ? prefix.slice(0, 64).trim() : "")
    .replace(/[^A-Za-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "") || "id";
  return `${safe}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

export function normalizeSearchText(value) {
  return (typeof value === "string" ? value.slice(0, 10000)
    : typeof value === "number" && Number.isFinite(value) ? String(value) : "")
    .toLowerCase()
    .replace(/[ً-ٰٟ]/g, "") // i18n-data: Arabic normalization/matching literals, not UI copy
    .replace(/[إأآ]/g, "ا") // i18n-data: Arabic normalization/matching literals, not UI copy
    .replace(/ة/g, "ه") // i18n-data: Arabic normalization/matching literals, not UI copy
    .replace(/ى/g, "ي") // i18n-data: Arabic normalization/matching literals, not UI copy
    .trim();
}

export function fullCustomPhone(form, countryCode) {
  const f = snapRecord(form);
  // Fold Arabic-Indic/Persian/fullwidth digits first: a phone
  // typed on an Arabic keyboard must not strip to empty here.
  const raw = (typeof f.custom_phone === "string" ? f.custom_phone
    : typeof f.custom_phone === "number" && Number.isFinite(f.custom_phone)
      ? String(f.custom_phone) : "").trim()
    .replace(/[\u0660-\u0669\u06f0-\u06f9\uff10-\uff19]/g, (c) => {
      const cp = c.codePointAt(0);
      const zero = cp >= 0xff10 ? 0xff10 : cp >= 0x06f0 ? 0x06f0 : 0x0660;
      return String(cp - zero);
    });
  if (!raw) return "";
  if (raw.startsWith("+")) {
    const digits = raw.replace(/\D/g, "");
    // E.164 ceiling: an over-long digit string is not a phone number.
    return digits && digits.length <= 15 ? `+${digits}` : "";
  }
  const local = raw.replace(/\D/g, "").replace(/^0+/, "");
  if (!local || local.length > 15) return "";
  const cc = ownDial(f.custom_phone_country) || ownDial(countryCode);
  if (cc && DIAL_CODES[cc].length - 1 + local.length > 15) return "";
  // Unknown dial country: return the local number as entered rather
  // than silently prefixing Saudi +966 to another country's number.
  return cc ? `${DIAL_CODES[cc]}${local}` : local;
}

// Map any stored contact shape (listing, draft, last-contact default) onto
// the form's phone fields without silently switching the source.
export function contactFormFields(sourceIn) {
  if (!isRecord(sourceIn)) return {};
  const source = snapRecord(sourceIn);
  const src = source.contact_phone_source || source.phone_source;
  const out = {};
  if (typeof source.show_phone === "boolean") out.show_phone = source.show_phone;
  if (src === "account" || src === "custom") out.phone_source = src;
  const custom = source.custom_phone || (src === "custom" ? source.contact_phone : "");
  if (typeof custom === "string" && custom) out.custom_phone = custom.slice(0, 32);
  else if (typeof custom === "number" && Number.isFinite(custom)) out.custom_phone = String(custom);
  const cc = ownDial(source.custom_phone_country);
  if (cc) out.custom_phone_country = cc;
  return out;
}

export function allowedPriceModes(categoryKey) {
  // "free" hidden for cars/real-estate; on_request stays (closure item 5).
  if (["cars", "realestate"].includes(normKey(categoryKey))) {
    return Object.freeze(["fixed", "negotiable", "on_request"]);
  }
  return Object.freeze([...PRICE_MODES]);
}

const isEmptyValue = v => v === undefined || v === null || v === ""
  || (Array.isArray(v) && !v.length);

export const SYSTEM_CF_KEYS = Object.freeze([
  "is_story", "is_auction", "is_deal", "model_3d_url",
  "price_mode", "post_type",
  "auction_duration", "end_date", "min_increment", "bid_increment",
  "reserve_price", "buy_now_price", "starting_bid",
]);

export function fieldApplicable(field, subcategoryKey) {
  const rawSubs = fieldOf(field, "subcategories");
  if (rawSubs && !Array.isArray(rawSubs)) return false;
  const subs = Array.isArray(rawSubs) ? rawSubs.slice(0, 200) : [];
  const vw = fieldOf(field, "visible_when");
  if (isRecord(vw)) {
    const wantedSub = normKey(subcategoryKey);
    const inList = Array.isArray(vw.subcategory_in)
      ? vw.subcategory_in : null;
    if (inList && !inList.some(k => normKey(k) === wantedSub)) {
      return false;
    }
    const notIn = Array.isArray(vw.subcategory_not_in)
      ? vw.subcategory_not_in : [];
    if (wantedSub && notIn.some(k => normKey(k) === wantedSub)) {
      return false;
    }
  }
  if (!subs.length) return true;
  // No subcategory: scoped fields do not apply (never the union —
  // car must not ask boat/truck/rental/service fields).
  if (!subcategoryKey) return false;
  const wanted = normKey(subcategoryKey);
  return Boolean(wanted) && subs.some(k => normKey(k) === wanted);
}

export function valueValidForField(field, value) {
  if (isEmptyValue(value)) return true;
  const rawDetail = fieldOf(field, "options_detail");
  if (rawDetail && !Array.isArray(rawDetail)) return false;
  const detail = (Array.isArray(rawDetail) ? rawDetail.slice(0, 500) : [])
    .filter(d => isRecord(d) && (typeof fieldOf(d, "key") === "string"
      || typeof fieldOf(d, "key") === "boolean"
      || (typeof fieldOf(d, "key") === "number" && Number.isFinite(fieldOf(d, "key")))));
  if (Array.isArray(rawDetail) && rawDetail.length && !detail.length) return false;
  if (!detail.length) {
    const type = normKey(fieldOf(field, "field_type")) || normKey(fieldOf(field, "type"));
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
  const known = new Set(detail.map(d => String(fieldOf(d, "key"))));
  const knownValue = v => (typeof v === "string" || typeof v === "boolean"
    || (typeof v === "number" && Number.isFinite(v))) && known.has(String(v));
  if (Array.isArray(value)) return value.length <= 500 && value.every(knownValue);
  return knownValue(value);
}

// Preserve typed fields still valid under the new category; report
// dropped keys so the UI warns only when something is lost (item 1/12).
export function preserveCompatibleFields(input) {
  const { categories, categoryKey, subcategoryKey, customFields } = snapRecord(input);
  const cat = findCategory(categories, categoryKey);
  const fieldsByKey = new Map();
  for (const f of fieldsOf(cat)) {
    const k = fieldOf(f, "key");
    if (!fieldsByKey.has(k)) fieldsByKey.set(k, []);
    fieldsByKey.get(k).push(f);
  }
  const kept = {};
  const dropped = [];
  for (const [key, value] of Object.entries(snapRecord(customFields, 500))) {
    if (DANGEROUS_KEYS.has(key) || normKey(key) === "vin" || normKey(key) === "imei") {
      if (!isEmptyValue(value)) dropped.push(key);
      continue;
    }
    if (isEmptyValue(value)) continue;
    if (SYSTEM_CF_KEYS.includes(key)) { kept[key] = cleanValue(value); continue; }
    if (["service_type", "animal_type", "property_type"].includes(key)) continue;
    const field = (fieldsByKey.get(key) || []).find(f =>
      fieldApplicable(f, subcategoryKey) && valueValidForField(f, value));
    if (field) {
      kept[key] = cleanValue(value);
    } else if (key.endsWith("_other")
        && fieldsByKey.has(key.slice(0, -"_other".length))) {
      kept[key] = cleanValue(value);
    } else {
      dropped.push(key);
    }
  }
  return { fields: kept, dropped: Object.freeze(dropped.slice(0, 500)) };
}

export function droppedFieldLabels(dropped, categories) {
  const labelOf = key => {
    for (const c of Array.isArray(categories) ? categories.slice(0, 200) : []) {
      const f = fieldsOf(c).find(x => fieldOf(x, "key") === key);
      if (f) return capStr(strOf(fieldOf(f, "label")) || strOf(fieldOf(f, "label_ar")) || key, 200);
    }
    return key;
  };
  return Object.freeze([...new Set((Array.isArray(dropped) ? dropped.slice(0, 200) : [])
    .filter(k => typeof k === "string" && k && k.length <= 128))].map(labelOf));
}

export function validateAiFieldSuggestion(input) {
  const { categories, categoryKey, subcategoryKey, suggestion: rawSuggestion } = snapRecord(input);
  const suggestion = snapRecord(rawSuggestion);
  if (!isRecord(rawSuggestion) || typeof suggestion.key !== "string" || !suggestion.key
      || suggestion.key.length > 128 || isEmptyValue(suggestion.value)) return false;
  const cat = findCategory(categories, categoryKey);
  const field = fieldsOf(cat).find(f => fieldOf(f, "key") === suggestion.key
    && fieldApplicable(f, subcategoryKey));
  if (!field) return false;
  return valueValidForField(field, suggestion.value);
}

export function priceModeOf(form) {
  const cf = snapRecord(fieldOf(form, "custom_fields"));
  const mode = normKey(cf.price_mode);
  if (PRICE_MODES.includes(mode)) return mode;
  if (cf.negotiable === true || normKey(cf.negotiable) === "yes") return "negotiable";
  return "fixed";
}

export function isMeaningfulDraft(formIn) {
  if (!isRecord(formIn)) return false;
  const form = snapRecord(formIn);
  const cf = snapRecord(form.custom_fields);
  const hasText = v => Boolean(strOf(v));
  const hasScalar = v => hasText(v) || (typeof v === "number" && Number.isFinite(v) && v !== 0);
  return Boolean(
    hasScalar(form.category) || hasText(form.title) || hasText(form.description) ||
    hasScalar(form.price) || hasScalar(form.city) || hasScalar(form.city_id) ||
    (Array.isArray(form.images) && form.images.length) ||
    (Array.isArray(form.videos) && form.videos.length) ||
    Object.values(cf).slice(0, 200).some(v => hasScalar(v) || v === true
      || (Array.isArray(v) && v.length > 0))
  );
}

// Server draft payload (3C contract). Client-only state (picker selection,
// phone entry shape, story format) rides in ai_state so a resume on this
// device restores exactly; ids/names also travel as first-class fields so
// a web-created draft resumes here too.
export function buildDraftPayload(form, step, countryCode, extras = {}) {
  const f = snapRecord(form);
  const ex = snapRecord(extras);
  const mode = priceModeOf(f);
  const cfIn = snapRecord(f.custom_fields, 500);
  const listingFormat = f.format === "story" || flagOf(cfIn.is_story)
    ? "story"
    : f.format === "auction" || flagOf(cfIn.is_auction)
      || normKey(f.category) === "auctions" ? "auction" : "standard";
  const customFields = { ...cleanCustomFields(cfIn), price_mode: mode };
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
    : rawPrice !== null && rawPrice >= 0 && rawPrice <= 1e12 ? rawPrice : null;
  const phoneSource = f.phone_source === "custom" ? "custom" : "account";
  const listingMode = listingModeOf(f.listing_mode) || "standard";
  const minOffer = numOf(f.min_offer_amount);
  const stepNum = numOf(step);
  return {
    title: capStr(strOrEmpty(f.title), 500),
    description: capStr(strOrEmpty(f.description), 10000),
    price,
    currency: capStr(strOf(f.currency), 16) || null,
    category: capStr(strOf(f.category), 128),
    subcategory: capStr(strOf(f.subcategory), 128),
    custom_fields: customFields,
    images: mediaOf(f.images).slice(0, 30),
    videos: mediaOf(f.videos).slice(0, 5),
    video_captions: captionsOf(f.video_captions),
    region_id: idOf(f.region_id),
    city_id: idOf(f.city_id),
    district_id: idOf(f.district_id),
    location_id: idOf(f.location_id),
    city: capStr(strOrEmpty(f.city), 200),
    district: capStr(strOrEmpty(f.district), 200),
    region: capStr(strOrEmpty(f.region), 200),
    lat: coordOf(f.lat, 90),
    lng: coordOf(f.lng, 180),
    show_phone: flagOf(f.show_phone),
    contact_phone_source: phoneSource,
    contact_phone: phoneSource === "custom" ? fullCustomPhone(f, countryCode) : "",
    post_type: capStr(strOf(cfIn.post_type) || strOf(f.post_type), 64) || null,
    // Batch 4: mandatory defect declaration autosaves with the
    // draft. IMEI/VIN never enter the draft (publish-time only).
    defects_declaration: isRecord(f.defects_declaration) ? cleanValue(f.defects_declaration) : null,
    listing_mode: listingMode,
    barter: listingMode === "barter" && isRecord(f.barter) ? cleanValue(f.barter) : null,
    giveaway: mode === "free" && isRecord(f.giveaway) ? cleanValue(f.giveaway) : null,
    rental_terms: listingMode === "rental" && isRecord(f.rental_terms)
      ? cleanValue(f.rental_terms) : null,
    short_video: isRecord(f.short_video) && flagOf(fieldOf(f.short_video, "enabled"))
      ? cleanValue(f.short_video) : null,
    min_offer_amount: listingMode === "standard"
      && minOffer !== null && minOffer >= 0 && minOffer <= 1e12 ? minOffer : null,
    min_offer_visibility: ["hidden", "private"].includes(normKey(f.min_offer_visibility))
      ? "hidden" : "public",
    listing_format: listingFormat,
    step: stepNum !== null && stepNum >= 1 ? String(Math.min(100, Math.trunc(stepNum))) : "1",
    ai_state: {
      publish_key: capStr(strOf(ex.publishKey), 256) || null,
      ai_review: isRecord(ex.aiReview) ? cleanValue(ex.aiReview)
        : Array.isArray(ex.aiReview) ? ex.aiReview.slice(0, 100).map((x) => cleanValue(x)) : null,
      mobile: {
        location: isRecord(f.location) ? cleanValue(f.location) : {},
        phone_source: phoneSource,
        custom_phone: capStr(strOrEmpty(f.custom_phone), 32),
        custom_phone_country: ownDial(f.custom_phone_country)
          || ownDial(countryCode) || null,
        format: ["story", "auction"].includes(f.format) ? f.format : null,
        wizard_step: Number.isInteger(ex.wizardStep)
          && ex.wizardStep >= 0 && ex.wizardStep <= 5
          ? ex.wizardStep : null,
        wizard_steps: 6,
      },
    },
  };
}

export function formFromDraft(draftIn, base) {
  const b = snapRecord(base);
  if (!isRecord(draftIn)) return { ...b };
  const draft = snapRecord(draftIn);
  const mobile = snapRecord(fieldOf(snapRecord(draft.ai_state), "mobile"));
  const recordOr = (v, fallback) => (isRecord(v) ? cleanValue(v)
    : isRecord(fallback) ? cleanValue(fallback) : null);
  const draftPrice = numOf(draft.price);
  const draftMinOffer = numOf(draft.min_offer_amount);
  const baseMinOffer = numOf(b.min_offer_amount);
  return {
    ...b,
    category: capStr(strOf(draft.category), 128),
    subcategory: capStr(strOf(draft.subcategory), 128),
    title: capStr(strOrEmpty(draft.title), 500),
    description: capStr(strOrEmpty(draft.description), 10000),
    price: draftPrice === null || draftPrice > 1e12 ? "" : String(draftPrice),
    currency: capStr(strOf(draft.currency), 16) || b.currency,
    custom_fields: cleanCustomFields(draft.custom_fields),
    images: mediaOf(draft.images).slice(0, 30),
    videos: mediaOf(draft.videos).slice(0, 5),
    video_captions: captionsOf(draft.video_captions),
    city: capStr(strOrEmpty(draft.city), 200),
    district: capStr(strOrEmpty(draft.district), 200),
    region: capStr(strOrEmpty(draft.region), 200),
    region_id: idOf(draft.region_id),
    city_id: idOf(draft.city_id),
    district_id: idOf(draft.district_id),
    location_id: idOf(draft.location_id),
    location: isRecord(mobile.location) ? cleanValue(mobile.location) : {},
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
    min_offer_visibility: capStr(strOf(draft.min_offer_visibility), 32)
      || capStr(strOf(b.min_offer_visibility), 32) || "public",
    ...contactFormFields(draft),
    ...(mobile.phone_source === "account" || mobile.phone_source === "custom"
      ? { phone_source: mobile.phone_source } : {}),
    ...(typeof mobile.custom_phone === "string"
      ? { custom_phone: mobile.custom_phone.slice(0, 32) } : {}),
    ...(ownDial(mobile.custom_phone_country)
      ? { custom_phone_country: ownDial(mobile.custom_phone_country) } : {}),
  };
}

// Factual title suggestion from chosen specs. Never applied silently —
// the screen shows it as a tappable chip and only fills an empty title
// or replaces after an explicit tap.
export function suggestedTitle(form, cat, sub, labels = {}) {
  const safeLabels = snapRecord(labels);
  const cf = snapRecord(fieldOf(form, "custom_fields"));
  const nameOf = node => capStr(strOf(fieldOf(node, "name")) || strOf(fieldOf(node, "name_ar")), 200);
  const raw = (...keys) => {
    for (const k of keys) {
      const v = cf[k];
      if (typeof v === "string" && v.trim()) return v.trim().slice(0, 200);
      if (typeof v === "number" && Number.isFinite(v)) return String(v);
    }
    return "";
  };
  // Identity values are stable keys; the one suggested title uses
  // their localized option labels (brand + model + condition).
  const labelled = (key) => {
    const v = cf[key];
    if (v === undefined || v === null || v === "") return "";
    const field = fieldsOf(cat).find(f => fieldOf(f, "key") === key);
    const detail = fieldOf(field, "options_detail");
    const hit = (Array.isArray(detail) ? detail : [])
      .find(d => isRecord(d) && String(fieldOf(d, "key")) === String(v));
    if (hit) return capStr(strOf(fieldOf(hit, "label"))
      || strOf(fieldOf(hit, "label_ar")) || raw(key), 200);
    return raw(key);
  };
  const category = normKey(fieldOf(form, "category"));
  const parts = [];
  if (category === "realestate") {
    parts.push(nameOf(sub));
    if (raw("rooms")) parts.push(`${raw("rooms")} ${strOf(safeLabels.rooms)}`.trim());
    if (raw("area_m2", "area")) parts.push(`${raw("area_m2", "area")} ${strOf(safeLabels.areaUnit)}`.trim());
  } else if (category === "jobs") {
    parts.push(raw("job_title"), nameOf(sub));
  } else if (["cars", "phones", "electronics", "equipment"].includes(category)) {
    parts.push(labelled("brand"), labelled("model"), labelled("trim"),
      raw("year"), labelled("storage"), labelled("condition"));
  } else {
    parts.push(nameOf(sub), raw("brand"), raw("model"),
      raw("item_type", "furniture_type", "equipment_type", "sport_type"));
  }
  const seenParts = new Set();
  const clean = parts.filter(p => typeof p === "string" && p)
    .filter(p => !/^[a-z][a-z0-9_]*$/.test(p) || p.length > 12 || /\d/.test(p))
    .filter(p => {
      const k = p.toLowerCase();
      if (seenParts.has(k)) return false;
      seenParts.add(k);
      return true;
    });
  const title = clean.join(" ").replace(/\s+/g, " ").trim();
  if (title.length >= 4) return title.slice(0, 120);
  const fallback = [nameOf(sub), nameOf(cat)].filter(Boolean).join(" — ");
  return fallback.length >= 4 ? fallback.slice(0, 120) : "";
}

export function generatedDescription(lines) {
  const out = [];
  let total = 0;
  for (const l of (Array.isArray(lines) ? lines.slice(0, 200) : [])) {
    if (typeof l !== "string" || !l.trim()) continue;
    const line = l.slice(0, 1000);
    out.push(line);
    total += line.length + 1;
    if (total >= 4000) break;
  }
  return out.join("\n").slice(0, 4000);
}

// Honest readiness: only publish-required items count. `missingTaxonomy`
// is the first missing required taxonomy field (or null) from the renderer.
export function readinessItems(form, cat, missingTaxonomy) {
  const f = snapRecord(form);
  const cf = snapRecord(f.custom_fields);
  const category = normKey(f.category);
  const isStory = f.format === "story" || flagOf(cf.is_story)
    || normKey(f.subcategory) === "story";
  const price = numOf(f.price);
  const items = [
    { key: "category", done: Boolean(category) },
    {
      key: "subcategory",
      done: !(Array.isArray(fieldOf(cat, "subcategories")) && fieldOf(cat, "subcategories").length)
        || Boolean(strOf(f.subcategory)),
    },
    { key: "title", done: strOf(f.title).length >= 4 },
    // Description optional (web mirror; server accepts empty).
    { key: "description", done: strOf(f.description).length >= 5, optional: true },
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
  let disclosure = false;
  try {
    disclosure = Boolean(disclosureRequired(category, strOf(f.subcategory), strOf(cf.post_type)));
  } catch (_) { disclosure = true; }
  if (disclosure) {
    let declared = false;
    try { declared = !declarationError(f.defects_declaration, true); } catch (_) { declared = false; }
    items.push({ key: "disclosure", done: declared });
  }
  items.forEach((item) => Object.freeze(item));
  return Object.freeze(items);
}

export function sellerTypeDefault(user) {
  const raw = normKey(fieldOf(user, "account_type"))
    || normKey(fieldOf(user, "seller_type")) || normKey(fieldOf(user, "type"));
  if (["dealer", "business", "store", "showroom", "company", "معرض", "تاجر"].includes(raw)) { // i18n-data: Arabic normalization/matching literals, not UI copy
    return "dealer";
  }
  return "individual";
}

// ---------------------------------------------------------------------------
// Post-restructure (owner complaint mirror): dropdowns that actually
// work, errors only after a publish attempt, basics visible with
// optional folded, and selection advancing to the next section.
//
// Root cause of the dead dropdowns: boolean taxonomy fields ship
// options_detail keys as real booleans (true/false), which the spec
// renderer drops (string/number keys only), so every boolean spec
// collapsed to a free-text box. Catalog/select fields whose options
// arrive in the legacy `options` array (or not at all) had the same
// failure mode: an empty picker or a silent text box. Normalising the
// category payload once, here, fixes every picker without touching
// the renderer: boolean keys become "true"/"false" for display and
// coerceTaxonomyPatch turns them back into real booleans for storage,
// legacy options become options_detail, and a picker field with no
// options and no catalog becomes an explicit free-text field — never
// an empty dropdown. Optional primary specs past the basics cap fold
// into "more details" so the first screen shows basics only.

const PICKER_TYPES = new Set(["select", "multi", "catalog", "boolean"]);
export const IDENTITY_FIELD_KEYS = Object.freeze(["brand", "model", "trim", "year", "condition",
  "compatible_brand", "compatible_model", "compatible_year_from", "compatible_year_to"]);
const fieldTypeOf = f => normKey(fieldOf(f, "field_type")) || normKey(fieldOf(f, "type"));

export function normalizePickerOptions(field, labels = {}) {
  const safeLabels = snapRecord(labels);
  const yesLabel = strOf(safeLabels.yes) || "Yes";
  const noLabel = strOf(safeLabels.no) || "No";
  const labelFor = (entry, key) => {
    const labelsRec = snapRecord(fieldOf(entry, "labels"));
    return capStr(strOf(fieldOf(entry, "label")) || strOf(fieldOf(entry, "label_ar"))
      || strOf(labelsRec.ar) || strOf(fieldOf(entry, "label_en"))
      || strOf(labelsRec.en) || strOf(fieldOf(entry, "name"))
      || strOf(fieldOf(entry, "name_ar"))
      || (key === "true" ? yesLabel : key === "false" ? noLabel : String(key)), 200);
  };
  const out = [];
  const seen = new Set();
  const push = (rawKey, entry) => {
    const key = typeof rawKey === "boolean" ? String(rawKey)
      : (typeof rawKey === "number" && Number.isFinite(rawKey)) ? rawKey
      : (typeof rawKey === "string" && rawKey.trim()) ? rawKey.trim().slice(0, 200) : null;
    if (key === null || seen.has(String(key))) return;
    seen.add(String(key));
    const label = labelFor(entry, key);
    out.push(Object.freeze({
      key, label, label_ar: capStr(strOf(fieldOf(entry, "label_ar")) || label, 200),
      // Cascade scope (model rows carry their brand): dropping it
      // made every brand offer every model.
      parent_value: capStr(strOf(fieldOf(entry, "parent_value")), 128),
    }));
  };
  const detail = fieldOf(field, "options_detail");
  for (const entry of (Array.isArray(detail) ? detail.slice(0, 1000) : [])) {
    if (isRecord(entry)) push(fieldOf(entry, "key"), entry);
    else push(entry, null);
  }
  if (!out.length) {
    const legacy = fieldOf(field, "options");
    for (const entry of (Array.isArray(legacy) ? legacy.slice(0, 1000) : [])) {
      if (isRecord(entry)) push(fieldOf(entry, "key") ?? fieldOf(entry, "value"), entry);
      else push(entry, null);
    }
  }
  if (!out.length && fieldTypeOf(field) === "boolean") {
    push(true, null);
    push(false, null);
  }
  return Object.freeze(out.slice(0, 1000));
}

function prepareField(field, labels, primaryState) {
  if (!isRecord(field)) return field;
  const type = fieldTypeOf(field);
  const options = PICKER_TYPES.has(type) ? normalizePickerOptions(field, labels) : null;
  const next = { ...snapRecord(field, 100) };
  if (options && options.length) {
    next.options_detail = options;
    next.options = Object.freeze(options.map(o => o.key));
  }
  // A classified field stays a picker even when its option data has
  // not arrived: the sheet shows loading/empty/retry plus the
  // explicit manual row where allowed. Demoting it to free text
  // (the old fallback) stored unmatchable values no filter could
  // ever select again.
  // Design §3 identity only: brand/model/condition plus whatever the
  // server requires stay visible; every other spec — optional primary
  // included — folds into "more details" instead of posing as basic.
  if (normKey(fieldOf(field, "prominence")) === "primary"
      && !fieldOf(field, "required")
      && !IDENTITY_FIELD_KEYS.includes(normKey(fieldOf(field, "key")))) {
    next.prominence = "secondary";
  }
  const variants = fieldOf(field, "variants");
  if (Array.isArray(variants) && variants.length) {
    next.variants = Object.freeze(variants.slice(0, 50)
      .map(v => prepareField(v, labels, { seen: 0, cap: primaryState.cap })));
  }
  return Object.freeze(next);
}

export function preparePostingCategories(categories, options = {}) {
  const opts = snapRecord(options);
  const labels = { yes: opts.yesLabel, no: opts.noLabel };
  const capRaw = numOf(opts.primaryCap);
  const cap = capRaw !== null && capRaw >= 1 ? Math.min(30, Math.trunc(capRaw)) : 8;
  return Object.freeze((Array.isArray(categories) ? categories.slice(0, 200) : [])
    .filter(isRecord)
    .map(cat => {
      const primaryState = { seen: 0, cap };
      const fields = fieldsOf(cat).map(f => prepareField(f, labels, primaryState));
      return Object.freeze({
        ...snapRecord(cat, 100),
        name: capStr(strOf(fieldOf(cat, "name")) || strOf(fieldOf(cat, "name_ar"))
          || strOf(fieldOf(cat, "key")), 200),
        fields: Object.freeze(fields),
      });
    }));
}

// Picker display values for boolean specs are "true"/"false" strings;
// storage keeps real booleans exactly as the server taxonomy defines.
export function coerceTaxonomyPatch(category, patch) {
  const safePatch = snapRecord(patch, 100);
  const booleanKeys = new Set();
  const collect = fields => {
    for (const f of fields) {
      if (fieldTypeOf(f) === "boolean") booleanKeys.add(fieldOf(f, "key"));
      const variants = fieldOf(f, "variants");
      if (Array.isArray(variants)) collect(variants.filter(isRecord).slice(0, 50));
    }
  };
  collect(fieldsOf(category));
  const out = {};
  for (const [key, value] of Object.entries(safePatch)) {
    if (DANGEROUS_KEYS.has(key)) continue;
    out[key] = booleanKeys.has(key) && (value === "true" || value === "false")
      ? value === "true" : value;
  }
  return out;
}

// Errors are publish-attempt feedback, never opening-screen scolding:
// before the first attempt the form shows no field errors at all.
export function visibleFieldErrors(errors, publishAttempted, touchedKeys = []) {
  if (!isRecord(errors)) return Object.freeze({});
  const touched = new Set((Array.isArray(touchedKeys) ? touchedKeys : [])
    .filter(k => typeof k === "string").slice(0, 100));
  const out = {};
  for (const [key, value] of Object.entries(snapRecord(errors, 100))) {
    if (typeof value !== "string" || !value) continue;
    // Design §9: red only after a publish attempt, or after leaving
    // a field the seller actually touched — never on page open.
    if (publishAttempted || touched.has(key)) out[key] = value;
  }
  return Object.freeze(out);
}

// Selection advances the one-screen journey: each pick names the next
// section the ScrollView should bring into view (null = stay put,
// e.g. a spec pick whose neighbour field is already on screen).
export function nextPostingSection(event, context = {}) {
  const ctx = snapRecord(context);
  const needsIntent = ctx.category === "jobs" || ctx.category === "services";
  switch (event) {
    case "photos_skip":
      return "category";
    case "category":
      if (needsIntent && !ctx.hasIntent) return "intent";
      if (ctx.hasSubcategories && !ctx.hasSubcategory) return "subcategory";
      return "taxonomy";
    case "intent":
      if (ctx.hasSubcategories && !ctx.hasSubcategory) return "subcategory";
      return "taxonomy";
    case "subcategory":
      if (needsIntent && !ctx.hasIntent) return "intent";
      return "taxonomy";
    case "spec":
      // Identity pick: advance to the next missing spec, or to the
      // title once the required identity is complete.
      return ctx.specsComplete ? "title" : "taxonomy";
    case "specs_complete":
      return "title";
    case "price_mode":
      return ctx.mode === "on_request" || ctx.mode === "free" ? "location" : null;
    case "location":
      return ctx.hasCity ? "contact" : null;
    default:
      return null;
  }
}
