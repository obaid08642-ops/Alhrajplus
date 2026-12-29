import { notificationUrl } from "./notificationLinks";

describe("notificationUrl", () => {
  test("routes a comment reply to the exact comment focus", () => {
    expect(notificationUrl({
      type: "comment_reply",
      data: { entity: "comment", listing_id: "listing-1", comment_id: "comment-9" },
    })).toBe("/listing/listing-1?focus=comments&comment=comment-9#comments");
  });

  test("keeps a canonical explicit versioned route", () => {
    expect(notificationUrl({
      type: "comment",
      data: { schema_version: 1, route: "/listing/listing-1?focus=comments&comment=comment-9#comments" },
    })).toBe("/listing/listing-1?focus=comments&comment=comment-9#comments");
  });

  test("routes chat notification with a conversation id", () => {
    expect(notificationUrl({ type: "new_message", data: { sender_id: "user-2", convo_id: "user-1_user-2" } }))
      .toBe("/chat?to=user-2&convo=user-1_user-2");
  });


  test("heals legacy dead deep links to real routes", () => {
    expect(notificationUrl({ type: "new_message", deep_link: "/chat/user-1_user-2" }))
      .toBe("/chat?convo=user-1_user-2");
    expect(notificationUrl({ type: "incoming_call", deep_link: "/chat/user-1_user-2?call_id=c1" }))
      .toBe("/chat?convo=user-1_user-2&call_id=c1");
    expect(notificationUrl({ type: "seller_demand", deep_link: "/sell?category=cars&q=corolla" }))
      .toBe("/post?category=cars&q=corolla");
    expect(notificationUrl({ type: "moderation_flagged", deep_link: "/admin/listings/lst-1" }))
      .toBe("/admin?tab=moderation");
    // S06 amendment: legacy wallet links heal to earned-coins page.
    expect(notificationUrl({ type: "coins_granted", deep_link: "/wallet" }))
      .toBe("/coins");
    expect(notificationUrl({ type: "referral_reward" })).toBe("/coins");
    expect(notificationUrl({ type: "admin_broadcast", deep_link: "/flights" }))
      .toBe("/");
  });

  test("routes an incoming call to its exact conversation", () => {
    expect(notificationUrl({ type: "incoming_call", data: { caller_id: "user-2", convo_id: "user-1_user-2" } }))
      .toBe("/chat?to=user-2&convo=user-1_user-2");
  });

  // A notification payload must never navigate off-site: protocol-relative
  // and backslash/control-char variants resolve to a foreign origin in
  // browsers despite the leading slash, so they fall back like any other
  // external URL instead of passing the internal-path shortcut.
  test.each([
    "//evil.example/phish",
    "/\\evil.example/phish",
    "\\\\evil.example/phish",
    "///evil.example/phish",
    "/\t/evil.example/phish",
    "/\n/evil.example/phish",
    "https://evil.example/phish",
  ])("rejects external explicit route %j", (route) => {
    expect(notificationUrl({ type: "admin_broadcast", data: { route } }))
      .toBe("/notifications");
  });

  test("a malformed or external first route does not shadow a valid later route", () => {
    expect(notificationUrl({
      type: "admin_broadcast",
      data: { route: {}, url: "/listing/listing-9" },
    })).toBe("/listing/listing-9");
    expect(notificationUrl({
      type: "admin_broadcast",
      data: { route: "https://evil.example/phish", deep_link: "/listing/listing-9" },
    })).toBe("/listing/listing-9");
    expect(notificationUrl({
      type: "admin_broadcast",
      data: { route: 123, link: "/listing/listing-9" },
    })).toBe("/listing/listing-9");
  });

  test("malformed ids and query never stringify into the route", () => {
    expect(notificationUrl({
      type: "comment",
      data: { listing_id: {}, ad_id: "listing-9" },
    })).toBe("/listing/listing-9#comments");
    expect(notificationUrl({
      type: "comment",
      data: { listing_id: { id: 9 } },
    })).toBe("/notifications");
    expect(notificationUrl({
      type: "new_follower",
      data: { sender_id: ["user-1", "user-2"] },
    })).toBe("/profile");
    expect(notificationUrl({
      type: "search_alert",
      data: { query: { q: "car" } },
    })).toBe("/saved-searches");
    expect(notificationUrl({
      type: {},
      data: { type: "comment", listing_id: "listing-9" },
    })).toBe("/listing/listing-9#comments");
    expect(notificationUrl({
      type: "comment",
      data: { listing_id: 42 },
    })).toBe("/listing/42#comments");
  });

  test("keeps an own-host absolute route as an internal path", () => {
    expect(notificationUrl({
      type: "admin_broadcast",
      data: { route: "https://www.shaary.net/listing/listing-1?x=1#y" },
    })).toBe("/listing/listing-1?x=1#y");
  });
});
