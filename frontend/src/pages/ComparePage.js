import { useEffect, useState } from "react";
import api from "@/lib/api";
import { PageSEO } from "@/components/SEO";
import { useI18n } from "@/contexts/I18nContext";
import { buildUtmUrl, shareIntents } from "@/lib/shareLinks";

/**
 * S5 competitor comparison — human twin of the bot document at
 * /compare. All facts (rows, dates, sources, disclaimer) come from
 * GET /api/seo/compare, the same payload backend/seo_s5.py renders
 * for bots, so there is no cloaking gap. Competitor names appear
 * only in visible content; PageSEO gets no keywords prop (policy:
 * no competitor names in metadata). Fail-closed: noindex until the
 * payload loads.
 */
const safeText = (v) => (typeof v === "string" ? v : (typeof v === "number" && Number.isFinite(v) ? String(v) : ""));
const safeHttpUrl = (v) => { if (typeof v !== "string") return ""; try { const u = new URL(v); return (u.protocol === "https:" || u.protocol === "http:") ? u.href : ""; } catch { return ""; } };
const sanitizePayload = (raw) => {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
    const platforms = (Array.isArray(raw.platforms) ? raw.platforms : [])
        .filter((p) => p && typeof p === "object" && p.key != null)
        .map((p) => ({ ...p, name: safeText(p.name), source: safeHttpUrl(p.source) }));
    const rows = (Array.isArray(raw.rows) ? raw.rows : [])
        .filter((r) => r && typeof r === "object" && safeText(r.feature))
        .map((r) => ({ ...r, feature: safeText(r.feature), note: safeText(r.note),
            values: (r.values && typeof r.values === "object" && !Array.isArray(r.values))
                ? Object.fromEntries(Object.entries(r.values).map(([k, v]) => [k, safeText(v)])) : {} }));
    return { ...raw, title: safeText(raw.title), intro: safeText(raw.intro),
        reviewed_at: safeText(raw.reviewed_at), updated_at: safeText(raw.updated_at),
        disclaimer: safeText(raw.disclaimer), platforms, rows };
};

export default function ComparePage() {
    const { tr, lang } = useI18n();
    const [data, setData] = useState(null);
    const [state, setState] = useState("loading");
    const payloadLang = lang === "en" ? "en" : "ar";

    useEffect(() => {
        let cancelled = false;
        setState("loading");
        api.get("/seo/compare", { params: { lang: payloadLang } })
            .then(({ data: payload }) => {
                if (cancelled) return;
                const clean = sanitizePayload(payload);
                if (!clean) { setState("error"); return; }
                setData(clean);
                setState("ready");
            })
            .catch(() => { if (!cancelled) setState("error"); });
        return () => { cancelled = true; };
    }, [payloadLang]);

    const title = data?.title || tr("مقارنة منصات الإعلانات المبوبة");
    const path = payloadLang === "en" ? "/compare?lang=en" : "/compare";
    const shareUrl = typeof window !== "undefined"
        ? buildUtmUrl(`${window.location.origin}/compare`,
            { source: "copy", medium: "share", campaign: "compare" })
        : "";
    const rawIntents = shareUrl ? shareIntents(title, shareUrl) : {};
    const intents = Object.fromEntries(Object.entries(rawIntents && typeof rawIntents === "object" ? rawIntents : {}).map(([k, v]) => [k, safeHttpUrl(v)]).filter(([, v]) => v));

    return (
        <>
            <PageSEO
                title={title}
                description={data?.intro || ""}
                path={path}
                lang={payloadLang}
                noindex={state !== "ready"}
                alternates={state === "ready" ? [
                    { lang: "ar", path: "/compare" },
                    { lang: "en", path: "/compare?lang=en" },
                    { lang: "x-default", path: "/compare" },
                ] : []}
            />
            <main className="max-w-5xl mx-auto px-3 sm:px-6 py-4 sm:py-6"
                data-testid="compare-page">
                <h1 className="text-xl sm:text-2xl font-arabic font-bold text-[var(--text)] mb-2">
                    {title}
                </h1>
                {state === "loading" && (
                    <p role="status" aria-live="polite" className="text-sm text-[var(--text-muted)] font-arabic-body">
                        {tr("جاري التحميل…")}
                    </p>
                )}
                {state === "error" && (
                    <p role="alert" className="text-sm text-[var(--text-muted)] font-arabic-body">
                        {tr("تعذر تحميل المقارنة حاليًا.")}
                    </p>
                )}
                {state === "ready" && data && (
                    <>
                        <p className="text-sm sm:text-base text-[var(--text-muted)] font-arabic-body mb-2">
                            {data.intro}
                        </p>
                        <p className="text-xs text-[var(--text-muted)] font-arabic-body mb-4">
                            {tr("تاريخ مراجعة المصادر")}: {data.reviewed_at}
                            {" • "}
                            {tr("آخر تحديث")}: {data.updated_at}
                        </p>
                        <div className="overflow-x-auto rounded-2xl border border-[var(--border)] bg-[var(--surface)]">
                            <table className="w-full text-xs sm:text-sm font-arabic-body">
                                <thead>
                                    <tr className="border-b border-[var(--border)]">
                                        <th scope="col" className="text-start p-3" />
                                        {data.platforms.map((p) => (
                                            <th key={p.key} scope="col"
                                                className="text-start p-3 font-arabic font-bold text-[var(--text)]">
                                                {p.name}
                                            </th>
                                        ))}
                                    </tr>
                                </thead>
                                <tbody>
                                    {data.rows.map((row) => (
                                        <tr key={row.feature}
                                            className="border-b border-[var(--border)] last:border-0">
                                            <th scope="row"
                                                className="text-start p-3 font-arabic font-bold text-[var(--text)]">
                                                {row.feature}
                                                {row.note && (
                                                    <span className="block font-arabic-body font-normal text-[var(--text-muted)] mt-1">
                                                        {row.note}
                                                    </span>
                                                )}
                                            </th>
                                            {data.platforms.map((p) => (
                                                <td key={p.key}
                                                    className="p-3 text-[var(--text-muted)]">
                                                    {row.values[p.key]}
                                                </td>
                                            ))}
                                        </tr>
                                    ))}
                                </tbody>
                            </table>
                        </div>
                        <h2 className="text-base font-arabic font-bold text-[var(--text)] mt-6 mb-2">
                            {tr("المصادر")}
                        </h2>
                        <ul className="text-xs sm:text-sm font-arabic-body text-[var(--text-muted)] space-y-1" dir="ltr">
                            {data.platforms.filter((p) => p.source).map((p) => (
                                <li key={p.key}>
                                    {p.name}:{" "}
                                    <a href={p.source} rel="noopener noreferrer"
                                        target="_blank"
                                        className="text-[var(--primary)] hover:underline break-all">
                                        {p.source}
                                    </a>
                                </li>
                            ))}
                        </ul>
                        <p className="text-xs text-[var(--text-muted)] font-arabic-body mt-4">
                            {data.disclaimer}
                        </p>
                        <div className="flex flex-wrap gap-2 mt-5">
                            {Object.entries(intents).map(([channel, href]) => (
                                <a key={channel} href={href} target="_blank"
                                    rel="noopener noreferrer"
                                    className="inline-flex min-h-[44px] items-center rounded-full bg-[var(--surface)] border border-[var(--border)] px-3 py-1.5 text-xs sm:text-sm font-arabic font-bold text-[var(--text)] hover:border-[var(--primary)] hover:text-[var(--primary)] transition-colors">
                                    {tr("مشاركة")} · {channel}
                                </a>
                            ))}
                        </div>
                    </>
                )}
            </main>
        </>
    );
}
