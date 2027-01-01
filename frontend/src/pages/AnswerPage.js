import { useEffect, useState } from "react";
import { Link, useParams } from "react-router-dom";
import api from "@/lib/api";
import { PageSEO } from "@/components/SEO";
import { useI18n } from "@/contexts/I18nContext";
import { fillTemplate } from "@/lib/intentFacts";

/**
 * S4 local buy-answer page (cheapest/best X in a city) — human twin
 * of the bot/agent answer surface at the same URL
 * /answer/:kind/:slug/:categoryKey.
 *
 * Heading (market dialect), dated intro, fact capsule, gate verdict
 * and ranked top listings all come from GET /api/seo/answer — the
 * same query/capsule/gate/ranking the bot HTML uses, so there is no
 * cloaking gap. Fail-closed: while loading or on error the page is
 * noindex, and only an endpoint gate verdict of indexable makes it
 * indexable. The sibling answer («best» <-> «cheapest») is linked
 * only when its own endpoint gate clears, exactly like bot HTML.
 * Lazy-loaded from App.js: nothing here ships in the entry bundle.
 */
const enc = encodeURIComponent;

const BAD_CHARS = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u061c\u200b-\u200f\u202a-\u202e\u2060\u2066-\u2069\ufeff\u{e0000}-\u{e007f}]/gu;
const field = (o, k) => { try { return o == null ? undefined : o[k]; } catch (_) { return undefined; } };
const cleanText = (v, max) => {
    const s = typeof v === "string" ? v
        : typeof v === "number" && Number.isFinite(v) ? String(v) : "";
    return s.replace(BAD_CHARS, "").slice(0, max);
};
const safeId = (v) => {
    if (typeof v === "number") return Number.isSafeInteger(v) && v > 0 ? v : null;
    if (typeof v !== "string") return null;
    const s = v.trim();
    return /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(s)
        && s !== "__proto__" && s !== "constructor" && s !== "prototype" ? s : null;
};
const strictCount = (v, fallback = 0) => {
    const n = typeof v === "number" ? v
        : typeof v === "string" && /^\d{1,15}$/.test(v.trim()) ? Number(v.trim()) : NaN;
    return Number.isFinite(n) && n >= 0 ? Math.min(1000000000, Math.floor(n)) : fallback;
};
const safeCountry = (v) => (typeof v === "string" && /^[A-Za-z]{2}$/.test(v.trim())
    ? v.trim().toUpperCase() : "");
const strictMoney = (v) => {
    const n = typeof v === "number" ? v
        : typeof v === "string" && /^\d{1,15}(\.\d{1,2})?$/.test(v.trim())
            ? Number(v.trim()) : NaN;
    return Number.isFinite(n) && n >= 0 ? Math.min(1000000000000, n) : null;
};
const shallowClean = (row) => {
    let copy;
    try { copy = { ...row }; } catch (_) { return null; }
    for (const k of Object.keys(copy)) {
        const v = copy[k];
        if (typeof v === "string") copy[k] = cleanText(v, 5000);
        else if (Array.isArray(v)) { try { copy[k] = v.slice(0, 50); } catch (_) { copy[k] = []; } }
    }
    return copy;
};
const cleanRows = (items, cleanOne, max) => {
    if (!Array.isArray(items)) return [];
    const out = []; const seen = new Set();
    let list; try { list = items.slice(0, max * 2); } catch (_) { return []; }
    for (const item of list) {
        if (out.length >= max) break;
        let row = null;
        try { row = cleanOne(item); } catch (_) { row = null; }
        if (!row || seen.has(String(row.id))) continue;
        seen.add(String(row.id)); out.push(row);
    }
    return out;
};
const validDateText = (v) => {
    const s = cleanText(v, 64).trim();
    if (!s) return "";
    const d = new Date(s);
    return Number.isFinite(d.getTime()) ? s : "";
};

