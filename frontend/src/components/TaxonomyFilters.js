import { useEffect, useMemo, useRef, useState } from "react";
import { X } from "lucide-react";
import { applicableFields, fetchCatalog, isFieldVisible } from "@/components/TaxonomyFields";

/**
 * Generated search filters (Phase 1 slice 1G).
 *
 * Renders one control per `filterable` taxonomy field of the selected
 * category, from the same /meta/categories definition the posting form
 * uses (design rule: filters = fields). Values are stable keys; the
 * backend accepts them as cf[field]=value / cf[field][min|max]=n and
 * dual-reads legacy Arabic stored values. Labels arrive localized +
 * dialect-scoped from the server payload, so no client string tables.
 *
 * value shape: { [fieldKey]: scalar | string[] | {min, max} }
 */

export function cfParams(value) {
    const params = {};
    Object.entries(value || {}).forEach(([key, v]) => {
        if (v === undefined || v === null || v === "") return;
        if (Array.isArray(v)) {
            if (v.length) params[`cf[${key}]`] = v.join(",");
        } else if (typeof v === "object") {
            if (v.min !== undefined && v.min !== "") params[`cf[${key}][min]`] = v.min;
            if (v.max !== undefined && v.max !== "") params[`cf[${key}][max]`] = v.max;
        } else {
            params[`cf[${key}]`] = v;
        }
    });
    return params;
}

export function cfFromSearchParams(searchParams) {
    const out = {};
    searchParams.forEach((raw, key) => {
        const m = key.match(/^cf\[([a-z0-9_]+)\](?:\[(min|max)\])?$/);
        if (!m || !raw) return;
        const [, field, bound] = m;
        if (bound) {
            out[field] = { ...(typeof out[field] === "object" && !Array.isArray(out[field]) ? out[field] : {}), [bound]: raw };
        } else {
            out[field] = raw.includes(",") ? raw.split(",").filter(Boolean) : raw;
        }
    });
    return out;
}

export function activeFilterCount(value) {
    return Object.values(value || {}).filter((v) =>
        Array.isArray(v) ? v.length
            : v && typeof v === "object" ? (v.min || v.max)
            : v !== undefined && v !== null && v !== "").length;
}

const inputCls = "w-full bg-[var(--surface-elevated)] border border-[var(--border)] rounded-xl px-2 py-2 text-sm text-[var(--text)] font-arabic-body outline-none focus:border-[var(--primary)] disabled:cursor-not-allowed";

export default function TaxonomyFilters({ category, subcategory, value, onChange, tr, lang, collapsed = false }) {
    const values = value || {};
    const fields = useMemo(
        () => applicableFields(category, subcategory)
            .filter((f) => f.filterable)
            .filter((f) => isFieldVisible(f, subcategory, values)),
        // eslint-disable-next-line react-hooks/exhaustive-deps
        [category, subcategory, JSON.stringify(values)]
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
                if (!cancelled && data) setCatalogs((c) => ({ ...c, [cacheKey]: data }));
            });
        });
        return () => { cancelled = true; };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [catalogNames.join(","), lang]);

    // Cars/phones model cascade follows the selected brand filter.
    const cascadeCatalog = category?.key === "cars" ? "cars"
        : category?.key === "phones" ? "phones" : null;
    const brandValue = values.brand || "";
    const [models, setModels] = useState([]);
    useEffect(() => {
        if (!cascadeCatalog || !brandValue) { setModels([]); return; }
        let cancelled = false;
        fetchCatalog(cascadeCatalog, lang, { brand: brandValue }).then((data) => {
            if (!cancelled) setModels(data?.entries || []);
        });
        return () => { cancelled = true; };
    }, [cascadeCatalog, brandValue, lang]);

    if (!category || !fields.length) return null;

    const setField = (field, next) => {
        const patch = { ...values };
        if (next === undefined || next === "" || (Array.isArray(next) && !next.length)
            || (next && typeof next === "object" && !Array.isArray(next) && !next.min && !next.max)) {
            delete patch[field.key];
        } else {
            patch[field.key] = next;
        }
        if (field.key === "brand" && cascadeCatalog) delete patch.model;
        onChange(patch);
    };

    const catalogOptions = (field) => {
        if (field.key === "model" && cascadeCatalog) return models;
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

    const chipLabel = (field) => {
        const v = values[field.key];
        const label = field.label || field.label_ar || field.key;
        const detail = field.field_type === "catalog" ? catalogOptions(field)
            : (field.options_detail || []);
        const nameOf = (key) => detail.find((d) => String(d.key) === String(key))?.label || key;
        if (Array.isArray(v)) return `${label}: ${v.map(nameOf).join(lang === "ar" ? "، " : ", ")}`; // i18n-data: list separator
        if (v && typeof v === "object") return `${label}: ${v.min || "…"} - ${v.max || "…"}`;
        return `${label}: ${nameOf(v)}`;
    };
    const active = fields.filter((f) => activeFilterCount({ [f.key]: values[f.key] }));

    return (
        <div data-testid={`taxonomy-filters-${category.key}`}>
            {active.length > 0 && (
                <div className="flex flex-wrap gap-1.5 mb-3">
                    {active.map((f) => (
                        <button
                            key={f.key}
                            type="button"
                            data-testid={`filter-chip-${f.key}`}
                            onClick={() => setField(f, undefined)}
                            className="flex items-center gap-1 rounded-full px-2.5 py-1 text-[11px] font-arabic font-bold bg-[var(--primary)] text-[var(--primary-fg)]"
                        >
                            {chipLabel(f)} <X className="w-3 h-3" />
                        </button>
                    ))}
                    <button
                        type="button"
                        data-testid="filter-clear-all"
                        onClick={() => onChange({})}
                        className="rounded-full px-2.5 py-1 text-[11px] font-arabic font-bold border border-[var(--border)] text-[var(--danger)]"
                    >
                        {tr("مسح الكل")}
                    </button>
                </div>
            )}
            {!collapsed && <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-2">
                {fields.map((field) => (
                    <FilterCell
                        key={field.key}
                        field={field}
                        value={values[field.key]}
                        options={field.field_type === "catalog" ? catalogOptions(field) : null}
                        disabled={field.key === "model" && cascadeCatalog && !brandValue}
                        tr={tr}
                        onChange={(next) => setField(field, next)}
                    />
                ))}
            </div>}
        </div>
    );
}

