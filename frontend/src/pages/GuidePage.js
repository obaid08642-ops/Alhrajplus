import { useEffect, useState } from "react";
import { Link, useParams } from "react-router-dom";
import api from "@/lib/api";
import { PageSEO } from "@/components/SEO";
import { useI18n } from "@/contexts/I18nContext";
import { useCountry } from "@/contexts/CountryContext";

/**
 * S5 buying guides — human twin of the bot/agent guide documents
 * at /guides and /guides/:slug. Content (Arabic-first, dated,
 * brand-published) comes from GET /api/seo/guides and
 * GET /api/seo/guide, the same payload the bot HTML renders, so
 * there is no cloaking gap. Only the Arabic edition is published,
 * so hreflang advertises ar + x-default only (no doorway
 * alternates for unpublished languages). Fail-closed: loading,
 * error and not-found states are noindex. Lazy-loaded from App.js.
 */
export default function GuidePage() {
    const { slug } = useParams();
    const { tr, lang } = useI18n();
    const { country: activeCountry } = useCountry();
    const [priceGuides, setPriceGuides] = useState(null);
    const [data, setData] = useState(null);
    const [state, setState] = useState("loading");
    const [reloadTick, setReloadTick] = useState(0);
    const guideSlug = String(slug || "").toLowerCase();

    useEffect(() => {
        let cancelled = false;
        setState("loading");
        setData(null);
        const request = guideSlug
            ? api.get("/seo/guide", { params: { slug: guideSlug } })
            : api.get("/seo/guides");
        request.then(({ data: payload }) => {
            if (cancelled) return;
            setData(payload);
            setState("ready");
        }).catch((err) => {
            if (cancelled) return;
            setState(err?.response?.status === 404
                ? "notfound" : "error");
        });
        return () => { cancelled = true; };
    }, [guideSlug, reloadTick]);

    // Batch 4 fresh content: live car/area price guides for the
    // active market. The API only returns reports clearing the
    // publication gate, so an empty hub is an honest empty state,
    // never a placeholder estimate.
    useEffect(() => {
        if (guideSlug) return undefined;
        let cancelled = false;
        api.get("/seo/price-guides", {
            params: { country_code: activeCountry || undefined },
        }).then(({ data: payload }) => {
            if (!cancelled) setPriceGuides(payload);
        }).catch(() => { if (!cancelled) setPriceGuides(null); });
        return () => { cancelled = true; };
    }, [guideSlug, activeCountry]);

    const isIndex = !guideSlug;
    const heading = isIndex
        ? tr("أدلة الشراء الآمن")
        : (data?.title_ar || tr("أدلة الشراء"));
    const canonicalPath = data?.path
        || (isIndex ? "/guides" : `/guides/${guideSlug}`);
    const description = isIndex
        ? tr("أدلة عربية عملية للشراء والاستئجار والتوظيف بأمان.")
        : (data?.description_ar || "");
    const indexable = state === "ready";
    const linkCls = "inline-flex items-center rounded-full bg-[var(--surface)] border border-[var(--border)] px-3 py-1.5 text-xs sm:text-sm font-arabic font-bold text-[var(--text)] hover:border-[var(--primary)] hover:text-[var(--primary)] transition-colors";

    return (
        <>
            <PageSEO
                title={heading}
                description={description}
                path={canonicalPath}
                lang="ar"
                noindex={!indexable}
                alternates={indexable
                    ? [{ lang: "ar", path: canonicalPath },
                       { lang: "x-default", path: canonicalPath }]
                    : []}
            />
            <main className="max-w-4xl mx-auto px-3 sm:px-6 py-4 sm:py-6"
                data-testid={isIndex ? "guides-index" : "guide-page"}>
                <nav aria-label={tr("مسار التنقل")}
                    className="flex flex-wrap items-center gap-1.5 text-xs sm:text-sm font-arabic-body text-[var(--text-muted)] mb-3">
                    <Link to="/" className="hover:text-[var(--primary)]">
                        {tr("الرئيسية")}
                    </Link>
                    <span aria-hidden="true">/</span>
                    {isIndex ? (
                        <span className="text-[var(--text)] font-bold">
                            {heading}
                        </span>
                    ) : (
                        <>
                            <Link to="/guides"
                                className="hover:text-[var(--primary)]">
                                {tr("أدلة الشراء")}
                            </Link>
                            <span aria-hidden="true">/</span>
                            <span className="text-[var(--text)] font-bold">
                                {heading}
                            </span>
                        </>
                    )}
                </nav>

                <h1 className="font-arabic font-black text-xl sm:text-3xl text-[var(--text)]">
                    {heading}
                </h1>

                {state === "loading" && (
                    <div aria-hidden="true" className="mt-3 h-[52px]" />
                )}

                {state === "ready" && isIndex && data && (
                    <ul className="mt-4 space-y-3" dir="rtl" lang="ar">
                        {(data.guides || []).map((guide) => (
                            <li key={guide.slug}
                                className="bg-[var(--surface)] border border-[var(--border)] rounded-2xl p-4">
                                <Link to={guide.path}
                                    className="font-arabic font-black text-base sm:text-lg text-[var(--text)] hover:text-[var(--primary)]">
                                    {guide.title_ar}
                                </Link>
                                <p className="mt-1 font-arabic-body text-sm text-[var(--text-muted)]">
                                    {guide.description_ar}
                                </p>
                                <p className="mt-2 font-arabic-body text-xs text-[var(--text-muted)]">
                                    {tr("آخر تحديث")}:{" "}
                                    <time dateTime={guide.updated}>
                                        {guide.updated}
                                    </time>
                                </p>
                            </li>
                        ))}
                    </ul>
                )}

                {isIndex && priceGuides && (
                    <section data-testid="price-guides-hub" className="mt-8">
                        <h2 className="font-arabic font-black text-lg sm:text-2xl text-[var(--text)]">
                            {tr("أدلة أسعار حية من إعلانات المنصة")}
                        </h2>
                        <p className="mt-1 font-arabic-body text-xs sm:text-sm text-[var(--text-muted)]">
                            {tr("تقارير أسعار محسوبة من إعلانات مسعّرة حديثة في دولتك، تُنشر فقط عند توفر {min} إعلانًا مسعّرًا على الأقل من {sellers} بائعين مختلفين خلال آخر {days} يومًا.")
                                .replace("{min}", String(priceGuides.gate?.min_priced ?? ""))
                                .replace("{sellers}", String(priceGuides.gate?.min_sellers ?? ""))
                                .replace("{days}", String(priceGuides.gate?.window_days ?? ""))}
                            {priceGuides.as_of
                                ? ` ${tr("حتى")} ${priceGuides.as_of}` : ""}
                        </p>
                        {[
                            ["car_price_guides", "أدلة أسعار السيارات"], // i18n-data: t() key
                            ["area_guides", "أدلة أسعار المناطق والمدن"], // i18n-data: t() key
                            ["model_price_guides", "أدلة أسعار موديلات أخرى"], // i18n-data: t() key
                        ].map(([key, heading]) => (
                            (priceGuides[key] || []).length > 0 && (
                                <div key={key} className="mt-5">
                                    <h3 className="font-arabic font-black text-base text-[var(--text)] mb-2">
                                        {tr(heading)}
                                    </h3>
                                    <ul className="space-y-2" dir="rtl" lang="ar">
                                        {priceGuides[key].map((guide) => (
                                            <li key={guide.path}
                                                className="bg-[var(--surface)] border border-[var(--border)] rounded-2xl p-3">
                                                <Link to={guide.path}
                                                    className="font-arabic font-bold text-sm sm:text-base text-[var(--text)] hover:text-[var(--primary)]">
                                                    {guide.title_ar}
                                                </Link>
                                                <p className="mt-0.5 font-arabic-body text-xs text-[var(--text-muted)]">
                                                    {tr("بناءً على {n} إعلانًا مسعّرًا")
                                                        .replace("{n}", String(guide.priced_listings ?? ""))}
                                                </p>
                                            </li>
                                        ))}
                                    </ul>
                                </div>
                            )
                        ))}
                        {!(priceGuides.car_price_guides || []).length
                            && !(priceGuides.area_guides || []).length
                            && !(priceGuides.model_price_guides || []).length && (
                            <p data-testid="price-guides-empty"
                                className="mt-4 font-arabic-body text-sm text-[var(--text-muted)]">
                                {tr("لا تقارير أسعار مستوفية حد النشر في دولتك بعد — تظهر هنا تلقائيًا عندما تتوفر إعلانات مسعّرة كافية.")}
                            </p>
                        )}
                    </section>
                )}

                {state === "ready" && !isIndex && data && (
                    <article dir="rtl" lang="ar" data-testid="guide-body">
                        <p className="mt-2 font-arabic-body text-xs sm:text-sm text-[var(--text-muted)]">
                            {tr("آخر تحديث")}:{" "}
                            <time dateTime={data.updated}>
                                {data.updated}
                            </time>
                            {" · الحراج بلس" /* i18n-data: brand byline, Arabic edition */}
                        </p>
                        <p className="mt-3 font-arabic-body text-sm sm:text-base text-[var(--text)]">
                            {data.description_ar}
                        </p>
                        {(data.sections || []).map((section) => (
                            <section key={section.heading}
                                className="mt-6">
                                <h2 className="font-arabic font-black text-base sm:text-xl text-[var(--text)] mb-2">
                                    {section.heading}
                                </h2>
                                {(section.paragraphs || []).map(
                                    (paragraph, i) => (
                                        <p key={i}
                                            className="font-arabic-body text-sm sm:text-base text-[var(--text)] mb-3">
                                            {paragraph}
                                        </p>
                                    ))}
                                {(section.bullets || []).length > 0 && (
                                    <ul className="list-disc ps-5 space-y-1.5 font-arabic-body text-sm sm:text-base text-[var(--text)]">
                                        {section.bullets.map(
                                            (bullet, i) => (
                                                <li key={i}>{bullet}</li>
                                            ))}
                                    </ul>
                                )}
                            </section>
                        ))}
                        {(data.steps || []).length > 0 && (
                            <section className="mt-6">
                                <h2 className="font-arabic font-black text-base sm:text-xl text-[var(--text)] mb-2">
                                    {tr("الخطوات باختصار")}
                                </h2>
                                <ol className="list-decimal ps-5 space-y-1.5 font-arabic-body text-sm sm:text-base text-[var(--text)]">
                                    {data.steps.map(([name, text]) => (
                                        <li key={name}>
                                            <strong className="font-arabic font-bold">
                                                {name}
                                            </strong>
                                            {": "}{text}
                                        </li>
                                    ))}
                                </ol>
                            </section>
                        )}
                        {(data.faqs || []).length > 0 && (
                            <section className="mt-6">
                                <h2 className="font-arabic font-black text-base sm:text-xl text-[var(--text)] mb-2">
                                    {tr("أسئلة شائعة")}
                                </h2>
                                {data.faqs.map(([question, answer]) => (
                                    <div key={question} className="mb-4">
                                        <h3 className="font-arabic font-bold text-sm sm:text-base text-[var(--text)]">
                                            {question}
                                        </h3>
                                        <p className="mt-1 font-arabic-body text-sm sm:text-base text-[var(--text-muted)]">
                                            {answer}
                                        </p>
                                    </div>
                                ))}
                            </section>
                        )}
                        <p className="mt-6 font-arabic-body text-xs sm:text-sm text-[var(--text-muted)]">
                            {"هذه معلومات عامة للمساعدة على اتخاذ قرار أأمن، وليست استشارة قانونية؛ الإجراءات والرسوم تختلف حسب الدولة والجهة المختصة، والمرجع الملزم هو القنوات الرسمية في بلدك." /* i18n-data: Arabic-edition disclaimer, verbatim bot parity */}
                        </p>
                    </article>
                )}

                {state === "notfound" && (
                    <div data-testid="guide-notfound"
                        className="mt-4 bg-[var(--surface)] rounded-2xl p-10 text-center border border-[var(--border)]">
                        <p className="text-[var(--text-muted)] font-arabic-body mb-4">
                            {tr("لا يوجد دليل مطابق لهذا الرابط.")}
                        </p>
                        <Link to="/guides"
                            className="bg-[var(--primary)] text-[var(--primary-fg)] px-5 py-2.5 rounded-full font-arabic font-bold text-sm">
                            {tr("أدلة الشراء الآمن")}
                        </Link>
                    </div>
                )}

                {state === "error" && (
                    <div data-testid="guide-error"
                        className="mt-4 bg-[var(--surface)] rounded-2xl p-10 text-center border border-red-500/30">
                        <p className="text-red-700 font-arabic-body mb-4">
                            {tr("تعذر تحميل البيانات")}
                        </p>
                        <button data-testid="guide-retry"
                            onClick={() => setReloadTick((t) => t + 1)}
                            className="bg-[var(--primary)] text-[var(--primary-fg)] px-5 py-2.5 rounded-full font-arabic font-bold text-sm">
                            {tr("إعادة المحاولة")}
                        </button>
                    </div>
                )}

                {data?.link_blocks?.map((block) => (
                    <nav key={block.heading}
                        aria-label={lang === "ar"
                            ? block.heading : tr(block.heading)}
                        className="mt-6">
                        <h2 className="font-arabic font-black text-base sm:text-lg text-[var(--text)] mb-2">
                            {lang === "ar"
                                ? block.heading : tr(block.heading)}
                        </h2>
                        <div className="flex flex-wrap gap-2">
                            {block.links.map((link) => (
                                <Link key={link.path} to={link.path}
                                    className={linkCls}>
                                    {link.label}
                                </Link>
                            ))}
                        </div>
                    </nav>
                ))}
            </main>
        </>
    );
}
