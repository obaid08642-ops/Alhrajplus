// Chat client helpers actually consumed by screens (web + mobile
// identical). The former group-B state library (message-state merge,
// reply quote, typing expiry, pin toggle, upload-preview lifecycle,
// call state machine) was never wired into any screen -- pin, preview
// and call state live in ChatScreen/ChatPage/NativeVoiceCall -- so it
// was removed 2026-12-22 instead of shipping dead code in both
// bundles. What remains is what importers use: country normalization
// (chatQueueWiring, mediaResize) and honest TURN status
// (VideoCallPanel).

// Frozen: a consumer mutating the shared list (push/length=0) must
// not change which countries normalizeCountry accepts for everyone.
export const SUPPORTED_COUNTRIES = Object.freeze(["SA", "AE", "KW", "QA", "BH", "OM", "EG"]);

export function normalizeCountry(code) {
    // A country code is two letters; cap before trim/upper so a huge
    // pasted/stored string is rejected instead of scanned/copied.
    if (typeof code !== "string" || code.length > 16) return null;
    const trimmed = code.trim();
    // ASCII letters only: toUpperCase() alone folded lookalikes such
    // as U+017F (long s) into "S", accepting a non-ASCII code as SA.
    if (!/^[A-Za-z]{2}$/.test(trimmed)) return null;
    const cc = trimmed.toUpperCase();
    return SUPPORTED_COUNTRIES.includes(cc) ? cc : null;
}

function safeField(obj, key) {
    try { return obj?.[key]; } catch (_) { return undefined; }
}

// Array.isArray on a revoked proxy throws; a poisoned payload must
// degrade to "not a list", never crash the call UI.
function safeIsArray(value) {
    try { return Array.isArray(value); } catch (_) { return false; }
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
    // Query, when present, is exactly ?transport=udp|tcp: "?",
    // "?transport=evil" or "?x=1" is not a URL RTCPeerConnection
    // accepts as TURN, so it must not claim TURN is configured.
    const match = /^turns?:(\[[0-9a-fA-F:.]+\]|[A-Za-z0-9._-]+)(?::(\d{1,5}))?(?:\?transport=(?:udp|tcp))?$/i
        .exec(url);
    if (!match) return false;
    if (!isTurnHost(match[1])) return false;
    if (match[2] === undefined) return true;
    const port = Number(match[2]);
    return port >= 1 && port <= 65535;
}

function isTurnHost(host) {
    if (host.startsWith("[")) {
        // Bracketed form must be a real IPv6 literal: "[:::]" or
        // "[....]" passed the character class but is not an address.
        const inner = host.slice(1, -1);
        if (!inner.includes(":") || inner.includes(":::")
            || inner.split("::").length > 2) return false;
        if ((inner.startsWith(":") && !inner.startsWith("::"))
            || (inner.endsWith(":") && !inner.endsWith("::"))) return false;
        const groups = inner.split(":");
        if (groups.length > 8) return false;
        return groups.every((g, i) => g === ""
            || /^[0-9a-fA-F]{1,4}$/.test(g)
            || (i === groups.length - 1 && isIpv4(g)));
    }
    // Labels are non-empty and start/end alphanumeric: "..",
    // ".example.com", "example..com", "-" and "_" are not hosts.
    if (host.length > 253) return false;
    const labels = host.split(".");
    if (!labels.every((label) => label.length >= 1 && label.length <= 63
        && /^[A-Za-z0-9](?:[A-Za-z0-9_-]*[A-Za-z0-9])?$/.test(label))) {
        return false;
    }
    // An all-numeric dotted host is an IPv4 literal; octets >255
    // (999.999.999.999) are malformed, not a hostname fallback.
    if (labels.length === 4 && labels.every((l) => /^\d+$/.test(l))) {
        return isIpv4(host);
    }
    return true;
}

function isIpv4(text) {
    const parts = text.split(".");
    return parts.length === 4
        && parts.every((part) => /^\d{1,3}$/.test(part) && Number(part) <= 255);
}

/** Honest TURN status from GET /voice/ice-servers. Never claim TURN
 *  works unless a turn:/turns: server with credentials is present. */
export function turnStatus(iceResponse) {
    const record = iceResponse && typeof iceResponse === "object"
        && !safeIsArray(iceResponse) ? iceResponse : null;
    // Scan both spellings: an empty/junk ice_servers used to mask a
    // valid iceServers list (and vice versa), reporting TURN as
    // unconfigured when a usable server was present.
    const lists = record
        ? [safeField(record, "ice_servers"), safeField(record, "iceServers")]
            .filter(safeIsArray)
        : [];
    // A real response carries a handful of servers/urls; cap the
    // scan so a malformed huge payload cannot stall the call UI.
    const list = lists.flatMap((servers) => servers.slice(0, 32)).slice(0, 64);
    const hasTurn = list.some((s) => {
        if (!s || typeof s !== "object" || safeIsArray(s)) return false;
        const rawUrls = safeField(s, "urls");
        const urls = safeIsArray(rawUrls) ? rawUrls.slice(0, 32) : [rawUrls];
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
