import { carInsights } from "./carInsights";

test("insights derive only from owner data", () => {
    const ins = carInsights({
        year: 2022, mileage_km: 60000,
        records: [
            { kind: "service", date: "2026-01-01", cost: 300 },
            { kind: "service", date: "2026-06-01", cost: 200 },
            { kind: "accident", date: "2025-01-01" },
        ],
    }, new Date("2026-12-12"));
    expect(ins.ageYears).toBe(5);
    expect(ins.avgKmPerYear).toBe(12000);
    expect(ins.lastService).toBe("2026-06-01");
    expect(ins.totalRecordedCost).toBe(500);
    expect(ins.accidents).toBe(1);
});

test("missing data stays null, never invented", () => {
    const ins = carInsights({}, new Date("2026-12-12"));
    expect(ins.ageYears).toBeNull();
    expect(ins.avgKmPerYear).toBeNull();
    expect(ins.totalRecordedCost).toBeNull();
});

test("malformed car data never crashes or invents insights", () => {
    const now = new Date("2026-12-21");
    expect(carInsights({ records: [null, "x", []] }, now).recordsCount).toBe(0);
    expect(carInsights({ year: true, mileage_km: 100 }, now).ageYears).toBeNull();
    expect(carInsights({ year: -5, mileage_km: 100 }, now).ageYears).toBeNull();
    expect(carInsights({ year: [2022], mileage_km: 100 }, now).ageYears).toBeNull();
    expect(carInsights({ year: 2022.9, mileage_km: 50000 }, now).ageYears).toBe(5);
    expect(carInsights({ year: 2022, mileage_km: -60000 }, now).avgKmPerYear).toBeNull();
    expect(carInsights({ year: 2022, mileage_km: Infinity }, now).avgKmPerYear).toBeNull();
    const ins = carInsights({ records: [
        { kind: "service", date: "garbage", cost: true },
        { kind: "service", date: "2999-01-01", cost: Infinity },
        { kind: "service", date: "2026-02-30", cost: 100 },
    ] }, now);
    expect(ins.lastService).toBeNull();
    expect(ins.totalRecordedCost).toBe(100);
    const summary = carInsights({ summary: {
        service_records_count: Infinity, last_service_date: true,
    } }, now);
    expect(summary.recordsCount).toBe(0);
    expect(summary.lastService).toBeNull();
    expect(carInsights({ year: 2022 }, "2026").ageYears).toBeGreaterThan(0);
    expect(carInsights("car", now)).toBeNull();
});
