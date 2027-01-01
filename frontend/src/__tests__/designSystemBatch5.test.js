// Batch 5 identity contract: every remaining screen (web + mobile +
// admin) and the whole-project sweep. Zero screens outside the Shaary
// identity: no manual hex, no gradients, no Tailwind palette classes,
// no UI emoji, no legacy brand names in visible surfaces, fonts >= 11,
// touch targets >= 44 on the swept chips/buttons.
// Documented exceptions (asserted as the ONLY ones):
// - token files themselves (index.css, mobile theme.js) define values;
// - legacy-rejection guard lists (web/mobile ThemeContext) must name
//   the old hex values to refuse them;
// - Google "G" official brand fills in Auth (provider guidance);
// - chat reaction emoji (user content) + legacy stored-message emoji
//   prefixes (protocol parsing);
// - emoji inside tr()/t() i18n keys: stripped from rendered output by
//   stripStatusEmoji (keys stay byte-identical for lookup);
// - plain-text share payload checkbox glyphs (not UI);
// - chat pattern SVG asset carries token values (static string).
import fs from "fs";
import path from "path";

const root = path.join(__dirname, "..", "..", "..");
const read = (rel) => fs.readFileSync(path.join(root, rel), "utf8");
const strip = (src) => src.replace(/\/\/[^\n]*/g, "").replace(/\/\*[\s\S]*?\*\//g, "");

function walk(rel, out = []) {
    for (const entry of fs.readdirSync(path.join(root, rel), { withFileTypes: true })) {
        const child = `${rel}/${entry.name}`;
        if (entry.isDirectory()) {
            if (entry.name !== "__tests__" && entry.name !== "i18n") walk(child, out);
        } else if (/\.(js|jsx)$/.test(entry.name)) out.push(child);
    }
    return out;
}

const EXEMPT = new Set([
    "frontend/src/contexts/ThemeContext.js",
    "mobile/src/theme.js",
    "mobile/src/ThemeContext.js",
    "mobile/src/components/chatBgSvg.js",
]);
const GOOGLE_G = ["#4285F4", "#34A853", "#FBBC05", "#EA4335"];
const ALL = [...walk("frontend/src"), ...walk("mobile/src")]
    .filter((rel) => !EXEMPT.has(rel) && !rel.endsWith(".test.js"));

describe("shaary identity batch 5 (rest + admin, whole-project sweep)", () => {
    test("inventory: every web page, mobile screen and admin panel is in scope", () => {
        const pages = fs.readdirSync(path.join(root, "frontend/src/pages")).filter((f) => f.endsWith(".js"));
        const screens = fs.readdirSync(path.join(root, "mobile/src/screens")).filter((f) => f.endsWith(".js"));
        const admin = fs.readdirSync(path.join(root, "frontend/src/components/admin")).filter((f) => f.endsWith(".js"));
        expect(pages.length).toBe(43); // +3 phase5-7 pages (adjacent/buying-agent/free-section/entities merged in)
        expect(screens.length).toBe(32); // +2 phase7 screens; orphan AdminDashboardScreen deleted in UI audit
        expect(admin.length).toBe(35);
        for (const f of pages) expect(ALL).toContain(`frontend/src/pages/${f}`);
        for (const f of screens) expect(ALL).toContain(`mobile/src/screens/${f}`);
        for (const f of admin) expect(ALL).toContain(`frontend/src/components/admin/${f}`);
    });

    test("zero manual hex / gradients / rgba outside documented exceptions", () => {
        const offenders = [];
        for (const rel of ALL) {
            let src = strip(read(rel));
            for (const hex of GOOGLE_G) src = src.split(hex).join("");
            if (/#[0-9A-Fa-f]{3,8}\b/.test(src)) offenders.push(`${rel}: hex`);
            if (/gradient/i.test(src)) offenders.push(`${rel}: gradient`);
            if (/rgba\(/.test(src)) offenders.push(`${rel}: rgba`);
        }
        expect(offenders).toEqual([]);
    });

    test("zero Tailwind palette classes and legacy brand token names in use", () => {
        const offenders = [];
        for (const rel of ALL) {
            const src = strip(read(rel));
            if (/\b(?:bg|text|border|ring|from|to|via|fill|stroke|divide|placeholder|outline|decoration|accent|caret|shadow)-(?:slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose)-\d{2,3}\b/.test(src)) offenders.push(`${rel}: palette`);
            if (/--brand-(?:navy|gold|sky)\b|\.brand(?:Navy|Gold|Sky)\b/.test(src)) offenders.push(`${rel}: legacy-token`);
            if (/logo-haraj/.test(src)) offenders.push(`${rel}: old-logo`);
        }
        expect(offenders).toEqual([]);
    });

    test("zero UI emoji/star/checkbox glyphs outside documented exceptions", () => {
        const offenders = [];
        for (const rel of ALL) {
            const lines = strip(read(rel)).split("\n").filter((line) =>
                !/tr\(|t\(|toast\./.test(line)
                && !line.includes('"❤️"')
                && !/legacy|startsWith\("📷|startsWith\("🎙|startsWith\("📍|\^\(📷|\^📷|\^🎙|\^📍|slice\("📷|slice\("🎙|slice\("📍|lines\.push/.test(line)
                && !line.includes('"✓"') && !line.includes('"✗"') && !line.includes('"✓ "'));
            if (/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}★☑☐]/u.test(lines.join("\n"))) offenders.push(rel);
        }
        expect(offenders).toEqual([]);
        // tr()/t() emoji is stripped at render, never visible:
        expect(read("frontend/src/contexts/I18nContext.js")).toContain("stripStatusEmoji");
    });

    test("minimum font 11 and swept touch targets >= 44", () => {
        const offenders = [];
        for (const rel of ALL) {
            const src = strip(read(rel));
            // Ternary sizes count too (compact ? 9 : 11 hid a sub-11
            // badge from the plain-literal sweep until post-736).
            if (/fontSize:[^,}]*\b(?:[0-9]|10)\b/.test(src)) offenders.push(`${rel}: fontSize<11`);
            if (/text-\[(?:[0-9]|10)px\]/.test(src)) offenders.push(`${rel}: text<11px`);
            if (/min-h-\[(?:3\d|4[0-3])px\]/.test(src)) offenders.push(`${rel}: min-h<44`);
        }
        expect(offenders).toEqual([]);
    });

    test("stories stay black with safe-area; auctions/offers/coins/mycars/seller/admin on tokens", () => {
        const reelsWeb = read("frontend/src/pages/ReelsPage.js");
        expect(reelsWeb).toContain("env(safe-area-inset-bottom)");
        expect(reelsWeb).toContain("bg-[var(--media-overlay)]");
        const reelsMobile = read("mobile/src/screens/ReelsScreen.js");
        expect(reelsMobile).toContain("useSafeAreaInsets");
        for (const rel of [
            "frontend/src/pages/AuctionsPage.js",
            "frontend/src/pages/CoinsPage.js",
            "frontend/src/pages/ComparePage.js",
            "frontend/src/pages/MyCarsPage.js",
            "frontend/src/pages/SellerDashboardPage.js",
            "frontend/src/pages/SellerStorefrontPage.js",
            "frontend/src/pages/AdminPage.js",
            "mobile/src/screens/AuctionsScreen.js",
            "mobile/src/screens/OffersScreen.js",
            "mobile/src/screens/CoinsScreen.js",
            "mobile/src/screens/MyCarsScreen.js",
        ]) {
            const src = read(rel);
            expect(src).toMatch(/var\(--(?:primary|brand-black|lime|bg)\)|palette\.(?:primary|bg|brandBlack)/);
        }
        // earned-only coins: no wallet surface on coins pages
        expect(strip(read("frontend/src/pages/CoinsPage.js"))).not.toMatch(/wallet/i);
        expect(strip(read("mobile/src/screens/CoinsScreen.js"))).not.toMatch(/wallet/i);
    });

    test("semantic tint tokens exist light+dark on both platforms", () => {
        const css = read("frontend/src/index.css");
        for (const tok of ["--danger-bg", "--success-bg", "--warning-bg", "--on-media-soft"]) {
            expect(css.split(tok).length - 1).toBeGreaterThanOrEqual(2);
        }
        const theme = read("mobile/src/theme.js");
        for (const key of ["dangerBg", "successBg", "warningBg", "onMediaSoft"]) {
            expect(theme.split(key).length - 1).toBeGreaterThanOrEqual(2);
        }
    });
});
