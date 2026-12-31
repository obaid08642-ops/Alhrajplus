/**
 * Design/UX/content audit 2027-01-01 (all screens, web+mobile).
 * Defects pinned: classified free-text fields that must be DB
 * dropdowns (city, category, brand/model/year/trim, admin country),
 * mislabelled junk-drawer actions incl. a fake zero-value trade-in
 * POST, error-as-empty, and sub-44px touch targets hidden in
 * shared class/style variables.
 */
import fs from "fs";
import path from "path";

const read = (rel) => fs.readFileSync(path.join(__dirname, "..", rel), "utf8");
const readMobile = (rel) => fs.readFileSync(
    path.join(__dirname, "..", "..", "..", "mobile", rel), "utf8");

test("city is a DB dropdown everywhere it was free text", () => {
    const picker = read("components/CityPicker.js");
    expect(picker).toContain('"/locations/children"');
    expect(picker).toContain('level: "adm2"');
    expect(picker).toContain("min-h-12");
    const entities = read("pages/EntitiesPage.js");
    expect(entities).toContain('testId="entity-create-city"');
    expect(entities).toContain('testId="entity-edit-city"');
    expect(entities).not.toContain("placeholder={tr(\"المدينة\")}");
    const free = read("pages/FreeSectionPage.js");
    expect(free).toContain('testId="free-city-filter"');
    const mobPicker = readMobile("src/components/CityPickerMobile.js");
    expect(mobPicker).toContain('"/locations/children"');
    expect(mobPicker).toContain('level: "adm2"');
    const mobFree = readMobile("src/screens/FreeGrowthScreens.js");
    expect(mobFree).toContain('testID="entity-create-city"');
    expect(mobFree).toContain('testID="free-city-filter"');
    const auth = readMobile("src/screens/AuthScreens.js");
    expect(auth).toContain("CityPickerMobile");
    expect(auth).not.toContain('placeholder={t("المدينة (اختياري)")}');
});

test("market report mobile picks from lists, never typed slugs", () => {
    const src = readMobile("src/screens/ParityScreens.js");
    expect(src).toContain('testID="market-report-category"');
    expect(src).toContain('"/meta/categories"');
    expect(src).toContain("/meta/catalog/");
    expect(src).toContain("CityPickerMobile");
    expect(src).not.toContain('placeholder={t("الفئة")} />');
    expect(src).not.toContain("onChangeText={(v) => setCategory");
    expect(src).not.toContain("onChangeText={(v) => setCityId");
});

test("my-cars brand/model/year/trim are lists with cascade reset", () => {
    const web = read("pages/MyCarsPage.js");
    expect(web).toContain('aria-label={tr("الفئة (اختياري)")} className={inputCls} value={form.trim}');
    expect(web).toContain("<select aria-label={tr(\"سنة الصنع\")}");
    expect(web).toContain('k === "brand" ? { ...f, brand: v, model: "", trim: "" }');
    expect(web).toContain("min-h-12 rounded-xl");
    const mob = readMobile("src/screens/MyCarsScreen.js");
    expect(mob).toContain('testID="mycar-brand"');
    expect(mob).toContain('testID="mycar-model"');
    expect(mob).toContain('testID="mycar-year"');
    expect(mob).not.toContain("accessibilityLabel={key}");
    expect(mob).toContain("minHeight: 48");
});

test("trade-in composes title from brand/model/year pickers", () => {
    const web = read("components/TradeInPanel.js");
    expect(web).toContain('data-testid="trade-in-brand"');
    expect(web).toContain('data-testid="trade-in-model"');
    expect(web).toContain('data-testid="trade-in-year"');
    expect(web).not.toContain('data-testid="trade-in-title"');
    const mob = readMobile("src/components/TradeInPanelMobile.js");
    expect(mob).toContain('testID="trade-in-brand"');
    expect(mob).not.toContain('testID="trade-in-title"');
    expect(mob).toContain('accessibilityLabel={t("القيمة التي تقدّرها لسيارتك")}');
});

test("admin country filters are selects of supported countries", () => {
    for (const rel of ["components/admin/ListingsPanel.js",
        "components/admin/UsersPanel.js",
        "components/admin/VisitorsPanel.js"]) {
        const src = read(rel);
        expect(src).toContain("COUNTRIES.map");
        expect(src).not.toContain("الدولة (SA)");
        expect(src).not.toContain("الدولة مثل SA");
    }
});

test("waitlist category is a DB category select on both platforms", () => {
    const web = read("components/Novel3Bits.js");
    expect(web).toContain('"/meta/categories"');
    expect(web).not.toContain('aria-label={tr("حقل")}');
    const mob = readMobile("src/components/Novel3Bits.js");
    expect(mob).toContain('"/meta/categories"');
    expect(mob).toContain("options={waitCats}");
});

test("no fake trade-in POST; junk-drawer buttons say what they do", () => {
    const web = read("pages/ReauditGapsPage.js");
    expect(web).not.toContain("trade_in_value: 0");
    expect(web).toContain('tr("جدولة تجديد غدًا")');
    expect(web).toContain('tr("جُدول التجديد")');
    const mob = readMobile("src/screens/ReauditGapsScreen.js");
    expect(mob).not.toContain("trade_in_value: 0");
    expect(mob).toContain('t("جدولة تجديد غدًا")');
});

test("free section mobile distinguishes error from empty", () => {
    const mob = readMobile("src/screens/FreeGrowthScreens.js");
    expect(mob).toContain('testID="free-error"');
    expect(mob).toContain('testID="free-retry"');
    expect(mob).toContain("setLoadError(true)");
});

test("touch/font floors in shared variables", () => {
    expect(read("pages/BuyingAgentPage.js")).toContain("min-h-12 rounded-xl");
    expect(read("pages/AdjacentPage.js")).toContain("min-h-12 bg-");
    expect(readMobile("src/screens/HomeScreen.js")).not.toContain("minHeight: 40,");
    expect(readMobile("src/screens/PostScreen.js")).not.toContain("fontSize: 11");
});
