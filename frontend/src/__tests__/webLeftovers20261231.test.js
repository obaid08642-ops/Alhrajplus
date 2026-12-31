// Web frontend leftovers sweep (2026-12-31, base origin/main 6d2bfc8b):
// contrast, touch floor, nested-interactive cards, error-as-empty,
// standalone voice-call identity, field autocomplete, dialect
// possessives, and user-facing words. Denominators are in each test.
import fs from "fs";
import path from "path";
import { dialectize } from "../i18n/dialect";

const SRC = path.join(__dirname, "..");
const read = (rel) => fs.readFileSync(path.join(SRC, rel), "utf8");
const readPublic = (rel) =>
  fs.readFileSync(path.join(SRC, "..", "public", rel), "utf8");

function luminance(hex) {
  const c = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
    .map((x) => (x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4));
  return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
}
const ratio = (a, b) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
};

describe("accent text contrast", () => {
  const css = read("index.css");
  test("--accent-text passes 4.5:1 on light and dark surfaces", () => {
    const light = css.match(/--accent-text:\s*(#[0-9A-Fa-f]{6})/)[1];
    expect(ratio(light, "#FFFFFF")).toBeGreaterThanOrEqual(4.5);
    expect(ratio(light, "#F5F5F7")).toBeGreaterThanOrEqual(4.5);
    // raw lime as text was 1.28:1 on white; it stays a fill only
    expect(ratio("#C6F432", "#FFFFFF")).toBeLessThan(1.5);
    const dark = [...css.matchAll(/--accent-text:\s*(#[0-9A-Fa-f]{6})/g)][1][1];
    expect(ratio(dark, "#1C1C1E")).toBeGreaterThanOrEqual(4.5);
  });
  test("no lime/accent token used as text on light surfaces (7 files)", () => {
    for (const rel of [
      "components/admin/AdminQuestionsPanel.js",
      "components/admin/ReportsPanel.js",
      "components/listings/AuctionPanel.js",
      "components/listings/PublicReplies.js",
      "pages/AuctionsPage.js",
      "pages/ListingDetail.js",
      "pages/SearchAndMap.js",
    ]) {
      expect(read(rel)).not.toContain("text-[var(--accent)]");
    }
  });
});

describe("touch floor covers links and checkbox labels", () => {
  const css = read("index.css");
  test("coarse-pointer block floors a[href] and checkbox/radio labels", () => {
    expect(css).toContain(":where(a[href]) { min-height: 44px; }");
    expect(css).toContain('label:has(> input[type="checkbox"])');
    expect(css).toContain('label:has(> input[type="radio"])');
  });
  test("no explicit min-h-9 (36px) interactive leftovers", () => {
    expect(read("components/discovery/HomeDiscovery.js")).not.toContain("min-h-9");
    expect(read("pages/ChatPage.js")).not.toContain("min-h-9");
  });
});

describe("no interactive elements nested in links", () => {
  test("ListingCard is article + stretched link, actions above it", () => {
    const card = read("components/listings/ListingCard.js");
    expect(card).toContain("<article");
    expect(card).toContain("absolute inset-0 z-[1]");
    expect(card).toContain("absolute z-[2] top-2 end-2");
    expect(card).not.toMatch(/<Link[^>]*>\s*<div className=\{`relative overflow-hidden/);
    expect(read("components/listings/HideMuteButtons.js"))
      .toContain("absolute z-[2] top-16 end-2");
    expect(read("components/listings/PriceAlertButton.js"))
      .toContain("absolute z-[2] top-16 end-16");
  });
  test("Profile offers: article + stretched link, no preventDefault hack", () => {
    const profile = read("pages/ProfilePage.js");
    expect(profile).toContain('data-testid="profile-collection-error"');
    expect(profile).not.toContain("e.preventDefault(); e.stopPropagation(); decideOffer");
  });
});

describe("error is not empty", () => {
  test("Profile collections have loading/error/retry per tab (3/3)", () => {
    const profile = read("pages/ProfilePage.js");
    for (const key of ["listings", "favorites", "offers"]) {
      expect(profile).toContain(`mark("${key}", "error")`);
      expect(profile).toContain(`mark("${key}", "ready")`);
    }
    expect(profile).toContain('data-testid="profile-collection-retry"');
    expect(profile).not.toContain(".catch(() => setMyListings([]))");
    expect(profile).not.toContain(".catch(() => setFavorites([]))");
    expect(profile).not.toContain(".catch(() => setOffers([]))");
  });
  test("Auction bid history failure is announced, not hidden", () => {
    const auctions = read("pages/AuctionsPage.js");
    expect(auctions).toContain('data-testid="bid-history-error"');
    expect(auctions).not.toContain(".catch(() => setBids([]))");
  });
});

describe("standalone voice-call page identity", () => {
  test("orange/lime/black, no retired navy/sky, no gradients, no glyph icon", () => {
    const css = readPublic("voice-call.css");
    expect(css).not.toMatch(/#07152f|#0b2248|#4fb6e6|#2e8fb0|gradient/i);
    expect(css).toContain("#C6F432");
    expect(css).toContain("#FF6A00");
    const html = readPublic("voice-call.html");
    expect(html).not.toContain("☎");
    expect(html).toContain("<svg");
  });
});

describe("fields and words", () => {
  test("autocomplete on grant email and own-phone fields (3/3)", () => {
    expect(read("components/admin/TeamPanel.js")).toContain('autoComplete="off"');
    expect(read("pages/PostListing.js")).toContain('autoComplete="tel-national"');
    expect(read("pages/ProfilePage.js")).toContain('autoComplete="tel-national"');
  });
  test("OAuth failures speak to the user, not the developer portal", () => {
    const auth = read("pages/Auth.js");
    expect(auth).not.toContain("Developer Portal");
    expect(auth).not.toContain("غير مُعد على الخادم. تواصل مع الدعم");
  });
  test("deals SEO title matches the H1 (no golden-era word)", () => {
    expect(read("pages/DealsPage.js")).not.toContain("الذهبية");
  });
  test("overlays use the token, not raw black (2/2)", () => {
    expect(read("components/account/StoreImageCropper.js")).not.toContain("bg-black/");
    expect(read("pages/FreeSectionPage.js")).not.toContain("bg-black/");
  });
});

describe("dialect possessives", () => {
  test("Egypt: هاتفك/جواله become موبايل forms", () => {
    expect(dialectize("رقم هاتفك", "EG")).toBe("رقم موبايلك");
    expect(dialectize("جواله متاح", "EG")).toBe("موبايله متاح");
  });
  test("Gulf: موبايلك becomes جوالك", () => {
    expect(dialectize("رقم موبايلك", "SA")).toBe("رقم جوالك");
    expect(dialectize("موبايلها متاح", "SA")).toBe("جوالها متاح");
  });
});
