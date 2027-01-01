import { useEffect, useMemo, useRef, useState } from "react";
import api from "@/lib/api";
import { Icon } from "../components/ui";
import { advanceToTestId, localizedNodeLabel, optionKeyOf } from "@/lib/formUx";
import {
    allowsOther, cascadeParent, catalogNameFor, filterOptions,
    isMissingPickerValue, isOtherKey, isYearField, pickerKind,
    shouldAdvanceOnChange, stepPartForField, withOtherOption,
    yearOptions,
} from "@/lib/pickerFields";

/**
 * Taxonomy-driven custom fields (Phase 1 slice 1E).
 *
 * Renders the posting form's category fields entirely from the backend
 * taxonomy definition served by GET /meta/categories (fields with
 * field_type, options_detail stable keys + localized labels,
 * subcategories scoping, visible_when, catalog references) and
 * GET /meta/catalog/{name} for catalog fields (cars brand>model>trim,
 * phones brand>model, grouped catalogs scoped by subcategory).
 *
 * Replaces the hardcoded Arabic Boxes/Cascades lists: selected values
 * stored in custom_fields are stable keys, labels render in the UI
 * language. Legacy stored values that are not stable keys still display
 * as a selected extra option so old listings stay editable (the edit
 * flow additionally normalizes them via /meta/taxonomy-legacy-map).
 */

const catalogCache = new Map();

// Malformed-payload guards: taxonomy/catalog/props may be null,
// objects, duplicated, or oversized; nothing below may crash render
// or leak into a request/callback.
const isRecord = (v) => !!v && typeof v === "object" && !Array.isArray(v);
const safeText = (v, max) => (typeof v === "string" ? v.trim().slice(0, max)
    : typeof v === "number" && Number.isFinite(v) ? String(v).slice(0, max) : "");
const safeKey = (v) => (/^[A-Za-z0-9_-]{1,128}$/.test(safeText(v, 128))
    ? safeText(v, 128) : "");
const safeLang = (v) => (/^[a-z]{2,3}(-[A-Za-z]{2,4})?$/.test(safeText(v, 12))
    ? safeText(v, 12) : "ar");
const safeOrder = (v) => (typeof v === "number" && Number.isFinite(v) ? v : 0);
const safeBound = (v) => (typeof v === "number" && Number.isFinite(v) ? v
    : typeof v === "string" && v.trim() !== "" && Number.isFinite(Number(v))
        ? Number(v) : undefined);
const clip = (v, max) => (typeof v === "string" ? v.slice(0, max) : "");
function normOptions(raw, cap = 2000, lang = "ar") {
    const seen = new Set(); const out = [];
    for (const d of Array.isArray(raw) ? raw : []) {
        if (!isRecord(d)) continue;
        // Boolean taxonomy fields ship option keys true/false (and a
        // few catalogs numeric keys). safeText dropped them, leaving
        // a disabled dropdown with only "—" that looked broken.
        const key = optionKeyOf(d.key);
        const parentValue = safeText(d.parent_value, 128);
        if (!key || seen.has(`${parentValue}|${key}`)) continue;
        seen.add(`${parentValue}|${key}`);
        out.push({ key,
            label: localizedNodeLabel(d, lang) || key,
            label_ar: safeText(d.label_ar, 200),
            parent_value: parentValue });
        if (out.length >= cap) break;
    }
    return out;
}
export { normOptions as normalizeTaxonomyOptions };
function normFields(raw) {
    const seen = new Set(); const out = [];
    for (const f of Array.isArray(raw) ? raw : []) {
        if (!isRecord(f)) continue;
        const key = safeKey(f.key);
        if (!key || seen.has(key)) continue;
        seen.add(key); out.push(f);
        if (out.length >= 200) break;
    }
    return out;
}
const normValues = (v) => (isRecord(v) ? v : {});
function normErrors(raw) {
    const out = {};
    if (!isRecord(raw)) return out;
    for (const [k, v] of Object.entries(raw)) {
        const t = safeText(v, 500);
        if (t) out[k] = t;
    }
    return out;
}
const safeInputValue = (v) => (typeof v === "string" ? v.slice(0, 2000)
    : typeof v === "number" && Number.isFinite(v) ? String(v) : "");
function normSelected(v) {
    const rows = Array.isArray(v) ? v : (v === undefined || v === null || v === "" ? [] : [v]);
    const seen = new Set(); const out = [];
    for (const row of rows) {
        const t = safeText(row, 200);
        if (!t || seen.has(t)) continue;
        seen.add(t); out.push(t);
        if (out.length >= 100) break;
    }
    return out;
}
function safeDateValue(v, withTime) {
    if (typeof v !== "string") return "";
    const re = withTime ? /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/
        : /^\d{4}-\d{2}-\d{2}$/;
    return re.test(v) ? v.slice(0, withTime ? 16 : 10) : "";
}
function safeStringify(v) {
    try { return JSON.stringify(v) || ""; } catch (_) { return ""; }
}
const stringList = (v) => (Array.isArray(v)
    ? v.filter((x) => typeof x === "string") : []);



/** Stored country code, or "" when storage is blocked/unavailable.
 *  `typeof localStorage !== "undefined"` is not enough: with site data
 *  blocked, merely reading localStorage (or getItem) throws a
 *  SecurityError, which crashed the posting form and search filters
 *  during render. Callers already treat "" as "no stored country". */
export function storedCountry() {
    try { return safeText(localStorage.getItem("hp_country"), 8); } catch (_) { return ""; }
}

export function fetchCatalog(name, lang, params = {}) {
    const safeName = safeKey(name);
    if (!safeName) return Promise.resolve(null);
    const safeParams = {};
    if (isRecord(params)) {
        if (safeText(params.brand, 128)) safeParams.brand = safeText(params.brand, 128);
        if (safeText(params.model, 128)) safeParams.model = safeText(params.model, 128);
    }
    const safeLangValue = safeLang(lang);
    // Dialect labels are country-scoped: cache must key on country too
    // (the api interceptor attaches the same hp_country to the request).
    const cc = storedCountry();
    const cacheKey = [safeName, safeLangValue, cc, safeParams.brand || "",
        safeParams.model || ""].join("|");
    if (!catalogCache.has(cacheKey)) {
        if (catalogCache.size >= 100) {
            catalogCache.delete(catalogCache.keys().next().value);
        }
        let request;
        try {
            request = api.get(`/meta/catalog/${encodeURIComponent(safeName)}`,
                { params: { lang: safeLangValue, ...safeParams } })
                .then(({ data }) => (isRecord(data) ? data : null))
                .catch(() => null);
        } catch (_) { request = Promise.resolve(null); }
        // A transient failure must not poison the cache for the session.
        catalogCache.set(cacheKey, request.then((data) => {
            if (!data) catalogCache.delete(cacheKey);
            return data;
        }));
    }
    return catalogCache.get(cacheKey);
}

