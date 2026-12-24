// Car insights from the owner's own car-file data only — no invented
// specs, no market claims. Anything without source data is null and
// the UI hides it.
//
// Mirror backend car_files._clean_number/_parse_date: booleans, arrays
// and objects are never numbers, values stay inside the backend ranges
// (year from 1920, mileage 0..5,000,000 km, cost 0..100,000,000), and a
// service date must be a real calendar date not beyond tomorrow
// (backend rejects record dates more than one day in the future).
//
// Hardening: every field is read through a guarded getter (one
// throwing accessor must not crash the insights card), records are
// scanned once with a hard cap (no unbounded filter/map/sort passes
// or retained date/cost arrays on a malformed payload), numeric and
// date strings are length-checked before any trim/regex work, and
// the retained last-service text is bounded instead of echoing an
// arbitrarily long payload string into the UI.
const MAX_RECORDS_SCANNED = 10000;
const MAX_NUMBER_TEXT_LENGTH = 32;
const MAX_DATE_TEXT_LENGTH = 64;

const safeGet = (obj, key) => {
    try { return obj[key]; } catch (_) { return undefined; }
};

const isRecord = (v) => {
    try {
        return v !== null && typeof v === "object" && !Array.isArray(v);
    } catch (_) {
        return false;
    }
};

const isArray = (v) => {
    try { return Array.isArray(v); } catch (_) { return false; }
};

function cleanNumber(value, lo, hi, integer = false) {
    let num;
    if (typeof value === "number") num = value;
    else if (typeof value === "string" && value.length <= MAX_NUMBER_TEXT_LENGTH
        && /^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/.test(value.trim())) {
        num = Number(value.trim());
    } else return null;
    if (!Number.isFinite(num) || num < lo || num > hi) return null;
    return integer ? Math.trunc(num) : num;
}

function validServiceDate(value, nowMs) {
    if (typeof value !== "string" || value.length > MAX_DATE_TEXT_LENGTH) return null;
    // Bidi/zero-width marks in the retained text would let a payload
    // visually reorder the displayed last-service date.
    if (/[\u0000-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/.test(value)) return null;
    const text = value.trim();
    // Date alone, or date + a real time (optional seconds/fraction and
    // zone). Trailing junk is not a service date and must not be
    // echoed into the UI as one.
    const m = /^(\d{4}-\d{2}-\d{2})(?:[Tt ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,9}))?)? ?([Zz]|[+-]\d{2}:?\d{2})?)?$/.exec(text);
    if (!m) return null;
    const day = m[1];
    const parsed = new Date(day + "T00:00:00Z");
    if (Number.isNaN(parsed.getTime())
        || parsed.toISOString().slice(0, 10) !== day) return null;
    const tomorrow = new Date(nowMs + 24 * 60 * 60 * 1000);
    if (day > tomorrow.toISOString().slice(0, 10)) return null;
    let key = parsed.getTime();
    if (m[2] !== undefined) {
        if (Number(m[2]) > 23 || Number(m[3]) > 59
            || (m[4] !== undefined && Number(m[4]) > 59)) return null;
        let zone = "Z";
        if (m[6] && m[6].toLowerCase() !== "z") {
            const digits = m[6].replace(":", "");
            if (Number(digits.slice(1, 3)) > 14
                || Number(digits.slice(3, 5)) > 59) return null;
            zone = digits.slice(0, 3) + ":" + digits.slice(3, 5);
        }
        const fraction = m[5] ? "." + (m[5] + "000").slice(0, 3) : "";
        const instant = Date.parse(day + "T" + m[2] + ":" + m[3] + ":"
            + (m[4] || "00") + fraction + zone);
        if (!Number.isFinite(instant)) return null;
        key = instant;
    }
    return { text, key };
}

export function carInsights(car, now = new Date()) {
    if (!isRecord(car)) return null;
    let atMs = null;
    try {
        if (now instanceof Date) {
            const t = now.getTime();
            if (Number.isFinite(t)) atMs = t;
        }
    } catch (_) { atMs = null; }
    let at = atMs === null ? null : new Date(atMs);
    if (!at || !Number.isFinite(at.getTime())) {
        atMs = Date.now();
        at = new Date(atMs);
    }
    let currentYear;
    try { currentYear = at.getFullYear(); } catch (_) { return null; }
    if (!Number.isSafeInteger(currentYear)) return null;
    const year = cleanNumber(safeGet(car, "year"), 1920, currentYear + 1, true);
    const mileage = cleanNumber(safeGet(car, "mileage_km"), 0, 5_000_000, true);
    const ageYears = year && year <= currentYear
        ? Math.max(1, currentYear - year + 1) : null;
    const rawRecords = safeGet(car, "records");
    const records = isArray(rawRecords) ? rawRecords : [];
    let total = 0;
    try { total = Math.min(records.length, MAX_RECORDS_SCANNED); } catch (_) { total = 0; }
    if (!Number.isSafeInteger(total) || total < 0) total = 0;
    let recordsCount = 0;
    let accidents = 0;
    let lastService = null;
    let totalRecordedCost = null;
    for (let i = 0; i < total; i += 1) {
        let record;
        try { record = records[i]; } catch (_) { continue; }
        if (!isRecord(record)) continue;
        recordsCount += 1;
        const rawKind = safeGet(record, "kind");
        const kind = typeof rawKind === "string" && rawKind.length <= 32
            ? rawKind.replace(/[\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g, "")
                .trim().toLowerCase()
            : "";
        if (kind === "accident") accidents += 1;
        if (kind === "service") {
            const date = validServiceDate(safeGet(record, "date"), atMs);
            if (date && (lastService === null || date.key > lastService.key)) {
                lastService = date;
            }
        }
        const cost = cleanNumber(safeGet(record, "cost"), 0, 100_000_000);
        if (cost !== null && cost > 0) {
            totalRecordedCost = (totalRecordedCost || 0) + cost;
        }
    }
    const rawSummary = safeGet(car, "summary");
    const summary = isRecord(rawSummary) ? rawSummary : {};
    if (!lastService) {
        lastService = validServiceDate(safeGet(summary, "last_service_date"), atMs);
    }
    return {
        ageYears,
        avgKmPerYear: ageYears && mileage !== null
            ? Math.round(mileage / ageYears) : null,
        recordsCount: recordsCount
            || cleanNumber(safeGet(summary, "service_records_count"), 0, 500, true)
            || 0,
        lastService: lastService ? lastService.text : null,
        totalRecordedCost: totalRecordedCost === null ? null
            : Math.round(totalRecordedCost * 100) / 100,
        accidents,
    };
}
