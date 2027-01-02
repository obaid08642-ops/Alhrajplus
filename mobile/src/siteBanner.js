// Admin announcement / maintenance banner payload hygiene, mirroring
// web SiteBanner exactly: GET /site/banner returns {} when disabled.
// Server/admin copy is display-only -- strip control/bidi spoofing
// characters, cap length, and only http(s) (no embedded credentials)
// or same-site path urls may become a tappable link. Anything else
// degrades to plain text or no banner, never a crash or script link.
const CONTROL_OR_BIDI = /[\u0000-\u001f\u007f-\u009f\u200e\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g;

export function safeBannerText(v) {
    if (typeof v !== "string") return "";
    return v.replace(CONTROL_OR_BIDI, " ").replace(/\s+/g, " ")
        .trim().slice(0, 300).trim();
}

export function safeBannerUrl(v) {
    if (typeof v !== "string") return "";
    const url = v.trim();
    if (!url || url.length > 2048
        || /[\s\\\u0000-\u001f\u007f-\u009f\u200e\u200f\u202a-\u202e\u2066-\u2069\ufeff]/.test(url)) return "";
    // Reject embedded credentials (https://trusted@evil.example/).
    if (/^https?:\/\/[^/@?#]+(?::\d+)?(?:[/?#]|$)/i.test(url)) return url;
    if (/^\/(?![/\\])[^\s]*$/.test(url)) return url;
    return "";
}

// Returns null when there is nothing honest to show.
export function normalizeSiteBanner(data, lang) {
    if (!data || typeof data !== "object" || Array.isArray(data)) return null;
    const ar = safeBannerText(data.text_ar);
    const en = safeBannerText(data.text_en);
    const text = lang === "ar" ? (ar || en) : (en || ar);
    if (!text) return null;
    // Every server level renders as itself (web parity): danger/error
    // are alerts in danger colours, not info. Unknown -> info.
    const level = ["warning", "success", "danger", "error"].includes(data.level)
        ? data.level : "info";
    return {
        text,
        level,
        warning: level === "warning" || level === "danger" || level === "error",
        url: safeBannerUrl(data.url),
    };
}
