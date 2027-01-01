// LocationPicker (Web) — Phase 2 (2C-web) cascading picker by stable ID,
// backed by /api/locations/children. One row per level
// (region/governorate/emirate → city → district → EG village), each with
// debounced server-side search-in-list (q param, alias-aware). Selection value is { adm1, adm2, adm3, city } of API nodes;
// callers derive region_id/city_id/district_id/location_id via
// @/lib/locationSelection. Labels follow the UI language (name_ar/name_en).
import { useEffect, useRef, useState } from "react";
import { Icon } from "@/components/ui";
import api from "@/lib/api";
import { useI18n, tr } from "@/contexts/I18nContext";
import useFocusOnMount from "@/hooks/useFocusOnMount";
import {
    levelsForCountry, nodeLabel, selectionFromPath,
} from "@/lib/locationSelection";


// Malformed-payload guards: API nodes/props may be null, objects,
// duplicated, or oversized; nothing below may crash render or leak
// into a request/callback.
const isRecord = (v) => !!v && typeof v === "object" && !Array.isArray(v);
const safeText = (v, max) => (typeof v === "string" ? v.trim().slice(0, max)
    : typeof v === "number" && Number.isFinite(v) ? String(v).slice(0, max) : "");
const safeId = (v) => safeText(v, 128);
const safeCountry = (v) => (/^[A-Z]{2}$/.test(safeText(v, 2)) ? safeText(v, 2) : "SA");
const safeLang = (v) => (/^[a-z]{2,3}(-[A-Za-z]{2,4})?$/.test(safeText(v, 12))
    ? safeText(v, 12) : "ar");
