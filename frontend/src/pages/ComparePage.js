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
const UNSAFE_TEXT = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u00ad\u061c\u180e\u200b-\u200f\u202a-\u202e\u2060-\u2064\u2066-\u206f\ufeff\ufff9-\ufffb]|[\u{d800}-\u{dbff}](?![\u{dc00}-\u{dfff}])|(?<![\u{d800}-\u{dbff}])[\u{dc00}-\u{dfff}]|[\u{e0000}-\u{e007f}]/gu;
const cleanText = (v, max = 500) => {
    const s = typeof v === "string" ? v : (typeof v === "number" && Number.isFinite(v) ? String(v) : "");
    return s.replace(UNSAFE_TEXT, "").slice(0, max).replace(UNSAFE_TEXT, "").trim();
};
const getField = (o, k) => { try { return o && typeof o === "object" ? o[k] : undefined; } catch (_) { return undefined; } };
const isRecord = (v) => { try { return Boolean(v) && typeof v === "object" && !Array.isArray(v); } catch (_) { return false; } };
const safeHttpUrl = (v) => {
    if (typeof v !== "string" || v.length > 2048) return "";
    const u = v.trim();
    if (!u || /[\\\s\u0000-\u001f\u007f-\u009f\u061c\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/.test(u)) return "";
    try { const p = new URL(u); return (p.protocol === "https:" || p.protocol === "http:") && !p.username && !p.password ? p.href : ""; } catch (_) { return ""; }
};
// A platform key is a lookup key into row.values: "__proto__" would
// resolve to Object.prototype (an object child crash) and a duplicate
// or object key breaks React keys, so only plain bounded keys survive.
const safeKey = (v) => {
    if (typeof v !== "string") return "";
    const k = v.trim();
    return k && k.length <= 64 && /^[A-Za-z0-9._~-]+$/.test(k)
        && k !== "__proto__" && k !== "constructor" && k !== "prototype" ? k : "";
};
const recordList = (v, max) => { try { return Array.isArray(v) ? v.slice(0, max).filter((x) => isRecord(x)) : []; } catch (_) { return []; } };
const sanitizePayload = (raw) => {
    if (!isRecord(raw)) return null;
    const platforms = []; const seenKeys = new Set();
    for (const p of recordList(getField(raw, "platforms"), 100)) {
        if (platforms.length >= 20) break;
        const key = safeKey(getField(p, "key"));
        if (!key || seenKeys.has(key)) continue;
        seenKeys.add(key);
        platforms.push({ key, name: cleanText(getField(p, "name"), 200), source: safeHttpUrl(getField(p, "source")) });
    }
    const rows = []; const seenFeatures = new Set();
    for (const r of recordList(getField(raw, "rows"), 500)) {
        if (rows.length >= 100) break;
        const feature = cleanText(getField(r, "feature"), 300);
        if (!feature || seenFeatures.has(feature)) continue;
        seenFeatures.add(feature);
        const rawValues = getField(r, "values");
        const values = Object.create(null);
        if (isRecord(rawValues)) {
            for (const p of platforms) values[p.key] = cleanText(getField(rawValues, p.key), 500);
        }
        rows.push({ feature, note: cleanText(getField(r, "note"), 1000), values });
    }
    return { title: cleanText(getField(raw, "title"), 300), intro: cleanText(getField(raw, "intro"), 2000),
        reviewed_at: cleanText(getField(raw, "reviewed_at"), 64), updated_at: cleanText(getField(raw, "updated_at"), 64),
        disclaimer: cleanText(getField(raw, "disclaimer"), 2000), platforms, rows };
};

export default function ComparePage() {
    const { tr, lang } = useI18n();
    const [data, setData] = useState(null);
    const [state, setState] = useState("loading");
    const payloadLang = lang === "en" ? "en" : "ar";

    useEffect(() => {
        let cancelled = false;
        setState("loading");
        setData(null);
        let request;
        try { request = api.get("/seo/compare", { params: { lang: payloadLang } }); } catch (_) { request = Promise.reject(new Error("request")); }
        Promise.resolve(request)
            .then((res) => { const payload = getField(res, "data");
                if (cancelled) return;
                const clean = sanitizePayload(payload);
                if (!clean) { setState("error"); return; }
                setData(clean);
                setState("ready");
            })
            .catch(() => { if (!cancelled) setState("error"); });
        return () => { cancelled = true; };
    }, [payloadLang]);

    const title = cleanText(getField(data, "title"), 300) || cleanText(tr("مقارنة منصات الإعلانات المبوبة"), 300);
    const path = payloadLang === "en" ? "/compare?lang=en" : "/compare";
    let shareUrl = "";
    try {
        const origin = typeof window !== "undefined" ? getField(getField(window, "location"), "origin") : "";
        if (typeof origin === "string" && safeHttpUrl(origin)) {
            shareUrl = safeHttpUrl(buildUtmUrl(`${origin}/compare`,
                { source: "copy", medium: "share", campaign: "compare" }));
        }
    } catch (_) { shareUrl = ""; }
    let intents = {};
    try {
        const rawIntents = shareUrl ? shareIntents(title, shareUrl) : {};
        if (isRecord(rawIntents)) {
            let entries = []; try { entries = Object.entries(rawIntents).slice(0, 50); } catch (_) { entries = []; }
            intents = Object.fromEntries(entries
                .map(([k, v]) => [safeKey(k), safeHttpUrl(v)])
                .filter(([k, v]) => k && v).slice(0, 10));
        }
    } catch (_) { intents = {}; }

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
