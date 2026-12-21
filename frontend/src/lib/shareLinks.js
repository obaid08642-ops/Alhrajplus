// S5 social-deals share links: UTM conventions mirrored from
// backend/seo_s5.py (UTM_SOURCES/UTM_MEDIUMS). Manual sharing only —
// these build URLs/intents a person taps; nothing auto-posts.
export const UTM_SOURCES = [
    "whatsapp", "telegram", "x", "facebook", "instagram",
    "snapchat", "tiktok", "copy", "admin",
];
export const UTM_MEDIUMS = ["social", "share", "referral", "qr"];

const slug = (value, fallback) => {
    // Only real strings slugify: an object campaign became
    // "object-object" and true became "true" in shared UTM links.
    if (typeof value !== "string") return fallback;
    const out = value.trim().toLowerCase()
        .replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "")
        .slice(0, 60).replace(/-+$/g, "");
    return out || fallback;
};

// encodeURIComponent throws URIError on a lone surrogate (truncated
// emoji in a listing title); replace unpaired halves, keep pairs.
const safeEncode = (value) => {
    let clean = "";
    for (let i = 0; i < value.length; i += 1) {
        const code = value.charCodeAt(i);
        if (code >= 0xd800 && code <= 0xdbff) {
            const next = value.charCodeAt(i + 1);
            if (next >= 0xdc00 && next <= 0xdfff) {
                clean += value[i] + value[i + 1];
                i += 1;
            } else {
                clean += "\ufffd";
            }
        } else if (code >= 0xdc00 && code <= 0xdfff) {
            clean += "\ufffd";
        } else {
            clean += value[i];
        }
    }
    return encodeURIComponent(clean);
};

// Same target contract as buildUtmUrl: only absolute http(s) URLs are
// shared; null/object/javascript: values must not reach recipients
// as the literal text "null"/"[object Object]"/a script scheme.
const shareableUrl = (value) => {
    if (typeof value !== "string" || !value) return "";
    try {
        const parsed = new URL(value);
        return ["http:", "https:"].includes(parsed.protocol) ? value : "";
    } catch (_) {
        return "";
    }
};

export function buildUtmUrl(url, options) {
    const { source, medium = "social", campaign = "deal", content } =
        (options && typeof options === "object" ? options : {});
    if (!UTM_SOURCES.includes(source)) {
        throw new Error(`unknown utm_source: ${source}`);
    }
    if (!UTM_MEDIUMS.includes(medium)) {
        throw new Error(`unknown utm_medium: ${medium}`);
    }
    if (typeof url !== "string" || !url) {
        throw new Error("utm target must be an absolute http(s) URL");
    }
    const parsed = new URL(url);
    if (!["http:", "https:"].includes(parsed.protocol)) {
        throw new Error("utm target must be an absolute http(s) URL");
    }
    parsed.searchParams.set("utm_source", source);
    parsed.searchParams.set("utm_medium", medium);
    parsed.searchParams.set("utm_campaign", slug(campaign, "deal"));
    if (typeof content === "string" && content) {
        parsed.searchParams.set("utm_content", slug(content, "listing"));
    }
    return parsed.toString();
}

export function shareIntents(text, url) {
    const safeText = typeof text === "string" ? text : "";
    const safeUrl = shareableUrl(url);
    const encText = safeEncode(safeText);
    const encUrl = safeEncode(safeUrl);
    // WhatsApp has no separate url param and X only attaches the link
    // via &url= — without these the recipient gets the title alone
    // and no link back to the page being shared.
    const encTextWithUrl = safeEncode(safeUrl ? `${safeText} ${safeUrl}` : safeText);
    return {
        whatsapp: `https://wa.me/?text=${encTextWithUrl}`,
        telegram: `https://t.me/share/url?url=${encUrl}&text=${encText}`,
        x: `https://twitter.com/intent/tweet?text=${encText}&url=${encUrl}`,
        facebook: `https://www.facebook.com/sharer/sharer.php?u=${encUrl}`,
    };
}
