// Mobile motion contract (2026-12-31): NumberFlow/dnd equivalents
// on Reanimated + Gesture Handler, approved press/stagger/sheet
// values, reduced-motion respect, no heavy motion libraries.
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");

const root = path.join(__dirname, "..");
const read = (rel) => fs.readFileSync(path.join(root, rel), "utf8");

// Pure math, executed for real.
const mathSrc = read("src/motionMath.js")
  .replace(/export const /g, "const ")
  .replace(/export function /g, "function ");
const mod = { exports: {} };
new Function("module", "exports", mathSrc + `
module.exports = { MOTION, staggerDelayMs, shouldStagger, digitValueOf,
  digitColumnsOf, formatAnimatedValue, reorderMove, dragTargetIndex,
  dragShiftSlots };`)(mod, mod.exports);
const m = mod.exports;

assert.strictEqual(m.MOTION.numberMs, 450);
assert.strictEqual(m.MOTION.pressMs, 120);
assert.strictEqual(m.MOTION.pressScale, 0.97);
assert.strictEqual(m.MOTION.staggerMs, 40);
assert.strictEqual(m.MOTION.staggerCap, 8);
assert.strictEqual(m.MOTION.sheetMs, 320);
assert.deepStrictEqual([...m.MOTION.sheetBezier], [0.32, 0.72, 0, 1]);

assert.strictEqual(m.staggerDelayMs(0), 0);
assert.strictEqual(m.staggerDelayMs(7), 280);
assert.strictEqual(m.staggerDelayMs(8), 0, "stagger capped at first 8");
assert.strictEqual(m.staggerDelayMs(100), 0);
assert.strictEqual(m.staggerDelayMs(-1), 0);
assert.strictEqual(m.shouldStagger(7), true);
assert.strictEqual(m.shouldStagger(8), false);

assert.strictEqual(m.digitValueOf("7"), 7);
assert.strictEqual(m.digitValueOf("٧"), 7);
assert.strictEqual(m.digitValueOf(","), null);
const cols = m.digitColumnsOf("86,500");
assert.deepStrictEqual(cols.map((c) => c.digit), [8, 6, null, 5, 0, 0]);
assert.strictEqual(cols[5].key, "d0", "units column keyed from right");
assert.strictEqual(m.digitColumnsOf("500")[2].key, "d0",
  "place columns stable when a leading digit appears");

assert.strictEqual(m.formatAnimatedValue(86500, { locale: "ar-SA" }), "86,500",
  "latin digits with grouping");
assert.strictEqual(m.formatAnimatedValue(12.5, { locale: "en-US" }), "12.5");
assert.strictEqual(m.formatAnimatedValue(NaN), "");
assert.strictEqual(m.formatAnimatedValue("x"), "");

assert.deepStrictEqual(m.reorderMove(["a", "b", "c"], 0, 2), ["b", "c", "a"]);
assert.deepStrictEqual(m.reorderMove(["a", "b", "c"], 2, 0), ["c", "a", "b"]);
const orig = ["a", "b"];
assert.strictEqual(m.reorderMove(orig, 0, 5), orig, "invalid target is a no-op");
assert.strictEqual(m.reorderMove(orig, -1, 1), orig);
assert.strictEqual(m.reorderMove(orig, 1, 1), orig);

assert.strictEqual(m.dragTargetIndex(0, 98, 98, 5, false), 1);
assert.strictEqual(m.dragTargetIndex(0, 98, 98, 5, true), 0, "RTL flips sign");
assert.strictEqual(m.dragTargetIndex(2, -98, 98, 5, true), 3);
assert.strictEqual(m.dragTargetIndex(0, 9999, 98, 3, false), 2, "clamped");
assert.strictEqual(m.dragShiftSlots(1, 0, 2), -1);
assert.strictEqual(m.dragShiftSlots(1, 2, 0), 1);
assert.strictEqual(m.dragShiftSlots(0, 0, 2), 0);
assert.strictEqual(m.dragShiftSlots(3, 0, 2), 0);

// Wiring: shared components exist and screens use them.
const motion = read("src/components/ui/motion.js");
for (const needle of ["AnimatedNumber", "PressableScale", "StaggerView",
  "useSheetEntrance", "useReducedMotion", "isReduceMotionEnabled",
  "reduceMotionChanged", "MOTION.numberMs", "accessibilityLabel"]) {
  assert.ok(motion.includes(needle), `motion.js missing ${needle}`);
}
const sortable = read("src/components/ui/SortableImages.js");
for (const needle of ["Gesture.Pan", "activateAfterLongPress(250)",
  "GestureDetector", "reorderMove", "labels.cover", "moveBack",
  "moveForward", "width: 44, height: 44"]) {
  assert.ok(sortable.includes(needle), `SortableImages missing ${needle}`);
}
const wiring = {
  "src/components/PriceDisplay.js": ["AnimatedNumber"],
  "src/components/AuctionPanelMobile.js": ["AnimatedNumber", "auction-current-bid"],
  "src/screens/CoinsScreen.js": ["AnimatedNumber", "coins-balance"],
  "src/components/ListingCard.js": ["PressableScale", "StaggerView"],
  "src/screens/PostScreen.js": ["SortableImages", "الرئيسية"],
  "src/components/ui/primitives.js": ["PressableScale", "useSheetEntrance"],
  "src/components/ui/feedback.js": ["useSheetEntrance"],
  "App.js": ["GestureHandlerRootView"],
};
for (const [file, needles] of Object.entries(wiring)) {
  const src = read(file);
  for (const needle of needles) {
    assert.ok(src.includes(needle), `${file} missing ${needle}`);
  }
}

// No heavy motion libraries were added; Reanimated/Gesture reused.
const pkg = JSON.parse(read("package.json"));
const deps = { ...pkg.dependencies, ...pkg.devDependencies };
assert.ok(deps["react-native-reanimated"], "reanimated present");
assert.ok(deps["react-native-gesture-handler"], "gesture handler present");
for (const banned of ["motion", "framer-motion", "@number-flow/react",
  "@dnd-kit/core", "liquid-glass-react", "react-bits", "animate-ui"]) {
  assert.ok(!deps[banned], `banned/heavy dependency added: ${banned}`);
}

// Theme tokens mirror the spec.
const theme = read("src/theme.js");
assert.ok(theme.includes("pressedScale: 0.97"));
assert.ok(theme.includes("sheetBezier: [0.32, 0.72, 0, 1]"));

console.log("PASS mobile motion: tokens, digit columns, reorder/drag math, wiring, no heavy libs");
