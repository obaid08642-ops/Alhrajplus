// Car insights from the owner's own car-file data only — no invented
// specs, no market claims. Anything without source data is null and
// the UI hides it.
export function carInsights(car, now = new Date()) {
    if (!car) return null;
    const year = Number(car.year) || null;
    const mileage = Number(car.mileage_km) || null;
    const ageYears = year && year <= now.getFullYear()
        ? Math.max(1, now.getFullYear() - year + 1) : null;
    const records = Array.isArray(car.records) ? car.records : [];
    const service = records.filter((r) => r.kind === "service");
    const lastService = service
        .map((r) => r.date).filter(Boolean).sort().pop()
        || car.summary?.last_service_date || null;
    const costs = records.map((r) => Number(r.cost)).filter((c) => c > 0);
    return {
        ageYears,
        avgKmPerYear: ageYears && mileage
            ? Math.round(mileage / ageYears) : null,
        recordsCount: records.length
            || Number(car.summary?.service_records_count) || 0,
        lastService,
        totalRecordedCost: costs.length
            ? costs.reduce((a, b) => a + b, 0) : null,
        accidents: records.filter((r) => r.kind === "accident").length,
    };
}
