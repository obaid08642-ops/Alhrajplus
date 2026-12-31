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
    [{ kind: "listing_removed", params: { listing_id: "l6" } }, "/my-listings?appeal=l6"],
    [{ kind: "listing_removed", deep_link: "/my-listings", data: { listing_id: "l6" } }, "/my-listings?appeal=l6"],
    [{ kind: "listing_rejected", data: { listing_id: "l7" } }, "/my-listings?appeal=l7"],
    [{ kind: "viewing_proposed", deep_link: "/adjacent", data: { viewing_id: "v1", listing_id: "l1" } }, "/viewings/v1"],
    [{ kind: "viewing_accepted", data: { listing_id: "l1" } }, "/viewings"],
    [{ kind: "viewing", deep_link: "/viewings/v9" }, "/viewings/v9"],
    [{ kind: "listing_offer", deep_link: "/listing/l1", data: { listing_id: "l1" } }, "/offers"],
    [{ kind: "offer_accepted", data: { listing_id: "l1" } }, "/offers"],
    [{ kind: "haggle_counter", data: { listing_id: "l1" } }, "/offers"],
    [{ kind: "seller_offer", data: { listing_id: "l1" } }, "/offers"],
    [{ kind: "abandoned_draft", deep_link: "/post", data: { draft_id: "d1", entity: "listing_draft", entity_id: "d1" } }, "/post?draft=d1"],
    [{ kind: "abandoned_draft" }, "/post"],
    [{ kind: "digest", deep_link: "/notifications" }, "/"],
    [{ kind: "daily_digest" }, "/"],
    [{ kind: "periodic_digest", data: { url: "/notifications" } }, "/"],
    [{ kind: "price_drop_digest", deep_link: "/notifications" }, "/"],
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
