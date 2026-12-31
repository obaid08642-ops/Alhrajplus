import { useEffect, useMemo, useRef, useState } from "react";
import { Icon } from "../components/ui";
import {
    SearchablePicker, fetchCatalog, normalizeTaxonomyOptions,
    resolveCatalogOptions, storedCountry,
} from "@/components/TaxonomyFields";
import { advanceToTestId, localizedNodeLabel } from "@/lib/formUx";
import {
    allowsOther, cascadeParent, catalogNameFor, isOtherKey,
    isYearField, pickerKind, withOtherOption, yearOptions,
} from "@/lib/pickerFields";
import {
    filterDescendants, filterFieldsFor, pruneCfValue, splitFilterFields,
} from "@/lib/filterFields";

/**
 * Generated search filters — same definition, same lists, same
 * stored values as the posting form (search/post spec link).
 *
 * Every classified field of the selected category is a searchable,
 * scrollable picker fed by the same /meta/categories options_detail
 * and /meta/catalog/{name} payloads posting uses; picking a model
 * sends cf[model]=<the exact key posting stored>. Category alone
 * (no subcategory) unions fields across subcategories, so
 * brand/model/year appear immediately for phones/cars/etc.
 * Brand -> model -> trim/color cascades mirror posting, "other"
 * is the explicit last row (with its manual companion value), and
 * primary filters stay visible while the rest collapse behind one
 * toggle so no category renders a 40-control wall.
 *
 * value shape: { [fieldKey]: scalar | string[] | {min, max} }
 */

const isRecord = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const MAX_FIELDS = 80;
const MAX_OPTIONS = 2000;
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
        if (out.length >= 50) break;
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
        .filter(([key, v]) => safeFieldKey(key) && !key.endsWith("_other") && (
            Array.isArray(v) ? safeValueList(v).length > 0
                : isRecord(v) ? Object.keys(safeRange(v)).length > 0
                : safeScalar(v) !== "")).length;
}

/** Prune cf to the fields applicable to category+subcategory. */
export function pruneCfForCategory(category, subcategory, value) {
    return pruneCfValue(filterFieldsFor(category, subcategory), value);
}

const inputCls = "min-h-12 w-full bg-[var(--surface)] border border-[var(--border-strong)] rounded-2xl px-3.5 py-2 text-sm text-[var(--text)] font-arabic-body outline-none transition-colors focus:border-[var(--focus-ring)] focus:ring-2 focus:ring-[var(--focus-ring)]/30 disabled:cursor-not-allowed";

