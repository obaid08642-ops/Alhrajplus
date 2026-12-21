import AsyncStorage from "@react-native-async-storage/async-storage";

// Ratings prompt policy (docs/SEO-S5-ASO-AR.md): only after a real
// success moment, official store UI only (no review gating, no
// incentives), at most once per 90 days, after >=3 sessions.
// expo-store-review is lazy-required so a build without the native
// module degrades silently instead of crashing.
const KEY = "hp_rating_prompt_v1";
const SESSION_KEY = "hp_session_count_v1";
const NINETY_DAYS = 90 * 24 * 3600 * 1000;
const SKEW_MS = 60 * 1000; // tolerate a small backward clock adjustment

function isRecord(value) {
    return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

// Session counts are only ever written as a plain non-negative
// integer string. Anything else ("1e999", "-5", "2.9", "0x10",
// objects) is malformed storage, not a session count: Number()
// coercion turned "1e999" into Infinity sessions and kept negative
// or fractional counts alive forever.
function parseSessionCount(raw) {
    if (typeof raw !== "string") return 0;
    const trimmed = raw.trim();
    if (!/^\d+$/.test(trimmed)) return 0;
    const value = Number(trimmed);
    return Number.isSafeInteger(value) ? value : 0;
}

export function ratingPromptAllowed(state, now = Date.now()) {
    if (!isRecord(state) || typeof now !== "number" || !Number.isFinite(now)) {
        return false;
    }
    const { sessions, lastPromptAt } = state;
    if (typeof sessions !== "number" || !Number.isSafeInteger(sessions)
        || sessions < 3) {
        return false;
    }
    if (lastPromptAt === undefined || lastPromptAt === null) return true;
    // A malformed lastPromptAt ("abc", {}, true, a future stamp)
    // made `now - lastPromptAt < NINETY_DAYS` compare against NaN or
    // a negative age, so the once-per-90-days cap silently vanished
    // and the prompt could fire on every success. Fail closed.
    if (typeof lastPromptAt !== "number" || !Number.isFinite(lastPromptAt)
        || lastPromptAt <= 0 || lastPromptAt > now + SKEW_MS) {
        return false;
    }
    return now - lastPromptAt >= NINETY_DAYS;
}

export async function noteAppSession() {
    try {
        const raw = await AsyncStorage.getItem(SESSION_KEY);
        const next = parseSessionCount(raw) + 1;
        await AsyncStorage.setItem(SESSION_KEY, String(next));
        return next;
    } catch (_) { return 0; }
}

export async function maybeRequestRatingAfterSuccess() {
    try {
        const [raw, sessionsRaw] = await Promise.all([
            AsyncStorage.getItem(KEY),
            AsyncStorage.getItem(SESSION_KEY),
        ]);
        const parsed = raw ? JSON.parse(raw) : {};
        const state = {
            ...(isRecord(parsed) ? parsed : {}),
            sessions: parseSessionCount(sessionsRaw),
        };
        if (!ratingPromptAllowed(state)) return false;
        let StoreReview = null;
        try {
            // eslint-disable-next-line global-require
            StoreReview = require("expo-store-review");
        } catch (_) { return false; }
        if (typeof StoreReview?.hasAction !== "function"
            || typeof StoreReview?.requestReview !== "function"
            || !(await StoreReview.hasAction())) return false;
        await AsyncStorage.setItem(KEY, JSON.stringify({
            lastPromptAt: Date.now(),
        }));
        await StoreReview.requestReview();
        return true;
    } catch (_) { return false; }
}
