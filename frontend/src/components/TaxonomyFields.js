import { useEffect, useMemo, useState } from "react";
import api from "@/lib/api";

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

export function fetchCatalog(name, lang, params = {}) {
    // Dialect labels are country-scoped: cache must key on country too
    // (the api interceptor attaches the same hp_country to the request).
    const cc = (typeof localStorage !== "undefined" && localStorage.getItem("hp_country")) || "";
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

const isEmpty = (v) => v === undefined || v === null || v === "" || (Array.isArray(v) && !v.length);

/**
 * Client mirror of the server required-field rule (create only):
 * applicable + visible required fields must be filled. `experience`
 * is satisfied by the harvested `experience_level` (server parity).
 * Returns the first missing field definition, or null.
 */
export function firstMissingRequired(category, subcategory, values, excludeKeys = []) {
    for (const f of visibleFields(category, subcategory, values, excludeKeys)) {
        if (!f.required) continue;
        if (!isEmpty(values?.[f.key])) continue;
        if (f.key === "experience" && !isEmpty(values?.experience_level)) continue;
        return f;
    }
    return null;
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

    const catalogNames = useMemo(
        () => [...new Set(fields.map((f) => f.catalog).filter(Boolean))],
        [fields]
    );

    useEffect(() => {
        let cancelled = false;
        const cc = (typeof localStorage !== "undefined" && localStorage.getItem("hp_country")) || "";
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
        const cc = (typeof localStorage !== "undefined" && localStorage.getItem("hp_country")) || "";
        const data = catalogs[`${field.catalog}|${lang}|${cc}`];
        if (!data) return field.options_detail || [];
        if (data.groups) {
            return data.groups[subcategory]
                || Object.values(data.groups).flat()
                    .filter((e, i, arr) => arr.findIndex((x) => x.key === e.key) === i);
        }
        return data.entries || field.options_detail || [];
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
                {fields.map((field) => (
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
                        onChange={(next) => setField(field, next)}
                        onOtherChange={(next) => onChange({ [`${field.key}_other`]: next })}
                    />
                ))}
                {priceCell}
                {children}
            </div>
        </div>
    );
}

function FieldCell({ field, value, otherValue, options, disabled, tr, onChange, onOtherChange }) {
    const label = field.label || field.label_ar || field.key;
    const ftype = field.field_type || field.type;
    const testid = `field-${field.key}`;

    const labelEl = (
        <span className="block text-[10px] font-arabic font-bold text-[var(--text-muted)] mb-1">
            {label} {field.required && <span className="text-red-500">*</span>}
        </span>
    );
    const inputCls = "w-full bg-[var(--surface-elevated)] border border-[var(--border)] rounded-xl px-2 py-2 text-sm text-[var(--text)] font-arabic-body outline-none focus:border-[var(--primary)] disabled:cursor-not-allowed";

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
                    <input
                        type="text"
                        value={otherValue || ""}
                        onChange={(e) => onOtherChange(e.target.value)}
                        placeholder={tr("حدد...")}
                        data-testid={`${testid}-other`}
                        className={`${inputCls} mt-1.5`}
                    />
                )}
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
            />
        </label>
    );
}
