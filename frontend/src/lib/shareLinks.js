// S5 social-deals share links: UTM conventions mirrored from
// backend/seo_s5.py (UTM_SOURCES/UTM_MEDIUMS). Manual sharing only —
// these build URLs/intents a person taps; nothing auto-posts.
export const UTM_SOURCES = [
    "whatsapp", "telegram", "x", "facebook", "instagram",
    "snapchat", "tiktok", "copy", "admin",
];
export const UTM_MEDIUMS = ["social", "share", "referral", "qr"];

// Caps (chars): a listing title/URL is short; anything beyond these is
// malformed or hostile and must not be scanned, encoded and retained in
// four share intents at full size.
const MAX_SHARE_TEXT = 2000;
const MAX_SHARE_URL = 4096;
const MAX_SLUG_SCAN = 512;
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;

const slug = (value, fallback) => {
    // Only real strings slugify: an object campaign became
    // "object-object" and true became "true" in shared UTM links.
    if (typeof value !== "string") return fallback;
    // Bound the scan before trim/lowercase/regex: the slug itself is
    // capped at 60 chars below, so scanning megabytes first is waste.
    const out = value.slice(0, MAX_SLUG_SCAN).trim().toLowerCase()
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
    if (typeof value !== "string" || !value || value.length > MAX_SHARE_URL) return "";
    if (CONTROL_CHARS.test(value)) return "";
    try {
        const parsed = new URL(value);
        return ["http:", "https:"].includes(parsed.protocol) ? value : "";
    } catch (_) {
        return "";
    }
};

// Guarded field read: a throwing options getter must surface as the
// normal validation error below, not crash the share action; and an
// unknown source/medium is only echoed into the error when it is a short
// clean string (a huge or hostile value must not bloat/forge the message).
const readOption = (options, field) => {
    try {
        return options[field];
    } catch (_) {
        return undefined;
    }
};
const label = (value) =>
    typeof value === "string" && value.length <= 64 && !CONTROL_CHARS.test(value)
        ? `: ${value}`
        : "";

export function buildUtmUrl(url, options) {
    const opts = options && typeof options === "object" ? options : {};
    const source = readOption(opts, "source");
    const rawMedium = readOption(opts, "medium");
    const medium = rawMedium === undefined ? "social" : rawMedium;
    const rawCampaign = readOption(opts, "campaign");
    const campaign = rawCampaign === undefined ? "deal" : rawCampaign;
    const content = readOption(opts, "content");
    if (!UTM_SOURCES.includes(source)) {
        throw new Error(`unknown utm_source${label(source)}`);
    }
    if (!UTM_MEDIUMS.includes(medium)) {
        throw new Error(`unknown utm_medium${label(medium)}`);
    }
    if (typeof url !== "string" || !url || url.length > MAX_SHARE_URL || CONTROL_CHARS.test(url)) {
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
    const safeText = typeof text === "string" ? text.slice(0, MAX_SHARE_TEXT) : "";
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
