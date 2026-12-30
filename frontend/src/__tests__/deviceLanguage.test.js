import { resolveDeviceLanguage } from "@/contexts/I18nContext";

describe("resolveDeviceLanguage (owner rule 2026-12-31)", () => {
    test("supported device language wins, region stripped", () => {
        expect(resolveDeviceLanguage(["ur-PK", "en"])).toBe("ur");
        expect(resolveDeviceLanguage(["ar-EG"])).toBe("ar");
        expect(resolveDeviceLanguage(["fr-FR"])).toBe("fr");
        expect(resolveDeviceLanguage(["de-DE", "ar"])).toBe("ar");
    });
    test("detected but unsupported falls back to English", () => {
        expect(resolveDeviceLanguage(["de-DE"])).toBe("en");
        expect(resolveDeviceLanguage(["es", "pt-BR"])).toBe("en");
    });
    test("detection failure falls back to Arabic", () => {
        expect(resolveDeviceLanguage([])).toBe("ar");
        expect(resolveDeviceLanguage([undefined, null, "", 42, "__proto__"])).toBe("ar");
        expect(resolveDeviceLanguage(null)).toBe("ar");
    });
});
