// Phase 3 closure: pure posting-journey helpers shared by the web
// two-stage flow. Mirrors mobile/src/postingJourney.js rules so both
// clients preserve fields, validate AI suggestions and price modes
// identically. No UI copy lives here (i18n stays in the screens).

export const PRICE_MODES = ["fixed", "negotiable", "on_request", "free"];

const isRecord = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const normKey = (v) => (typeof v === "string" ? v.trim().toLowerCase() : "");
const strOf = (v) => (typeof v === "string" ? v.trim() : "");
const DANGEROUS_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const findCategory = (categories, categoryKey) => (Array.isArray(categories) ? categories : [])
    .find((c) => isRecord(c) && normKey(c.key) === normKey(categoryKey) && normKey(categoryKey));
const fieldsOf = (cat) => (Array.isArray(cat?.fields) ? cat.fields : [])
    .filter((f) => isRecord(f) && typeof f.key === "string" && f.key);

// "free" is hidden for cars/real-estate (a free car/property is a scam
// magnet and never a real intent); on_request stays available there.
// Jobs/services use their adaptive salary/rate composite instead.
export function allowedPriceModes(categoryKey) {
    if (["cars", "realestate"].includes(normKey(categoryKey))) {
        return ["fixed", "negotiable", "on_request"];
    }
    return [...PRICE_MODES];
}

export function priceModeOf(form) {
    const cf = isRecord(form?.custom_fields) ? form.custom_fields : {};
    const mode = normKey(cf.price_mode);
    if (PRICE_MODES.includes(mode)) return mode;
    if (cf.negotiable === true || normKey(cf.negotiable) === "yes") return "negotiable";
    return "fixed";
}

const isEmptyValue = (v) => v === undefined || v === null || v === ""
    || (Array.isArray(v) && !v.length);

// System keys that survive any category change (format, price mode,
// intent, media model). Everything else must be a field of the new
// category (applicable to the new subcategory when one is chosen) with
// a value still valid under that field's options.
export const SYSTEM_CF_KEYS = [
    "is_story", "is_auction", "is_deal", "model_3d_url",
    "price_mode", "post_type",
    // Auction-format keys travel with the format, not the category.
    "auction_duration", "end_date", "min_increment", "bid_increment",
    "reserve_price", "buy_now_price", "starting_bid",
];

export function fieldApplicable(field, subcategoryKey) {
    if (field?.subcategories && !Array.isArray(field.subcategories)) return false;
    const subs = Array.isArray(field?.subcategories) ? field.subcategories : [];
    if (!subs.length) return true;
    if (!subcategoryKey) return true; // subcategory not chosen yet
    const wanted = normKey(subcategoryKey);
    return Boolean(wanted) && subs.some((k) => normKey(k) === wanted);
}

export function valueValidForField(field, value) {
    if (isEmptyValue(value)) return true;
    if (field?.options_detail && !Array.isArray(field.options_detail)) return false;
    const detail = (Array.isArray(field?.options_detail) ? field.options_detail : [])
        .filter((d) => isRecord(d) && (typeof d.key === "string" || typeof d.key === "number"));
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
    const known = new Set(detail.map((d) => String(d.key)));
    const knownValue = (v) => (typeof v === "string" || typeof v === "number")
        && known.has(String(v));
    if (Array.isArray(value)) return value.every(knownValue);
    return knownValue(value);
}

