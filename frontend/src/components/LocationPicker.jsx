// LocationPicker (Web) — Phase 2 (2C-web) cascading picker by stable ID,
// backed by /api/locations/children. One row per level
// (region/governorate/emirate → city → district → EG village), each with
// debounced server-side search-in-list (q param, alias-aware). Selection value is { adm1, adm2, adm3, city } of API nodes;
// callers derive region_id/city_id/district_id/location_id via
// @/lib/locationSelection. Labels follow the UI language (name_ar/name_en).
import { useEffect, useRef, useState } from "react";
import { ChevronDown, X, Search as SearchIcon, MapPin, Check } from "lucide-react";
import api from "@/lib/api";
import { useI18n, tr } from "@/contexts/I18nContext";
import {
    levelsForCountry, nodeLabel, selectionFromPath,
} from "@/lib/locationSelection";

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

function LevelRow({ country, level, value, parent, lang, onPick, onClear, disabled }) {
    const [open, setOpen] = useState(false);
    const [options, setOptions] = useState([]);
    const [q, setQ] = useState("");
    const [loading, setLoading] = useState(false);
    const [fetchError, setFetchError] = useState(false);
    const wrapRef = useRef(null);

    useEffect(() => {
        const onDoc = (e) => { if (wrapRef.current && !wrapRef.current.contains(e.target)) setOpen(false); };
        document.addEventListener("mousedown", onDoc);
        return () => document.removeEventListener("mousedown", onDoc);
    }, []);

    // Server-side search-in-list: q is debounced and matched against
    // names+aliases on the backend, so long district/village lists stay
    // complete without shipping thousands of rows to the client.
    useEffect(() => {
        if (!open) return undefined;
        let cancelled = false;
        const timer = setTimeout(async () => {
            setLoading(true);
            setFetchError(false);
            const params = {
                lang: lang || "ar", country, limit: 500, level,
            };
            if (parent?.id) params.parent_id = parent.id;
            if (q.trim()) params.q = q.trim();
            try {
                let { data } = await api.get("/locations/children", { params });
                data = Array.isArray(data) ? data : [];
                // Widening: a parent may skip a level (EG governorates
                // without a markaz layer, cities whose children are
                // villages). Offer the next deeper level too; picking one
                // re-fills ancestors via /locations/path.
                const widerByLevel = { adm2: "adm2,adm3", adm3: "adm3,city" };
                if (data.length === 0 && parent?.id && widerByLevel[level]) {
                    const widened = await api.get("/locations/children", {
                        params: { ...params, level: widerByLevel[level] },
                    });
                    data = Array.isArray(widened.data) ? widened.data : [];
                }
                if (!cancelled) setOptions(data);
            } catch (_) {
                if (!cancelled) { setOptions([]); setFetchError(true); }
            } finally {
                if (!cancelled) setLoading(false);
            }
        }, q ? 300 : 0);
        return () => { cancelled = true; clearTimeout(timer); };
    }, [open, q, lang, level, country, parent?.id]);

    const label = labelFor(country, level);
    return (
        <div ref={wrapRef} className="relative" data-testid={`location-picker-${level}`}>
            <label className="block text-[11px] font-arabic font-bold text-[var(--text-muted)] mb-1.5">{label}</label>
            <div className={`w-full flex items-center gap-1 bg-[var(--surface-elevated)] rounded-xl border ${open ? "border-[var(--primary)]" : "border-[var(--border)]"} ${disabled ? "opacity-50" : ""}`}>
                <button
                    type="button"
                    disabled={disabled}
                    onClick={() => setOpen((o) => !o)}
                    data-testid={`location-picker-${level}-trigger`}
                    className="flex-1 flex items-center justify-between gap-2 px-3 py-2.5 text-sm text-[var(--text)] outline-none font-arabic-body min-w-0 disabled:cursor-not-allowed"
                >
                    <span className="flex items-center gap-2 min-w-0 flex-1 text-start">
                        <MapPin className="w-4 h-4 text-[var(--primary)] shrink-0" />
                        <span className={`truncate ${value ? "text-[var(--text)] font-bold" : "text-[var(--text-muted)]"}`}>
                            {value ? nodeLabel(value, lang) : tr("اختر")}
                        </span>
                    </span>
                    <ChevronDown className={`w-4 h-4 text-[var(--text-muted)] shrink-0 transition-transform ${open ? "rotate-180" : ""}`} />
                </button>
                {value && !disabled && (
                    <button
                        type="button"
                        aria-label={tr("مسح")}
                        data-testid={`location-picker-${level}-clear`}
                        onClick={() => { onClear(); setQ(""); setOpen(false); }}
                        className="p-1.5 me-1 rounded-md text-[var(--text-muted)] hover:text-[var(--danger)] hover:bg-[var(--surface)]"
                    >
                        <X className="w-3.5 h-3.5" />
                    </button>
                )}
            </div>

            {open && (
                <div className="absolute top-full mt-1 left-0 right-0 bg-[var(--surface)] border border-[var(--border)] rounded-xl shadow-2xl z-50 max-h-[60vh] overflow-hidden flex flex-col">
                    <div className="px-3 py-2 border-b border-[var(--border)] flex items-center gap-2">
                        <SearchIcon className="w-4 h-4 text-[var(--text-muted)] shrink-0" />
                        <input
                            autoFocus
                            value={q}
                            onChange={(e) => setQ(e.target.value)}
                            placeholder={tr("ابحث...")}
                            data-testid={`location-picker-${level}-search`}
                            className="flex-1 bg-transparent outline-none text-sm font-arabic-body text-[var(--text)] placeholder:text-[var(--text-muted)]"
                        />
                        {q && (
                            <button type="button" onClick={() => setQ("")} className="p-1 rounded hover:bg-[var(--surface-elevated)]">
                                <X className="w-3.5 h-3.5 text-[var(--text-muted)]" />
                            </button>
                        )}
                    </div>
                    <div className="overflow-y-auto flex-1">
                        {loading ? (
                            <div className="px-3 py-6 text-center text-[11px] text-[var(--text-muted)] font-arabic-body flex items-center justify-center gap-2">
                                <span className="inline-block w-3 h-3 border-2 border-[var(--primary)] border-t-transparent rounded-full animate-spin"></span>
                                {tr("جاري التحميل...")}
                            </div>
                        ) : fetchError ? (
                            <div className="px-3 py-4 text-center text-[11px] text-red-500 font-arabic-body">
                                {tr("خطأ في الاتصال")}
                            </div>
                        ) : options.length === 0 ? (
                            <div className="px-3 py-6 text-center text-[11px] text-[var(--text-muted)] font-arabic-body">
                                {tr("لا توجد نتائج")}
                            </div>
                        ) : (
                            options.map((it) => (
                                <button
                                    key={it.id}
                                    type="button"
                                    onClick={() => { onPick(it); setOpen(false); setQ(""); }}
                                    data-testid={`location-opt-${it.id}`}
                                    className={`w-full text-start px-3 py-2.5 hover:bg-[var(--primary)]/10 border-b border-[var(--border)]/50 last:border-b-0 flex items-center justify-between gap-2 ${value?.id === it.id ? "bg-[var(--primary)]/10" : ""}`}
                                >
                                    <span className="text-sm font-arabic-body text-[var(--text)] truncate">{nodeLabel(it, lang)}</span>
                                    {value?.id === it.id && <Check className="w-4 h-4 text-[var(--primary)] shrink-0" />}
                                </button>
                            ))
                        )}
                    </div>
                </div>
            )}
        </div>
    );
}