const safeSlug = (v) => {
    const s = cleanText(v, 100).trim().toLowerCase();
    return /^[\p{L}\p{N}][\p{L}\p{N}_-]{0,79}$/u.test(s)
        && s !== "__proto__" && s !== "constructor" ? s : "";
};
const safePath = (v, fallback) => {
    const s = cleanText(v, 300).trim();
    return /^\/(?![/\\])[^\s\\]*$/.test(s) ? s : fallback;
};
const cleanCategory = (r) => {
    if (!r || typeof r !== "object" || Array.isArray(r)) return null;
    const key = safeSlug(field(r, "key"));
    if (!key) return null;
    const copy = shallowClean(r);
    if (!copy) return null;
    return { ...copy, id: key, key,
        name: cleanText(field(r, "name"), 200),
        name_ar: cleanText(field(r, "name_ar"), 200),
        name_en: cleanText(field(r, "name_en"), 200) };
};
const cleanTopListing = (r) => {
    if (!r || typeof r !== "object" || Array.isArray(r)) return null;
    const slug = safeSlug(field(r, "slug"));
    const id = safeId(field(r, "id"));
    if (!slug && id == null) return null;
    const copy = shallowClean(r);
    if (!copy) return null;
    return { ...copy, id: slug || id, slug: slug || null,
        title: cleanText(field(r, "title"), 300),
        price: strictMoney(field(r, "price")),
        price_text_ar: cleanText(field(r, "price_text_ar"), 200),
        city: cleanText(field(r, "city"), 200) };
};
const cleanAnswer = (d, fallbackPath) => {
    if (!d || typeof d !== "object" || Array.isArray(d)) return null;
    const labels = field(d, "labels");
    const gate = field(d, "gate");
    let pmin = strictMoney(field(d, "price_min"));
    let pmax = strictMoney(field(d, "price_max"));
    if (pmin != null && pmax != null && pmin > pmax) { pmin = null; pmax = null; }
    return {
        count: strictCount(field(d, "count")),
        heading: cleanText(field(d, "heading"), 300),
        intro_ar: cleanText(field(d, "intro_ar"), 5000),
        capsule_text_ar: cleanText(field(d, "capsule_text_ar"), 5000),
        labels: { category: cleanText(field(labels, "category"), 200),
                  city: cleanText(field(labels, "city"), 200) },
        canonical_path: safePath(field(d, "canonical_path"), fallbackPath),
        gate: { indexable: field(gate, "indexable") === true },
        price_median: strictMoney(field(d, "price_median")),
        price_min: pmin, price_max: pmax,
        priced_count: strictCount(field(d, "priced_count")),
        sample_truncated: field(d, "sample_truncated") === true,
        currency: cleanText(field(d, "currency"), 12),
        updated_at: validDateText(field(d, "updated_at")),
        top_listings: cleanRows(field(d, "top_listings"), cleanTopListing, 50) };
};


