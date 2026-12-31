// Phase 1-4 re-audit guards (2026-12-31): the brand mark must not
// depend on a binary that never reached the repo (/logo-shaary.png
// 404ed on splash + about), status copy carries no emoji, and the
// build must not run a logo-variant generator whose source is absent.
import fs from "fs";
import path from "path";

const root = path.join(__dirname, "..", "..", "..");
const read = (rel) => fs.readFileSync(path.join(root, rel), "utf8");

test("splash and about render the SVG ShaaryMark, not a missing PNG", () => {
    for (const rel of [
        "frontend/src/components/SplashScreen.js",
        "frontend/src/pages/StaticPages.js",
    ]) {
        const src = read(rel);
        expect(src).toContain("ShaaryMark");
        expect(src).not.toContain("/logo-shaary.png");
        expect(src).not.toContain("logo-haraj");
    }
});

test("no status-emoji copy remains in web UI sources", () => {
    const files = [
        "frontend/src/components/NotificationsPanel.js",
        "frontend/src/components/admin/AdminNotificationsPanel.js",
        "frontend/src/components/admin/AdminQuestionsPanel.js",
        "frontend/src/components/admin/SEOPanel.js",
        "frontend/src/components/admin/ThemePanel.js",
        "frontend/src/pages/StaticPages.js",
        "frontend/src/pages/VerifyEmailPage.js",
    ];
    for (const rel of files) {
        expect(read(rel)).not.toMatch(/[✅❌📤🌐💬]/u);
    }
});

test("build does not invoke the retired logo-variant generator", () => {
    const pkg = JSON.parse(read("frontend/package.json"));
    expect(pkg.scripts.build).not.toContain("generate-logo-variants");
    expect(pkg.scripts.start).not.toContain("generate-logo-variants");
    expect(fs.existsSync(path.join(root, "frontend/scripts/generate-logo-variants.js"))).toBe(false);
});

test("stray legacy files stay deleted", () => {
    for (const rel of ["=5.0.0", ".gitconfig", ".emergent/emergent.yml", "frontend/public/logo-haraj.png"]) {
        expect(fs.existsSync(path.join(root, rel))).toBe(false);
    }
});
