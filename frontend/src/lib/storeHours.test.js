import {
    normalizeStoreHours, serializeStoreHours, invalidStoreDays,
    storeHoursRows, isStoreOpenNow, cropRect, STORE_IMAGE_SPECS,
} from "./storeHours";

test("normalize: configured days, legacy text -> note, junk ignored", () => {
    const s = normalizeStoreHours({
        sat: { open: "09:00", close: "22:00" },
        fri: { closed: true },
        sun: { open: "99:99", close: "x" },
        text: "يوميًا",
    });
    expect(s.days.sat).toEqual({
        configured: true, closed: false, open: "09:00", close: "22:00",
    });
    expect(s.days.fri.configured).toBe(true);
    expect(s.days.fri.closed).toBe(true);
    expect(s.days.sun.configured).toBe(false);
    expect(s.days.mon.configured).toBe(false);
    expect(s.note).toBe("يوميًا");
    expect(normalizeStoreHours(null).note).toBe("");
    expect(normalizeStoreHours("9-5").note).toBe("9-5");
});

test("serialize: only configured days + note round-trip", () => {
    const state = normalizeStoreHours({
        sat: { open: "09:00", close: "22:00" }, fri: { closed: true },
        note: "ملاحظة",
    });
    expect(serializeStoreHours(state)).toEqual({
        sat: { closed: false, open: "09:00", close: "22:00" },
        fri: { closed: true },
        note: "ملاحظة",
    });
    expect(serializeStoreHours(normalizeStoreHours(null))).toEqual({});
});

test("invalidStoreDays flags equal/bad times on open days only", () => {
    const state = normalizeStoreHours({ sat: { open: "09:00", close: "22:00" } });
    state.days.sat.close = "09:00";
    state.days.fri = { configured: true, closed: true, open: "x", close: "y" };
    expect(invalidStoreDays(state)).toEqual(["sat"]);
});

test("storeHoursRows: sat..fri configured only", () => {
    const { rows, note } = storeHoursRows({
        fri: { closed: true }, sat: { open: "09:00", close: "22:00" },
        note: "ن",
    });
    expect(rows.map((r) => r.key)).toEqual(["sat", "fri"]);
    expect(note).toBe("ن");
});

test("isStoreOpenNow: normal, overnight spill, unknown", () => {
    // 2026-01-03 is a Saturday; 2026-01-04 Sunday.
    const hours = {
        sat: { open: "18:00", close: "02:00" },
        sun: { open: "09:00", close: "22:00" },
    };
    expect(isStoreOpenNow(hours, new Date(2026, 0, 3, 20, 0))).toBe(true);
    expect(isStoreOpenNow(hours, new Date(2026, 0, 4, 1, 0))).toBe(true);
    expect(isStoreOpenNow(hours, new Date(2026, 0, 4, 3, 0))).toBe(false);
    expect(isStoreOpenNow(hours, new Date(2026, 0, 4, 10, 0))).toBe(true);
    expect(isStoreOpenNow({ note: "x" }, new Date())).toBe(null);
    expect(isStoreOpenNow(null, new Date())).toBe(null);
});

test("cropRect: aspect, zoom, pan clamp, invalid", () => {
    expect(cropRect(1000, 1000, 1)).toEqual({ sx: 0, sy: 0, sw: 1000, sh: 1000 });
    const cover = cropRect(1500, 1000, 3);
    expect(cover.sw / cover.sh).toBeCloseTo(3, 1);
    expect(cover.sy).toBe(250);
    const zoomed = cropRect(1000, 1000, 1, 2, 0, 1);
    expect(zoomed).toEqual({ sx: 0, sy: 500, sw: 500, sh: 500 });
    expect(cropRect(0, 100, 1)).toBe(null);
    expect(cropRect(100, 100, 0)).toBe(null);
    expect(STORE_IMAGE_SPECS.logo.aspect).toBe(1);
    expect(STORE_IMAGE_SPECS.cover.aspect).toBe(3);
});
