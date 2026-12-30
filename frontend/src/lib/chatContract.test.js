import {
  CHAT_TEXT_MAX, normalizeConversation, openConversationBody,
  parseOpenConversation, maxSeq, receiptsBody, applyReceipts,
  translateServerChatEvent, receiptsSocketFrame, liveLocationBody,
  parseLiveShareCreated, parseLiveShare, chatTextVerdict,
} from "./chatContract";

describe("S11 chat contract", () => {
  test("Workers list row renders name/text/unread", () => {
    const row = normalizeConversation({
      id: "cv_abc", other_user_id: "u2", other_name: "سارة", // i18n-data: Arabic chat fixtures, not UI copy
      other_avatar_url: "https://x/a.jpg", listing_id: "l1",
      last_seq: 7, last_message_at: 1700000000000,
      last_message: { kind: "text", text: "أهلاً", sender_id: "u2" }, // i18n-data: Arabic chat fixtures, not UI copy
      unread_count: 3, pinned: true,
    });
    expect(row.other).toEqual({ id: "u2", name: "سارة", avatar_url: "https://x/a.jpg" }); // i18n-data: Arabic chat fixtures, not UI copy
    expect(row.other_id).toBe("u2");
    expect(row.last_message).toBe("أهلاً"); // i18n-data: Arabic chat fixtures, not UI copy
    expect(row.unread).toBe(3);
    expect(row.last_ts).toBe(new Date(1700000000000).toISOString());
    expect(normalizeConversation({ last_message: { text: "x" } })).toBeNull();
    expect(normalizeConversation(null)).toBeNull();
  });

  test("open conversation uses server cv_ id", () => {
    expect(openConversationBody({ receiverId: "u2", listingId: "l1" }))
      .toEqual({ receiver_id: "u2", listing_id: "l1" });
    expect(parseOpenConversation({ conversation_id: "cv_xyz", other_user_id: "u2" })
      .conversation_id).toBe("cv_xyz");
    expect(parseOpenConversation({})).toBeNull();
  });

  test("receipts advance ticks by seq watermark only", () => {
    const msgs = [
      { id: "a", sender_id: "me", seq: 1 },
      { id: "b", sender_id: "me", seq: 2 },
      { id: "c", sender_id: "me", seq: 3 },
      { id: "d", sender_id: "peer", seq: 4 },
    ];
    expect(maxSeq(msgs)).toBe(4);
    expect(receiptsBody(4)).toEqual({ delivered_seq: 4, read_seq: 4 });
    expect(receiptsBody(0)).toBeNull();
    expect(receiptsSocketFrame(4)).toEqual({ op: "receipts", delivered_seq: 4, read_seq: 4 });
    const next = applyReceipts(msgs, { delivered_seq: 3, read_seq: 2 }, "me");
    expect(next[0]).toMatchObject({ delivered: true, read: true });
    expect(next[1]).toMatchObject({ delivered: true, read: true });
    expect(next[2].delivered).toBe(true);
    expect(next[2].read).toBeUndefined();
    expect(next[3].delivered).toBeUndefined();
  });

  test("server socket events translate to UI vocabulary", () => {
    expect(translateServerChatEvent({
      type: "typing", conversation_id: "cv_1", user_id: "u2", typing: true,
    })).toEqual({ type: "typing", from: "u2", convo_id: "cv_1", is_typing: true, kind: "typing" });
    const edited = translateServerChatEvent({
      type: "message_edited", message: { id: "m1", conversation_id: "cv_1", text: "جديد", edited_at: 1700000000000 }, // i18n-data: Arabic chat fixtures, not UI copy
    });
    expect(edited.message_id).toBe("m1");
    expect(edited.text).toBe("جديد"); // i18n-data: Arabic chat fixtures, not UI copy
    expect(translateServerChatEvent({
      type: "receipts", conversation_id: "cv_1", user_id: "u2", delivered_seq: 5, read_seq: 4,
    })).toMatchObject({ type: "receipts", by: "u2", delivered_seq: 5, read_seq: 4 });
    expect(translateServerChatEvent({ type: "message", message: {} })).toBeNull();
  });

  test("live location body/response match Workers", () => {
    expect(liveLocationBody({
      receiverId: "u2", listingId: "l1", lat: 24.7, lng: 46.6, clientMsgId: "cm_1",
    })).toEqual({
      receiver_id: "u2", kind: "location", live: true, lat: 24.7, lng: 46.6,
      duration_ms: 900000, client_msg_id: "cm_1", listing_id: "l1",
    });
    expect(liveLocationBody({ receiverId: "u2", lat: 999, lng: 0, clientMsgId: "x" })).toBeNull();
    const created = parseLiveShareCreated({
      share_id: "sh1",
      message: { id: "m1", conversation_id: "cv_1", payload: { lat: 1, lng: 2, live_share_id: "sh1", expires_at: 1700000900000 } },
    });
    expect(created.share_id).toBe("sh1");
    expect(created.conversation_id).toBe("cv_1");
    const share = parseLiveShare(
      { share: { id: "sh1", lat: 3, lng: 4, expires_at: 2000, stopped_at: null } }, 1000);
    expect(share).toMatchObject({ lat: 3, active: true });
    expect(parseLiveShare(
      { share: { id: "sh1", lat: 3, lng: 4, expires_at: 2000, stopped_at: 1500 } }, 1000).active)
      .toBe(false);
  });

  test("text cap is the server 4000", () => {
    expect(CHAT_TEXT_MAX).toBe(4000);
    expect(chatTextVerdict("x".repeat(4000)).ok).toBe(true);
    expect(chatTextVerdict("x".repeat(4001)).ok).toBe(false);
  });
});
