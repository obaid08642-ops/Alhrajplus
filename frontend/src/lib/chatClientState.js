// Chat client helpers actually consumed by screens (web + mobile
// identical). The former group-B state library (message-state merge,
// reply quote, typing expiry, pin toggle, upload-preview lifecycle,
// call state machine) was never wired into any screen -- pin, preview
// and call state live in ChatScreen/ChatPage/NativeVoiceCall -- so it
// was removed 2026-12-22 instead of shipping dead code in both
// bundles. What remains is what importers use: country normalization
// (chatQueueWiring, mediaResize) and honest TURN status
// (VideoCallPanel).
//
// Hardening: every field read is isolated so a throwing getter in a
// malformed payload cannot crash the caller, scans are bounded, and
// the exported country list is frozen so one consumer cannot widen
// the supported set for every other consumer.

export const SUPPORTED_COUNTRIES = Object.freeze(
    ["SA", "AE", "KW", "QA", "BH", "OM", "EG"]);

const MAX_ICE_SERVERS_SCANNED = 64;
const MAX_ICE_URLS_PER_SERVER = 16;
const MAX_ICE_URL_LENGTH = 2048;
const MAX_ICE_CREDENTIAL_LENGTH = 512;
const MAX_TURN_NOTE_LENGTH = 256;
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;

function safeGet(object, key) {
    try {
        return object === null || object === undefined ? undefined : object[key];
    } catch (_) {
        return undefined;
    }
}

export function normalizeCountry(code) {
    // Reject oversized input before trim/case-folding scans it; a real
    // code with surrounding whitespace is only a few characters long.
    if (typeof code !== "string" || code.length > 16) return null;
    const cc = code.trim().toUpperCase();
    if (!/^[A-Z]{2}$/.test(cc)) return null;
    return SUPPORTED_COUNTRIES.includes(cc) ? cc : null;
}

function isUsableCredential(value) {
    return typeof value === "string" && value.length > 0
        && value.length <= MAX_ICE_CREDENTIAL_LENGTH
        && !CONTROL_CHARS.test(value);
}

function isTurnUrl(value) {
    // turn:/turns: plus a non-empty host part, no whitespace/control
    // characters that would corrupt the ICE configuration downstream.
    return typeof value === "string" && value.length <= MAX_ICE_URL_LENGTH
        && /^turns?:[^\s/?#][^\s]*$/.test(value)
        && !CONTROL_CHARS.test(value);
}

/** Honest TURN status from GET /voice/ice-servers. Never claim TURN
 *  works unless a turn:/turns: server with credentials is present. */
export function turnStatus(iceResponse) {
    let servers = safeGet(iceResponse, "ice_servers");
    if (!Array.isArray(servers)) servers = safeGet(iceResponse, "iceServers");
    const list = Array.isArray(servers) ? servers : [];
    const scanned = Math.min(list.length, MAX_ICE_SERVERS_SCANNED);
    let hasTurn = false;
    for (let i = 0; i < scanned && !hasTurn; i += 1) {
        let server;
        try { server = list[i]; } catch (_) { continue; }
        if (!isUsableCredential(safeGet(server, "username"))
            || !isUsableCredential(safeGet(server, "credential"))) continue;
        const rawUrls = safeGet(server, "urls");
        const urls = Array.isArray(rawUrls) ? rawUrls : [rawUrls];
        const urlCount = Math.min(urls.length, MAX_ICE_URLS_PER_SERVER);
        for (let j = 0; j < urlCount; j += 1) {
            let url;
            try { url = urls[j]; } catch (_) { continue; }
            if (isTurnUrl(url)) { hasTurn = true; break; }
        }
    }
    if (hasTurn) return Object.freeze({ configured: true, label: "turn_configured" });
    const rawNote = safeGet(iceResponse, "note");
    const note = typeof rawNote === "string" && rawNote.length > 0
        && rawNote.length <= MAX_TURN_NOTE_LENGTH && !CONTROL_CHARS.test(rawNote)
        ? rawNote : "stun_only_turn_unproven";
    return Object.freeze({ configured: false,
        label: "stun_only_turn_unconfigured", note });
}
