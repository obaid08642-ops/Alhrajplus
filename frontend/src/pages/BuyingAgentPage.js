import { useState } from "react";
import { Link } from "react-router-dom";
import api from "@/lib/api";
import { toast } from "sonner";
import { useI18n } from "@/contexts/I18nContext";
import { useCountry } from "@/contexts/CountryContext";

/**
 * S32c buying agent (U-084/U-085): explicit AI disclosure, free text
 * -> editable structured filters -> real search -> rule comparison ->
 * seller-message DRAFT (never auto-sent). Deterministic Arabic rules
 * on the server; no LLM key needed and the page says so.
 */
const isRecord = (v) => !!v && typeof v === "object" && !Array.isArray(v);
const clean = (v, max = 300) => (typeof v === "string"
    ? v.replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2060\ufeff]/g, "").slice(0, max)
    : "");
const numOrNull = (v) => {
    const n = Number(v);
    return v !== "" && v !== null && v !== undefined && Number.isFinite(n) && n >= 0
        ? Math.round(n) : null;
};
const listOf = (v, max) => (Array.isArray(v) ? v.slice(0, max).filter(isRecord) : []);

export default function BuyingAgentPage() {
    const { tr, lang } = useI18n();
    const { country } = useCountry();
    const [text, setText] = useState("");
    const [parsed, setParsed] = useState(null);
    const [filters, setFilters] = useState(null);
    const [results, setResults] = useState([]);
    const [selected, setSelected] = useState([]);
    const [comparison, setComparison] = useState([]);
    const [sectorPanel, setSectorPanel] = useState(null);
    const [draft, setDraft] = useState("");
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState("");
    // P3: remember which action failed so retry repeats exactly it,
    // and whether a search ran so zero results show an empty state
    // instead of silently showing nothing.
    const [failedAction, setFailedAction] = useState("");
    const [searched, setSearched] = useState(false);

    const disclosure = isRecord(parsed?.disclosure) ? parsed.disclosure : null;
    const disclosureText = disclosure
        ? clean(lang === "ar" ? disclosure.disclosure_ar : disclosure.disclosure_en, 600)
        : tr("وكيل شراء آلي بقواعد عربية حتمية دون مفتاح ذكاء اصطناعي: ليس بائعًا ولا يرسل رسائل نيابة عنك.");
    const warnings = listOf(parsed?.warnings, 5);
    const matched = listOf(parsed?.matched, 20);

    const parse = async () => {
        if (busy || !text.trim()) return;
        setBusy(true); setError(""); setFailedAction("");
        try {
            const { data } = await api.post("/ai/buying-agent/parse",
                { text: text.trim(), country_code: country || undefined });
            if (!isRecord(data) || !isRecord(data.filters)) throw new Error("bad");
            setParsed(data);
            setFilters({ ...data.filters });
            setResults([]); setSelected([]); setComparison([]); setDraft(""); setSearched(false);
            const sector = clean(data.sector, 32);
            if (["cars", "jobs", "realestate"].includes(sector)) {
                const panel = await api.get(`/ai/buying-agent/sectors/${sector}`,
                    { params: { country_code: country || undefined } })
                    .then((r) => r.data).catch(() => null);
                setSectorPanel(isRecord(panel) ? panel : null);
            } else setSectorPanel(null);
        } catch (_) { setFailedAction("parse");
            setError(tr("تعذر تحميل النتائج. تحقق من الاتصال وحاول مرة أخرى."));
        } finally { setBusy(false); }
    };

    const search = async () => {
        if (busy || !filters) return;
        setBusy(true); setError(""); setFailedAction("");
        try {
            const edited = {
                ...filters,
                min_price: numOrNull(filters.min_price),
                max_price: numOrNull(filters.max_price),
                year_min: numOrNull(filters.year_min),
                kilometers_max: numOrNull(filters.kilometers_max),
                rooms_min: numOrNull(filters.rooms_min),
            };
            const { data } = await api.post("/ai/buying-agent/parse",
                { text: text.trim() || "filters", filters: edited, country_code: country || undefined });
            const params = isRecord(data?.search_params) ? { ...data.search_params, limit: 24 } : { limit: 24 };
            const res = await api.get("/listings", { params });
            const items = listOf(res.data?.items, 24);
            setResults(items);
            setSelected([]); setComparison([]);
            setSearched(true);
        } catch (_) { setFailedAction("search");
            setError(tr("تعذر تحميل النتائج. تحقق من الاتصال وحاول مرة أخرى."));
        } finally { setBusy(false); }
    };

    const toggleSelect = (id) => {
        setSelected((prev) => (prev.includes(id)
            ? prev.filter((x) => x !== id)
            : prev.length >= 4 ? prev : [...prev, id]));
    };

    const compare = async () => {
        if (busy || selected.length < 2) return;
        setBusy(true); setError(""); setFailedAction("");
        try {
            const { data } = await api.post("/ai/buying-agent/compare", {
                listing_ids: selected, filters: filters || {},
                country_code: country || undefined,
            });
            setComparison(listOf(data?.items, 4));
        } catch (_) { setFailedAction("compare");
            setError(tr("تعذر تحميل النتائج. تحقق من الاتصال وحاول مرة أخرى."));
        } finally { setBusy(false); }
    };

    const makeDraft = async (item) => {
        if (busy) return;
        setBusy(true); setError(""); setFailedAction("");
        try {
            const { data } = await api.post("/ai/buying-agent/draft-message", {
                listing_title: clean(item.title, 160),
                sector: clean(parsed?.sector, 32) || undefined,
                filters: filters || {}, country_code: country || undefined,
            });
            setDraft(clean(data?.draft_ar, 2000));
        } catch (_) { setFailedAction("draft");
            setError(tr("تعذر تحميل النتائج. تحقق من الاتصال وحاول مرة أخرى."));
        } finally { setBusy(false); }
    };

    const setF = (key, value) => setFilters((f) => ({ ...(f || {}), [key]: value }));
    const inputCls = "w-full min-h-12 rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-sm text-[var(--text)]";
    const labelCls = "block text-xs font-arabic font-bold text-[var(--text-muted)] mb-1";

    return (
        <main className="max-w-3xl mx-auto px-3 sm:px-6 py-5 pb-24" data-testid="buying-agent-page">
            <h1 className="text-xl sm:text-2xl font-arabic font-bold text-[var(--text)]">
                {tr("وكيل الشراء")}
            </h1>
            <p role="note" className="mt-2 rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-3 text-sm font-arabic-body text-[var(--text-muted)]"
                data-testid="buying-agent-disclosure">
                {disclosureText}
            </p>
            <label className={`${labelCls} mt-4`} htmlFor="ba-text">
                {tr("صف ما تبحث عنه بكلماتك")}
            </label>
            <textarea id="ba-text" value={text} maxLength={500} rows={3}
                onChange={(e) => setText(e.target.value)} className={inputCls}
                placeholder={tr("مثال: سيارة موديل 2020 فأحدث تحت 60 ألف في الرياض")} />
            <button type="button" onClick={parse} disabled={busy || !text.trim()}
                className="mt-3 rounded-xl bg-[var(--primary)] text-[var(--primary-fg)] px-5 py-2.5 text-sm font-arabic font-bold disabled:opacity-50">
                {busy ? tr("جاري التحميل…") : tr("حوّل الوصف إلى فلاتر")}
            </button>
            {error && (
                <div role="alert" data-testid="buying-agent-error" className="mt-3 flex flex-wrap items-center gap-3">
                    <p className="text-sm text-[var(--warning)]">{error}</p>
                    {failedAction !== "draft" && <button type="button" disabled={busy} data-testid="buying-agent-retry"
                        onClick={() => ({ parse, search, compare })[failedAction]?.()}
                        className="rounded-xl border border-[var(--border)] px-3 py-1.5 text-xs font-arabic font-bold text-[var(--text)] disabled:opacity-50">
                        {tr("إعادة المحاولة")}
                    </button>}
                </div>
            )}
            {warnings.map((w, i) => (
                <p key={i} role="note" className="mt-2 text-sm font-arabic-body text-[var(--warning)]">
                    {clean(lang === "ar" ? w.label_ar : w.label_en, 400)}
                </p>
            ))}
            {matched.length > 0 && (
                <p className="mt-2 text-xs font-arabic-body text-[var(--text-muted)]">
                    {matched.map((m) => clean(m.label_ar, 80)).filter(Boolean).join(" · ")}
                </p>
            )}

            {filters && (
                <section className="mt-5 rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4"
                    data-testid="buying-agent-filters">
                    <h2 className="font-arabic font-bold text-[var(--text)] mb-3">
                        {tr("فلاتر قابلة للتعديل")}
                    </h2>
                    <div className="grid grid-cols-2 gap-3">
                        <div className="col-span-2">
                            <label className={labelCls} htmlFor="ba-q">{tr("بحث")}</label>
                            <input id="ba-q" className={inputCls} value={clean(filters.q, 200)}
                                onChange={(e) => setF("q", e.target.value)} />
                        </div>
                        <div>
                            <label className={labelCls} htmlFor="ba-cat">{tr("الفئة")}</label>
                            <select id="ba-cat" className={inputCls}
                                value={clean(filters.category, 64)}
                                onChange={(e) => setF("category", e.target.value || null)}>
                                <option value="">{tr("الكل")}</option>
                                <option value="cars">{tr("سيارات")}</option>
                                <option value="phones">{tr("جوالات")}</option>
                                <option value="realestate">{tr("عقارات")}</option>
                                <option value="jobs">{tr("وظائف")}</option>
                                <option value="furniture">{tr("أثاث")}</option>
                                <option value="electronics">{tr("إلكترونيات")}</option>
                            </select>
                        </div>
                        <div>
                            <label className={labelCls} htmlFor="ba-sort">{tr("الترتيب")}</label>
                            <select id="ba-sort" className={inputCls}
                                value={clean(filters.sort, 32) || "newest"}
                                onChange={(e) => setF("sort", e.target.value)}>
                                <option value="newest">{tr("الأحدث")}</option>
                                <option value="price_asc">{tr("الأرخص")}</option>
                                <option value="price_desc">{tr("الأغلى")}</option>
                            </select>
                        </div>
                        <div>
                            <label className={labelCls} htmlFor="ba-min">{tr("أقل سعر")}</label>
                            <input id="ba-min" type="number" inputMode="numeric" min="0" className={inputCls}
                                value={filters.min_price ?? ""}
                                onChange={(e) => setF("min_price", e.target.value)} />
                        </div>
                        <div>
                            <label className={labelCls} htmlFor="ba-max">{tr("أعلى سعر")}</label>
                            <input id="ba-max" type="number" inputMode="numeric" min="0" className={inputCls}
                                value={filters.max_price ?? ""}
                                onChange={(e) => setF("max_price", e.target.value)} />
                        </div>
                        <div>
                            <label className={labelCls} htmlFor="ba-year">{tr("سنة الصنع من")}</label>
                            <input id="ba-year" type="number" inputMode="numeric" className={inputCls}
                                value={filters.year_min ?? ""}
                                onChange={(e) => setF("year_min", e.target.value)} />
                        </div>
                        <div>
                            <label className={labelCls} htmlFor="ba-km">{tr("الممشى حتى (كم)")}</label>
                            <input id="ba-km" type="number" inputMode="numeric" min="0" className={inputCls}
                                value={filters.kilometers_max ?? ""}
                                onChange={(e) => setF("kilometers_max", e.target.value)} />
                        </div>
                        <div>
                            <label className={labelCls} htmlFor="ba-rooms">{tr("عدد الغرف من")}</label>
                            <input id="ba-rooms" type="number" inputMode="numeric" min="1" className={inputCls}
                                value={filters.rooms_min ?? ""}
                                onChange={(e) => setF("rooms_min", e.target.value)} />
                        </div>
                        <label className="flex items-center gap-2 text-sm font-arabic text-[var(--text)]">
                            <input type="checkbox" checked={filters.verified_only === true}
                                onChange={(e) => setF("verified_only", e.target.checked)} />
                            {tr("بائع موثق فقط")}
                        </label>
                        <label className="flex items-center gap-2 text-sm font-arabic text-[var(--text)]">
                            <input type="checkbox" checked={filters.photo_only === true}
                                onChange={(e) => setF("photo_only", e.target.checked)} />
                            {tr("بصور فقط")}
                        </label>
                    </div>
                    <button type="button" onClick={search} disabled={busy}
                        className="mt-4 rounded-xl bg-[var(--primary)] text-[var(--primary-fg)] px-5 py-2.5 text-sm font-arabic font-bold disabled:opacity-50">
                        {tr("ابحث بهذه الفلاتر")}
                    </button>
                </section>
            )}

            {sectorPanel && (
                <section className="mt-5 rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4"
                    data-testid="buying-agent-sector">
                    <p className="text-sm font-arabic-body text-[var(--text-muted)]">
                        {clean(lang === "ar" ? sectorPanel.note_ar : sectorPanel.note_en, 500)}
                    </p>
                    {listOf(sectorPanel.checklist, 12).map((item) => (
                        <p key={clean(item.key, 64)} className="mt-1 text-sm font-arabic-body text-[var(--text)]">
                            {clean(lang === "ar" ? item.label_ar : item.label_en, 200)}
                        </p>
                    ))}
                    {listOf(sectorPanel.screening_templates, 12).map((item) => (
                        <p key={clean(item.id, 64)} className="mt-1 text-sm font-arabic-body text-[var(--text)]">
                            {clean(lang === "ar" ? item.question_ar : item.question_en, 300)}
                        </p>
                    ))}
                </section>
            )}

            {searched && !busy && results.length === 0 && (
                <div className="mt-5 rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-6 text-center space-y-3" data-testid="buying-agent-empty">
                    <p className="text-sm font-arabic-body text-[var(--text-muted)]">{tr("لا نتائج — جرّب كلمة أخرى")}</p>
                    <Link to="/search" data-testid="buying-agent-empty-cta"
                        className="inline-block rounded-xl bg-[var(--primary)] text-[var(--primary-fg)] px-4 py-2 text-sm font-arabic font-bold">
                        {tr("استكشف الإعلانات")}
                    </Link>
                </div>
            )}

            {results.length > 0 && (
                <section className="mt-5" data-testid="buying-agent-results">
                    <h2 className="font-arabic font-bold text-[var(--text)]">{tr("نتائج البحث")}</h2>
                    {results.map((item) => {
                        const id = clean(item.id, 128);
                        if (!id) return null;
                        return (
                            <div key={id} className="mt-2 flex items-center gap-3 rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-3">
                                <input type="checkbox" aria-label={tr("قارن")}
                                    checked={selected.includes(id)}
                                    onChange={() => toggleSelect(id)} />
                                <div className="flex-1 min-w-0">
                                    <Link to={`/listing/${encodeURIComponent(id)}`}
                                        className="font-arabic font-bold text-[var(--primary-text)] hover:underline">
                                        {clean(item.title, 160)}
                                    </Link>
                                    <p className="text-xs text-[var(--text-muted)]">
                                        {typeof item.price === "number" && Number.isFinite(item.price)
                                            ? `${item.price.toLocaleString()} ${clean(item.currency_code || item.currency, 8)}`
                                            : "—"}
                                        {clean(item.city, 80) ? ` · ${clean(item.city, 80)}` : ""}
                                    </p>
                                </div>
                                <button type="button" onClick={() => makeDraft(item)} disabled={busy}
                                    className="rounded-xl border border-[var(--border)] px-3 py-2 text-xs font-arabic font-bold text-[var(--text)] disabled:opacity-50">
                                    {tr("مسودة رسالة للبائع")}
                                </button>
                            </div>
                        );
                    })}
                    <button type="button" onClick={compare}
                        disabled={busy || selected.length < 2}
                        className="mt-3 rounded-xl bg-[var(--primary)] text-[var(--primary-fg)] px-5 py-2.5 text-sm font-arabic font-bold disabled:opacity-50">
                        {tr("مقارنة إعلانات")}
                    </button>
                </section>
            )}

            {comparison.length > 0 && (
                <section className="mt-5 overflow-x-auto rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4"
                    data-testid="buying-agent-compare">
                    {comparison.map((item) => (
                        <p key={clean(item.id, 128)} className="mt-1 text-sm font-arabic-body text-[var(--text)]">
                            {clean(item.title, 160)}
                            {" · "}
                            {typeof item.price === "number" ? item.price.toLocaleString() : "—"}
                            {" · "}
                            {tr("نقاط القواعد")}: {Number.isFinite(item.rule_score) ? item.rule_score : 0}
                            {isRecord(item.declared_history)
                                ? ` · ${clean(item.declared_history.label_ar, 160)}` : ""}
                        </p>
                    ))}
                </section>
            )}

            {draft && (
                <section className="mt-5" data-testid="buying-agent-draft">
                    <label className={labelCls} htmlFor="ba-draft">
                        {tr("مسودة رسالة — لن تُرسل تلقائيًا")}
                    </label>
                    <textarea id="ba-draft" rows={6} value={draft} maxLength={2000}
                        onChange={(e) => setDraft(e.target.value)} className={inputCls} />
                    <button type="button"
                        onClick={() => { if (navigator.clipboard?.writeText) navigator.clipboard.writeText(draft).catch(() => toast.error(tr("تعذر النسخ؛ انسخ النص يدوياً."))); else toast.error(tr("تعذر النسخ؛ انسخ النص يدوياً.")); }}
                        className="mt-2 rounded-xl border border-[var(--border)] px-4 py-2 text-sm font-arabic font-bold text-[var(--text)]">
                        {tr("نسخ")}
                    </button>
                </section>
            )}
        </main>
    );
}
