import fs from "fs";
import path from "path";
import {
    PRICE_HISTORY_LABEL_KEYS, chartGeometry, currencySymbolFor,
    fillTemplate, formatChangePct, normalizePriceHistory,
} from "./priceHistory";

const payload = (points, extra = {}) => ({
    points,
    first_minor: points[0]?.price_minor,
    lowest_minor: Math.min(...points.map((p) => p.price_minor)),
    current_minor: points[points.length - 1]?.price_minor,
    change_pct: -20,
    currency_code: "SAR",
    ...extra,
});
const DOWN = payload([
    { price_minor: 100000, recorded_at: "2026-12-01T00:00:00Z" },
    { price_minor: 90000, recorded_at: "2026-12-10T00:00:00Z" },
    { price_minor: 80000, recorded_at: "2026-12-20T00:00:00Z" },
]);

describe("price-history contract normalization", () => {
    test("full contract payload: points, summary, direction, currency", () => {
        const h = normalizePriceHistory(DOWN);
        expect(h.points).toHaveLength(3);
        expect(h.firstMinor).toBe(100000);
        expect(h.lowestMinor).toBe(80000);
        expect(h.currentMinor).toBe(80000);
        expect(h.changePct).toBe(-20);
        expect(h.direction).toBe("down");
        expect(h.currencyCode).toBe("SAR");
        expect(h.firstAt).toBe(Date.parse("2026-12-01T00:00:00Z"));
        expect(h.lastAt).toBe(Date.parse("2026-12-20T00:00:00Z"));
    });

    test("hides on failure shapes: null, non-record, missing points", () => {
        expect(normalizePriceHistory(null)).toBeNull();
        expect(normalizePriceHistory(undefined)).toBeNull();
        expect(normalizePriceHistory("error")).toBeNull();
        expect(normalizePriceHistory([])).toBeNull();
        expect(normalizePriceHistory({})).toBeNull();
        expect(normalizePriceHistory({ points: "nope" })).toBeNull();
        expect(normalizePriceHistory({ points: [] })).toBeNull();
    });

    test("hides with a single valid point", () => {
        expect(normalizePriceHistory(payload([
            { price_minor: 5000, recorded_at: "2026-12-01T00:00:00Z" },
        ]))).toBeNull();
        // Two rows, one malformed -> still one valid point -> hidden.
        expect(normalizePriceHistory({ points: [
            { price_minor: 5000, recorded_at: "2026-12-01T00:00:00Z" },
            { price_minor: "abc", recorded_at: "2026-12-02T00:00:00Z" },
            { price_minor: 4000, recorded_at: "not-a-date" },
            null,
        ] })).toBeNull();
    });

    test("sorts by time, last wins per instant, derives missing summary", () => {
        const h = normalizePriceHistory({ points: [
            { price_minor: 80000, recorded_at: "2026-12-20T00:00:00Z" },
            { price_minor: 100000, recorded_at: "2026-12-01T00:00:00Z" },
            { price_minor: 95000, recorded_at: "2026-12-01T00:00:00Z" },
        ], currency_code: "egp" });
        expect(h.points.map((p) => p.priceMinor)).toEqual([95000, 80000]);
        expect(h.firstMinor).toBe(95000);
        expect(h.currentMinor).toBe(80000);
        expect(h.lowestMinor).toBe(80000);
        expect(h.changePct).toBe(-15.8);
        expect(h.direction).toBe("down");
        expect(h.currencyCode).toBe("EGP");
    });

    test("rise and flat directions; server lowest never above points", () => {
        const up = normalizePriceHistory(payload([
            { price_minor: 50000, recorded_at: "2026-12-01T00:00:00Z" },
            { price_minor: 60000, recorded_at: "2026-12-05T00:00:00Z" },
        ], { change_pct: 20, lowest_minor: 999999 }));
        expect(up.direction).toBe("up");
        expect(up.lowestMinor).toBe(50000);
        const flat = normalizePriceHistory(payload([
            { price_minor: 50000, recorded_at: "2026-12-01T00:00:00Z" },
            { price_minor: 50000, recorded_at: "2026-12-05T00:00:00Z" },
        ], { change_pct: 0 }));
        expect(flat.direction).toBe("flat");
        expect(flat.changePct).toBe(0);
    });

    test("hostile values never coerce into prices", () => {
        expect(normalizePriceHistory({ points: [
            { price_minor: true, recorded_at: "2026-12-01T00:00:00Z" },
            { price_minor: "0x10", recorded_at: "2026-12-02T00:00:00Z" },
        ] })).toBeNull();
        expect(normalizePriceHistory({ points: [
            { price_minor: 0, recorded_at: "2026-12-01T00:00:00Z" },
            { price_minor: 0, recorded_at: "2026-12-02T00:00:00Z" },
        ] })).toBeNull();
        const h = normalizePriceHistory({ points: [
            { price_minor: "100000", recorded_at: "2026-12-01T00:00:00Z" },
            { price_minor: 90000, recorded_at: "2026-12-02T00:00:00Z" },
        ], currency_code: "SA<script>", change_pct: "x" });
        expect(h.currencyCode).toBeNull();
        expect(h.changePct).toBe(-10);
    });

    test("over-long series downsamples keeping first, last, lowest", () => {
        const points = Array.from({ length: 1000 }, (_, i) => ({
            price_minor: 100000 - i,
            recorded_at: new Date(Date.UTC(2026, 0, 1) + i * 3600000).toISOString(),
        }));
        const h = normalizePriceHistory({ points, currency_code: "KWD" });
        expect(h.points.length).toBeLessThanOrEqual(242);
        expect(h.points[0].priceMinor).toBe(100000);
        expect(h.points[h.points.length - 1].priceMinor).toBe(99001);
        expect(Math.min(...h.points.map((p) => p.priceMinor))).toBe(99001);
    });
});

