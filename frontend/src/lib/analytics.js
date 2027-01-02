import api from "@/lib/api";

const CONSENT_KEY = "hp_analytics_consent";
const VISITOR_KEY = "hp_visitor_id";
const SESSION_KEY = "hp_session_id";
const SESSION_STARTED_KEY = "hp_session_started_at";

// Every string that reaches the payload (or is trusted back out of
// localStorage) is bounded and stripped of control characters: a
// poisoned stored id, a multi-megabyte referrer/utm value or an event
// name with embedded newlines must never bloat or forge log lines on
// every single event. Valid values pass through unchanged.
const MAX_EVENT_LENGTH = 128;
const MAX_FIELD_LENGTH = 256;
const MAX_URL_LENGTH = 512;
const MAX_SEARCH_LENGTH = 4096;
const MAX_UA_LENGTH = 1024;
const MAX_DIMENSION = 100000;
const MAX_DURATION_MS = 30 * 24 * 60 * 60 * 1000; // 30 days
const ID_PATTERN = /^[vs]_[A-Za-z0-9_-]{1,128}$/;
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/g;

function cleanString(value, maxLength = MAX_FIELD_LENGTH) {
    if (typeof value !== "string") return undefined;
    const cleaned = value.replace(CONTROL_CHARS, "").trim().slice(0, maxLength);
    return cleaned ? cleaned : undefined;
}

// One throwing getter (details, window, navigator, document) must not
// lose the whole event: each field is read in isolation.
function readField(source, key) {
    try {
        return source == null ? undefined : source[key];
    } catch (_) {
        return undefined;
    }
}

