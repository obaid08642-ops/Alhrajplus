import AsyncStorage from "@react-native-async-storage/async-storage";
import api from "./api";

const VISITOR_KEY = "hp_visitor_id";
const SESSION_KEY = "hp_session_id";
const SESSION_STARTED_KEY = "hp_session_started_at";

function randomId(prefix) {
    return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 12)}`;
}

// A malformed stored id (blank, non-string, foreign shape from an older
// build or corrupted storage) must not be sent to the backend forever:
// only ids in the shape randomId mints are reused, anything else is
// regenerated and overwritten.
const ID_RE = /^[vs]_[a-z0-9]+_[a-z0-9]+$/;

async function getOrCreate(key, prefix) {
    try {
        let value = await AsyncStorage.getItem(key);
        if (typeof value !== "string" || !ID_RE.test(value) || !value.startsWith(`${prefix}_`)) {
            value = randomId(prefix);
            await AsyncStorage.setItem(key, value);
        }
        return value;
    } catch (_) {
        return randomId(prefix);
    }
}

// Callers pass details objects; a null/array/primitive details (or a
// non-string event) used to throw outside the try in start/end session
// (uncaught) or silently drop the event in trackEvent. Field values are
// strings on the wire: objects/numbers/NaN must not reach the backend.
const MAX_DURATION_MS = 30 * 24 * 60 * 60 * 1000;

function cleanDetails(details) {
    return details && typeof details === "object" && !Array.isArray(details) ? details : {};
}

function cleanField(value) {
    if (typeof value !== "string") return undefined;
    const trimmed = value.trim();
    return trimmed ? trimmed : undefined;
}

function cleanDuration(value) {
    if (typeof value !== "number" || !Number.isFinite(value) || value < 0) return undefined;
    return Math.min(Math.floor(value), MAX_DURATION_MS);
}

export async function getAnalyticsIds() {
    const [visitor_id, session_id] = await Promise.all([
        getOrCreate(VISITOR_KEY, "v"),
        getOrCreate(SESSION_KEY, "s"),
    ]);
    return { visitor_id, session_id };
}

export async function trackEvent(event, details = {}) {
    const cleanEvent = cleanField(event);
    if (!cleanEvent) return;
    const d = cleanDetails(details);
    try {
        const [visitor_id, session_id] = await Promise.all([
            getOrCreate(VISITOR_KEY, "v"),
            getOrCreate(SESSION_KEY, "s"),
        ]);
        await api.post("/analytics/events", {
            event: cleanEvent,
            visitor_id,
            session_id,
            path: cleanField(d.path),
            category: cleanField(d.category),
            listing_id: cleanField(d.listing_id),
            country_code: cleanField(d.country_code),
            source: cleanField(d.source),
            duration_ms: cleanDuration(d.duration_ms),
        });
    } catch (_) {
        // Analytics must never block mobile navigation or surface an error.
    }
}

// D4 session lifecycle. A session starts on app foreground (and again, as a
// fresh session id, on login) and ends when the app goes to background.
// The in-memory flag dedupes repeated AppState "active" notifications; the
// persisted started-at lets session_end report a duration even if the JS
// context was recreated while backgrounded.
let sessionActive = false;
let sessionStartedAt = 0;

export async function startAnalyticsSession(details = {}) {
    const d = cleanDetails(details);
    if (sessionActive && !d.force) return;
    sessionActive = true;
    sessionStartedAt = Date.now();
    try {
        // Rotate the session id so each foreground/login session is distinct
        // in the funnel instead of one id living forever in AsyncStorage.
        await AsyncStorage.multiSet([
            [SESSION_KEY, randomId("s")],
            [SESSION_STARTED_KEY, String(sessionStartedAt)],
        ]);
    } catch (_) { /* trackEvent falls back to getOrCreate */ }
    trackEvent("session_start", { path: d.path, source: d.source });
}

export async function endAnalyticsSession(details = {}) {
    const d = cleanDetails(details);
    if (!sessionActive) return;
    sessionActive = false;
    let startedAt = sessionStartedAt;
    if (!startedAt) {
        try {
            startedAt = Number(await AsyncStorage.getItem(SESSION_STARTED_KEY)) || 0;
        } catch (_) { startedAt = 0; }
    }
    sessionStartedAt = 0;
    // A stale/negative/future stored started-at (clock change, corrupted
    // storage) must not report an absurd session duration.
    const now = Date.now();
    const saneStart = Number.isFinite(startedAt) && startedAt > 0 && startedAt <= now
        && now - startedAt <= MAX_DURATION_MS;
    trackEvent("session_end", {
        path: d.path,
        source: d.source,
        duration_ms: saneStart ? now - startedAt : undefined,
    });
}
