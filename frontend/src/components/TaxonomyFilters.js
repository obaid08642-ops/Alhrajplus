import { useEffect, useMemo, useRef, useState } from "react";
import { Icon } from "../components/ui";
import { applicableFields, fetchCatalog, isFieldVisible, storedCountry } from "@/components/TaxonomyFields";
import { advanceToTestId, localizedNodeLabel } from "@/lib/formUx";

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


// Malformed props/payloads must degrade, never crash the search page:
// value/category/fields/options are server- or URL-shaped, so every
// entry is re-validated, capped and de-duplicated before render/send.
const isRecord = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const MAX_FIELDS = 50;
const MAX_OPTIONS = 500;
const MAX_VALUE_CHARS = 200;
const FIELD_KEY_RE = /^[a-z0-9_]{1,64}$/;
const RESERVED_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const safeFieldKey = (v) => (typeof v === "string" && FIELD_KEY_RE.test(v)
    && !RESERVED_KEYS.has(v) ? v : "");
const safeScalar = (v) => {
    if (typeof v === "string") return v.slice(0, MAX_VALUE_CHARS);
    if (typeof v === "number" && Number.isFinite(v)) return String(v);
    if (typeof v === "boolean") return String(v);
    return "";
};
const safeText = (v, max = MAX_VALUE_CHARS) => (typeof v === "string"
    ? v.replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g, "").slice(0, max)
    : safeScalar(v).slice(0, max));
const safeValueList = (v) => {
    if (!Array.isArray(v)) return [];
    const out = []; const seen = new Set();
    for (const item of v.slice(0, 200)) {
        const s = safeScalar(item);
        if (!s || seen.has(s)) continue;
        seen.add(s); out.push(s);
        if (out.length >= MAX_FIELDS) break;
    }
    return out;
};
const safeRange = (v) => {
    if (!isRecord(v)) return {};
    const out = {};
    const min = safeScalar(v.min); const max = safeScalar(v.max);
    if (min !== "") out.min = min;
    if (max !== "") out.max = max;
    return out;
};
const safeOptions = (v, lang = "ar") => {
    if (!Array.isArray(v)) return [];
    const out = []; const seen = new Set();
    for (const row of v.slice(0, 2000)) {
        if (!isRecord(row)) continue;
        const key = safeScalar(row.key);
        if (!key || seen.has(key)) continue;
        seen.add(key);
        out.push({ ...row, key,
            label: localizedNodeLabel(row, lang) || key,
            label_ar: safeText(row.label_ar) });
        if (out.length >= MAX_OPTIONS) break;
    }
    return out;
};
const safeFields = (v) => {
    if (!Array.isArray(v)) return [];
    const out = []; const seen = new Set();
    for (const row of v.slice(0, 500)) {
        if (!isRecord(row)) continue;
        const key = safeFieldKey(row.key);
        if (!key || seen.has(key)) continue;
        seen.add(key); out.push({ ...row, key });
        if (out.length >= MAX_FIELDS) break;
    }
    return out;
};
const safeTr = (tr) => (typeof tr === "function" ? tr : (s) => s);

export function cfParams(value) {
    const params = {};
    if (!isRecord(value)) return params;
    for (const [rawKey, v] of Object.entries(value).slice(0, MAX_FIELDS)) {
        const key = safeFieldKey(rawKey);
        if (!key || v === undefined || v === null || v === "") continue;
        if (Array.isArray(v)) {
            const list = safeValueList(v);
            if (list.length) params[`cf[${key}]`] = list.join(",").slice(0, 2000);
        } else if (isRecord(v)) {
            const range = safeRange(v);
            if (range.min !== undefined) params[`cf[${key}][min]`] = range.min;
            if (range.max !== undefined) params[`cf[${key}][max]`] = range.max;
        } else {
            const scalar = safeScalar(v);
            if (scalar !== "") params[`cf[${key}]`] = scalar;
        }
    }
    return params;
}

