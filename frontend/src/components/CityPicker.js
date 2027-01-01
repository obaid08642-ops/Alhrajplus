// CityPicker (Web) — single-city searchable dropdown backed by the
// DB locations table (GET /api/locations/children, level=adm2), for
// surfaces that store/filter by one city only (entities, free
// section). The full LocationPicker cascade stays for posting/search
// where region/district also matter. Free-typed city names were the
// defect: they never matched the canonical name_ar the backend
// filters on, so a typo silently produced zero results / an entity
// in a city that does not exist. Value is the canonical city name
// (name_ar) the existing APIs already accept; onChange also receives
// the picked node for callers that need its id.
import { useEffect, useRef, useState } from "react";
import { Icon } from "@/components/ui";
import api from "@/lib/api";
import { useI18n, tr } from "@/contexts/I18nContext";

const safeText = (v, max) => (typeof v === "string"
    ? v.replace(/[\u0000-\u001f\u007f]/g, "").slice(0, max) : "");
// No silent Saudi fallback: an unresolved/invalid country must not
// load Saudi cities into another market's form.
const safeCountry = (v) => (/^[A-Z]{2}$/.test(safeText(v, 2)) ? v : "");

function cleanNodes(data) {
    const rows = Array.isArray(data) ? data
        : data && Array.isArray(data.items) ? data.items : [];
    const out = [], seen = new Set();
    for (const raw of rows.slice(0, 50)) {
        if (!raw || typeof raw !== "object") continue;
        const id = safeText(raw.id, 128);
        const nameAr = safeText(raw.name_ar, 100).trim();
        const name = safeText(raw.name_short_ar, 100).trim() || nameAr;
        if (!id || !nameAr || seen.has(id)) continue;
        seen.add(id);
        out.push({ id, name_ar: nameAr, name });
    }
    return out;
}

