import { notificationUrl } from "../lib/notificationLinks";

describe("notificationUrl", () => {
  test.each([
    [{ type: "new_message", data: { sender_id: "u1" } }, "/chat?to=u1"],
    [{ type: "comment", data: { listing_id: "l1" } }, "/listing/l1#comments"],
    [{ type: "auction", data: { listing_id: "l2" } }, "/auctions?openBidFor=l2"],
    [{ type: "search_alert", data: { query: "iphone" } }, "/search?q=iphone"],
    [{ type: "story", data: { url: "/reels" } }, "/reels"],
    [{ type: "listing_approved", data: { payload: { url: "https://shaary.net/listing/l3" } } }, "/listing/l3"],
    [{ kind: "missed_call", params: { conversation_id: "c1" } }, "/chat?convo=c1"],
    [{ kind: "listing_question", params: { listing_id: "l4" } }, "/listing/l4"],
    [{ kind: "listing_comment", params: { listing_id: "l5" } }, "/listing/l5#comments"],
    [{ kind: "listing_removed", params: { listing_id: "l6" } }, "/my-listings"],
    [{ kind: "appeal_approved" }, "/profile"],
    [{ kind: "coins_granted" }, "/coins"],
    [{ kind: "referral_reward" }, "/coins"],
    [{ kind: "viewing_stake" }, "/notifications"],
    [{ kind: "bundle_update" }, "/adjacent"],
    [{ kind: "rental_update" }, "/adjacent"],
  ])("maps %o to %s", (notification, expected) => {
    expect(notificationUrl(notification)).toBe(expected);
  });

  test("never returns the home route for an unrecognized notification", () => {
    expect(notificationUrl({ type: "unknown_type" })).toBe("/notifications");
  });
});
