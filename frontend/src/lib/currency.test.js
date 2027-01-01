import {
    currencyCodeFor, currencyExponent, currencyForCountry,
    currencyLabelFor, formatMajor, majorToMinor, minorToMajor,
} from "./currency";

describe("currency isolation", () => {
    test("explicit label/code wins", () => {
        expect(currencyLabelFor({ currency: "ج.م", country_code: "SA" })).toBe("ج.م"); // i18n-data: currency symbol test fixture
        expect(currencyLabelFor({ currency: "EGP" })).toBe("ج.م"); // i18n-data: currency symbol test fixture
        expect(currencyCodeFor({ currency_code: "kwd" })).toBe("KWD");
    });
    test("missing currency derives from the record's own country, never Saudi", () => {
        expect(currencyLabelFor({ country_code: "EG" })).toBe("ج.م"); // i18n-data: currency symbol test fixture
        expect(currencyLabelFor({ country_code: "ae" })).toBe("د.إ"); // i18n-data: currency symbol test fixture
        expect(currencyCodeFor({ country_code: "EG" })).toBe("EGP");
    });
    test("unknown country/currency stays unknown (omit, do not invent SAR)", () => {
        expect(currencyLabelFor({})).toBe("");
        expect(currencyLabelFor({ country_code: "US" })).toBe("");
        expect(currencyCodeFor({ country_code: "XX" })).toBeNull();
        expect(currencyForCountry("EG")).toEqual({ code: "EGP", symbol: "ج.م" }); // i18n-data: currency symbol test fixture
    });
    test("malformed values never render or coerce", () => {
        expect(currencyLabelFor({ currency: { code: "SAR" } })).toBe("");
        expect(currencyLabelFor({ currency: ["SAR"] })).toBe("");
        expect(currencyLabelFor({ currency: 123, country_code: ["EG"] })).toBe("");
        expect(currencyLabelFor(null)).toBe("");
        expect(currencyCodeFor("EG")).toBeNull();
    });
});

describe("S17 ISO minor-unit exponents", () => {
    test("KWD/BHD/OMR are three-digit, SAR two-digit", () => {
        expect(currencyExponent("KWD")).toBe(3);
        expect(currencyExponent("KW")).toBe(3);
        expect(currencyExponent("BHD")).toBe(3);
        expect(currencyExponent("OMR")).toBe(3);
        expect(currencyExponent("SAR")).toBe(2);
        expect(currencyExponent("SA")).toBe(2);
        expect(currencyExponent("XX")).toBeNull();
    });
    test("conversions exact at each scale", () => {
        expect(majorToMinor(1.234, "KWD")).toBe(1234);
        expect(majorToMinor(1.23, "SAR")).toBe(123);
        // Exact decimal half-up: binary float Math.round gave
        // 100/101 for these typed prices (post-741 audit).
        expect(majorToMinor(1.005, "SAR")).toBe(101);
        expect(majorToMinor(1.015, "SAR")).toBe(102);
        expect(majorToMinor("1.005", "SAR")).toBe(101);
        expect(majorToMinor(1.2345, "KWD")).toBe(1235);
        expect(minorToMajor(1234, "KW")).toBe(1.234);
        expect(minorToMajor(123, "SA")).toBe(1.23);
        expect(formatMajor(1.234, "KWD")).toBe("1.234");
        expect(formatMajor(1.2, "KWD")).toBe("1.2");
    });
});
