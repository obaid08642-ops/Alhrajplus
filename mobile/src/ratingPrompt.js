import AsyncStorage from "@react-native-async-storage/async-storage";

// Ratings prompt policy (docs/SEO-S5-ASO-AR.md): only after a real
// success moment, official store UI only (no review gating, no
// incentives), at most once per 90 days, after >=3 sessions.
// expo-store-review is lazy-required so a build without the native
// module degrades silently instead of crashing.
const KEY = "hp_rating_prompt_v1";
const SESSION_KEY = "hp_session_count_v1";
const NINETY_DAYS = 90 * 24 * 3600 * 1000;

export function ratingPromptAllowed(state, now = Date.now()) {
    if (!state || Number(state.sessions || 0) < 3) return false;
    if (state.lastPromptAt && now - state.lastPromptAt < NINETY_DAYS) {
        return false;
    }
    return true;
}

export async function noteAppSession() {
    try {
        const raw = await AsyncStorage.getItem(SESSION_KEY);
        const next = (Number(raw) || 0) + 1;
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
        const state = {
            ...(raw ? JSON.parse(raw) : {}),
            sessions: Number(sessionsRaw) || 0,
        };
        if (!ratingPromptAllowed(state)) return false;
        let StoreReview = null;
        try {
            // eslint-disable-next-line global-require
            StoreReview = require("expo-store-review");
        } catch (_) { return false; }
        if (!StoreReview?.hasAction
            || !(await StoreReview.hasAction())) return false;
        await AsyncStorage.setItem(KEY, JSON.stringify({
            lastPromptAt: Date.now(),
        }));
        await StoreReview.requestReview();
        return true;
    } catch (_) { return false; }
}
