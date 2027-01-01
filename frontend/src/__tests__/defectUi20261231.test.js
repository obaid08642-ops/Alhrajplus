// Defect-hunt UI/journeys 2026-12-31: error-as-empty, missing guest
// gates, trust-transparency alias, POP scroll loss, image-viewer
// prev/next swap, icon-only controls without accessible names, and
// wallet copy on a no-payments platform.
import fs from "fs";
import path from "path";

const read = (rel) => fs.readFileSync(path.join(__dirname, rel), "utf8");

describe("error is not empty", () => {
  test("MyApplications suppresses empty state on load error", () => {
    const src = read("../pages/MyApplicationsPage.js");
    expect(src).toContain("{!loading && !error && rows.length === 0 && (");
  });
  test("MyCars suppresses empty state on load error (mobile parity)", () => {
    const src = read("../pages/MyCarsPage.js");
    expect(src).toContain("{!loading && !error && cars.length === 0 && (");
  });
  test("Workflow tracks load error separately from form message", () => {
    const src = read("../pages/WorkflowPage.js");
    expect(src).toContain("const [loadError, setLoadError]");
    expect(src).toContain("{!loading && !loadError && rows.length === 0");
  });
});

describe("guest gates (web parity with mobile)", () => {
  test("MyApplications gates guests with returnTo", () => {
    const src = read("../pages/MyApplicationsPage.js");
    expect(src).toContain('data-testid="my-applications-guest"');
    expect(src).toContain("/login?returnTo=${encodeURIComponent(\"/my-applications\")}");
  });
  test("MyCars gates guests with returnTo", () => {
    const src = read("../pages/MyCarsPage.js");
    expect(src).toContain('data-testid="my-cars-guest"');
    expect(src).toContain("/login?returnTo=${encodeURIComponent(\"/my-cars\")}");
  });
  test("BuyRequests guest gets login CTA instead of a dead form", () => {
    const src = read("../pages/WorkflowPage.js");
    expect(src).toContain('data-testid="buy-requests-guest"');
    expect(src).toContain('data-testid="buy-requests-guest-login-btn"');
  });
  test("collection guest copy never promises a wallet", () => {
    const src = read("../pages/AccountCollectionPage.js");
    expect(src).not.toContain("ومحفظتك");
  });
});

describe("trust-transparency alias opens transparency", () => {
  test("route passes the transparency tab", () => {
    const app = read("../App.js");
    expect(app).toContain('<TrustPage initialTab="transparency" />');
    const trust = read("../pages/TrustPage.js");
    expect(trust).toContain("initialTab");
  });
});

describe("back navigation keeps scroll position", () => {
  test("ScrollToTop skips POP navigations", () => {
    const app = read("../App.js");
    expect(app).toContain("useNavigationType");
    expect(app).toContain('navigationType === "POP"');
  });
});

describe("image viewer prev/next match listing gallery", () => {
  test("prev at start side, next at end side, direction-aware chevrons", () => {
    const src = read("../components/ImageViewer.js");
    expect(src).toMatch(/data-testid="iv-prev"[^>]*className="absolute start-3/);
    expect(src).toMatch(/data-testid="iv-next"[^>]*className="absolute end-3/);
    expect(src).toContain("rtl:rotate-0 ltr:rotate-180");
  });
  test("arrow keys follow reading direction", () => {
    const src = read("../components/ImageViewer.js");
    expect(src).toContain("isRTL");
  });
});

describe("icon-only controls have accessible names", () => {
  test("locations clear-search button", () => {
    expect(read("../components/admin/LocationsPanel.js"))
      .toMatch(/onClick=\{\(\) => setQ\(""\)\} aria-label=/);
  });
  test("chat send button", () => {
    expect(read("../pages/ChatPage.js"))
      .toMatch(/data-testid="chat-send"[^>]*aria-label=/);
  });
  test("post-listing remove-video button", () => {
    expect(read("../pages/PostListing.js"))
      .toMatch(/data-testid=\{`remove-vid-\$\{i\}`\}[^>]*aria-label=/);
  });
  test("seller rating stars are labelled radios", () => {
    expect(read("../pages/SellerStorefrontPage.js"))
      .toMatch(/data-testid=\{`rate-star-\$\{n\}`\}[^>]*aria-label=/);
  });
  test("settings has no duplicate own back (global BackBar covers)", () => {
    expect(read("../pages/StaticPages.js"))
      .not.toMatch(/<Link to="\/profile" aria-label=/);
    expect(read("../components/layout/BackBar.js"))
      .toContain('data-testid="global-back-btn"');
  });
  test("lifecycle bulk-select checkbox", () => {
    expect(read("../components/admin/ListingLifecyclePanel.js"))
      .toMatch(/type="checkbox"[^>]*aria-label=/);
  });
  test("listing gallery thumbnails announce image and selection", () => {
    const src = read("../pages/ListingDetail.js");
    expect(src).toMatch(/data-testid=\{`img-thumb-\$\{i\}`\}[^>]*aria-label=/);
    expect(src).toContain("aria-current={safeActiveImg === i");
  });
});
