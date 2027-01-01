// Post-#740 mobile full audit (2027-01-01): design/UI/UX + errors
// across all 63 registered screens (4 tabs + 59 stack incl. Main),
// Android+iOS shared RN code, web parity as the reference. Pins:
//  - cold deep link carries Main underlay (Android back pops to tabs,
//    never exits the app from a linked screen)
//  - contrast: primary-as-text -> primaryText, white-on-primary ->
//    onPrimary, theme-flipping colours off fixed-dark call/media
//    surfaces, report dialog text off brandBlack, profile stats row
//  - RTL/LTR: no hardcoded textAlign:"right" (auto = start), search
//    input no forced writingDirection
//  - glass bar: compact tab target fits the 58 bar, active label
//    contrast on the pill, content/toast/banner clearance includes
//    the bottom safe-area inset
//  - latin digits: RelativeTimeFormat numberingSystem latn (bn),
//    buying-agent numeric filters accept Arabic-Indic digits
//  - empty state: buying-agent zero results explains, never silent
//  - chat: own-host links route in-app, bubble long-press is an
//    accessibility action, call-timeline status readable
//  - every TextInput carries an accessibilityLabel
// Run from repo root: node mobile/tests/test_post740_mobile_audit_20270101.cjs
const fs = require("fs"), path = require("path"), assert = require("assert");
const ROOT = process.env.REPO_ROOT || process.cwd();
const M = fs.existsSync(path.join(ROOT, "mobile/App.js")) ? "mobile/" : "";
const read = (p) => fs.readFileSync(path.join(ROOT, M + p), "utf8");
const has = (p, needle) => assert.ok(read(p).includes(needle), `${p} missing: ${needle}`);
const lacks = (p, needle) => assert.ok(!read(p).includes(needle), `${p} must not contain: ${needle}`);

function loadPure(p, names) {
  const src = read(p)
    .replace(/export const /g, "const ")
    .replace(/export function /g, "function ");
  const mod = { exports: {} };
  new Function("module", "exports", "require",
    src + `\nmodule.exports = { ${names.join(", ")} };`)(mod, mod.exports, require);
  return mod.exports;
}
function walk(dir, out = []) {
  for (const e of fs.readdirSync(path.join(ROOT, M + dir), { withFileTypes: true })) {
    const rel = `${dir}/${e.name}`;
    if (e.isDirectory()) walk(rel, out);
    else if (e.name.endsWith(".js")) out.push(rel);
  }
  return out;
}
const SRC = [...walk("src"), "App.js"];

// --- 63/63 screens still registered, unique ---
const screens = [...read("App.js").matchAll(/<(?:Stack|Tab)\.Screen[^>]*name="(\w+)"/g)]
  .map((m) => m[1]);
assert.strictEqual(screens.length, 63, `registered screens ${screens.length}/63`);
assert.strictEqual(new Set(screens).size, 63, "screen names unique");

// --- Deep-link Main underlay (Android back) ---
const { withMainUnderlay } = loadPure("src/deepLink.js", ["withMainUnderlay"]);
assert.deepStrictEqual(
  withMainUnderlay({ routes: [{ name: "ListingDetail", params: { id: "x" } }] }),
  { index: 1, routes: [{ name: "Main" }, { name: "ListingDetail", params: { id: "x" } }] });
const mainState = { routes: [{ name: "Main" }] };
assert.strictEqual(withMainUnderlay(mainState), mainState, "Main state untouched");
assert.strictEqual(withMainUnderlay(undefined), undefined);
assert.strictEqual(withMainUnderlay({ routes: [] }).routes.length, 0);
has("App.js", "return withMainUnderlay({ routes: [{ name: parsed.screen, params: parsed.params }] });");
has("App.js", "return withMainUnderlay(state);");

// --- Clearance helper (glass bar + safe area) ---
const { tabBarClearanceOf } = loadPure("src/motionMath.js", ["tabBarClearanceOf"]);
assert.strictEqual(tabBarClearanceOf(0), 124);
assert.strictEqual(tabBarClearanceOf(34), 158, "notched iPhone inset counted");
assert.strictEqual(tabBarClearanceOf(undefined), 124);
assert.strictEqual(tabBarClearanceOf(-5), 124);
assert.strictEqual(tabBarClearanceOf(9999), 324, "inset clamped");
for (const p of ["src/screens/HomeScreen.js", "src/screens/ProfileScreen.js",
  "src/screens/ChatScreen.js", "src/components/ui/feedback.js", "App.js"]) {
  has(p, "tabBarClearanceOf(insets.bottom)");
}

// --- Glass bar compact target + active label contrast ---
const bar = "src/components/FloatingTabBar.js";
has(bar, "compact && { minHeight: 48 }");
has(bar, "activeLabelColor: tabBarColorOf(p.primaryText)");
has(bar, "colors.activeLabelColor || colors.activeColor");
has(bar, 'testID="tab-bar-blur"');
has(bar, 'experimentalBlurMethod="dimezisBlurView"');

