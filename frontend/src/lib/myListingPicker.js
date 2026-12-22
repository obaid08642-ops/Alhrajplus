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
const isRecord = (v) => v !== null && typeof v === "object" && !Array.isArray(v);

const cleanId = (value) => {
    if (typeof value === "number") {
        return Number.isSafeInteger(value) && value > 0 ? value : null;
    }
    if (typeof value === "string") {
        const trimmed = value.trim();
        return trimmed ? trimmed : null;
    }
    return null;
};

const cleanText = (value) => (
    typeof value === "string" && value.trim() ? value : undefined
);

export function rowsOfMine(payload) {
    const rows = Array.isArray(payload) ? payload
        : Array.isArray(payload?.items) ? payload.items : [];
    const seen = new Set();
    const out = [];
    for (const row of rows) {
        if (!isRecord(row)) continue;
        // A present-but-malformed listing wrapper drops the row rather
        // than falling back to wrapper fields of unknown meaning.
        const listing = row.listing == null ? row
            : isRecord(row.listing) ? row.listing : null;
        if (!listing) continue;
        const id = cleanId(listing.id);
        if (id === null || seen.has(String(id))) continue;
        seen.add(String(id));
        const clean = { id };
        const title = cleanText(listing.title);
        if (title !== undefined) clean.title = title;
        const status = cleanText(listing.status);
        if (status !== undefined) clean.status = status;
        out.push(clean);
    }
    return out;
}
