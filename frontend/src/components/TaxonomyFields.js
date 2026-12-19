import { useEffect, useMemo, useRef, useState } from "react";
import api from "@/lib/api";
import { ChevronUp, ChevronDown } from "lucide-react";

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

/** Stored country code, or "" when storage is blocked/unavailable.
 *  `typeof localStorage !== "undefined"` is not enough: with site data
 *  blocked, merely reading localStorage (or getItem) throws a
 *  SecurityError, which crashed the posting form and search filters
 *  during render. Callers already treat "" as "no stored country". */
export function storedCountry() {
    try { return localStorage.getItem("hp_country") || ""; } catch (_) { return ""; }
}

export function fetchCatalog(name, lang, params = {}) {
    // Dialect labels are country-scoped: cache must key on country too
    // (the api interceptor attaches the same hp_country to the request).
    const cc = storedCountry();
    const cacheKey = [name, lang, cc, params.brand || "", params.model || ""].join("|");
    if (!catalogCache.has(cacheKey)) {
        catalogCache.set(
            cacheKey,
            api.get(`/meta/catalog/${name}`, { params: { lang, ...params } })
                .then(({ data }) => data)
                .catch(() => null)
        );
    }
    return catalogCache.get(cacheKey);
}

/** Pick the per-subcategory variant of a merged field, if any. */
export function resolveFieldVariant(field, subcategory) {
    if (!field?.variants?.length) return field;
    if (subcategory) {
        const match = field.variants.find(
            (v) => !v.subcategories?.length || v.subcategories.includes(subcategory)
        );
        if (match) return match;
    }
    return field;
}

/** Fields applicable to a subcategory (unscoped fields always apply). */
export function applicableFields(category, subcategory) {
    if (!category?.fields) return [];
    return category.fields
        .map((f) => resolveFieldVariant(f, subcategory))
        .filter((f) => !f.subcategories?.length
            || (subcategory && f.subcategories.includes(subcategory)));
}

export function isFieldVisible(field, subcategory, values) {
    const vw = field.visible_when;
    if (!vw) return true;
    if (vw.subcategory_in && !vw.subcategory_in.includes(subcategory)) return false;
    if (vw.subcategory_not_in && vw.subcategory_not_in.includes(subcategory)) return false;
    if (vw.field) {
        const current = values?.[vw.field];
        const wanted = vw.in || [];
        if (!wanted.some((w) => String(w) === String(current))) return false;
    }
    return true;
}

export function visibleFields(category, subcategory, values, excludeKeys = []) {
    return applicableFields(category, subcategory)
        .filter((f) => !excludeKeys.includes(f.key))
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
    return HIDDEN_DERIVE_SOURCES.includes(field.derive_from);
}

export function groupFieldsByProminence(fields) {
    const primary = [];
    const more = [];
    for (const f of fields) {
        if (isDerivedHidden(f)) continue;
        // Required + suggest_from (e.g. seller_type from account) is
        // prefilled and correctable in more-details (design §8.3), not a
        // basics ask; a validation error force-opens more-details.
        if (f.prominence === "primary" || !f.prominence
            || (f.required && !f.suggest_from)) {
            primary.push(f);
        } else {
            more.push(f);
        }
    }
    const byOrder = (a, b) => (a.order ?? 0) - (b.order ?? 0);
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
        if (!isEmpty(values?.[f.key])) continue;
        if (f.key === "experience" && !isEmpty(values?.experience_level)) continue;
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
            && isEmpty(values?.[f.key])
            && !(f.key === "experience" && !isEmpty(values?.experience_level)));
}

