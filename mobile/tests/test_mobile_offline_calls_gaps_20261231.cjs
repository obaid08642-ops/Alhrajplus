// Mobile/offline/calls gaps (2026-12-31): chat-media offline producer,
// public home/search snapshot, legacy chat dead-letter UI, push-token
// in-session retry + hard-denial settings link, storage-corruption
// quarantine/recovery, assistant FAB plain tap. Static wiring checks
// plus pure-module behaviour; no device claim (no KVM/Xcode here).
const assert = require("assert");
const fs = require("fs");
const path = require("path");
const { pathToFileURL } = require("url");

const root = path.join(__dirname, "..", "..");
const read = (p) => fs.readFileSync(path.join(root, p), "utf8");
let passed = 0;
function ok(cond, name) {
  assert(cond, name);
  passed += 1;
  console.log("ok -", name);
}

(async () => {
  const sync = await import(pathToFileURL(path.join(root, "mobile/src/syncEngine.js")).href);
  const chat = await import(pathToFileURL(path.join(root, "mobile/src/chatOfflineQueue.js")).href);
  const snap = await import(pathToFileURL(path.join(root, "mobile/src/publicSnapshot.js")).href);
  const priming = await import(pathToFileURL(path.join(root, "mobile/src/pushPriming.js")).href);

  const mem = () => {
    const map = new Map();
    return {
      map,
      getItem: async (k) => (map.has(k) ? map.get(k) : null),
      setItem: async (k, v) => { map.set(k, v); },
      removeItem: async (k) => { map.delete(k); },
      keys: async () => [...map.keys()],
    };
  };

  // (6) Corrupt sync outbox: quarantined, salvaged, flagged, recoverable.
  {
    const storage = mem();
    const key = sync.syncStorageKey("EG", "u-corrupt");
    storage.map.set(key, "{not json!!");
    const engine = sync.createSyncEngine({ storage, countryCode: "EG", userId: "u-corrupt" });
    ok((await engine.list()).length === 0, "corrupt outbox salvages to empty, no crash");
    const s = await engine.snapshot();
    ok(s.corrupt === true, "corrupt outbox flagged in snapshot (not silent)");
    ok([...storage.map.keys()].some((k) => k.includes(":corrupt")),
      "corrupt bytes quarantined under :corrupt key");
    ok(storage.map.get(key) === "{not json!!",
      "corrupt original not overwritten before recovery");
    ok(sync.deriveSyncBanner({ network: "online", corrupt: true }).state === "storage_corrupt",
      "banner derives storage_corrupt state");
    ok((await engine.recoverCorruption()).ok === true, "recovery acknowledges corruption");
    ok((await engine.snapshot()).corrupt === false, "corrupt flag clears after recovery");
    ok([...storage.map.keys()].some((k) => k.includes(":corrupt")),
      "quarantine copy retained after recovery");
    const r = await engine.enqueue({ kind: "chat_text", lane: "c", payload: { text: "x" } });
    ok(r.ok === true, "queue usable after recovery");
  }
  // (6) Partially corrupt: valid tasks salvaged, invalid quarantined.
  {
    const storage = mem();
    const key = sync.syncStorageKey("SA", "u-partial");
    storage.map.set(key, JSON.stringify({
      tasks: [
        { kind: "chat_text", lane: "c", idempotency_key: "keep_me_001", payload: { text: "hi" } },
        { kind: "nonsense", lane: "c", idempotency_key: "drop_me_001", payload: {} },
      ],
      dead: [],
    }));
    const engine = sync.createSyncEngine({ storage, countryCode: "SA", userId: "u-partial" });
    ok((await engine.list()).length === 1, "valid task salvaged from partial corruption");
    ok((await engine.snapshot()).corrupt === true, "dropped invalid task is flagged, not silent");
  }
  // (6) Corrupt legacy chat queue + dead list.
  {
    const storage = mem();
    storage.map.set("hp_chat_outbox_eg_u1_c1", "[[[broken");
    storage.map.set("hp_chat_outbox_eg_u1_c1:dead", JSON.stringify([
      { client_msg_id: "cm_dead_0001", receiver_id: "u2", text: "old failed", created_at: 1 },
    ]));
    const q = chat.createChatOfflineQueue({ storage, storageKey: "hp_chat_outbox_eg_u1_c1" });
    ok((await q.list()).length === 0, "corrupt chat queue salvages empty");
    ok(q.corruption().corrupt === true, "chat queue corruption flagged");
    ok([...storage.map.keys()].some((k) => k.includes(":corrupt")), "chat corrupt bytes quarantined");
    ok((await q.listDead()).length === 1, "dead list still readable");
    ok((await q.recoverCorruption()).ok === true, "chat queue recovery works");
    ok(q.corruption().corrupt === false, "chat corrupt flag clears after recovery");
  }

  // (2) Public snapshot: country-scoped, age parts, clear, refusal.
  {
    const storage = mem();
    const store = snap.createPublicSnapshotStore({ storage, now: () => 1_000_000 });
    const items = [{ id: "l1", title: "A" }, { id: "l2", title: "B" }, { nope: true }];
    ok((await store.save({ country: "EG", surface: "home", params: {}, items })).ok === true,
      "home snapshot saved");
    const loaded = await store.load({ country: "EG", surface: "home", params: {} });
    ok(loaded && loaded.items.length === 2 && loaded.updated_at === 1_000_000,
      "snapshot loads with stamp, id-less rows dropped");
    ok(await store.load({ country: "SA", surface: "home", params: {} }) === null,
      "snapshot never leaks across countries");
    ok((await store.save({ country: "XX", surface: "home", params: {}, items })).ok === false,
      "unsupported country refused (strict 7)");
    ok((await store.save({ country: "EG", surface: "chat", params: {}, items })).ok === false,
      "non-public surface refused");
    await store.clear();
    ok(await store.load({ country: "EG", surface: "home", params: {} }) === null,
      "snapshot cleared (logout / country switch)");
    ok(snap.snapshotAgeParts(30_000).unit === "now", "age: just now");
    ok(snap.snapshotAgeParts(5 * 60_000).unit === "minutes"
      && snap.snapshotAgeParts(5 * 60_000).value === 5, "age: minutes");
    ok(snap.snapshotAgeParts(3 * 3600_000).unit === "hours", "age: hours");
    ok(snap.snapshotAgeParts(2 * 86400_000).unit === "days", "age: days");
    // Search params distinguish snapshots.
    await store.save({ country: "EG", surface: "search", params: { q: "car" }, items });
    ok(await store.load({ country: "EG", surface: "search", params: { q: "phone" } }) === null,
      "search snapshot keyed by query params");
    ok((await store.load({ country: "EG", surface: "search", params: { q: "car" } })).items.length === 2,
      "search snapshot loads for same query");
  }

  // (4) Push retry policy + hard-denial settings decision (pure).
  ok(priming.pushRegisterRetryDelayMs(0) > 0
    && priming.pushRegisterRetryDelayMs(1) > priming.pushRegisterRetryDelayMs(0),
    "push retry backoff grows");
  ok(priming.pushRegisterRetryDelayMs(99) === null, "push retry is bounded (gives up)");
  ok(priming.decidePushSettingsPrompt({
    signedIn: true, isDevice: true, permissionStatus: "denied",
    canAskAgain: false, dismissedAt: 0, now: 10_000,
  }).show === true, "hard denial shows settings prompt");
  ok(priming.decidePushSettingsPrompt({
    signedIn: true, isDevice: true, permissionStatus: "denied",
    canAskAgain: true, dismissedAt: 0, now: 10_000,
  }).show === false, "askable denial is not a settings prompt");
  ok(priming.decidePushSettingsPrompt({
    signedIn: true, isDevice: true, permissionStatus: "denied",
    canAskAgain: false, dismissedAt: 9_000, now: 10_000,
  }).show === false, "settings prompt respects recent dismissal");

  // (1) Chat media producer wiring over the existing executor.
  const chatScreen = read("mobile/src/screens/ChatScreen.js");
  ok(chatScreen.includes('kind: "chat_media"'), "chat media enqueued as chat_media task");
  ok(chatScreen.includes("putMediaBlobFromUri("), "chat media blob stored durably before queue");
  ok(chatScreen.includes("enqueueSyncTask("), "chat media producer uses sync coordinator");
  const wiring = read("mobile/src/syncWiring.js");
  ok(wiring.includes("async chat_media(task)"), "chat_media executor still present");
  ok(wiring.includes("voice_duration_ms"), "executor forwards voice duration");

  // (2) Home/Search snapshot wiring + staleness label + clears.
  const home = read("mobile/src/screens/HomeScreen.js");
  const search = read("mobile/src/screens/SearchScreen.js");
  ok(home.includes("savePublicSnapshot") && home.includes("loadPublicSnapshot"),
    "home saves/loads public snapshot");
  ok(search.includes("savePublicSnapshot") && search.includes("loadPublicSnapshot"),
    "search saves/loads public snapshot");
  ok(home.includes("snapshotAgeLabel") && search.includes("snapshotAgeLabel"),
    "staleness label on home + search");
  ok(wiring.includes("clearPublicSnapshots"), "logout clears public snapshots");
  const countryCtx = read("mobile/src/CountryContext.js");
  ok(countryCtx.includes("clearPublicSnapshots"), "country switch clears public snapshots");

  // (3) Legacy chat dead-letter UI wiring.
  ok(wiring.includes("listDeadChatMessages")
    && wiring.includes("retryDeadChatMessage")
    && wiring.includes("discardDeadChatMessage"),
    "sync wiring exposes legacy chat dead-letter ops");
  const banner = read("mobile/src/components/OfflineBanner.js");
  ok(banner.includes("listDeadChatMessages") && banner.includes("retryDeadChatMessage")
    && banner.includes("discardDeadChatMessage"),
    "banner renders legacy chat dead letters with retry/delete");
  ok(banner.includes("storage_corrupt") && banner.includes("recoverSyncCorruption"),
    "banner alerts on corruption with recovery action");

  // (4) Push retry + settings link wiring.
  const notif = read("mobile/src/notifications.js");
  ok(notif.includes("pushRegisterRetryDelayMs") && notif.includes("schedulePushRegisterRetry"),
    "push registration retries inside the session");
  const primingUi = read("mobile/src/components/PushPermissionPriming.js");
  ok(primingUi.includes("openSettings") && primingUi.includes("decidePushSettingsPrompt"),
    "hard denial offers device-settings link");

  // (7) FAB plain tap: responder must be claimed on touch start, not
  // only after >4px movement (a no-move tap never granted the
  // PanResponder and the inner View is not pressable).
  const fab = read("mobile/src/components/AIAssistantFab.js");
  ok(fab.includes("onStartShouldSetPanResponder"), "FAB claims responder on tap start");

  console.log(`\n${passed} passed, 0 failed`);
})().catch((e) => { console.error(e); process.exit(1); });
