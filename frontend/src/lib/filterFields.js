// Search-filter field rules (search/post spec link, 2027-01-01).
//
// One pure implementation deciding which taxonomy fields become
// search filters, so the filter surface can never disagree with the
// posting form about brand/model/year/specs for ANY category:
//
//   * Category alone (no subcategory) shows the UNION of the
//     category's fields across its subcategories. Before this, the
//     posting scoping rule was reused for filters, so picking
//     "phones" or "cars" without a subcategory showed only the one
//     unscoped field (negotiable) — no brand, no model, no year.
//   * Duplicate keys across subcategories (catalog model for
//     smartphones, text model for smart watches...) merge into one
//     filter, preferring the variant with real option data, unioning
//     options_detail so no stored value becomes unfilterable.
//   * A classified field is filterable by construction (select /
//     catalog / multi / boolean / year / manual-picker / number /
//     date range), not only when the DB seed flag says so: several
//     categories shipped most specs non-filterable (services 7/36),
//     leaving subcategory searches with no spec filters at all.
//     Prose/identifier/url/datetime fields never become filters.

import { fieldTypeOf, pickerKind } from "./pickerFields";

const isRecord = (v) => !!v && typeof v === "object" && !Array.isArray(v);
const text = (v, cap = 128) => (typeof v === "string" ? v.trim().slice(0, cap)
    : typeof v === "number" && Number.isFinite(v) ? String(v) : "");
const stringList = (v) => (Array.isArray(v)
    ? v.filter((x) => typeof x === "string") : []);

/** Never a filter: identifiers, prose, links, auction internals and
 *  seller-private licence numbers. Everything else classified is. */
export const FILTER_EXCLUDE_KEYS = new Set([
    "plate_number", "oem_part_number", "vin", "imei",
    "inspection_report_url", "virtual_tour_url", "portfolio_url",
    "model_3d_url", "agent_license", "ad_license_number",
    "deed_number", "plan_number", "property_boundaries",
    "trakheesi_permit", "fal_expiry_date", "warranty_expiry",
    "ev_battery_warranty_until", "traffic_department",
    "job_title", "company_name", "skills_other",
    "nationality_preference", "service_area",
    "pickup_location", "dropoff_location", "provenance",
    "event_name", "title", "author", "era", "stones",
    "dimensions", "weight", "min_order", "number_pattern",
    "starting_bid", "min_increment", "end_date",
    "experience_level", // derived from experience at save time
]);

export function isFilterableField(field, categoryKey) {
    if (!isRecord(field)) return false;
    const key = text(field.key, 64);
    if (!key || FILTER_EXCLUDE_KEYS.has(key)) return false;
    if (key.endsWith("_other")) return false;
    const type = fieldTypeOf(field);
    if (type === "url" || type === "datetime") return false;
    if (pickerKind(field, categoryKey)) return true;
    if (type === "number" || type === "date") return true;
    // Genuine free text only when the taxonomy explicitly marked it
    // filterable (compound/developer/game title): exact-match text
    // filter, same stored value the posting form saved.
    return type === "text" && field.filterable === true;
}

// Variant preference when the same key exists per subcategory:
// real option data beats a manual-only variant.
const variantRank = (field) => {
    const type = fieldTypeOf(field);
    if (type === "catalog") return 5;
    if (type === "select" || type === "multi" || type === "boolean") return 4;
    if (Array.isArray(field.options_detail) && field.options_detail.length) return 3;
    if (type === "number" || type === "date") return 2;
    return 1;
};

function resolveVariant(field, subcategory) {
    if (!Array.isArray(field.variants) || !field.variants.length) return field;
    const sub = text(subcategory, 100);
    if (sub) {
        const match = field.variants.find((v) => isRecord(v) && text(v.key, 64)
            && (!stringList(v.subcategories).length
                || stringList(v.subcategories).includes(sub)));
        if (match) return match;
    }
    return field;
}

