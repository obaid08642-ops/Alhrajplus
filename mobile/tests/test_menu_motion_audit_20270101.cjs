// Menu/motion audit contract (mobile, 2027-01-01): real expo-blur
// liquid glass, shrink-on-scroll, swipe sections, long-press
// bottom-sheet shortcuts (thumb-reach search), icon squash,
// full-screen swipe-back, shrinking Header title. Push menu +
// velocity tilt rejected. Pure math executed for real; wiring
// asserted against source. Parity with web chromeMotion.js.
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");

const root = path.join(__dirname, "..");
const read = (rel) => fs.readFileSync(path.join(root, rel), "utf8");

const mathSrc = read("src/chromeMotion.js")
  .replace(/export const /g, "const ")
  .replace(/export function /g, "function ");
const mod = { exports: {} };
new Function("module", "exports", mathSrc + `
module.exports = { CHROME, compactChromeOf, swipeSectionIndexOf,
  edgeSwipeBackOf, magneticOffsetOf };`)(mod, mod.exports);
const m = mod.exports;

let s = { compact: false, anchorY: 0, dir: 0 };
s = m.compactChromeOf(s, 120);
assert.strictEqual(s.compact, false, "below enter threshold stays expanded");
s = m.compactChromeOf(s, 300);
assert.strictEqual(s.compact, true, "sustained scroll down compacts");
s = m.compactChromeOf({ compact: true, anchorY: 900 }, 10);
assert.strictEqual(s.compact, false, "near top expands");
assert.strictEqual(m.swipeSectionIndexOf(0, -80, 5, true, 4), 1, "RTL swipe advances");
assert.strictEqual(m.swipeSectionIndexOf(0, 80, 5, false, 4), 1, "LTR swipe advances");
assert.strictEqual(m.swipeSectionIndexOf(0, 80, 5, true, 4), null, "edge stays");
assert.strictEqual(m.edgeSwipeBackOf(386, -90, 4, 390, true), true);
assert.deepStrictEqual(m.magneticOffsetOf(1000, -1000), { x: 4, y: -4 });

// Web/mobile math parity: same constants in both copies.
const webMath = fs.readFileSync(
  path.join(root, "..", "frontend", "src", "lib", "chromeMotion.js"), "utf8");
for (const needle of ["compactEnterY: 240", "compactDelta: 48",
                      "swipeMinDx: 56", "longPressMs: 450"]) {
  assert.ok(webMath.includes(needle), `web parity ${needle}`);
  assert.ok(mathSrc.includes(needle), `mobile parity ${needle}`);
}

// Real blur dependency, pinned to the SDK 54 line, in the lockfile.
const pkg = JSON.parse(read("package.json"));
assert.strictEqual(pkg.dependencies["expo-blur"], "~15.0.8");
assert.ok(read("yarn.lock").includes('expo-blur@~15.0.8:\n  version "15.0.8"'));

const bar = read("src/components/FloatingTabBar.js");
for (const needle of [
  'require("expo-blur")', "BlurView", "tab-bar-blur", "tab-bar-specular",
  "experimentalBlurMethod", "dimezisBlurView", "glassBlurIntensity",
  "isReduceTransparencyEnabled", "useCompactChrome", "barHeight",
  "labelOpacity", "swipeSectionIndexOf", "PanResponder",
  "onLongPress={openSheet}", "tab-shortcut-sheet", "tab-shortcut-",
  'route: "Search"', "scaleX: 0.88", "selectionAsync",
]) assert.ok(bar.includes(needle), `FloatingTabBar wiring: ${needle}`);
// Identity law: glass is blur + translucent token surface + flat
// specular rim — never a gradient fill or a hand-written rgba tint.
const barCode = bar.replace(/\/\/[^\n]*/g, "").replace(/\/\*[\s\S]*?\*\//g, "");
assert.ok(!/gradient/i.test(barCode), "no gradient fill in tab bar");
assert.ok(!/rgba\(/.test(barCode), "no hand-written rgba in tab bar");
assert.ok(bar.includes("colors.mediaOverlay"), "sheet backdrop on token");

const scroll = read("src/scrollChrome.js");
assert.ok(scroll.includes("compactChromeOf") && scroll.includes("useCompactChrome"));
assert.ok(read("src/screens/HomeScreen.js").includes("reportChromeScroll"));
assert.ok(read("src/screens/ProfileScreen.js").includes("reportChromeScroll"));

const app = read("App.js");
assert.ok(app.includes("fullScreenGestureEnabled: true"), "swipe back anywhere (iOS)");
assert.ok(app.includes("gestureEnabled: true"));

const primitives = read("src/components/ui/primitives.js");
assert.ok(primitives.includes("useCompactChrome"), "shrinking Header title");

// Audit fixes: RTL-correct direction icons.
const auth = read("src/screens/AuthScreens.js");
assert.ok(auth.includes("I18nManager.isRTL") && auth.includes("ChevronRight"));
const phone = read("src/screens/PhoneVerificationScreen.js");
assert.ok(phone.includes("I18nManager.isRTL") && phone.includes("ArrowRight"));

console.log("menu/motion audit mobile contract: OK");
