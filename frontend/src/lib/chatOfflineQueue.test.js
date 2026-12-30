import {
  createChatOfflineQueue,
  dedupeQueue,
  isValidClientMsgId,
  makeClientMsgId,
  memoryStorage,
  normalizeQueuedMessage,
  retryDelayMs,
  toWirePayload,
  CHAT_RETRY_CAP_MS,
} from "./chatOfflineQueue";

describe("chatOfflineQueue ids and backoff", () => {
  test("generated client_msg_id satisfies backend length rules", () => {
    const id = makeClientMsgId(1700000000000, () => 0.123456789);
    expect(isValidClientMsgId(id)).toBe(true);
  });

  test("malformed ids are rejected", () => {
    for (const bad of [null, undefined, 42, "", "short", "has space in it", "x".repeat(101), {}]) {
      expect(isValidClientMsgId(bad)).toBe(false);
    }
  });

  test("backoff doubles and is hard-capped", () => {
    expect(retryDelayMs(0)).toBe(1000);
    expect(retryDelayMs(1)).toBe(2000);
    expect(retryDelayMs(4)).toBe(16000);
    expect(retryDelayMs(5)).toBe(CHAT_RETRY_CAP_MS);
    expect(retryDelayMs(100)).toBe(CHAT_RETRY_CAP_MS);
  });

  test("malformed attempt counts fall back safely", () => {
    expect(retryDelayMs(undefined)).toBe(1000);
    expect(retryDelayMs("x")).toBe(1000);
    expect(retryDelayMs(-3)).toBe(1000);
    expect(retryDelayMs(2.9)).toBe(4000);
  });
});

describe("chatOfflineQueue normalisation", () => {
  test("accepts legacy client_message_id alias", () => {
    const msg = normalizeQueuedMessage({
      receiver_id: "u2", text: " hi ", client_message_id: "legacy_id_123",
    });
    expect(msg.client_msg_id).toBe("legacy_id_123");
    expect(msg.text).toBe("hi");
  });

  test("malformed inputs return null", () => {
    for (const bad of [null, undefined, "x", 7, [], {}, { text: "hi" },
      { receiver_id: "u2" }, { receiver_id: "u2", text: "   " },
      { receiver_id: {}, text: "hi" }, { receiver_id: "u2", text: 5 }]) {
      expect(normalizeQueuedMessage(bad)).toBeNull();
    }
  });

  test("wire payload maps onto backend client_message_id", () => {
    const wire = toWirePayload({ receiver_id: "u2", text: "hi", client_msg_id: "cm_abc12345" });
    expect(wire.client_message_id).toBe("cm_abc12345");
    expect(toWirePayload(null)).toBeNull();
  });

  test("dedupeQueue keeps first copy and drops malformed rows", () => {
    const out = dedupeQueue([
      { receiver_id: "u2", text: "first", client_msg_id: "cm_dup_0001", seq: 1 },
      { receiver_id: "u2", text: "second", client_msg_id: "cm_dup_0001", seq: 2 },
      null, "junk", { text: "no receiver" },
    ]);
    expect(out.length).toBe(1);
    expect(out[0].text).toBe("first");
    expect(dedupeQueue("nope")).toEqual([]);
  });
});

