import AsyncStorage from "@react-native-async-storage/async-storage";
import { AppState } from "react-native";
import api from "./api";

const CONSENT_KEY = "hp_analytics_consent";
const VISITOR_KEY = "hp_visitor_id";
const SESSION_KEY = "hp_session_id";
const SESSION_STARTED_KEY = "hp_session_started_at";

function randomId(prefix) {
    // Math.random() can be 0 (or a short fraction), whose base36 form has
    // no fractional digits: the suffix was empty, minting an id that
    // fails ID_RE and is regenerated on every read instead of persisting.
    // A clock set before the epoch (or a broken Math.random) likewise
    // minted ids with "-" / "NaN" that never validate or persist.
    const rand = Math.random();
    const safeRand = typeof rand === "number" && rand >= 0 && rand < 1 ? rand : 0;
    const suffix = (safeRand.toString(36).slice(2, 12) + "0000000000").slice(0, 10);
    const now = Date.now();
    const stamp = (Number.isFinite(now) && now > 0 ? Math.floor(now) : 0).toString(36);
    return `${prefix}_${stamp}_${suffix}`;
}

// A malformed stored id (blank, non-string, foreign shape from an older
// build or corrupted storage) must not be sent to the backend forever:
// only ids in the shape randomId mints are reused, anything else is
// regenerated and overwritten.
// Bounded segments: an unbounded stored id (corrupted/foreign storage,
// e.g. a megabyte of "a") matched the old regex and was sent to the
// backend on every event forever.
const ID_RE = /^[vs]_[a-z0-9]{1,16}_[a-z0-9]{1,16}$/;

const idInFlight = new Map();

function getOrCreate(key, prefix) {
    // Concurrent callers (getAnalyticsIds + trackEvent on startup) each
    // read empty storage, minted different ids, and the loser's id was
    // sent once and never persisted: one visitor, two ids in the funnel.
    // Share one in-flight read/create per key; later calls re-read.
    const pending = idInFlight.get(key);
    if (pending) return pending;
    const promise = (async () => {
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
    })();
    idInFlight.set(key, promise);
    const clear = () => { if (idInFlight.get(key) === promise) idInFlight.delete(key); };
    promise.then(clear, clear);
    return promise;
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
    // Control/bidi/zero-width characters in an event name or path are
    // log/display spoofing on the backend, never real analytics data.
    // ZWNJ/ZWJ stay legal (Persian words, emoji sequences).
    const stripped = value.replace(
        /[\u0000-\u001f\u007f-\u009f\u200b\u200e\u200f\u202a-\u202e\u2060-\u2064\u2066-\u2069\ufeff]/g, "");
    const trimmed = stripped.trim();
    if (!trimmed) return undefined;
    let capped = trimmed.slice(0, MAX_FIELD_CHARS);
    // The cap must not split a surrogate pair: a lone high surrogate is
    // invalid text on the wire.
    const last = capped.charCodeAt(capped.length - 1);
    if (last >= 0xd800 && last <= 0xdbff) capped = capped.slice(0, -1);
    return capped || undefined;
}

function cleanDuration(value) {
    if (typeof value !== "number" || !Number.isFinite(value) || value < 0) return undefined;
    return Math.min(Math.floor(value), MAX_DURATION_MS);
}

// Consent gate (S25 U-068), same contract as web lib/analytics.js:
// no event and no minted id before an explicit grant; withdrawing
// deletes stored ids. First-party only -- no PostHog/GA/replay.
export async function getAnalyticsConsent() {
    try {
        const value = await AsyncStorage.getItem(CONSENT_KEY);
        return value === "granted" || value === "denied" ? value : null;
    } catch (_) { return null; }
}

// Batched delivery (request budget 2027-01-01): events queue and
// flush every 30s, at 20 events, or when the app backgrounds — one
// POST { events: [...] } instead of one POST per event.
// session_end flushes immediately (see endAnalyticsSession).
const ANALYTICS_FLUSH_MS = 30000; // was 10s: hide/session_end still flush at once
const ANALYTICS_BATCH_MAX = 20;
const analyticsQueue = [];
let analyticsTimer = null;
let analyticsAppStateHooked = false;

