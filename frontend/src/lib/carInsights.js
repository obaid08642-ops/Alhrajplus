// Car insights from the owner's own car-file data only — no invented
// specs, no market claims. Anything without source data is null and
// the UI hides it.

// Mirror backend car_files._clean_number/_parse_date: booleans, arrays
// and objects are never numbers, values stay inside the backend ranges
// (year from 1920, mileage 0..5,000,000 km, cost 0..100,000,000), and a
// service date must be a real calendar date not beyond tomorrow
// (backend rejects record dates more than one day in the future).
function cleanNumber(value, lo, hi, integer = false) {
    let num;
    if (typeof value === "number") num = value;
    else if (typeof value === "string"
        && /^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/.test(value.trim())) {
        num = Number(value.trim());
    } else return null;
    if (!Number.isFinite(num) || num < lo || num > hi) return null;
    return integer ? Math.trunc(num) : num;
}

function validServiceDate(value, now) {
    if (typeof value !== "string") return null;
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
    if (!car || typeof car !== "object" || Array.isArray(car)) return null;
    const at = now instanceof Date && Number.isFinite(now.getTime())
        ? now : new Date();
    const year = cleanNumber(car.year, 1920, at.getFullYear() + 1, true);
    const mileage = cleanNumber(car.mileage_km, 0, 5_000_000, true);
    const ageYears = year && year <= at.getFullYear()
        ? Math.max(1, at.getFullYear() - year + 1) : null;
    const records = (Array.isArray(car.records) ? car.records : [])
        .filter((r) => r && typeof r === "object" && !Array.isArray(r));
    const serviceDates = records.filter((r) => r.kind === "service")
        .map((r) => validServiceDate(r.date, at)).filter(Boolean).sort();
    const summary = car.summary && typeof car.summary === "object"
        && !Array.isArray(car.summary) ? car.summary : {};
    const lastService = serviceDates.pop()
        || validServiceDate(summary.last_service_date, at);
    const costs = records
        .map((r) => cleanNumber(r.cost, 0, 100_000_000))
        .filter((c) => c !== null && c > 0);
    return {
        ageYears,
        avgKmPerYear: ageYears && mileage
            ? Math.round(mileage / ageYears) : null,
        recordsCount: records.length
            || cleanNumber(summary.service_records_count, 0, 500, true)
            || 0,
        lastService,
        totalRecordedCost: costs.length
            ? costs.reduce((a, b) => a + b, 0) : null,
        accidents: records.filter((r) => r.kind === "accident").length,
    };
}
