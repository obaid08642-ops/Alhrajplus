// S21 scenario tests: network cut, app kill (fresh engine over the
// same storage), quota/full, poison head, shared account, ack loss.
import {
  createSyncEngine, createPublicCache, classifyNetwork,
  deriveSyncBanner, purgePrivateKeys, isPrivateStorageKey,
  isPublicCacheablePath, syncStorageKey,
} from "./syncEngine";

function memStorage() {
  const map = new Map();
  return {
    map,
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => { map.set(k, v); },
    removeItem: (k) => { map.delete(k); },
    keys: () => [...map.keys()],
  };
}
const engine = (storage, extra = {}) => createSyncEngine({
  storage, countryCode: "SA", userId: "u1", random: () => 0.5, ...extra,
});

describe("syncEngine outbox", () => {
  test("kill survival: fresh engine resumes queued chat/media/draft/publish", async () => {
    const storage = memStorage();
    const e1 = engine(storage);
    await e1.enqueue({ kind: "chat_text", lane: "chat:u2", idempotency_key: "cm_kill_001", payload: { receiver_id: "u2", text: "hi" } });
    await e1.enqueue({ kind: "chat_media", lane: "chat:u2", idempotency_key: "cm_kill_002", blob_ref: "blob_1", payload: { receiver_id: "u2", kind: "image" } });
    await e1.enqueue({ kind: "draft_save", lane: "draft:d1", payload: { draft_payload: { title: "x" } } });
    await e1.enqueue({ kind: "publish", lane: "draft:d1", idempotency_key: "pub_kill_01", payload: { draft_id: "d1" } });
    // "Kill": new instance, same storage.
    const e2 = engine(storage);
    expect((await e2.list()).map((t) => t.kind))
      .toEqual(["chat_text", "chat_media", "draft_save", "publish"]);
    const sent = [];
    const exec = async (t) => { sent.push(t.idempotency_key); return { ok: true }; };
    const r = await e2.flush({
      chat_text: exec, chat_media: exec, draft_save: exec, publish: exec,
    }, { online: true });
    expect(r.sent).toBe(4);
    expect(sent).toContain("pub_kill_01");
    expect((await e2.snapshot()).pending).toBe(0);
  });

  test("ack loss: retry carries the same idempotency key, server dedupes", async () => {
    const storage = memStorage();
    let clock = 1000000;
    const e = engine(storage, { now: () => clock });
    await e.enqueue({ kind: "publish", lane: "draft:d1", idempotency_key: "pub_ack_001", payload: { draft_id: "d1" } });
    const serverSeen = new Set();
    let listings = 0;
    const exec = async (t) => {
      if (!serverSeen.has(t.idempotency_key)) { serverSeen.add(t.idempotency_key); listings += 1; }
      if (listings === 1 && serverSeen.size === 1 && clock === 1000000) throw new Error("ack lost");
      return { ok: true };
    };
    await e.flush({ publish: exec }, { online: true });
    clock += 10000000;
    await e.flush({ publish: exec }, { online: true });
    expect(listings).toBe(1);
    expect((await e.snapshot()).pending).toBe(0);
  });

  test("poison head dead-letters and the lane continues; other lanes unblocked", async () => {
    const storage = memStorage();
    const e = engine(storage);
    await e.enqueue({ kind: "chat_text", lane: "chat:a", idempotency_key: "cm_poison_1", payload: { text: "bad" } });
    await e.enqueue({ kind: "chat_text", lane: "chat:a", idempotency_key: "cm_good_001", payload: { text: "good" } });
    await e.enqueue({ kind: "chat_text", lane: "chat:b", idempotency_key: "cm_good_002", payload: { text: "other" } });
    const sent = [];
    const r = await e.flush({
      chat_text: async (t) => {
        if (t.idempotency_key === "cm_poison_1") { const err = new Error("bad"); err.status = 400; throw err; }
        sent.push(t.idempotency_key); return { ok: true };
      },
    }, { online: true });
    expect(r.deadLettered).toBe(1);
    expect(sent).toEqual(["cm_good_001", "cm_good_002"]);
    expect((await e.listDead()).map((t) => t.id)).toEqual(["cm_poison_1"]);
    // Manual retry + discard are explicit user actions.
    expect((await e.retryDead("cm_poison_1")).ok).toBe(true);
    expect((await e.snapshot()).pending).toBe(1);
  });

  test("cap refuses new work, never drops the oldest", async () => {
    const storage = memStorage();
    const e = engine(storage, { maxTasks: 2 });
    expect((await e.enqueue({ kind: "chat_text", lane: "c", payload: { text: "1" } })).ok).toBe(true);
    expect((await e.enqueue({ kind: "chat_text", lane: "c", payload: { text: "2" } })).ok).toBe(true);
    const third = await e.enqueue({ kind: "chat_text", lane: "c", payload: { text: "3" } });
    expect(third).toEqual({ ok: false, reason: "full" });
    expect((await e.list()).map((t) => t.payload.text)).toEqual(["1", "2"]);
  });

  test("quota failure rolls back and reports storage, not queued", async () => {
    const storage = memStorage();
    storage.setItem = () => { throw new Error("QuotaExceededError"); };
    const e = engine(storage);
    const r = await e.enqueue({ kind: "chat_text", lane: "c", payload: { text: "x" } });
    expect(r).toEqual({ ok: false, reason: "storage" });
    expect((await e.snapshot()).pending).toBe(0);
    expect((await e.snapshot()).storageError).toBe(true);
  });

  test("draft saves coalesce to the newest snapshot", async () => {
    const storage = memStorage();
    const e = engine(storage);
    await e.enqueue({ kind: "draft_save", lane: "draft:d1", payload: { draft_payload: { title: "old" } } });
    const r = await e.enqueue({ kind: "draft_save", lane: "draft:d1", payload: { draft_payload: { title: "new" } } });
    expect(r.coalesced).toBe(true);
    const list = await e.list();
    expect(list.length).toBe(1);
    expect(list[0].payload.draft_payload.title).toBe("new");
  });

  test("weak network defers heavy uploads, sends text", async () => {
    const storage = memStorage();
    const e = engine(storage);
    await e.enqueue({ kind: "media_upload", lane: "draft:d1", blob_ref: "b1", payload: { kind: "image" } });
    await e.enqueue({ kind: "chat_text", lane: "chat:a", payload: { text: "hi" } });
    const sent = [];
    const r = await e.flush({
      media_upload: async () => { sent.push("media"); return { ok: true }; },
      chat_text: async () => { sent.push("text"); return { ok: true }; },
    }, { online: true, deferHeavy: true });
    expect(sent).toEqual(["text"]);
    expect(r.remaining).toBe(1);
  });

  test("shared device: keys are user-scoped and purge wipes private residue", async () => {
    const storage = memStorage();
    const a = createSyncEngine({ storage, countryCode: "SA", userId: "alice" });
    await a.enqueue({ kind: "chat_text", lane: "chat:x", payload: { text: "secret" } });
    storage.setItem("hp_chat_outbox_sa_ualice_c1", "[]");
    storage.setItem("hp_post_draft:alice:SA:create", "{}");
    storage.setItem("hp_last_contact", "{}");
    storage.setItem("hp_public_cache_v1", "[]");
    storage.setItem("hp_lang", "ar");
    const b = createSyncEngine({ storage, countryCode: "SA", userId: "bob" });
    expect((await b.list()).length).toBe(0); // bob never sees alice's outbox
    const removed = await purgePrivateKeys(storage);
    expect(removed.length).toBe(4);
    expect(storage.keys().sort()).toEqual(["hp_lang", "hp_public_cache_v1"]);
    expect(isPrivateStorageKey("hp_sync_outbox_sa_ualice")).toBe(true);
    expect(syncStorageKey("SA", "")).toBeNull(); // fail closed
  });
});

