// Web wiring for the shared badge-summary poller: one singleton
// for the bottom bar + notification bell (previously two pollers,
// three requests per cycle). 15s = the fastest previous cadence,
// so no badge updates slower than before; hidden tabs issue zero
// requests and refresh immediately on return.
import api from "@/lib/api";
import { createBadgeSummaryPoller } from "./badgeSummary";

const poller = createBadgeSummaryPoller({
    fetchSummary: async () => {
        const { data } = await api.get("/chat/badge-summary");
        return data;
    },
    baseIntervalMs: 15000,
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
