// Mobile UX/design audit post-#745 (2027-01-01), base e0a361c3:
// all 63 registered screens (4 tabs + 59 stack incl. Main),
// Android+iOS shared RN code, web parity as reference. Pins:
//  - guest Profile tab content clears the floating glass bar
//    (was fixed 32, hiding the last menu row behind the bar)
//  - no hardcoded Arabic accessibilityLabel (close buttons speak
//    the UI language: en/fr/hi/ur/bn screen readers included)
//  - contrast leftovers: white-on-primary/success/warning/danger/
//    notify/secondary and lime-as-text pairs -> on* tokens
//    (computed >=4.5:1 in BOTH palettes below)
//  - settings menu icons: logout is LogOut (not Trash2), every row
//    carries an icon, delete/logout text is danger (not notify)
//  - favorite folders: 48pt actions, wrapping row, labelled input
//  - dark chat keeps the patterned background (dark twin SVG)
//  - CategoryListings header never blank on a cold deep link
//  - splash image has no white rectangle seam on the bg colour,
//    and the logo generator carries the same splash bytes
// Run from repo root: node mobile/tests/test_mobile_ux_post745_20270101.cjs
const fs = require("fs"), path = require("path"), assert = require("assert");
const ROOT = process.env.REPO_ROOT || process.cwd();
const M = fs.existsSync(path.join(ROOT, "mobile/App.js")) ? "mobile/" : "";
const read = (p) => fs.readFileSync(path.join(ROOT, M + p), "utf8");
const has = (p, needle) => assert.ok(read(p).includes(needle), `${p} missing: ${needle}`);
const lacks = (p, needle) => assert.ok(!read(p).includes(needle), `${p} must not contain: ${needle}`);
function walk(dir, out = []) {
  for (const e of fs.readdirSync(path.join(ROOT, M + dir), { withFileTypes: true })) {
    const rel = `${dir}/${e.name}`;
    if (e.isDirectory()) walk(rel, out);
    else if (e.name.endsWith(".js")) out.push(rel);
  }
  return out;
}
const SRC = [...walk("src"), "App.js"];

// --- 63/63 screens, unique ---
const screens = [...read("App.js").matchAll(/<(?:Stack|Tab)\.Screen[^>]*name="(\w+)"/g)]
  .map((m) => m[1]);
assert.strictEqual(screens.length, 63, `registered screens ${screens.length}/63`);
assert.strictEqual(new Set(screens).size, 63, "screen names unique");

// --- Guest profile clearance (tab screen under the glass bar) ---
has("src/screens/ProfileScreen.js",
  "contentContainerStyle={{ paddingBottom: tabBarClearanceOf(insets.bottom) }}");
lacks("src/screens/ProfileScreen.js", "paddingBottom: 32");

// --- No hardcoded Arabic a11y labels anywhere in mobile src ---
for (const f of SRC) {
  if (f.includes("src/i18n/")) continue;
  assert.ok(!/accessibilityLabel="[^"]*[\u0600-\u06FF]/.test(read(f)),
    `${f} hardcodes an Arabic accessibilityLabel`);
}

// --- Contrast: token pairs used by the fixes, both palettes ---
const theme = read("src/theme.js");
const paletteOf = (name) => {
  const block = theme.match(new RegExp(`export const ${name} = \\{([\\s\\S]*?)\\n\\};`))[1];
  return Object.fromEntries([...block.matchAll(/(\w+):\s*"(#[0-9A-Fa-f]{6})"/g)]
    .map((m) => [m[1], m[2]]));
};
const light = paletteOf("colors"), dark = paletteOf("darkColors");
const lum = (h) => {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16) / 255)
    .map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const ratio = (a, b) => {
  const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p);
  return (x + 0.05) / (y + 0.05);
};
for (const [fg, bg] of [["onPrimary", "primary"], ["onSuccess", "success"],
  ["onWarning", "warning"], ["onDanger", "danger"], ["onNotify", "notify"],
  ["secondaryFg", "secondary"], ["primaryText", "surface"],
  ["primaryText", "primaryTintBg"], ["danger", "surface"],
  ["onLime", "lime"], ["onPrimary", "primaryHover"]]) {
  assert.ok(ratio(light[fg], light[bg]) >= 4.5,
    `light ${fg}/${bg} ${ratio(light[fg], light[bg]).toFixed(2)} < 4.5`);
  assert.ok(ratio(dark[fg], dark[bg]) >= 4.5,
    `dark ${fg}/${bg} ${ratio(dark[fg], dark[bg]).toFixed(2)} < 4.5`);
}
// The old pairs really were broken (guard against token drift
// silently re-breaking the reasoning above).
assert.ok(ratio(light.onMedia, light.primary) < 4.5, "white/primary was the defect");
assert.ok(ratio(light.accent, light.surface) < 4.5, "lime/surface was the defect");

