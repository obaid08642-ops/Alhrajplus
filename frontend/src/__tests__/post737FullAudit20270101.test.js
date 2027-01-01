// Post-#737 full audit (2027-01-01) guards:
// - SW read cache must respect Cache-Control (personalized
//   recommended answers private; cookie auth is invisible to SW)
// - no dead font preloads / manifest icons / false og dimensions
// - production Worker not exposed on workers.dev
// - i18n workflow least-privilege, no branch-name script interpolation
const fs = require("fs");
const path = require("path");
const ROOT = path.join(__dirname, "..", "..", "..");
const read = (p) => fs.readFileSync(path.join(ROOT, p), "utf8");

test("sw read cache only stores explicitly public responses", () => {
    const sw = read("frontend/public/sw.js");
    expect(sw).toContain("function isStorablePublic(res)");
    expect(sw).toContain("res.ok && isStorablePublic(res)");
    expect(sw).toMatch(/private\|no-store\|no-cache/);
});

test("index.html preloads no missing fonts and og dims match file", () => {
    const html = read("frontend/public/index.html");
    expect(html).not.toContain(".woff2");
    expect(html).toContain('og:image:width" content="512"');
    expect(html).toContain('og:image:height" content="512"');
    const png = fs.readFileSync(path.join(ROOT, "frontend/public/og-image.png"));
    expect(png.readUInt32BE(16)).toBe(512);
    expect(png.readUInt32BE(20)).toBe(512);
});

test("manifest icons all exist on disk", () => {
    const manifest = JSON.parse(read("frontend/public/manifest.webmanifest"));
    for (const icon of manifest.icons) {
        expect(fs.existsSync(path.join(ROOT, "frontend/public", icon.src)))
            .toBe(true);
    }
});

test("production worker workers_dev off, staging on", () => {
    const toml = read("workers/wrangler.toml");
    const [prod, staging] = toml.split("[env.staging]");
    expect(prod).toMatch(/^workers_dev = false$/m);
    expect(staging).toMatch(/^workers_dev = true$/m);
});

// i18n workflow least-privilege fix is owner-manual (workflow files
// are not pushed by Muse); documented in the PR body, not asserted.
