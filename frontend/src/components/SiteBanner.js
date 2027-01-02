import { useEffect, useState } from "react";
import api from "@/lib/api";
import { tr, useI18n } from "@/contexts/I18nContext";
import { useCountry } from "@/contexts/CountryContext";
import { Icon } from "../components/ui";

/**
 * Admin-controlled announcement / maintenance banner (controls pack).
 * Content comes from GET /site/banner, which returns {} when the banner
 * is disabled in the admin panel — so this renders nothing by default.
 * Dismissal is per-session only: a maintenance notice should come back
 * on the next visit until the admin turns it off.
 */
// The banner payload is server/admin-controlled, but a malformed value must
// never take the whole page down: an object text crashes React rendering,
// and a javascript:/data: url would turn the announcement into a script
// link. Only non-blank string copy and http(s)/same-site path urls render;
// anything else degrades to plain text or no banner.
const CONTROL_OR_BIDI = /[\u0000-\u001f\u007f-\u009f\u200e\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g;
const safeText = (v) => {
    if (typeof v !== "string") return "";
    // Admin copy is display-only: strip control/bidi spoofing characters
    // and cap the length so a malformed payload cannot flood every page.
    return v.replace(CONTROL_OR_BIDI, " ").replace(/\s+/g, " ").trim().slice(0, 300).trim();
};
const safeUrl = (v) => {
    if (typeof v !== "string") return "";
    const url = v.trim();
    if (!url || url.length > 2048 || /[\s\\\u0000-\u001f\u007f-\u009f\u200e\u200f\u202a-\u202e\u2066-\u2069\ufeff]/.test(url)) return "";
    // Reject embedded credentials (https://trusted@evil.example/) — the
    // visible host must be the real host.
    if (/^https?:\/\/[^/@?#]+(?::\d+)?(?:[/?#]|$)/i.test(url)) return url;
    if (/^\/(?![/\\])[^\s]*$/.test(url)) return url;
    return "";
};

export default function SiteBanner() {
    const { lang } = useI18n();
    const { country } = useCountry();
    const [banner, setBanner] = useState(null);
    const [dismissed, setDismissed] = useState(false);

    // Refetch per browsing country: the banner is country-scoped
    // server-side, and this shell component survives a country
    // switch, so a mount-only fetch pinned the previous country's
    // notice (or hid the new country's) until reload. Dismissal
    // resets with the country: it was for that country's notice.
    useEffect(() => {
        let cancelled = false;
        setBanner(null);
        setDismissed(false);
        try {
            api.get("/site/banner")
                .then((res) => {
                    const data = res && typeof res === "object" ? res.data : null;
                    if (!cancelled && data && typeof data === "object" && !Array.isArray(data)
                        && (safeText(data.text_ar) || safeText(data.text_en))) setBanner(data);
                })
                .catch(() => {});
        } catch { /* a synchronous api failure must not break the page */ }
        return () => { cancelled = true; };
    }, [country]);

    if (!banner || dismissed) return null;
    const text = lang === "ar"
        ? (safeText(banner.text_ar) || safeText(banner.text_en))
        : (safeText(banner.text_en) || safeText(banner.text_ar));
    if (!text) return null;
    // Server/panel accept info|warning|success|danger|error; every
    // level must render as itself (a danger maintenance notice shown
    // in info colours reads as a promotion). Unknown -> info.
    const level = ["warning", "success", "danger", "error"].includes(banner.level)
        ? banner.level : "info";
    const warning = level === "warning" || level === "danger" || level === "error";
    const levelCls = {
        info: "bg-[var(--primary)] text-[var(--primary-fg)]",
        warning: "bg-[var(--warning)] text-[var(--on-warning)]",
        success: "bg-[var(--success)] text-[var(--on-success)]",
        danger: "bg-[var(--danger)] text-[var(--on-danger)]",
        error: "bg-[var(--danger)] text-[var(--on-danger)]",
    }[level];
    const url = safeUrl(banner.url);
    const external = /^https?:\/\//i.test(url);

    return (
        <div
            role={warning ? "alert" : "status"}
            data-testid="site-banner"
            className={`w-full px-3 py-2 flex items-center justify-center gap-2 text-center text-xs sm:text-sm font-arabic-body ${levelCls}`}
        >
            <Icon name="megaphone" aria-hidden="true" className="w-4 h-4 shrink-0" />
            {url ? (
                <a href={url} {...(external ? { target: "_blank", rel: "noopener noreferrer" } : {})} className="underline underline-offset-2 font-bold inline-flex items-center min-h-12">{text}</a>
            ) : (
                <span className="font-bold">{text}</span>
            )}
            <button type="button" onClick={() => setDismissed(true)} className="shrink-0 opacity-80 hover:opacity-100 inline-flex items-center justify-center min-w-12 min-h-12" aria-label={tr("إغلاق")}>
                <Icon name="close" aria-hidden="true" className="w-4 h-4" />
            </button>
        </div>
    );
}
