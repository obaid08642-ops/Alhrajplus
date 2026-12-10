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

export default function AnswerPage() {
    const { kind, slug, categoryKey } = useParams();
    const { tr, pickName, lang } = useI18n();
    const [data, setData] = useState(null);
    const [sibling, setSibling] = useState(null);
    const [categories, setCategories] = useState([]);
    const [state, setState] = useState("loading"); // loading|ready|empty|error|notfound
    const [reloadTick, setReloadTick] = useState(0);

    const safeKind = String(kind || "").toLowerCase();
    const cityId = String(slug || "").toLowerCase();
    const category = String(categoryKey || "").toLowerCase();
    const otherKind = safeKind === "cheapest" ? "best" : "cheapest";

    useEffect(() => {
        let cancelled = false;
        api.get("/meta/categories", { params: { lang } })
            .then(({ data: rows }) => {
                if (!cancelled) setCategories(Array.isArray(rows) ? rows : []);
            })
            .catch(() => {});
        return () => { cancelled = true; };
    }, [lang]);

    useEffect(() => {
        let cancelled = false;
        setState("loading");
        setData(null);
        setSibling(null);
        api.get("/seo/answer", {
            params: { kind: safeKind, city_id: cityId, category },
        }).then(({ data: payload }) => {
            if (cancelled) return;
            setData(payload);
            setState(payload && payload.count > 0 ? "ready" : "empty");
        }).catch((err) => {
            if (cancelled) return;
            setState(err?.response?.status === 404 ? "notfound" : "error");
        });
        // Sibling gate check for the cross-link (bot parity).
        api.get("/seo/answer", {
            params: { kind: otherKind, city_id: cityId, category },
        }).then(({ data: payload }) => {
            if (!cancelled && payload?.gate?.indexable) setSibling(payload);
        }).catch(() => {});
        return () => { cancelled = true; };
    }, [safeKind, otherKind, cityId, category, reloadTick]);

    const categoryEntry = categories.find((c) => c.key === category);
    const categoryName = categoryEntry
        ? pickName(categoryEntry)
        : (data?.labels?.category || category);
    const cityName = data?.labels?.city || cityId;
    const headingTemplate = safeKind === "cheapest"
        ? tr("أرخص {name} في {city}")
        : tr("أفضل {name} في {city}");
    const localHeading = fillTemplate(headingTemplate,
        { name: categoryName, city: cityName });
    const heading = (lang === "ar" && data?.heading)
        ? data.heading : localHeading;
    const canonicalPath = data?.canonical_path
        || `/answer/${enc(safeKind)}/${enc(cityId)}/${enc(category)}`;
    const indexable = Boolean(
        state === "ready" && data?.gate?.indexable);
    const fmt = (n) => Number(n).toLocaleString(
        lang === "ar" ? "ar-EG" : "en-US");
    const updatedLabel = data?.updated_at
        ? new Intl.DateTimeFormat(lang === "ar" ? "ar-EG" : "en-GB", {
            year: "numeric", month: "long", day: "numeric",
        }).format(new Date(data.updated_at))
        : "";
    const description = (lang === "ar" && (data?.intro_ar || data?.capsule_text_ar))
        || fillTemplate(
            tr("أحدث إعلانات {name} مع الصور والأسعار الحالية وروابط الإعلانات ذات الصلة."),
            { name: heading });
    const linkCls = "inline-flex items-center rounded-full bg-[var(--surface)] border border-[var(--border)] px-3 py-1.5 text-xs sm:text-sm font-arabic font-bold text-[var(--text)] hover:border-[var(--primary)] hover:text-[var(--primary)] transition-colors";

    return (
        <>
            <PageSEO
                title={heading}
                description={description}
                path={canonicalPath}
                lang={lang}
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
                    <Link to="/" className="hover:text-[var(--primary)]">
                        {tr("الرئيسية")}
                    </Link>
                    <span aria-hidden="true">/</span>
                    <Link to={`/city/${enc(cityId)}/${enc(category)}`}
                        className="hover:text-[var(--primary)]">
                        {fillTemplate(tr("إعلانات {city}"), { city: cityName })}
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
                        {lang === "ar" && data.intro_ar && (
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
                                    {fillTemplate(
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
                            {lang === "ar" && data.capsule_text_ar && (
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
                                        to={`/listing/${enc(item.slug || item.id)}`}
                                        className="font-arabic font-bold text-sm sm:text-base text-[var(--text)] hover:text-[var(--primary)]">
                                        {item.title}
                                    </Link>
                                    <span className="shrink-0 font-arabic-body text-sm text-[var(--text-muted)]">
                                        {lang === "ar" || item.price == null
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
                            {fillTemplate(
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
                        className="mt-4 bg-[var(--surface)] rounded-2xl p-10 text-center border border-red-500/30">
                        <p className="text-red-700 font-arabic-body mb-4">
                            {tr("تعذر تحميل البيانات")}
                        </p>
                        <button data-testid="answer-retry"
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
                            {fillTemplate(tr("إعلانات {city}"),
                                { city: cityName })}
                        </Link>
                        {sibling && (
                            <Link to={sibling.canonical_path} className={linkCls}>
                                {lang === "ar" && sibling.heading
                                    ? sibling.heading
                                    : fillTemplate(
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
