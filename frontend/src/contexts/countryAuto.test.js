import { resolveCountryChoice } from "./CountryContext";

describe("auto country resolution", () => {
  test("manual saved choice always wins over IP/device", () => {
    expect(resolveCountryChoice({ manual: true, stored: "EG", ip: "SA", device: "AE" }))
      .toEqual({ country: "EG", source: "manual" });
  });
  test("IP wins over device/profile/stored auto (travel followed)", () => {
    expect(resolveCountryChoice({ manual: false, stored: "EG", ip: "KW", device: "AE", profile: "SA" }))
      .toEqual({ country: "KW", source: "ip" });
  });
  test("unsupported IP falls through to device, then profile, then stored", () => {
    expect(resolveCountryChoice({ ip: "FR", device: "QA" }).country).toBe("QA");
    expect(resolveCountryChoice({ ip: "US", device: "DE", profile: "BH" }).country).toBe("BH");
    expect(resolveCountryChoice({ ip: null, device: "", profile: "XX", stored: "OM" }).country).toBe("OM");
  });
  test("all sources fail -> SA default; malformed never coerced", () => {
    expect(resolveCountryChoice({ ip: ["EG"], device: 42, profile: {}, stored: "EGY" }))
      .toEqual({ country: "SA", source: "default" });
    expect(resolveCountryChoice()).toEqual({ country: "SA", source: "default" });
  });
  test("exactly 7 supported", () => {
    for (const c of ["SA", "AE", "KW", "QA", "BH", "OM", "EG"]) {
      expect(resolveCountryChoice({ ip: c }).country).toBe(c);
    }
    for (const c of ["JO", "LB", "IQ", "US", "FR"]) {
      expect(resolveCountryChoice({ ip: c }).country).toBe("SA");
    }
  });
});
