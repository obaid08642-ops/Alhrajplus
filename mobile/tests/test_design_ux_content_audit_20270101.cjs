// Design/UX/content audit 2027-01-01 (mobile contracts):
// city/category/brand/model/year are DB dropdowns, no fake
// trade-in POST, error != empty, touch/font floors.
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const read = (rel) => fs.readFileSync(path.join(__dirname, "..", rel), "utf8");

const cityPicker = read("src/components/CityPickerMobile.js");
assert.ok(cityPicker.includes('"/locations/children"'), "city picker reads DB locations");
assert.ok(cityPicker.includes('level: "adm2"'), "city picker is city-level");
assert.ok(cityPicker.includes("minHeight: 52"), "city picker touch floor");

const free = read("src/screens/FreeGrowthScreens.js");
assert.ok(free.includes('testID="entity-create-city"'), "entity city is a picker");
assert.ok(free.includes('testID="free-city-filter"'), "free section city filter parity");
assert.ok(free.includes('testID="free-error"'), "free error state distinct from empty");
assert.ok(!free.includes('placeholder={t("المدينة")}'), "no free-text city");

const auth = read("src/screens/AuthScreens.js");
assert.ok(auth.includes("CityPickerMobile"), "register city is a picker");
assert.ok(!auth.includes('placeholder={t("المدينة (اختياري)")}'), "no free-text register city");

const parity = read("src/screens/ParityScreens.js");
assert.ok(parity.includes('"/meta/categories"'), "market report categories from DB");
assert.ok(parity.includes("/meta/catalog/"), "market report brand/model from catalog");
assert.ok(!parity.includes("onChangeText={(v) => setCategory"), "no typed category slug");
assert.ok(!parity.includes("onChangeText={(v) => setCityId"), "no typed city id");

const cars = read("src/screens/MyCarsScreen.js");
assert.ok(cars.includes('testID="mycar-brand"'), "my-car brand picker");
assert.ok(cars.includes('testID="mycar-year"'), "my-car year picker");
assert.ok(!cars.includes("accessibilityLabel={key}"), "no raw English a11y labels");

const trade = read("src/components/TradeInPanelMobile.js");
assert.ok(trade.includes('testID="trade-in-brand"'), "trade-in brand picker");
assert.ok(!trade.includes('testID="trade-in-title"'), "no free-text trade-in title");

const gaps = read("src/screens/ReauditGapsScreen.js");
assert.ok(!gaps.includes("trade_in_value: 0"), "no fake zero-value trade-in POST");
assert.ok(gaps.includes('t("جدولة تجديد غدًا")'), "renew button labelled honestly");

const novel = read("src/components/Novel3Bits.js");
assert.ok(novel.includes("options={waitCats}"), "waitlist category picker");

assert.ok(!read("src/screens/PostScreen.js").includes("fontSize: 11"), "no sub-12 type");
assert.ok(!read("src/screens/HomeScreen.js").includes("minHeight: 40,"), "carousel CTA touch floor");

console.log("design/ux/content audit mobile contracts: ok");
