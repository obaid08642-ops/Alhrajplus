import { useEffect, useState } from "react";
import api from "@/lib/api";
import { useI18n } from "@/contexts/I18nContext";
import { Megaphone, X } from "lucide-react";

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
const safeText = (v) => (typeof v === "string" && v.trim() ? v : "");
const safeUrl = (v) => {
    if (typeof v !== "string") return "";
    const url = v.trim();
    if (/^https?:\/\/[^\s]+$/i.test(url)) return url;
    if (/^\/(?![/\\])[^\s]*$/.test(url)) return url;
    return "";
};

export default function SiteBanner() {
    const { lang } = useI18n();
    const [banner, setBanner] = useState(null);
    const [dismissed, setDismissed] = useState(false);

    useEffect(() => {
        let cancelled = false;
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
    }, []);

    if (!banner || dismissed) return null;
    const text = lang === "ar"
        ? (safeText(banner.text_ar) || safeText(banner.text_en))
        : (safeText(banner.text_en) || safeText(banner.text_ar));
    if (!text) return null;
    const warning = banner.level === "warning";
    const url = safeUrl(banner.url);

    return (
        <div
            data-testid="site-banner"
            className={`w-full px-3 py-2 flex items-center justify-center gap-2 text-center text-xs sm:text-sm font-arabic-body ${warning ? "bg-amber-400 text-amber-950" : "bg-[var(--primary)] text-[var(--primary-fg)]"}`}
        >
            <Megaphone className="w-4 h-4 shrink-0" />
            {url ? (
                <a href={url} target="_blank" rel="noopener noreferrer" className="underline underline-offset-2 font-bold">{text}</a>
            ) : (
                <span className="font-bold">{text}</span>
            )}
            <button type="button" onClick={() => setDismissed(true)} className="shrink-0 opacity-80 hover:opacity-100" aria-label="close">
                <X className="w-4 h-4" />
            </button>
        </div>
    );
}
