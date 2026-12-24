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
    // A country code is two letters; cap before trim/upper so a huge
    // pasted/stored string is rejected instead of scanned/copied.
    if (typeof code !== "string" || code.length > 16) return null;
    const cc = code.trim().toUpperCase();
    return SUPPORTED_COUNTRIES.includes(cc) ? cc : null;
}

function safeField(obj, key) {
    try { return obj?.[key]; } catch (_) { return undefined; }
}

function isUsableCredential(value) {
    // TURN credentials are short strings. A truthy non-string ({},
    // []), whitespace-only, or huge value is not a credential and
    // must never make turnStatus claim TURN is configured.
    return typeof value === "string" && value.length <= 1024
        && value.trim().length > 0
        && !/[\s\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/.test(value);
}

function isTurnUrl(url) {
    // Scheme is case-insensitive (TURN: is real); whitespace/control/
    // bidi/backslash anywhere, a huge URL, userinfo, a path, a
    // fragment, or an out-of-range port is malformed, not TURN:
    // claiming TURN is configured for a URL RTCPeerConnection will
    // reject (or that smuggles credentials in userinfo) is a false
    // status. Real form: turn[s]:host[:port][?transport=udp|tcp].
    if (typeof url !== "string" || url.length > 2048
        || /[\s\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069\\#]/.test(url)) {
        return false;
    }
    const match = /^turns?:(\[[0-9a-fA-F:.]+\]|[A-Za-z0-9._-]+)(?::(\d{1,5}))?(?:\?\S*)?$/i
        .exec(url);
    if (!match) return false;
    if (match[2] === undefined) return true;
    const port = Number(match[2]);
    return port >= 1 && port <= 65535;
}

/** Honest TURN status from GET /voice/ice-servers. Never claim TURN
 *  works unless a turn:/turns: server with credentials is present. */
export function turnStatus(iceResponse) {
    const record = iceResponse && typeof iceResponse === "object"
        && !Array.isArray(iceResponse) ? iceResponse : null;
    const servers = record
        ? safeField(record, "ice_servers") || safeField(record, "iceServers")
        : null;
    const list = Array.isArray(servers) ? servers : [];
    // A real response carries a handful of servers/urls; cap the
    // scan so a malformed huge payload cannot stall the call UI.
    const hasTurn = list.slice(0, 32).some((s) => {
        if (!s || typeof s !== "object" || Array.isArray(s)) return false;
        const rawUrls = safeField(s, "urls");
        const urls = Array.isArray(rawUrls) ? rawUrls.slice(0, 32) : [rawUrls];
        return urls.some(isTurnUrl)
            && isUsableCredential(safeField(s, "username"))
            && isUsableCredential(safeField(s, "credential"));
    });
    if (hasTurn) return { configured: true, label: "turn_configured" };
    const note = record ? safeField(record, "note") : null;
    return { configured: false, label: "stun_only_turn_unconfigured",
        note: typeof note === "string" && note.length <= 256
            && note.trim().length > 0
            && !/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/.test(note)
            ? note : "stun_only_turn_unproven" };
}
