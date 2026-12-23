import { useEffect, useState } from "react";
import api from "@/lib/api";
import { useI18n } from "@/contexts/I18nContext";
import { optimizeImage, buildSrcSet } from "@/lib/imageOptimizer";

// Ad link/iframe URLs come from admin-entered data, so they are not trusted
// markup: only http(s) and root-relative paths may reach href/src.
// javascript:/data:/vbscript: and protocol-relative //host values are
// dropped instead of rendering a clickable script URL or an off-site
// iframe the admin never typed as an absolute URL.
export function safeAdUrl(value) {
    if (typeof value !== "string") return null;
    const url = value.trim();
    if (!url || url.length > 2048 || /[\u0000-\u0020\u007f\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff\\]/.test(url)) return null;
    if (url.startsWith("/") && !url.startsWith("//")) return url;
    try {
        const parsed = new URL(url);
        return (parsed.protocol === "http:" || parsed.protocol === "https:") && !parsed.username && !parsed.password ? url : null;
    } catch {
        return null;
    }
}

function adIdPath(ad, action) {
    const id = ad?.id;
    if (typeof id === "number" && (!Number.isFinite(id) || id < 0)) return null;
    if (typeof id === "string" && (!id.trim() || id.length > 128)) return null;
    if (typeof id !== "string" && typeof id !== "number") return null;
    return `/ads/${encodeURIComponent(id)}/${action}`;
}

export default function AdSlot({ placement: rawPlacement, className: rawClassName = "" }) {
    const placement = typeof rawPlacement === "string" ? rawPlacement.slice(0, 64) : "";
    const className = typeof rawClassName === "string" ? rawClassName.slice(0, 200) : "";
    const { t } = useI18n();
    // Keyed by placement: switching placement must not keep showing (or
    // counting an impression for) the previous placement's ad while the
    // new request is in flight or after it fails.
    const [state, setState] = useState({ placement, ads: [] });
    const ads = state.placement === placement ? state.ads : [];

    useEffect(() => {
        let cancelled = false;
        api.get(`/ads`, { params: { placement } })
           .then(({ data }) => { if (!cancelled) setState({ placement, ads: Array.isArray(data) ? data : [] }); })
           .catch(() => { if (!cancelled) setState({ placement, ads: [] }); });
        return () => { cancelled = true; };
    }, [placement]);

    // Track impression once per ad render. IntersectionObserver would be nicer
    // but causes layout thrash on long pages; the simple "render = impression"
    // matches industry standard for above-the-fold inventory.
    useEffect(() => {
        if (!ads.length) return;
        const path = adIdPath(ads[0], "impression");
        if (path) api.post(path).catch(() => {});
    }, [ads]);

    const ad = ads[0];
    if (!ad || typeof ad !== "object" || Array.isArray(ad)) return null;
    const title = typeof ad.title === "string" ? ad.title.replace(/[\u0000-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g, "").slice(0, 200) : "";

    const onClickAd = () => {
        const path = adIdPath(ad, "click");
        if (path) api.post(path).catch(() => {});
    };

    // Iframe ad (e.g., Trip.com affiliate banner)
    const iframeUrl = ad.ad_type === "iframe" ? safeAdUrl(ad.iframe_url) : null;
    if (iframeUrl) {
        const dim = (value, fallback) => {
            const n = typeof value === "number" ? value : Number(value);
            return Number.isFinite(n) && n > 0 ? Math.min(2000, Math.round(n)) : fallback;
        };
        const w = dim(ad.iframe_width, 300);
        const h = dim(ad.iframe_height, 250);
        return (
            <div className={`my-6 ${className}`} data-testid={`ad-slot-${placement}`}>
                <div className="relative flex justify-center bg-[var(--surface-elevated)] rounded-2xl border border-[var(--border)] p-3 overflow-hidden">
                    <iframe
                        title={title || "Ad"}
                        src={iframeUrl}
                        width={w}
                        height={h}
                        scrolling="no"
                        loading="lazy"
                        referrerPolicy="no-referrer"
                        sandbox="allow-scripts allow-popups allow-popups-to-escape-sandbox"
                        frameBorder="0"
                        style={{ border: "none", maxWidth: "100%" }}
                    />
                    <span className="absolute top-2 start-2 bg-black/60 text-white text-[10px] font-bold px-2 py-0.5 rounded-full font-arabic z-10">{t("ad_label")}</span>
                </div>
            </div>
        );
    }

    // Image ad (default). A malformed payload without a string image URL
    // renders nothing instead of a broken <img> with an object src.
    if (!safeAdUrl(ad.image_url)) return null;
    const inner = (
        <div className="relative w-full overflow-hidden rounded-2xl border border-[var(--border)] bg-[var(--surface-elevated)] group">
            <img src={optimizeImage(ad.image_url, { w: 768 })} srcSet={buildSrcSet(ad.image_url, [320, 480, 768, 1024])} sizes="(max-width: 768px) 100vw, 768px" alt={title} loading="lazy" decoding="async" width={768} height={432} className="w-full h-full object-cover" />
            <span className="absolute top-2 start-2 bg-black/60 text-white text-[10px] font-bold px-2 py-0.5 rounded-full font-arabic">{t("ad_label")}</span>
        </div>
    );

    const linkUrl = safeAdUrl(ad.link_url);
    return (
        <div className={`my-6 ${className}`} data-testid={`ad-slot-${placement}`}>
            {linkUrl ? (
                <a href={linkUrl} target="_blank" rel="noopener noreferrer" onClick={onClickAd} className="block">{inner}</a>
            ) : inner}
        </div>
    );
}
