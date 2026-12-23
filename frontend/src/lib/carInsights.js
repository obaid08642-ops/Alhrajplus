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

const isRecord = (v) => v !== null && typeof v === "object" && !Array.isArray(v);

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

function validServiceDate(value, now) {
    if (typeof value !== "string" || value.length > MAX_DATE_TEXT_LENGTH) return null;
    if (/[\u0000-\u001f\u007f]/.test(value)) return null;
    const text = value.trim();
    const day = text.slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}($|[T ])/.test(text)) return null;
    const parsed = new Date(`${day}T00:00:00Z`);
    if (Number.isNaN(parsed.getTime())
        || parsed.toISOString().slice(0, 10) !== day) return null;
    const tomorrow = new Date(now.getTime() + 24 * 60 * 60 * 1000);
    if (day > tomorrow.toISOString().slice(0, 10)) return null;
    return text;
}

export function carInsights(car, now = new Date()) {
    if (!isRecord(car)) return null;
    let at = null;
    try {
        if (now instanceof Date && Number.isFinite(now.getTime())) at = now;
    } catch (_) { at = null; }
    if (!at) at = new Date();
    let currentYear;
    try { currentYear = at.getFullYear(); } catch (_) { return null; }
    if (!Number.isSafeInteger(currentYear)) return null;
    const year = cleanNumber(safeGet(car, "year"), 1920, currentYear + 1, true);
    const mileage = cleanNumber(safeGet(car, "mileage_km"), 0, 5_000_000, true);
    const ageYears = year && year <= currentYear
        ? Math.max(1, currentYear - year + 1) : null;
    const rawRecords = safeGet(car, "records");
    const records = Array.isArray(rawRecords) ? rawRecords : [];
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
        const kind = safeGet(record, "kind");
        if (kind === "accident") accidents += 1;
        if (kind === "service") {
            const date = validServiceDate(safeGet(record, "date"), at);
            if (date && (lastService === null || date > lastService)) {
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
        lastService = validServiceDate(safeGet(summary, "last_service_date"), at);
    }
    return {
        ageYears,
        avgKmPerYear: ageYears && mileage
            ? Math.round(mileage / ageYears) : null,
        recordsCount: recordsCount
            || cleanNumber(safeGet(summary, "service_records_count"), 0, 500, true)
            || 0,
        lastService,
        totalRecordedCost,
        accidents,
    };
}