function randomId(prefix) {
    try {
        const uuid = globalThis.crypto?.randomUUID?.();
        if (typeof uuid === "string" && uuid) return `${prefix}_${uuid.slice(0, 64)}`;
    } catch (_) {}
    return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 12)}`;
}

// When storage is unavailable (private mode, quota, disabled cookies)
// ids used to be re-randomised on every call, fragmenting one visit
// into many visitors/sessions. Cache the fallback for the page life;
// storage is still re-read first whenever it answers.
const memoryFallback = Object.create(null);

function getOrCreate(key, prefix) {
    let stored;
    try {
        stored = localStorage.getItem(key);
    } catch (_) {
        stored = undefined;
    }
    if (typeof stored === "string" && ID_PATTERN.test(stored.trim())) {
        return stored.trim();
    }
    // Missing/corrupt/oversized stored value: reuse the in-memory id
    // if one was already minted this page, otherwise mint one.
    const value = memoryFallback[key] || randomId(prefix);
    try {
        localStorage.setItem(key, value);
        delete memoryFallback[key];
    } catch (_) {
        memoryFallback[key] = value;
    }
    return value;
}

function getSessionStartedAt() {
    const now = Date.now();
    let value;
    try {
        value = Number(localStorage.getItem(SESSION_STARTED_KEY));
    } catch (_) {
        value = NaN;
    }
    // A start time in the future, non-positive, or older than the
    // maximum session age would fabricate an absurd duration_ms.
    if (!Number.isFinite(value) || value <= 0 || value > now || now - value > MAX_DURATION_MS) {
        value = memoryFallback[SESSION_STARTED_KEY];
        if (!Number.isFinite(value) || value <= 0 || value > now || now - value > MAX_DURATION_MS) {
            value = now;
        }
        try {
            localStorage.setItem(SESSION_STARTED_KEY, String(Math.floor(value)));
            delete memoryFallback[SESSION_STARTED_KEY];
        } catch (_) {
            memoryFallback[SESSION_STARTED_KEY] = value;
        }
    }
    return Math.floor(value);
}

function classifyDevice(width) {
    if (width <= 600) return "mobile";
    if (width <= 1024) return "tablet";
    return "desktop";
}

function classifyBrowser(ua) {
    if (typeof ua !== "string") return "Other";
    const bounded = ua.slice(0, MAX_UA_LENGTH);
    if (/Edg\//i.test(bounded)) return "Edge";
    if (/Chrome\//i.test(bounded) && !/Edg\//i.test(bounded)) return "Chrome";
    if (/Firefox\//i.test(bounded)) return "Firefox";
    if (/Safari\//i.test(bounded) && !/Chrome\//i.test(bounded)) return "Safari";
    return "Other";
}

function classifyOs(ua) {
    if (typeof ua !== "string") return "Other";
    const bounded = ua.slice(0, MAX_UA_LENGTH);
    if (/Android/i.test(bounded)) return "Android";
    if (/iPhone|iPad|iPod/i.test(bounded)) return "iOS";
    if (/Windows/i.test(bounded)) return "Windows";
    if (/Mac OS X/i.test(bounded)) return "macOS";
    if (/Linux/i.test(bounded)) return "Linux";
    return "Other";
}

function getCampaignDetails() {
    try {
        const search = readField(readField(window, "location"), "search");
        const params = new URLSearchParams(
            typeof search === "string" ? search.slice(0, MAX_SEARCH_LENGTH) : ""
        );
        const referrer = typeof document !== "undefined"
            ? cleanString(readField(document, "referrer"), MAX_URL_LENGTH)
            : undefined;
        return {
            source: cleanString(params.get("utm_source")) || cleanString(params.get("ref")) || referrer || undefined,
            campaign: cleanString(params.get("utm_campaign")) || cleanString(params.get("campaign")) || undefined,
        };
    } catch (_) {
        return {};
    }
}

function cleanDimension(value) {
    // Only real numbers / numeric strings count; booleans and objects
    // used to coerce to 1 / NaN-shaped junk. Bounded and integral.
    const number = typeof value === "number" ? value
        : (typeof value === "string" && value.trim() ? Number(value) : NaN);
    return Number.isFinite(number) && number > 0
        ? Math.min(MAX_DIMENSION, Math.floor(number))
        : 0;
}

function cleanListingId(value) {
    if (typeof value === "number") {
        return Number.isSafeInteger(value) && value > 0 ? value : undefined;
    }
    return cleanString(value, 128);
}

function cleanCountryCode(value) {
    const cleaned = cleanString(value, 16);
    if (!cleaned) return undefined;
    return /^[A-Za-z]{2}$/.test(cleaned) ? cleaned.toUpperCase() : cleaned;
}

function cleanDuration(value) {
    return typeof value === "number" && Number.isFinite(value) && value >= 0
        ? Math.min(MAX_DURATION_MS, Math.floor(value))
        : undefined;
}

// Consent gate (S25 U-068, S28): first-party events here; GA/PostHog in
// public/index.html load only after the same consent, session recording
// disabled. Nothing third-party may load before consent. Until the visitor grants, no event is sent and no visitor/
// session id is minted or persisted. Denying (or withdrawing) deletes
// any ids minted under an earlier grant. Server retention for
// analytics_events is 180 days (cron cleanupDb).
export function getAnalyticsConsent() {
    try {
        const value = localStorage.getItem(CONSENT_KEY);
        return value === "granted" || value === "denied" ? value : null;
    } catch (_) {
        return null;
    }
}

// Batched delivery (request budget 2027-01-01): events queue and
// flush every 30s, at 20 events, or when the tab hides — one POST
// { events: [...] } instead of one POST per event. session_end
// flushes immediately so a hiding tab never strands it in the queue.
const ANALYTICS_FLUSH_MS = 30000; // was 10s: hide/session_end still flush at once
const ANALYTICS_BATCH_MAX = 20;
const analyticsQueue = [];
let analyticsTimer = null;
let analyticsHideHooked = false;

export function flushAnalyticsQueue() {
    if (analyticsTimer) { clearTimeout(analyticsTimer); analyticsTimer = null; }
    if (!analyticsQueue.length) return;
    if (getAnalyticsConsent() !== "granted") {
        analyticsQueue.length = 0;
        return;
    }
    while (analyticsQueue.length) {
        const events = analyticsQueue.splice(0, ANALYTICS_BATCH_MAX);
        try {
            const result = api.post("/analytics/events", { events });
            Promise.resolve(result).catch(() => {});
        } catch (_) { /* analytics must never surface errors */ }
    }
}

function enqueueAnalyticsEvent(payload) {
    analyticsQueue.push(payload);
    if (!analyticsHideHooked && typeof document !== "undefined") {
        analyticsHideHooked = true;
        try {
            document.addEventListener("visibilitychange", () => {
                if (document.hidden) flushAnalyticsQueue();
            });
            window.addEventListener("pagehide", flushAnalyticsQueue);
        } catch (_) {}
    }
    if (payload.event === "session_end"
        || analyticsQueue.length >= ANALYTICS_BATCH_MAX) {
        flushAnalyticsQueue();
        return;
    }
    if (!analyticsTimer) {
        analyticsTimer = setTimeout(flushAnalyticsQueue, ANALYTICS_FLUSH_MS);
        if (analyticsTimer && typeof analyticsTimer.unref === "function") {
            analyticsTimer.unref();
        }
    }
}

export function setAnalyticsConsent(granted) {
    try {
        localStorage.setItem(CONSENT_KEY, granted ? "granted" : "denied");
    } catch (_) {}
    if (!granted) {
        // Queued-but-unsent events die with the consent withdrawal.
        analyticsQueue.length = 0;
        if (analyticsTimer) { clearTimeout(analyticsTimer); analyticsTimer = null; }
        delete memoryFallback[VISITOR_KEY];
        delete memoryFallback[SESSION_KEY];
        delete memoryFallback[SESSION_STARTED_KEY];
        try {
            localStorage.removeItem(VISITOR_KEY);
            localStorage.removeItem(SESSION_KEY);
            localStorage.removeItem(SESSION_STARTED_KEY);
        } catch (_) {}
    }
    try {
        window.dispatchEvent(new CustomEvent("hp-analytics-consent", {
            detail: { granted: !!granted },
        }));
    } catch (_) {}
}

export function getAnalyticsIds() {
    if (getAnalyticsConsent() !== "granted") {
        return Object.freeze({ visitor_id: undefined, session_id: undefined });
    }
    return Object.freeze({
        visitor_id: getOrCreate(VISITOR_KEY, "v"),
        session_id: getOrCreate(SESSION_KEY, "s"),
    });
}

export function trackEvent(event, details = {}) {
    // Analytics must never block navigation or surface errors to the user.
    try {
        if (typeof window === "undefined") return;
        if (getAnalyticsConsent() !== "granted") return;
        const eventName = cleanString(event, MAX_EVENT_LENGTH);
        if (!eventName) return;
        const safeDetails = details && typeof details === "object" && !Array.isArray(details) ? details : {};
        const rawUa = typeof navigator !== "undefined" ? readField(navigator, "userAgent") : undefined;
        const ua = typeof rawUa === "string" ? rawUa : "";
        const width = cleanDimension(readField(window, "innerWidth"));
        const height = cleanDimension(readField(window, "innerHeight"));
        const campaign = getCampaignDetails();
        const duration = cleanDuration(readField(safeDetails, "duration_ms"));
        const payload = {
            event: eventName,
            visitor_id: getOrCreate(VISITOR_KEY, "v"),
            session_id: getOrCreate(SESSION_KEY, "s"),
            path: cleanString(readField(readField(window, "location"), "pathname"), MAX_URL_LENGTH),
            category: cleanString(readField(safeDetails, "category"), 128),
            listing_id: cleanListingId(readField(safeDetails, "listing_id")),
            country_code: cleanCountryCode(readField(safeDetails, "country_code")),
            device_type: classifyDevice(width),
            os: classifyOs(ua),
            browser: classifyBrowser(ua),
            source: cleanString(readField(safeDetails, "source")) || campaign.source,
            campaign: cleanString(readField(safeDetails, "campaign")) || campaign.campaign,
            referrer: cleanString(
                typeof document !== "undefined" ? readField(document, "referrer") : undefined,
                MAX_URL_LENGTH
            ),
            duration_ms: duration !== undefined
                ? duration
                : Math.min(MAX_DURATION_MS, Math.max(0, Date.now() - getSessionStartedAt())),
            screen_width: width,
            screen_height: height,
        };
        enqueueAnalyticsEvent(payload);
    } catch (_) {}
}

export function trackSessionHeartbeat() {
    trackEvent("session_heartbeat");
}

export function resetAnalyticsSession() {
    // Isolated: one failing removal must not skip the other, and the
    // in-memory fallback must not resurrect the reset session.
    delete memoryFallback[SESSION_KEY];
    delete memoryFallback[SESSION_STARTED_KEY];
    try {
        localStorage.removeItem(SESSION_KEY);
    } catch (_) {}
    try {
        localStorage.removeItem(SESSION_STARTED_KEY);
    } catch (_) {}
}