export function cfFromSearchParams(searchParams) {
    const out = {};
    if (!searchParams || typeof searchParams.forEach !== "function") return out;
    let seen = 0;
    try {
        searchParams.forEach((rawValue, rawKey) => {
            if (++seen > 200) return;
            if (typeof rawKey !== "string" || typeof rawValue !== "string" || !rawValue) return;
            const m = rawKey.match(/^cf\[([a-z0-9_]{1,64})\](?:\[(min|max)\])?$/);
            if (!m) return;
            const field = safeFieldKey(m[1]); const bound = m[2];
            if (!field) return;
            const raw = rawValue.slice(0, 2000);
            if (bound) {
                const boundValue = safeScalar(raw);
                if (!boundValue) return;
                out[field] = { ...(isRecord(out[field]) ? out[field] : {}), [bound]: boundValue };
            } else if (raw.includes(",")) {
                const list = safeValueList(raw.split(","));
                if (list.length) out[field] = list;
            } else {
                const scalar = safeScalar(raw);
                if (scalar) out[field] = scalar;
            }
        });
    } catch (_) { return {}; }
    return out;
}

export function activeFilterCount(value) {
    if (!isRecord(value)) return 0;
    return Object.entries(value).slice(0, MAX_FIELDS)
        .filter(([key, v]) => safeFieldKey(key) && (
            Array.isArray(v) ? safeValueList(v).length > 0
                : isRecord(v) ? Object.keys(safeRange(v)).length > 0
                : safeScalar(v) !== "")).length;
}

const inputCls = "min-h-12 w-full bg-[var(--surface)] border-2 border-[var(--border-strong)] rounded-full px-4 text-sm text-[var(--text)] font-arabic-body outline-none focus:border-[var(--primary-strong)] disabled:cursor-not-allowed";