const LEVELS = ["adm1", "adm2", "adm3", "city"];
const safeLevel = (v) => (LEVELS.includes(v) ? v : "");
function normLevels(raw) {
    const seen = new Set(); const out = [];
    for (const l of Array.isArray(raw) ? raw : []) {
        if (!safeLevel(l) || seen.has(l)) continue;
        seen.add(l); out.push(l);
    }
    return out.length ? out : ["adm1", "adm2"];
}
function normNode(raw, fallbackLevel) {
    if (!isRecord(raw)) return null;
    const id = safeId(raw.id);
    if (!id) return null;
    const node = {};
    let copied = 0;
    for (const [k, v] of Object.entries(raw)) {
        if (copied >= 40) break;
        if (k === "__proto__" || k === "constructor" || k === "prototype") continue;
        copied += 1;
        if (typeof v === "string") node[k] = v.trim().slice(0, 200);
        else if (typeof v === "number" && Number.isFinite(v)) node[k] = v;
        else if (typeof v === "boolean" || v === null) node[k] = v;
    }
    node.id = id;
    node.level = safeLevel(raw.level) || safeLevel(fallbackLevel) || "adm1";
    node.country = /^[A-Z]{2}$/.test(safeText(raw.country, 2))
        ? safeText(raw.country, 2) : "";
    for (const k of ["name_ar", "name_en", "name", "label", "title"]) {
        if (k in node) node[k] = safeText(raw[k], 200);
    }
    if ("parent_id" in node) node.parent_id = safeId(raw.parent_id);
    return node;
}
function normOptions(data, cap, fallbackLevel) {
    const rows = Array.isArray(data) ? data
        : isRecord(data) && Array.isArray(data.items) ? data.items : [];
    const seen = new Set(); const out = [];
    for (const raw of rows) {
        const node = normNode(raw, fallbackLevel);
        if (!node || seen.has(node.id)) continue;
        seen.add(node.id); out.push(node);
        if (out.length >= cap) break;
    }
    return out;
}
function normSelection(raw, country, levels) {
    const out = {};
    if (!isRecord(raw)) return out;
    for (const lvl of levels) {
        const node = normNode(raw[lvl], lvl);
        if (!node || (node.country && node.country !== country)) continue;
        node.level = lvl; out[lvl] = node;
    }
    return out;
}
function normPath(data, country) {
    const seen = new Set();
    return normOptions(data, 10).filter((node) => {
        if ((node.country && node.country !== country)
            || seen.has(node.level)) return false;
        seen.add(node.level); return true;
    });
}
// Query text must keep a trailing space while typing: trimming every
// keystroke glued multi-word searches into one token.
// Strip controls/bidi marks, collapse runs, trim only the start; the
// request layer trims before sending.
const normQuery = (v) => (typeof v === "string"
    ? v.replace(/[\u0000-\u001f\u007f-\u009f\u200e\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g, "")
        .replace(/\s+/g, " ").replace(/^ /, "").slice(0, 100)
    : "");

function labelFor(country, level) {
    if (level === "adm1") {
        if (country === "EG" || country === "KW" || country === "BH" || country === "OM") return tr("المحافظة");
        if (country === "AE") return tr("الإمارة");
        if (country === "QA") return tr("البلدية");
        return tr("المنطقة");
    }
    if (level === "adm2") return country === "EG" ? tr("المدينة / المركز") : tr("المدينة");
    if (level === "adm3") return country === "EG" ? tr("الحي / القسم") : tr("الحي");
    if (level === "city") return tr("القرية / المنطقة");
    return tr("الموقع");
}

function LevelRow({ country: rawCountry, level: rawLevel, value: rawValue,
    parent: rawParent, lang: rawLang, onPick, onClear, disabled: rawDisabled,
    disabledReason, autoOpen }) {
    const country = safeCountry(rawCountry);
    const level = safeLevel(rawLevel) || "adm1";
    const value = normNode(rawValue, level);
    const parent = normNode(rawParent);
    const parentId = parent ? parent.id : "";
    const lang = safeLang(rawLang);
    const disabled = rawDisabled === true;
    const [open, setOpen] = useState(false);
    const [options, setOptions] = useState([]);
    const [q, setQ] = useState("");
    const [loading, setLoading] = useState(false);
    const [fetchError, setFetchError] = useState(false);
    const [retryNonce, setRetryNonce] = useState(0);
    const wrapRef = useRef(null);
    const searchRef = useFocusOnMount(open);

    useEffect(() => {
        if (!open) return undefined;
        const onKey = (e) => { if (e.key === "Escape") setOpen(false); };
        document.addEventListener("keydown", onKey);
        return () => document.removeEventListener("keydown", onKey);
    }, [open]);

    useEffect(() => {
        const onDoc = (e) => {
            try {
                if (wrapRef.current && e && !wrapRef.current.contains(e.target)) {
                    setOpen(false);
                }
            } catch (_) { setOpen(false); }
        };
        document.addEventListener("mousedown", onDoc);
        return () => document.removeEventListener("mousedown", onDoc);
    }, []);

    useEffect(() => {
        setOpen(false); setQ(""); setOptions([]);
        setLoading(false); setFetchError(false);
    }, [country, level, parentId, lang]);

    // Cascade advance: picking a parent opens the next level's list
    // instead of leaving a closed dropdown to discover.
    useEffect(() => {
        if (autoOpen && !disabled && !value) setOpen(true);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [autoOpen, parentId]);

    // Server-side search-in-list: q is debounced and matched against
    // names+aliases on the backend, so long district/village lists stay
    // complete without shipping thousands of rows to the client.
    useEffect(() => {
        if (!open) return undefined;
        let cancelled = false;
        const timer = setTimeout(async () => {
            setLoading(true);
            setFetchError(false);
            const params = { lang, country, limit: 500, level };
            if (parentId) params.parent_id = parentId;
            if (q.trim()) params.q = q.trim();
            try {
                const res = await api.get("/locations/children", { params });
                let data = normOptions(res?.data, 500, level);
                // Widening: a parent may skip a level (EG governorates
                // without a markaz layer, cities whose children are
                // villages). Offer the next deeper level too; picking one
                // re-fills ancestors via /locations/path.
                const widerByLevel = { adm2: "adm2,adm3", adm3: "adm3,city" };
                if (data.length === 0 && parentId && widerByLevel[level]) {
                    const widened = await api.get("/locations/children", {
                        params: { ...params, level: widerByLevel[level] },
                    });
                    data = normOptions(widened?.data, 500, level);
                }
                if (!cancelled) setOptions(data);
            } catch (_) {
                if (!cancelled) { setOptions([]); setFetchError(true); }
            } finally {
                if (!cancelled) setLoading(false);
            }
        }, q ? 300 : 0);
        return () => { cancelled = true; clearTimeout(timer); };
    }, [open, q, lang, level, country, parentId, retryNonce]);

    const label = labelFor(country, level);
    return (
        <div ref={wrapRef} className="relative" data-testid={`location-picker-${level}`}>
            <label className="block text-xs font-arabic font-bold text-[var(--text-muted)] mb-1.5">{label}</label>
            <div className={`w-full flex items-center gap-1 bg-[var(--surface)] rounded-full border-2 ${open ? "border-[var(--primary)]" : "border-[var(--border)]"} ${disabled ? "opacity-50" : ""}`}>
                <button
                    type="button"
                    disabled={disabled}
                    aria-haspopup="listbox"
                    aria-expanded={open}
                    onClick={() => setOpen((o) => !o)}
                    data-testid={`location-picker-${level}-trigger`}
                    className="flex-1 min-h-[48px] flex items-center justify-between gap-2 px-3 py-2.5 text-sm text-[var(--text)] outline-none font-arabic-body min-w-0 disabled:cursor-not-allowed"
                >
                    <span className="flex items-center gap-2 min-w-0 flex-1 text-start">
                        <Icon name="pin" size={16} className="text-[var(--primary-text)] shrink-0" />
                        <span className={`truncate ${value ? "text-[var(--text)] font-bold" : "text-[var(--text-muted)]"}`}>
                            {value ? nodeLabel(value, lang) : disabled && disabledReason ? disabledReason : tr("اختر")}
                        </span>
                    </span>
                    <Icon name="chevronDown" size={16} className={`text-[var(--text-muted)] shrink-0 transition-transform ${open ? "rotate-180" : ""}`} />
                </button>
                {value && !disabled && (
                    <button
                        type="button"
                        aria-label={tr("مسح")}
                        data-testid={`location-picker-${level}-clear`}
                        onClick={() => {
                            if (typeof onClear === "function") onClear();
                            setQ(""); setOpen(false);
                        }}
                        className="min-w-[48px] min-h-[48px] flex items-center justify-center p-1.5 me-1 rounded-md text-[var(--text-muted)] hover:text-[var(--danger)] hover:bg-[var(--surface)]"
                    >
                        <Icon name="close" size={16} />
                    </button>
                )}
            </div>

            {open && (
                <div className="absolute top-full mt-1 left-0 right-0 bg-[var(--surface)] border border-[var(--border)] rounded-[20px] shadow-2xl z-50 max-h-[60vh] overflow-hidden flex flex-col">
                    <div className="px-3 py-2 border-b border-[var(--border)] flex items-center gap-2">
                        <Icon name="search" size={16} className="text-[var(--text-muted)] shrink-0" />
                        <input
                            ref={searchRef}
                            value={q}
                            maxLength={100}
                            onChange={(e) => setQ(normQuery(e?.target?.value))}
                            placeholder={tr("ابحث...")}
                            aria-label={tr("ابحث...")}
                            data-testid={`location-picker-${level}-search`}
                            className="flex-1 min-h-[48px] bg-transparent outline-none text-sm font-arabic-body text-[var(--text)] placeholder:text-[var(--text-muted)]"
                        />
                        {q && (
                            <button type="button" aria-label={tr("مسح")} onClick={() => setQ("")} className="min-w-[48px] min-h-[48px] flex items-center justify-center p-1 rounded hover:bg-[var(--surface-elevated)]">
                                <Icon name="close" size={16} className="text-[var(--text-muted)]" />
                            </button>
                        )}
                    </div>
                    <div className="overflow-y-auto flex-1">
                        {loading ? (
                            <div className="px-3 py-6 text-center text-xs text-[var(--text-muted)] font-arabic-body flex items-center justify-center gap-2">
                                <span className="inline-block w-3.5 h-3.5 border-2 border-[var(--primary)] border-t-transparent rounded-full animate-spin"></span>
                                {tr("جاري التحميل...")}
                            </div>
                        ) : fetchError ? (
                            <div className="px-3 py-4 text-center text-xs text-[var(--danger)] font-arabic-body">
                                <p>{tr("خطأ في الاتصال")}</p>
                                <button type="button" data-testid={`location-picker-${level}-retry`}
                                    className="mt-1 min-h-11 px-3 font-arabic font-bold text-[var(--primary-text)] hover:underline"
                                    onClick={() => setRetryNonce((n) => n + 1)}>
                                    {tr("إعادة المحاولة")}
                                </button>
                            </div>
                        ) : options.length === 0 ? (
                            <div className="px-3 py-6 text-center text-xs text-[var(--text-muted)] font-arabic-body">
                                {tr("لا توجد نتائج")}
                            </div>
                        ) : (
                            options.map((it) => (
                                <button
                                    key={it.id}
                                    type="button"
                                    onClick={() => {
                                        if (typeof onPick === "function") onPick(it);
                                        setOpen(false); setQ("");
                                    }}
                                    data-testid={`location-opt-${it.id}`}
                                    className={`w-full min-h-[48px] text-start px-3 py-2.5 hover:bg-[var(--primary)]/10 border-b border-[var(--border)]/50 last:border-b-0 flex items-center justify-between gap-2 ${value?.id === it.id ? "bg-[var(--primary)]/10" : ""}`}
                                >
                                    <span className="text-sm font-arabic-body text-[var(--text)] truncate">{nodeLabel(it, lang)}</span>
                                    {value?.id === it.id && <Icon name="check" size={16} className="text-[var(--primary-text)] shrink-0" />}
                                </button>
                            ))
                        )}
                    </div>
                </div>
            )}
        </div>
    );
}

export default function LocationPicker({ country: rawCountry = "SA", value,
    onChange, className: rawClassName = "", cityFirst: rawCityFirst = true }) {
    const { lang: rawLang } = useI18n() || {};
    const lang = safeLang(rawLang);
    const country = safeCountry(rawCountry);
    // One search box is the default everywhere (publish, search,
    // profile, buy requests): typing a city/district/village name
    // fills the whole path. The level cascade is correction-only,
    // behind its toggle — showing both at once duplicated the choice.
    const cityFirst = rawCityFirst !== false;
    const className = safeText(rawClassName, 200);
    const emit = (next) => {
        if (typeof onChange === "function") onChange(next);
    };
    const pickTokenRef = useRef(0);
    const pickBusyRef = useRef("");
    const [cityQ, setCityQ] = useState("");
    const [cityOptions, setCityOptions] = useState([]);
    const [cityLoading, setCityLoading] = useState(false);
    const [cityError, setCityError] = useState(false);
    const [cascadeOpen, setCascadeOpen] = useState(false);
    const [advanceLevel, setAdvanceLevel] = useState("");
    const [cityRetryNonce, setCityRetryNonce] = useState(0);
    let levels;
    try { levels = normLevels(levelsForCountry(country)); }
    catch (_) { levels = ["adm1", "adm2"]; }
    const selection = normSelection(value, country, levels);

    // A selection from another country is stale by definition — country
    // isolation means it can never be submitted/filtered here.
    const rawLeaf = isRecord(value)
        ? [value.city, value.adm3, value.adm2, value.adm1]
            .find((n) => isRecord(n) && safeText(n.country, 2)) : null;
    const leafCountry = rawLeaf ? safeText(rawLeaf.country, 2) : "";
    useEffect(() => {
        pickTokenRef.current += 1; pickBusyRef.current = "";
        setCityQ(""); setCityOptions([]); setCityLoading(false);
        setCascadeOpen(false);
    }, [country]);
    useEffect(() => {
        if (/^[A-Z]{2}$/.test(leafCountry) && leafCountry !== country) emit({});
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [country, leafCountry]);

    // City-first (UX closure): one search over city/district(/village)
    // across the whole country; picking fills ancestors from the
    // canonical path. The level cascade stays as correction UI.
    useEffect(() => {
        if (!cityFirst || cityQ.trim().length < 2) {
            setCityOptions([]); setCityLoading(false); setCityError(false);
            return undefined;
        }
        let cancelled = false;
        const timer = setTimeout(async () => {
            setCityLoading(true); setCityError(false);
            try {
                const { data } = await api.get("/locations/children", {
                    params: {
                        lang, country, limit: 30,
                        level: country === "EG" ? "adm2,adm3,city" : "adm2,adm3",
                        q: cityQ.trim(),
                    },
                });
                if (!cancelled) setCityOptions(normOptions(data, 30, "adm2"));
            } catch (_) {
                // Network failure is not "no results": say so, like the
                // cascade rows do, instead of silently emptying the list.
                if (!cancelled) { setCityOptions([]); setCityError(true); }
            } finally {
                if (!cancelled) setCityLoading(false);
            }
        }, 300);
        return () => { cancelled = true; clearTimeout(timer); };
    }, [cityFirst, cityQ, country, lang, cityRetryNonce]);

    const handlePick = async (rawLevel, rawItem) => {
        const item = normNode(rawItem, rawLevel);
        const level = safeLevel(item?.level) || safeLevel(rawLevel);
        const idx = levels.indexOf(level);
        if (!item || idx < 0) return;
        const busyKey = `${level}:${item.id}`;
        if (pickBusyRef.current === busyKey) return;
        pickBusyRef.current = busyKey;
        const token = ++pickTokenRef.current;
        const next = { ...selection };
        for (let j = idx; j < levels.length; j++) delete next[levels[j]];
        next[level] = item;
        emit(next);
        setAdvanceLevel(levels[idx + 1] || "");
        // Normalize through the canonical path: fills ancestors when the
        // picked node came from a widened level, and refreshes names in
        // the current language.
        try {
            const { data } = await api.get(
                `/locations/path/${encodeURIComponent(item.id)}`,
                { params: { country, lang } });
            const path = normPath(data, country);
            if (token === pickTokenRef.current && path.length) {
                const fromPath = normSelection(
                    selectionFromPath(path), country, levels);
                // Only adopt the canonical path when it still contains
                // the node the user picked; a path missing that level
                // would silently undo the pick.
                if (fromPath[level] && fromPath[level].id === item.id) {
                    emit(fromPath);
                }
            }
        } catch (_) { /* local selection already applied */ }
        finally {
            if (pickBusyRef.current === busyKey) pickBusyRef.current = "";
        }
    };

    const handleClear = (level) => {
        const idx = levels.indexOf(safeLevel(level));
        if (idx < 0) return;
        pickTokenRef.current += 1; pickBusyRef.current = "";
        const next = { ...selection };
        for (let j = idx; j < levels.length; j++) delete next[levels[j]];
        emit(next);
    };

    return (
        <div className={className} data-testid="location-picker-root">
            {cityFirst && (
                <div className="mb-3">
                    <label className="block text-xs font-arabic font-bold text-[var(--text-muted)] mb-1.5">
                        {tr("ابحث عن المدينة أو الحي")}
                    </label>
                    <div className="relative">
                        <Icon name="search" size={16} className="absolute start-3 top-1/2 -translate-y-1/2 text-[var(--text-muted)]" />
                        <input data-testid="location-city-search" value={cityQ}
                            maxLength={100}
                            onKeyDown={(e) => { if (e.key === "Escape") { setCityQ(""); setCityOptions([]); } }}
                            onChange={(e) => setCityQ(normQuery(e?.target?.value))}
                            placeholder={tr("اكتب اسم المدينة أو الحي…")}
                            aria-label={tr("ابحث عن المدينة أو الحي")}
                            className="w-full min-h-[48px] bg-[var(--surface)] rounded-full ps-10 pe-3 py-2.5 text-sm border border-[var(--border)] text-[var(--text)] outline-none focus:border-[var(--primary-strong)] font-arabic-body" />
                    </div>
                    {cityQ.trim().length === 1 && (
                        <p data-testid="location-city-hint" className="mt-1.5 text-xs text-[var(--text-muted)] font-arabic-body">
                            {tr("اكتب حرفين على الأقل للبحث")}
                        </p>
                    )}
                    {cityQ.trim().length >= 2 && (
                        <div data-testid="location-city-results" className="mt-1 rounded-[20px] border border-[var(--border)] bg-[var(--surface)] overflow-hidden max-h-56 overflow-y-auto">
                            {cityLoading ? (
                                <div className="px-3 py-3 text-xs text-[var(--text-muted)] font-arabic-body">{tr("جاري التحميل...")}</div>
                            ) : cityError ? (
                                <div className="px-3 py-3 text-xs text-[var(--danger)] font-arabic-body flex items-center justify-between gap-2">
                                    <span>{tr("خطأ في الاتصال")}</span>
                                    <button type="button" data-testid="location-city-retry"
                                        className="min-h-11 px-2 font-arabic font-bold text-[var(--primary-text)] hover:underline"
                                        onClick={() => setCityRetryNonce((n) => n + 1)}>
                                        {tr("إعادة المحاولة")}
                                    </button>
                                </div>
                            ) : cityOptions.length === 0 ? (
                                <div className="px-3 py-3 text-xs text-[var(--text-muted)] font-arabic-body">{tr("لا توجد نتائج")}</div>
                            ) : cityOptions.map((it) => (
                                <button key={it.id} type="button" data-testid={`location-city-opt-${it.id}`}
                                    onClick={() => { handlePick(it.level, it); setCityQ(""); setCityOptions([]); }}
                                    className="w-full min-h-[48px] text-start px-3 py-2.5 hover:bg-[var(--primary)]/10 border-b border-[var(--border)]/50 last:border-b-0 flex items-center justify-between gap-2">
                                    <span className="text-sm font-arabic-body text-[var(--text)] truncate">{nodeLabel(it, lang)}</span>
                                    <span className="text-xs text-[var(--text-muted)] font-arabic-body shrink-0">{labelFor(country, safeLevel(it.level) || "adm2")}</span>
                                </button>
                            ))}
                        </div>
                    )}
                    {selection.adm2 && (
                        <div data-testid="location-selected-summary"
                            className="mt-2 flex items-center gap-2 text-sm font-arabic-body text-[var(--text)]">
                            <Icon name="pin" size={16} className="text-[var(--primary-text)] shrink-0" />
                            <span className="truncate font-bold">
                                {[selection.adm1, selection.adm2, selection.adm3, selection.city]
                                    .filter(Boolean).map((n) => nodeLabel(n, lang)).join(" ← ")}
                            </span>
                            <button type="button" data-testid="location-selected-clear"
                                aria-label={tr("مسح")}
                                onClick={() => handleClear("adm1")}
                                className="min-w-[48px] min-h-[48px] flex items-center justify-center text-[var(--text-muted)] hover:text-[var(--danger)]">
                                <Icon name="close" size={16} />
                            </button>
                        </div>
                    )}
                    <button type="button" data-testid="location-cascade-toggle"
                        aria-expanded={cascadeOpen}
                        onClick={() => setCascadeOpen((v) => !v)}
                        className="mt-2 min-h-[48px] px-2 text-xs font-arabic font-bold text-[var(--primary-text)] hover:underline">
                        {tr("تصحيح يدوي حسب المنطقة والمدينة والحي")}
                    </button>
                </div>
            )}
            {(!cityFirst || cascadeOpen) && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                {levels.map((lvl, i) => {
                    const parent = i === 0 ? null : selection[levels[i - 1]];
                    // A deeper value can exist without its parent row filled
                    // (widened pick before path normalization) — keep the
                    // row usable in that case.
                    const disabled = i > 0 && !parent && !selection[lvl];
                    return (
                        <LevelRow
                            key={`${country}-${lvl}-${lang}`}
                            country={country}
                            level={lvl}
                            value={selection[lvl]}
                            parent={parent}
                            lang={lang}
                            disabled={disabled}
                            disabledReason={disabled
                                ? `${tr("اختر")} ${labelFor(country, levels[i - 1])} ${tr("أولاً")}` : ""}
                            autoOpen={advanceLevel === lvl}
                            onPick={(item) => handlePick(lvl, item)}
                            onClear={() => handleClear(lvl)}
                        />
                    );
                })}
            </div>
            )}
        </div>
    );
}
