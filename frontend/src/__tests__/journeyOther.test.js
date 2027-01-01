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
    for (const action of ["offer", "report", "favorite", "follow", "watch", "apply", "viewing"]) {
      expect(src).toContain(`goLoginForAction("${action}")`);
    }
    // Bid gates through the auction panel callback (amount-aware).
    expect(src).toContain('goLoginForAction(action || "bid", { amount })');
    expect(src).toContain("onClick={startChat}");
    expect(src).toContain("resumeActionRef.current = {");
  });

  test("web bid amount + apply resume with context", () => {
    const detail = read("../pages/ListingDetail.js");
    expect(detail).toContain('initialAmount={cleanResumeAmount(new URLSearchParams(location.search).get("amount"))}');
    expect(detail).toContain('onLogin={(amount, action) => goLoginForAction(action || "bid", { amount })}');
    expect(detail).toContain("apply: () => { if (!isDemo) setShowApply(true); }");
    const panel = read("../components/listings/AuctionPanel.js");
    expect(panel).toContain('onLogin?.(amount, "bid")');
    expect(panel).toContain("amountTouchedRef = useRef(!!resumedAmount)");
    const auctions = read("../pages/AuctionsPage.js");
    expect(auctions).toContain("?resume=bid");
    const jobs = read("../components/jobs/JobSections.js");
    expect(jobs).toContain('data-testid="apply-modal"');
    expect(jobs).toContain("?resume=apply");
  });

  test("mobile viewing/watch/bid/apply resume, watch visible to guests", () => {
    const src = fs.readFileSync(
      path.join(__dirname, "../../../mobile/src/screens/ListingDetailScreen.js"), "utf8");
    for (const action of ["viewing", "watch", "bid", "apply"]) {
      expect(src).toContain(`"${action}"`);
      expect(src).toContain(`${action}:`);
    }
    expect(src).toContain('gateGuest("viewing")');
    expect(src).toContain('gateGuest("apply")');
    expect(src).toContain('gateGuest("watch"');
    // Watch button no longer hides from guests.
    expect(src).not.toContain("!isOwner && user && canOfferOrAlert(listing)");
    expect(src).toContain("initialAmount=");
    const panel = fs.readFileSync(
      path.join(__dirname, "../../../mobile/src/components/AuctionPanelMobile.js"), "utf8");
    expect(panel).toContain('callOf(onLogin, amount, "bid")');
    expect(panel).toContain("initialAmount");
  });

  test("mobile search alert returns with query/filter context", () => {
    const src = fs.readFileSync(
      path.join(__dirname, "../../../mobile/src/screens/SearchScreen.js"), "utf8");
    expect(src).toContain('createPendingAction("search_alert"');
    expect(src).toContain('returnTo: "Search"');
    expect(src).toContain('resume: "search_alert"');
    expect(src).toContain("resumeAlertDoneRef");
    const auth = fs.readFileSync(
      path.join(__dirname, "../../../mobile/src/screens/AuthScreens.js"), "utf8");
    expect(auth).toContain('"Search"]');
  });

  test("notifications paginate with load-more", () => {
    const src = read("../pages/NotificationsPage.js");
    expect(src).toContain('data-testid="notifications-load-more"');
    // Cursor pagination (canonical-notification-routing slice)
    // superseded offset/has_more: stable under concurrent inserts.
    expect(src).toContain("cursor: nextCursor");
    expect(src).toContain("next_cursor");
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
