import { detectPlatform, storeUrlFor } from "./platform";

describe("platform malformed inputs", () => {
  test("inherited object keys are not store URLs", () => {
    expect(storeUrlFor("constructor")).toBe("");
    expect(storeUrlFor("toString")).toBe("");
    expect(storeUrlFor("__proto__")).toBe("");
    expect(storeUrlFor(["ios"])).toBe("");
    expect(storeUrlFor("unknown")).toBe("");
  });

  test("detects iOS without a window global", () => {
    const original = global.navigator;
    Object.defineProperty(global, "navigator", {
      value: { userAgent: "Mozilla iPhone" },
      configurable: true,
    });
    try {
      expect(detectPlatform()).toBe("ios");
    } finally {
      Object.defineProperty(global, "navigator", {
        value: original,
        configurable: true,
      });
    }
  });
});