export default function CityPicker({ country, value, onChange,
    testId = "city-picker", label, className = "" }) {
    const { lang } = useI18n() || {};
    const cc = safeCountry(country);
    const selected = safeText(value, 100);
    const [query, setQuery] = useState("");
    const [open, setOpen] = useState(false);
    const [options, setOptions] = useState([]);
    const [state, setState] = useState("idle"); // idle|loading|error|ready
    const [retryNonce, setRetryNonce] = useState(0);
    const [activeIdx, setActiveIdx] = useState(-1);
    const rootRef = useRef(null);

    // Country switch: a city from another country is stale by
    // definition (country isolation) — clear it, never submit it.
    const prevCc = useRef(cc);
    useEffect(() => {
        if (prevCc.current !== cc) {
            prevCc.current = cc;
            setQuery(""); setOptions([]); setOpen(false);
            if (selected && typeof onChange === "function") onChange("", null);
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [cc]);

    useEffect(() => {
        if (!open) return undefined;
        const onDoc = (e) => {
            if (rootRef.current && !rootRef.current.contains(e.target)) {
                setOpen(false); setQuery("");
            }
        };
        document.addEventListener("mousedown", onDoc);
        return () => document.removeEventListener("mousedown", onDoc);
    }, [open]);

    useEffect(() => {
        if (!open || !cc) return undefined;
        let cancelled = false;
        const timer = setTimeout(async () => {
            setState("loading");
            try {
                const { data } = await api.get("/locations/children", {
                    params: {
                        lang: /^[a-z]{2}$/.test(lang || "") ? lang : "ar",
                        country: cc, limit: 30, level: "adm2",
                        ...(query.trim() ? { q: query.trim() } : {}),
                    },
                });
                if (!cancelled) { setOptions(cleanNodes(data)); setState("ready"); }
            } catch (_) {
                if (!cancelled) { setOptions([]); setState("error"); }
            }
        }, query.trim() ? 300 : 0);
        return () => { cancelled = true; clearTimeout(timer); };
    }, [open, query, cc, lang, retryNonce]);

    const pick = (node) => {
        if (typeof onChange === "function") onChange(node.name_ar, node);
        setOpen(false); setQuery("");
    };
    const clear = () => {
        if (typeof onChange === "function") onChange("", null);
        setQuery("");
    };

    return (
        <div ref={rootRef} className={`relative ${className}`} data-testid={testId}>
            <div className="flex items-center min-h-12 rounded-2xl border border-[var(--border)] bg-[var(--surface)] focus-within:border-[var(--primary)]">
                <input
                    data-testid={`${testId}-input`}
                    value={open ? query : selected}
                    maxLength={100}
                    autoComplete="off"
                    role="combobox"
                    aria-expanded={open}
                    aria-controls={`${testId}-list`}
                    aria-activedescendant={open && activeIdx >= 0 && options[activeIdx]
                        ? `${testId}-opt-${options[activeIdx].id}` : undefined}
                    disabled={!cc}
                    aria-label={label || tr("المدينة")}
                    placeholder={selected || tr("اختر المدينة")}
                    onFocus={() => setOpen(true)}
                    onBlur={(e) => {
                        // Tabbing away must close the dropdown instead
                        // of leaving it covering the form.
                        if (!rootRef.current?.contains(e.relatedTarget)) {
                            setOpen(false); setQuery(""); setActiveIdx(-1);
                        }
                    }}
                    onKeyDown={(e) => {
                        if (e.key === "Escape") { setOpen(false); setQuery(""); setActiveIdx(-1); }
                        else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
                            e.preventDefault(); setOpen(true);
                            setActiveIdx((i) => {
                                if (!options.length) return -1;
                                const d = e.key === "ArrowDown" ? 1 : -1;
                                return ((i + d) % options.length + options.length) % options.length;
                            });
                        } else if (e.key === "Enter" && open && activeIdx >= 0 && options[activeIdx]) {
                            e.preventDefault(); pick(options[activeIdx]); setActiveIdx(-1);
                        }
                    }}
                    onChange={(e) => { setQuery(safeText(e.target.value, 100)); setOpen(true); setActiveIdx(-1); }}
                    className="flex-1 min-w-0 bg-transparent outline-none px-3 py-3 text-sm text-[var(--text)] font-arabic-body" />
                {selected && !open ? (
                    <button type="button" data-testid={`${testId}-clear`}
                        aria-label={tr("مسح")} onClick={clear}
                        className="min-w-11 min-h-11 inline-flex items-center justify-center text-[var(--text-muted)] shrink-0 hover:text-[var(--text)]">
                        <Icon name="close" size={18} color="muted" />
                    </button>
                ) : (
                    <span className="mx-3 shrink-0 inline-flex"><Icon name="chevronDown" size={18} color="muted" /></span>
                )}
            </div>
            {open && (
                <div id={`${testId}-list`} role="listbox"
                    data-testid={`${testId}-options`}
                    className="absolute z-40 mt-1 w-full min-w-56 rounded-2xl border border-[var(--border)] bg-[var(--surface)] shadow-lg overflow-hidden max-h-64 overflow-y-auto">
                    {state === "loading" ? (
                        <p className="px-3 py-3 text-sm text-[var(--text-muted)] font-arabic-body">{tr("جاري التحميل...")}</p>
                    ) : state === "error" ? (
                        <div className="px-3 py-2 flex items-center justify-between gap-2">
                            <span className="text-sm text-[var(--danger)] font-arabic-body">{tr("خطأ في الاتصال")}</span>
                            <button type="button" data-testid={`${testId}-retry`}
                                className="min-h-11 px-2 font-arabic font-bold text-sm text-[var(--primary-text)] hover:underline"
                                onClick={() => setRetryNonce((n) => n + 1)}>
                                {tr("إعادة المحاولة")}
                            </button>
                        </div>
                    ) : options.length === 0 ? (
                        <p className="px-3 py-3 text-sm text-[var(--text-muted)] font-arabic-body">{tr("لا توجد نتائج")}</p>
                    ) : (<>
                        {options.map((node, idx) => (
                        <button key={node.id} type="button" role="option" tabIndex={-1}
                            id={`${testId}-opt-${node.id}`}
                            aria-selected={node.name_ar === selected}
                            data-testid={`${testId}-opt-${node.id}`}
                            className={`w-full min-h-12 text-start px-3 py-2.5 hover:bg-[var(--primary)]/10 border-b border-[var(--border)]/50 last:border-b-0 text-sm font-arabic-body text-[var(--text)] ${idx === activeIdx ? "bg-[var(--primary)]/10" : ""}`}
                            onMouseEnter={() => setActiveIdx(idx)}
                            onClick={() => pick(node)}>
                            {node.name}
                        </button>
                        ))}
                        {!query.trim() && options.length >= 30 && (
                            <p className="px-3 py-2 text-xs text-[var(--text-muted)] font-arabic-body">
                                {tr("اكتب اسم المدينة للبحث في كل المدن")}
                            </p>
                        )}
                    </>)}
                </div>
            )}
        </div>
    );
}