export default function TaxonomyFilters({ category, subcategory, value, onChange, tr: trProp, lang: langProp, collapsed = false }) {
    const tr = safeTr(trProp);
    const lang = safeText(langProp, 16) || "ar";
    const values = isRecord(value) ? value : {};
    const safeCategory = isRecord(category) && safeFieldKey(category.key) ? category : null;
    const fields = useMemo(
        () => {
            let rows = [];
            try { rows = applicableFields(safeCategory, subcategory); } catch (_) { rows = []; }
            return safeFields(rows)
                .filter((f) => f.filterable)
                .filter((f) => {
                    try { return isFieldVisible(f, subcategory, values); }
                    catch (_) { return false; }
                });
        },
        // eslint-disable-next-line react-hooks/exhaustive-deps
        [safeCategory, subcategory, JSON.stringify(values)]
    );
    const [catalogs, setCatalogs] = useState({});
    const catalogNames = useMemo(
        () => [...new Set(fields.map((f) => safeText(f.catalog, 64)).filter(Boolean))].slice(0, MAX_FIELDS),
        [fields]
    );
    useEffect(() => {
        let cancelled = false;
        let cc = "";
        try { cc = safeText(storedCountry(), 8); } catch (_) { cc = ""; }
        catalogNames.forEach((name) => {
            const cacheKey = `${name}|${lang}|${cc}`;
            if (catalogs[cacheKey]) return;
            let pending;
            try { pending = fetchCatalog(name, lang); } catch (_) { return; }
            Promise.resolve(pending).then((data) => {
                if (!cancelled && isRecord(data)) setCatalogs((c) => ({ ...c, [cacheKey]: data }));
            }).catch(() => {});
        });
        return () => { cancelled = true; };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [catalogNames.join(","), lang]);

    // Cars/phones model cascade follows the selected brand filter.
    const cascadeCatalog = safeCategory?.key === "cars" ? "cars"
        : safeCategory?.key === "phones" ? "phones" : null;
    const brandValue = safeScalar(values.brand);
    const [models, setModels] = useState([]);
    useEffect(() => {
        if (!cascadeCatalog || !brandValue) { setModels([]); return; }
        let cancelled = false;
        let pending;
        try { pending = fetchCatalog(cascadeCatalog, lang, { brand: brandValue }); }
        catch (_) { setModels([]); return undefined; }
        Promise.resolve(pending).then((data) => {
            if (!cancelled) setModels(safeOptions(isRecord(data) ? data.entries : null, lang));
        }).catch(() => { if (!cancelled) setModels([]); });
        return () => { cancelled = true; };
    }, [cascadeCatalog, brandValue, lang]);

    if (!safeCategory || !fields.length) return null;

    const setField = (field, next) => {
        if (!isRecord(field) || !safeFieldKey(field.key)
            || typeof onChange !== "function") return;
        const patch = { ...values };
        const clean = Array.isArray(next) ? safeValueList(next)
            : isRecord(next) ? safeRange(next)
            : next === undefined ? undefined : safeScalar(next);
        if (clean === undefined || clean === "" || (Array.isArray(clean) && !clean.length)
            || (isRecord(clean) && !Object.keys(clean).length)) {
            delete patch[field.key];
        } else {
            patch[field.key] = clean;
        }
        if (field.key === "brand" && cascadeCatalog) delete patch.model;
        onChange(patch);
        if (field.key === "brand" && cascadeCatalog && patch.brand) {
            advanceToTestId("filter-model", { delay: 120 });
        }
    };

    const catalogOptions = (field) => {
        if (!isRecord(field)) return [];
        if (field.key === "model" && cascadeCatalog) return safeOptions(models, lang);
        let cc = "";
        try { cc = safeText(storedCountry(), 8); } catch (_) { cc = ""; }
        const data = catalogs[`${safeText(field.catalog, 64)}|${lang}|${cc}`];
        if (!isRecord(data)) return safeOptions(field.options_detail, lang);
        if (isRecord(data.groups)) {
            const group = typeof subcategory === "string" ? data.groups[subcategory] : null;
            if (Array.isArray(group)) return safeOptions(group, lang);
            return safeOptions(Object.values(data.groups).slice(0, MAX_FIELDS)
                .flatMap((rows) => (Array.isArray(rows) ? rows.slice(0, MAX_OPTIONS) : [])), lang);
        }
        const entries = safeOptions(data.entries, lang);
        return entries.length ? entries : safeOptions(field.options_detail, lang);
    };

    const chipLabel = (field) => {
        const v = values[field.key];
        const label = localizedNodeLabel(field, lang) || field.key;
        const detail = field.field_type === "catalog" ? catalogOptions(field)
            : safeOptions(field.options_detail, lang);
        const nameOf = (key) => {
            const scalar = safeScalar(key);
            return detail.find((d) => d.key === scalar)?.label || scalar;
        };
        if (Array.isArray(v)) return `${label}: ${safeValueList(v).map(nameOf).join(lang === "ar" ? "، " : ", ")}`; // i18n-data: list separator
        if (isRecord(v)) { const r = safeRange(v); return `${label}: ${r.min || "…"} - ${r.max || "…"}`; }
        return `${label}: ${nameOf(v)}`;
    };
    const active = fields.filter((f) => activeFilterCount({ [f.key]: values[f.key] }));

    return (
        <div data-testid={`taxonomy-filters-${safeCategory.key}`}>
            {active.length > 0 && (
                <div className="flex flex-wrap gap-1.5 mb-3">
                    {active.map((f) => (
                        <button
                            key={f.key}
                            type="button"
                            data-testid={`filter-chip-${f.key}`}
                            onClick={() => setField(f, undefined)}
                            className="flex min-h-12 items-center gap-1 rounded-full px-3 py-2 text-xs font-arabic font-bold bg-[var(--primary)] text-[var(--primary-fg)]"
                        >
                            {chipLabel(f)} <Icon name="close" className="w-3.5 h-3.5" />
                        </button>
                    ))}
                    <button
                        type="button"
                        data-testid="filter-clear-all"
                        onClick={() => { if (typeof onChange === "function") onChange({}); }}
                        className="min-h-12 rounded-full px-3 py-2 text-xs font-arabic font-bold border border-[var(--border)] text-[var(--danger)]"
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
                        disabledReason={field.key === "model" && cascadeCatalog && !brandValue
                            ? tr("اختر الماركة أولاً") : ""}
                        lang={lang}
                        tr={tr}
                        onChange={(next) => setField(field, next)}
                    />
                ))}
            </div>}
        </div>
    );
}

