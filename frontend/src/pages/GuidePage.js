import { useEffect, useState } from "react";
import { Link, useParams } from "react-router-dom";
import api from "@/lib/api";
import { PageSEO } from "@/components/SEO";
import { useI18n } from "@/contexts/I18nContext";
import { useCountry } from "@/contexts/CountryContext";

const BIDI_RE = /[\u202a-\u202e\u2066-\u2069\u200b-\u200f\u061c\ufeff\u{e0000}-\u{e007f}]/gu;
function safeStr(v, max = 300) { try { if (typeof v !== "string") return ""; return v.replace(BIDI_RE, "").replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, "").slice(0, max); } catch (_) { return ""; } }
function safeNum(v, max = 1e15) { try { if (typeof v === "boolean" || v == null || typeof v === "object") return 0; const n = Number(v); return Number.isFinite(n) && n > 0 ? Math.min(n, max) : 0; } catch (_) { return 0; } }
function safeSigned(v, max = 1e15) { try { if (typeof v === "boolean" || v == null || typeof v === "object") return 0; const n = Number(v); return Number.isFinite(n) ? Math.max(-max, Math.min(n, max)) : 0; } catch (_) { return 0; } }
function safeId(v) { try { const s = typeof v === "number" && Number.isFinite(v) ? String(v) : typeof v === "string" ? v : ""; return /^[A-Za-z0-9_-]{1,64}$/.test(s) && s !== "__proto__" && s !== "constructor" && s !== "prototype" ? s : null; } catch (_) { return null; } }
function safePath(v) { try { const s = safeStr(v, 2048).trim(); if (!s.startsWith("/") || s.startsWith("//") || /[\s\\]/.test(s)) return ""; return s; } catch (_) { return ""; } }
function isObj(v) { try { return !!v && typeof v === "object" && !Array.isArray(v); } catch (_) { return false; } }
function safeDateStr(v) { try { const s = safeStr(v, 32).slice(0, 10); if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return ""; const d = new Date(s + "T00:00:00Z"); return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s ? s : ""; } catch (_) { return ""; } }
function safeCountry(v) { try { const s = String(v || ""); return /^[A-Za-z]{2}$/.test(s) ? s.toUpperCase() : undefined; } catch (_) { return undefined; } }

