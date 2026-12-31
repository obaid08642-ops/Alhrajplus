// Frontend hardening guard (2026-12-31): explicit button types,
// documented div/span onClick exceptions, DesignPreview locked out
// of production bundles, privacy_ack + OCR-501 client contracts.
import fs from "fs";
import path from "path";
import { privacyRegionsOf, isOcrProviderUnavailable }
    from "../lib/privacyAck";

const SRC = path.join(__dirname, "..");

function walk(dir, out = []) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        if (entry.name === "node_modules") continue;
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) walk(full, out);
        else if (/\.jsx?$/.test(entry.name)) out.push(full);
    }
    return out;
}

// Extract JSX opening tags for `name`, respecting quotes and
// {expression} nesting (arrow handlers contain ">" characters).
function tagsOf(text, name) {
    const out = [];
    const re = new RegExp(`<${name}\\b`, "g");
    let m;
    while ((m = re.exec(text)) !== null) {
        let i = m.index + m[0].length;
        let depth = 0;
        let quote = null;
        while (i < text.length) {
            const c = text[i];
            if (quote) {
                if (c === "\\") i += 1;
                else if (c === quote) quote = null;
            } else if (c === '"' || c === "'" || c === "`") quote = c;
            else if (c === "{") depth += 1;
            else if (c === "}") depth -= 1;
            else if (c === ">" && depth === 0) break;
            i += 1;
        }
        out.push({
            attrs: text.slice(m.index + m[0].length, i),
            line: text.slice(0, m.index).split("\n").length,
        });
    }
    return out;
}

// Production source only: test fixtures may contain literal tag
// text (this file included) that is not rendered UI.
const files = walk(SRC).filter(
    (f) => !f.includes(`${path.sep}i18n${path.sep}`)
        && !f.includes(`${path.sep}__tests__${path.sep}`)
        && !/\.test\.jsx?$/.test(f));

test("every web <button> carries an explicit type", () => {
    const offenders = [];
    let total = 0;
    for (const file of files) {
        const text = fs.readFileSync(file, "utf8");
        for (const tag of tagsOf(text, "button")) {
            total += 1;
            if (!/\btype\s*=/.test(tag.attrs)) {
                offenders.push(
                    `${path.relative(SRC, file)}:${tag.line}`);
            }
            // A click handler must never double as implicit submit.
            if (/onClick/.test(tag.attrs)
                && /type\s*=\s*"submit"/.test(tag.attrs)) {
                offenders.push(
                    `submit+onClick ${path.relative(SRC, file)}:${tag.line}`);
            }
        }
    }
    expect(total).toBeGreaterThan(800);
    expect(offenders).toEqual([]);
});

test("div/span onClick only as documented safe exceptions", () => {
    // Safe exceptions, by construction:
    // 1. modal backdrop: role="presentation", closes only on
    //    self-click (e.target === e.currentTarget) or is a plain
    //    scrim; the dialog inside carries real buttons + Esc.
    // 2. gallery zoom surface: role="button" + tabIndex + Enter/
    //    Space onKeyDown (a real <button> would nest buttons).
    const offenders = [];
    let total = 0;
    for (const file of files) {
        const text = fs.readFileSync(file, "utf8");
        for (const name of ["div", "span"]) {
            for (const tag of tagsOf(text, name)) {
                if (!/onClick/.test(tag.attrs)) continue;
                total += 1;
                const backdrop = /role\s*=\s*"presentation"/
                    .test(tag.attrs);
                const keyboardButton = /role\s*=/.test(tag.attrs)
                    && /tabIndex/.test(tag.attrs)
                    && /onKeyDown/.test(tag.attrs);
                if (!backdrop && !keyboardButton) {
                    offenders.push(
                        `${path.relative(SRC, file)}:${tag.line} <${name}>`);
                }
            }
        }
    }
    expect(total).toBeGreaterThan(0);
    expect(offenders).toEqual([]);
});

test("DesignPreview sample page is import-gated for production", () => {
    const app = fs.readFileSync(path.join(SRC, "App.js"), "utf8");
    expect(app).toContain(
        'process.env.REACT_APP_DESIGN_PREVIEW === "1"');
    expect(app).toMatch(
        /REACT_APP_DESIGN_PREVIEW === "1"\s*\n?\s*\? lazy\(\(\) => import\("@\/pages\/DesignPreviewPage"\)\)\s*\n?\s*: null/);
    // No unconditional import of the sample page anywhere.
    for (const file of files) {
        if (file.endsWith("DesignPreviewPage.js")) continue;
        const text = fs.readFileSync(file, "utf8");
        const imports = text.match(/DesignPreviewPage/g) || [];
        if (imports.length && !file.endsWith("App.js")
            && !file.endsWith("frontendHardening.test.js")) {
            throw new Error(`ungated DesignPreview ref: ${file}`);
        }
    }
});

test("privacyRegionsOf parses only the real 422 gate", () => {
    const gate = { response: { status: 422, data: {
        code: "privacy_regions_detected",
        privacy_check: { faces: [{}, {}], plates: [{}] },
    } } };
    expect(privacyRegionsOf(gate)).toEqual({ faces: 2, plates: 1 });
    expect(privacyRegionsOf({ response: { status: 500, data: {
        code: "privacy_regions_detected",
        privacy_check: { faces: [{}], plates: [] },
    } } })).toBeNull();
    expect(privacyRegionsOf({ response: { status: 422, data: {
        code: "privacy_regions_detected",
        privacy_check: { faces: [], plates: [] },
    } } })).toBeNull();
    expect(privacyRegionsOf(null)).toBeNull();
    expect(privacyRegionsOf({ response: { status: 429, data: {
        code: "quota_exceeded" } } })).toBeNull();
});

test("isOcrProviderUnavailable matches the honest 501 only", () => {
    expect(isOcrProviderUnavailable({ response: { status: 501,
        data: { code: "not_implemented",
            feature: "possession_ocr_provider" } } })).toBe(true);
    expect(isOcrProviderUnavailable({ response: { status: 501,
        data: { code: "not_implemented", feature: "other" } } }))
        .toBe(false);
    expect(isOcrProviderUnavailable(null)).toBe(false);
});

test("autofill + possession clients wire ack/OCR handling", () => {
    const post = fs.readFileSync(
        path.join(SRC, "pages", "PostListing.js"), "utf8");
    expect(post).toContain("privacyRegionsOf(e)");
    expect(post).toContain("privacy_ack: true");
    const trust = fs.readFileSync(path.join(
        SRC, "components", "listings", "TrustSweepBits.js"), "utf8");
    expect(trust).toContain("isOcrProviderUnavailable(err)");
});