// Preserve every typed field that is still valid under the new
// category; report the dropped keys so the UI can warn (and only warn)
// when something is actually lost. Media/location/contact/title/price
// live outside custom_fields and are never touched by a category change.
export function preserveCompatibleFields(input) {
    const { categories, categoryKey, subcategoryKey, customFields } = isRecord(input) ? input : {};
    const cat = findCategory(categories, categoryKey);
    const fieldsByKey = new Map(fieldsOf(cat).map((f) => [f.key, f]));
    const kept = {};
    const dropped = [];
    for (const [key, value] of Object.entries(isRecord(customFields) ? customFields : {})) {
        if (DANGEROUS_KEYS.has(key)) { if (!isEmptyValue(value)) dropped.push(key); continue; }
        if (isEmptyValue(value)) continue;
        if (SYSTEM_CF_KEYS.includes(key)) { kept[key] = value; continue; }
        // Mirror keys are re-derived from the subcategory by the caller.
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

export function droppedFieldLabels(dropped, categories, pickLabel) {
    const labelOf = (key) => {
        for (const c of Array.isArray(categories) ? categories : []) {
            const f = fieldsOf(c).find((x) => x.key === key);
            if (f) {
                const picked = typeof pickLabel === "function" ? strOf(pickLabel(f)) : "";
                return picked || strOf(f.label) || strOf(f.label_ar) || key;
            }
        }
        return key;
    };
    return (Array.isArray(dropped) ? dropped : [])
        .filter((k) => typeof k === "string" && k).map(labelOf);
}

// Client-side validation of an AI field suggestion against the taxonomy
// before it can be applied: known field, applicable subcategory, value
// inside the option set / numeric / boolean as the field demands.
export function validateAiFieldSuggestion(input) {
    const { categories, categoryKey, subcategoryKey, suggestion } = isRecord(input) ? input : {};
    if (!isRecord(suggestion) || typeof suggestion.key !== "string" || !suggestion.key
        || isEmptyValue(suggestion.value)) return false;
    const cat = findCategory(categories, categoryKey);
    const field = fieldsOf(cat).find((f) => f.key === suggestion.key);
    if (!field) return false;
    if (!fieldApplicable(field, subcategoryKey)) return false;
    return valueValidForField(field, suggestion.value);
}

export function isMeaningfulDraft(form) {
    if (!isRecord(form)) return false;
    const cf = isRecord(form.custom_fields) ? form.custom_fields : {};
    const hasText = (v) => Boolean(strOf(v));
    const hasScalar = (v) => hasText(v) || (typeof v === "number" && Number.isFinite(v) && v !== 0);
    return Boolean(
        hasScalar(form.category) || hasText(form.title) || hasText(form.description)
        || hasScalar(form.price) || hasScalar(form.city)
        || (Array.isArray(form.images) && form.images.length)
        || (Array.isArray(form.videos) && form.videos.length)
        || Object.values(cf).some((v) => !isEmptyValue(v) && v !== false)
    );
}

export function sellerTypeDefault(user) {
    const raw = normKey(user?.account_type) || normKey(user?.seller_type) || normKey(user?.type);
    if (["dealer", "business", "store", "showroom", "company"].includes(raw)) return "dealer";
    return "individual";
}

// Factual title suggestion from chosen specs, incl. real-estate
// type/rooms/area. `labels` carries localized unit words from the screen
// ({rooms, areaUnit}); values that are stable option keys are skipped
// unless they are brand/model identity values.
export function suggestedTitle(form, cat, sub, pickName, labels = {}) {
    const safeLabels = isRecord(labels) ? labels : {};
    const cf = isRecord(form?.custom_fields) ? form.custom_fields : {};
    const nameOf = (node) => (typeof pickName === "function"
        ? strOf(pickName(node)) : (strOf(node?.name) || strOf(node?.name_ar)));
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
        if (raw("rooms")) parts.push(`${raw("rooms")} ${safeLabels.rooms || ""}`.trim());
        if (raw("area_m2", "area")) parts.push(`${raw("area_m2", "area")} ${safeLabels.areaUnit || ""}`.trim());
        if (raw("deal_type") && safeLabels.dealType) parts.push(safeLabels.dealType);
    } else if (category === "jobs") {
        parts.push(raw("job_title"));
        if (nameOf(sub)) parts.push(nameOf(sub));
    } else if (["cars", "phones", "electronics", "equipment"].includes(category)) {
        parts.push(raw("brand"), raw("model"), raw("trim"), raw("year"), raw("storage"));
    } else {
        parts.push(nameOf(sub), raw("brand"), raw("model"), raw("item_type", "furniture_type", "equipment_type", "sport_type"));
    }
    const clean = parts.filter((p) => typeof p === "string" && p)
        .filter((p) => !/^[a-z][a-z0-9_]*$/.test(p) || p.length > 12 || /\d/.test(p));
    const title = clean.join(" ").replace(/\s+/g, " ").trim();
    if (title.length >= 4) return title.slice(0, 120);
    const fallback = [nameOf(sub), nameOf(cat)].filter(Boolean).join(" — ");
    return fallback.length >= 4 ? fallback.slice(0, 120) : "";
}

// Generated factual description from filled primary fields. The screen
// supplies localized "label: value" lines; seller notes stay separate
// and are never overwritten by regeneration.
export function generatedDescription(lines) {
    return (Array.isArray(lines) ? lines : [])
        .filter((l) => typeof l === "string" && l.trim()).join("\n").slice(0, 4000);
}

export function makeClientId(prefix) {
    const safe = (typeof prefix === "string" ? prefix.trim() : "")
        .replace(/[^A-Za-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "") || "id";
    return `${safe}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}