function FilterCell({ field: fieldProp, value, options, disabled, disabledReason, lang, tr: trProp, onChange }) {
    const tr = safeTr(trProp);
    const field = isRecord(fieldProp) ? fieldProp : {};
    const label = localizedNodeLabel(field, lang) || safeFieldKey(field.key);
    const ftype = safeText(field.field_type || field.type, 32);
    const testid = `filter-${field.key}`;
    const labelEl = (
        <span className="block text-xs font-arabic font-bold text-[var(--text-muted)] mb-1">{label}</span>
    );

    // Debounced commit for free-typing controls so each keystroke does
    // not refetch the feed.
    const [draft, setDraft] = useState(null);
    const timer = useRef(null);
    const commitSoon = (next) => {
        setDraft(next);
        clearTimeout(timer.current);
        timer.current = setTimeout(() => {
            setDraft(null);
            if (typeof onChange === "function") onChange(next);
        }, 500);
    };
    useEffect(() => () => clearTimeout(timer.current), []);

    if (ftype === "multi") {
        const selected = Array.isArray(value) ? safeValueList(value) : (safeScalar(value) ? [safeScalar(value)] : []);
        return (
            <div className="col-span-2" data-testid={testid}>
                {labelEl}
                <div className="flex flex-wrap gap-1.5">
                    {safeOptions(field.options_detail, lang).map((d) => {
                        const isActive = selected.includes(d.key);
                        return (
                            <button
                                key={d.key}
                                type="button"
                                aria-pressed={isActive}
                                onClick={() => onChange(isActive
                                    ? selected.filter((v) => String(v) !== String(d.key))
                                    : [...selected, d.key])}
                                className={`min-h-12 rounded-full px-3 py-2 text-xs font-arabic font-bold border ${isActive
                                    ? "bg-[var(--primary)] text-[var(--primary-fg)] border-[var(--primary)]"
                                    : "bg-[var(--surface-elevated)] text-[var(--text)] border-[var(--border)]"}`}
                            >
                                {d.label}
                            </button>
                        );
                    })}
                </div>
            </div>
        );
    }

    if (ftype === "number" || ftype === "date") {
        const range = draft !== null ? safeRange(draft) : safeRange(value);
        const inputType = ftype === "date" ? "date" : "number";
        return (
            <div data-testid={testid}>
                {labelEl}
                <div className="flex items-center gap-1">
                    <input aria-label={tr("من")}
                        type={inputType}
                        inputMode={ftype === "number" ? "numeric" : undefined}
                        placeholder={tr("من")}
                        value={range.min || ""} maxLength={MAX_VALUE_CHARS}
                        onChange={(e) => commitSoon({ ...range, min: e.target.value })}
                        data-testid={`${testid}-min`}
                        className={`${inputCls} font-latin`}
                    />
                    <span className="text-[var(--text-muted)] text-xs">-</span>
                    <input aria-label={tr("إلى")}
                        type={inputType}
                        inputMode={ftype === "number" ? "numeric" : undefined}
                        placeholder={tr("إلى")}
                        value={range.max || ""} maxLength={MAX_VALUE_CHARS}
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
                    value={draft !== null ? safeScalar(draft) : safeScalar(value)}
                    maxLength={MAX_VALUE_CHARS}
                    onChange={(e) => commitSoon(e.target.value.slice(0, MAX_VALUE_CHARS))}
                    data-testid={testid}
                    className={inputCls}
                />
            </label>
        );
    }

    // select / catalog / boolean: single-choice dropdown, "" = all.
    const detail = ftype === "catalog" ? safeOptions(options, lang) : safeOptions(field.options_detail, lang);
    const current = Array.isArray(value) ? (safeValueList(value)[0] || "") : safeScalar(value);
    return (
        <label className={`block ${disabled ? "opacity-60" : ""}`}>
            {labelEl}
            <select
                disabled={disabled || !detail.length}
                value={current}
                onChange={(e) => { if (typeof onChange === "function") onChange(e.target.value); }}
                data-testid={testid}
                aria-label={label}
                className={inputCls}
            >
                <option value="">{tr("الكل")}</option>
                {current && !detail.some((d) => d.key === current) && (
                    <option value={current}>{current}</option>
                )}
                {detail.map((d) => (
                    <option key={d.key} value={String(d.key)}>
                        {d.label}
                    </option>
                ))}
            </select>
            {(disabled && disabledReason) || !detail.length ? (
                <span className="block text-xs text-[var(--text-muted)] font-arabic-body mt-1"
                    data-testid={`${testid}-hint`}>
                    {disabled && disabledReason
                        ? disabledReason
                        : tr("لا توجد خيارات متاحة حاليًا")}
                </span>
            ) : null}
        </label>
    );
}
