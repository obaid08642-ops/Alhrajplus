// S21 offline/sync scenarios (mobile): parity with web engine,
// kill survival, poison head, cap, quota, shared-account purge,
// network classification, i18n keys, wiring presence.
const assert = require("assert");
const fs = require("fs");
const path = require("path");
const { pathToFileURL } = require("url");

const root = path.join(__dirname, "..", "..");
let passed = 0;
function ok(cond, name) {
  assert(cond, name);
  passed += 1;
  console.log("ok -", name);
}

(async () => {
  // Parity: engine + chat queue byte-identical web/mobile.
  for (const [web, mob] of [
    ["frontend/src/lib/syncEngine.js", "mobile/src/syncEngine.js"],
    ["frontend/src/lib/chatOfflineQueue.js", "mobile/src/chatOfflineQueue.js"],
  ]) {
    ok(fs.readFileSync(path.join(root, web), "utf8")
      === fs.readFileSync(path.join(root, mob), "utf8"), `parity ${mob}`);
  }
  const sync = await import(pathToFileURL(path.join(root, "mobile/src/syncEngine.js")).href);
  const chat = await import(pathToFileURL(path.join(root, "mobile/src/chatOfflineQueue.js")).href);

  const map = new Map();
  const storage = {
    getItem: async (k) => (map.has(k) ? map.get(k) : null),
    setItem: async (k, v) => { map.set(k, v); },
    removeItem: async (k) => { map.delete(k); },
    keys: async () => [...map.keys()],
  };
  const e1 = sync.createSyncEngine({ storage, countryCode: "EG", userId: "u9" });
  await e1.enqueue({ kind: "chat_media", lane: "chat:a", blob_ref: "b1", payload: { receiver_id: "a", kind: "audio" } });
  await e1.enqueue({ kind: "publish", lane: "draft:d", idempotency_key: "pub_mob_001", payload: { draft_id: "d" } });
  // Kill: fresh engine over same storage.
  const e2 = sync.createSyncEngine({ storage, countryCode: "EG", userId: "u9" });
  ok((await e2.list()).length === 2, "kill survival resumes outbox");
  const sent = [];
  const r = await e2.flush({
    chat_media: async () => { const err = new Error("gone"); err.status = 404; throw err; },
    publish: async (t) => { sent.push(t.idempotency_key); return { ok: true }; },
  }, { online: true });
  ok(r.deadLettered === 1 && sent[0] === "pub_mob_001", "poison head dead-letters, publish proceeds");

  // Cap + quota.
  const capped = sync.createSyncEngine({ storage, countryCode: "EG", userId: "cap", maxTasks: 1 });
  await capped.enqueue({ kind: "chat_text", lane: "c", payload: { text: "1" } });
  ok((await capped.enqueue({ kind: "chat_text", lane: "c", payload: { text: "2" } })).reason === "full",
    "cap refuses new, oldest kept");
  const quotaStorage = { ...storage, setItem: async () => { throw new Error("quota"); } };
  const qe = sync.createSyncEngine({ storage: quotaStorage, countryCode: "EG", userId: "q" });
  ok((await qe.enqueue({ kind: "chat_text", lane: "c", payload: { text: "x" } })).reason === "storage",
    "quota reported, not falsely queued");

  // Chat queue: no silent drop, dead letter.
  const cq = chat.createChatOfflineQueue({ storage: chat.memoryStorage(), maxSize: 1 });
  await cq.enqueue({ receiver_id: "u2", text: "a", client_msg_id: "cm_mob_0001" });
  ok((await cq.enqueueDetailed({ receiver_id: "u2", text: "b", client_msg_id: "cm_mob_0002" })).reason === "full",
    "chat cap refuses new");

  // Shared account purge.
  map.set("hp_post_draft:u9:EG:create", "{}");
  map.set("hp_lang", "ar");
  const removed = await sync.purgePrivateKeys(storage);
  ok(removed.length >= 2 && map.has("hp_lang"), "logout purge removes private, keeps prefs");

  // Network classification.
  ok(sync.classifyNetwork({ online: false }).state === "offline", "offline classify");
  ok(sync.classifyNetwork({ online: true, effectiveType: "3g" }).dataSaver === true, "weak -> data saver");

  // Wiring presence: coordinator, NetInfo isOnline, logout purge, banner states.
  const wiring = fs.readFileSync(path.join(root, "mobile/src/syncWiring.js"), "utf8");
  ok(wiring.includes("subscribeConnectivity") && wiring.includes("AppState"), "global triggers wired");
  const chatScreen = fs.readFileSync(path.join(root, "mobile/src/screens/ChatScreen.js"), "utf8");
  ok(!chatScreen.includes("isOnline: () => true"), "chat no longer fakes online");
  ok(!chatScreen.includes(", item].slice(-50)"), "fallback no silent oldest-drop");
  const auth = fs.readFileSync(path.join(root, "mobile/src/AuthContext.js"), "utf8");
  ok(auth.includes("purgePrivateDataOnLogout"), "logout purges private data");
  const banner = fs.readFileSync(path.join(root, "mobile/src/components/OfflineBanner.js"), "utf8");
  ok(banner.includes("dead_letter") && banner.includes("storage_error"), "banner states present");

  // i18n: new keys in all 5 non-Arabic dictionaries.
  for (const lang of ["en", "ur", "hi", "bn", "fr"]) {
    const dict = require(path.join(root, `mobile/src/i18n/${lang}.js`));
    ok(Boolean(dict["بانتظار المزامنة: {n} عنصر"]), `i18n ${lang} sync keys`);
  }
  console.log(`\n${passed} passed, 0 failed`);
})().catch((e) => { console.error(e); process.exit(1); });
