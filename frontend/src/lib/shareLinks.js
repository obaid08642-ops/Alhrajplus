// S5 social-deals share links: UTM conventions mirrored from
// backend/seo_s5.py (UTM_SOURCES/UTM_MEDIUMS). Manual sharing only —
// these build URLs/intents a person taps; nothing auto-posts.
export const UTM_SOURCES = [
    "whatsapp", "telegram", "x", "facebook", "instagram",
    "snapchat", "tiktok", "copy", "admin",
];
export const UTM_MEDIUMS = ["social", "share", "referral", "qr"];

const slug = (value, fallback) => {
    const out = String(value || "").trim().toLowerCase()
        .replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60);
    return out || fallback;
};

export function buildUtmUrl(url, { source, medium = "social",
                                    campaign = "deal", content } = {}) {
    if (!UTM_SOURCES.includes(source)) {
        throw new Error(`unknown utm_source: ${source}`);
    }
    if (!UTM_MEDIUMS.includes(medium)) {
        throw new Error(`unknown utm_medium: ${medium}`);
    }
    const parsed = new URL(url);
    if (!["http:", "https:"].includes(parsed.protocol)) {
        throw new Error("utm target must be an absolute http(s) URL");
    }
    parsed.searchParams.set("utm_source", source);
    parsed.searchParams.set("utm_medium", medium);
    parsed.searchParams.set("utm_campaign", slug(campaign, "deal"));
    if (content) parsed.searchParams.set("utm_content", slug(content, "listing"));
    return parsed.toString();
}

export function shareIntents(text, url) {
    const encText = encodeURIComponent(text);
    const encUrl = encodeURIComponent(url);
    return {
        whatsapp: `https://wa.me/?text=${encText}`,
        telegram: `https://t.me/share/url?url=${encUrl}&text=${encText}`,
        x: `https://twitter.com/intent/tweet?text=${encText}`,
        facebook: `https://www.facebook.com/sharer/sharer.php?u=${encUrl}`,
    };
}
