// Browser-inspection fixes 2027-01-02: language/direction flash,
// AI panel horizontal overflow, SmartAppBanner "Open" CTA squeeze,
// footer missing on mobile + overflowing bottom row on desktop.
import fs from "fs";
import path from "path";

const ROOT = path.resolve(__dirname, "../../..");
const read = (p) => fs.readFileSync(path.join(ROOT, p), "utf8");

describe("browser language before first paint", () => {
    const boot = read("frontend/public/boot.js");
    test("boot resolves manual/browser language onto <html>", () => {
        expect(boot).toContain("hp_lang_manual");
        expect(boot).toContain("navigator.languages");
        expect(boot).toContain("document.documentElement.lang=lang");
        expect(boot).toContain('document.documentElement.dir=');
        // Allowlist only: unsupported valid tag -> en, failure -> ar.
        expect(boot).toContain('lang=saw?"en":"ar"');
    });
    test("crash boundary follows the resolved document language", () => {
        const idx = read("frontend/src/index.js");
        expect(idx).toContain("document.documentElement.lang");
        expect(idx).not.toContain('localStorage.getItem("hp_lang")');
    });
});

describe("AI overflow", () => {
    test("web bubbles break long words/URLs, list clips x-overflow", () => {
        const ai = read("frontend/src/components/AIAssistantWidget.js");
        expect(ai).toContain("[overflow-wrap:anywhere]");
        expect(ai).toContain("overflow-x-hidden");
    });
    test("mobile restore pill text shrinks inside maxWidth", () => {
        const fab = read("mobile/src/components/AIAssistantFab.js");
        expect(fab).toMatch(/restorePillText: \{[^}]*flexShrink: 1/);
    });
});

describe("Open-in-app banner fits small screens", () => {
    const banner = read("frontend/src/components/SmartAppBanner.js");
    test("CTA can shrink and truncate instead of overflowing", () => {
        expect(banner).toContain('className="min-w-0 max-w-[46vw]"');
        expect(banner).toContain('<span className="truncate">{ctaLabel}</span>');
        expect(banner).toContain("overflow-hidden");
    });
});

describe("footer on mobile, no overflow anywhere", () => {
    const footer = read("frontend/src/components/layout/Footer.js");
    const app = read("frontend/src/App.js");
    test("footer is not desktop-only and wraps its bottom row", () => {
        expect(footer).not.toContain("hidden lg:block");
        expect(footer).toContain("grid-cols-2 lg:grid-cols-5");
        expect(footer).toContain("flex flex-wrap");
        expect(footer).toContain("overflow-x-clip");
    });
    test("layout mounts it on mobile except own-CTA frames", () => {
        expect(app).toContain(
            "!/^\\/(map|post|chat|reels|listing\\/)/.test(bare)");
    });
});