export default function TaxonomyFields({
    category,
    subcategory,
    value,
    onChange,
    tr,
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
    currency = "",
}) {
    const values = value || {};
    const fields = useMemo(
        () => visibleFields(category, subcategory, values, excludeKeys),
        // values change identity every keystroke; visible_when depends on
        // a handful of trigger fields, so recompute is cheap and correct.
        // eslint-disable-next-line react-hooks/exhaustive-deps
        [category, subcategory, JSON.stringify(values), excludeKeys.join(",")]
    );
    const [catalogs, setCatalogs] = useState({});
    const [moreOpen, setMoreOpen] = useState(false);

    const catalogNames = useMemo(
        () => [...new Set(fields.map((f) => f.catalog).filter(Boolean))],
        [fields]
    );

    useEffect(() => {
        let cancelled = false;
        const cc = storedCountry();
        catalogNames.forEach((name) => {
            const cacheKey = `${name}|${lang}|${cc}`;
            if (catalogs[cacheKey]) return;
            fetchCatalog(name, lang).then((data) => {
                if (!cancelled && data) {
                    setCatalogs((c) => ({ ...c, [cacheKey]: data }));
                }
            });
        });
        return () => { cancelled = true; };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [catalogNames.join(","), lang]);

    // Cars/phones cascade children (models / trims) keyed by parent values.
    const brandValue = values.brand || "";
    const modelValue = values.model || "";
    const cascadeCatalog = category?.key === "cars" ? "cars"
        : category?.key === "phones" ? "phones" : null;
    const [cascade, setCascade] = useState({ models: [], trims: [] });

    useEffect(() => {
        if (!cascadeCatalog || !brandValue) {
            setCascade({ models: [], trims: [] });
            return;
        }
        let cancelled = false;
        fetchCatalog(cascadeCatalog, lang, { brand: brandValue }).then((data) => {
            if (!cancelled) {
                setCascade((c) => ({ ...c, models: data?.entries || [] }));
            }
        });
        return () => { cancelled = true; };
    }, [cascadeCatalog, brandValue, lang]);

    useEffect(() => {
        if (cascadeCatalog !== "cars" || !brandValue || !modelValue) {
            setCascade((c) => (c.trims.length ? { ...c, trims: [] } : c));
            return;
        }
        let cancelled = false;
        fetchCatalog("cars", lang, { brand: brandValue, model: modelValue }).then((data) => {
            if (!cancelled) {
                setCascade((c) => ({ ...c, trims: data?.entries || [] }));
            }
        });
        return () => { cancelled = true; };
    }, [cascadeCatalog, brandValue, modelValue, lang]);

    // suggest_from honoured generally (closure item 6): prefill from the
    // source (listing title / subcategory / account type / starting bid /
    // intent), keep syncing while the field is untouched (empty or still
    // equal to the previous source/suggestion), never overwrite an edit.
    const suggestStateRef = useRef({});
    useEffect(() => {
        const patch = {};
        const sourceFor = (field) => {
            switch (field.suggest_from) {
                case "listing_title": return context.title || "";
                case "profile:account_type": return context.sellerType || "";
                case "intent": return values.post_type || "";
                case "starting_bid": {
                    const start = parseFloat(context.startingBid);
                    return start > 0 ? String(Math.max(1, Math.round(start * 0.01))) : "";
                }
                case "subcategory": {
                    if (field.key === "appliance_type") {
                        if (subcategory === "ac_cooling") return "split_ac";
                        // Generic appliances: match a catalog label named
                        // in the title (e.g. a fridge) instead of guessing.
                        const opts = catalogOptions(field);
                        const title = String(context.title || "");
                        const hit = opts.find((o) => [o.label, o.label_ar]
                            .some((l) => l && title.includes(l)));
                        return hit ? String(hit.key) : "";
                    }
                    return subcategory || "";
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
        if (fields.some((f) => f.key === "service_area") && context.city) {
            const prev = suggestStateRef.current.service_area || {};
            const current = values.service_area;
            const untouched = isEmpty(current)
                || String(current) === String(prev.applied ?? "");
            suggestStateRef.current.service_area = {
                source: context.city, applied: untouched ? context.city : prev.applied,
            };
            if (untouched && String(current ?? "") !== String(context.city)) {
                patch.service_area = context.city;
            }
        }
        if (Object.keys(patch).length) onChange(patch);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [fields.map((f) => f.key).join(","), subcategory, context.title,
        context.city, context.sellerType, context.startingBid, values.post_type]);

    if (!category || (!fields.length && !priceCell && !children)) return null;

    const setField = (field, next) => {
        const patch = { [field.key]: next };
        // Cascade resets: a new brand invalidates model/trim, a new
        // model invalidates trim.
        if (field.key === "brand" && cascadeCatalog) {
            patch.model = "";
            if (cascadeCatalog === "cars") patch.trim = "";
        }
        if (field.key === "model" && cascadeCatalog === "cars") patch.trim = "";
        onChange(patch);
    };

    const catalogOptions = (field) => {
        if (field.key === "model" && cascadeCatalog) return cascade.models;
        if (field.key === "trim" && cascadeCatalog === "cars") return cascade.trims;
        const cc = storedCountry();
        const data = catalogs[`${field.catalog}|${lang}|${cc}`];
        if (!data) return field.options_detail || [];
        if (data.groups) {
            return data.groups[subcategory]
                || Object.values(data.groups).flat()
                    .filter((e, i, arr) => arr.findIndex((x) => x.key === e.key) === i);
        }
        return data.entries || field.options_detail || [];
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
        const needsArea = SERVICE_AREA_SUBCATEGORIES.includes(subcategory);
        primary = primary.filter((f) => f.key !== "service_area");
        more = more.filter((f) => f.key !== "service_area");
        if (needsArea) primary = [...primary, areaField];
        else more = [areaField, ...more];
    }
    // Editing a listing with stored secondary values: start expanded so
    // existing data is never hidden behind the collapse. A service_area
    // still equal to the city default is not a reason to expand.
    const moreHasValues = more.some((f) => !isEmpty(values[f.key])
        && !(f.key === "service_area" && String(values[f.key]) === String(context.city || "")));
    const moreHasError = more.some((f) => errors[f.key]);
    const showMore = forceMoreOpen || moreHasError || moreOpen || moreHasValues;

    const fieldByKey = (key) => fields.find((f) => f.key === key);
    const renderCell = (field) => {
        // Salary composite: min–max–period in ONE row (closure item 7).
        if (field.key === "salary_min") {
            const period = fieldByKey("salary_period");
            return (
                <div key="salary-composite" className="col-span-2" data-testid="salary-composite">
                    <span className="block text-[10px] font-arabic font-bold text-[var(--text-muted)] mb-1">
                        {tr("الراتب")} {currency ? `(${currency})` : ""}
                    </span>
                    <div className="grid grid-cols-3 gap-2">
                        <input aria-label={tr("من")} type="number" inputMode="numeric" data-testid="field-salary_min"
                            value={values.salary_min ?? ""} placeholder={tr("من")}
                            onChange={(e) => onChange({ salary_min: e.target.value })}
                            className="w-full bg-[var(--surface-elevated)] border border-[var(--border)] rounded-xl px-2 py-2 text-sm text-[var(--text)] outline-none focus:border-[var(--primary)] font-latin" />
                        <input aria-label={tr("إلى")} type="number" inputMode="numeric" data-testid="field-salary_max"
                            value={values.salary_max ?? ""} placeholder={tr("إلى")}
                            onChange={(e) => onChange({ salary_max: e.target.value })}
                            className="w-full bg-[var(--surface-elevated)] border border-[var(--border)] rounded-xl px-2 py-2 text-sm text-[var(--text)] outline-none focus:border-[var(--primary)] font-latin" />
                        <select aria-label={tr("فترة الراتب")} data-testid="field-salary_period" value={values.salary_period || ""}
                            onChange={(e) => onChange({ salary_period: e.target.value })}
                            className="w-full bg-[var(--surface-elevated)] border border-[var(--border)] rounded-xl px-2 py-2 text-sm text-[var(--text)] outline-none focus:border-[var(--primary)]">
                            <option value="">—</option>
                            {(period?.options_detail || []).map((d) => (
                                <option key={String(d.key)} value={String(d.key)}>{d.label || d.label_ar || d.key}</option>
                            ))}
                        </select>
                    </div>
                    {(errors.salary_min || errors.salary_max) && (
                        <p className="text-[11px] text-red-500 font-arabic-body mt-1">{errors.salary_min || errors.salary_max}</p>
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
                    <span className="block text-[10px] font-arabic font-bold text-[var(--text-muted)] mb-1">
                        {field.label || field.label_ar || field.key} {field.required && <span className="text-red-500">*</span>}
                        {currency ? ` (${currency})` : ""}
                    </span>
                    <div className="grid grid-cols-2 gap-2">
                        <select aria-label={tr("نوع التسعير")} data-testid="field-pricing_type"
                            value={values.pricing_type === "negotiable" ? "" : (values.pricing_type || "")}
                            onChange={(e) => onChange({ pricing_type: e.target.value })}
                            className="w-full bg-[var(--surface-elevated)] border border-[var(--border)] rounded-xl px-2 py-2 text-sm text-[var(--text)] outline-none focus:border-[var(--primary)]">
                            <option value="">—</option>
                            {(field.options_detail || []).filter((d) => d.key !== "negotiable").map((d) => (
                                <option key={String(d.key)} value={String(d.key)}>{d.label || d.label_ar || d.key}</option>
                            ))}
                        </select>
                        <input aria-label={tr("الأجر")} type="number" inputMode="numeric" data-testid="field-rate"
                            value={values.rate ?? ""} placeholder={tr("الأجر")}
                            onChange={(e) => onChange({ rate: e.target.value })}
                            className="w-full bg-[var(--surface-elevated)] border border-[var(--border)] rounded-xl px-2 py-2 text-sm text-[var(--text)] outline-none focus:border-[var(--primary)] font-latin" />
                    </div>
                    <button type="button" data-testid="pricing-negotiable-toggle"
                        onClick={() => onChange({
                            price_mode: negotiable ? "fixed" : "negotiable",
                            ...(values.pricing_type === "negotiable" ? { pricing_type: "" } : {}),
                        })}
                        className={`mt-1.5 px-2.5 py-1 rounded-full text-[11px] font-arabic font-bold border ${negotiable ? "bg-[var(--primary)] text-[var(--primary-fg)] border-[var(--primary)]" : "bg-[var(--surface-elevated)] text-[var(--text)] border-[var(--border)]"}`}>
                        {tr("قابل للتفاوض")}
                    </button>
                    {(errors.pricing_type || errors.rate) && (
                        <p className="text-[11px] text-red-500 font-arabic-body mt-1">{errors.pricing_type || errors.rate}</p>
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
                tr={tr}
                error={errors[field.key]}
                onChange={(next) => setField(field, next)}
                onOtherChange={(next) => onChange({ [`${field.key}_other`]: next })}
            />
        );
    };

    return (
        <div
            className="bg-[var(--surface)] rounded-2xl p-3 border border-[var(--border)] space-y-2"
            data-testid={`taxonomy-fields-${category.key}`}
        >
            {title && (
                <h4 className="text-xs font-arabic font-black text-[var(--text)] mb-1 flex items-center gap-1">
                    {icon} {title}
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
                        onClick={() => { if (!showMore && onMoreToggle) onMoreToggle(); setMoreOpen((v) => !v); }}
                        data-testid="taxonomy-more-details"
                        className="w-full flex items-center justify-between rounded-xl border border-[var(--border)] bg-[var(--surface-elevated)] px-3 py-2 text-xs font-arabic font-bold text-[var(--text)]"
                    >
                        <span>{tr("مزيد من التفاصيل")} ({more.length})</span>
                        {showMore ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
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

function FieldCell({ field, value, otherValue, options, disabled, tr, onChange, onOtherChange, error }) {
    const label = field.label || field.label_ar || field.key;
    const ftype = field.field_type || field.type;
    const testid = `field-${field.key}`;

    const labelEl = (
        <span className="block text-[10px] font-arabic font-bold text-[var(--text-muted)] mb-1">
            {label} {field.required && <span className="text-red-500">*</span>}
        </span>
    );
    const inputCls = `w-full bg-[var(--surface-elevated)] border ${error ? "border-red-400" : "border-[var(--border)]"} rounded-xl px-2 py-2 text-sm text-[var(--text)] font-arabic-body outline-none focus:border-[var(--primary)] disabled:cursor-not-allowed`;
    const errorEl = error ? <p className="text-[11px] text-red-500 font-arabic-body mt-1" data-testid={`${testid}-error`}>{error}</p> : null;

    if (ftype === "multi") {
        const selected = Array.isArray(value) ? value : (value ? [value] : []);
        const detail = field.options_detail || [];
        const known = new Set(detail.map((d) => String(d.key)));
        const extras = selected.filter((v) => !known.has(String(v)));
        const toggle = (key) => {
            const next = selected.some((v) => String(v) === String(key))
                ? selected.filter((v) => String(v) !== String(key))
                : [...selected, key];
            onChange(next);
        };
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
                                onClick={() => toggle(d.key)}
                                className={`rounded-full px-2.5 py-1 text-[11px] font-arabic font-bold border transition-all ${active
                                    ? "bg-[var(--primary)] text-[var(--primary-fg)] border-[var(--primary)]"
                                    : "bg-[var(--surface-elevated)] text-[var(--text)] border-[var(--border)]"}`}
                            >
                                {d.label || d.label_ar || d.key}
                            </button>
                        );
                    })}
                    {extras.map((v) => (
                        <button
                            key={String(v)}
                            type="button"
                            onClick={() => toggle(v)}
                            className="rounded-full px-2.5 py-1 text-[11px] font-arabic font-bold border bg-[var(--primary)] text-[var(--primary-fg)] border-[var(--primary)]"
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
        const detail = ftype === "catalog"
            ? (options || [])
            : (field.options_detail || []);
        const current = value === undefined || value === null ? "" : String(value);
        const known = new Set(detail.map((d) => String(d.key)));
        const showLegacy = current !== "" && !known.has(current);
        const handle = (raw) => {
            if (ftype === "boolean") {
                onChange(raw === "" ? "" : raw === "true");
            } else {
                onChange(raw);
            }
        };
        return (
            <label className={`block ${disabled ? "opacity-60" : ""}`}>
                {labelEl}
                <select
                    disabled={disabled || !detail.length}
                    value={current}
                    onChange={(e) => handle(e.target.value)}
                    data-testid={testid}
                    className={inputCls}
                >
                    <option value="">—</option>
                    {showLegacy && <option value={current}>{current}</option>}
                    {detail.map((d) => (
                        <option key={String(d.key)} value={String(d.key)}>
                            {d.label || d.label_ar || d.key}
                        </option>
                    ))}
                </select>
                {current === "other" && (
                    <input aria-label={tr("حدد...")}
                        type="text"
                        value={otherValue || ""}
                        onChange={(e) => onOtherChange(e.target.value)}
                        placeholder={tr("حدد...")}
                        data-testid={`${testid}-other`}
                        className={`${inputCls} mt-1.5`}
                    />
                )}
                {errorEl}
            </label>
        );
    }

    const inputType = ftype === "number" ? "number"
        : ftype === "date" ? "date"
        : ftype === "datetime" ? "datetime-local"
        : ftype === "url" ? "url" : "text";
    const display = value === undefined || value === null ? ""
        : ftype === "datetime" ? String(value).slice(0, 16) : value;
    return (
        <label className="block">
            {labelEl}
            <input
                type={inputType}
                inputMode={ftype === "number" ? "numeric" : undefined}
                min={field.min}
                max={field.max}
                value={display}
                onChange={(e) => onChange(e.target.value)}
                placeholder={field.placeholder || ""}
                data-testid={testid}
                className={`${inputCls} ${ftype === "number" || ftype === "date" || ftype === "datetime" ? "font-latin" : ""}`}
                aria-invalid={error ? "true" : undefined}
            />
            {errorEl}
        </label>
    );
}