describe("public read cache", () => {
  test("TTL stamp, stale flag, private paths refused, LRU cap", async () => {
    const storage = memStorage();
    let clock = 1000;
    const cache = createPublicCache({ storage, countryCode: "SA", ttlMs: 100, maxEntries: 2, now: () => clock });
    expect((await cache.put("/sa/listing/1", "{}")).ok).toBe(true);
    expect((await cache.put("/chat", "{}")).ok).toBe(false);
    expect((await cache.put("/users/me", "{}")).ok).toBe(false);
    expect(isPublicCacheablePath("/api/listings?x=1")).toBe(true);
    clock = 1050;
    expect((await cache.get("/sa/listing/1")).stale).toBe(false);
    clock = 5000;
    const stale = await cache.get("/sa/listing/1");
    expect(stale.stale).toBe(true);
    expect(stale.updated_at).toBe(1000);
    await cache.put("/sa/listing/2", "{}");
    await cache.put("/sa/listing/3", "{}");
    expect(await cache.get("/sa/listing/1")).toBeNull(); // LRU evicted (public, re-fetchable)
  });

  test("public cache is country-stamped: another market never reads it", async () => {
    const storage = memStorage();
    for (const cc of ["SA", "AE", "KW", "QA", "BH", "OM", "EG"]) {
      const cache = createPublicCache({ storage, countryCode: cc });
      expect((await cache.put("/listings", cc)).ok).toBe(true);
      expect((await cache.get("/listings")).body).toBe(cc);
    }
    // Last writer was EG; an SA reader over the same storage must
    // not be served the EG snapshot.
    const sa = createPublicCache({ storage, countryCode: "SA" });
    expect(await sa.get("/listings")).toBeNull();
    // No/unsupported country fails closed.
    const none = createPublicCache({ storage });
    expect((await none.put("/listings", "x")).ok).toBe(false);
    const bad = createPublicCache({ storage, countryCode: "US" });
    expect((await bad.put("/listings", "x")).ok).toBe(false);
    // Account paths refused even with a country stamp.
    expect(isPublicCacheablePath("/listings/recent")).toBe(false);
    expect(isPublicCacheablePath("/favorites")).toBe(false);
    expect(isPublicCacheablePath("/notifications")).toBe(false);
    expect(isPublicCacheablePath("/search/saved")).toBe(false);
  });
});

describe("network + banner derivation", () => {
  test("classify offline/weak/online and data saver", () => {
    expect(classifyNetwork({ online: false }).state).toBe("offline");
    expect(classifyNetwork({ online: true, effectiveType: "2g" }).state).toBe("weak");
    expect(classifyNetwork({ online: true, effectiveType: "2g" }).dataSaver).toBe(true);
    expect(classifyNetwork({ online: true, effectiveType: "4g" }).state).toBe("online");
    expect(classifyNetwork({ online: true, saveData: true }).imageQuality).toBe("thumb");
    expect(classifyNetwork({ online: true, manualDataSaver: true }).deferHeavyUpload).toBe(true);
  });
  test("banner states", () => {
    expect(deriveSyncBanner({ network: "offline", pending: 2 }).state).toBe("offline");
    expect(deriveSyncBanner({ network: "weak", pending: 0 }).state).toBe("weak");
    expect(deriveSyncBanner({ network: "online", pending: 1, syncing: true }).state).toBe("syncing");
    expect(deriveSyncBanner({ network: "online", pending: 0, dead: 1 }).state).toBe("dead_letter");
    expect(deriveSyncBanner({ network: "online", storageError: true }).state).toBe("storage_error");
    expect(deriveSyncBanner({ network: "online" }).state).toBe("online");
  });
});
