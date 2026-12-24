// Shared platform detection used by SmartAppBanner + DownloadPage.
// Returns one of: "ios" | "android" | "huawei" | "desktop" | "unknown".
//
// Huawei detection notes:
// - HMS / EMUI devices report "HMSCore" or "HuaweiBrowser" in UA.
// - Older Huawei devices still run Android UA — we treat them as Huawei ONLY
//   when an HMS marker is present, otherwise they remain "android".
const MAX_UA_CHARS = 4096;
const MAX_STORE_URL_CHARS = 2048;

function safeRead(obj, key) {
    try {
        return obj == null ? undefined : obj[key];
    } catch (_) {
        return undefined;
    }
}

const INVISIBLE_CHARS = /[\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g;
const INVISIBLE_TEST = /[\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/;

function boundedString(value) {
    return typeof value === "string" && value
        ? value.slice(0, MAX_UA_CHARS).replace(INVISIBLE_CHARS, "")
        : "";
}

// A real hostname only: no empty labels ("example..com"), no
// underscore or hyphen-edge labels a URL parser happily accepts.
function validHostname(host) {
    if (!host || host.length > 253) return false;
    if (host.includes(":")) return true; // IPv6 literal
    return host.split(".").every((label) => label.length >= 1
        && label.length <= 63
        && /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(label));
}

export function detectPlatform() {
    let nav;
    try {
        nav = typeof navigator === "undefined" ? undefined : navigator;
    } catch (_) {
        return "unknown";
    }
    if (!nav) return "unknown";
    const ua = boundedString(safeRead(nav, "userAgent"))
        || boundedString(safeRead(nav, "vendor"));
    let msStream;
    try {
        msStream = typeof window === "undefined"
            ? undefined
            : safeRead(window, "MSStream");
    } catch (_) {
        msStream = undefined;
    }
    if (!ua) return "unknown";
    if (/iPad|iPhone|iPod/.test(ua) && !msStream) return "ios";
    const touchPoints = safeRead(nav, "maxTouchPoints");
    if (/Macintosh/.test(ua) && typeof touchPoints === "number"
        && Number.isFinite(touchPoints) && touchPoints > 1) return "ios";
    if (/HMSCore|HuaweiBrowser|; HUAWEI|; HONOR/i.test(ua)) return "huawei";
    if (/android/i.test(ua)) return "android";
    return "desktop";
}

// A store/landing URL is only ever handed to an href. Build-time env is
// trusted, but a malformed value (whitespace/control characters, a
// javascript:/data: scheme, an unbounded string) must degrade to "" so
// callers hide the CTA instead of rendering an unsafe or broken link.
function safeStoreUrl(raw) {
    if (typeof raw !== "string") return "";
    const value = raw.trim();
    if (!value || value.length > MAX_STORE_URL_CHARS
        || /[\u0000-\u0020\u007f\\]/.test(value)
        || INVISIBLE_TEST.test(value)) return "";
    if (value.startsWith("/") && !value.startsWith("//")) return value;
    try {
        const parsed = new URL(value);
        if (!["https:", "http:", "itms-apps:", "market:"]
            .includes(parsed.protocol)) return "";
        if (parsed.protocol === "https:" || parsed.protocol === "http:") {
            if (!validHostname(parsed.hostname.toLowerCase())
                || parsed.username || parsed.password
                || parsed.port === "0") return "";
        }
        return value;
    } catch (_) {
        return "";
    }
}

function envValue(key) {
    try {
        return safeStoreUrl(safeRead(process.env, key));
    } catch (_) {
        return "";
    }
}

// Resolve the right store URL for the detected platform.
// Returns "" if the matching ENV variable is empty so callers can hide the
// CTA gracefully (no broken links).
export function storeUrlFor(platform) {
    const map = {
        ios: envValue("REACT_APP_APPSTORE_URL"),
        android: envValue("REACT_APP_PLAYSTORE_URL"),
        huawei: envValue("REACT_APP_APPGALLERY_URL"),
        desktop: envValue("REACT_APP_LANDING_URL"),
    };
    // Own keys only: map["constructor"]/"toString"/"__proto__" would
    // otherwise return inherited functions/objects as a "store URL".
    if (typeof platform !== "string" || platform.length > 32) return "";
    const key = platform.replace(INVISIBLE_CHARS, "").trim().toLowerCase();
    if (!Object.prototype.hasOwnProperty.call(map, key)) return "";
    return map[key] || "";
}

// Frozen: one consumer mutating this shared object must not be able to
// repoint every store CTA in the app at a different destination.
export const STORE_URLS = Object.freeze({
    appstore: envValue("REACT_APP_APPSTORE_URL"),
    playstore: envValue("REACT_APP_PLAYSTORE_URL"),
    appgallery: envValue("REACT_APP_APPGALLERY_URL"),
    landing: envValue("REACT_APP_LANDING_URL"),
});
