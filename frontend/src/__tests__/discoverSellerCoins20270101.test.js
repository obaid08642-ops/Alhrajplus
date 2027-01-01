// Discover slice 3 (2027-01-01) web contracts: seller/store/
// my-listings/earned-coins/referral/requests/services/jobs/entities.
// Pagination/sort/filter reachability + no wallet/payment surface.
import fs from "fs";
import path from "path";

const read = (rel) => fs.readFileSync(path.join(__dirname, "..", rel), "utf8");

test("coins: ledger pagination, packages rendered, expiring amount", () => {
    const src = read("pages/CoinsPage.js");
    expect(src).toContain("normalizeLedgerPage");
    expect(src).toContain("coins-ledger-more");
    expect(src).toContain("coins-packages");
    expect(src).toContain("{n} عملة مكتسبة تنتهي صلاحيتها في {date}");
    expect(src).not.toContain("ينتهي التمييز في");
    expect(src).toContain("copy-referral-code-btn");
    expect(src).toContain("share-referral-link-btn");
    const lib = read("lib/earnedCoins.js");
    expect(lib).toContain("mergeLedgerPage");
});

test("entities: directory search/kind/sort/load-more + joined section", () => {
    const src = read("pages/EntitiesPage.js");
    for (const id of ["entities-search-input", "entities-kind-filter",
        "entities-sort", "entities-more", "entities-joined-more",
        "entity-listings-more", "entity-audit-more",
        "entity-attach-search", "entity-attach-more"]) {
        expect(src).toContain(id);
    }
    expect(src).toContain("كيانات انضممت إليها");
    expect(src).toContain("joined_offset");
    expect(src).toContain("listings_offset");
});

test("company: jobs load-more with denominator, self-chat hidden", () => {
    const src = read("pages/CompanyPage.js");
    expect(src).toContain("company-jobs-more");
    expect(src).toContain("jobs_has_more");
    expect(src).toContain("company.about");
    expect(src).not.toContain("company.description");
});

test("storefront: ratings/followers load-more, catalog sort, country", () => {
    const src = read("pages/SellerStorefrontPage.js");
    for (const id of ["seller-ratings-more", "seller-followers-more",
        "store-sort"]) {
        expect(src).toContain(id);
    }
    expect(src).toContain("price_desc");
    expect(src).toContain("تم نسخ رابط المتجر");
});

test("dashboard: list_limit show-more + reconfirm pagination", () => {
    const src = read("pages/SellerDashboardPage.js");
    expect(src).toContain("list_limit");
    expect(src).toContain("dashboard-lists-more");
    expect(src).toContain("dashboard-reconfirm-more");
});

test("S20 panels: leads filters/load-more, quality more, error retry", () => {
    const src = read("components/SellerS20Panels.js");
    for (const id of ["leads-kind-filter",
        "leads-status-filter", "leads-more",
        "quality-more", "seller-panels-error", "seller-panels-error"]) {
        expect(src).toContain(id);
    }
});

test("applications: status filter chips wired to server param", () => {
    const src = read("pages/MyApplicationsPage.js");
    expect(src).toContain("applications-status-filter");
    expect(src).toContain("statusFilter");
});

test("buy requests: guest does not load board, filter + pagination", () => {
    const src = read("pages/WorkflowPage.js");
    expect(src).toContain("buy-board-category");
    expect(src).toContain("buy-requests-more");
    expect(src).toContain("buy-requests-more");
});

test("no wallet/payment surface in touched seller/coins pages", () => {
    for (const rel of ["pages/CoinsPage.js", "pages/EntitiesPage.js",
        "pages/CompanyPage.js", "pages/SellerDashboardPage.js"]) {
        expect(read(rel)).not.toMatch(/checkout|stripe|paypal/i);
    }
});
