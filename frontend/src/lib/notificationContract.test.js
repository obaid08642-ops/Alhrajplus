import { notificationUrl } from "./notificationLinks";

// Backend inbox rows (workers notifView) carry kind/deep_link/params
// alongside rendered title/body/type/url; routing must survive any
// one of those fields being absent.
describe("notificationUrl backend contract", () => {
  test("top-level deep_link is honoured", () => {
    expect(notificationUrl({ kind: "saved_search", deep_link: "/listing/l1", params: { listing_id: "l1" } }))
      .toBe("/listing/l1");
    expect(notificationUrl({ kind: "car_document_expiry", deep_link: "/my-cars", params: {} }))
      .toBe("/my-cars");
  });

  test("external deep_link is rejected, params listing still routes", () => {
    expect(notificationUrl({ kind: "saved_search", deep_link: "//evil.example/x", params: { listing_id: "l9" } }))
      .toBe("/listing/l9");
  });

  test("kind + params route chat and listing without deep_link", () => {
    expect(notificationUrl({ kind: "chat_message", params: { conversation_id: "c1", from_user_id: "u2" } }))
      .toBe("/chat?to=u2&convo=c1");
    expect(notificationUrl({ kind: "listing_offer", params: { listing_id: "l2" } }))
      .toBe("/listing/l2");
  });
});