function cleanLinkBlocks(raw) {
    const out = [], seen = new Set();
    if (!Array.isArray(raw)) return out;
    for (const b of raw.slice(0, 50)) { try {
        if (!isObj(b)) continue;
        const heading = safeStr(b.heading, 300); if (!heading || seen.has(heading)) continue;
        const links = [], lseen = new Set();
        for (const l of (Array.isArray(b.links) ? b.links : []).slice(0, 100)) { try {
            if (!isObj(l)) continue;
            const path = safePath(l.path), label = safeStr(l.label, 300);
            if (!path || !label || lseen.has(path)) continue;
            lseen.add(path); links.push({ path, label });
        } catch (_) {} }
        if (links.length) { seen.add(heading); out.push({ heading, links }); }
    } catch (_) {} }
    return out;
}
function cleanGuideItem(raw) {
    try {
        if (!isObj(raw)) return null;
        const path = safePath(raw.path), title = safeStr(raw.title_ar, 500);
        if (!path || !title) return null;
        return { slug: safeStr(raw.slug, 200) || path, path, title_ar: title,
            description_ar: safeStr(raw.description_ar, 2000), updated: safeDateStr(raw.updated),
            priced_listings: safeNum(raw.priced_listings, 1e9) };
    } catch (_) { return null; }
}
function cleanGuideList(raw) {
    const out = [], seen = new Set();
    if (!Array.isArray(raw)) return out;
    for (const it of raw.slice(0, 200)) { const g = cleanGuideItem(it);
        if (g && !seen.has(g.path)) { seen.add(g.path); out.push(g); } }
    return out;
}
function cleanStrList(raw, maxItems, maxLen) {
    const out = [];
    if (!Array.isArray(raw)) return out;
    for (const v of raw.slice(0, maxItems)) { const t = safeStr(v, maxLen); if (t) out.push(t); }
    return out;
}
function cleanPairs(raw) {
    const out = [], seen = new Set();
    if (!Array.isArray(raw)) return out;
    for (const p of raw.slice(0, 100)) { try {
        if (!Array.isArray(p)) continue;
        const a = safeStr(p[0], 1000), b = safeStr(p[1], 5000);
        if (!a || seen.has(a)) continue;
        seen.add(a); out.push([a, b]);
    } catch (_) {} }
    return out;
}
function cleanGuideData(raw) {
    try {
        if (!isObj(raw)) return null;
        const sections = [], sseen = new Set();
        for (const sec of (Array.isArray(raw.sections) ? raw.sections : []).slice(0, 100)) { try {
            if (!isObj(sec)) continue;
            const heading = safeStr(sec.heading, 500);
            if (!heading || sseen.has(heading)) continue;
            sseen.add(heading);
            sections.push({ heading, paragraphs: cleanStrList(sec.paragraphs, 100, 10000),
                bullets: cleanStrList(sec.bullets, 100, 2000) });
        } catch (_) {} }
        return { ...raw, title_ar: safeStr(raw.title_ar, 500),
            description_ar: safeStr(raw.description_ar, 2000),
            path: safePath(raw.path), updated: safeDateStr(raw.updated),
            guides: cleanGuideList(raw.guides), sections,
            steps: cleanPairs(raw.steps), faqs: cleanPairs(raw.faqs),
            link_blocks: cleanLinkBlocks(raw.link_blocks) };
    } catch (_) { return null; }
}
function cleanPriceGuides(raw) {
    try {
        if (!isObj(raw)) return null;
        const gate = isObj(raw.gate) ? raw.gate : {};
        return { gate: { min_priced: safeNum(gate.min_priced, 1e9),
                min_sellers: safeNum(gate.min_sellers, 1e9), window_days: safeNum(gate.window_days, 3650) },
            as_of: safeDateStr(raw.as_of),
            car_price_guides: cleanGuideList(raw.car_price_guides),
            area_guides: cleanGuideList(raw.area_guides),
            model_price_guides: cleanGuideList(raw.model_price_guides) };
    } catch (_) { return null; }
}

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
    const { tr: rawTr, lang } = useI18n();
    const tr = (v) => { try { const r = rawTr(v); return typeof r === "string" ? safeStr(r, 2000) : v; } catch (_) { return v; } };
    const { country: activeCountry } = useCountry();
    const [priceGuides, setPriceGuides] = useState(null);
    const [data, setData] = useState(null);
    const [state, setState] = useState("loading");
    const [reloadTick, setReloadTick] = useState(0);
    const guideSlug = safeStr(typeof slug === "string" ? slug : "", 200).toLowerCase().replace(/[^a-z0-9-]/g, "");

    useEffect(() => {
        let cancelled = false;
        setState("loading");
        setData(null);
        const request = guideSlug
            ? api.get("/seo/guide", { params: { slug: guideSlug } })
            : api.get("/seo/guides");
        request.then((res) => {
            if (cancelled) return;
            let payload = null;
            try { payload = cleanGuideData(res?.data); } catch (_) { payload = null; }
            if (!payload) { setData(null); setState("error"); return; }
            setData(payload);
            setState("ready");
        }).catch((err) => {
            if (cancelled) return;
            let status = 0;
            try { status = err?.response?.status; } catch (_) { status = 0; }
            setState(status === 404 ? "notfound" : "error");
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
            params: { country_code: safeCountry(activeCountry) },
        }).then((res) => {
            if (!cancelled) { try { setPriceGuides(cleanPriceGuides(res?.data)); } catch (_) { setPriceGuides(null); } }
        }).catch(() => { if (!cancelled) setPriceGuides(null); });
        return () => { cancelled = true; };
    }, [guideSlug, activeCountry]);

    const isIndex = !guideSlug;
    const heading = isIndex
        ? tr("أدلة الشراء الآمن")
        : (safeStr(data?.title_ar, 500) || tr("أدلة الشراء"));
    const canonicalPath = safePath(data?.path)
        || (isIndex ? "/guides" : `/guides/${guideSlug}`);
    const description = isIndex
        ? tr("أدلة عربية عملية للشراء والاستئجار والتوظيف بأمان.")
        : safeStr(data?.description_ar, 2000);
    const indexable = state === "ready";
    const linkCls = "inline-flex items-center rounded-full bg-[var(--surface)] border border-[var(--border)] px-3 py-1.5 text-xs sm:text-sm font-arabic font-bold text-[var(--text)] hover:border-[var(--primary)] hover:text-[var(--primary-text)] transition-colors";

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
            <div className="max-w-4xl mx-auto px-3 sm:px-6 py-4 sm:py-6"
                data-testid={isIndex ? "guides-index" : "guide-page"}>
                <nav aria-label={tr("مسار التنقل")}
                    className="flex flex-wrap items-center gap-1.5 text-xs sm:text-sm font-arabic-body text-[var(--text-muted)] mb-3">
                    <Link to="/" className="hover:text-[var(--primary-text)]">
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
                                className="hover:text-[var(--primary-text)]">
                                {tr("أدلة الشراء")}
                            </Link>
                            <span aria-hidden="true">/</span>
                            <span className="text-[var(--text)] font-bold">
                                {heading}
                            </span>
                        </>
                    )}
                </nav>

                <h1 className="font-arabic font-extrabold text-xl sm:text-3xl text-[var(--text)]">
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
                                    className="font-arabic font-extrabold text-base sm:text-lg text-[var(--text)] hover:text-[var(--primary-text)]">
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
                        <h2 className="font-arabic font-extrabold text-lg sm:text-2xl text-[var(--text)]">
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
                                    <h3 className="font-arabic font-extrabold text-base text-[var(--text)] mb-2">
                                        {tr(heading)}
                                    </h3>
                                    <ul className="space-y-2" dir="rtl" lang="ar">
                                        {priceGuides[key].map((guide) => (
                                            <li key={guide.path}
                                                className="bg-[var(--surface)] border border-[var(--border)] rounded-2xl p-3">
                                                <Link to={guide.path}
                                                    className="font-arabic font-bold text-sm sm:text-base text-[var(--text)] hover:text-[var(--primary-text)]">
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
                            {" · شاري" /* i18n-data: brand byline, Arabic edition */}
                        </p>
                        <p className="mt-3 font-arabic-body text-sm sm:text-base text-[var(--text)]">
                            {data.description_ar}
                        </p>
                        {(data.sections || []).map((section) => (
                            <section key={section.heading}
                                className="mt-6">
                                <h2 className="font-arabic font-extrabold text-base sm:text-xl text-[var(--text)] mb-2">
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
                                <h2 className="font-arabic font-extrabold text-base sm:text-xl text-[var(--text)] mb-2">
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
                                <h2 className="font-arabic font-extrabold text-base sm:text-xl text-[var(--text)] mb-2">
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
                        className="mt-4 bg-[var(--surface)] rounded-2xl p-10 text-center border border-[var(--danger)]/30">
                        <p className="text-[var(--danger)] font-arabic-body mb-4">
                            {tr("تعذر تحميل البيانات")}
                        </p>
                        <button type="button" data-testid="guide-retry"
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
                        <h2 className="font-arabic font-extrabold text-base sm:text-lg text-[var(--text)] mb-2">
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
            </div>
        </>
    );
}
