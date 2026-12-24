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
const INVISIBLE_CHARS = /[\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/;

function safeGet(object, key) {
    try {
        return object === null || object === undefined ? undefined : object[key];
    } catch (_) {
        return undefined;
    }
}

function isArray(value) {
    try { return Array.isArray(value); } catch (_) { return false; }
}

function listLength(value) {
    try {
        const n = value.length;
        return Number.isSafeInteger(n) && n > 0 ? n : 0;
    } catch (_) {
        return 0;
    }
}

export function normalizeCountry(code) {
    // Reject oversized input before trim/case-folding scans it; a real
    // code with surrounding whitespace is only a few characters long.
    if (typeof code !== "string" || code.length > 16) return null;
    const cc = code.replace(/[\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g, "")
        .trim().toUpperCase();
    if (!/^[A-Z]{2}$/.test(cc)) return null;
    return SUPPORTED_COUNTRIES.includes(cc) ? cc : null;
}

function isUsableCredential(value) {
    return typeof value === "string" && value.length > 0
        && value.length <= MAX_ICE_CREDENTIAL_LENGTH
        && value.trim().length > 0
        && !CONTROL_CHARS.test(value) && !INVISIBLE_CHARS.test(value);
}

function isTurnUrl(value) {
    if (typeof value !== "string" || value.length > MAX_ICE_URL_LENGTH
        || CONTROL_CHARS.test(value) || INVISIBLE_CHARS.test(value)) {
        return false;
    }
    const match = /^turns?:(.+)$/i.exec(value);
    if (!match) return false;
    let rest = match[1];
    const queryAt = rest.indexOf("?");
    if (queryAt >= 0) {
        if (!/^[A-Za-z0-9=&._~-]+$/.test(rest.slice(queryAt + 1))) return false;
        rest = rest.slice(0, queryAt);
    }
    if (!rest || /[\s\\@<>"'`^|{}#]/.test(rest)) return false;
    let port = null;
    if (rest.startsWith("[")) {
        const end = rest.indexOf("]");
        if (end < 0) return false;
        const host = rest.slice(1, end);
        if (!/^[0-9A-Fa-f:.]+$/.test(host) || !host.includes(":")) return false;
        const tail = rest.slice(end + 1);
        if (tail) {
            if (!/^:\d+$/.test(tail)) return false;
            port = Number(tail.slice(1));
        }
    } else {
        const parts = rest.split(":");
        if (parts.length > 2) return false;
        if (!/^[A-Za-z0-9](?:[A-Za-z0-9._-]*[A-Za-z0-9])?\.?$/.test(parts[0])) {
            return false;
        }
        if (parts.length === 2) {
            if (!/^\d+$/.test(parts[1])) return false;
            port = Number(parts[1]);
        }
    }
    return port === null || (port >= 1 && port <= 65535);
}

/** Honest TURN status from GET /voice/ice-servers. Never claim TURN
 *  works unless a turn:/turns: server with credentials is present. */
export function turnStatus(iceResponse) {
    let servers = safeGet(iceResponse, "ice_servers");
    if (!isArray(servers) || listLength(servers) === 0) {
        const alternate = safeGet(iceResponse, "iceServers");
        if (isArray(alternate)) servers = alternate;
    }
    const list = isArray(servers) ? servers : [];
    const scanned = Math.min(listLength(list), MAX_ICE_SERVERS_SCANNED);
    let hasTurn = false;
    for (let i = 0; i < scanned && !hasTurn; i += 1) {
        let server;
        try { server = list[i]; } catch (_) { continue; }
        if (!server || typeof server !== "object" || isArray(server)) continue;
        if (!isUsableCredential(safeGet(server, "username"))
            || !isUsableCredential(safeGet(server, "credential"))) continue;
        const rawUrls = safeGet(server, "urls");
        let urls = isArray(rawUrls) ? rawUrls
            : (typeof rawUrls === "string" && rawUrls ? [rawUrls] : []);
        if (listLength(urls) === 0) {
            const legacy = safeGet(server, "url");
            if (isArray(legacy)) urls = legacy;
            else if (typeof legacy === "string" && legacy) urls = [legacy];
        }
        const urlCount = Math.min(listLength(urls), MAX_ICE_URLS_PER_SERVER);
        for (let j = 0; j < urlCount; j += 1) {
            let url;
            try { url = urls[j]; } catch (_) { continue; }
            if (isTurnUrl(url)) { hasTurn = true; break; }
        }
    }
    if (hasTurn) return Object.freeze({ configured: true, label: "turn_configured" });
    const rawNote = safeGet(iceResponse, "note");
    const note = typeof rawNote === "string" && rawNote.length > 0
        && rawNote.length <= MAX_TURN_NOTE_LENGTH
        && rawNote.trim().length > 0
        && !CONTROL_CHARS.test(rawNote) && !INVISIBLE_CHARS.test(rawNote)
        ? rawNote : "stun_only_turn_unproven";
    return Object.freeze({ configured: false,
        label: "stun_only_turn_unconfigured", note });
}