function mergeField(a, b) {
    const [winner, loser] = variantRank(b) > variantRank(a) ? [b, a] : [a, b];
    const options = [];
    const seen = new Set();
    for (const row of [...(Array.isArray(winner.options_detail)
        ? winner.options_detail : []),
    ...(Array.isArray(loser.options_detail) ? loser.options_detail : [])]) {
        if (!isRecord(row)) continue;
        const k = text(row.key, 200)
            || (typeof row.key === "boolean" ? String(row.key) : "");
        if (!k || seen.has(k)) continue;
        seen.add(k); options.push(row);
        if (options.length >= 2000) break;
    }
    return {
        ...loser, ...winner,
        options_detail: options.length ? options : winner.options_detail,
        subcategories: [...new Set([...stringList(a.subcategories),
            ...stringList(b.subcategories)])],
        required: Boolean(a.required || b.required),
        filterable: Boolean(a.filterable || b.filterable),
        catalog: text(winner.catalog, 64) || text(loser.catalog, 64) || undefined,
        min: winner.min !== undefined ? winner.min : loser.min,
        max: winner.max !== undefined ? winner.max : loser.max,
    };
}

const IDENTITY_ORDER = [
    "brand", "model", "trim", "compatible_brand", "compatible_model",
    "year", "compatible_year_from", "compatible_year_to",
    "item_type", "equipment_type", "appliance_type", "furniture_type",
    "sport_type", "breed", "part_type", "deal_type", "post_type",
    "condition",
];

function fieldOrder(field) {
    const idx = IDENTITY_ORDER.indexOf(text(field.key, 64));
    if (idx >= 0) return idx;
    const order = typeof field.order === "number" && Number.isFinite(field.order)
        ? field.order : 500;
    return 100 + order;
}

/**
 * Filter fields for a category (+ optional subcategory), merged and
 * ordered identity-first. With a subcategory the posting scoping
 * applies; without one, the union across subcategories applies so
 * brand/model/year are present the moment a category is picked.
 */
export function filterFieldsFor(category, subcategory) {
    if (!isRecord(category)) return [];
    const catKey = text(category.key, 64);
    const sub = text(subcategory, 100);
    const byKey = new Map();
    for (const raw of Array.isArray(category.fields) ? category.fields : []) {
        if (!isRecord(raw) || !text(raw.key, 64)) continue;
        const field = resolveVariant(raw, sub);
        if (!isRecord(field) || !text(field.key, 64)) continue;
        const scopes = stringList(field.subcategories);
        if (sub && scopes.length && !scopes.includes(sub)) continue;
        const vw = isRecord(field.visible_when) ? field.visible_when : null;
        if (sub && vw) {
            if (Array.isArray(vw.subcategory_in)
                && !stringList(vw.subcategory_in).includes(sub)) continue;
            if (stringList(vw.subcategory_not_in).includes(sub)) continue;
        }
        if (!isFilterableField(field, catKey)) continue;
        const key = text(field.key, 64);
        byKey.set(key, byKey.has(key) ? mergeField(byKey.get(key), field) : field);
        if (byKey.size >= 120) break;
    }
    return [...byKey.values()]
        .sort((a, b) => fieldOrder(a) - fieldOrder(b));
}

/** Primary filters stay visible; the rest collapse behind one
 *  toggle (premium distribution: no 40-control wall, no empty gap).
 *  Identity + required + primary-prominence fields win, capped. */
export function splitFilterFields(fields, cap = 8) {
    const rows = Array.isArray(fields) ? fields : [];
    const primary = [];
    const more = [];
    for (const field of rows) {
        const key = text(field.key, 64);
        const isPrimary = IDENTITY_ORDER.includes(key)
            || field.required === true
            || field.prominence === "primary";
        if (isPrimary && primary.length < cap) primary.push(field);
        else more.push(field);
    }
    // A short category never hides its last one or two filters.
    if (more.length <= 2) return { primary: rows, more: [] };
    return { primary, more };
}

/** Drop cf values whose field is not applicable to the newly picked
 *  subcategory (they would filter invisibly), keeping everything
 *  still applicable — brand survives narrowing to a subcategory. */
export function pruneCfValue(fields, value) {
    if (!isRecord(value)) return {};
    const allowed = new Set();
    for (const field of Array.isArray(fields) ? fields : []) {
        const key = text(field && field.key, 64);
        if (key) { allowed.add(key); allowed.add(`${key}_other`); }
    }
    const out = {};
    for (const [key, v] of Object.entries(value)) {
        if (allowed.has(key) && v !== undefined && v !== null && v !== "") {
            out[key] = v;
        }
    }
    return out;
}

/** Cascade descendants reset when a parent filter changes, mirroring
 *  the posting form (new brand invalidates model/trim/color). */
export function filterDescendants(key) {
    switch (text(key, 64)) {
        case "brand": return ["model", "trim", "color"];
        case "model": return ["trim", "color"];
        case "compatible_brand": return ["compatible_model"];
        default: return [];
    }
}