/** Pick the per-subcategory variant of a merged field, if any. */
export function resolveFieldVariant(field, subcategory) {
    if (!isRecord(field) || !Array.isArray(field.variants)
        || !field.variants.length) return field;
    const sub = safeText(subcategory, 100);
    if (sub) {
        const match = field.variants.find((v) => isRecord(v) && safeKey(v.key)
            && (!stringList(v.subcategories).length
                || stringList(v.subcategories).includes(sub)));
        if (match) return match;
    }
    return field;
}

/** Fields applicable to a subcategory (unscoped fields always apply). */
export function applicableFields(category, subcategory) {
    if (!isRecord(category)) return [];
    const sub = safeText(subcategory, 100);
    // Scope BEFORE dedupe: duplicate keys exist per subcategory
    // (cars model/year/condition, phones brand/model). Deduping
    // first kept the first variant, so boats/motorcycles lost
    // model/year and phone accessories lost brand/model. No
    // subcategory: only unscoped fields — never the union.
    const raw = (Array.isArray(category.fields) ? category.fields : [])
        .slice(0, 400)
        .filter((f) => isRecord(f) && safeKey(f.key))
        .map((f) => resolveFieldVariant(f, sub))
        .filter((f) => isRecord(f) && safeKey(f.key))
        .filter((f) => !stringList(f.subcategories).length
            || (sub && stringList(f.subcategories).includes(sub)));
    return normFields(raw);
}

export function isFieldVisible(field, subcategory, values) {
    if (!isRecord(field)) return false;
    const vw = field.visible_when;
    if (!isRecord(vw)) return true;
    const sub = safeText(subcategory, 100);
    if ("subcategory_in" in vw
        && !stringList(vw.subcategory_in).includes(sub)) return false;
    if (Array.isArray(vw.subcategory_not_in)
        && stringList(vw.subcategory_not_in).includes(sub)) return false;
    if (safeKey(vw.field)) {
        const current = normValues(values)[vw.field];
        const wanted = Array.isArray(vw.in) ? vw.in : [];
        if (!wanted.some((w) => (typeof w === "string"
            || typeof w === "number") && String(w) === String(current))) return false;
    }
    return true;
}

export function visibleFields(category, subcategory, values, excludeKeys = []) {
    const excluded = new Set(stringList(excludeKeys));
    return applicableFields(category, subcategory)
        .filter((f) => !excluded.has(f.key))
        .filter((f) => isFieldVisible(f, subcategory, values));
}

// Phase 3 slice 3B prominence contract (design §8): primary fields render
// in the basics section; secondary/advanced collapse under "more
// details". Required fields always render in basics even when secondary
// (e.g. seller_type, suggested from account type). Pure derived fields
// (experience_level from experience) are never asked. negotiable /
// auction end_date stay visible until the price-mode / duration UI lands
// in 3D/3G — their derive_from is contract, not yet client behaviour.
const HIDDEN_DERIVE_SOURCES = ["experience", "subcategory"];

export function isDerivedHidden(field) {
    return isRecord(field) && HIDDEN_DERIVE_SOURCES.includes(field.derive_from);
}

// One-page journey: basics ask only what the server requires plus the
// identity fields that name the item (brand/model/type — they also feed
// the smart title) and the salary/pricing composites. Every other
// optional field, however "primary" its prominence, collapses behind
// "more details" so the first screen stays short; a filled optional
// field or a validation error re-opens that section (see showMore), so
// no field or stored value is ever lost or unreachable.
const BASICS_COMPOSITE_KEYS = ["salary_min", "pricing_type"];
// Identity-group keys that are not naming fields (plate/company/compat
// details): optional, so they belong in more-details like the rest.
const BASICS_IDENTITY_EXCLUDE = new Set([
    "plate_number", "plate_type", "oem_part_number", "compatible_brand",
    "compatible_model", "company_name", "company_size", "employer_type",
    "industry",
]);

export function groupFieldsByProminence(fields) {
    const primary = [];
    const more = [];
    for (const f of normFields(fields)) {
        if (isDerivedHidden(f)) continue;
        // Required + suggest_from (e.g. seller_type from account) is
        // prefilled and correctable in more-details (design §8.3), not a
        // basics ask; a validation error force-opens more-details.
        if ((f.required && !f.suggest_from)
            || BASICS_COMPOSITE_KEYS.includes(f.key)
            || (f.prominence === "primary" && f.group === "identity"
                && !BASICS_IDENTITY_EXCLUDE.has(f.key))) {
            primary.push(f);
        } else {
            more.push(f);
        }
    }
    const byOrder = (a, b) => safeOrder(a.order) - safeOrder(b.order);
    primary.sort(byOrder);
    more.sort(byOrder);
    return { primary, more };
}

const isEmpty = (v) => v === undefined || v === null || v === "" || (Array.isArray(v) && !v.length);

/**
 * Client mirror of the server required-field rule (create only):
 * applicable + visible required fields must be filled. `experience`
 * is satisfied by the harvested `experience_level` (server parity).
 * Returns the first missing field definition, or null.
 */
export function firstMissingRequired(category, subcategory, values, excludeKeys = []) {
    for (const f of visibleFields(category, subcategory, values, excludeKeys)) {
        if (!f.required || isDerivedHidden(f)) continue;
        if (!isMissingPickerValue(f, normValues(values))) continue;
        if (f.key === "experience" && !isEmpty(normValues(values).experience_level)) continue;
        return f;
    }
    return null;
}

// Subcategories where a service area is a real question (crew travels to
// the customer); elsewhere service_area is a collapsed optional defaulted
// to the listing city (design §5#13, closure item 9).
export const SERVICE_AREA_SUBCATEGORIES = [
    "cleaning", "pest_control", "domestic_workers", "moving",
    "car_transport", "delivery", "maintenance", "plumbing", "electrical",
];

