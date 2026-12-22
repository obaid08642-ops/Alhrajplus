// Chat client helpers actually consumed by screens (web + mobile
// identical). The former group-B state library (message-state merge,
// reply quote, typing expiry, pin toggle, upload-preview lifecycle,
// call state machine) was never wired into any screen -- pin, preview
// and call state live in ChatScreen/ChatPage/NativeVoiceCall -- so it
// was removed 2026-12-22 instead of shipping dead code in both
// bundles. What remains is what importers use: country normalization
// (chatQueueWiring, mediaResize) and honest TURN status
// (VideoCallPanel).

export const SUPPORTED_COUNTRIES = ["SA", "AE", "KW", "QA", "BH", "OM", "EG"];

export function normalizeCountry(code) {
    if (typeof code !== "string") return null;
    const cc = code.trim().toUpperCase();
    return SUPPORTED_COUNTRIES.includes(cc) ? cc : null;
}

/** Honest TURN status from GET /voice/ice-servers. Never claim TURN
 *  works unless a turn:/turns: server with credentials is present. */
export function turnStatus(iceResponse) {
    const servers = iceResponse?.ice_servers || iceResponse?.iceServers || [];
    const list = Array.isArray(servers) ? servers : [];
    const hasTurn = list.some((s) => {
        const urls = Array.isArray(s?.urls) ? s.urls : [s?.urls];
        return urls.some((u) => typeof u === "string"
            && (u.startsWith("turn:") || u.startsWith("turns:")))
            && Boolean(s.username) && Boolean(s.credential);
    });
    if (hasTurn) return { configured: true, label: "turn_configured" };
    return { configured: false, label: "stun_only_turn_unconfigured",
        note: iceResponse?.note || "stun_only_turn_unproven" };
}
