// Phase 3 closure: pure posting-journey helpers shared by the web
// two-stage flow. Mirrors mobile/src/postingJourney.js rules so both
// clients preserve fields, validate AI suggestions and price modes
// identically. No UI copy lives here (i18n stays in the screens).

export const PRICE_MODES = ["fixed", "negotiable", "on_request", "free"];

// "free" is hidden for cars/real-estate (a free car/property is a scam
// magnet and never a real intent); on_request stays available there.
// Jobs/services use their adaptive salary/rate composite instead.
export function allowedPriceModes(categoryKey) {
    if (["cars", "realestate"].includes(categoryKey)) {
        return ["fixed", "negotiable", "on_request"];
    }
    return PRICE_MODES;
}

export function priceModeOf(form) {
    const mode = form?.custom_fields?.price_mode;
    if (PRICE_MODES.includes(mode)) return mode;
    if (form?.custom_fields?.negotiable === true
        || form?.custom_fields?.negotiable === "yes") return "negotiable";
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
    if (!field?.subcategories?.length) return true;
    if (!subcategoryKey) return true; // subcategory not chosen yet
    return field.subcategories.includes(subcategoryKey);
}

export function valueValidForField(field, value) {
    if (isEmptyValue(value)) return true;
    const detail = field?.options_detail || [];
    if (!detail.length) {
        if ((field?.field_type || field?.type) === "number") {
            return Number.isFinite(Number(value));
        }
        if ((field?.field_type || field?.type) === "boolean") {
            return typeof value === "boolean" || ["true", "false"].includes(String(value));
        }
        return true;
    }
    const known = new Set(detail.map((d) => String(d.key)));
    if (Array.isArray(value)) return value.every((v) => known.has(String(v)));
    return known.has(String(value));
}

// Preserve every typed field that is still valid under the new
// category; report the dropped keys so the UI can warn (and only warn)
// when something is actually lost. Media/location/contact/title/price
// live outside custom_fields and are never touched by a category change.
export function preserveCompatibleFields({ categories, categoryKey, subcategoryKey, customFields }) {
    const cat = (categories || []).find((c) => c.key === categoryKey);
    const fieldsByKey = new Map((cat?.fields || []).map((f) => [f.key, f]));
    const kept = {};
    const dropped = [];
    for (const [key, value] of Object.entries(customFields || {})) {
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
        for (const c of categories || []) {
            const f = (c.fields || []).find((x) => x.key === key);
            if (f) return pickLabel ? pickLabel(f) : (f.label || f.label_ar || key);
        }
        return key;
    };
    return (dropped || []).map(labelOf);
}

// Client-side validation of an AI field suggestion against the taxonomy
// before it can be applied: known field, applicable subcategory, value
// inside the option set / numeric / boolean as the field demands.
export function validateAiFieldSuggestion({ categories, categoryKey, subcategoryKey, suggestion }) {
    if (!suggestion?.key || isEmptyValue(suggestion.value)) return false;
    const cat = (categories || []).find((c) => c.key === categoryKey);
    const field = (cat?.fields || []).find((f) => f.key === suggestion.key);
    if (!field) return false;
    if (!fieldApplicable(field, subcategoryKey)) return false;
    return valueValidForField(field, suggestion.value);
}

export function isMeaningfulDraft(form) {
    if (!form) return false;
    const cf = form.custom_fields || {};
    return Boolean(
        form.category || form.title?.trim() || form.description?.trim()
        || form.price || form.city || (form.images || []).length
        || (form.videos || []).length
        || Object.values(cf).some((v) => !isEmptyValue(v) && v !== false)
    );
}

export function sellerTypeDefault(user) {
    const raw = String(user?.account_type || user?.seller_type || user?.type || "").toLowerCase();
    if (["dealer", "business", "store", "showroom", "company"].includes(raw)) return "dealer";
    return "individual";
}

// Factual title suggestion from chosen specs, incl. real-estate
// type/rooms/area. `labels` carries localized unit words from the screen
// ({rooms, areaUnit}); values that are stable option keys are skipped
// unless they are brand/model identity values.
export function suggestedTitle(form, cat, sub, pickName, labels = {}) {
    const cf = form?.custom_fields || {};
    const nameOf = (node) => (pickName ? pickName(node) : (node?.name || node?.name_ar || ""));
    const raw = (...keys) => {
        for (const k of keys) {
            const v = cf[k];
            if (!isEmptyValue(v) && String(v).trim()) return String(v).trim();
        }
        return "";
    };
    const parts = [];
    if (form?.category === "realestate") {
        parts.push(nameOf(sub));
        if (raw("rooms")) parts.push(`${raw("rooms")} ${labels.rooms || ""}`.trim());
        if (raw("area_m2", "area")) parts.push(`${raw("area_m2", "area")} ${labels.areaUnit || ""}`.trim());
        if (raw("deal_type") && labels.dealType) parts.push(labels.dealType);
    } else if (form?.category === "jobs") {
        parts.push(raw("job_title"));
        if (nameOf(sub)) parts.push(nameOf(sub));
    } else if (["cars", "phones", "electronics", "equipment"].includes(form?.category)) {
        parts.push(raw("brand"), raw("model"), raw("trim"), raw("year"), raw("storage"));
    } else {
        parts.push(nameOf(sub), raw("brand"), raw("model"), raw("item_type", "furniture_type", "equipment_type", "sport_type"));
    }
    const clean = parts.filter(Boolean)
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
    return (lines || []).filter(Boolean).join("\n").slice(0, 4000);
}

export function makeClientId(prefix) {
    return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}
