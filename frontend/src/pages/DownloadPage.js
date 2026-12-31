import { useEffect, useMemo, useState } from "react";
import { QRCodeSVG } from "qrcode.react";
import { Apple, Smartphone, Globe, Download as DownloadIcon, QrCode, ArrowLeft } from "lucide-react";
import { Link } from "react-router-dom";
import { tr } from "@/contexts/I18nContext";
import { detectPlatform, STORE_URLS, storeUrlFor } from "@/lib/platform";
import { PageSEO } from "@/components/SEO";

/**
 * Download landing page (/download).
 *
 * Behaviour:
 * - Mobile users (iOS / Android / Huawei) are auto-redirected to their
 *   matching store URL **if** the env variable for that platform is set.
 *   If the URL is empty we stay on the page and show the QR placeholders.
 * - Desktop users always see the full grid of 3 store buttons + QR codes.
 * - Buttons / QR codes for a platform whose env URL is empty render as a
 *   greyed-out placeholder showing "قريباً" so the page is always usable
 *   even before stores are configured.
 */
const getField = (o, k) => { try { return o && typeof o === "object" ? o[k] : undefined; } catch (_) { return undefined; } };
// Store destinations are handed to location.replace, an href and a QR
// code: only real store schemes survive, never javascript:/data:,
// protocol-relative, credential-bearing or bidi-spoofed values.
const safeStoreUrl = (v) => {
    if (typeof v !== "string" || v.length > 2048) return "";
    const u = v.trim();
    if (!u || /[\\\s\u0000-\u001f\u007f-\u009f\u061c\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/.test(u)) return "";
    if (u.startsWith("/") && !u.startsWith("//")) return u;
    try {
        const p = new URL(u);
        if (!["https:", "http:", "itms-apps:", "market:"].includes(p.protocol)) return "";
        if ((p.protocol === "https:" || p.protocol === "http:") && (!p.hostname || p.username || p.password)) return "";
        return u;
    } catch (_) { return ""; }
};
const safePlatform = (v) => (["ios", "android", "huawei", "desktop", "unknown"].includes(v) ? v : "unknown");
const readStoreUrl = (key) => safeStoreUrl(getField(STORE_URLS, key));
const resolveStoreUrl = (platform) => {
    try { return safeStoreUrl(storeUrlFor(safePlatform(platform))); } catch (_) { return ""; }
};

export default function DownloadPage() {
    const [platform, setPlatform] = useState("unknown");
    const [redirectAttempted, setRedirectAttempted] = useState(false);

    useEffect(() => {
        let detected = "unknown";
        try { detected = detectPlatform(); } catch (_) { detected = "unknown"; }
        const p = safePlatform(detected);
        setPlatform(p);
        // Auto-redirect mobile users to the correct store if configured.
        if (p !== "desktop" && p !== "unknown") {
            const target = resolveStoreUrl(p);
            if (target) {
                // Tiny delay so SSR / hydration finishes and the user sees
                // a brief "redirecting…" flash instead of a blank page.
                const t = setTimeout(() => {
                    window.location.replace(target);
                }, 250);
                setRedirectAttempted(true);
                return () => clearTimeout(t);
            }
        }
    }, []);

    const stores = useMemo(() => ([
        {
            key: "appstore",
            label: tr("App Store"),
            sub: "iOS",
            url: readStoreUrl("appstore"),
            icon: Apple,
            color: " ",
            fg: "text-[var(--on-media)]",
        },
        {
            key: "playstore",
            label: tr("Google Play"),
            sub: "Android",
            url: readStoreUrl("playstore"),
            icon: Smartphone,
            color: " ",
            fg: "text-[var(--on-media)]",
        },
        {
            key: "appgallery",
            label: tr("AppGallery"),
            sub: "Huawei",
            url: readStoreUrl("appgallery"),
            icon: Globe,
            color: " ",
            fg: "text-[var(--on-media)]",
        },
    ]), []);

    return (
        <div className="min-h-screen bg-[var(--bg)] flex items-start justify-center px-4 py-10" data-testid="download-page">
            <PageSEO title={tr("حمّل التطبيق")} description={tr("حمّل تطبيق شاري: تجربة أسرع، إشعارات فورية، ودردشة لحظية على جوالك")} path="/download" />
            <div className="w-full max-w-4xl">
                <Link to="/" data-testid="download-back-home" className="mb-4 inline-flex min-h-11 items-center gap-1 rounded-pill px-3 text-[13px] hover:bg-[var(--surface-elevated)] font-arabic font-bold text-[var(--primary-text)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"><ArrowLeft className="w-4 h-4 rtl:rotate-180" aria-hidden="true" />{tr("الرئيسية")}</Link>
                {redirectAttempted && (
                    <div data-testid="redirect-notice" className="bg-[var(--primary)]/10 border border-[var(--primary)]/30 text-[var(--primary-text)] rounded-2xl p-3 text-center font-arabic-body text-sm mb-4">
                        {tr("جاري تحويلك إلى المتجر...")} <a className="font-bold underline" href={resolveStoreUrl(platform)}>{tr("اضغط هنا إن لم يتم التحويل")}</a>
                    </div>
                )}

                <div className="text-center mb-8">
                    <div className="inline-flex items-center gap-2 bg-[var(--primary)]/10 text-[var(--primary-text)] rounded-full px-4 py-1.5 text-xs font-arabic font-bold mb-3">
                        <DownloadIcon className="w-3.5 h-3.5" /> {tr("التطبيق الرسمي")}
                    </div>
                    <h1 className="font-arabic font-black text-3xl sm:text-5xl text-[var(--text)] mb-2">{tr("حمّل التطبيق")}</h1>
                    <p className="font-arabic-body text-[var(--text-muted)] text-sm sm:text-base max-w-xl mx-auto">
                        {tr("تجربة أسرع، إشعارات فورية، ودردشة لحظية على جوالك")}
                    </p>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 sm:gap-5">
                    {stores.map((s) => (
                        <StoreCard key={s.key} store={s} />
                    ))}
                </div>

                <div className="mt-10 text-center">
                    <p className="font-arabic-body text-[var(--text-muted)] text-xs">
                        {tr("امسح الـ QR من كاميرا جوالك أو اضغط الزر مباشرة")}
                    </p>
                </div>
            </div>
        </div>
    );
}

function StoreCard({ store }) {
    const Icon = store.icon;
    const url = safeStoreUrl(getField(store, "url"));
    const available = !!url;

    return (
        <div
            data-testid={`store-card-${store.key}`}
            className={`relative bg-[var(--surface)] border ${available ? "border-[var(--border)]" : "border-dashed border-[var(--text-muted)]/40"} rounded-3xl p-5 flex flex-col items-center text-center ${!available ? "opacity-70" : ""}`}
        >
            {!available && (
                <span data-testid={`badge-soon-${store.key}`} className="absolute top-3 start-3 bg-[var(--warning)]/15 text-[var(--warning)] text-[11px] font-bold rounded-full px-2 py-0.5 font-arabic-body">
                    {tr("قريباً")}
                </span>
            )}

            <div className={`w-14 h-14 rounded-2xl bg-[var(--brand-black)] ${store.color} ${store.fg} flex items-center justify-center mb-3 shadow-lg`}>
                <Icon className="w-7 h-7" />
            </div>
            <div className="font-arabic font-black text-lg text-[var(--text)] leading-tight">{store.label}</div>
            <div className="font-latin text-xs text-[var(--text-muted)] mb-3">{store.sub}</div>

            <div className="bg-[var(--surface)] p-2 rounded-xl mb-3 shadow-sm border border-[var(--border)]" data-testid={`qr-${store.key}`}>
                {available ? (
                    <QRCodeSVG value={url} size={140} level="M" includeMargin={false} />
                ) : (
                    <div className="w-[140px] h-[140px] flex items-center justify-center text-[var(--text-muted)]">
                        <QrCode className="w-14 h-14 opacity-40" />
                    </div>
                )}
            </div>

            {available ? (
                <a
                    href={url}
                    target="_blank"
                    rel="noopener noreferrer"
                    data-testid={`btn-${store.key}`}
                    className="w-full bg-[var(--primary)] hover:bg-[var(--primary-hover)] text-[var(--primary-fg)] rounded-2xl py-2.5 font-arabic font-bold text-sm flex items-center justify-center gap-1.5 transition"
                >
                    <DownloadIcon className="w-4 h-4" /> {tr("تحميل")}
                </a>
            ) : (
                <button type="button"
                    disabled
                    data-testid={`btn-${store.key}-disabled`}
                    className="w-full bg-[var(--surface-elevated)] text-[var(--text-muted)] rounded-2xl py-2.5 font-arabic font-bold text-sm cursor-not-allowed"
                >
                    {tr("غير متاح حالياً")}
                </button>
            )}
        </div>
    );
}
