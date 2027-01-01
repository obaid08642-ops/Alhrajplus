// Discover slice 1 mobile regressions (2027-01-01): compare viewing
// must not overwrite the viewer's set, clear must not resurrect
// route ids, condition row reads condition, card compare-full
// tap gives feedback.
const fs = require("fs");
const path = require("path");
const root = path.join(__dirname, "..", "..");
const read = (rel) => fs.readFileSync(path.join(root, rel), "utf8");
let failures = 0;
const check = (name, ok) => {
  console.log(`${ok ? "PASS" : "FAIL"} ${name}`);
  if (!ok) failures++;
};

const compare = read("mobile/src/components/ListingCompareMobile.js");
check("route ids are display-only (no setCompareIds on load)",
  !compare.includes("await setCompareIds(ids.slice(0, 4))"));
check("clear empties instead of reloading route ids",
  compare.includes("await clearCompare(); setData(null); load([]);"));
check("per-item remove exists",
  compare.includes("compare-remove-${i.id}"));
check("condition row reads condition, not status",
  compare.includes('[t("الحالة"), (i) => i.condition || "—"]'));
check("duplicate route ids dedupe",
  compare.includes("new Set((routeIds"));

const card = read("mobile/src/components/ListingCard.js");
check("card compare-full feedback in both layouts",
  (card.match(/r\.ok === false/g) || []).length === 2);

if (failures) process.exit(1);
console.log("discover home/search mobile contracts ok");
