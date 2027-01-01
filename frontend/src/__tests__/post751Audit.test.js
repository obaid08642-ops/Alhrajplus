// Post-751 audit: GA consent opt-out flag, SW public-read cache on
// the API host, auction poll/presence guards (web + mobile parity).
import fs from "fs";
import path from "path";

const ROOT = path.resolve(__dirname, "../../..");
const read = (p) => fs.readFileSync(path.join(ROOT, p), "utf8");

describe("GA consent grant clears the opt-out flag", () => {
  const html = read("frontend/public/index.html");
  test("grant sets ga-disable-<id> = false before loading", () => {
    const grant = html.indexOf('window["ga-disable-" + GA_ID] = false');
    const load = html.indexOf("loadGA(); }");
    expect(grant).toBeGreaterThan(-1);
    expect(load).toBeGreaterThan(grant);
  });
  test("denial still sets the opt-out flag", () => {
    expect(html).toContain('window["ga-disable-" + GA_ID] = true');
  });
});

describe("SW public-read cache reaches api.shaary.net", () => {
  const sw = read("frontend/public/sw.js");
  test("isPublicApiGet allows the API host like the semi-static lane", () => {
    const fn = sw.slice(sw.indexOf("function isPublicApiGet"));
    expect(fn.slice(0, 900)).toContain('url.hostname !== "api.shaary.net"');
  });
  test("public lane runs before the cross-origin return", () => {
    const pub = sw.indexOf("if (isPublicApiGet(req, url))");
    const cross = sw.indexOf("if (url.origin !== self.location.origin) {");
    expect(pub).toBeGreaterThan(-1);
    expect(cross).toBeGreaterThan(pub);
    // Exactly one public-lane block (moved, not duplicated).
    expect(sw.split("if (isPublicApiGet(req, url))").length - 1).toBe(1);
  });
  test("storable gate unchanged: only explicit public answers cached", () => {
    expect(sw).toContain("isStorablePublic(res)");
  });
});

describe("auction room poll/presence pause while hidden (web)", () => {
  const web = read("frontend/src/components/listings/AdjacentBits.js");
  test("load and beat guard document.hidden, resume on visible", () => {
    expect(web).toContain("document.hidden) return;");
    expect(web.split('addEventListener("visibilitychange"').length - 1)
      .toBeGreaterThanOrEqual(2);
    expect(web.split('removeEventListener("visibilitychange"').length - 1)
      .toBeGreaterThanOrEqual(2);
  });
});

describe("auction polls pause while backgrounded (mobile parity)", () => {
  test("room load + presence ping guard AppState", () => {
    const m = read("mobile/src/components/AdjacentBitsMobile.js");
    expect(m).toContain("AppState");
    expect(m.split('AppState.currentState !== "active"').length - 1)
      .toBeGreaterThanOrEqual(2);
  });
  test("bids panel refresh guards AppState", () => {
    const m = read("mobile/src/components/AuctionPanelMobile.js");
    expect(m).toContain('AppState.currentState !== "active"');
  });
  test("bid modal guards AppState and stops after the auction ends", () => {
    const m = read("mobile/src/screens/AuctionsScreen.js");
    expect(m).toContain('AppState.currentState !== "active"');
    expect(m).toContain('["ended", "sold", "cancelled", "canceled"]');
    expect(m).toContain("clearInterval(timer); timer = null;");
  });
});