export function flushAnalyticsQueue() {
    if (analyticsTimer) { clearTimeout(analyticsTimer); analyticsTimer = null; }
    if (!analyticsQueue.length) return Promise.resolve();
    const batches = [];
    while (analyticsQueue.length) {
        batches.push(analyticsQueue.splice(0, ANALYTICS_BATCH_MAX));
    }
    return (async () => {
        if (await getAnalyticsConsent() !== "granted") return;
        for (const events of batches) {
            try {
                await api.post("/analytics/events", { events });
            } catch (_) { /* analytics must never surface errors */ }
        }
    })();
}

function enqueueAnalyticsEvent(payload) {
    analyticsQueue.push(payload);
    if (!analyticsAppStateHooked) {
        analyticsAppStateHooked = true;
        try {
            AppState.addEventListener("change", (next) => {
                if (next === "background" || next === "inactive") {
                    flushAnalyticsQueue();
                }
            });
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

export async function setAnalyticsConsent(granted) {
    try {
        await AsyncStorage.setItem(CONSENT_KEY, granted ? "granted" : "denied");
        if (!granted) {
            // Queued-but-unsent events die with the withdrawal.
            analyticsQueue.length = 0;
            if (analyticsTimer) {
                clearTimeout(analyticsTimer);
                analyticsTimer = null;
            }
            await AsyncStorage.multiRemove(
                [VISITOR_KEY, SESSION_KEY, SESSION_STARTED_KEY]);
            sessionActive = false;
        }
    } catch (_) {}
}

export async function getAnalyticsIds() {
    if (await getAnalyticsConsent() !== "granted") {
        return { visitor_id: undefined, session_id: undefined };
    }
    const [visitor_id, session_id] = await Promise.all([
        getOrCreate(VISITOR_KEY, "v"),
        getOrCreate(SESSION_KEY, "s"),
    ]);
    return { visitor_id, session_id };
}

export async function trackEvent(event, details = {}) {
    if (await getAnalyticsConsent() !== "granted") return;
    const cleanEvent = cleanField(event);
    if (!cleanEvent) return;
    const d = cleanDetails(details);
    try {
        const [visitor_id, session_id] = await Promise.all([
            getOrCreate(VISITOR_KEY, "v"),
            getOrCreate(SESSION_KEY, "s"),
        ]);
        enqueueAnalyticsEvent({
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
let sessionEndClaimed = false;

export async function startAnalyticsSession(details = {}) {
    if (await getAnalyticsConsent() !== "granted") return;
    const d = cleanDetails(details);
    if (sessionActive && !safeGet(d, "force")) return;
    sessionActive = true;
    sessionEndClaimed = false;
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
    // Claim synchronously: repeated/concurrent background notifications
    // must not report session_end twice (the persisted marker is only
    // cleared after an await). startAnalyticsSession re-arms this.
    if (sessionEndClaimed) return;
    sessionEndClaimed = true;
    let startedAt = sessionStartedAt;
    if (!sessionActive && !startedAt) {
        // JS context recreated while backgrounded: the persisted
        // started-at is the only record. This branch used to sit behind
        // `if (!sessionActive) return;`, so it could never run and the
        // session_end (with duration) was silently lost.
        try {
            const raw = await AsyncStorage.getItem(SESSION_STARTED_KEY);
            // Only a short digit string is a timestamp; never Number() a
            // huge/corrupt stored value.
            startedAt = typeof raw === "string" && /^\d{1,16}$/.test(raw) ? Number(raw) : 0;
        } catch (_) { startedAt = 0; }
        if (!startedAt) return;
    }
    sessionActive = false;
    sessionStartedAt = 0;
    // Clear the persisted marker so a repeated background notification
    // (or the next recreated context) cannot report session_end twice.
    try { await AsyncStorage.removeItem(SESSION_STARTED_KEY); } catch (_) {}
    // A stale/negative/future stored started-at (clock change, corrupted
    // storage) must not report an absurd session duration.
    const now = Date.now();
    const saneStart = Number.isFinite(startedAt) && startedAt > 0 && startedAt <= now
        && now - startedAt <= MAX_DURATION_MS;
    await trackEvent("session_end", {
        path: safeGet(d, "path"),
        source: safeGet(d, "source"),
        duration_ms: saneStart ? now - startedAt : undefined,
    });
    // Backgrounding may freeze timers: send the queue now.
    await flushAnalyticsQueue();
}
