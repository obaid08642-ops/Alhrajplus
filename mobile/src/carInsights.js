// Mobile mirror of web lib/carInsights: owner's own car-file data
// only — no invented specs. Missing source data stays null/hidden.

// Mirror backend car_files._clean_number/_parse_date: booleans, arrays
// and objects are never numbers, values stay inside the backend ranges
// (year from 1920, mileage 0..5,000,000 km, cost 0..100,000,000), and a
// service date must be a real calendar date not beyond tomorrow
// (backend rejects record dates more than one day in the future).
// Every field read is getter-guarded and every scan is capped: a
// malformed payload must degrade to null/hidden, never crash the
// screen, hang it on a huge list/string, or surface a fake date/cost.
const MAX_RECORDS = 10000;
const MAX_NUMBER_TEXT = 32;
const MAX_DATE_TEXT = 64;

function safeIsArray(value) {
    try {
        return Array.isArray(value);
    } catch (_) {
        // Uninspectable (revoked proxy): treat as a malformed
        // container so callers reject/ignore it instead of reading it.
        return true;
    }
}

function safeGet(obj, key) {
    try {
        return obj?.[key];
    } catch (_) {
        return undefined;
    }
}

function cleanNumber(value, lo, hi, integer = false) {
    let num;
    if (typeof value === "number") num = value;
    else if (typeof value === "string" && value.length <= MAX_NUMBER_TEXT
        && /^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/.test(value.trim())) {
        num = Number(value.trim());
    } else return null;
    if (!Number.isFinite(num) || num < lo || num > hi) return null;
    return integer ? Math.trunc(num) : num;
}

function validServiceDate(value, now) {
    if (typeof value !== "string" || value.length > MAX_DATE_TEXT) return null;
    const text = value.trim();
    // Date only, or a real ISO time -- "2025-01-01Tgarbage" and
    // "2025-01-01 99:99" used to pass on the date prefix alone and
    // be shown verbatim as the last-service date.
    const match = /^(\d{4}-\d{2}-\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.\d{1,6})?)?(Z|[+-]\d{2}:?\d{2})?)?$/
        .exec(text);
    if (!match) return null;
    const [, day, hh, mm, ss, tz] = match;
    if (hh !== undefined
        && (Number(hh) > 23 || Number(mm) > 59 || Number(ss || 0) > 59)) {
        return null;
    }
    if (tz !== undefined && tz !== "Z") {
        const offset = /^[+-](\d{2}):?(\d{2})$/.exec(tz);
        if (!offset || Number(offset[1]) > 23 || Number(offset[2]) > 59) {
            return null;
        }
    }
    const parsed = new Date(`${day}T00:00:00Z`);
    if (Number.isNaN(parsed.getTime())
        || parsed.toISOString().slice(0, 10) !== day) return null;
    const tomorrow = new Date(now.getTime() + 24 * 60 * 60 * 1000);
    if (day > tomorrow.toISOString().slice(0, 10)) return null;
    if (hh !== undefined && tz !== undefined) {
        // A zoned datetime more than one day ahead is beyond the
        // backend window even when its calendar day is only
        // "tomorrow". Naive times keep the calendar-day rule, since
        // their zone is the device's, not UTC.
        const instant = new Date(text.replace(" ", "T"));
        if (Number.isNaN(instant.getTime())
            || instant.getTime() > now.getTime() + 24 * 60 * 60 * 1000) {
            return null;
        }
    }
    return text;
}

function serviceDateKey(text) {
    const zoned = /(?:Z|[+-]\d{2}:?\d{2})$/.test(text) && text.length > 10;
    const iso = zoned ? text.replace(" ", "T")
        : `${text.slice(0, 10)}T${text.length > 10 ? text.slice(11, 19) : "00:00:00"}Z`;
    const time = new Date(iso).getTime();
    return Number.isNaN(time) ? 0 : time;
}

export function carInsights(car, now = new Date()) {
    if (!car || typeof car !== "object" || safeIsArray(car)) return null;
    let at = new Date();
    try {
        // Copy the timestamp into a plain Date: a Date subclass with
        // throwing/lying getFullYear/toISOString must not crash or
        // spoof the year/future-window checks below.
        if (now instanceof Date && Number.isFinite(now.getTime())) {
            at = new Date(now.getTime());
        }
    } catch (_) { /* keep the fresh date */ }
    const year = cleanNumber(safeGet(car, "year"), 1920, at.getFullYear() + 1, true);
    const mileage = cleanNumber(safeGet(car, "mileage_km"), 0, 5_000_000, true);
    const ageYears = year && year <= at.getFullYear()
        ? Math.max(1, at.getFullYear() - year + 1) : null;
    const rawRecords = safeGet(car, "records");
    const records = [];
    if (safeIsArray(rawRecords)) {
        let declared = 0;
        try { declared = rawRecords.length; } catch (_) { declared = 0; }
        const limit = Math.min(
            Number.isFinite(declared) && declared > 0 ? declared : 0,
            MAX_RECORDS);
        for (let i = 0; i < limit; i += 1) {
            let record;
            try {
                record = rawRecords[i];
            } catch (_) {
                continue;
            }
            if (record && typeof record === "object" && !safeIsArray(record)) {
                records.push(record);
            }
        }
    }
    const serviceDates = records
        .filter((r) => safeGet(r, "kind") === "service")
        .map((r) => validServiceDate(safeGet(r, "date"), at))
        .filter(Boolean)
        .sort((a, b) => serviceDateKey(a) - serviceDateKey(b) || (a < b ? -1 : 1));
    const rawSummary = safeGet(car, "summary");
    const summary = rawSummary && typeof rawSummary === "object"
        && !safeIsArray(rawSummary) ? rawSummary : {};
    const lastService = serviceDates.pop()
        || validServiceDate(safeGet(summary, "last_service_date"), at);
    const costs = records
        .map((r) => cleanNumber(safeGet(r, "cost"), 0, 100_000_000))
        .filter((c) => c !== null && c > 0);
    return {
        ageYears,
        avgKmPerYear: ageYears && mileage
            ? Math.round(mileage / ageYears) : null,
        lastService,
        totalRecordedCost: costs.length
            ? costs.reduce((a, b) => a + b, 0) : null,
    };
}
