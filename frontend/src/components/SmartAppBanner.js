import { Icon, Button } from "../components/ui";
import { useState, useEffect, useRef } from "react";
import { tr } from "@/contexts/I18nContext";
import { detectPlatform, storeUrlFor } from "@/lib/platform";

/**
 * Smart App Banner — shown above the TopBar.
 * Platform → URL mapping:
 *   • iOS      → REACT_APP_APPSTORE_URL
 *   • Android  → REACT_APP_PLAYSTORE_URL
 *   • Huawei   → REACT_APP_APPGALLERY_URL
 *   • Desktop  → REACT_APP_LANDING_URL
 * If the env var for the detected platform is empty, the banner hides itself.
 * Dismiss persists in localStorage for 7 days.
 */
const STORAGE_KEY = "hp_app_banner_dismissed";
const SNOOZE_DAYS = 7;

// Store URLs come from build env; a malformed value must never become a
// script/data/protocol-relative link or navigation. Only http(s) or a
// same-site path may render/navigate (same rule as SiteBanner).
const UNSAFE_URL_CHARS = /[\u0000-\u0020\u007f-\u009f\u200e\u200f\u202a-\u202e\u2066-\u2069\ufeff\\]/;
const safeStoreUrl = (v) => {
    if (typeof v !== "string") return "";
    const url = v.trim();
    if (!url || url.length > 2048 || UNSAFE_URL_CHARS.test(url)) return "";
    if (/^\/(?![/])/.test(url)) return url;
    try {
        const parsed = new URL(url);
        // Embedded credentials (https://trusted@evil.example/) disguise
        // the real host; only plain http(s) store links may navigate.
        if ((parsed.protocol !== "https:" && parsed.protocol !== "http:")
            || parsed.username || parsed.password || !parsed.hostname) return "";
        return url;
    } catch { return ""; }
};
// A corrupt/future dismissal stamp must not snooze the banner for years:
// only a plain epoch-ms integer in the past, younger than the snooze
// window, counts as dismissed. Anything else shows the banner.
const isSnoozed = (raw, now) => {
    if (typeof raw !== "string" || !/^\d+$/.test(raw.trim())) return false;
    const dismissedAt = Number(raw.trim());
    return Number.isFinite(dismissedAt) && dismissedAt <= now
        && now - dismissedAt < SNOOZE_DAYS * 86400000;
};

export default function SmartAppBanner() {
    const [visible, setVisible] = useState(false);
    const [platform, setPlatform] = useState("unknown");
    const fallbackTimer = useRef(null);
    // A pending store fallback must not bounce the user after the banner
    // unmounts (route change) — clear it with the component.
    useEffect(() => () => {
        if (fallbackTimer.current) clearTimeout(fallbackTimer.current);
    }, []);

    useEffect(() => {
        const ua = navigator.userAgent || "";
        // Hide inside the actual native app (Expo ships a UA token).
        if (/ShaaryApp|Expo/i.test(ua)) return;
        setPlatform(detectPlatform());
        let dismissedRaw = "";
        try { dismissedRaw = localStorage.getItem(STORAGE_KEY) || ""; } catch (_) { /* blocked storage: show banner */ }
        if (isSnoozed(dismissedRaw, Date.now())) return;
        setVisible(true);
    }, []);

    const dismiss = (e) => {
        e?.stopPropagation();
        // Dismissing also cancels a pending store fallback: the user
        // explicitly closed the banner, so no delayed bounce may follow.
        if (fallbackTimer.current) { clearTimeout(fallbackTimer.current); fallbackTimer.current = null; }
        try { localStorage.setItem(STORAGE_KEY, String(Date.now())); } catch (_) { /* still hide below */ }
        setVisible(false);
    };

    // Try the universal deep-link first; if the app isn't installed we fall
    // back to the configured store URL after 1.2s. This mirrors the "Open
    // in App" buttons Twitter/Reddit show on shared links.
    const openApp = (e) => {
        e?.stopPropagation();
        const storeUrl = safeStoreUrl(storeUrlFor(platform));
        const path = window.location.pathname + window.location.search;
        const deepLink = `shaary:/${path}`;
        const start = Date.now();
        window.location.href = deepLink;
        if (fallbackTimer.current) clearTimeout(fallbackTimer.current);
        fallbackTimer.current = setTimeout(() => {
            fallbackTimer.current = null;
            // If the page is still visible (i.e. the app didn't take focus),
            // bounce the user to the store.
            if (document.visibilityState === "visible" && storeUrl) {
                window.location.href = storeUrl;
            }
            try { localStorage.setItem(STORAGE_KEY, String(start)); } catch (_) { /* snooze is best-effort */ }
        }, 1200);
    };

    const storeUrl = safeStoreUrl(storeUrlFor(platform));
    // Show banner even without a store URL — primary action is still "Open in App"
    // (deep-link try). Hide only on dismiss or non-mobile platforms.
    if (!visible || platform === "desktop" || platform === "unknown") return null;

    const ctaLabel =
        platform === "ios" ? tr("افتح في التطبيق")
            : platform === "android" ? tr("افتح في التطبيق")
                : platform === "huawei" ? tr("افتح في التطبيق")
                    : tr("اعرف المزيد");

    return (
        <div data-testid="smart-app-banner" className="relative bg-[var(--primary)] text-[var(--on-primary)] shadow-md">
            <div className="max-w-7xl mx-auto flex items-center gap-2 px-3 py-2 min-w-0 overflow-hidden">
                <div className="hidden min-[380px]:flex w-9 h-9 rounded-xl bg-[var(--media-overlay)] backdrop-blur items-center justify-center shrink-0">
                    <Icon name="smartphone" aria-hidden="true" className="w-5 h-5" />
                </div>
                <div className="flex-1 min-w-0">
                    <div className="font-arabic font-bold text-[14px] sm:text-sm truncate"><span className="inline-flex items-center gap-1.5"><Icon name="sparkles" aria-hidden="true" className="w-4 h-4 shrink-0" />{tr("تطبيق شاري — أسرع وأفضل")}</span></div>
                    <div className="font-arabic-body text-[12px] sm:text-xs text-[var(--on-primary)] truncate">{tr("إشعارات فورية، بحث أسرع، وتجربة متكاملة على جوالك")}</div>
                </div>
                <Button variant="secondary" size="sm" onClick={openApp} data-testid="app-banner-open" className="min-w-0 max-w-[46vw]" style={{ flexShrink: 1, minHeight: 48 }}>
                    <Icon name="download" aria-hidden="true" className="w-4 h-4 shrink-0" /> <span className="truncate">{ctaLabel}</span>
                </Button>
                {storeUrl && (
                    <a href={storeUrl} target="_blank" rel="noopener noreferrer" data-testid="app-banner-store" onClick={dismiss} className="hidden sm:inline-flex min-h-12 items-center px-2 shrink-0 underline text-[var(--on-primary)] text-[12px]">
                        {tr("تثبيت")}
                    </a>
                )}
                <Button variant="ghost" data-testid="app-banner-dismiss" onClick={dismiss} aria-label={tr("إغلاق")} style={{ flexShrink: 0, width: 48, height: 48, padding: 0, color: "var(--on-primary)", background: "var(--media-overlay)" }}>
                    <Icon name="close" aria-hidden="true" className="w-4 h-4" />
                </Button>
            </div>
        </div>
    );
}