// Composite-consumed keys: rendered inside their composite, never alone.
export const COMPOSITE_CHILDREN = ["salary_max", "salary_period", "rate"];

export function missingRequiredFields(category, subcategory, values, excludeKeys = []) {
    return visibleFields(category, subcategory, values, excludeKeys)
        .filter((f) => f.required && !isDerivedHidden(f)
            && isMissingPickerValue(f, normValues(values))
            && !(f.key === "experience" && !isEmpty(normValues(values).experience_level)));
}

/** Catalog options with the field's embedded options_detail as the
 *  fallback whenever the catalog payload is missing OR empty (a 200
 *  with entries: [] must not blank a field that ships real options,
 *  e.g. car/phone brands). Grouped catalogs fall back the same way. */
export function resolveCatalogOptions(field, data, subcategory, lang = "ar") {
    const embedded = normOptions(isRecord(field) ? field.options_detail : null, 2000, lang);
    if (!isRecord(data)) return embedded;
    if (isRecord(data.groups)) {
        const sub = safeText(subcategory, 100);
        const grouped = normOptions(Array.isArray(data.groups[sub])
            ? data.groups[sub]
            : Object.values(data.groups).flat(), 2000, lang);
        return grouped.length ? grouped : embedded;
    }
    const entries = normOptions(data.entries, 2000, lang);
    return entries.length ? entries : embedded;
}

