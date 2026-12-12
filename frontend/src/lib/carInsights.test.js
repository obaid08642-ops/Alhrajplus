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
