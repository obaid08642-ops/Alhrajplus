// Mobile wiring for the shared badge-summary poller: one singleton
// for the tab bar + notification bell (previously the tab bar
// polled the full conversation list every 30s and the bell fetched
// unread-count on every focus/push). 30s = the previous tab-bar
// cadence, so no badge updates slower than before; backgrounded
// apps issue zero requests and refresh immediately on foreground.
import { AppState } from "react-native";
import api from "./api";
import { createBadgeSummaryPoller } from "./badgeSummary";

const poller = createBadgeSummaryPoller({
    fetchSummary: async () => {
        const { data } = await api.get("/chat/badge-summary");
        return data;
    },
    baseIntervalMs: 30000,
    ringingIntervalMs: 3000,
    isHidden: () => AppState.currentState !== "active",
});

let appStateWired = false;
function wireAppState() {
    if (appStateWired) return;
    appStateWired = true;
    try {
        AppState.addEventListener("change", (state) => {
            if (state === "active") poller.poke();
        });
    } catch (_) { /* polling still refreshes on its interval */ }
}

export function subscribeBadgeSummary(userKey, listener) {
    wireAppState();
    return poller.subscribe(userKey, listener);
}

export function refreshBadgeSummary() {
    return poller.refresh();
}