export default function LocationPicker({ country = "SA", value, onChange, className = "", cityFirst = false }) {
    const { lang } = useI18n();
    const pickTokenRef = useRef(0);
    const [cityQ, setCityQ] = useState("");
    const [cityOptions, setCityOptions] = useState([]);
    const [cityLoading, setCityLoading] = useState(false);
    const [cascadeOpen, setCascadeOpen] = useState(false);
    const levels = levelsForCountry(country);

    // A selection from another country is stale by definition — country
    // isolation means it can never be submitted/filtered here.
    const leafCountry = value?.city?.country || value?.adm3?.country
        || value?.adm2?.country || value?.adm1?.country;
    useEffect(() => {
        if (leafCountry && leafCountry !== country) onChange?.({});
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [country, leafCountry]);

    // City-first (UX closure): one search over city/district(/village)
    // across the whole country; picking fills ancestors from the
    // canonical path. The level cascade stays as correction UI.
    useEffect(() => {
        if (!cityFirst || cityQ.trim().length < 2) {
            setCityOptions([]);
            return undefined;
        }
        let cancelled = false;
        const timer = setTimeout(async () => {
            setCityLoading(true);
            try {
                const { data } = await api.get("/locations/children", {
                    params: {
                        lang: lang || "ar", country, limit: 30,
                        level: country === "EG" ? "adm2,adm3,city" : "adm2,adm3",
                        q: cityQ.trim(),
                    },
                });
                if (!cancelled) setCityOptions(Array.isArray(data) ? data : []);
            } catch (_) {
                if (!cancelled) setCityOptions([]);
            } finally {
                if (!cancelled) setCityLoading(false);
            }
        }, 300);
        return () => { cancelled = true; clearTimeout(timer); };
    }, [cityFirst, cityQ, country, lang]);

    const handlePick = async (level, item) => {
        const token = ++pickTokenRef.current;
        const idx = levels.indexOf(level);
        const next = { ...(value || {}) };
        for (let j = idx; j < levels.length; j++) delete next[levels[j]];
        next[item.level || level] = item;
        onChange?.(next);
        // Normalize through the canonical path: fills ancestors when the
        // picked node came from a widened level, and refreshes names in
        // the current language.
        try {
            const { data } = await api.get(`/locations/path/${encodeURIComponent(item.id)}`, {
                params: { country, lang: lang || "ar" },
            });
            if (token === pickTokenRef.current && Array.isArray(data) && data.length) {
                onChange?.(selectionFromPath(data));
            }
        } catch (_) { /* local selection already applied */ }
    };

    const handleClear = (level) => {
        pickTokenRef.current += 1;
        const idx = levels.indexOf(level);
        const next = { ...(value || {}) };
        for (let j = idx; j < levels.length; j++) delete next[levels[j]];
        onChange?.(next);
    };

    return (
        <div className={className} data-testid="location-picker-root">
            {cityFirst && (
                <div className="mb-3">
                    <label className="block text-[11px] font-arabic font-bold text-[var(--text-muted)] mb-1.5">
                        {tr("ابحث عن المدينة أو الحي")}
                    </label>
                    <div className="relative">
                        <SearchIcon className="absolute start-3 top-1/2 -translate-y-1/2 w-4 h-4 text-[var(--text-muted)]" />
                        <input data-testid="location-city-search" value={cityQ}
                            onChange={(e) => setCityQ(e.target.value)}
                            placeholder={tr("اكتب اسم المدينة أو الحي…")}
                            aria-label={tr("ابحث عن المدينة أو الحي")}
                            className="w-full bg-[var(--surface-elevated)] rounded-xl ps-10 pe-3 py-2.5 text-sm border border-[var(--border)] text-[var(--text)] outline-none focus:border-[var(--primary)] font-arabic-body" />
                    </div>
                    {cityQ.trim().length >= 2 && (
                        <div data-testid="location-city-results" className="mt-1 rounded-xl border border-[var(--border)] bg-[var(--surface)] overflow-hidden max-h-56 overflow-y-auto">
                            {cityLoading ? (
                                <div className="px-3 py-3 text-[11px] text-[var(--text-muted)] font-arabic-body">{tr("جاري التحميل...")}</div>
                            ) : cityOptions.length === 0 ? (
                                <div className="px-3 py-3 text-[11px] text-[var(--text-muted)] font-arabic-body">{tr("لا توجد نتائج")}</div>
                            ) : cityOptions.map((it) => (
                                <button key={it.id} type="button" data-testid={`location-city-opt-${it.id}`}
                                    onClick={() => { handlePick(it.level || "adm2", it); setCityQ(""); setCityOptions([]); }}
                                    className="w-full text-start px-3 py-2.5 hover:bg-[var(--primary)]/10 border-b border-[var(--border)]/50 last:border-b-0 flex items-center justify-between gap-2">
                                    <span className="text-sm font-arabic-body text-[var(--text)] truncate">{nodeLabel(it, lang)}</span>
                                    <span className="text-[10px] text-[var(--text-muted)] font-arabic-body shrink-0">{labelFor(country, it.level || "adm2")}</span>
                                </button>
                            ))}
                        </div>
                    )}
                    <button type="button" data-testid="location-cascade-toggle"
                        aria-expanded={cascadeOpen || !value?.adm2}
                        onClick={() => setCascadeOpen((v) => !v)}
                        className="mt-2 text-[11px] font-arabic font-bold text-[var(--primary)] hover:underline">
                        {tr("تصحيح يدوي حسب المنطقة والمدينة والحي")}
                    </button>
                </div>
            )}
            {(!cityFirst || cascadeOpen || !value?.adm2) && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                {levels.map((lvl, i) => {
                    const parent = i === 0 ? null : value?.[levels[i - 1]];
                    // A deeper value can exist without its parent row filled
                    // (widened pick before path normalization) — keep the
                    // row usable in that case.
                    const disabled = i > 0 && !parent && !value?.[lvl];
                    return (
                        <LevelRow
                            key={`${country}-${lvl}-${lang}`}
                            country={country}
                            level={lvl}
                            value={value?.[lvl]}
                            parent={parent}
                            lang={lang}
                            disabled={disabled}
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
