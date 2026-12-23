import { currencyCodeFor, currencyForCountry, currencyLabelFor } from "./currency";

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
