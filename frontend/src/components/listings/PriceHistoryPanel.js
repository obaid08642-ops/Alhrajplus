import { useEffect, useId, useRef, useState } from "react";
import { History, Minus, TrendingDown, TrendingUp } from "lucide-react";
import api from "@/lib/api";
import { useI18n } from "@/contexts/I18nContext";
import { currencyExponent, formatMajor } from "@/lib/currency";
import {
    chartGeometry, currencySymbolFor, fillTemplate, formatChangePct,
    normalizePriceHistory,
} from "@/lib/priceHistory";

// Listing price history (GET /listings/:id/price-history): a plain
// SVG line, no chart library. Renders only with >= 2 valid points;
// a failed request or a single point hides the block completely —
// no skeleton, no error copy, no layout shift on the detail page.

const safeId = (v) => {
    const s = typeof v === "number" && Number.isFinite(v) ? String(v)
        : typeof v === "string" ? v.trim() : "";
    return /^[A-Za-z0-9_-]{1,64}$/.test(s) ? s : "";
};

function formatMinor(minor, currencyCode) {
    const exp = currencyExponent(currencyCode) ?? 2;
    const major = minor / 10 ** exp;
    const amount = formatMajor(major, currencyCode);
    const symbol = currencySymbolFor(currencyCode);
    return symbol ? `${amount} ${symbol}` : amount;
}

function formatDate(ts, lang) {
    try {
        const locale = lang === "ar" || lang === "ur" ? `${lang}-u-nu-latn` : lang;
        return new Date(ts).toLocaleDateString(locale, {
            year: "numeric", month: "short", day: "numeric",
        });
    } catch {
        return new Date(ts).toISOString().slice(0, 10);
    }
}

const TONE = {
    down: {
        badge: "bg-[var(--success-bg)] text-[var(--success)]",
        stroke: "var(--success)",
        Icon: TrendingDown,
    },
    up: {
        badge: "bg-[var(--warning-bg)] text-[var(--warning)]",
        stroke: "var(--warning)",
        Icon: TrendingUp,
    },
    flat: {
        badge: "bg-[var(--surface-elevated)] text-[var(--text-muted)]",
        stroke: "var(--primary)",
        Icon: Minus,
    },
};

export default function PriceHistoryPanel({ listingId }) {
    const { tr, lang, isRTL } = useI18n();
    const headingId = useId();
    const [history, setHistory] = useState(null);
    const seqRef = useRef(0);
    const id = safeId(listingId);

    useEffect(() => {
        const seq = ++seqRef.current;
        setHistory(null);
        if (!id) return undefined;
        api.get(`/listings/${encodeURIComponent(id)}/price-history`)
            .then(({ data }) => {
                if (seq === seqRef.current) setHistory(normalizePriceHistory(data));
            })
            .catch(() => {
                if (seq === seqRef.current) setHistory(null);
            });
        return () => { seqRef.current += 1; };
    }, [id]);

    if (!id || !history) return null;

    const { points, firstMinor, lowestMinor, currentMinor, changePct,
        direction, currencyCode, firstAt, lastAt } = history;
    const tone = TONE[direction] || TONE.flat;
    const { Icon } = tone;
    const geo = chartGeometry(points, 320, 96, 8, isRTL);
    const pct = formatChangePct(changePct);
    const changeText = direction === "down"
        ? fillTemplate(tr("انخفض السعر بنسبة {pct} منذ أول سعر معلن"), { pct: `${pct}%` })
        : direction === "up"
            ? fillTemplate(tr("ارتفع السعر بنسبة {pct} منذ أول سعر معلن"), { pct: `${pct}%` })
            : direction === "flat"
                ? tr("لم يتغيّر السعر منذ أول سعر معلن")
                : "";
    const summary = fillTemplate(
        tr("بدأ السعر بـ {first}، وأدنى سعر {lowest}، والسعر الحالي {current}"),
        {
            first: formatMinor(firstMinor, currencyCode),
            lowest: formatMinor(lowestMinor, currencyCode),
            current: formatMinor(currentMinor, currencyCode),
        },
    );
    const stats = [
        { label: tr("أول سعر معلن"), value: formatMinor(firstMinor, currencyCode), strong: false },
        { label: tr("أدنى سعر وصل إليه الإعلان"), value: formatMinor(lowestMinor, currencyCode), strong: true },
        { label: tr("السعر الحالي"), value: formatMinor(currentMinor, currencyCode), strong: false },
    ];
    const dots = [geo.coords[0], geo.lowestCoord, geo.coords[geo.coords.length - 1]]
        .filter(Boolean)
        .filter((c, i, arr) => arr.findIndex((o) => o.x === c.x && o.y === c.y) === i);

    return (
        <section data-testid="price-history-panel" aria-labelledby={headingId}
            className="bg-[var(--surface)] rounded-[20px] p-4 sm:p-6 border border-[var(--border)]">
            <div className="flex flex-wrap items-center gap-2 mb-3">
                <h2 id={headingId}
                    className="font-arabic font-bold text-lg text-[var(--text)] flex items-center gap-2 me-auto">
                    <History aria-hidden="true" className="w-4 h-4 text-[var(--primary-text)]" />
                    {tr("سجل سعر الإعلان")}
                </h2>
                {changeText && (
                    <span data-testid="price-history-change"
                        className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-arabic font-bold ${tone.badge}`}>
                        <Icon aria-hidden="true" className="w-3.5 h-3.5" />
                        {changeText}
                    </span>
                )}
            </div>

            <svg data-testid="price-history-chart" role="img" focusable="false"
                aria-label={`${tr("رسم بياني يوضح تغيّر سعر الإعلان عبر الزمن")}. ${summary}${changeText ? `. ${changeText}` : ""}`}
                viewBox="0 0 320 96" preserveAspectRatio="none"
                className="w-full h-24" dir="ltr">
                <line x1="8" y1="88" x2="312" y2="88"
                    stroke="var(--border)" strokeWidth="1" />
                <polygon points={geo.areaPoints} fill={tone.stroke} opacity="0.12" />
                <polyline points={geo.linePoints} fill="none" stroke={tone.stroke}
                    strokeWidth="2.5" strokeLinejoin="round" strokeLinecap="round"
                    vectorEffect="non-scaling-stroke" />
                {dots.map((c, i) => (
                    <circle key={i} cx={c.x} cy={c.y} r="3.5"
                        fill="var(--surface)" stroke={tone.stroke} strokeWidth="2" />
                ))}
            </svg>
            <div aria-hidden="true"
                className="flex justify-between text-[11px] font-arabic text-[var(--text-muted)] mt-1">
                <span>{formatDate(firstAt, lang)}</span>
                <span>{formatDate(lastAt, lang)}</span>
            </div>

            <dl className="grid grid-cols-3 gap-2 mt-4">
                {stats.map((s) => (
                    <div key={s.label}
                        className={`rounded-2xl px-3 py-2.5 text-center ${s.strong
                            ? "bg-[var(--success-bg)]"
                            : "bg-[var(--surface-elevated)]"}`}>
                        <dt className="text-[11px] font-arabic text-[var(--text-muted)] leading-snug">
                            {s.label}
                        </dt>
                        <dd className={`text-sm sm:text-base font-arabic font-black mt-0.5 ${s.strong
                            ? "text-[var(--success)]" : "text-[var(--text)]"}`}>
                            {s.value}
                        </dd>
                    </div>
                ))}
            </dl>
        </section>
    );
}
