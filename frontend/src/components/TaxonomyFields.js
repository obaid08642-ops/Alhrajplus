import { useEffect, useMemo, useRef, useState } from "react";
import api from "@/lib/api";
import { Icon } from "../components/ui";
import { advanceToTestId, localizedNodeLabel, optionKeyOf } from "@/lib/formUx";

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
        if (!key || seen.has(key)) continue;
        seen.add(key);
        out.push({ key,
            label: localizedNodeLabel(d, lang) || key,
            label_ar: safeText(d.label_ar, 200) });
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
    return normFields(normFields(category.fields)
        .map((f) => resolveFieldVariant(f, sub)))
        .filter((f) => !stringList(f.subcategories).length
            || (sub && stringList(f.subcategories).includes(sub)));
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
        if (!isEmpty(normValues(values)[f.key])) continue;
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
            && isEmpty(normValues(values)[f.key])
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
    const [catalogs, setCatalogs] = useState({});
    const [moreOpen, setMoreOpen] = useState(false);

    const catalogNames = useMemo(
        () => [...new Set(fields.map((f) => safeKey(f.catalog)).filter(Boolean))],
        [fields]
    );

    useEffect(() => {
        let cancelled = false;
        const cc = storedCountry();
        catalogNames.forEach((name) => {
            const cacheKey = `${name}|${langSafe}|${cc}`;
            if (catalogs[cacheKey]) return;
            fetchCatalog(name, langSafe).then((data) => {
                if (!cancelled && data) {
                    setCatalogs((c) => ({ ...c, [cacheKey]: data }));
                }
            });
        });
        return () => { cancelled = true; };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [catalogNames.join(","), langSafe]);

    // Cars/phones cascade children (models / trims) keyed by parent values.
    const brandValue = safeText(values.brand, 128);
    const modelValue = safeText(values.model, 128);
    const cascadeCatalog = catKey === "cars" ? "cars"
        : catKey === "phones" ? "phones" : null;
    const [cascade, setCascade] = useState({ models: [], trims: [] });

    useEffect(() => {
        if (!cascadeCatalog || !brandValue) {
            setCascade({ models: [], trims: [] });
            return;
        }
        let cancelled = false;
        setCascade({ models: [], trims: [] });
        fetchCatalog(cascadeCatalog, langSafe, { brand: brandValue }).then((data) => {
            if (!cancelled) {
                setCascade((c) => ({ ...c, models: normOptions(data?.entries, 2000, langSafe) }));
            }
        });
        return () => { cancelled = true; };
    }, [cascadeCatalog, brandValue, langSafe]);

    useEffect(() => {
        if (cascadeCatalog !== "cars" || !brandValue || !modelValue) {
            setCascade((c) => (c.trims.length ? { ...c, trims: [] } : c));
            return;
        }
        let cancelled = false;
        setCascade((c) => (c.trims.length ? { ...c, trims: [] } : c));
        fetchCatalog("cars", langSafe, { brand: brandValue, model: modelValue }).then((data) => {
            if (!cancelled) {
                setCascade((c) => ({ ...c, trims: normOptions(data?.entries, 2000, langSafe) }));
            }
        });
        return () => { cancelled = true; };
    }, [cascadeCatalog, brandValue, modelValue, langSafe]);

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

    if (!isRecord(category) || (!fields.length && !priceCell && !children)) return null;

    const setField = (field, next) => {
        const patch = { [field.key]: next };
        // Cascade resets: a new brand invalidates model/trim, a new
        // model invalidates trim.
        if (field.key === "brand" && cascadeCatalog) {
            patch.model = "";
            if (cascadeCatalog === "cars") patch.trim = "";
        }
        if (field.key === "model" && cascadeCatalog === "cars") patch.trim = "";
        emit(patch);
        // Decisive choice advances: brand opens focus on model, model
        // on trim, instead of leaving the user to hunt the next field.
        if (next && field.key === "brand" && cascadeCatalog) {
            advanceToTestId("field-model", { delay: 120 });
        } else if (next && field.key === "model" && cascadeCatalog === "cars") {
            advanceToTestId("field-trim", { delay: 120 });
        }
    };

    const catalogOptions = (field) => {
        if (field.key === "model" && cascadeCatalog) {
            return cascade.models.length ? cascade.models
                : normOptions(field.options_detail, 2000, langSafe);
        }
        if (field.key === "trim" && cascadeCatalog === "cars") {
            return cascade.trims.length ? cascade.trims
                : normOptions(field.options_detail, 2000, langSafe);
        }
        const cc = storedCountry();
        const data = catalogs[`${safeKey(field.catalog)}|${langSafe}|${cc}`];
        return resolveCatalogOptions(field, data, sub, langSafe);
    };

    const grouped = groupFieldsByProminence(
        fields.filter((f) => !COMPOSITE_CHILDREN.includes(f.key)));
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
                        <select aria-label={tr("فترة الراتب")} data-testid="field-salary_period" value={safeText(values.salary_period, 64)}
                            onChange={(e) => emit({ salary_period: e.target.value })}
                            className="w-full bg-[var(--surface-elevated)] border border-[var(--border)] rounded-2xl min-h-[48px] px-3 py-2 text-sm text-[var(--text)] outline-none focus:border-[var(--focus-ring)] focus:ring-2 focus:ring-[var(--focus-ring)]/30">
                            <option value="">{tr("اختر")}</option>
                            {normOptions(period?.options_detail, 2000, langSafe).map((d) => (
                                <option key={d.key} value={d.key}>{d.label}</option>
                            ))}
                        </select>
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
                        <select aria-label={tr("نوع التسعير")} data-testid="field-pricing_type"
                            value={values.pricing_type === "negotiable" ? "" : safeText(values.pricing_type, 64)}
                            onChange={(e) => emit({ pricing_type: e.target.value })}
                            className="w-full bg-[var(--surface-elevated)] border border-[var(--border)] rounded-2xl min-h-[48px] px-3 py-2 text-sm text-[var(--text)] outline-none focus:border-[var(--focus-ring)] focus:ring-2 focus:ring-[var(--focus-ring)]/30">
                            <option value="">{tr("اختر")}</option>
                            {normOptions(field.options_detail, 2000, langSafe).filter((d) => d.key !== "negotiable").map((d) => (
                                <option key={d.key} value={d.key}>{d.label}</option>
                            ))}
                        </select>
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
        return (
            <FieldCell
                key={field.key}
                field={field}
                value={values[field.key]}
                otherValue={values[`${field.key}_other`]}
                options={field.field_type === "catalog" ? catalogOptions(field) : null}
                disabled={
                    (field.key === "model" && cascadeCatalog && !brandValue)
                    || (field.key === "trim" && cascadeCatalog === "cars" && !modelValue)
                }
                disabledReason={
                    field.key === "model" && cascadeCatalog && !brandValue
                        ? tr("اختر الماركة أولاً")
                        : field.key === "trim" && cascadeCatalog === "cars" && !modelValue
                            ? tr("اختر الموديل أولاً") : ""
                }
                lang={langSafe}
                tr={tr}
                error={safeErrors[field.key]}
                onChange={(next) => setField(field, next)}
                onFilled={(next) => {
                    if (typeof onFieldFilled === "function") {
                        onFieldFilled(field.key, next);
                    }
                }}
                onOtherChange={(next) => emit({ [`${field.key}_other`]: next })}
            />
        );
    };

    return (
        <div
            className="bg-[var(--surface)] rounded-[20px] p-3.5 border border-[var(--border)] space-y-2.5 shadow-sm"
            data-testid={`taxonomy-fields-${catKey}`}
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
                                <span className="rounded-full bg-[var(--primary)] text-[var(--on-primary)] px-1.5 py-0.5 text-[11px] leading-none">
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

function FieldCell({ field, value, otherValue, options, disabled, disabledReason, lang, tr: trProp, onChange, onOtherChange, onFilled, error }) {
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
                : <span className="text-[11px] font-normal">({tr("اختياري")})</span>}
        </span>
    );
    const inputCls = `w-full min-h-[48px] bg-[var(--surface-elevated)] border ${safeError ? "border-[var(--danger)]" : "border-[var(--border)]"} rounded-2xl px-3 py-2 text-sm text-[var(--text)] font-arabic-body outline-none transition-colors focus:border-[var(--focus-ring)] focus:ring-2 focus:ring-[var(--focus-ring)]/30 disabled:cursor-not-allowed`;
    const errorEl = safeError ? <p className="text-xs text-[var(--danger)] font-arabic-body mt-1" data-testid={`${testid}-error`}>{safeError}</p> : null;

    if (ftype === "multi") {
        const selected = normSelected(value);
        const detail = normOptions(field.options_detail, 2000, lang);
        const known = new Set(detail.map((d) => String(d.key)));
        const extras = selected.filter((v) => !known.has(String(v)));
        const toggle = (key) => {
            const next = selected.some((v) => String(v) === String(key))
                ? selected.filter((v) => String(v) !== String(key))
                : [...selected, key];
            emit(next);
            if (next.length && typeof onFilled === "function") onFilled(next);
        };
        if (!detail.length && !extras.length) {
            return (
                <div className="col-span-2">
                    {labelEl}
                    <input type="text" data-testid={testid} aria-label={label}
                        value={selected.join("، ")}
                        onChange={(e) => emit(clip(e.target.value, 200)
                            ? [clip(e.target.value, 200)] : [])}
                        placeholder={tr("اكتب هنا")}
                        className={inputCls} />
                    {errorEl}
                </div>
            );
        }
        return (
            <div className="col-span-2" data-testid={testid}>
                {labelEl}
                <div className="flex flex-wrap gap-1.5">
                    {detail.map((d) => {
                        const active = selected.some((v) => String(v) === String(d.key));
                        return (
                            <button
                                key={String(d.key)}
                                type="button"
                                aria-pressed={active}
                                onClick={() => toggle(d.key)}
                                className={`inline-flex min-h-[44px] items-center gap-1 rounded-full px-3 py-1 text-xs font-arabic font-bold border transition-all ${active
                                    ? "bg-[var(--primary)] text-[var(--on-primary)] border-[var(--primary)] shadow-sm"
                                    : "bg-[var(--surface-elevated)] text-[var(--text)] border-[var(--border)] hover:border-[var(--primary)]/60"}`}
                            >
                                {active && <Icon name="check" className="w-3.5 h-3.5" />}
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
                {errorEl}
            </div>
        );
    }

    if (ftype === "select" || ftype === "catalog" || ftype === "boolean") {
        let detail = normOptions(ftype === "catalog" ? options : field.options_detail, 2000, lang);
        // A boolean field whose options did not arrive still asks
        // yes/no instead of rendering a dead empty dropdown.
        if (ftype === "boolean" && !detail.length) {
            detail = [{ key: "true", label: tr("نعم") },
                { key: "false", label: tr("لا") }];
        }
        const current = typeof value === "boolean" ? String(value)
            : safeText(value, 200);
        const known = new Set(detail.map((d) => String(d.key)));
        const showLegacy = current !== "" && !known.has(current);
        const handle = (raw) => {
            if (ftype === "boolean") {
                emit(raw === "" ? "" : raw === "true");
            } else {
                emit(raw);
            }
            if (raw !== "" && typeof onFilled === "function") onFilled(raw);
        };
        // No options at all (catalog failed/empty, model list missing):
        // free-text entry instead of a dead disabled dropdown — the
        // seller can always complete the field, server still validates.
        if (!detail.length && !disabled) {
            return (
                <label className="block">
                    {labelEl}
                    <input type="text" data-testid={testid}
                        value={current}
                        onChange={(e) => emit(clip(e.target.value, 200))}
                        onBlur={(e) => {
                            if (e.target.value.trim()
                                && typeof onFilled === "function") {
                                onFilled(e.target.value.trim());
                            }
                        }}
                        placeholder={tr("اكتب هنا")}
                        aria-invalid={safeError ? "true" : undefined}
                        className={inputCls} />
                    {errorEl}
                </label>
            );
        }
        return (
            <label className={`block ${disabled ? "opacity-60" : ""}`}>
                {labelEl}
                <span className="relative block">
                    <select
                        disabled={disabled || !detail.length}
                        value={current}
                        onChange={(e) => handle(e.target.value)}
                        data-testid={testid}
                        aria-label={label}
                        aria-invalid={safeError ? "true" : undefined}
                        aria-describedby={safeError ? `${testid}-error` : undefined}
                        className={`${inputCls} appearance-none pe-9 ${current ? "" : "text-[var(--text-muted)]"}`}
                    >
                        <option value="">{disabled && disabledReason
                            ? disabledReason : tr("اختر")}</option>
                        {showLegacy && <option value={current}>{current}</option>}
                        {detail.map((d) => (
                            <option key={d.key} value={d.key}>
                                {d.label}
                            </option>
                        ))}
                    </select>
                    <Icon name="chevronDown"
                        className="w-4 h-4 text-[var(--primary-text)] pointer-events-none absolute end-3 top-1/2 -translate-y-1/2" />
                </span>
                {current === "other" && (
                    <input aria-label={tr("حدد...")}
                        type="text"
                        value={safeInputValue(otherValue)}
                        onChange={(e) => emitOther(clip(e.target.value, 200))}
                        placeholder={tr("حدد...")}
                        data-testid={`${testid}-other`}
                        ref={(el) => { if (el && document.activeElement !== el) el.focus(); }}
                        className={`${inputCls} mt-1.5`}
                    />
                )}
                {(disabled && disabledReason) || !detail.length ? (
                    <p className="text-xs text-[var(--text-muted)] font-arabic-body mt-1"
                        data-testid={`${testid}-hint`}>
                        {disabled && disabledReason
                            ? disabledReason
                            : tr("لا توجد خيارات متاحة حاليًا")}
                    </p>
                ) : null}
                {errorEl}
            </label>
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
                    ftype === "number" || ftype === "date" || ftype === "datetime" ? 32 : 2000))}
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
