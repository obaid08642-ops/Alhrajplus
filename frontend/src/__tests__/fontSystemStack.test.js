// Regression: owner screenshot 2026-12-31 showed Arabic in a
// Nastaliq/Urdu-looking face because identity woff2 binaries are
// absent and the old stack named Nastaliq before system-ui.
import fs from "fs";
import path from "path";
const root = path.join(__dirname, "..", "..", "..");
const read = (rel) => fs.readFileSync(path.join(root, rel), "utf8");

describe("system font stack, no binary dependency", () => {
    test("web stacks are system-first, Nastaliq only under lang=ur", () => {
        const css = read("frontend/src/index.css");
        for (const m of css.matchAll(/--font-(?:heading|body):\s*([^;]+);/g)) {
            expect(m[1].trim().startsWith("-apple-system")).toBe(true);
            expect(m[1]).not.toMatch(/Nastaliq|Readex|Plex/);
        }
        const nastaliqLines = css.split("\n").filter(
            (l) => l.includes("Noto Nastaliq Urdu") && l.includes("font-family"));
        expect(nastaliqLines).toHaveLength(1);
        expect(nastaliqLines[0]).toContain('html[lang="ur"]');
        expect(read("frontend/public/index.html")).not.toContain("fonts/fonts.css");
        expect(read("frontend/public/fonts/fonts.css")).not.toContain("@font-face {");
        expect(read("frontend/tailwind.config.js")).not.toMatch(/Nastaliq|Readex|Plex/);
    });
    test("mobile names no font family and requires no ttf", () => {
        const theme = read("mobile/src/theme.js");
        expect(theme).toContain("headingFamily: undefined");
        expect(theme).not.toMatch(/ReadexPro|IBMPlex|Nastaliq/);
        const fonts = read("mobile/src/fonts.js");
        expect(fonts).not.toContain(".ttf");
        expect(fonts).toContain("FONT_ASSETS = {}");
    });
});
