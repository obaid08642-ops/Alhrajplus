import { useEffect, useState } from "react";
import { Link, useParams, useSearchParams } from "react-router-dom";
import api from "@/lib/api";
import { PageSEO } from "@/components/SEO";
import { useI18n } from "@/contexts/I18nContext";
import { fillTemplate } from "@/lib/intentFacts";

/**
 * S5 market price report — human twin of the bot/agent report at
 * the same URL (model x country, model x city, category x city).
 *
 * Heading, dated summary, gate verdict, figures, breakdowns,
 * methodology and internal links all come from
 * GET /api/seo/market-report — the same scope/window/gate the bot
 * HTML uses, so there is no cloaking gap. Figures are withheld by
 * the endpoint below the publication gate; the page then shows the
 * honest insufficient-data note and stays noindex. Fail-closed:
 * loading/error/not-found are noindex. Lazy-loaded from App.js.
 */
const enc = encodeURIComponent;

const BIDI_RE = /[\u202a-\u202e\u2066-\u2069\u200b-\u200f\u061c\ufeff\u{e0000}-\u{e007f}]/gu;
function safeStr(v, max = 300) { try { if (typeof v !== "string") return ""; return v.replace(BIDI_RE, "").replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, "").slice(0, max); } catch (_) { return ""; } }
function safeNum(v, max = 1e15) { try { if (typeof v === "boolean" || v == null || typeof v === "object") return 0; const n = Number(v); return Number.isFinite(n) && n > 0 ? Math.min(n, max) : 0; } catch (_) { return 0; } }
function safeId(v) { try { const s = typeof v === "number" && Number.isFinite(v) ? String(v) : typeof v === "string" ? v : ""; return /^[A-Za-z0-9_-]{1,64}$/.test(s) && s !== "__proto__" && s !== "constructor" && s !== "prototype" ? s : null; } catch (_) { return null; } }
function safeUrl(v) { try { const s = safeStr(v, 2048).trim(); if (!s || /[\s\\]/.test(s)) return ""; if (s.startsWith("/")) return s.startsWith("//") ? "" : s; const u = new URL(s); if ((u.protocol !== "http:" && u.protocol !== "https:") || u.username || u.password) return ""; return u.href; } catch (_) { return ""; } }
function isObj(v) { try { return !!v && typeof v === "object" && !Array.isArray(v); } catch (_) { return false; } }

