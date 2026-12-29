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
    })).toBeNull();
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
