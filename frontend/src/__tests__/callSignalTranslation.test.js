import {
  callSignalRestRequest,
  translateServerCallEvent,
} from "../lib/chatSocketQueue";

// Workers backend call contract <-> legacy call UI vocabulary.
// Before this translation the clients invented call ids and sent
// call_invite frames the backend rejected, so no call ever rang.
describe("translateServerCallEvent", () => {
  test("call_incoming becomes call_invite with video flag", () => {
    expect(translateServerCallEvent({
      type: "call_incoming",
      call: { id: "call-1", caller_id: "u1", conversation_id: "c1",
        kind: "video" },
    })).toEqual({
      type: "call_invite", from: "u1", call_id: "call-1", convo_id: "c1",
      data: { caller_name: "", video: true },
    });
  });

  test("call_signal offer unwraps payload.data", () => {
    expect(translateServerCallEvent({
      type: "call_signal", call_id: "call-1", from_user_id: "u1",
      signal_type: "offer",
      payload: { data: { type: "offer", sdp: "v=0" } },
    })).toMatchObject({
      type: "call_offer", from: "u1", call_id: "call-1",
      data: { type: "offer", sdp: "v=0" },
    });
  });

  test("call_state rejected/cancelled map to reject/hangup", () => {
    expect(translateServerCallEvent({
      type: "call_state",
      call: { id: "call-1", caller_id: "u1", state: "rejected" },
    }).type).toBe("call_reject");
    expect(translateServerCallEvent({
      type: "call_state",
      call: { id: "call-1", caller_id: "u1", state: "missed" },
    }).type).toBe("call_hangup");
    expect(translateServerCallEvent({
      type: "call_state",
      call: { id: "call-1", caller_id: "u1", state: "accepted" },
    }).type).toBe("call_accept");
  });

  test("malformed events are dropped", () => {
    expect(translateServerCallEvent(null)).toBeNull();
    expect(translateServerCallEvent({ type: "call_incoming", call: {} }))
      .toBeNull();
    expect(translateServerCallEvent({
      type: "call_signal", call_id: "x y", from_user_id: "u1",
      signal_type: "offer", payload: {},
    })).toBeNull();
  });
});

describe("callSignalRestRequest", () => {
  test("offer/answer/ice become persisted REST signals", () => {
    expect(callSignalRestRequest(
      { type: "call_offer", call_id: "call-1",
        data: { type: "offer", sdp: "v=0" } }, "sig-1",
    )).toEqual({
      method: "post", path: "/voice/calls/call-1/signal",
      body: { type: "offer", client_signal_id: "sig-1",
        payload: { data: { type: "offer", sdp: "v=0" } } },
    });
  });

  test("accept becomes respond accept (S12 server lifecycle)", () => {
    expect(callSignalRestRequest(
      { type: "call_accept", call_id: "call-1" }, "sig-1",
    )).toEqual({
      method: "post", path: "/voice/calls/call-1/respond",
      body: { action: "accept" },
    });
  });

  test("reject/hangup become respond/end; invite stays local", () => {
    expect(callSignalRestRequest(
      { type: "call_reject", call_id: "call-1" }, "sig-1",
    ).path).toBe("/voice/calls/call-1/respond");
    expect(callSignalRestRequest(
      { type: "call_hangup", call_id: "call-1" }, "sig-1",
    ).path).toBe("/voice/calls/call-1/end");
    expect(callSignalRestRequest(
      { type: "call_invite", call_id: "call-1" }, "sig-1",
    )).toBeNull();
  });
});

describe("mute/video/renegotiate signals (backend SIGNAL_TYPES parity)", () => {
  test("inbound mute/video_toggle/renegotiate map to legacy events", () => {
    expect(translateServerCallEvent({
      type: "call_signal", call_id: "call-1", from_user_id: "u1",
      signal_type: "mute", payload: { data: { muted: true } },
    })).toMatchObject({ type: "call_mute", data: { muted: true } });
    expect(translateServerCallEvent({
      type: "call_signal", call_id: "call-1", from_user_id: "u1",
      signal_type: "video_toggle", payload: { data: { camera_on: false } },
    })).toMatchObject({ type: "call_video_toggle",
      data: { camera_on: false } });
    expect(translateServerCallEvent({
      type: "call_signal", call_id: "call-1", from_user_id: "u1",
      signal_type: "renegotiate",
      payload: { data: { type: "offer", sdp: "v=0" } },
    })).toMatchObject({ type: "call_renegotiate",
      data: { type: "offer", sdp: "v=0" } });
  });

  test("outbound mute/video_toggle/renegotiate become REST signals", () => {
    expect(callSignalRestRequest(
      { type: "call_mute", call_id: "call-1", data: { muted: true } },
      "sig-2",
    ).body).toEqual({ type: "mute", client_signal_id: "sig-2",
      payload: { data: { muted: true } } });
    expect(callSignalRestRequest(
      { type: "call_video_toggle", call_id: "call-1",
        data: { camera_on: false } }, "sig-3",
    ).body.type).toBe("video_toggle");
    expect(callSignalRestRequest(
      { type: "call_renegotiate", call_id: "call-1",
        data: { type: "offer", sdp: "v=0" } }, "sig-4",
    ).body.type).toBe("renegotiate");
  });
});
