import AsyncStorage from "@react-native-async-storage/async-storage";
import api from "./api";

const VISITOR_KEY = "hp_visitor_id";
const SESSION_KEY = "hp_session_id";
const SESSION_STARTED_KEY = "hp_session_started_at";

function randomId(prefix) {
    return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 12)}`;
}

async function getOrCreate(key, prefix) {
    try {
        let value = await AsyncStorage.getItem(key);
        if (!value) {
            value = randomId(prefix);
            await AsyncStorage.setItem(key, value);
        }
        return value;
    } catch (_) {
        return randomId(prefix);
    }
}

export async function getAnalyticsIds() {
    const [visitor_id, session_id] = await Promise.all([
        getOrCreate(VISITOR_KEY, "v"),
        getOrCreate(SESSION_KEY, "s"),
    ]);
    return { visitor_id, session_id };
}

export async function trackEvent(event, details = {}) {
    try {
        const [visitor_id, session_id] = await Promise.all([
            getOrCreate(VISITOR_KEY, "v"),
            getOrCreate(SESSION_KEY, "s"),
        ]);
        await api.post("/analytics/events", {
            event,
            visitor_id,
            session_id,
            path: details.path,
            category: details.category,
            listing_id: details.listing_id,
            country_code: details.country_code,
            source: details.source,
            duration_ms: details.duration_ms,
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
    if (sessionActive && !details.force) return;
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
    trackEvent("session_start", { path: details.path, source: details.source });
}

export async function endAnalyticsSession(details = {}) {
    if (!sessionActive) return;
    sessionActive = false;
    let startedAt = sessionStartedAt;
    if (!startedAt) {
        try {
            startedAt = Number(await AsyncStorage.getItem(SESSION_STARTED_KEY)) || 0;
        } catch (_) { startedAt = 0; }
    }
    sessionStartedAt = 0;
    trackEvent("session_end", {
        path: details.path,
        source: details.source,
        duration_ms: startedAt ? Math.max(0, Date.now() - startedAt) : undefined,
    });
}
