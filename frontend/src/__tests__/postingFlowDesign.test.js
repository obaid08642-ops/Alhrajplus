import fs from "fs";
import path from "path";

// Approved design docs/POSTING-FLOW-DESIGN-AR.md applied on web:
// photos -> category -> identity -> one title -> price -> location
// once -> description/disclosure -> account contact -> sticky bar.
const post = fs.readFileSync(
    path.join(__dirname, "..", "pages", "PostListing.js"), "utf8");
const taxonomy = fs.readFileSync(
    path.join(__dirname, "..", "components", "TaxonomyFields.js"), "utf8");

describe("posting flow design contract", () => {
    test("sections render in the approved order", () => {
        const order = [
            'data-testid="media-section"',
            'data-testid="post-section-category"',
            'data-testid="post-section-details"',
            'data-testid="post-title"',
            'data-testid="price-section"',
            'data-testid="post-section-location"',
            'data-testid="post-section-description"',
            'data-testid="post-section-contact"',
            'data-testid="post-sticky-bar"',
        ].map((marker) => post.indexOf(marker));
        expect(order.every((i) => i >= 0)).toBe(true);
        expect([...order].sort((a, b) => a - b)).toEqual(order);
    });

    test("title and location are asked exactly once", () => {
        expect(post.match(/data-testid="post-title"/g)).toHaveLength(1);
        expect(post.match(/<LocationPicker/g)).toHaveLength(1);
        expect(post.match(/data-testid="location-summary"/g)).toHaveLength(1);
        expect(post.match(/data-testid="media-section"/g)).toHaveLength(1);
    });

    test("errors are gated until attempt or touch-and-leave", () => {
        expect(post).toContain("visibleFieldErrors(fieldErrors");
        expect(post).toContain("setAttempted(true)");
        expect(post).toContain('markTouched("title")');
        // display sites use the gated map, not raw validation state
        expect(post).not.toMatch(/\{fieldErrors\./);
        expect(post).not.toMatch(/error=\{fieldErrors/);
    });

    test("no dead spec dropdown; variant options survive cleaning", () => {
        // Classified fields are searchable pickers with loading/
        // error+retry, never free-text fallback (owner 2027-01-01).
        expect(taxonomy).toContain("SearchablePicker");
        expect(taxonomy).toContain("pickerStateFor");
        expect(taxonomy).toContain("resolveCatalogOptions");
        expect(post).toContain("vo.options_detail = cleanOptionsDetail");
        expect(post).toContain("fo.options_detail = cleanOptionsDetail");
    });

    test("optional specs stay folded; choice auto-advances", () => {
        expect(taxonomy).not.toContain("moreHasValues");
        expect(post).toContain("setWizardStep(2)");
        expect(post).toContain("nextEmptyRequiredFieldKey");
        expect(post).toContain('data-testid="media-skip"');
    });
});
