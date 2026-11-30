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
export default function SiteBanner() {
    const { lang } = useI18n();
    const [banner, setBanner] = useState(null);
    const [dismissed, setDismissed] = useState(false);

    useEffect(() => {
        let cancelled = false;
        api.get("/site/banner")
            .then(({ data }) => { if (!cancelled && data && (data.text_ar || data.text_en)) setBanner(data); })
            .catch(() => {});
        return () => { cancelled = true; };
    }, []);

    if (!banner || dismissed) return null;
    const text = lang === "ar" ? (banner.text_ar || banner.text_en) : (banner.text_en || banner.text_ar);
    if (!text) return null;
    const warning = banner.level === "warning";

    return (
        <div
            data-testid="site-banner"
            className={`w-full px-3 py-2 flex items-center justify-center gap-2 text-center text-xs sm:text-sm font-arabic-body ${warning ? "bg-amber-400 text-amber-950" : "bg-[var(--primary)] text-[var(--primary-fg)]"}`}
        >
            <Megaphone className="w-4 h-4 shrink-0" />
            {banner.url ? (
                <a href={banner.url} target="_blank" rel="noopener noreferrer" className="underline underline-offset-2 font-bold">{text}</a>
            ) : (
                <span className="font-bold">{text}</span>
            )}
            <button onClick={() => setDismissed(true)} className="shrink-0 opacity-80 hover:opacity-100" aria-label="close">
                <X className="w-4 h-4" />
            </button>
        </div>
    );
}