function safeNumOrNull(v) {
    try {
        if (typeof v === "boolean" || v == null || typeof v === "object") return null;
        const n = Number(v);
        return Number.isFinite(n) && n >= 0 && n <= 1e15 ? n : null;
    } catch (_) { return null; }
}
function safePath(v) {
    try {
        const s = safeStr(v, 1024).trim();
        if (!s.startsWith("/") || s.startsWith("//") || /[\s\\]/.test(s)) return "";
        return s;
    } catch (_) { return ""; }
}
function cleanReport(raw) {
    try {
        if (!isObj(raw)) return null;
        const breakdowns = [], seenB = new Set();
        if (Array.isArray(raw.breakdowns)) {
            for (const b of raw.breakdowns.slice(0, 50)) {
                try {
                    if (!isObj(b)) continue;
                    const heading = safeStr(b.heading, 300);
                    if (!heading || seenB.has(heading)) continue;
                    seenB.add(heading);
                    const rows = [], seenR = new Set();
                    if (Array.isArray(b.rows)) {
                        for (const row of b.rows.slice(0, 200)) {
                            try {
                                if (!isObj(row)) continue;
                                const label = safeStr(row.label, 200);
                                if (!label || seenR.has(label)) continue;
                                seenR.add(label);
                                rows.push({ label, n_priced: Math.floor(safeNum(row.n_priced)),
                                    median: safeNumOrNull(row.median) });
                            } catch (_) {}
                        }
                    }
                    breakdowns.push({ heading, rows });
                } catch (_) {}
            }
        }
        const linkBlocks = [];
        if (Array.isArray(raw.link_blocks)) {
            for (const block of raw.link_blocks.slice(0, 50)) {
                try {
                    if (!isObj(block)) continue;
                    const heading = safeStr(block.heading, 300);
                    const links = [], seenL = new Set();
                    if (Array.isArray(block.links)) {
                        for (const link of block.links.slice(0, 200)) {
                            try {
                                if (!isObj(link)) continue;
                                const path = safePath(link.path), label = safeStr(link.label, 200);
                                if (!path || !label || seenL.has(path)) continue;
                                seenL.add(path); links.push({ path, label });
                            } catch (_) {}
                        }
                    }
                    if (heading && links.length) linkBlocks.push({ heading, links });
                } catch (_) {}
            }
        }
        const alternates = [], seenA = new Set();
        if (Array.isArray(raw.alternates)) {
            for (const alt of raw.alternates.slice(0, 50)) {
                try {
                    if (!isObj(alt)) continue;
                    const hreflang = safeStr(alt.hreflang, 35);
                    if (!/^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})*$/.test(hreflang) || seenA.has(hreflang)) continue;
                    const rawUrl = safeStr(alt.url, 2048).trim();
                    const path = safePath(rawUrl.replace(/^https?:\/\/[^/]+/, ""));
                    if (!path) continue;
                    seenA.add(hreflang); alternates.push({ hreflang, url: path });
                } catch (_) {}
            }
        }
        const asOf = safeStr(raw.as_of, 64);
        return {
            ...raw,
            total_count: Math.floor(safeNum(raw.total_count)),
            gate: { indexable: isObj(raw.gate) && raw.gate.indexable === true },
            labels: { place: safeStr(isObj(raw.labels) ? raw.labels.place : "", 200),
                category: safeStr(isObj(raw.labels) ? raw.labels.category : "", 200) },
            brand: safeStr(raw.brand, 200), model: safeStr(raw.model, 200),
            heading: safeStr(raw.heading, 500), summary_ar: safeStr(raw.summary_ar, 4000),
            canonical_path: safePath(raw.canonical_path),
            currency: safeStr(raw.currency, 8),
            as_of: asOf && Number.isFinite(Date.parse(asOf)) ? asOf : "",
            price_median: safeNumOrNull(raw.price_median), price_mean: safeNumOrNull(raw.price_mean),
            price_p25: safeNumOrNull(raw.price_p25), price_p75: safeNumOrNull(raw.price_p75),
            price_min: safeNumOrNull(raw.price_min), price_max: safeNumOrNull(raw.price_max),
            breakdowns, link_blocks: linkBlocks, alternates,
            methodology_ar: (Array.isArray(raw.methodology_ar) ? raw.methodology_ar : [])
                .map((p) => safeStr(p, 4000)).filter(Boolean).slice(0, 50),
        };
    } catch (_) { return null; }
}


