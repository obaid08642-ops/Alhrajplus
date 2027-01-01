// Privacy/policies slice (2027-01-01): every privacy/terms/policies
// button (settings, profile, footer, register, consent banner,
// my-data) opens a complete real page with a clear back, in the UI
// language and country — no dead link, no truncated dialog, no 404
// on the country-prefixed form.
import fs from "fs";
import path from "path";

const root = path.join(__dirname, "..", "..", "..");
const read = (rel) => fs.readFileSync(path.join(root, rel), "utf8");

const app = read("frontend/src/App.js");
const statik = read("frontend/src/pages/StaticPages.js");
const back = read("frontend/src/components/layout/BackBar.js");
const footer = read("frontend/src/components/layout/Footer.js");
const profile = read("frontend/src/pages/ProfilePage.js");
const auth = read("frontend/src/pages/Auth.js");
const banner = read("frontend/src/components/AnalyticsConsentBanner.js");
const myData = read("frontend/src/components/account/MyTrustDataPanel.js");
const panels = read("frontend/src/components/account/AccountSettingsPanels.js");
const middleware = read("frontend/functions/_middleware.js");

const LEGAL = ["terms", "privacy", "refunds", "safety", "about", "contact"];

describe("privacy/policies web destinations", () => {
    test("unprefixed and country-prefixed legal routes all exist", () => {
        for (const slug of LEGAL) {
            expect(app).toContain(`path="/${slug}"`);
            expect(app).toContain(`path={\`/\${cc}/${slug}\`}`);
        }
        // Country syncs from the legal URL (dialect follows country).
        expect(app).toContain("terms|privacy|refunds|safety|about|contact");
        // Delete/cancel country forms are real pages too.
        expect(app).toContain("path={`/${cc}/delete-account`}");
        expect(app).toContain("path={`/${cc}/cancel-deletion`}");
    });

    test("edge middleware classifies country legal pages indexable", () => {
        expect(middleware).toContain(
            '["terms", "privacy", "refunds", "safety", "about", "contact"]');
        expect(middleware).toContain("countryAlternates(`/${parts[1]}`)");
        // Post-746: every noindex section (incl. delete/cancel)
        // classifies via NOINDEX_TITLES, not a hand-listed subset.
        expect(middleware).toContain(
            'Object.hasOwn(NOINDEX_TITLES, `/${section}`)');
    });

    test("legal pages have a clear back (BackBar not suppressed)", () => {
        expect(back).not.toContain(
            "/^\\/(terms|privacy|refunds|safety|about|contact|settings)\\/?$/");
        expect(back).toContain('data-testid="global-back-btn"');
    });

    test("every entry point links to a real legal route", () => {
        // Settings legal list.
        for (const slug of ["terms", "privacy", "refunds", "safety", "about"]) {
            expect(statik).toContain(`to: "/${slug}"`);
        }
        // Footer legal column.
        for (const slug of ["terms", "privacy", "refunds"]) {
            expect(footer).toContain(`["/${slug}"`);
        }
        // Guest profile.
        expect(profile).toContain('to="/terms"');
        expect(profile).toContain('to="/privacy"');
        // Consent banner + my-data panel.
        expect(banner).toContain('to="/privacy"');
        expect(myData).toContain('to="/privacy"');
        // Terms page cross-links the free/no-payment policy.
        expect(statik).toContain('to="/refunds"');
    });

    test("register consent links open the full page without losing the form", () => {
        expect(auth).toContain('data-testid="reg-terms-link"');
        expect(auth).toContain('data-testid="reg-privacy-link"');
        expect(auth).toContain('to="/terms" target="_blank"');
        expect(auth).toContain('to="/privacy" target="_blank"');
    });

    test("legal pages are complete sections with SEO, not summaries", () => {
        for (const slug of ["terms", "privacy", "refunds"]) {
            expect(statik).toContain(`path="/${slug}"`);
            expect(statik).toContain(`static-page-`);
        }
        expect(statik).toContain("LegalSections");
        // Country canonical + hreflang alternates in PageSEO props.
        expect(statik).toContain("x-default");
        expect(statik).toContain("ar-${cc}");
    });

    test("delete-account and data-export journeys stay complete", () => {
        expect(panels).toContain('data-testid="export-data-btn"');
        expect(panels).toContain('"/auth/me/export"');
        expect(panels).toContain('data-testid="delete-account-btn"');
        expect(panels).toContain('data-testid="delete-confirm-check"');
        expect(panels).toContain('data-testid="cancel-deletion-btn"');
        expect(panels).toContain('"/auth/request-account-deletion"');
        expect(panels).toContain('"/auth/me/cancel-deletion"');
    });
});
