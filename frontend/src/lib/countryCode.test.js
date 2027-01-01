import { resolvePageCountry } from "./countryCode";

// Audit 2027-01-01: Entities/Free read country?.code while
// CountryContext exposes a string, so every country silently became
// Saudi Arabia. These pin the normalization contract.
describe("resolvePageCountry", () => {
    test("string code from CountryContext stays itself (EG is not SA)", () => {
        expect(resolvePageCountry("EG")).toBe("EG");
        expect(resolvePageCountry("sa")).toBe("SA");
        expect(resolvePageCountry(" KW ")).toBe("KW");
    });
    test("object shapes from API payloads", () => {
        expect(resolvePageCountry({ code: "QA" })).toBe("QA");
        expect(resolvePageCountry({ country_code: "bh" })).toBe("BH");
    });
    test("unresolved/invalid never guesses Saudi Arabia", () => {
        expect(resolvePageCountry("")).toBe("");
        expect(resolvePageCountry(null)).toBe("");
        expect(resolvePageCountry(undefined)).toBe("");
        expect(resolvePageCountry("XX")).toBe("");
        expect(resolvePageCountry({})).toBe("");
        expect(resolvePageCountry(966)).toBe("");
    });
});
