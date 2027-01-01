// Liquid motion contract (mobile, 2027-01-01): glass tab bar, pill
// glide, toggle squash, search expand, skeleton handoff, origin
// menu, button-to-progress, hold-to-confirm (danger only), liquid
// heart. Magnetic + velocity tilt rejected. Pure math executed for
// real; wiring asserted against source.
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");

const root = path.join(__dirname, "..");
const read = (rel) => fs.readFileSync(path.join(root, rel), "utf8");

const mathSrc = read("src/motionMath.js")
  .replace(/export const /g, "const ")
  .replace(/export function /g, "function ");
const mod = { exports: {} };
new Function("module", "exports", mathSrc + `
module.exports = { LIQUID_MOTION, hexWithAlpha, holdProgressOf,
  liquidHeartShouldPop };`)(mod, mod.exports);
const m = mod.exports;

assert.strictEqual(m.LIQUID_MOTION.glassAlphaLight, 0.74);
assert.strictEqual(m.LIQUID_MOTION.glassAlphaDark, 0.78);
assert.strictEqual(m.LIQUID_MOTION.glassBlurIntensity, 62);
assert.strictEqual(m.LIQUID_MOTION.holdMs, 900);
assert.strictEqual(m.hexWithAlpha("#FFFFFF", 0.82), "#FFFFFFd1");
assert.strictEqual(m.hexWithAlpha("#1C1C1E", 0.86), "#1C1C1Edb");
assert.strictEqual(m.hexWithAlpha("red", 0.5), "red", "solid fallback");
assert.strictEqual(m.hexWithAlpha(null, 0.5), null);
assert.strictEqual(m.hexWithAlpha("#FFFFFF", 7), "#FFFFFFff", "clamped");
assert.strictEqual(m.holdProgressOf(0), 0);
assert.strictEqual(m.holdProgressOf(450), 0.5);
assert.strictEqual(m.holdProgressOf(900), 1);
assert.strictEqual(m.holdProgressOf(99999), 1, "clamped");
assert.strictEqual(m.holdProgressOf(NaN), 0);
assert.strictEqual(m.liquidHeartShouldPop(false, true), true);
assert.strictEqual(m.liquidHeartShouldPop(true, true), false, "no mount pop");
assert.strictEqual(m.liquidHeartShouldPop(true, false), false, "unfav quiet");

const wiring = {
  "src/components/FloatingTabBar.js": [
    "hexWithAlpha", "glassAlphaLight", "tab-bar-pill", "onLayout",
    "useReducedMotion",
  ],
  "src/components/ui/motion.js": [
    "LiquidHeart", "OriginMenuView", "ButtonProgressBar",
    "liquidHeartShouldPop", "squash",
  ],
  "src/components/ui/primitives.js": [
    "ToggleSwitch", "HoldToConfirmButton", "tabs-pill",
    "holdProgressOf", "ButtonProgressBar", "accessibilityRole=\"switch\"",
  ],
  "src/components/ListingCard.js": ["LiquidHeart"],
  "src/components/Skeleton.js": ["useReducedMotion", "reduced"],
  "src/screens/SearchScreen.js": [
    "search-pill", // filter collapse removed: owner flicker report 2027-01-01
  ],
  "src/screens/AccountSettingsScreen.js": [
    "HoldToConfirmButton", "account-delete",
  ],
  "src/screens/PostScreen.js": ["post-publish-progress", "ButtonProgressBar"],
  "src/screens/ChatScreen.js": ["chat-send-progress", "ButtonProgressBar"],
  "src/screens/MoreScreens.js": ["ToggleSwitch", "notif-toggle-"],
  "src/screens/FreeGrowthScreens.js": ["ToggleSwitch"],
};
for (const [rel, needles] of Object.entries(wiring)) {
  const src = read(rel);
  for (const needle of needles) {
    assert.ok(src.includes(needle), `${rel} missing ${needle}`);
  }
}
// No heavy motion library was added. expo-blur is the one
// exception (owner 2027-01-01: true liquid-glass blur on native).
const pkg = JSON.parse(read("package.json"));
assert.strictEqual(pkg.dependencies["expo-blur"], "~15.0.8");
for (const banned of ["moti", "framer-motion", "motion"]) {
  assert.ok(!(banned in (pkg.dependencies || {})),
    `${banned} must not be added for liquid motion`);
}
assert.ok("react-native-reanimated" in pkg.dependencies);
const theme = read("src/theme.js");
for (const needle of ["TOUCH_MIN = 48", "label: 12, small: 14, body: 16",
                      "sm: 18, md: 22, lg: 26, xl: 30"]) {
  assert.ok(theme.includes(needle), `theme missing ${needle}`);
}
const bar = read("src/components/FloatingTabBar.js");
for (const needle of ["BAR_HEIGHT = 72", "FAB_W = 56", "FAB_H = 80",
                      "size={22}", "fontSize: 12"]) {
  assert.ok(bar.includes(needle), `tab bar missing ${needle}`);
}
console.log("liquid motion mobile contract ok");
