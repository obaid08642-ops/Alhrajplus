// Logo replacement (2027-01-01): every icon surface carries the new
// Shaary orange-bag mark, never the retired H artwork. In-app marks
// are the ShaaryMark SVG; binary surfaces are generated from the
// same mark (favicon/PWA/apple/og + mobile icon/adaptive/splash).
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const ROOT = path.join(__dirname, "..", "..", "..");
const read = (p) => fs.readFileSync(path.join(ROOT, p));
const pngSize = (p) => {
    const b = read(p);
    expect(b.subarray(1, 4).toString()).toBe("PNG");
    return [b.readUInt32BE(16), b.readUInt32BE(20)];
};

test("web icon surfaces are the new mark at exact sizes", () => {
    expect(pngSize("frontend/public/favicon-32.png")).toEqual([32, 32]);
    expect(pngSize("frontend/public/favicon-192.png")).toEqual([192, 192]);
    expect(pngSize("frontend/public/favicon-512.png")).toEqual([512, 512]);
    expect(pngSize("frontend/public/apple-touch-icon.png")).toEqual([180, 180]);
    expect(pngSize("frontend/public/og-image.png")).toEqual([512, 512]);
    expect(pngSize("frontend/public/favicon-maskable-512.png")).toEqual([512, 512]);
    const manifest = JSON.parse(read("frontend/public/manifest.webmanifest"));
    expect(manifest.icons.some((i) => i.purpose === "maskable")).toBe(true);
    for (const icon of manifest.icons) {
        expect(fs.existsSync(path.join(ROOT, "frontend/public", icon.src)))
            .toBe(true);
    }
});

test("mobile icon/splash surfaces are the new mark at exact sizes", () => {
    expect(pngSize("mobile/assets/icon.png")).toEqual([1024, 1024]);
    expect(pngSize("mobile/assets/adaptive-icon.png")).toEqual([1024, 1024]);
    expect(pngSize("mobile/assets/favicon.png")).toEqual([48, 48]);
    expect(pngSize("mobile/assets/splash.png")).toEqual([1284, 2778]);
    const app = JSON.parse(read("mobile/app.json"));
    expect(app.expo.icon).toBe("./assets/icon.png");
    // SDK 54: splash is the expo-splash-screen config plugin (the
    // legacy expo.splash key is deprecated and Android 12+ has no
    // full-screen splash); transparent bag over theme backgrounds,
    // dark variant included so dark-mode launches never flash light.
    expect(app.expo.splash).toBeUndefined();
    const splashPlugin = app.expo.plugins.find(
        (pl) => Array.isArray(pl) && pl[0] === "expo-splash-screen");
    expect(splashPlugin[1].image).toBe("./assets/adaptive-icon.png");
    expect(splashPlugin[1].backgroundColor).toBe("#F5F5F7");
    expect(splashPlugin[1].dark.backgroundColor).toBe("#0F0F10");
    const mobilePkg = JSON.parse(read("mobile/package.json"));
    expect(mobilePkg.dependencies["expo-splash-screen"]).toBe("~31.0.13");
    // Every entrypoint materialises the generated mark first: a
    // fresh clone otherwise ships the retired H binaries that are
    // still what git carries until this change lands.
    for (const script of ["start", "android", "ios", "web"]) {
        expect(mobilePkg.scripts[script])
            .toContain("generate-logo-assets.mjs");
    }
    const webPkg = JSON.parse(read("frontend/package.json"));
    expect(webPkg.scripts.prestart).toContain("generate-logo-assets.mjs");
    expect(webPkg.scripts.pretest).toContain("generate-logo-assets.mjs");
    // Orange bag foreground needs a light adaptive background.
    expect(app.expo.android.adaptiveIcon.backgroundColor).toBe("#FFFFFF");
});

test("no icon surface still hashes to the retired H artwork", () => {
    const retired = new Set([
        // sha256 of the pre-2027-01-01 mobile/assets/icon.png (H mark)
        "87bf244e246c27e2e63eb6c5131d32a64ac8ba3ab719f9cea8ed6b93822d142c",
        "bcca67dbb9a98ea50032ad9eaed7a0a7826ed8f64cac64e745ad22c214529257",
    ]);
    for (const rel of [
        "frontend/public/favicon-32.png", "frontend/public/favicon-192.png",
        "frontend/public/favicon-512.png", "frontend/public/apple-touch-icon.png",
        "frontend/public/og-image.png", "mobile/assets/icon.png",
        "mobile/assets/adaptive-icon.png", "mobile/assets/splash.png",
    ]) {
        const hash = crypto.createHash("sha256").update(read(rel)).digest("hex");
        expect(retired.has(hash)).toBe(false);
    }
});
