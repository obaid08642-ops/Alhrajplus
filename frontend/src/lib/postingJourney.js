// Phase 3 closure: pure posting-journey helpers shared by the web
// two-stage flow. Mirrors mobile/src/postingJourney.js rules so both
// clients preserve fields, validate AI suggestions and price modes
// identically. No UI copy lives here (i18n stays in the screens).

export const PRICE_MODES = ["fixed", "negotiable", "on_request", "free"];

const isRecord = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
// Bounded normalized code: a huge value is no code at all, never scanned
// whole. codeKey also folds "real-estate" / "on request" spellings to
// the canonical snake_case key so disguised codes cannot slip past.
const normKey = (v) => (typeof v === "string" && v.length <= 256
    ? v.trim().toLowerCase() : "");
const codeKey = (v) => normKey(v).replace(/[\s-]+/g, "_");
const strOf = (v) => (typeof v === "string" ? v.trim().slice(0, 256) : "");
// Guarded field read: payload objects with throwing getters degrade
// to undefined instead of crashing the posting flow.
const field = (obj, key) => {
    try {
        return obj?.[key];
    } catch (_) {
        return undefined;
    }
};
const DANGEROUS_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const findCategory = (categories, categoryKey) => (Array.isArray(categories) ? categories : [])
    .slice(0, 512)
    .find((c) => isRecord(c) && normKey(field(c, "key")) === normKey(categoryKey)
        && normKey(categoryKey));
const fieldsOf = (cat) => {
    const fields = field(cat, "fields");
    return (Array.isArray(fields) ? fields : []).slice(0, 1024)
        .filter((f) => isRecord(f) && typeof field(f, "key") === "string" && field(f, "key"));
};

// "free" is hidden for cars/real-estate (a free car/property is a scam
// magnet and never a real intent); on_request stays available there.
// Jobs/services use their adaptive salary/rate composite instead.
export function allowedPriceModes(categoryKey) {
    const key = codeKey(categoryKey);
    if (["cars", "realestate", "real_estate"].includes(key)) {
        return ["fixed", "negotiable", "on_request"];
    }
    return [...PRICE_MODES];
}

