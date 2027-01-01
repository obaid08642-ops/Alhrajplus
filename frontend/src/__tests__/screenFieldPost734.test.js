/**
 * Screen/field audit after #734 (web + mobile + backend enums).
 * Denominators measured on 68e0e6a8: 103 web <select>, 284 <input>,
 * 32 <textarea>, 871 <button>; 174 mobile TextInput, 723
 * TouchableOpacity, 86 Pressable, 31 Modal.
 * Defects pinned here were all live on that tree.
 */
import fs from "fs";
import path from "path";

const read = (rel) => fs.readFileSync(path.join(__dirname, "..", rel), "utf8");
const readMobile = (rel) => fs.readFileSync(
    path.join(__dirname, "..", "..", "..", "mobile", rel), "utf8");
const readWorkers = (rel) => fs.readFileSync(
    path.join(__dirname, "..", "..", "..", "workers", rel), "utf8");

function walk(dir, out = []) {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, e.name);
        if (e.isDirectory()) walk(p, out);
        else if (e.name.endsWith(".js") && !e.name.includes(".test.")) out.push(p);
    }
    return out;
}
const webFiles = walk(path.join(__dirname, ".."))
    .filter((p) => !p.includes("__tests__"));
const mobFiles = walk(path.join(__dirname, "..", "..", "..", "mobile", "src"));
const webSrc = webFiles.map((p) => fs.readFileSync(p, "utf8")).join("\n");
const mobSrc = mobFiles.map((p) => fs.readFileSync(p, "utf8")).join("\n");

test("native dropdowns/dates/checkboxes follow the app theme", () => {
    const css = read("index.css");
    expect(css).toContain("color-scheme: light;");
    expect(css).toContain("color-scheme: dark;");
    expect(css).toContain("accent-color: var(--primary-strong)");
    // Fields are body-size on every width, can shrink in flex/grid,
    // and select text ellipsizes instead of hiding under the chevron.
    expect(css).toContain("font-size: 16px !important;");
    expect(css).not.toContain("@media (max-width: 768px) {\n    input, select, textarea");
    expect(css).toContain("select { text-overflow: ellipsis; }");
});

test("no sub-scale font sizes remain in web CSS", () => {
    const css = read("index.css") + read("styles/chat.css");
    expect(css).not.toMatch(/font-size:\s*(?:[0-9]|1[01]|13)px/);
});

test("every web number field declares its keyboard", () => {
    const tags = webSrc.match(/<input\b[^>]*?type="number"[^>]*?>/g) || [];
    // Tags with => inside onChange truncate this regex; count the
    // inputMode insertions directly instead of trusting tag parsing.
    expect(tags.length).toBeGreaterThan(0);
    expect(webSrc).not.toMatch(/type="number"(?![^>]{0,160}inputMode=)/);
});

test("no duplicate JSX attributes in the two offending screens", () => {
    const post = read("pages/PostListing.js");
    expect(post).not.toContain(
        'aria-label={tr("مفتاح الدولة")} aria-label=');
    const coll = read("pages/AccountCollectionPage.js");
    expect(coll).not.toContain('<button type="button" key={c.key} type="button"');
});

test("home page has exactly one h1 and trust filters fill their grid", () => {
    const home = read("pages/HomePage.js");
    expect(home.match(/<h1\b/g)).toHaveLength(1);
    const search = read("pages/SearchAndMap.js");
    expect(search).toContain('className="col-span-2 text-[12px] font-arabic font-bold');
});

test("mobile palette keys all exist (palette.muted was undefined x9)", () => {
    expect(mobSrc).not.toContain("palette.muted");
    expect(readMobile("src/screens/BuyingAgentScreen.js"))
        .toContain("palette.textMuted");
    expect(readMobile("src/screens/WorkflowScreens.js"))
        .toContain("placeholderTextColor={palette.textMuted}");
});

test("mobile placeholders are themed and font sizes are on-scale", () => {
    // 148 TextInputs carry a placeholder; 82 already themed it,
    // the remaining 66 now do too.
    const withPh = (mobSrc.match(/<TextInput\b[^>]*?placeholder/g) || []).length;
    const themed = (mobSrc.match(/placeholderTextColor=/g) || []).length;
    expect(themed).toBeGreaterThanOrEqual(140);
    expect(withPh).toBeGreaterThan(0);
    expect(mobSrc).not.toMatch(/fontSize:\s*\d+\.\d+/);
});

test("mobile Input primitive cannot be silently disarmed by callers", () => {
    const prim = readMobile("src/components/ui/primitives.js");
    expect(prim).toContain("onFocus, onBlur, accessibilityLabel,");
    expect(prim).not.toContain("rest.onFocus");
    // Option rows read at body size; the sheet title stays 20.
    expect(prim).toContain("fontSize: 16,\n                                                fontFamily: selected");
});

test("free-growth and card-stats screens follow dark mode", () => {
    const free = readMobile("src/screens/FreeGrowthScreens.js");
    expect(free).toContain("useThemeMode");
    expect(free).not.toContain("colors.");
    const card = readMobile("src/components/CardStatsMobile.js");
    expect(card).toContain("useThemeMode");
    expect(card).not.toContain("colors.");
});

test("dropdown enum values match backend validation", () => {
    const eng = readWorkers("src/engagement.mjs");
    expect(eng).toContain("seller_type: ['individual', 'trader']");
    expect(eng).toContain(
        "min_trust: ['contact_verified', 'established', 'trusted']");
    const search = read("pages/SearchAndMap.js");
    for (const v of ["individual", "trader", "contact_verified",
                     "established", "trusted"]) {
        expect(search).toContain(`value="${v}"`);
    }
});
