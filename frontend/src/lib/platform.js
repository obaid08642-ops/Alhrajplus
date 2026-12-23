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

function boundedString(value) {
    return typeof value === "string" && value
        ? value.slice(0, MAX_UA_CHARS)
        : "";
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
    if (/iPad|iPhone|iPod/.test(ua) && !msStream) return "ios";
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
        || /[\u0000-\u0020\u007f\\]/.test(value)) return "";
    if (value.startsWith("/") && !value.startsWith("//")) return value;
    try {
        const parsed = new URL(value);
        if (!["https:", "http:", "itms-apps:", "market:"]
            .includes(parsed.protocol)) return "";
        if ((parsed.protocol === "https:" || parsed.protocol === "http:")
            && !parsed.hostname) return "";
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
    if (typeof platform !== "string" || platform.length > 32
        || !Object.prototype.hasOwnProperty.call(map, platform)) return "";
    return map[platform] || "";
}

// Frozen: one consumer mutating this shared object must not be able to
// repoint every store CTA in the app at a different destination.
export const STORE_URLS = Object.freeze({
    appstore: envValue("REACT_APP_APPSTORE_URL"),
    playstore: envValue("REACT_APP_PLAYSTORE_URL"),
    appgallery: envValue("REACT_APP_APPGALLERY_URL"),
    landing: envValue("REACT_APP_LANDING_URL"),
});