export function priceModeOf(form) {
    const raw = field(form, "custom_fields");
    const cf = isRecord(raw) ? raw : {};
    const mode = codeKey(field(cf, "price_mode"));
    if (PRICE_MODES.includes(mode)) return mode;
    const negotiable = field(cf, "negotiable");
    if (negotiable === true || ["yes", "true"].includes(codeKey(negotiable))) {
        return "negotiable";
    }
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

export function fieldApplicable(fieldDef, subcategoryKey) {
    const rawSubs = field(fieldDef, "subcategories");
    if (rawSubs && !Array.isArray(rawSubs)) return false;
    const subs = (Array.isArray(rawSubs) ? rawSubs : []).slice(0, 256);
    const vw = field(fieldDef, "visible_when");
    if (isRecord(vw)) {
        const wantedSub = normKey(subcategoryKey);
        const inList = Array.isArray(vw.subcategory_in)
            ? vw.subcategory_in : null;
        if (inList && !inList.some((k) => normKey(k) === wantedSub)) {
            return false;
        }
        const notIn = Array.isArray(vw.subcategory_not_in)
            ? vw.subcategory_not_in : [];
        if (wantedSub && notIn.some((k) => normKey(k) === wantedSub)) {
            return false;
        }
    }
    if (!subs.length) return true;
    // No subcategory chosen: scoped fields do NOT apply. Returning
    // true here showed the union (car asked boat/truck/rental/
    // service fields) before a subcategory was picked.
    if (!subcategoryKey) return false;
    const wanted = normKey(subcategoryKey);
    return Boolean(wanted) && subs.some((k) => normKey(k) === wanted);
}

export function valueValidForField(fieldDef, value) {
    if (isEmptyValue(value)) return true;
    const rawDetail = field(fieldDef, "options_detail");
    if (rawDetail && !Array.isArray(rawDetail)) return false;
    const detail = (Array.isArray(rawDetail) ? rawDetail : []).slice(0, 1024)
        .filter((d) => isRecord(d)
            && (typeof field(d, "key") === "string" || typeof field(d, "key") === "number"));
    if (Array.isArray(rawDetail) && rawDetail.length && !detail.length) return false;
    if (!detail.length) {
        const type = codeKey(field(fieldDef, "field_type")) || codeKey(field(fieldDef, "type"));
        if (type === "number") {
            if (typeof value === "number") return Number.isFinite(value);
            return typeof value === "string" && value.length <= 64
                && value.trim() !== "" && Number.isFinite(Number(value.trim()));
        }
        if (type === "boolean") {
            return typeof value === "boolean" || ["true", "false"].includes(codeKey(value));
        }
        return true;
    }
    const known = new Set(detail.map((d) => String(field(d, "key"))));
    const knownValue = (v) => (typeof v === "string" || typeof v === "number")
        && known.has(String(v));
    if (Array.isArray(value)) return value.length <= 256 && value.every(knownValue);
    return knownValue(value);
}

// Preserve every typed field that is still valid under the new
// category; report the dropped keys so the UI can warn (and only warn)
// when something is actually lost. Media/location/contact/title/price
// live outside custom_fields and are never touched by a category change.
export function preserveCompatibleFields(input) {
    const src = isRecord(input) ? input : {};
    const categories = field(src, "categories");
    const categoryKey = field(src, "categoryKey");
    const subcategoryKey = field(src, "subcategoryKey");
    const customFields = field(src, "customFields");
    const cat = findCategory(categories, categoryKey);
    const fieldsByKey = new Map();
    for (const f of fieldsOf(cat)) {
        const k = field(f, "key");
        if (!fieldsByKey.has(k)) fieldsByKey.set(k, []);
        fieldsByKey.get(k).push(f);
    }
    const kept = {};
    const dropped = [];
    // Bounded scan: a malformed huge custom_fields object must not turn
    // a category switch into an unbounded loop; throwing getters on
    // individual values degrade to "dropped", never a crash.
    const cf = isRecord(customFields) ? customFields : {};
    for (const key of Object.keys(cf).slice(0, 1024)) {
        const value = field(cf, key);
        if (DANGEROUS_KEYS.has(key)) { if (!isEmptyValue(value)) dropped.push(key); continue; }
        if (isEmptyValue(value)) continue;
        if (SYSTEM_CF_KEYS.includes(key)) { kept[key] = value; continue; }
        // Mirror keys are re-derived from the subcategory by the caller.
        if (["service_type", "animal_type", "property_type"].includes(key)) continue;
        const fieldDef = (fieldsByKey.get(key) || []).find((f) =>
            fieldApplicable(f, subcategoryKey)
            && valueValidForField(f, value));
        if (fieldDef) {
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
    const cats = (Array.isArray(categories) ? categories : []).slice(0, 512);
    const labelOf = (key) => {
        for (const c of cats) {
            const f = fieldsOf(c).find((x) => field(x, "key") === key);
            if (f) {
                let picked = "";
                if (typeof pickLabel === "function") {
                    try { picked = strOf(pickLabel(f)); } catch (_) { picked = ""; }
                }
                return picked || strOf(field(f, "label"))
                    || strOf(field(f, "label_ar")) || key;
            }
        }
        return key;
    };
    return (Array.isArray(dropped) ? dropped : []).slice(0, 512)
        .filter((k) => typeof k === "string" && k && k.length <= 256).map(labelOf);
}

// Client-side validation of an AI field suggestion against the taxonomy
// before it can be applied: known field, applicable subcategory, value
// inside the option set / numeric / boolean as the field demands.
export function validateAiFieldSuggestion(input) {
    const src = isRecord(input) ? input : {};
    const suggestion = field(src, "suggestion");
    const suggestionKey = isRecord(suggestion) ? field(suggestion, "key") : "";
    const suggestionValue = isRecord(suggestion) ? field(suggestion, "value") : undefined;
    if (!isRecord(suggestion) || typeof suggestionKey !== "string" || !suggestionKey
        || suggestionKey.length > 256 || isEmptyValue(suggestionValue)) return false;
    const cat = findCategory(field(src, "categories"), field(src, "categoryKey"));
    const fieldDef = fieldsOf(cat).find((f) => field(f, "key") === suggestionKey
        && fieldApplicable(f, field(src, "subcategoryKey")));
    if (!fieldDef) return false;
    return valueValidForField(fieldDef, suggestionValue);
}

export function isMeaningfulDraft(form) {
    if (!isRecord(form)) return false;
    const rawCf = field(form, "custom_fields");
    const cf = isRecord(rawCf) ? rawCf : {};
    const hasText = (v) => Boolean(strOf(v));
    const hasScalar = (v) => hasText(v) || (typeof v === "number" && Number.isFinite(v) && v !== 0);
    const images = field(form, "images");
    const videos = field(form, "videos");
    return Boolean(
        hasScalar(field(form, "category")) || hasText(field(form, "title"))
        || hasText(field(form, "description"))
        || hasScalar(field(form, "price")) || hasScalar(field(form, "city"))
        || (Array.isArray(images) && images.length)
        || (Array.isArray(videos) && videos.length)
        || Object.keys(cf).slice(0, 2000)
            .some((k) => { const v = field(cf, k); return !isEmptyValue(v) && v !== false; })
    );
}

export function sellerTypeDefault(user) {
    const raw = codeKey(field(user, "account_type"))
        || codeKey(field(user, "seller_type")) || codeKey(field(user, "type"));
    if (["dealer", "business", "store", "showroom", "company"].includes(raw)) return "dealer";
    return "individual";
}

// Factual title suggestion from chosen specs, incl. real-estate
// type/rooms/area. `labels` carries localized unit words from the screen
// ({rooms, areaUnit}); values that are stable option keys are skipped
// unless they are brand/model identity values.
export function suggestedTitle(form, cat, sub, pickName, labels = {}) {
    const safeLabels = isRecord(labels) ? labels : {};
    const rawCf = field(form, "custom_fields");
    const cf = isRecord(rawCf) ? rawCf : {};
    const nameOf = (node) => {
        if (typeof pickName === "function") {
            try { return strOf(pickName(node)); } catch (_) { return ""; }
        }
        return strOf(field(node, "name")) || strOf(field(node, "name_ar"));
    };
    const raw = (...keys) => {
        for (const k of keys) {
            const v = field(cf, k);
            if (typeof v === "string" && v.trim()) return v.trim().slice(0, 128);
            if (typeof v === "number" && Number.isFinite(v)) return String(v);
        }
        return "";
    };
    const category = codeKey(field(form, "category"));
    const parts = [];
    if (category === "realestate") {
        parts.push(nameOf(sub));
        if (raw("rooms")) parts.push(`${raw("rooms")} ${strOf(field(safeLabels, "rooms"))}`.trim());
        if (raw("area_m2", "area")) parts.push(`${raw("area_m2", "area")} ${strOf(field(safeLabels, "areaUnit"))}`.trim());
        if (raw("deal_type") && strOf(field(safeLabels, "dealType"))) {
            parts.push(strOf(field(safeLabels, "dealType")));
        }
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
    // Bounded: cap the line count and each line before joining so a
    // malformed huge array is never scanned/joined whole.
    return (Array.isArray(lines) ? lines : []).slice(0, 256)
        .filter((l) => typeof l === "string" && l.trim())
        .map((l) => l.slice(0, 4000)).join("\n").slice(0, 4000);
}

export function makeClientId(prefix) {
    const safe = (typeof prefix === "string" ? prefix.slice(0, 64).trim() : "")
        .replace(/[^A-Za-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "") || "id";
    return `${safe}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

// Error visibility (owner complaint: red errors before any attempt):
// a field error is shown only after a publish/next attempt, or after
// the seller touched that field and left it. Untouched fields stay
// neutral no matter what validation already knows.
export function visibleFieldErrors(errors, gate) {
    const src = isRecord(errors) ? errors : {};
    const g = isRecord(gate) ? gate : {};
    const attempted = field(g, "attempted") === true;
    const touchedRaw = field(g, "touched");
    const touched = new Set((Array.isArray(touchedRaw) ? touchedRaw : [])
        .slice(0, 512).filter((k) => typeof k === "string" && k.length <= 128));
    const out = {};
    for (const key of Object.keys(src).slice(0, 512)) {
        const msg = field(src, key);
        if (typeof msg !== "string" || !msg) continue;
        if (attempted || touched.has(key)) out[key] = msg;
    }
    return out;
}

// Auto-advance target after a discrete spec choice (brand, model,
// condition...): the next still-empty required field in form order,
// wrapping to an earlier empty required field only when none follow.
// Returns "" when every required field is filled (caller moves on to
// title/price). Pure so web/mobile advance identically.
export function nextEmptyRequiredFieldKey(fields, values, afterKey) {
    const list = (Array.isArray(fields) ? fields : []).slice(0, 512)
        .filter((f) => isRecord(f) && typeof field(f, "key") === "string"
            && field(f, "key") && field(f, "required") === true);
    const vals = isRecord(values) ? values : {};
    const empty = (f) => isEmptyValue(field(vals, field(f, "key")));
    const idx = list.findIndex((f) => field(f, "key") === afterKey);
    const ordered = idx >= 0
        ? [...list.slice(idx + 1), ...list.slice(0, idx)]
        : list;
    const hit = ordered.find(empty);
    return hit ? field(hit, "key") : "";
}