// --- Contrast tokens computed from theme.js (both palettes) ---
const theme = read("src/theme.js");
const paletteOf = (name) => {
  const block = theme.match(new RegExp(name + " = \\{([\\s\\S]*?)\\n\\};"))[1];
  return Object.fromEntries([...block.matchAll(/(\w+): "(#[0-9A-Fa-f]{6})"/g)]
    .map((m) => [m[1], m[2]]));
};
const lum = (h) => {
  const c = [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16) / 255)
    .map((x) => (x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4));
  return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
};
const cr = (a, b) => {
  const [x, y] = [lum(a), lum(b)];
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
};
for (const name of ["colors", "darkColors"]) {
  const p = paletteOf(name);
  for (const [fg, bg] of [["text", "bg"], ["text", "surface"], ["textMuted", "surface"],
    ["primaryText", "surface"], ["primaryText", "primaryTintBg"], ["onPrimary", "primary"],
    ["onLime", "lime"], ["onNotify", "notify"], ["danger", "dangerBg"],
    ["success", "successBg"], ["warning", "warningBg"], ["onDanger", "danger"],
    ["onSuccess", "success"], ["onWarning", "warning"], ["onBubbleOwn", "bubbleOwn"]]) {
    assert.ok(cr(p[fg], p[bg]) >= 4.5, `${name} ${fg}/${bg} ${cr(p[fg], p[bg]).toFixed(2)} < 4.5`);
  }
}
// The defect classes are gone from the whole tree.
for (const p of SRC) {
  const s = read(p);
  assert.ok(!/color: (palette|safeColors|safePalette)\.primary\b/.test(s),
    `${p}: primary (#FF6A00, 2.87:1) used as text colour`);
  assert.ok(!/color: palette\.primaryHover\b/.test(s),
    `${p}: primaryHover used as text colour`);
  assert.ok(!s.includes('textAlign: "right"'), `${p}: hardcoded right alignment breaks LTR`);
  assert.ok(!/fontSize: 11\b/.test(s), `${p}: 11px text below the 12 floor`);
  assert.ok(!s.includes("كل الحراج"), `${p}: old-brand all-categories label`);
}
lacks("src/screens/SearchScreen.js", 'writingDirection: "rtl"');
lacks("src/components/ReportDialogMobile.js", "color: palette.brandBlack");
has("src/components/ReportDialogMobile.js", "chipTextActive: { color: palette.onDanger }");
lacks("src/components/NativeVoiceCall.native.js", "name: { color: palette.bg,");
lacks("src/components/NativeVoiceCall.native.js", "status: { color: palette.border,");
lacks("src/screens/ChatScreen.js", "color: palette.border, fontSize: 12, fontWeight");
has("src/screens/ProfileScreen.js", "backgroundColor: palette.onMediaSoft,\n    borderRadius: 16,");
has("src/components/NotificationBell.js", "width: 48, height: 48,");
has("src/components/NotificationBell.js", "badgeText: { color: palette.onNotify");

// --- Latin digits everywhere ---
has("src/components/ListingCard.js", 'numberingSystem: "latn"');
assert.ok(!/[٠-٩]/.test(new Intl.RelativeTimeFormat("bn",
  { numeric: "auto", numberingSystem: "latn" }).format(-3, "day")), "bn relative time latin");
has("src/screens/BuyingAgentScreen.js", "toLatinDigits(String(v ?? \"\"))");

// --- Buying agent: empty explains, disabled looks disabled ---
has("src/screens/BuyingAgentScreen.js", 'testID="buying-agent-empty"');
has("src/screens/BuyingAgentScreen.js", "searched && results.length === 0");
has("src/screens/BuyingAgentScreen.js", "(busy || !text.trim()) && { opacity: 0.55 }");

// --- Chat: in-app own-host links + bubble a11y action ---
has("src/screens/ChatScreen.js", "parseDeepLink(url, OWN_HOSTS)");
has("src/screens/ChatScreen.js", "isPublicLinkScreen(parsed.screen)");
has("src/screens/ChatScreen.js", 'accessibilityActions={[{ name: "longpress"');
has("src/screens/ChatScreen.js", "onAccessibilityAction");

// --- Every TextInput labelled (tag may span lines) ---
let inputs = 0;
for (const p of SRC) {
  const s = read(p);
  for (const m of s.matchAll(/<TextInput\b/g)) {
    inputs++;
    const tag = s.slice(m.index, m.index + 1400);
    const end = tag.indexOf("/>");
    assert.ok(tag.slice(0, end > 0 ? end : 1400).includes("accessibilityLabel"),
      `${p}:${s.slice(0, m.index).split("\n").length} TextInput without accessibilityLabel`);
  }
}
assert.ok(inputs >= 170, `TextInput census ${inputs}`);

// --- Primitives: chip label, chevron, toggle track, dead logo ---
const prim = "src/components/ui/primitives.js";
has(prim, 'accessibilityLabel={typeof children === "string" ? children : undefined}');
has(prim, 'rotate: isOpen ? "180deg" : "0deg"');
has(prim, "backgroundColor: checked ? palette.primary : palette.borderStrong,");
has(prim, "disabled={!onLogoPress}");

// --- Laws: no payments surface, earned coins only, كل الفئات ---
for (const p of SRC) {
  const s = read(p);
  assert.ok(!/wallet|محفظة/.test(s) || /earned|مكتسبة|legacy|redirect|never/i.test(s),
    `${p}: wallet mention outside earned-only/legacy context`);
}
has("src/screens/MapScreen.native.js", 'chip(t("كل الفئات")');

console.log(`PASS post740 mobile audit: 63/63 screens, ${inputs} labelled inputs, contrast/RTL/glass/deep-link pins green`);