export default function TaxonomyFields({
    category,
    subcategory,
    value,
    onChange,
    tr: trProp,
    lang,
    excludeKeys = [],
    title,
    icon,
    priceCell = null,
    children = null,
    errors = {},
    forceMoreOpen = false,
    context = {},
    onMoreToggle = null,
    onFieldFilled = null,
    currency = "",
    stepPart = null,
}) {
    const values = normValues(value);
    const safeErrors = normErrors(errors);
    const safeContext = isRecord(context) ? context : {};
    const tr = typeof trProp === "function" ? trProp : (v) => safeText(v, 500);
    const emit = typeof onChange === "function" ? onChange : () => {};
    const sub = safeText(subcategory, 100);
    const langSafe = safeLang(lang);
    const exclude = stringList(excludeKeys);
    const catKey = isRecord(category) ? safeKey(category.key) : "";
    const safeTitle = typeof title === "string" || (typeof title === "number"
        && Number.isFinite(title)) ? title : null;
    const safeCurrency = safeText(currency, 12);
    const fields = useMemo(
        () => visibleFields(category, sub, values, exclude),
        // values change identity every keystroke; visible_when depends on
        // a handful of trigger fields, so recompute is cheap and correct.
        // eslint-disable-next-line react-hooks/exhaustive-deps
        [category, sub, safeStringify(values), exclude.join(",")]
    );
    // Journey step partition (identity/specs/price): each field
    // renders in exactly one step; catalogs still load for all.
    const stepPartSafe = ["identity", "specs", "price", "details"]
        .includes(stepPart) ? stepPart : null;
    const renderFields = stepPartSafe === "details"
        ? fields.filter((f) => stepPartForField(f) !== "price")
        : stepPartSafe
            ? fields.filter((f) => stepPartForField(f) === stepPartSafe)
            : fields;
    const [catalogs, setCatalogs] = useState({});
    const [catalogState, setCatalogState] = useState({});
    const [retryNonce, setRetryNonce] = useState(0);
    const [moreOpen, setMoreOpen] = useState(false);

    // Every catalog a picker needs, including the inferred cascade
    // catalogs for text-typed brand/model variants (motorcycles,
    // phone accessories, auctions, compatible parts...).
    const catalogNames = useMemo(
        () => [...new Set(fields
            .map((f) => safeKey(catalogNameFor(f, catKey)))
            .filter(Boolean))],
        [fields, catKey]
    );

    useEffect(() => {
        let cancelled = false;
        const cc = storedCountry();
        catalogNames.forEach((name) => {
            const cacheKey = `${name}|${langSafe}|${cc}`;
            if (catalogs[cacheKey]) return;
            setCatalogState((st) => (st[name] === "ready" ? st
                : { ...st, [name]: "loading" }));
            fetchCatalog(name, langSafe).then((data) => {
                if (cancelled) return;
                if (data) {
                    setCatalogs((c) => ({ ...c, [cacheKey]: data }));
                    setCatalogState((st) => ({ ...st, [name]: "ready" }));
                } else {
                    // A failed catalog shows loading/error + retry in
                    // the picker, never a free-text fallback.
                    setCatalogState((st) => ({ ...st, [name]: "error" }));
                }
            });
        });
        return () => { cancelled = true; };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [catalogNames.join(","), langSafe, retryNonce]);

    // Cascade children keyed by parent values: brand -> models,
    // compatible_brand -> compatible models, model -> trims (cars)
    // or colors (phones). "other" parents have no catalog children:
    // the child picker then offers only the explicit manual row.
    const brandValue = safeText(values.brand, 128);
    const modelValue = safeText(values.model, 128);
    const compatBrandValue = safeText(values.compatible_brand, 128);
    const cascadeCatalog = ["cars", "auctions"].includes(catKey) ? "cars"
        : catKey === "phones" ? "phones" : null;
    const [cascade, setCascade] = useState({
        models: [], compatModels: [], trims: [], colors: [],
    });
    const [cascadeState, setCascadeState] = useState({});

    const loadCascade = (slot, catalog, params) => {
        let cancelled = false;
        setCascade((c) => ({ ...c, [slot]: [] }));
        setCascadeState((st) => ({ ...st, [slot]: "loading" }));
        fetchCatalog(catalog, langSafe, params).then((data) => {
            if (cancelled) return;
            if (!data) {
                setCascadeState((st) => ({ ...st, [slot]: "error" }));
                return;
            }
            const rows = slot === "colors"
                ? normOptions((Array.isArray(data.color) ? data.color : [])
                    .map((c) => ({ key: c, label: c })), 2000, langSafe)
                : normOptions(data.entries, 2000, langSafe);
            setCascade((c) => ({ ...c, [slot]: rows }));
            setCascadeState((st) => ({ ...st, [slot]: "ready" }));
        });
        return () => { cancelled = true; };
    };

    useEffect(() => {
        if (!cascadeCatalog || !brandValue || isOtherKey(brandValue)) {
            setCascade((c) => ({ ...c, models: [], trims: [], colors: [] }));
            return undefined;
        }
        return loadCascade("models", cascadeCatalog, { brand: brandValue });
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [cascadeCatalog, brandValue, langSafe, retryNonce]);

    useEffect(() => {
        if (!compatBrandValue || isOtherKey(compatBrandValue)) {
            setCascade((c) => ({ ...c, compatModels: [] }));
            return undefined;
        }
        return loadCascade("compatModels", "cars",
            { brand: compatBrandValue });
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [compatBrandValue, langSafe, retryNonce]);

    useEffect(() => {
        if (cascadeCatalog !== "cars" || !brandValue || !modelValue
            || isOtherKey(brandValue) || isOtherKey(modelValue)) {
            setCascade((c) => (c.trims.length ? { ...c, trims: [] } : c));
            return undefined;
        }
        return loadCascade("trims", "cars",
            { brand: brandValue, model: modelValue });
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [cascadeCatalog, brandValue, modelValue, langSafe, retryNonce]);

    useEffect(() => {
        if (catKey !== "phones" || !brandValue || !modelValue
            || isOtherKey(brandValue) || isOtherKey(modelValue)) {
            setCascade((c) => (c.colors.length ? { ...c, colors: [] } : c));
            return undefined;
        }
        return loadCascade("colors", "phones",
            { brand: brandValue, model: modelValue });
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [catKey, brandValue, modelValue, langSafe, retryNonce]);

    // suggest_from honoured generally (closure item 6): prefill from the
    // source (listing title / subcategory / account type / starting bid /
    // intent), keep syncing while the field is untouched (empty or still
    // equal to the previous source/suggestion), never overwrite an edit.
    const suggestStateRef = useRef({});
    useEffect(() => {
        const patch = {};
        const sourceFor = (field) => {
            switch (field.suggest_from) {
                case "listing_title": return safeText(safeContext.title, 500);
                case "profile:account_type": return safeText(safeContext.sellerType, 100);
                case "intent": return safeText(values.post_type, 100);
                case "starting_bid": {
                    const start = typeof safeContext.startingBid === "number"
                        ? safeContext.startingBid
                        : parseFloat(safeText(safeContext.startingBid, 32));
                    return Number.isFinite(start) && start > 0 && start <= 1e12
                        ? String(Math.max(1, Math.round(start * 0.01))) : "";
                }
                case "subcategory": {
                    if (field.key === "appliance_type") {
                        if (sub === "ac_cooling") return "split_ac";
                        // Generic appliances: match a catalog label named
                        // in the title (e.g. a fridge) instead of guessing.
                        const opts = catalogOptions(field);
                        const title = safeText(safeContext.title, 500);
                        const hit = opts.find((o) => [o.label, o.label_ar]
                            .some((l) => l && title.includes(l)));
                        return hit ? String(hit.key) : "";
                    }
                    return sub;
                }
                default: return "";
            }
        };
        for (const field of fields) {
            if (!field.suggest_from) continue;
            const source = sourceFor(field);
            if (!source) continue;
            const prev = suggestStateRef.current[field.key] || {};
            const current = values[field.key];
            const untouched = isEmpty(current)
                || String(current) === String(prev.applied ?? "")
                || String(current) === String(prev.source ?? "");
            suggestStateRef.current[field.key] = { source, applied: untouched ? source : prev.applied };
            if (untouched && String(current ?? "") !== String(source)) {
                patch[field.key] = source;
            }
        }
        // service_area defaults to the listing city (collapsed optional
        // unless the subcategory needs an area); syncs while untouched.
        const safeCity = safeText(safeContext.city, 200);
        if (fields.some((f) => f.key === "service_area") && safeCity) {
            const prev = suggestStateRef.current.service_area || {};
            const current = values.service_area;
            const untouched = isEmpty(current)
                || String(current) === String(prev.applied ?? "");
            suggestStateRef.current.service_area = {
                source: safeCity, applied: untouched ? safeCity : prev.applied,
            };
            if (untouched && String(current ?? "") !== safeCity) {
                patch.service_area = safeCity;
            }
        }
        if (Object.keys(patch).length) emit(patch);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [fields.map((f) => f.key).join(","), sub, safeContext.title,
        safeContext.city, safeContext.sellerType, safeContext.startingBid,
        values.post_type]);

    if (!isRecord(category)
        || (!renderFields.length && !priceCell && !children)) return null;

    // `source` is "picker" only for a completed list selection.
    // Typing (text/number/manual-other/search) never advances and
    // never counts as "filled" for the journey auto-advance: the
    // first keystroke in a brand/model used to yank focus onward.
    const setField = (field, next, source = "typing") => {
        const patch = { [field.key]: next };
        if (!isOtherKey(next)) patch[`${field.key}_other`] = "";
        // Cascade resets: a new brand invalidates model/trim/color,
        // a new model invalidates trim/color, a new compatible brand
        // invalidates the compatible model.
        if (field.key === "brand") {
            patch.model = ""; patch.model_other = "";
            patch.trim = ""; patch.trim_other = "";
            if (catKey === "phones") {
                patch.color = ""; patch.color_other = "";
            }
        }
        if (field.key === "model") {
            patch.trim = ""; patch.trim_other = "";
            if (catKey === "phones") {
                patch.color = ""; patch.color_other = "";
            }
        }
        if (field.key === "compatible_brand") {
            patch.compatible_model = ""; patch.compatible_model_other = "";
        }
        emit(patch);
        if (!shouldAdvanceOnChange(source) || !next || isOtherKey(next)) {
            return;
        }
        // Decisive picker choice advances to the dependent picker.
        if (field.key === "brand"
            && fields.some((f) => f.key === "model")) {
            advanceToTestId("field-model", { delay: 120 });
        } else if (field.key === "model"
            && fields.some((f) => f.key === "trim")) {
            advanceToTestId("field-trim", { delay: 120 });
        } else if (field.key === "compatible_brand"
            && fields.some((f) => f.key === "compatible_model")) {
            advanceToTestId("field-compatible_model", { delay: 120 });
        }
        if (typeof onFieldFilled === "function") {
            onFieldFilled(field.key, next);
        }
    };

    const catalogOptions = (field) => {
        const parent = cascadeParent(field, catKey);
        if (parent && parent.level === "models") {
            const rows = field.key === "compatible_model"
                ? cascade.compatModels : cascade.models;
            if (rows.length) return rows;
        }
        if (parent && parent.level === "trims" && cascade.trims.length) {
            return cascade.trims;
        }
        if (parent && parent.level === "colors" && cascade.colors.length) {
            return cascade.colors;
        }
        if (isYearField(field)) {
            // DB-stored years (meta/categories options_detail) win;
            // the locally generated range is the explicit fallback.
            const dbYears = normOptions(field.options_detail, 2000, langSafe);
            return dbYears.length ? dbYears : yearOptions(field);
        }
        const name = catalogNameFor(field, catKey);
        if (name && !parent) {
            const cc = storedCountry();
            const data = catalogs[`${safeKey(name)}|${langSafe}|${cc}`];
            return resolveCatalogOptions(field, data, sub, langSafe);
        }
        const embedded = normOptions(field.options_detail, 2000, langSafe);
        if (parent && parent.level === "manual") {
            const pv = safeText(values[parent.parentKey], 128);
            const scoped = embedded.filter(
                (o) => !o.parent_value || o.parent_value === pv);
            return scoped.length ? scoped : embedded;
        }
        return embedded;
    };

    // Load state for one picker so it can say loading/error + retry
    // instead of degrading to free text or a dead box.
    const pickerStateFor = (field, options) => {
        if (options.length > 1) return {};
        const parent = cascadeParent(field, catKey);
        if (parent) {
            const slot = field.key === "compatible_model" ? "compatModels"
                : parent.level === "models" ? "models"
                : parent.level === "trims" ? "trims"
                : parent.level === "colors" ? "colors" : "";
            const st = slot ? cascadeState[slot] : "";
            if (st === "error") return { loadError: true };
            if (st === "loading") return { loading: true };
            return {};
        }
        const name = catalogNameFor(field, catKey);
        if (name) {
            const st = catalogState[name];
            if (st === "error") return { loadError: true };
            if (st === "loading" || !st) return { loading: true };
        }
        return {};
    };

    const retryPickers = () => {
        setCatalogState({});
        setCascadeState({});
        setRetryNonce((n) => n + 1);
    };

    const grouped = groupFieldsByProminence(
        renderFields.filter((f) => !COMPOSITE_CHILDREN.includes(f.key)));
    // service_area: primary only when the subcategory needs an area,
    // otherwise collapsed optional in more-details (default = city).
    const areaField = [...grouped.primary, ...grouped.more]
        .find((f) => f.key === "service_area");
    let primary = grouped.primary;
    let more = grouped.more;
    if (areaField) {
        const needsArea = SERVICE_AREA_SUBCATEGORIES.includes(sub);
        primary = primary.filter((f) => f.key !== "service_area");
        more = more.filter((f) => f.key !== "service_area");
        if (needsArea) primary = [...primary, areaField];
        else more = [areaField, ...more];
    }
    // Optional fields stay collapsed until the seller opens them (or a
    // validation error inside forces the section open). Filled values —
    // including suggested defaults like seller_type/service_area — only
    // show as a count on the toggle, never auto-expand the whole list.
    const moreFilledCount = more.filter((f) => !isEmpty(values[f.key])
        && !(f.key === "service_area"
            && String(values[f.key]) === safeText(safeContext.city, 200))).length;
    const moreHasError = more.some((f) => safeErrors[f.key]);
    const showMore = forceMoreOpen === true || moreHasError || moreOpen;

    const fieldByKey = (key) => fields.find((f) => f.key === key);
    const compositeCls = "w-full bg-[var(--surface-elevated)] border border-[var(--border)] rounded-2xl min-h-[48px] px-3 py-2 text-sm text-[var(--text)] outline-none focus:border-[var(--focus-ring)] focus:ring-2 focus:ring-[var(--focus-ring)]/30";
    const renderCell = (field) => {
        // Salary composite: min–max–period in ONE row (closure item 7).
        if (field.key === "salary_min") {
            const period = fieldByKey("salary_period");
            return (
                <div key="salary-composite" className="col-span-2" data-testid="salary-composite">
                    <span className="block text-xs font-arabic font-bold text-[var(--text-muted)] mb-1">
                        {tr("الراتب")} {safeCurrency ? `(${safeCurrency})` : ""}
                    </span>
                    <div className="grid grid-cols-3 gap-2">
                        <input aria-label={tr("من")} type="number" inputMode="numeric" min="0" data-testid="field-salary_min"
                            value={safeInputValue(values.salary_min)} placeholder={tr("من")}
                            onChange={(e) => emit({ salary_min: clip(e.target.value, 20) })}
                            className="w-full bg-[var(--surface-elevated)] border border-[var(--border)] rounded-2xl min-h-[48px] px-3 py-2 text-sm text-[var(--text)] outline-none focus:border-[var(--focus-ring)] focus:ring-2 focus:ring-[var(--focus-ring)]/30 font-latin" />
                        <input aria-label={tr("إلى")} type="number" inputMode="numeric" min="0" data-testid="field-salary_max"
                            value={safeInputValue(values.salary_max)} placeholder={tr("إلى")}
                            onChange={(e) => emit({ salary_max: clip(e.target.value, 20) })}
                            className="w-full bg-[var(--surface-elevated)] border border-[var(--border)] rounded-2xl min-h-[48px] px-3 py-2 text-sm text-[var(--text)] outline-none focus:border-[var(--focus-ring)] focus:ring-2 focus:ring-[var(--focus-ring)]/30 font-latin" />
                        <SearchablePicker testid="field-salary_period"
                            label={tr("فترة الراتب")}
                            options={normOptions(period?.options_detail, 2000, langSafe)}
                            current={safeText(values.salary_period, 64)}
                            currentLabel={(normOptions(period?.options_detail, 2000, langSafe)
                                .find((d) => d.key === safeText(values.salary_period, 64)) || {}).label || ""}
                            placeholder={tr("اختر")}
                            onPick={(key) => emit({ salary_period: key })}
                            inputCls={compositeCls} tr={tr} />
                    </div>
                    {(safeErrors.salary_min || safeErrors.salary_max) && (
                        <p className="text-xs text-[var(--danger)] font-arabic-body mt-1">{safeErrors.salary_min || safeErrors.salary_max}</p>
                    )}
                </div>
            );
        }
        // Services pricing composite: pricing_type + rate in ONE row;
        // "negotiable" is not a pricing type — it maps to price_mode.
        if (field.key === "pricing_type") {
            const negotiable = values.price_mode === "negotiable"
                || values.pricing_type === "negotiable";
            return (
                <div key="pricing-composite" className="col-span-2" data-testid="pricing-composite">
                    <span className="block text-xs font-arabic font-bold text-[var(--text-muted)] mb-1">
                        {localizedNodeLabel(field, langSafe) || field.key} {field.required && <span className="text-[var(--primary-text)]">*</span>}
                        {safeCurrency ? ` (${safeCurrency})` : ""}
                    </span>
                    <div className="grid grid-cols-2 gap-2">
                        <SearchablePicker testid="field-pricing_type"
                            label={tr("نوع التسعير")}
                            options={normOptions(field.options_detail, 2000, langSafe).filter((d) => d.key !== "negotiable")}
                            current={values.pricing_type === "negotiable" ? "" : safeText(values.pricing_type, 64)}
                            currentLabel={(normOptions(field.options_detail, 2000, langSafe)
                                .find((d) => d.key === safeText(values.pricing_type, 64)) || {}).label || ""}
                            placeholder={tr("اختر")}
                            onPick={(key) => emit({ pricing_type: key })}
                            inputCls={compositeCls} tr={tr} />
                        <input aria-label={tr("الأجر")} type="number" inputMode="numeric" min="0" data-testid="field-rate"
                            value={safeInputValue(values.rate)} placeholder={tr("الأجر")}
                            onChange={(e) => emit({ rate: clip(e.target.value, 20) })}
                            className="w-full bg-[var(--surface-elevated)] border border-[var(--border)] rounded-2xl min-h-[48px] px-3 py-2 text-sm text-[var(--text)] outline-none focus:border-[var(--focus-ring)] focus:ring-2 focus:ring-[var(--focus-ring)]/30 font-latin" />
                    </div>
                    <button type="button" data-testid="pricing-negotiable-toggle"
                        onClick={() => emit({
                            price_mode: negotiable ? "fixed" : "negotiable",
                            ...(values.pricing_type === "negotiable" ? { pricing_type: "" } : {}),
                        })}
                        className={`mt-1.5 min-h-[48px] px-2.5 py-1 rounded-full text-xs font-arabic font-bold border ${negotiable ? "bg-[var(--primary)] text-[var(--primary-fg)] border-[var(--primary)]" : "bg-[var(--surface-elevated)] text-[var(--text)] border-[var(--border)]"}`}>
                        {tr("قابل للتفاوض")}
                    </button>
                    {(safeErrors.pricing_type || safeErrors.rate) && (
                        <p className="text-xs text-[var(--danger)] font-arabic-body mt-1">{safeErrors.pricing_type || safeErrors.rate}</p>
                    )}
                </div>
            );
        }
        const parent = cascadeParent(field, catKey);
        const parentValue = parent ? safeText(values[parent.parentKey], 128) : "";
        const disabled = !!parent && !parentValue;
        const options = pickerKind(field, catKey)
            ? catalogOptions(field) : null;
        return (
            <FieldCell
                key={field.key}
                field={field}
                categoryKey={catKey}
                value={values[field.key]}
                otherValue={values[`${field.key}_other`]}
                options={options}
                pickerState={options ? pickerStateFor(field, options) : {}}
                onRetry={retryPickers}
                disabled={disabled}
                disabledReason={disabled
                    ? (parent.parentKey === "model"
                        ? tr("اختر الموديل أولاً") : tr("اختر الماركة أولاً"))
                    : ""}
                lang={langSafe}
                tr={tr}
                error={safeErrors[field.key]}
                onChange={(next, source) => setField(field, next, source)}
                onOtherChange={(next) => emit({ [`${field.key}_other`]: next })}
            />
        );
    };

    return (
        <div
            className="bg-[var(--surface)] rounded-[20px] p-3.5 border border-[var(--border)] space-y-2.5 shadow-sm"
            data-testid={stepPartSafe
                ? `taxonomy-fields-${catKey}-${stepPartSafe}`
                : `taxonomy-fields-${catKey}`}
        >
            {safeTitle !== null && safeTitle !== "" && (
                <h4 className="text-xs font-arabic font-bold text-[var(--text)] mb-1 flex items-center gap-1">
                    {icon} {safeTitle}
                </h4>
            )}
            <div className="grid grid-cols-2 gap-2">
                {primary.map(renderCell)}
                {priceCell}
                {children}
            </div>
            {more.length > 0 && (
                <>
                    <button
                        type="button"
                        onClick={() => { if (!showMore && typeof onMoreToggle === "function") onMoreToggle(); setMoreOpen((v) => !v); }}
                        data-testid="taxonomy-more-details"
                        aria-expanded={showMore}
                        className="w-full min-h-[48px] flex items-center justify-between rounded-2xl border border-dashed border-[var(--primary)]/50 bg-[var(--primary-tint-bg)] px-3 py-2 text-xs font-arabic font-bold text-[var(--text)] transition-colors hover:border-[var(--primary)]"
                    >
                        <span className="inline-flex items-center gap-1.5">
                            <Icon name="filter" className="w-4 h-4 text-[var(--primary-text)]" />
                            {tr("مزيد من التفاصيل")} ({more.length})
                            {moreFilledCount > 0 && (
                                <span className="rounded-full bg-[var(--primary)] text-[var(--on-primary)] px-1.5 py-0.5 text-[12px] leading-none">
                                    {moreFilledCount} {tr("مملوءة")}
                                </span>
                            )}
                        </span>
                        {showMore ? <Icon name="chevronUp" className="w-4 h-4" /> : <Icon name="chevronDown" className="w-4 h-4" />}
                    </button>
                    {showMore && (
                        <div className="grid grid-cols-2 gap-2">
                            {more.map(renderCell)}
                        </div>
                    )}
                </>
            )}
        </div>
    );
}

/** Manual "other" entry: appears only after the explicit other row
 *  is picked. Focuses once on mount (the pick), never re-grabs
 *  focus on later renders, and typing in it never advances. */
function OtherInput({ testid, label, value, onChange, className, tr }) {
    const ref = useRef(null);
    useEffect(() => {
        const el = ref.current;
        if (el && !el.dataset.otherFocused) { el.dataset.otherFocused = "1"; el.focus(); }
    }, []);
    return (
        <input aria-label={label}
            ref={ref}
            type="text"
            value={safeInputValue(value)}
            onChange={(e) => onChange(clip(e.target.value, 200))}
            placeholder={tr("حدد...")}
            data-testid={`${testid}-other`}
            className={`${className} mt-1.5`}
        />
    );
}

/** Searchable scroll picker for every classified field: a button
 *  showing the current choice opens a scrollable list with search
 *  (when the list is long), check on the selected row, and
 *  loading / load-error + retry states. Typing in search only
 *  filters; only picking a row emits (source "picker"). */
export function SearchablePicker({
    testid, label, options, current, currentLabel, placeholder,
    disabled, disabledReason, loading, loadError, onRetry, onPick,
    inputCls, safeError, tr,
}) {
    const [open, setOpen] = useState(false);
    const [query, setQuery] = useState("");
    const rootRef = useRef(null);
    const rows = filterOptions(options, query);

    useEffect(() => {
        if (!open) return undefined;
        const onDoc = (e) => {
            if (rootRef.current && !rootRef.current.contains(e.target)) {
                setOpen(false);
            }
        };
        const onKey = (e) => { if (e.key === "Escape") setOpen(false); };
        document.addEventListener("mousedown", onDoc);
        document.addEventListener("keydown", onKey);
        return () => {
            document.removeEventListener("mousedown", onDoc);
            document.removeEventListener("keydown", onKey);
        };
    }, [open ]);

    const pick = (row) => {
        setOpen(false);
        setQuery("");
        onPick(row.key);
    };

    return (
        <span className="relative block" ref={rootRef}>
            <button type="button"
                disabled={disabled}
                data-testid={testid}
                aria-label={label}
                aria-haspopup="listbox"
                aria-expanded={open}
                aria-describedby={safeError ? `${testid}-error` : undefined}
                onClick={() => { setQuery(""); setOpen((v) => !v); }}
                className={`${inputCls} flex items-center justify-between gap-2 text-start ${current ? "" : "text-[var(--text-muted)]"}`}>
                <span className="truncate">
                    {currentLabel || (disabled && disabledReason
                        ? disabledReason : placeholder)}
                </span>
                <Icon name="chevronDown"
                    className="w-4 h-4 shrink-0 text-[var(--primary-text)]" />
            </button>
            {open && !disabled && (
                <span className="absolute start-0 z-30 mt-1.5 block w-full min-w-[220px] max-w-[calc(100vw-2rem)] overflow-hidden rounded-2xl border border-[var(--border)] bg-[var(--surface)] shadow-lg"
                    data-testid={`${testid}-list`}>
                    {options.length > 8 && (
                        <span className="flex items-center gap-2 border-b border-[var(--border)] px-3">
                            <Icon name="search" className="w-4 h-4 shrink-0 text-[var(--text-muted)]" />
                            <input type="text"
                                value={query}
                                onChange={(e) => setQuery(clip(e.target.value, 100))}
                                placeholder={tr("ابحث...")}
                                aria-label={tr("ابحث...")}
                                data-testid={`${testid}-search`}
                                className="min-h-[48px] w-full bg-transparent text-sm text-[var(--text)] outline-none font-arabic-body" />
                        </span>
                    )}
                    {loading ? (
                        <span className="block px-3 py-4 text-center text-sm text-[var(--text-muted)] font-arabic-body"
                            data-testid={`${testid}-loading`}>
                            {tr("جاري التحميل...")}
                        </span>
                    ) : loadError && options.length <= 1 ? (
                        <span className="block px-3 py-3 text-center">
                            <span className="block text-sm text-[var(--danger)] font-arabic-body">
                                {tr("تعذر تحميل الخيارات")}
                            </span>
                            <button type="button"
                                data-testid={`${testid}-retry`}
                                onClick={() => { if (onRetry) onRetry(); }}
                                className="mt-2 min-h-[48px] rounded-full border border-[var(--primary)] px-4 text-xs font-arabic font-bold text-[var(--text)]">
                                {tr("إعادة المحاولة")}
                            </button>
                        </span>
                    ) : null}
                    <span role="listbox" aria-label={label}
                        className="block max-h-64 overflow-y-auto overscroll-contain">
                        {rows.map((d) => {
                            const selected = String(d.key) === String(current);
                            return (
                                <button key={d.key} type="button" role="option"
                                    aria-selected={selected}
                                    data-testid={`${testid}-option-${d.key}`}
                                    onClick={() => pick(d)}
                                    className={`flex min-h-[48px] w-full items-center justify-between gap-2 px-3 py-2 text-start text-sm font-arabic-body border-b border-[var(--border)] last:border-b-0 ${selected
                                        ? "bg-[var(--primary-tint-bg)] font-bold text-[var(--text)]"
                                        : "text-[var(--text)] hover:bg-[var(--surface-elevated)]"}`}>
                                    <span className="truncate">{d.label}</span>
                                    {selected && <Icon name="check" className="w-4 h-4 shrink-0 text-[var(--primary-text)]" />}
                                </button>
                            );
                        })}
                        {!rows.length && !loading && (
                            <span className="block px-3 py-4 text-center text-sm text-[var(--text-muted)] font-arabic-body">
                                {tr("لا توجد نتائج")}
                            </span>
                        )}
                    </span>
                </span>
            )}
        </span>
    );
}

function FieldCell({ field, categoryKey, value, otherValue, options, pickerState, onRetry, disabled, disabledReason, lang, tr: trProp, onChange, onOtherChange, error }) {
    const tr = typeof trProp === "function" ? trProp : (v) => safeText(v, 500);
    const emit = typeof onChange === "function" ? onChange : () => {};
    const emitOther = typeof onOtherChange === "function" ? onOtherChange : () => {};
    const safeError = safeText(error, 500);
    const label = localizedNodeLabel(field, lang) || field.key;
    const ftype = safeText(field.field_type, 32) || safeText(field.type, 32);
    const testid = `field-${field.key}`;

    const labelEl = (
        <span className="flex items-baseline gap-1 text-xs font-arabic font-bold text-[var(--text-muted)] mb-1.5">
            <span>{label}</span>
            {field.required
                ? <span aria-hidden="true" className="text-[var(--primary-text)]">*</span>
                : <span className="text-[12px] font-normal">({tr("اختياري")})</span>}
        </span>
    );
    const inputCls = `w-full min-h-[48px] bg-[var(--surface-elevated)] border ${safeError ? "border-[var(--danger)]" : "border-[var(--border)]"} rounded-2xl px-3 py-2 text-sm text-[var(--text)] font-arabic-body outline-none transition-colors focus:border-[var(--focus-ring)] focus:ring-2 focus:ring-[var(--focus-ring)]/30 disabled:cursor-not-allowed`;
    const errorEl = safeError ? <p className="text-xs text-[var(--danger)] font-arabic-body mt-1" data-testid={`${testid}-error`}>{safeError}</p> : null;

    if (ftype === "multi") {
        const selected = normSelected(value);
        const detail = withOtherOption(
            normOptions(field.options_detail, 2000, lang),
            tr("أخرى"), allowsOther(field, categoryKey,
                normOptions(field.options_detail, 2000, lang)));
        const known = new Set(detail.map((d) => String(d.key)));
        const extras = selected.filter((v) => !known.has(String(v))
            && !isOtherKey(v));
        const toggle = (key) => {
            const next = selected.some((v) => String(v) === String(key))
                ? selected.filter((v) => String(v) !== String(key))
                : [...selected, key];
            emit(next, "picker");
        };
        const showOther = selected.some((v) => isOtherKey(v));
        return (
            <div className="col-span-2" data-testid={testid}>
                {labelEl}
                <div className="flex flex-wrap gap-1.5">
                    {detail.map((d) => {
                        const active = selected.some((v) => String(v) === String(d.key)
                            || (isOtherKey(d.key) && isOtherKey(v)));
                        return (
                            <button
                                key={String(d.key)}
                                type="button"
                                aria-pressed={active}
                                data-testid={`${testid}-option-${d.key}`}
                                onClick={() => toggle(d.key)}
                                className={`inline-flex min-h-[44px] items-center gap-1 rounded-full px-3 py-1 text-xs font-arabic font-bold border transition-all ${active
                                    ? "bg-[var(--primary)] text-[var(--on-primary)] border-[var(--primary)] shadow-sm"
                                    : "bg-[var(--surface-elevated)] text-[var(--text)] border-[var(--border)] hover:border-[var(--primary)]/60"}`}
                            >
                                {active && <Icon name="check" className="w-4 h-4" />}
                                {d.label || d.label_ar || d.key}
                            </button>
                        );
                    })}
                    {extras.map((v) => (
                        <button
                            key={String(v)}
                            type="button"
                            aria-pressed={true}
                            onClick={() => toggle(v)}
                            className="inline-flex min-h-[48px] items-center rounded-full px-2.5 py-1 text-xs font-arabic font-bold border bg-[var(--primary)] text-[var(--primary-fg)] border-[var(--primary)]"
                        >
                            {String(v)}
                        </button>
                    ))}
                </div>
                {showOther && (
                    <OtherInput testid={testid} label={tr("حدد...")}
                        value={otherValue} onChange={emitOther}
                        className={inputCls} tr={tr} />
                )}
                {errorEl}
            </div>
        );
    }

    if (pickerKind(field, categoryKey) === "picker") {
        let base = normOptions(options, 2000, lang);
        // A boolean field whose options did not arrive still asks
        // yes/no instead of rendering a dead empty picker.
        if (ftype === "boolean" && !base.length) {
            base = [{ key: "true", label: tr("نعم"), label_ar: "" },
                { key: "false", label: tr("لا"), label_ar: "" }];
        }
        const detail = withOtherOption(base, tr("أخرى"),
            allowsOther(field, categoryKey, base));
        const rawCurrent = typeof value === "boolean" ? String(value)
            : safeText(value, 200);
        const current = isOtherKey(rawCurrent) ? "other" : rawCurrent;
        const hit = detail.find((d) => String(d.key) === current);
        // Legacy/custom stored value: shown as the current choice,
        // never silently dropped; picking a row replaces it.
        const currentLabel = hit ? hit.label
            : current ? current : "";
        const state = isRecord(pickerState) ? pickerState : {};
        const handle = (raw) => {
            if (ftype === "boolean") {
                emit(raw === "" ? "" : raw === "true", "picker");
            } else {
                emit(raw, "picker");
            }
        };
        return (
            <div className={`block ${disabled ? "opacity-60" : ""}`}>
                {labelEl}
                <SearchablePicker
                    testid={testid}
                    label={label}
                    options={detail}
                    current={current}
                    currentLabel={currentLabel}
                    placeholder={tr("اختر")}
                    disabled={disabled}
                    disabledReason={disabledReason}
                    loading={state.loading === true && detail.length <= 1}
                    loadError={state.loadError === true}
                    onRetry={onRetry}
                    onPick={handle}
                    inputCls={inputCls}
                    safeError={safeError}
                    tr={tr}
                />
                {current === "other" && (
                    <OtherInput testid={testid} label={tr("حدد...")}
                        value={otherValue} onChange={emitOther}
                        className={inputCls} tr={tr} />
                )}
                {disabled && disabledReason ? (
                    <p className="text-xs text-[var(--text-muted)] font-arabic-body mt-1"
                        data-testid={`${testid}-hint`}>
                        {disabledReason}
                    </p>
                ) : null}
                {errorEl}
            </div>
        );
    }

    const inputType = ftype === "number" ? "number"
        : ftype === "date" ? "date"
        : ftype === "datetime" ? "datetime-local"
        : ftype === "url" ? "url" : "text";
    const display = ftype === "datetime" ? safeDateValue(value, true)
        : ftype === "date" ? safeDateValue(value, false)
        : safeInputValue(value);
    return (
        <label className="block">
            {labelEl}
            <input
                type={inputType}
                inputMode={ftype === "number" ? "numeric" : undefined}
                min={safeBound(field.min)}
                max={safeBound(field.max)}
                value={display}
                onChange={(e) => emit(clip(e.target.value,
                    ftype === "number" || ftype === "date" || ftype === "datetime" ? 32 : 2000), "typing")}
                placeholder={safeText(field.placeholder, 200)}
                data-testid={testid}
                className={`${inputCls} ${ftype === "number" || ftype === "date" || ftype === "datetime" ? "font-latin" : ""}`}
                aria-invalid={safeError ? "true" : undefined}
                aria-describedby={safeError ? `${testid}-error` : undefined}
            />
            {errorEl}
        </label>
    );
}