export default function MarketReportPage({ kind }) {
    const params = useParams();
    const [searchParams] = useSearchParams();
    const { tr, lang } = useI18n();
    const [data, setData] = useState(null);
    const [state, setState] = useState("loading");
    const [reloadTick, setReloadTick] = useState(0);

    const slug = (v) => safeStr(typeof v === "string" ? v : "", 128).toLowerCase();
    const category = slug(params.categoryKey);
    const cityId = slug(params.slug);
    const brand = slug(params.brand);
    const model = slug(params.model);
    const rawCountry = safeStr(searchParams.get("country_code") || "", 8).toUpperCase();
    const countryCode = /^[A-Z]{2}$/.test(rawCountry) ? rawCountry : "";
    const safeKind = ["model-country", "model-city", "city-category"].includes(kind)
        ? kind : "city-category";

    useEffect(() => {
        let cancelled = false;
        setState("loading");
        setData(null);
        const query = { type: safeKind, category };
        if (safeKind === "model-country") {
            query.brand = brand;
            query.model = model;
            if (countryCode) query.country_code = countryCode;
        } else if (safeKind === "model-city") {
            query.brand = brand;
            query.model = model;
            query.city_id = cityId;
        } else {
            query.city_id = cityId;
        }
        api.get("/seo/market-report", { params: query })
            .then(({ data: payload }) => {
                if (cancelled) return;
                const clean = cleanReport(payload);
                setData(clean);
                setState(clean && clean.total_count > 0
                    ? "ready" : "empty");
            })
            .catch((err) => {
                if (cancelled) return;
                let st = 0; try { st = err?.response?.status; } catch (_) {}
                setState(st === 404 ? "notfound" : "error");
            });
        return () => { cancelled = true; };
    }, [safeKind, category, brand, model, cityId, countryCode,
        reloadTick]);

    const place = data?.labels?.place || cityId;
    const subject = data?.brand && data?.model
        ? `${data.brand} ${data.model}`
        : (data?.labels?.category || category);
    const heading = (lang === "ar" && data?.heading)
        ? data.heading
        : fillTemplate(tr("تقرير أسعار {name} في {place}"),
            { name: subject, place });
    const canonicalPath = data?.canonical_path
        || (safeKind === "city-category"
            ? `/market/city/${enc(cityId)}/${enc(category)}`
            : safeKind === "model-city"
                ? `/city/${enc(cityId)}/market/${enc(category)}/${enc(brand)}/${enc(model)}`
                : `/market/${enc(category)}/${enc(brand)}/${enc(model)}`);
    const indexable = Boolean(
        state === "ready" && data?.gate?.indexable);
    const fmt = (n) => safeNum(n).toLocaleString(
        lang === "ar" ? "ar-EG" : "en-US");
    // Below the gate the summary is the insufficient-data note;
    // never describe median/mean figures that are withheld.
    const description = data?.summary_ar
        || tr("لا توجد بيانات كافية بعد لنشر هذا التقرير.");
    const alternates = indexable && Array.isArray(data?.alternates)
        ? data.alternates.map((alt) => ({ lang: alt.hreflang, path: alt.url }))
        : [];
    const statRows = indexable ? [
        [tr("السعر الوسيط"), data.price_median],
        [tr("المتوسط الحسابي"), data.price_mean],
        [tr("الربع الأدنى"), data.price_p25],
        [tr("الربع الأعلى"), data.price_p75],
        [tr("أدنى سعر معلن"), data.price_min],
        [tr("أعلى سعر معلن"), data.price_max],
    ].filter(([, value]) => value != null) : [];
    const linkCls = "inline-flex items-center rounded-full bg-[var(--surface)] border border-[var(--border)] px-3 py-1.5 text-xs sm:text-sm font-arabic font-bold text-[var(--text)] hover:border-[var(--primary)] hover:text-[var(--primary-text)] transition-colors";

    return (
        <>
            <PageSEO
                title={heading}
                description={description}
                path={canonicalPath}
                lang={lang}
                noindex={!indexable}
                alternates={alternates}
            />
            <main className="max-w-5xl mx-auto px-3 sm:px-6 py-4 sm:py-6"
                data-testid={`market-report-${safeKind}`}>
                <nav aria-label={tr("مسار التنقل")}
                    className="flex flex-wrap items-center gap-1.5 text-xs sm:text-sm font-arabic-body text-[var(--text-muted)] mb-3">
                    <Link to="/" className="hover:text-[var(--primary-text)]">
                        {tr("الرئيسية")}
                    </Link>
                    <span aria-hidden="true">/</span>
                    <span className="text-[var(--text)] font-bold">
                        {heading}
                    </span>
                </nav>

                <h1 className="font-arabic font-black text-xl sm:text-3xl text-[var(--text)]">
                    {heading}
                </h1>

                {state === "loading" && (
                    <div aria-hidden="true" className="mt-3 h-[52px]" />
                )}

                {state === "ready" && data && (
                    <>
                        {data.summary_ar && (
                            <p className="mt-3 font-arabic-body text-sm sm:text-base text-[var(--text)]"
                                data-testid="report-summary" dir="rtl" lang="ar">
                                {data.summary_ar}
                            </p>
                        )}

                        {indexable && (
                            <section aria-label={tr("أرقام التقرير")}
                                data-testid="report-figures"
                                className="mt-4 bg-[var(--surface)] border border-[var(--border)] rounded-2xl overflow-hidden">
                                <h2 className="px-4 py-3 font-arabic font-black text-base sm:text-lg text-[var(--text)]">
                                    {tr("أرقام التقرير")}
                                    {data.as_of && (
                                        <span className="text-[var(--text-muted)] font-arabic-body text-sm">
                                            {" · "}{tr("آخر تحديث")}:{" "}
                                            <time dateTime={data.as_of}>
                                                {data.as_of}
                                            </time>
                                        </span>
                                    )}
                                </h2>
                                <table className="w-full text-sm font-arabic-body">
                                    <tbody>
                                        {statRows.map(([label, value]) => (
                                            <tr key={label}
                                                className="border-t border-[var(--border)]">
                                                <th className="text-start px-4 py-2.5 font-arabic font-bold text-[var(--text)]">
                                                    {label}
                                                </th>
                                                <td className="px-4 py-2.5 text-[var(--text)]">
                                                    {fmt(value)}
                                                    {data.currency
                                                        ? ` ${data.currency}`
                                                        : ""}
                                                </td>
                                            </tr>
                                        ))}
                                    </tbody>
                                </table>
                            </section>
                        )}

                        {indexable && (Array.isArray(data.breakdowns) ? data.breakdowns : []).map(
                            (breakdown) => (
                                <section key={breakdown.heading}
                                    className="mt-4 bg-[var(--surface)] border border-[var(--border)] rounded-2xl overflow-hidden">
                                    <h2 className="px-4 py-3 font-arabic font-black text-base sm:text-lg text-[var(--text)]">
                                        {lang === "ar"
                                            ? breakdown.heading
                                            : tr(breakdown.heading)}
                                    </h2>
                                    <table className="w-full text-sm font-arabic-body">
                                        <thead>
                                            <tr className="border-t border-[var(--border)] text-[var(--text-muted)]">
                                                <th className="text-start px-4 py-2">
                                                    {tr("الفئة")}
                                                </th>
                                                <th className="text-start px-4 py-2">
                                                    {tr("إعلانات مسعّرة")}
                                                </th>
                                                <th className="text-start px-4 py-2">
                                                    {tr("الوسيط")}
                                                </th>
                                            </tr>
                                        </thead>
                                        <tbody>
                                            {breakdown.rows.map((row) => (
                                                <tr key={row.label}
                                                    className="border-t border-[var(--border)]">
                                                    <td className="px-4 py-2.5 text-[var(--text)]">
                                                        {row.label}
                                                    </td>
                                                    <td className="px-4 py-2.5 text-[var(--text)]">
                                                        {fmt(row.n_priced)}
                                                    </td>
                                                    <td className="px-4 py-2.5 text-[var(--text)]">
                                                        {row.median != null
                                                            ? `${fmt(row.median)} ${data.currency || ""}`
                                                            : "—"}
                                                    </td>
                                                </tr>
                                            ))}
                                        </tbody>
                                    </table>
                                </section>
                            ))}

                        {Array.isArray(data?.methodology_ar) && data.methodology_ar.length > 0 && (
                            <section aria-label={tr("المنهجية والمصدر")}
                                data-testid="report-methodology"
                                className="mt-6">
                                <h2 className="font-arabic font-black text-base sm:text-lg text-[var(--text)] mb-2">
                                    {tr("المنهجية والمصدر")}
                                </h2>
                                {data.methodology_ar.map(
                                    (paragraph, i) => (
                                        <p key={i} dir="rtl" lang="ar"
                                            className="font-arabic-body text-sm text-[var(--text-muted)] mb-2">
                                            {paragraph}
                                        </p>
                                    ))}
                            </section>
                        )}
                    </>
                )}

                {(state === "empty" || state === "notfound") && (
                    <div data-testid="report-empty"
                        className="mt-4 bg-[var(--surface)] rounded-2xl p-10 text-center border border-[var(--border)]">
                        <p className="text-[var(--text-muted)] font-arabic-body mb-4">
                            {tr("لا توجد بيانات كافية بعد لنشر هذا التقرير.")}
                        </p>
                        <Link to="/post"
                            className="bg-[var(--primary)] text-[var(--primary-fg)] px-5 py-2.5 rounded-full font-arabic font-bold text-sm">
                            {tr("انشر إعلانك مجاناً")}
                        </Link>
                    </div>
                )}

                {state === "error" && (
                    <div data-testid="report-error"
                        className="mt-4 bg-[var(--surface)] rounded-2xl p-10 text-center border border-[var(--danger)]/30">
                        <p className="text-[var(--danger)] font-arabic-body mb-4">
                            {tr("تعذر تحميل البيانات")}
                        </p>
                        <button type="button" data-testid="report-retry"
                            onClick={() => setReloadTick((t) => t + 1)}
                            className="bg-[var(--primary)] text-[var(--primary-fg)] px-5 py-2.5 rounded-full font-arabic font-bold text-sm">
                            {tr("إعادة المحاولة")}
                        </button>
                    </div>
                )}

                {(Array.isArray(data?.link_blocks) ? data.link_blocks : []).map((block) => (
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