export default function TaxonomyFilters({ category, subcategory, value, onChange, tr: trProp, lang: langProp, collapsed = false }) {
    const tr = safeTr(trProp);
    const lang = safeText(langProp, 16) || "ar";
    const values = isRecord(value) ? value : {};
    const safeCategory = isRecord(category) && safeFieldKey(category.key) ? category : null;
    const catKey = safeCategory ? safeCategory.key : "";
    const fields = useMemo(
        () => filterFieldsFor(safeCategory, subcategory).slice(0, MAX_FIELDS),
        [safeCategory, subcategory]
    );
    const [catalogs, setCatalogs] = useState({});
    const [catalogState, setCatalogState] = useState({});
    const [retryNonce, setRetryNonce] = useState(0);
    const [moreOpen, setMoreOpen] = useState(false);
    const catalogNames = useMemo(
        () => [...new Set(fields
            .map((f) => safeText(catalogNameFor(f, catKey), 64))
            .filter(Boolean))].slice(0, MAX_FIELDS),
        [fields, catKey]
    );
    useEffect(() => {
        let cancelled = false;
        const cc = safeText(storedCountry(), 8);
        catalogNames.forEach((name) => {
            const cacheKey = `${name}|${lang}|${cc}`;
            if (catalogs[cacheKey]) return;
            setCatalogState((st) => (st[name] === "ready" ? st
                : { ...st, [name]: "loading" }));
            fetchCatalog(name, lang).then((data) => {
                if (cancelled) return;
                if (isRecord(data)) {
                    setCatalogs((c) => ({ ...c, [cacheKey]: data }));
                    setCatalogState((st) => ({ ...st, [name]: "ready" }));
                } else {
                    setCatalogState((st) => ({ ...st, [name]: "error" }));
                }
            }).catch(() => {
                if (!cancelled) {
                    setCatalogState((st) => ({ ...st, [name]: "error" }));
                }
            });
        });
        return () => { cancelled = true; };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [catalogNames.join(","), lang, retryNonce]);

    // Cascade children keyed by parent filter values, exactly like
    // posting: brand -> models, compatible_brand -> models,
    // model -> trims (cars) / colors (phones).
    const brandValue = safeScalar(values.brand);
    const modelValue = safeScalar(values.model);
    const compatBrandValue = safeScalar(values.compatible_brand);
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
        fetchCatalog(catalog, lang, params).then((data) => {
            if (cancelled) return;
            if (!isRecord(data)) {
                setCascadeState((st) => ({ ...st, [slot]: "error" }));
                return;
            }
            const rows = slot === "colors"
                ? normalizeTaxonomyOptions(
                    (Array.isArray(data.color) ? data.color : [])
                        .map((c) => ({ key: c, label: c })), MAX_OPTIONS, lang)
                : normalizeTaxonomyOptions(data.entries, MAX_OPTIONS, lang);
            setCascade((c) => ({ ...c, [slot]: rows }));
            setCascadeState((st) => ({ ...st, [slot]: "ready" }));
        }).catch(() => {
            if (!cancelled) setCascadeState((st) => ({ ...st, [slot]: "error" }));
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
    }, [cascadeCatalog, brandValue, lang, retryNonce]);
    useEffect(() => {
        if (!compatBrandValue || isOtherKey(compatBrandValue)) {
            setCascade((c) => ({ ...c, compatModels: [] }));
            return undefined;
        }
        return loadCascade("compatModels", "cars", { brand: compatBrandValue });
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [compatBrandValue, lang, retryNonce]);
    useEffect(() => {
        if (cascadeCatalog !== "cars" || !brandValue || !modelValue
            || isOtherKey(brandValue) || isOtherKey(modelValue)) {
            setCascade((c) => (c.trims.length ? { ...c, trims: [] } : c));
            return undefined;
        }
        return loadCascade("trims", "cars", { brand: brandValue, model: modelValue });
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [cascadeCatalog, brandValue, modelValue, lang, retryNonce]);
    useEffect(() => {
        if (catKey !== "phones" || !brandValue || !modelValue
            || isOtherKey(brandValue) || isOtherKey(modelValue)) {
            setCascade((c) => (c.colors.length ? { ...c, colors: [] } : c));
            return undefined;
        }
        return loadCascade("colors", "phones", { brand: brandValue, model: modelValue });
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [catKey, brandValue, modelValue, lang, retryNonce]);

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
            delete patch[`${field.key}_other`];
        } else {
            patch[field.key] = clean;
            if (!isOtherKey(clean)
                && !(Array.isArray(clean) && clean.some((v) => isOtherKey(v)))) {
                delete patch[`${field.key}_other`];
            }
        }
        for (const child of filterDescendants(field.key)) {
            delete patch[child];
            delete patch[`${child}_other`];
        }
        onChange(patch);
        // A completed picker choice advances to the dependent
        // picker; typing never reaches this handler.
        if (clean && !isOtherKey(clean)) {
            if (field.key === "brand" && fields.some((f) => f.key === "model")) {
                advanceToTestId("filter-model", { delay: 120 });
            } else if (field.key === "model" && fields.some((f) => f.key === "trim")) {
                advanceToTestId("filter-trim", { delay: 120 });
            } else if (field.key === "compatible_brand"
                && fields.some((f) => f.key === "compatible_model")) {
                advanceToTestId("filter-compatible_model", { delay: 120 });
            }
        }
    };
    const setOther = (field, next) => {
        if (typeof onChange !== "function") return;
        const patch = { ...values };
        const clean = safeText(next, MAX_VALUE_CHARS);
        if (clean) patch[`${field.key}_other`] = clean;
        else delete patch[`${field.key}_other`];
        onChange(patch);
    };

    const fieldOptions = (field) => {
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
            const dbYears = normalizeTaxonomyOptions(
                field.options_detail, MAX_OPTIONS, lang);
            return dbYears.length ? dbYears : yearOptions(field);
        }
        const name = catalogNameFor(field, catKey);
        if (name && !parent) {
            const cc = safeText(storedCountry(), 8);
            const data = catalogs[`${safeText(name, 64)}|${lang}|${cc}`];
            return resolveCatalogOptions(field, data, subcategory, lang);
        }
        const embedded = normalizeTaxonomyOptions(
            field.options_detail, MAX_OPTIONS, lang);
        if (parent && parent.level === "manual") {
            const pv = safeScalar(values[parent.parentKey]);
            const scoped = embedded.filter(
                (o) => !o.parent_value || o.parent_value === pv);
            return scoped.length ? scoped : embedded;
        }
        return embedded;
    };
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

    const chipLabel = (field) => {
        const v = values[field.key];
        const label = localizedNodeLabel(field, lang) || field.key;
        const detail = fieldOptions(field);
        const nameOf = (key) => {
            const scalar = safeScalar(key);
            if (isOtherKey(scalar)) {
                return safeText(values[`${field.key}_other`]) || tr("أخرى");
            }
            return detail.find((d) => String(d.key) === scalar)?.label || scalar;
        };
        if (Array.isArray(v)) return `${label}: ${safeValueList(v).map(nameOf).join(lang === "ar" ? "، " : ", ")}`; // i18n-data: list separator
        if (isRecord(v)) { const r = safeRange(v); return `${label}: ${r.min || "…"} - ${r.max || "…"}`; }
        return `${label}: ${nameOf(v)}`;
    };
    const active = fields.filter((f) => activeFilterCount({ [f.key]: values[f.key] }));
    const { primary, more } = splitFilterFields(fields);
    const moreActive = more.filter(
        (f) => activeFilterCount({ [f.key]: values[f.key] })).length;
    const showMore = moreOpen || moreActive > 0;

    const renderCell = (field) => {
        const parent = cascadeParent(field, catKey);
        const parentValue = parent ? safeScalar(values[parent.parentKey]) : "";
        const disabled = Boolean(parent) && !parentValue;
        // Union with taxonomy-search-unify: a text-typed field that
        // ships known options is a picker over those options, never
        // free text (pickerKind covers classified keys; this covers
        // any remaining text field with options_detail).
        const textWithOptions = !pickerKind(field, catKey)
            && Array.isArray(field.options_detail)
            && field.options_detail.length > 0;
        const options = pickerKind(field, catKey) || textWithOptions
            ? fieldOptions(field) : null;
        return (
            <FilterCell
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
                lang={lang}
                tr={tr}
                onChange={(next) => setField(field, next)}
                onOtherChange={(next) => setOther(field, next)}
            />
        );
    };

    return (
        <div data-testid={`taxonomy-filters-${safeCategory.key}`}
            className="rounded-[20px] border border-[var(--border)] bg-[var(--surface)] p-3.5 shadow-sm">
            {active.length > 0 && (
                <div className="flex flex-wrap gap-1.5 mb-3">
                    {active.map((f) => (
                        <button
                            key={f.key}
                            type="button"
                            data-testid={`filter-chip-${f.key}`}
                            className="flex min-h-11 items-center gap-1 rounded-full px-3 py-2 text-xs font-arabic font-bold bg-[var(--primary)] text-[var(--primary-fg)] hover:opacity-90"
                            onClick={() => setField(f, undefined)}
                        >
                            {chipLabel(f)} <Icon name="close" className="w-3.5 h-3.5" />
                        </button>
                    ))}
                    <button
                        type="button"
                        data-testid="filter-clear-all"
                        className="min-h-11 rounded-full px-3 py-2 text-xs font-arabic font-bold border border-[var(--border-strong)] text-[var(--text)] hover:border-[var(--primary)]"
                        onClick={() => { if (typeof onChange === "function") onChange({}); }}
                    >
                        {tr("مسح الكل")}
                    </button>
                </div>
            )}
            {!collapsed && (
                <>
                    <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-3">
                        {primary.map(renderCell)}
                    </div>
                    {more.length > 0 && (
                        <>
                            <button
                                type="button"
                                data-testid="taxonomy-more-filters"
                                aria-expanded={showMore}
                                className="mt-3 w-full min-h-12 flex items-center justify-between rounded-2xl border border-dashed border-[var(--primary)]/50 bg-[var(--primary-tint-bg)] px-3.5 py-2 text-sm font-arabic font-bold text-[var(--text)] transition-colors hover:border-[var(--primary)]"
                                onClick={() => setMoreOpen((v) => !v)}
                            >
                                <span className="inline-flex items-center gap-1.5">
                                    <Icon name="filter" className="w-4 h-4 text-[var(--primary-text)]" />
                                    {tr("مزيد من الفلاتر")} ({more.length})
                                    {moreActive > 0 && (
                                        <span className="rounded-full bg-[var(--primary)] text-[var(--on-primary)] px-1.5 py-0.5 text-[12px] leading-none">
                                            {moreActive} {tr("مفعّلة")}
                                        </span>
                                    )}
                                </span>
                                {showMore
                                    ? <Icon name="chevronUp" className="w-4 h-4" />
                                    : <Icon name="chevronDown" className="w-4 h-4" />}
                            </button>
                            {showMore && (
                                <div className="mt-3 grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-3">
                                    {more.map(renderCell)}
                                </div>
                            )}
                        </>
                    )}
                </>
            )}
        </div>
    );
}

function OtherFilterInput({ testid, value, onChange, tr }) {
    const [draft, setDraft] = useState(null);
    const timer = useRef(null);
    useEffect(() => () => clearTimeout(timer.current), []);
    return (
        <input
            type="text"
            aria-label={tr("حدد...")}
            value={draft !== null ? draft : safeText(value)}
            maxLength={MAX_VALUE_CHARS}
            placeholder={tr("حدد...")}
            data-testid={`${testid}-other`}
            onChange={(e) => {
                const next = e.target.value.slice(0, MAX_VALUE_CHARS);
                setDraft(next);
                clearTimeout(timer.current);
                timer.current = setTimeout(() => {
                    setDraft(null);
                    onChange(next);
                }, 500);
            }}
            className={`${inputCls} mt-1.5`}
        />
    );
}

function FilterCell({ field: fieldProp, categoryKey, value, otherValue, options, pickerState, onRetry, disabled, disabledReason, lang, tr: trProp, onChange, onOtherChange }) {
    const tr = safeTr(trProp);
    const field = isRecord(fieldProp) ? fieldProp : {};
    const label = localizedNodeLabel(field, lang) || safeFieldKey(field.key);
    const ftype = safeText(field.field_type || field.type, 32);
    const testid = `filter-${field.key}`;
    const labelEl = (
        <span className="block text-sm font-arabic font-bold text-[var(--text-muted)] mb-1.5">{label}</span>
    );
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
        const selected = Array.isArray(value) ? safeValueList(value)
            : (safeScalar(value) ? [safeScalar(value)] : []);
        const detail = withOtherOption(
            normalizeTaxonomyOptions(field.options_detail, MAX_OPTIONS, lang),
            tr("أخرى"),
            allowsOther(field, categoryKey,
                normalizeTaxonomyOptions(field.options_detail, MAX_OPTIONS, lang)));
        const showOther = selected.some((v) => isOtherKey(v));
        return (
            <div className="col-span-2" data-testid={testid}>
                {labelEl}
                <div className="flex max-h-44 flex-wrap gap-1.5 overflow-y-auto overscroll-contain pe-1">
                    {detail.map((d) => {
                        const isActive = selected.includes(String(d.key));
                        return (
                            <button
                                key={String(d.key)}
                                type="button"
                                aria-pressed={isActive}
                                data-testid={`${testid}-option-${d.key}`}
                                onClick={() => onChange(isActive
                                    ? selected.filter((v) => v !== String(d.key))
                                    : [...selected, String(d.key)])}
                                className={`inline-flex min-h-11 items-center gap-1 rounded-full px-3 py-1.5 text-xs font-arabic font-bold border transition-colors ${isActive
                                    ? "bg-[var(--primary)] text-[var(--primary-fg)] border-[var(--primary)]"
                                    : "bg-[var(--surface-elevated)] text-[var(--text)] border-[var(--border)] hover:border-[var(--primary)]/60"}`}
                            >
                                {isActive && <Icon name="check" className="w-3.5 h-3.5" />}
                                {d.label}
                            </button>
                        );
                    })}
                    {!detail.length && (
                        <span className="text-xs text-[var(--text-muted)] font-arabic-body">
                            {tr("لا توجد خيارات متاحة حاليًا")}
                        </span>
                    )}
                </div>
                {showOther && (
                    <OtherFilterInput testid={testid} value={otherValue}
                        onChange={onOtherChange} tr={tr} />
                )}
            </div>
        );
    }

    if (isYearField(field)) {
        const years = Array.isArray(options) ? options : [];
        const range = safeRange(value);
        const boundPicker = (bound, boundLabel) => (
            <SearchablePicker
                testid={`${testid}-${bound}`}
                label={`${label} ${boundLabel}`}
                options={[{ key: "", label: tr("الكل"), label_ar: "" }, ...years]}
                current={range[bound] || ""}
                currentLabel={range[bound] || ""}
                placeholder={boundLabel}
                onPick={(key) => onChange({ ...range, [bound]: key })}
                inputCls={inputCls}
                tr={tr}
            />
        );
        return (
            <div data-testid={testid}>
                {labelEl}
                <div className="grid grid-cols-2 gap-1.5">
                    {boundPicker("min", tr("من"))}
                    {boundPicker("max", tr("إلى"))}
                </div>
            </div>
        );
    }

    if (pickerKind(field, categoryKey) === "picker"
        || (ftype === "text" && Array.isArray(options) && options.length)) {
        let base = Array.isArray(options) ? options : [];
        if (ftype === "boolean" && !base.length) {
            base = [{ key: "true", label: tr("نعم"), label_ar: "" },
                { key: "false", label: tr("لا"), label_ar: "" }];
        }
        const detail = withOtherOption(base, tr("أخرى"),
            allowsOther(field, categoryKey, base));
        const current = Array.isArray(value) ? (safeValueList(value)[0] || "")
            : safeScalar(value);
        const hit = detail.find((d) => String(d.key) === current);
        const state = isRecord(pickerState) ? pickerState : {};
        return (
            <div className={`block ${disabled ? "opacity-60" : ""}`}>
                {labelEl}
                <SearchablePicker
                    testid={testid}
                    label={label}
                    options={[{ key: "", label: tr("الكل"), label_ar: "" }, ...detail]}
                    current={current}
                    currentLabel={hit ? hit.label : current}
                    placeholder={tr("الكل")}
                    disabled={disabled}
                    disabledReason={disabledReason}
                    loading={state.loading === true && detail.length <= 1}
                    loadError={state.loadError === true}
                    onRetry={onRetry}
                    onPick={(key) => onChange(key)}
                    inputCls={inputCls}
                    tr={tr}
                />
                {isOtherKey(current) && (
                    <OtherFilterInput testid={testid} value={otherValue}
                        onChange={onOtherChange} tr={tr} />
                )}
                {disabled && disabledReason ? (
                    <span className="block text-xs text-[var(--text-muted)] font-arabic-body mt-1"
                        data-testid={`${testid}-hint`}>
                        {disabledReason}
                    </span>
                ) : null}
            </div>
        );
    }

    if (ftype === "number" || ftype === "date") {
        const range = draft !== null ? safeRange(draft) : safeRange(value);
        const inputType = ftype === "date" ? "date" : "number";
        return (
            <div data-testid={testid}>
                {labelEl}
                <div className="grid grid-cols-2 gap-1.5">
                    <input aria-label={tr("من")}
                        type={inputType}
                        inputMode={ftype === "number" ? "numeric" : undefined}
                        placeholder={tr("من")}
                        value={range.min || ""} maxLength={MAX_VALUE_CHARS}
                        onChange={(e) => commitSoon({ ...range, min: e.target.value })}
                        data-testid={`${testid}-min`}
                        className={`${inputCls} font-latin`}
                    />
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

    // Genuine free-text filter (taxonomy-marked): exact stored value.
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
