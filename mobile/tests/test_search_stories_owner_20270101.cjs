// Owner report 2027-01-01 (mobile parity): static search placeholder,
// no header layout shift while typing, previous results/suggestions
// kept (no flicker), stories back+upload in every state with neutral
// wording, AI FAB never restores over the tab bar.
const assert = require("assert");
const fs = require("fs");
const path = require("path");
const read = (rel) => fs.readFileSync(path.join(__dirname, "..", rel), "utf8");

const home = read("src/screens/HomeScreen.js");
const search = read("src/screens/SearchScreen.js");
const reels = read("src/screens/ReelsScreen.js");
const fab = read("src/components/AIAssistantFab.js");

assert.ok(!home.includes("useRotatingPlaceholder"), "home static placeholder");
assert.ok(!search.includes("useRotatingPlaceholder"), "search static placeholder");
assert.ok(search.includes("const filterAnimStyle = { width: 52 }"),
  "filters entry does not collapse on focus");
assert.ok(search.includes("loading && results.length === 0"),
  "skeleton only when nothing to show");
assert.ok(search.includes("keep previous suggestions"),
  "suggestions kept on fetch error");

assert.ok(reels.includes("stateShell"), "stories state shell");
assert.ok(reels.includes('testID="reels-back-btn"'), "stories back in states");
assert.ok(reels.includes('testID="reels-upload-btn"'), "stories upload entry");
assert.ok(reels.includes("لا توجد قصص فيديو بعد"), "neutral empty title"); // i18n-data: source string under test
assert.ok(!reels.includes("متاحة الآن"), "no dialect time word"); // i18n-data: banned source string
assert.ok(reels.includes("كل الفئات"), "all-categories label kept"); // i18n-data: source string under test
assert.ok(reels.includes("minHeight: 44"), "chip touch target");

assert.ok(fab.includes("h - FAB_SIZE - 160"), "FAB saved pos reserves tab bar");
assert.ok(fab.includes('"ReelsTab"'), "FAB hidden on reels");

console.log("PASS search/stories owner fixes mobile parity");
