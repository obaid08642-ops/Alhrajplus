// Web wiring for the shared badge-summary poller: one singleton
// for the bottom bar + notification bell (previously two pollers,
// three requests per cycle). Post-746 audit: 15s -> 30s (mobile
// parity) halves signed-in Workers requests (240 -> 120/hour/tab);
// push/WS remain the instant path, focus/visibility refresh is
// immediate, and 30s still discovers a ringing call inside its 45s
// ring window when push fails. Hidden tabs issue zero requests.
import api from "@/lib/api";
import { createBadgeSummaryPoller } from "./badgeSummary";

const poller = createBadgeSummaryPoller({
    fetchSummary: async () => {
        const { data } = await api.get("/chat/badge-summary");
        return data;
    },
    baseIntervalMs: 30000,
    ringingIntervalMs: 3000,
    isHidden: () => typeof document !== "undefined" && document.hidden,
});

let visibilityWired = false;
function wireVisibility() {
    if (visibilityWired || typeof document === "undefined") return;
    visibilityWired = true;
    document.addEventListener("visibilitychange", () => {
        if (!document.hidden) poller.poke();
    });
    if (typeof window !== "undefined") {
        window.addEventListener("focus", () => poller.poke());
    }
}

export function subscribeBadgeSummary(userKey, listener) {
    wireVisibility();
    return poller.subscribe(userKey, listener);
}

export function refreshBadgeSummary() {
    return poller.refresh();
}
