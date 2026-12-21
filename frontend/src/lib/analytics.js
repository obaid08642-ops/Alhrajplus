import api from "@/lib/api";

const VISITOR_KEY = "hp_visitor_id";
const SESSION_KEY = "hp_session_id";
const SESSION_STARTED_KEY = "hp_session_started_at";

function cleanString(value) {
    if (typeof value !== "string") return undefined;
    const trimmed = value.trim();
    return trimmed ? trimmed : undefined;
}

function randomId(prefix) {
    try {
        if (globalThis.crypto?.randomUUID) return `${prefix}_${globalThis.crypto.randomUUID()}`;
    } catch (_) {}
    return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 12)}`;
}

function getOrCreate(key, prefix) {
    try {
        let value = cleanString(localStorage.getItem(key));
        if (!value || value === "null" || value === "undefined") {
            value = randomId(prefix);
            localStorage.setItem(key, value);
        }
        return value;
    } catch (_) {
        return randomId(prefix);
    }
}

function getSessionStartedAt() {
    try {
        const now = Date.now();
        let value = Number(localStorage.getItem(SESSION_STARTED_KEY));
        if (!Number.isFinite(value) || value <= 0 || value > now) {
            value = now;
            localStorage.setItem(SESSION_STARTED_KEY, String(value));
        }
        return value;
    } catch (_) {
        return Date.now();
    }
}

function classifyDevice(width) {
    if (width <= 600) return "mobile";
    if (width <= 1024) return "tablet";
    return "desktop";
}

function classifyBrowser(ua) {
    if (typeof ua !== "string") return "Other";
    if (/Edg\//i.test(ua)) return "Edge";
    if (/Chrome\//i.test(ua) && !/Edg\//i.test(ua)) return "Chrome";
    if (/Firefox\//i.test(ua)) return "Firefox";
    if (/Safari\//i.test(ua) && !/Chrome\//i.test(ua)) return "Safari";
    return "Other";
}

function classifyOs(ua) {
    if (typeof ua !== "string") return "Other";
    if (/Android/i.test(ua)) return "Android";
    if (/iPhone|iPad|iPod/i.test(ua)) return "iOS";
    if (/Windows/i.test(ua)) return "Windows";
    if (/Mac OS X/i.test(ua)) return "macOS";
    if (/Linux/i.test(ua)) return "Linux";
    return "Other";
}

function getCampaignDetails() {
    try {
        const params = new URLSearchParams(window.location.search);
        return {
            source: cleanString(params.get("utm_source")) || cleanString(params.get("ref")) || cleanString(document.referrer) || undefined,
            campaign: cleanString(params.get("utm_campaign")) || cleanString(params.get("campaign")) || undefined,
        };
    } catch (_) {
        return {};
    }
}

function cleanDimension(value) {
    const number = Number(value);
    return Number.isFinite(number) && number > 0 ? number : 0;
}

function cleanListingId(value) {
    if (typeof value === "number" && Number.isFinite(value)) return value;
    return cleanString(value);
}

export function getAnalyticsIds() {
    return {
        visitor_id: getOrCreate(VISITOR_KEY, "v"),
        session_id: getOrCreate(SESSION_KEY, "s"),
    };
}

export function trackEvent(event, details = {}) {
    // Analytics must never block navigation or surface errors to the user.
    try {
        if (typeof window === "undefined") return;
        const eventName = cleanString(event);
        if (!eventName) return;
        const safeDetails = details && typeof details === "object" && !Array.isArray(details) ? details : {};
        const ua = typeof navigator !== "undefined" && typeof navigator.userAgent === "string" ? navigator.userAgent : "";
        const width = cleanDimension(window.innerWidth);
        const height = cleanDimension(window.innerHeight);
        const campaign = getCampaignDetails();
        const duration = safeDetails.duration_ms;
        const payload = {
            event: eventName,
            visitor_id: getOrCreate(VISITOR_KEY, "v"),
            session_id: getOrCreate(SESSION_KEY, "s"),
            path: cleanString(window.location?.pathname),
            category: cleanString(safeDetails.category),
            listing_id: cleanListingId(safeDetails.listing_id),
            country_code: cleanString(safeDetails.country_code),
            device_type: classifyDevice(width),
            os: classifyOs(ua),
            browser: classifyBrowser(ua),
            source: cleanString(safeDetails.source) || campaign.source,
            campaign: cleanString(safeDetails.campaign) || campaign.campaign,
            referrer: cleanString(typeof document !== "undefined" ? document.referrer : undefined),
            duration_ms: typeof duration === "number" && Number.isFinite(duration) && duration >= 0
                ? duration
                : Math.max(0, Date.now() - getSessionStartedAt()),
            screen_width: width,
            screen_height: height,
        };
        Promise.resolve(api.post("/analytics/events", payload)).catch(() => {});
    } catch (_) {}
}

export function trackSessionHeartbeat() {
    trackEvent("session_heartbeat");
}

export function resetAnalyticsSession() {
    try {
        localStorage.removeItem(SESSION_KEY);
        localStorage.removeItem(SESSION_STARTED_KEY);
    } catch (_) {}
}
