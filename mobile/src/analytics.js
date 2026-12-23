import AsyncStorage from "@react-native-async-storage/async-storage";
import api from "./api";

const VISITOR_KEY = "hp_visitor_id";
const SESSION_KEY = "hp_session_id";
const SESSION_STARTED_KEY = "hp_session_started_at";

function randomId(prefix) {
    // Math.random() can be 0 (or a short fraction), whose base36 form has
    // no fractional digits: the suffix was empty, minting an id that
    // fails ID_RE and is regenerated on every read instead of persisting.
    const suffix = (Math.random().toString(36).slice(2, 12) + "0000000000").slice(0, 10);
    return `${prefix}_${Date.now().toString(36)}_${suffix}`;
}

// A malformed stored id (blank, non-string, foreign shape from an older
// build or corrupted storage) must not be sent to the backend forever:
// only ids in the shape randomId mints are reused, anything else is
// regenerated and overwritten.
// Bounded segments: an unbounded stored id (corrupted/foreign storage,
// e.g. a megabyte of "a") matched the old regex and was sent to the
// backend on every event forever.
const ID_RE = /^[vs]_[a-z0-9]{1,16}_[a-z0-9]{1,16}$/;

async function getOrCreate(key, prefix) {
    try {
        let value = await AsyncStorage.getItem(key);
        if (typeof value !== "string" || value.length > 40 || !ID_RE.test(value) || !value.startsWith(`${prefix}_`)) {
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
    try {
        return details && typeof details === "object" && !Array.isArray(details) ? details : {};
    } catch (_) { return {}; } // revoked proxy etc.
}

// A throwing getter on a caller-supplied details object must not crash
// session start/end (those reads sat outside any try) or drop the event.
function safeGet(obj, key) {
    try { return obj ? obj[key] : undefined; } catch (_) { return undefined; }
}

// Cap field length: a huge path/source string was posted to the backend
// verbatim on every event (bandwidth/storage abuse at millions scale).
const MAX_FIELD_CHARS = 1024;
function cleanField(value) {
    if (typeof value !== "string") return undefined;
    const trimmed = value.trim();
    return trimmed ? trimmed.slice(0, MAX_FIELD_CHARS) : undefined;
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
            path: cleanField(safeGet(d, "path")),
            category: cleanField(safeGet(d, "category")),
            listing_id: cleanField(safeGet(d, "listing_id")),
            country_code: cleanField(safeGet(d, "country_code")),
            source: cleanField(safeGet(d, "source")),
            duration_ms: cleanDuration(safeGet(d, "duration_ms")),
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
    if (sessionActive && !safeGet(d, "force")) return;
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
    trackEvent("session_start", { path: safeGet(d, "path"), source: safeGet(d, "source") });
}

export async function endAnalyticsSession(details = {}) {
    const d = cleanDetails(details);
    if (!sessionActive) return;
    sessionActive = false;
    let startedAt = sessionStartedAt;
    if (!startedAt) {
        try {
            const raw = await AsyncStorage.getItem(SESSION_STARTED_KEY);
            // Only a short digit string is a timestamp; never Number() a
            // huge/corrupt stored value.
            startedAt = typeof raw === "string" && /^\d{1,16}$/.test(raw) ? Number(raw) : 0;
        } catch (_) { startedAt = 0; }
    }
    sessionStartedAt = 0;
    // A stale/negative/future stored started-at (clock change, corrupted
    // storage) must not report an absurd session duration.
    const now = Date.now();
    const saneStart = Number.isFinite(startedAt) && startedAt > 0 && startedAt <= now
        && now - startedAt <= MAX_DURATION_MS;
    trackEvent("session_end", {
        path: safeGet(d, "path"),
        source: safeGet(d, "source"),
        duration_ms: saneStart ? now - startedAt : undefined,
    });
}
