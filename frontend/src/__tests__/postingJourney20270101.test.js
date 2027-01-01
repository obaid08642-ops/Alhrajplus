// Posting journey audit 2027-01-01 (web): country currency comes
// from /meta/countries as currency_code; reading country.currency
// left the price label blank and auction minor scale at x100 for
// KWD/BHD/OMR (must be x1000).
import fs from "fs";
import path from "path";

const src = fs.readFileSync(
    path.join(__dirname, "../pages/PostListing.js"), "utf8");

test("country currency reads currency_code from the API shape", () => {
    expect(src).toContain("raw.currency || raw.currency_code");
});

test("six posting steps in order", () => {
    const picker = fs.readFileSync(
        path.join(__dirname, "../lib/pickerFields.js"), "utf8");
    expect(picker).toContain(
        '"photos", "category", "details",');
    expect(picker).toContain(
        '"price_location", "description", "review",');
    for (const id of ["media-section", "post-section-category",
        "post-section-details", "post-section-location",
        "post-section-description", "post-section-contact",
        "listing-preview", "preview-toggle"]) {
        expect(src).toContain(id);
    }
});
