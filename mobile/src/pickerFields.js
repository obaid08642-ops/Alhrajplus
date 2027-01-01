// Picker-field rules for the posting form (post-fields scroll fix,
// 2027-01-01). One pure implementation shared by web and mobile
// (mobile/src/pickerFields.js is the same file) so the two posting
// forms can never disagree about which fields are lists.
//
// Owner-reported root causes this encodes away:
//   * brand/model/year rendered as free text: the taxonomy ships
//     brand/model as catalog fields (options arrive async) and year
//     as a plain number, and several identity variants (motorcycle
//     model, phone-accessory brand, compatible model, electronics
//     model, kids/sports brand...) as plain text. Every field with
//     known options is a searchable scroll picker; a field whose
//     category has no option data yet is still a picker whose only
//     row is the explicit "other / write it manually" choice —
//     free text is never the default surface.
//   * typing one letter jumped to the next field: the cascade
//     advance fired from the generic change handler, so the first
//     keystroke in a free-text brand/model counted as a "choice".
//     Advance is now allowed ONLY after a picker selection (or a
//     completed OTP, handled by the auth screens, not here).

export const OTHER_KEY = "other";

/** Year-like number fields: known finite options, always a list. */
export const YEAR_FIELD_KEYS = [
    "year", "compatible_year_from", "compatible_year_to",
    "tire_production_year",
];

/** Text-typed identity/type fields that are classified choices, not
 *  prose. With catalog/cascade options they list them; without data
 *  they offer only the explicit manual choice. Genuinely free text
 *  (plate_number, company_name, author, dimensions...) is absent. */
export const MANUAL_PICKER_KEYS = [
    "brand", "model", "trim", "compatible_brand", "compatible_model",
    "item_type", "part_type", "collectible_type", "plant_type",
    "falcon_type", "equipment_type", "color", "cpu", "gpu", "origin",
    "capacity", "size", "thobe_size", "seat_class",
];

const isRecord = (v) => !!v && typeof v === "object" && !Array.isArray(v);
const text = (v, cap = 128) => (typeof v === "string" ? v.trim().slice(0, cap)
    : typeof v === "number" && Number.isFinite(v) ? String(v) : "");

export function isOtherKey(value) {
    return text(value, 32).toLowerCase() === OTHER_KEY;
}

export function fieldTypeOf(field) {
    return isRecord(field)
        ? text(field.field_type || field.type, 32).toLowerCase() : "";
}

/** Catalog that feeds a field, inferring the cascade catalog for
 *  text-typed brand/model variants the taxonomy did not tag. */
export function catalogNameFor(field, categoryKey) {
    if (!isRecord(field)) return "";
    const tagged = text(field.catalog, 64);
    if (tagged) return tagged;
    const key = text(field.key, 64);
    const cat = text(categoryKey, 64);
    if (["brand", "model", "trim", "compatible_brand",
        "compatible_model"].includes(key)
        && ["cars", "auctions"].includes(cat)) return "cars";
    if (["brand", "model", "color"].includes(key)
        && cat === "phones") return "phones";
    return "";
}

/** How a field must render: "picker" (searchable scroll list),
 *  "multi" (chips), or null (plain input: prose/number/date/url). */
export function pickerKind(field, categoryKey) {
    if (!isRecord(field)) return null;
    const type = fieldTypeOf(field);
    const key = text(field.key, 64);
    if (type === "multi") return "multi";
    if (["select", "catalog", "boolean"].includes(type)) return "picker";
    if (YEAR_FIELD_KEYS.includes(key)) return "picker";
    if (MANUAL_PICKER_KEYS.includes(key)) return "picker";
    if (catalogNameFor(field, categoryKey)) return "picker";
    return null;
}

export function isYearField(field) {
    return isRecord(field) && YEAR_FIELD_KEYS.includes(text(field.key, 64));
}

/** Dependent-picker cascade: which parent value scopes this field's
 *  options, and which catalog level serves them. Null when the
 *  field's options do not depend on another field. */
export function cascadeParent(field, categoryKey) {
    if (!isRecord(field)) return null;
    const key = text(field.key, 64);
    const cat = text(categoryKey, 64);
    const catalog = catalogNameFor(field, cat);
    if (key === "model" && catalog) {
        return { parentKey: "brand", catalog, level: "models" };
    }
    if (key === "model" && cat === "electronics") {
        // No model data for electronics brands yet: the picker is
        // manual-only, but the brand -> model order still holds.
        return { parentKey: "brand", catalog: "", level: "manual" };
    }
    if (key === "compatible_model") {
        return { parentKey: "compatible_brand", catalog: "cars",
            level: "models" };
    }
    if (key === "trim" && catalog === "cars") {
        return { parentKey: "model", catalog, level: "trims" };
    }
    if (key === "color" && cat === "phones") {
        return { parentKey: "model", catalog: "phones", level: "colors" };
    }
    return null;
}

/** Descending year options bounded by the field's own min/max (the
 *  server-valid range), so every valid year is pickable and no
 *  invalid year is. */
export function yearOptions(field, nowYear) {
    const now = Number.isInteger(nowYear) ? nowYear
        : new Date().getFullYear();
    const bound = (v, fallback) => (typeof v === "number"
        && Number.isFinite(v) ? Math.trunc(v)
        : typeof v === "string" && /^\d{4}$/.test(v.trim())
            ? Number(v) : fallback);
    let max = bound(isRecord(field) ? field.max : null, now + 1);
    let min = bound(isRecord(field) ? field.min : null, now - 40);
    max = Math.min(Math.max(max, 1900), now + 2);
    min = Math.max(Math.min(min, max), 1900);
    const out = [];
    for (let y = max; y >= min && out.length < 200; y -= 1) {
        out.push({ key: String(y), label: String(y), label_ar: String(y) });
    }
    return out;
}

