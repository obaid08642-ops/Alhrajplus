// Proactive web audit 2026-12-31: home categories absent in prod,
// chat "error / reconnecting" forever, screens without back/bottom
// nav. Root causes pinned here so they cannot regress silently.
import fs from "fs";
import path from "path";
import { shouldAttachBrowseCountry } from "../lib/browseCountry";

const read = (rel) => fs.readFileSync(path.join(__dirname, rel), "utf8");

describe("categories payload shape ({items} from Workers)", () => {
  test.each([
    "../pages/HomePage.js",
    "../pages/AdjacentPage.js",
    "../pages/CategoryPage.js",
    "../pages/IntentLandingPage.js",
    "../pages/AnswerPage.js",
  ])("%s unwraps data.items as well as a bare array", (rel) => {
    expect(read(rel)).toContain("items");
    expect(read(rel)).toMatch(/Array\.isArray\([^)]*data/);
  });

  test("home categories: two rows, عرض المزيد, visible error + retry", () => {
    const src = read("../pages/HomePage.js");
    expect(src).toContain('data-testid="home-categories-grid"');
    expect(src).toContain('tr("عرض المزيد")');
    expect(src).toContain("aria-expanded={safeExpanded}");
    expect(src).toContain('data-testid="categories-error"');
    expect(src).toContain('data-testid="categories-retry"');
    // Collapsed = 8 phones / 16 desktop (two rows each).
    expect(src).toContain("rowClass(i)");
  });
});

describe("browsing country never poisons account-scoped APIs", () => {
  test.each([
    "/chat/conversations", "/chat/send", "/notifications",
    "/coins/me", "/referral/me", "/users/me", "/favorites",
    "/seller/dashboard", "/admin/users", "/viewings/mine",
    "/api/chat/conversations", "/listings/drafts", "/saved-searches",
  ])("%s is account-scoped", (url) => {
    expect(shouldAttachBrowseCountry(url, "get")).toBe(false);
  });

  test.each([
    "/listings", "/meta/categories", "/deals/today",
    "/auctions/active", "/sellers/abc", "/locations/children",
  ])("%s keeps the browsing country", (url) => {
    expect(shouldAttachBrowseCountry(url, "get")).toBe(true);
  });

  test("interceptor consults the guard before attaching country_code", () => {
    expect(read("../lib/api.js")).toContain("shouldAttachBrowseCountry(config.url, config.method)");
  });
});

describe("chat connection state is honest", () => {
  test("reconnecting pill only inside a thread, not on the inbox", () => {
    const src = read("../pages/ChatPage.js");
    expect(src).toContain("{activeConvoId ? (");
    expect(src).toContain('data-testid="chat-connection-badge"');
  });

  test("socket refreshes the 1h cookie before reconnecting", () => {
    const src = read("../lib/useChatSocket.js");
    expect(src).toContain("refreshSession()");
    expect(src).toContain('setConnectionError("auth")');
    expect(read("../pages/ChatPage.js"))
      .toContain('data-testid="chat-session-expired"');
  });

  test("auction socket falls back to same-origin in production", () => {
    expect(read("../hooks/useAuctionLive.js"))
      .toContain("safeBaseUrl(window.location.origin)");
  });
});

describe("back / bottom navigation", () => {
  test("bottom nav shows on chat list, hides only in a thread", () => {
    const src = read("../components/layout/BottomNav.js");
    expect(src).toContain('pathname.startsWith("/chat") && chatActive');
  });

  test("listing detail has an explicit back button", () => {
    const src = read("../pages/ListingDetail.js");
    expect(src).toContain('data-testid="listing-back-btn"');
    expect(src).toContain("if (to === -1");
  });

  test.each([
    ["../pages/DownloadPage.js", "download-back-home"],
    ["../pages/CancelDeletionPage.js", "cancel-deletion-home"],
    ["../pages/Auth.js", "reset-back-login"],
    ["../pages/ChatPage.js", "chat-back-btn"],
  ])("%s has a way back (%s)", (rel, testid) => {
    expect(read(rel)).toContain(`data-testid="${testid}"`);
  });
});