describe("chatOfflineQueue persisted queue", () => {
  test("enqueue dedupes by client_msg_id and preserves order", async () => {
    const q = createChatOfflineQueue({ storage: memoryStorage() });
    const a = await q.enqueue({ receiver_id: "u2", text: "one", client_msg_id: "cm_order_01" });
    await q.enqueue({ receiver_id: "u2", text: "two", client_msg_id: "cm_order_02" });
    const again = await q.enqueue({ receiver_id: "u2", text: "changed", client_msg_id: "cm_order_01" });
    expect(again.text).toBe("one");
    expect(a.seq).toBeLessThan(again.seq + 1);
    const items = await q.list();
    expect(items.map((i) => i.text)).toEqual(["one", "two"]);
  });

  test("malformed enqueue returns null and queues nothing", async () => {
    const q = createChatOfflineQueue({ storage: memoryStorage() });
    expect(await q.enqueue(null)).toBeNull();
    expect(await q.enqueue({ text: "x" })).toBeNull();
    expect(await q.size()).toBe(0);
  });

  test("queue survives reload through storage; corrupt storage resets", async () => {
    const storage = memoryStorage();
    const q1 = createChatOfflineQueue({ storage });
    await q1.enqueue({ receiver_id: "u2", text: "persisted", client_msg_id: "cm_persist1" });
    const q2 = createChatOfflineQueue({ storage });
    expect((await q2.list()).map((i) => i.text)).toEqual(["persisted"]);

    storage.setItem("hp_chat_outbox", "{corrupt json");
    const q3 = createChatOfflineQueue({ storage });
    expect(await q3.size()).toBe(0);
  });

  test("ack removes once; duplicate and unknown acks are no-ops", async () => {
    const q = createChatOfflineQueue({ storage: memoryStorage() });
    await q.enqueue({ receiver_id: "u2", text: "one", client_msg_id: "cm_ack_0001" });
    await q.enqueue({ receiver_id: "u2", text: "two", client_msg_id: "cm_ack_0002" });
    expect(await q.ack("cm_ack_0001")).toBe(true);
    expect(await q.ack("cm_ack_0001")).toBe(false);
    expect(await q.ack("cm_unknown1")).toBe(false);
    expect(await q.ack(null)).toBe(false);
    expect((await q.list()).map((i) => i.text)).toEqual(["two"]);
  });

  test("flush sends in order and clears acked messages", async () => {
    const q = createChatOfflineQueue({ storage: memoryStorage() });
    await q.enqueue({ receiver_id: "u2", text: "one", client_msg_id: "cm_flush_01" });
    await q.enqueue({ receiver_id: "u2", text: "two", client_msg_id: "cm_flush_02" });
    const sent = [];
    const result = await q.flush(async (wire) => { sent.push(wire); return true; });
    expect(sent.map((w) => w.text)).toEqual(["one", "two"]);
    expect(sent[0].client_message_id).toBe("cm_flush_01");
    expect(result).toEqual({ sent: 2, remaining: 0, deadLettered: 0, storageError: false });
  });

  test("flush stops at first failure, records capped backoff, keeps order", async () => {
    let clock = 100000;
    const q = createChatOfflineQueue({ storage: memoryStorage(), now: () => clock });
    await q.enqueue({ receiver_id: "u2", text: "one", client_msg_id: "cm_fail_001" });
    await q.enqueue({ receiver_id: "u2", text: "two", client_msg_id: "cm_fail_002" });
    const attempted = [];
    const result = await q.flush(async (wire) => { attempted.push(wire.text); throw new Error("offline"); });
    expect(attempted).toEqual(["one"]);
    expect(result).toEqual({ sent: 0, remaining: 2, deadLettered: 0, storageError: false });
    const items = await q.list();
    expect(items[0].attempts).toBe(1);
    expect(items[0].next_retry_at).toBe(clock + 1000);
    expect(items[1].attempts).toBe(0);
    clock += 5000;
    await q.flush(async () => false);
    const after = await q.list();
    expect(after[0].attempts).toBe(2);
    expect(after[0].next_retry_at).toBe(clock + 2000);
  });

  test("S21 cap refuses new, never drops oldest silently", async () => {
    const q = createChatOfflineQueue({ storage: memoryStorage(), maxSize: 3 });
    for (let i = 1; i <= 3; i += 1) {
      const r = await q.enqueueDetailed({ receiver_id: "u2", text: `m${i}`, client_msg_id: `cm_cap_000${i}` });
      expect(r.ok).toBe(true);
    }
    const refused = await q.enqueueDetailed({ receiver_id: "u2", text: "m4", client_msg_id: "cm_cap_0004" });
    expect(refused).toEqual({ ok: false, reason: "full", item: null });
    expect((await q.list()).map((i) => i.text)).toEqual(["m1", "m2", "m3"]);
  });

  test("S21 poison head dead-letters, rest of conversation sends", async () => {
    const q = createChatOfflineQueue({ storage: memoryStorage() });
    await q.enqueue({ receiver_id: "u2", text: "bad", client_msg_id: "cm_poison_01" });
    await q.enqueue({ receiver_id: "u2", text: "good", client_msg_id: "cm_good_0001" });
    const sent = [];
    const r = await q.flush(async (payload) => {
      if (payload.text === "bad") { const e = new Error("bad"); e.status = 403; throw e; }
      sent.push(payload.text); return true;
    });
    expect(r.deadLettered).toBe(1);
    expect(sent).toEqual(["good"]);
    expect((await q.listDead()).map((i) => i.text)).toEqual(["bad"]);
    expect((await q.retryDead("cm_poison_01")).ok).toBe(true);
    expect(await q.size()).toBe(1);
  });

  test("S21 quota failure is reported, message not falsely queued", async () => {
    const storage = memoryStorage();
    storage.setItem = () => { throw new Error("QuotaExceededError"); };
    const q = createChatOfflineQueue({ storage });
    const r = await q.enqueueDetailed({ receiver_id: "u2", text: "x", client_msg_id: "cm_quota_001" });
    expect(r).toEqual({ ok: false, reason: "storage", item: null });
    expect(await q.size()).toBe(0);
    expect(q.storageError()).toBe(true);
  });

  test("async storage adapter (AsyncStorage style) works", async () => {
    const map = new Map();
    const storage = {
      getItem: async (k) => (map.has(k) ? map.get(k) : null),
      setItem: async (k, v) => { map.set(k, v); },
    };
    const q = createChatOfflineQueue({ storage });
    await q.enqueue({ receiver_id: "u2", text: "async", client_msg_id: "cm_async_01" });
    expect(await q.size()).toBe(1);
    expect(JSON.parse(map.get("hp_chat_outbox")).length).toBe(1);
  });
});