/** Whether the explicit manual row belongs in this field's list.
 *  Open-ended fields (catalog / manual-picker) always offer it;
 *  closed select lists offer it only when the taxonomy already
 *  includes it (the server rejects unlisted select values, so
 *  inventing "other" there would break publishing). */
export function allowsOther(field, categoryKey, options) {
    const type = fieldTypeOf(field);
    if (type === "catalog") return true;
    if (type === "select" || type === "multi" || type === "boolean") {
        return (Array.isArray(options) ? options : [])
            .some((o) => isRecord(o) && isOtherKey(o.key));
    }
    if (isYearField(field)) return false;
    return pickerKind(field, categoryKey) === "picker";
}

/** Normalize an option list for display: dedupe, fold any catalog
 *  "Other" row into the single explicit manual row pinned last. */
export function withOtherOption(options, otherLabel, allowOther) {
    const seen = new Set();
    const out = [];
    let hadOther = false;
    for (const o of Array.isArray(options) ? options : []) {
        if (!isRecord(o)) continue;
        const key = text(o.key, 200);
        if (!key) continue;
        if (isOtherKey(key)) { hadOther = true; continue; }
        if (seen.has(key)) continue;
        seen.add(key);
        out.push({ key, label: text(o.label, 200) || key,
            label_ar: text(o.label_ar, 200) });
    }
    if (allowOther || hadOther) {
        out.push({ key: OTHER_KEY,
            label: text(otherLabel, 100) || OTHER_KEY, label_ar: "" });
    }
    return out;
}

const fold = (v) => text(v, 200).toLowerCase()
    .normalize("NFKD").replace(/[\u0300-\u036f]/g, "")
    .replace(/[إأآ]/g, "ا").replace(/ة/g, "ه").replace(/ى/g, "ي")
    .replace(/[٠-٩]/g, (d) => String("٠١٢٣٤٥٦٧٨٩".indexOf(d)));

/** Search inside a picker list (label, Arabic label, or key). */
export function filterOptions(options, query) {
    const q = fold(query);
    const rows = Array.isArray(options) ? options : [];
    if (!q) return rows;
    return rows.filter((o) => isRecord(o)
        && (fold(o.label).includes(q) || fold(o.label_ar).includes(q)
            || fold(o.key).includes(q)));
}

/** The one advance rule: only a completed picker selection may move
 *  focus/scroll to the next field. Typing (text, number, manual
 *  "other" entry, picker search) never advances. */
export function shouldAdvanceOnChange(source) {
    return source === "picker";
}

/** Required-field emptiness including the manual row: choosing
 *  "other" without writing the value is still missing. */
export function isMissingPickerValue(field, values) {
    if (!isRecord(field) || !isRecord(values)) return true;
    const key = text(field.key, 64);
    const value = values[key];
    if (value === undefined || value === null || value === ""
        || (Array.isArray(value) && !value.length)) return true;
    if (isOtherKey(value)) {
        return !text(values[`${key}_other`], 500);
    }
    if (Array.isArray(value) && value.some((v) => isOtherKey(v))) {
        return !text(values[`${key}_other`], 500);
    }
    return false;
}

/** Posting journey steps (owner directive 2027-01-01, merged):
 *  six steps — photos, category, details (identity+specs in one
 *  taxonomy box, optional folded), price+location, title+
 *  description, contact+review. The old eight split identity from
 *  specs and price from location, so sellers tapped through
 *  near-empty screens and step labels truncated. Both clients
 *  render the same six; stepPartForField still partitions fields
 *  identity/specs/price so none is duplicated or dropped. */
export const POST_STEP_KEYS = [
    "photos", "category", "details",
    "price_location", "description", "review",
];

/** Persisted wizard step from the old 8-step journey -> 6-step.
 *  Values already in 0..5 from a new draft pass through only when
 *  the caller knows they are new; restore paths always run this
 *  on stored values, and mapping is idempotent for 0/1/2 and
 *  sends old 3/4/5/6/7 to their merged homes. New drafts store
 *  the step under the same key, so a new 3 (price+location)
 *  restored through this map lands on 2 (details) — one step
 *  back, never forward past unfilled work. */
export function migrateWizardStep(value) {
    if (!Number.isInteger(value) || value < 0 || value > 7) return null;
    return [0, 1, 2, 2, 3, 3, 4, 5][value];
}

const IDENTITY_STEP_KEYS = [
    "brand", "model", "trim", "year", "compatible_brand",
    "compatible_model", "compatible_year_from", "compatible_year_to",
    "item_type", "equipment_type", "appliance_type", "furniture_type",
    "sport_type", "breed", "part_type",
];
const PRICE_STEP_KEYS = [
    "salary_min", "salary_max", "salary_period", "pricing_type", "rate",
];

/** Which journey step a taxonomy field belongs to. */
export function stepPartForField(field) {
    if (!isRecord(field)) return "specs";
    const key = text(field.key, 64);
    if (PRICE_STEP_KEYS.includes(key)) return "price";
    if (IDENTITY_STEP_KEYS.includes(key) || field.group === "identity") {
        return "identity";
    }
    return "specs";
}
