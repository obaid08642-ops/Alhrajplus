// Post-739 web journey audit (2027-01-01): page-by-page walk of every
// web route (code + live HTTP; no interactive browser/device claim).
// Defects pinned here:
// 1. Direct load/refresh/share of listing/category/city/model/jobs/
//    answer/market/guides/compare served the Worker's bare SEO
//    snapshot (no #root, no bundle, CSP sandbox) — a dead page for
//    humans. The edge now merges snapshot into the SPA shell
//    (behavior pinned in frontend/scripts/seo-edge.test.mjs).
// 2. Canonical country-prefixed landings (/{cc}/city/...,
//    /{cc}/guides, /{cc}/compare ...) had no SPA routes at all, so
//    even a booted shell rendered the 404 page for them.
// 3. /{cc}/compare?ids= resolved ids outside the URL's country.
// 4. CompareBar sat under the AI FAB (same bottom band).
import fs from "fs";
import path from "path";
import { barePathOf, countryFromPath } from "../lib/barePath";

const SRC = path.join(__dirname, "..");
const read = (rel) => fs.readFileSync(path.join(SRC, rel), "utf8");

describe("post-739 web audit", () => {
    test("country-prefixed SEO landings are real SPA routes", () => {
        const app = read("App.js");
        for (const suffix of [
            "/city/:slug/model/:categoryKey/:brand/:model",
            "/city/:slug/jobs/:sector",
            "/city/:slug/market/:categoryKey/:brand/:model",
            "/city/:slug/:categoryKey",
            "/city/:slug",
            "/model/:categoryKey/:brand/:model",
            "/jobs/:sector",
            "/answer/:kind/:slug/:categoryKey",
            "/market/city/:slug/:categoryKey",
            "/market/:categoryKey/:brand/:model",
            "/guides",
            "/guides/:slug",
            "/compare",
        ]) {
            expect(app).toContain("path={`/${cc}" + suffix + "`}");
        }
        // Country sync covers the same sections (link-source only).
        expect(app).toContain(
            "category|city|model|jobs|market|answer|guides|compare");
    });

    test("countryFromPath pins only real country prefixes", () => {
        expect(countryFromPath("/eg/compare")).toBe("EG");
        expect(countryFromPath("/sa/city/riyadh")).toBe("SA");
        expect(countryFromPath("/compare")).toBe("");
        expect(countryFromPath("/egypt/compare")).toBe("");
        expect(countryFromPath(null)).toBe("");
        expect(barePathOf("/eg/compare")).toBe("/compare");
    });

    test("compare ids resolve in the URL country", () => {
        const page = read("pages/ComparePage.js");
        expect(page).toContain("countryFromPath(location.pathname)");
    });

    test("compare bar stacks above the AI FAB band", () => {
        const bar = read("components/CompareBar.js");
        expect(bar).toContain("bottom-[calc(196px+env(safe-area-inset-bottom))]");
        expect(bar).toContain("lg:bottom-24");
        expect(bar).not.toContain("bottom-[calc(124px");
    });

    test("edge merges snapshot into shell, never serves it bare", () => {
        const edge = fs.readFileSync(
            path.join(SRC, "..", "functions", "_middleware.js"), "utf8");
        expect(edge).toContain("mergeSnapshotIntoShell(shell, snapshot)");
        expect(edge).toContain('data-seo-snapshot="1"');
        expect(edge).toContain('headers.delete("if-none-match")');
    });
});
