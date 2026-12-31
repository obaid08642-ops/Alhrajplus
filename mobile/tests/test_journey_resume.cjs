// Journey resume (P1): every gated listing action resumes after
// sign-in on mobile — viewing/watch/bid/apply included — the watch
// button is visible to guests behind the gate, the typed bid amount
// survives, and a search alert returns with its query/filter context.
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");

const ROOT = path.join(__dirname, "..");
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), "utf8");

// guestGate logic, exercised for real (ESM exports stripped).
const gateSrc = read("src/guestGate.js")
  .replace(/export const /g, "const ")
  .replace(/export function /g, "function ");
const mod = { exports: {} };
new Function("module", "exports", "require",
  gateSrc + "\nmodule.exports = { createPendingAction, resolvePendingAction,"
  + " pendingActionRoute, buildReturnTo, parsePendingAction };")(
  mod, mod.exports, require);
const { createPendingAction, pendingActionRoute, buildReturnTo,
  parsePendingAction } = mod.exports;
const member = { id: "u1" };

const ACTIONS = ["contact", "comment", "reveal_number", "offer", "report",
  "favorite", "follow", "watch", "bid", "apply", "viewing"];
for (const action of ACTIONS) {
  const pending = createPendingAction(action,
    { listingId: "l1", sellerId: "s1", amount: "1500" }, 1000);
  assert.ok(pending, `${action} pending`);
  const route = pendingActionRoute(
    parsePendingAction(JSON.stringify(pending)), member, 2000);
  assert.ok(route, `${action} route`);
  if (action !== "contact") {
    assert.strictEqual(route.name, "ListingDetail", action);
    assert.strictEqual(route.params.resume, action, action);
  }
}
assert.strictEqual(
  buildReturnTo("bid", { listingId: "l1", amount: "1500.50" }),
  "/listing/l1?resume=bid&amount=1500.50");
assert.strictEqual(
  pendingActionRoute(createPendingAction("bid",
    { listingId: "l1", amount: "1500" }, 1000), member, 2000).params.amount,
  "1500");
assert.strictEqual(
  buildReturnTo("bid", { listingId: "l1", amount: "evil" }),
  "/listing/l1?resume=bid");

const searchRoute = pendingActionRoute(
  createPendingAction("search_alert",
    { query: "iphone", category: "phones", priceMax: "3000" }, 1000),
  member, 2000);
assert.strictEqual(searchRoute.name, "Search");
assert.strictEqual(searchRoute.params.q, "iphone");
assert.strictEqual(searchRoute.params.resume, "search_alert");

// Screen contracts.
const detail = read("src/screens/ListingDetailScreen.js");
for (const action of ["viewing", "watch", "bid", "apply"]) {
  assert.ok(detail.includes(`${action}:`), `resume handler ${action}`);
}
assert.ok(detail.includes('gateGuest("viewing")'));
assert.ok(detail.includes('gateGuest("apply")'));
assert.ok(detail.includes('gateGuest("watch"'));
assert.ok(!detail.includes("!isOwner && user && canOfferOrAlert(listing)"),
  "watch button still hidden from guests");
assert.ok(detail.includes("initialAmount="), "bid amount not passed to panel");

const panel = read("src/components/AuctionPanelMobile.js");
assert.ok(panel.includes('callOf(onLogin, amount, "bid")'),
  "typed bid amount not carried to login");
assert.ok(panel.includes("initialAmount"), "panel does not prefill resumed amount");

const search = read("src/screens/SearchScreen.js");
assert.ok(search.includes('createPendingAction("search_alert"'));
assert.ok(search.includes('returnTo: "Search"'));
assert.ok(search.includes("resumeAlertDoneRef"), "search alert auto-save guard");

const auth = read("src/screens/AuthScreens.js");
assert.ok(auth.includes('"Search"]'), "Search not an allowed returnTo screen");

console.log("ALL PASS journey resume: 11/11 listing actions + search alert");
