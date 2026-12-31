import fs from "fs";
import path from "path";

const read = (rel) => fs.readFileSync(path.join(__dirname, rel), "utf8");

describe("forms restructure 2026-12-31", () => {
    const post = read("../pages/PostListing.js");

    test("posting is photo-first, then category, details, location", () => {
        const media = post.indexOf('data-testid="media-section"');
        const category = post.indexOf('data-testid="post-section-category"');
        const details = post.indexOf('data-testid="post-section-details"');
        const location = post.indexOf('data-testid="post-section-location"');
        expect(media).toBeGreaterThan(-1);
        expect(media).toBeLessThan(category);
        expect(category).toBeLessThan(details);
        expect(details).toBeLessThan(location);
    });

    test("choosing category/subcategory/intent auto-advances", () => {
        expect(post).toContain('advanceToTestId(classificationComplete');
        expect(post).toContain('"intent-panel" : "subcategory-panel"');
        expect(post).toContain('advanceToTestId("post-section-details")');
    });

    test("one clickable error summary, no duplicated classification error", () => {
        expect(post).toContain('data-testid="post-error-summary"');
        expect(post).toContain("post-error-jump-${key}");
        // The details card used to repeat the category/intent/
        // subcategory error already shown in the classification card.
        expect(post).not.toContain(
            "{fieldErrors.category || fieldErrors.intent || fieldErrors.subcategory}");
    });

    test("title/price errors wait for touch or submit attempt", () => {
        expect(post).toContain("touchedFields.title || submitAttempted");
        expect(post).toContain("touchedFields.price || submitAttempted");
        expect(post).toContain("setSubmitAttempted(true)");
    });

    test("taxonomy dropdowns explain why they are disabled", () => {
        const fields = read("../components/TaxonomyFields.js");
        expect(fields).toContain('tr("اختر الماركة أولاً")');
        expect(fields).toContain('tr("اختر الموديل أولاً")');
        expect(fields).toContain("optionKeyOf(d.key)");
        const filters = read("../components/TaxonomyFilters.js");
        expect(filters).toContain("disabledReason");
    });

    test("location cascade opens the next level and can retry", () => {
        const loc = read("../components/LocationPicker.jsx");
        expect(loc).toContain("setAdvanceLevel(levels[idx + 1]");
        expect(loc).toContain("location-city-retry");
        expect(loc).toContain("location-city-hint");
    });

    test("country choice applies in one tap", () => {
        const picker = read("../components/CountryPicker.js");
        expect(picker).toContain("submit(c.code)");
    });

    test("ui Select never renders an unmatched value as first option", () => {
        const prim = read("../components/ui/primitives.js");
        expect(prim).toContain("unmatched");
        expect(prim).toContain("visibleFieldError");
    });

    test("search sticky bar is the search row only", () => {
        const search = read("../pages/SearchAndMap.js");
        const start = search.indexOf("search-sticky-bar");
        const bar = search.slice(start, search.indexOf(">", start));
        expect(bar).not.toContain(" sticky ");
    });
});
