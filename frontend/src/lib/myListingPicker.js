// Normalise GET /listings/me/mine rows for MyListingPicker.
//
// The picker renders title/status as React text and uses id as the
// option key/value that seller tools then send back to the API, so a
// malformed row must never pass through raw: an object title crashes
// React ("Objects are not valid as a React child"), an object/array/
// boolean id or status prints "[object Object]" and would be sent as
// the listing_id, and duplicate ids (1 vs "1") break option keys.
// Only a real listing id survives — a positive integer or a non-empty
// string — with string-only title/status; anything else is dropped
// or omitted, and ids are de-duplicated by their string form (the
// form a <select> actually carries).
//
// Hardening: every field is read through a guarded getter (one
// throwing accessor must not crash the whole picker), the scan and
// the output are capped (a malformed/huge payload must not allocate
// unbounded option rows on a seller device), string ids are length-
// and control-char-checked (the id is sent back to the API verbatim),
// and title/status are control-stripped and truncated for display.
const MAX_ROWS_SCANNED = 10000;
const MAX_ROWS_OUT = 5000;
const MAX_ID_LENGTH = 128;
const MAX_TITLE_LENGTH = 300;
const MAX_STATUS_LENGTH = 64;
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;

const isArray = (v) => {
    try { return Array.isArray(v); } catch (_) { return false; }
};

const isRecord = (v) => {
    try {
        return v !== null && typeof v === "object" && !Array.isArray(v);
    } catch (_) {
        return false;
    }
};

// Bidi/zero-width marks (ZWNJ/ZWJ kept: meaningful in Arabic-script
// text and emoji) must not reach the rendered option or the API id.
const INVISIBLE_CHARS = /[\u00ad\u061c\u180e\u200b\u200e\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g;
const INVISIBLE_TEST = /[\u00ad\u061c\u180e\u200b\u200e\u200f\u202a-\u202e\u2060-\u2069\ufeff]/;
const MAX_TEXT_SCAN = 8192;

const safeGet = (obj, key) => {
    try { return obj[key]; } catch (_) { return undefined; }
};

const cleanId = (value) => {
    if (typeof value === "number") {
        return Number.isSafeInteger(value) && value > 0 ? value : null;
    }
    if (typeof value === "string") {
        if (value.length > MAX_ID_LENGTH + 32) return null;
        const trimmed = value.trim();
        if (!trimmed || trimmed.length > MAX_ID_LENGTH) return null;
        if (CONTROL_CHARS.test(trimmed) || /\s/.test(trimmed)
            || INVISIBLE_TEST.test(trimmed)) return null;
        if (/^[-+]\d+$/.test(trimmed) || /^0+$/.test(trimmed)) return null;
        return trimmed;
    }
    return null;
};

const cleanText = (value, maxLength) => {
    if (typeof value !== "string") return undefined;
    const window = value.length > MAX_TEXT_SCAN
        ? value.slice(0, MAX_TEXT_SCAN) : value;
    if (!window.trim()) return undefined;
    let cleaned = window.replace(/[\u0000-\u001f\u007f]/g, " ")
        .replace(INVISIBLE_CHARS, "").trim();
    let kept = "";
    for (const ch of cleaned) {
        const code = ch.codePointAt(0);
        if (code >= 0xd800 && code <= 0xdfff) continue;
        kept += ch;
    }
    cleaned = kept;
    if (!cleaned) return undefined;
    if (cleaned.length <= maxLength) return cleaned;
    let out = cleaned.slice(0, maxLength);
    const last = out.charCodeAt(out.length - 1);
    if (last >= 0xd800 && last <= 0xdbff) out = out.slice(0, -1);
    return out || undefined;
};

export function rowsOfMine(payload) {
    let rows = [];
    try {
        if (isArray(payload)) rows = payload;
        else if (isRecord(payload)) {
            const items = safeGet(payload, "items");
            if (isArray(items)) rows = items;
        }
    } catch (_) { return []; }
    let total = 0;
    try { total = Math.min(rows.length, MAX_ROWS_SCANNED); } catch (_) { return []; }
    if (!Number.isSafeInteger(total) || total < 0) return [];
    const seen = new Set();
    const out = [];
    for (let i = 0; i < total && out.length < MAX_ROWS_OUT; i += 1) {
        let row;
        try { row = rows[i]; } catch (_) { continue; }
        if (!isRecord(row)) continue;
        // A present-but-malformed listing wrapper drops the row rather
        // than falling back to wrapper fields of unknown meaning. A
        // throwing wrapper getter is malformed, not absent.
        let wrapper;
        try { wrapper = row.listing; } catch (_) { continue; }
        const listing = wrapper == null ? row
            : isRecord(wrapper) ? wrapper : null;
        if (!listing) continue;
        const id = cleanId(safeGet(listing, "id"));
        if (id === null) continue;
        const key = typeof id === "number" ? String(id)
            : /^\d+$/.test(id) ? id.replace(/^0+(?=\d)/, "") : id;
        if (seen.has(key)) continue;
        seen.add(key);
        const clean = { id };
        const title = cleanText(safeGet(listing, "title"), MAX_TITLE_LENGTH);
        if (title !== undefined) clean.title = title;
        const status = cleanText(safeGet(listing, "status"), MAX_STATUS_LENGTH);
        if (status !== undefined) clean.status = status;
        out.push(clean);
    }
    return out;
}
