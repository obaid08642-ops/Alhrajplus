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

  test("keeps an own-host absolute route as an internal path", () => {
    expect(notificationUrl({
      type: "admin_broadcast",
      data: { route: "https://www.alhraj.online/listing/listing-1?x=1#y" },
    })).toBe("/listing/listing-1?x=1#y");
  });
});