export default function AnswerPage() {
    const { kind, slug, categoryKey } = useParams();
    const { tr, pickName, lang } = useI18n();
    const [data, setData] = useState(null);
    const [sibling, setSibling] = useState(null);
    const [categories, setCategories] = useState([]);
    const [state, setState] = useState("loading"); // loading|ready|empty|error|notfound
    const [reloadTick, setReloadTick] = useState(0);

    const kindRaw = cleanText(kind, 32).trim().toLowerCase();
    const safeKind = kindRaw === "cheapest" || kindRaw === "best" ? kindRaw : "";
    const cityId = safeSlug(slug);
    const category = safeSlug(categoryKey);
    const validRoute = Boolean(safeKind && cityId && category);
    const otherKind = safeKind === "cheapest" ? "best" : "cheapest";
    const safeLang = typeof lang === "string" && /^[a-z]{2}(-[A-Za-z]{2})?$/.test(lang)
        ? lang : "ar";
    const fallbackPath = validRoute
        ? `/answer/${enc(safeKind)}/${enc(cityId)}/${enc(category)}` : "/";

    useEffect(() => {
        let cancelled = false;
        api.get("/meta/categories", { params: { lang: safeLang, view: "summary" } })
            .then((res) => {
                if (!cancelled) {
                    setCategories(cleanRows(Array.isArray(field(res, "data")) ? field(res, "data") : field(field(res, "data"), "items"), cleanCategory, 200));
                }
            })
            .catch(() => {});
        return () => { cancelled = true; };
    }, [safeLang]);

    useEffect(() => {
        let cancelled = false;
        setData(null);
        setSibling(null);
        if (!validRoute) { setState("notfound"); return () => { cancelled = true; }; }
        setState("loading");
        api.get("/seo/answer", {
            params: { kind: safeKind, city_id: cityId, category },
        }).then((res) => {
            if (cancelled) return;
            const payload = cleanAnswer(field(res, "data"), fallbackPath);
            setData(payload);
            setState(payload && payload.count > 0 ? "ready" : "empty");
        }).catch((err) => {
            if (cancelled) return;
            setState(field(field(err, "response"), "status") === 404
                ? "notfound" : "error");
        });
        // Sibling gate check for the cross-link (bot parity).
        api.get("/seo/answer", {
            params: { kind: otherKind, city_id: cityId, category },
        }).then((res) => {
            if (cancelled) return;
            const payload = cleanAnswer(field(res, "data"),
                `/answer/${enc(otherKind)}/${enc(cityId)}/${enc(category)}`);
            if (payload && payload.gate.indexable) setSibling(payload);
        }).catch(() => {});
        return () => { cancelled = true; };
    }, [validRoute, safeKind, otherKind, cityId, category, fallbackPath, reloadTick]);

    const categoryEntry = categories.find((c) => c.key === category);
    let pickedName = "";
    if (categoryEntry) {
        try { pickedName = cleanText(pickName(categoryEntry), 200); } catch (_) { pickedName = ""; }
    }
    const categoryName = pickedName || data?.labels?.category || category;
    const cityName = data?.labels?.city || cityId;
    const safeFill = (tpl, vars) => {
        try { return cleanText(fillTemplate(cleanText(tpl, 500), vars), 1000); }
        catch (_) { return cleanText(tpl, 500); }
    };
    const headingTemplate = safeKind === "cheapest"
        ? tr("أرخص {name} في {city}")
        : tr("أفضل {name} في {city}");
    const localHeading = safeFill(headingTemplate,
        { name: categoryName, city: cityName });
    const heading = (safeLang === "ar" && data?.heading)
        ? data.heading : localHeading;
    const canonicalPath = safePath(data?.canonical_path, fallbackPath);
    const indexable = Boolean(
        state === "ready" && data?.gate?.indexable);
    const fmt = (n) => strictCount(n).toLocaleString(
        safeLang === "ar" ? "ar-EG" : "en-US");
    const updatedLabel = data?.updated_at
        ? new Intl.DateTimeFormat(safeLang === "ar" ? "ar-EG" : "en-GB", {
            year: "numeric", month: "long", day: "numeric",
        }).format(new Date(data.updated_at))
        : "";
    const description = (safeLang === "ar" && (data?.intro_ar || data?.capsule_text_ar))
        || safeFill(
            tr("أحدث إعلانات {name} مع الصور والأسعار الحالية وروابط الإعلانات ذات الصلة."),
            { name: heading });
    const linkCls = "inline-flex items-center rounded-full bg-[var(--surface)] border border-[var(--border)] px-3 py-1.5 text-xs sm:text-sm font-arabic font-bold text-[var(--text)] hover:border-[var(--primary)] hover:text-[var(--primary-text)] transition-colors";

    return (
        <>
            <PageSEO
                title={heading}
                description={description}
                path={canonicalPath}
                lang={safeLang}
                noindex={!indexable}
                alternates={indexable
                    ? [{ lang: "ar", path: canonicalPath },
                       { lang: "x-default", path: canonicalPath }]
                    : [{ lang: "x-default", path: canonicalPath }]}
            />
            <main className="max-w-5xl mx-auto px-3 sm:px-6 py-4 sm:py-6"
                data-testid={`answer-${safeKind}`}>
                <nav aria-label={tr("مسار التنقل")}
                    className="flex flex-wrap items-center gap-1.5 text-xs sm:text-sm font-arabic-body text-[var(--text-muted)] mb-3">
                    <Link to="/" className="hover:text-[var(--primary-text)]">
                        {tr("الرئيسية")}
                    </Link>
                    <span aria-hidden="true">/</span>
                    <Link to={`/city/${enc(cityId)}/${enc(category)}`}
                        className="hover:text-[var(--primary-text)]">
                        {safeFill(tr("إعلانات {city}"), { city: cityName })}
                    </Link>
                    <span aria-hidden="true">/</span>
                    <span className="text-[var(--text)] font-bold">{heading}</span>
                </nav>

                <h1 className="font-arabic font-black text-xl sm:text-3xl text-[var(--text)]">
                    {heading}
                </h1>

                {state === "loading" && (
                    <div aria-hidden="true" className="mt-3 h-[52px]" />
                )}

                {state === "ready" && data && (
                    <>
                        {safeLang === "ar" && data.intro_ar && (
                            <p className="mt-3 font-arabic-body text-sm sm:text-base text-[var(--text)]"
                                data-testid="answer-intro">
                                {data.intro_ar}
                            </p>
                        )}
                        <section aria-label={tr("حقائق السوق الحالية")}
                            data-testid="answer-capsule"
                            className="mt-3 bg-[var(--surface)] border border-[var(--border)] rounded-2xl p-3 sm:p-4 flex flex-wrap gap-x-6 gap-y-2 font-arabic-body text-sm text-[var(--text)]">
                            <span>
                                <strong className="font-arabic font-black">
                                    {fmt(data.count)}
                                </strong>{" "}{tr("إعلان حالي")}
                            </span>
                            {data.price_median != null && (
                                <span>
                                    {tr("السعر الوسيط")}:{" "}
                                    <strong className="font-arabic font-black">
                                        {fmt(data.price_median)}
                                    </strong>
                                    {data.currency ? ` ${data.currency}` : ""}
                                </span>
                            )}
                            {data.price_min != null && data.price_max != null
                                && data.price_min !== data.price_max && (
                                <span>
                                    {tr("نطاق الأسعار")}: {fmt(data.price_min)}
                                    {" – "}{fmt(data.price_max)}
                                    {data.currency ? ` ${data.currency}` : ""}
                                </span>
                            )}
                            {data.price_median != null && data.sample_truncated && (
                                <span className="text-[var(--text-muted)]">
                                    {safeFill(
                                        tr("الأسعار من أحدث {count} إعلان"),
                                        { count: fmt(data.priced_count) })}
                                </span>
                            )}
                            {updatedLabel && (
                                <span className="text-[var(--text-muted)]">
                                    {tr("آخر تحديث")}:{" "}
                                    <time dateTime={data.updated_at}>
                                        {updatedLabel}
                                    </time>
                                </span>
                            )}
                            {safeLang === "ar" && data.capsule_text_ar && (
                                <p className="w-full text-[var(--text-muted)]">
                                    {data.capsule_text_ar}
                                </p>
                            )}
                        </section>

                        <h2 className="mt-6 font-arabic font-black text-base sm:text-lg text-[var(--text)]">
                            {safeKind === "cheapest"
                                ? tr("الأقل سعرًا") : tr("الأكثر مشاهدة")}
                        </h2>
                        <ol className="mt-3 divide-y divide-[var(--border)] bg-[var(--surface)] border border-[var(--border)] rounded-2xl">
                            {(data.top_listings || []).map((item) => (
                                <li key={item.id || item.slug}
                                    className="flex items-center justify-between gap-3 px-4 py-3">
                                    <Link
                                        to={`/listing/${enc(String(item.slug || item.id))}`}
                                        className="font-arabic font-bold text-sm sm:text-base text-[var(--text)] hover:text-[var(--primary-text)]">
                                        {item.title}
                                    </Link>
                                    <span className="shrink-0 font-arabic-body text-sm text-[var(--text-muted)]">
                                        {safeLang === "ar" || item.price == null
                                            ? item.price_text_ar
                                            : `${fmt(item.price)} ${data.currency || ""}`}
                                        {item.city ? ` · ${item.city}` : ""}
                                    </span>
                                </li>
                            ))}
                        </ol>
                    </>
                )}

                {(state === "empty" || state === "notfound") && (
                    <div data-testid="answer-empty"
                        className="mt-4 bg-[var(--surface)] rounded-2xl p-10 text-center border border-[var(--border)]">
                        <p className="text-[var(--text-muted)] font-arabic-body mb-4">
                            {safeFill(
                                tr("لا توجد إعلانات مطابقة لـ{heading} حالياً."),
                                { heading })}
                        </p>
                        <Link to="/post"
                            className="bg-[var(--primary)] text-[var(--primary-fg)] px-5 py-2.5 rounded-full font-arabic font-bold text-sm">
                            {tr("انشر إعلانك مجاناً")}
                        </Link>
                    </div>
                )}

                {state === "error" && (
                    <div data-testid="answer-error"
                        className="mt-4 bg-[var(--surface)] rounded-2xl p-10 text-center border border-[var(--danger)]/30">
                        <p className="text-[var(--danger)] font-arabic-body mb-4">
                            {tr("تعذر تحميل البيانات")}
                        </p>
                        <button type="button" data-testid="answer-retry"
                            onClick={() => setReloadTick((t) => t + 1)}
                            className="bg-[var(--primary)] text-[var(--primary-fg)] px-5 py-2.5 rounded-full font-arabic font-bold text-sm">
                            {tr("إعادة المحاولة")}
                        </button>
                    </div>
                )}

                <nav aria-label={tr("تصفح أيضًا")} className="mt-6">
                    <h2 className="font-arabic font-black text-base sm:text-lg text-[var(--text)] mb-2">
                        {tr("تصفح أيضًا")}
                    </h2>
                    <div className="flex flex-wrap gap-2">
                        <Link to={`/city/${enc(cityId)}/${enc(category)}`}
                            className={linkCls}>
                            {safeFill(tr("إعلانات {city}"),
                                { city: cityName })}
                        </Link>
                        {sibling && (
                            <Link to={sibling.canonical_path} className={linkCls}>
                                {safeLang === "ar" && sibling.heading
                                    ? sibling.heading
                                    : safeFill(
                                        otherKind === "cheapest"
                                            ? tr("أرخص {name} في {city}")
                                            : tr("أفضل {name} في {city}"),
                                        { name: categoryName, city: cityName })}
                            </Link>
                        )}
                        <Link to={`/city/${enc(cityId)}`} className={linkCls}>
                            {cityName}
                        </Link>
                    </div>
                </nav>
            </main>
        </>
    );
}