describe("price-history chart geometry + formatting", () => {
    test("time-scaled x, inverted y, lowest coordinate", () => {
        const h = normalizePriceHistory(DOWN);
        const geo = chartGeometry(h.points, 320, 96, 8, false);
        expect(geo.coords).toHaveLength(3);
        expect(geo.coords[0].x).toBe(8);
        expect(geo.coords[2].x).toBe(312);
        expect(geo.coords[0].y).toBe(8); // highest price at top
        expect(geo.coords[2].y).toBe(88); // lowest price at bottom
        expect(geo.lowestCoord.priceMinor).toBe(80000);
        expect(geo.linePoints.split(" ")).toHaveLength(3);
    });

    test("rtl mirrors x so oldest sits at reading start", () => {
        const h = normalizePriceHistory(DOWN);
        const geo = chartGeometry(h.points, 320, 96, 8, true);
        expect(geo.coords[0].x).toBe(312);
        expect(geo.coords[2].x).toBe(8);
    });

    test("flat series draws at mid-height; junk input is empty", () => {
        const flat = chartGeometry([
            { priceMinor: 500, recordedAt: 1 },
            { priceMinor: 500, recordedAt: 2 },
        ], 320, 96, 8, false);
        expect(flat.coords.every((c) => c.y === 48)).toBe(true);
        expect(chartGeometry(null).coords).toEqual([]);
        expect(chartGeometry([{ priceMinor: 1, recordedAt: 1 }]).linePoints).toBe("");
    });

    test("pct + template + symbol helpers", () => {
        expect(formatChangePct(-20)).toBe("20");
        expect(formatChangePct(12.54)).toBe("12.5");
        expect(formatChangePct(null)).toBe("");
        expect(fillTemplate("down {pct} from {first}", { pct: "20%" }))
            .toBe("down 20% from {first}");
        expect(currencySymbolFor("KWD")).toBe("د.ك");
        expect(currencySymbolFor("USD")).toBe("USD");
        expect(currencySymbolFor(null)).toBe("");
        expect(currencySymbolFor("SAR<script>")).toBe("");
    });
});

describe("price-history panel wiring (web)", () => {
    const root = path.join(__dirname, "..", "..", "..");
    const panel = fs.readFileSync(
        path.join(root, "frontend/src/components/listings/PriceHistoryPanel.js"), "utf8");
    const detail = fs.readFileSync(
        path.join(root, "frontend/src/pages/ListingDetail.js"), "utf8");

    test("consumes the contract endpoint and hides on failure", () => {
        expect(panel).toContain("/price-history");
        expect(panel).toContain("normalizePriceHistory(data)");
        expect(panel).toContain(".catch(");
        expect(panel).toContain("if (!id || !history) return null;");
    });

    test("plain SVG, no chart library, accessible summary", () => {
        expect(panel).toContain("<svg");
        expect(panel).toContain("<polyline");
        expect(panel).not.toMatch(/recharts|chart\.js|victory|nivo/);
        expect(panel).toContain('role="img"');
        expect(panel).toContain("aria-label");
        expect(panel).toContain('data-testid="price-history-panel"');
    });

    test("mounted lazy on listing detail, skipped for jobs", () => {
        expect(detail).toContain("PriceHistoryPanel");
        expect(detail).toContain("!isJobListing(listing)");
    });

    test("shared logic stays byte-identical with mobile", () => {
        expect(fs.readFileSync(path.join(root, "frontend/src/lib/priceHistory.js"), "utf8"))
            .toBe(fs.readFileSync(path.join(root, "mobile/src/priceHistory.js"), "utf8"));
    });

    test("all label keys translated in 5 languages + mobile tables", () => {
        const canonical = JSON.parse(fs.readFileSync(
            path.join(root, "frontend/src/auto_translations.json"), "utf8"));
        for (const key of PRICE_HISTORY_LABEL_KEYS) {
            expect(canonical[key]).toBeDefined();
            for (const lang of ["en", "ur", "hi", "bn", "fr"]) {
                expect(typeof canonical[key][lang]).toBe("string");
                expect(canonical[key][lang].trim()).not.toBe("");
                const mobile = fs.readFileSync(
                    path.join(root, `mobile/src/i18n/${lang}.js`), "utf8");
                expect(mobile).toContain(JSON.stringify(key));
            }
        }
    });
});