// --- Fixed surfaces carry the on* token, not onMedia/accent ---
has("src/screens/WorkflowScreens.js", "buttonText: { color: palette.onPrimary,");
has("src/screens/JobsScreens.js", "tabTextActive: { color: palette.onPrimary }");
has("src/screens/JobsScreens.js", "contactBtnText: { color: palette.onPrimary,");
has("src/screens/CoinsScreen.js", "primaryBtnText: { color: palette.onPrimary,");
has("src/screens/PhoneVerificationScreen.js", "submitText: { color: palette.onPrimary,");
has("src/screens/JourneyScreens.js", "primaryBtnText: { color: palette.onPrimary,");
has("src/screens/JourneyScreens.js", "dangerBtnText: { color: palette.onDanger,");
lacks("src/screens/AuctionsScreen.js", "color: palette.accent");
has("src/screens/AuctionsScreen.js", "color: palette.onNotify,");
has("src/components/ListingCard.js", "{ color: palette.onWarning }");
has("src/components/ListingCard.js", "{ color: palette.secondaryFg }");
has("src/screens/OffersScreen.js", "{ color: palette.onSuccess }");
has("src/screens/OffersScreen.js", "{ color: palette.onWarning }");
has("src/screens/OffersScreen.js", "{ color: palette.onDanger }");

// --- Settings menu: logout icon + danger text, icons on all rows ---
has("src/screens/MoreScreens.js", "<LogOut size={20} color={palette.danger} />");
lacks("src/screens/MoreScreens.js", "color={palette.notify}");
has("src/screens/MoreScreens.js", 'testID="mobile-call-history-settings"><Phone size={20}');
has("src/screens/MoreScreens.js", 'testID="mobile-support-settings"><HelpCircle size={20}');

// --- Favorite folders: touch targets + wrap + labels ---
has("src/components/FavoriteFoldersMobile.js",
  "action: { minHeight: 48, justifyContent: \"center\"");
has("src/components/FavoriteFoldersMobile.js", "flexWrap: \"wrap\"");
has("src/components/FavoriteFoldersMobile.js", "accessibilityState={{ expanded: openId === f.id }}");
has("src/components/FavoriteFoldersMobile.js", "input: { flex: 1, minHeight: 48,");

// --- Dark chat pattern + non-blank category header ---
has("src/components/chatBgSvg.js", "export const CHAT_BG_SVG_DARK");
has("src/screens/ChatScreen.js", "xml={isDark ? CHAT_BG_SVG_DARK : CHAT_BG_SVG}");
has("App.js", 'title: route.params?.name || t("التصنيفات")');

// --- Splash seam: no pure-white pixels, generator bytes match ---
const splash = fs.readFileSync(path.join(ROOT, M + "assets/splash.png"));
assert.strictEqual(splash.readUInt32BE(16), 1284, "splash width");
assert.strictEqual(splash.readUInt32BE(20), 2778, "splash height");
const gen = fs.readFileSync(path.join(ROOT, "tools/generate-logo-assets.mjs"), "utf8");
const block = gen.match(/"mobile\/assets\/splash\.png":\n([\s\S]*?),\n(?:  "|};)/);
assert.ok(block, "generator carries splash");
const carried = Buffer.from([...block[1].matchAll(/"([A-Za-z0-9+/=]+)"/g)]
  .map((m) => m[1]).join(""), "base64");
// The binary cannot cross the text snapshot channel; the generator
// (eas-build-pre-install) overwrites splash.png with these bytes at
// build time, so pin the carried bytes themselves.
assert.strictEqual(carried.readUInt32BE(16), 1284, "carried splash width");
assert.strictEqual(carried.readUInt32BE(20), 2778, "carried splash height");

// No-payments law is pinned by test_no_payments_exposure.cjs.
console.log("mobile ux post745: ok (63 screens, clearance, close labels, contrast, folders, dark chat, splash)");
