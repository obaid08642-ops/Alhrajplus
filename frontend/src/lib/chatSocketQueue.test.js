import {
  enqueueReplayable,
  isSocketEvent,
  queuedEventKey,
  serializeSocketEvent,
} from "./chatSocketQueue";

describe("chatSocketQueue", () => {
  test("healthy replayable events queue and dedupe by key", () => {
    let queue = enqueueReplayable([], { type: "read", convo_id: "c1" });
    queue = enqueueReplayable(queue, { type: "read", convo_id: "c1" });
    queue = enqueueReplayable(queue, { type: "call_ice", candidate: "a" });
    queue = enqueueReplayable(queue, { type: "call_ice", candidate: "b" });
    expect(queue).toHaveLength(3);
    expect(queuedEventKey({ type: "call_offer", call_id: "k", to: "u" })).toBe("call_offer:k:u");
  });

  test("chat messages and malformed events are never queued for replay", () => {
    const queue = [{ type: "read", convo_id: "c1" }];
    for (const bad of [
      { type: "message", text: "hi" }, null, "read", 42, [], {}, { type: 7 },
    ]) {
      expect(enqueueReplayable(queue, bad)).toBe(queue);
    }
    const circular = { type: "read", convo_id: "c2" };
    circular.self = circular;
    expect(enqueueReplayable(queue, circular)).toBe(queue);
    expect(serializeSocketEvent(circular)).toBeNull();
  });

  test("queue is capped and malformed frames are rejected", () => {
    let queue = [];
    for (let i = 0; i < 200; i += 1) queue = enqueueReplayable(queue, { type: "call_ice", i });
    expect(queue).toHaveLength(128);
    expect(queue[0].i).toBe(72);
    for (const bad of [null, "x", 1, [], {}, { type: "" }]) {
      expect(isSocketEvent(bad)).toBe(false);
    }
    expect(isSocketEvent({ type: "ping" })).toBe(true);
    expect(serializeSocketEvent({ type: "ping" })).toBe('{"type":"ping"}');
  });
});
