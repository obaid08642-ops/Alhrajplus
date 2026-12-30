// S20 web contracts: seller panels render leads/conversion/quality/
// team/share from the real endpoints; storefront slug route + JSON-LD
// + QR exist; import file/template/report controls exist; no paid
// wallet/boost/subscription surface in the new panels.
import fs from "fs";
import path from "path";

const read = (rel) => fs.readFileSync(path.join(__dirname, "..", rel), "utf8");

test("S20 panels wire leads/conversion/quality/team/share endpoints", () => {
    const src = read("components/SellerS20Panels.js");
    for (const ep of ["/seller/leads", "/seller/leads/state",
        "/seller/conversion", "/seller/quality", "/seller/bulk-renew",
        "/seller/team", "/seller/team/invite", "/seller/team/accept",
        "/seller/store-share"]) {
        expect(src).toContain(ep);
    }
    expect(src).toContain("QRCodeSVG");
    expect(src).toContain("عينة صغيرة");
    expect(src).not.toMatch(/wallet|subscription|اشتراك مدفوع/i);
});

test("dashboard mounts S20 panels; store slug routes registered", () => {
    expect(read("pages/SellerDashboardPage.js")).toContain("SellerS20Panels");
    const app = read("App.js");
    expect(app).toContain('path="/store/:storeSlug"');
    expect(app).toContain("/store/:storeSlug");
});

test("storefront resolves slug, emits Store JSON-LD, share + QR", () => {
    const src = read("pages/SellerStorefrontPage.js");
    expect(src).toContain("/stores/");
    expect(src).toContain('"@type": "Store"');
    expect(src).toContain("aggregateRating");
    expect(src).toContain("store-share-btn");
    expect(src).toContain("QRCodeSVG");
});

test("import: file upload, template, error report, no silent truncation", () => {
    const src = read("pages/ReauditGapsPage.js");
    expect(src).toContain("bulk-import-file");
    expect(src).toContain("bulk-import-template");
    expect(src).toContain("bulk-import-report");
    expect(src).not.toContain("safeStr(csv, 500000)");
    expect(src).toContain("قسّمه إلى 200 صف");
});
