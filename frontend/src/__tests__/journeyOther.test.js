// Journey-other friction fixes (non-publishing journeys):
// contact form must send the name+email the backend requires,
// support must gate guests instead of a dead-end form, search and
// category auto-load the next page, auction bids prefill the
// minimum, notifications filter unread, and guest listing actions
// resume after sign-in instead of dropping the intent.
import fs from "fs";
import path from "path";

const read = (rel) => fs.readFileSync(path.join(__dirname, rel), "utf8");

describe("journey-other", () => {
  test("contact form sends name+email and caps message at backend 4000", () => {
    const src = read("../pages/StaticPages.js");
    expect(src).toContain('data-testid="contact-name"');
    expect(src).toContain('data-testid="contact-email"');
    expect(src).toContain("name: safeForm.name.trim(), email: safeForm.email.trim()");
    expect(src).toContain("maxLength={4000}");
  });

  test("support gates guests with login returnTo + contact alternative", () => {
    const src = read("../pages/WorkflowPage.js");
    expect(src).toContain('data-testid="support-guest"');
    expect(src).toContain('encodeURIComponent("/support")');
    expect(src).toContain('data-testid="support-guest-contact-btn"');
  });

  test("search and category auto-load via sentinel, button kept", () => {
    const search = read("../pages/SearchAndMap.js");
    expect(search).toContain("loadMoreSentinelRef");
    expect(search).toContain('data-testid="search-load-more"');
    expect(search).toContain('tr("عرض النتائج")');
    const category = read("../pages/CategoryPage.js");
    expect(category).toContain("loadMoreSentinelRef");
    expect(category).toContain('data-testid="category-load-more"');
  });

  test("auction bid amount prefills the live minimum until edited", () => {
    for (const file of ["../pages/AuctionsPage.js", "../components/listings/AuctionPanel.js"]) {
      const src = read(file);
      expect(src).toContain("amountTouchedRef");
      expect(src).toContain("setAmount(String(minRequired))");
    }
  });

  test("notifications unread filter + empty-state browse CTA", () => {
    const src = read("../pages/NotificationsPage.js");
    expect(src).toContain('data-testid="notifications-unread-filter"');
    expect(src).toContain('data-testid="notifications-empty-browse"');
  });

  test("listing detail guest actions resume, sticky contact included", () => {
    const src = read("../pages/ListingDetail.js");
    for (const action of ["offer", "report", "favorite", "follow", "watch", "bid", "apply", "viewing"]) {
      expect(src).toContain(`goLoginForAction("${action}")`);
    }
    expect(src).toContain("onClick={startChat}");
    expect(src).toContain("resumeActionRef.current = {");
  });

  test("mobile favorite resumes favorite (not comment), follow visible to guests", () => {
    const src = fs.readFileSync(
      path.join(__dirname, "../../../mobile/src/screens/ListingDetailScreen.js"), "utf8");
    expect(src).toContain('createPendingAction("favorite"');
    expect(src).toContain('resume: "favorite"');
    expect(src).toContain('gateGuest("offer")');
    expect(src).toContain('gateGuest("report")');
    expect(src).not.toContain("listing.seller?.id && user && <TouchableOpacity onPress={toggleFollowSeller}");
  });
});