function FilterCell({ field, value, options, disabled, tr, onChange }) {
    const label = field.label || field.label_ar || field.key;
    const ftype = field.field_type || field.type;
    const testid = `filter-${field.key}`;
    const labelEl = (
        <span className="block text-[10px] font-arabic font-bold text-[var(--text-muted)] mb-1">{label}</span>
    );

    // Debounced commit for free-typing controls so each keystroke does
    // not refetch the feed.
    const [draft, setDraft] = useState(null);
    const timer = useRef(null);
    const commitSoon = (next) => {
        setDraft(next);
        clearTimeout(timer.current);
        timer.current = setTimeout(() => { setDraft(null); onChange(next); }, 500);
    };
    useEffect(() => () => clearTimeout(timer.current), []);

    if (ftype === "multi") {
        const selected = Array.isArray(value) ? value : (value ? [value] : []);
        return (
            <div className="col-span-2" data-testid={testid}>
                {labelEl}
                <div className="flex flex-wrap gap-1.5">
                    {(field.options_detail || []).map((d) => {
                        const isActive = selected.some((v) => String(v) === String(d.key));
                        return (
                            <button
                                key={String(d.key)}
                                type="button"
                                onClick={() => onChange(isActive
                                    ? selected.filter((v) => String(v) !== String(d.key))
                                    : [...selected, d.key])}
                                className={`rounded-full px-2.5 py-1 text-[11px] font-arabic font-bold border ${isActive
                                    ? "bg-[var(--primary)] text-[var(--primary-fg)] border-[var(--primary)]"
                                    : "bg-[var(--surface-elevated)] text-[var(--text)] border-[var(--border)]"}`}
                            >
                                {d.label || d.label_ar || d.key}
                            </button>
                        );
                    })}
                </div>
            </div>
        );
    }

    if (ftype === "number" || ftype === "date") {
        const range = draft !== null ? draft
            : (value && typeof value === "object" && !Array.isArray(value) ? value : {});
        const inputType = ftype === "date" ? "date" : "number";
        return (
            <div data-testid={testid}>
                {labelEl}
                <div className="flex items-center gap-1">
                    <input aria-label={tr("من")}
                        type={inputType}
                        inputMode={ftype === "number" ? "numeric" : undefined}
                        placeholder={tr("من")}
                        value={range.min || ""}
                        onChange={(e) => commitSoon({ ...range, min: e.target.value })}
                        data-testid={`${testid}-min`}
                        className={`${inputCls} font-latin`}
                    />
                    <span className="text-[var(--text-muted)] text-xs">-</span>
                    <input aria-label={tr("إلى")}
                        type={inputType}
                        inputMode={ftype === "number" ? "numeric" : undefined}
                        placeholder={tr("إلى")}
                        value={range.max || ""}
                        onChange={(e) => commitSoon({ ...range, max: e.target.value })}
                        data-testid={`${testid}-max`}
                        className={`${inputCls} font-latin`}
                    />
                </div>
            </div>
        );
    }

    if (ftype === "text") {
        return (
            <label className="block">
                {labelEl}
                <input
                    type="text"
                    value={draft !== null ? draft : (value || "")}
                    onChange={(e) => commitSoon(e.target.value)}
                    data-testid={testid}
                    className={inputCls}
                />
            </label>
        );
    }

    // select / catalog / boolean: single-choice dropdown, "" = all.
    const detail = ftype === "catalog" ? (options || []) : (field.options_detail || []);
    const current = Array.isArray(value) ? (value[0] || "")
        : value === undefined || value === null ? "" : String(value);
    return (
        <label className={`block ${disabled ? "opacity-60" : ""}`}>
            {labelEl}
            <select
                disabled={disabled || !detail.length}
                value={current}
                onChange={(e) => onChange(e.target.value)}
                data-testid={testid}
                className={inputCls}
            >
                <option value="">{tr("الكل")}</option>
                {detail.map((d) => (
                    <option key={String(d.key)} value={String(d.key)}>
                        {d.label || d.label_ar || d.key}
                    </option>
                ))}
            </select>
        </label>
    );
}
