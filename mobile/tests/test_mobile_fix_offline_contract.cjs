// Mobile offline-fix contracts (2026-12-31): nine confirmed defects.
// Behavioral where the module loads in Node; source contracts for
// the RN screens that cannot.
const assert = require("assert");
const fs = require("fs");
const path = require("path");
const { pathToFileURL } = require("url");

const root = path.join(__dirname, "..", "..");
const read = (rel) => fs.readFileSync(path.join(root, rel), "utf8");
let passed = 0;
function ok(cond, name) {
  assert(cond, name);
  passed += 1;
  console.log("ok -", name);
}

(async () => {
  const sync = await import(pathToFileURL(path.join(root, "mobile/src/syncEngine.js")).href);

  // 1) cellularGeneration flows NetInfo -> connectivity -> syncWiring.
  const connSrc = read("mobile/src/connectivity.js");
  const loadConn = () => {
    const src = connSrc
      .replace(/export const /g, "const ")
      .replace(/export async function /g, "async function ")
      .replace(/export function /g, "function ");
    const mod = { exports: {} };
    new Function("module", "exports", "require",
      src + "\nmodule.exports = { normalizeNetState };")(mod, mod.exports, require);
    return mod.exports;
  };
  const conn = loadConn();
  const fiveG = conn.normalizeNetState({
    isConnected: true, isInternetReachable: true, type: "cellular",
    details: { cellularGeneration: "5g" },
  });
  ok(fiveG.cellularGeneration === "5g", "1 NetInfo 5g preserved");
  ok(conn.normalizeNetState({
    isConnected: true, type: "cellular", details: { cellularGeneration: "bogus" },
  }).cellularGeneration === null, "1 bogus generation -> null, never fabricated");
  ok(sync.classifyNetwork({ online: true, type: "cellular", effectiveType: "5g" }).state === "online",
    "1 cellular 5g is not weak/data-saver");
  ok(sync.classifyNetwork({ online: true, type: "cellular", effectiveType: "3g" }).state === "weak",
    "1 cellular 3g still weak");
  const wiring = read("mobile/src/syncWiring.js");
  ok(wiring.includes("lastNet.cellularGeneration") && !wiring.includes('? "3g"'),
    "1 syncWiring no longer forces cellular=3g");

  // 7) Logout purge matches the actual private keys.
  const map = new Map([
    ["hp_pending_guest_action", "{}"],
    ["hp_post_last_contact:u1:SA", "{}"],
    ["hp_chat_draft_u1_u2", "hi"],
    ["hp_ai_history", "[]"],
    ["hp_lang", "ar"],
  ]);
  const storage = {
    getItem: async (k) => (map.has(k) ? map.get(k) : null),
    setItem: async (k, v) => { map.set(k, v); },
    removeItem: async (k) => { map.delete(k); },
    keys: async () => [...map.keys()],
  };
  await sync.purgePrivateKeys(storage);
  ok(map.size === 1 && map.has("hp_lang"),
    "7 purge removes guest/contact/chat-draft/ai-history, keeps prefs");
  ok(read("frontend/src/lib/syncEngine.js") === read("mobile/src/syncEngine.js"),
    "7 syncEngine web/mobile parity kept");

  // 5) Upload progress persists into the task; blob deleted only
  // after the final send succeeds.
  const engine = sync.createSyncEngine({ storage, countryCode: "SA", userId: "u5" });
  const enq = await engine.enqueue({
    kind: "chat_media", lane: "chat:a", blob_ref: "b1",
    payload: { receiver_id: "a", kind: "image" },
  });
  ok(enq.ok && await engine.updateTaskPayload(enq.task.id,
    { media_id: "m1", media_url: "https://x/y.jpg" }), "5 updateTaskPayload lands");
  const revived = sync.createSyncEngine({ storage, countryCode: "SA", userId: "u5" });
  const tasks = await revived.list();
  ok(tasks.length === 1 && tasks[0].payload.media_id === "m1"
    && tasks[0].payload.media_url === "https://x/y.jpg" && tasks[0].blob_ref === "b1",
    "5 media_id/url survive kill, blob_ref kept until send");
  ok(await revived.updateTaskPayload("nope_nope", { media_id: "x" }) === false,
    "5 updateTaskPayload refuses unknown task");
  const sendIdx = wiring.indexOf('await api.post("/chat/send"');
  const delIdx = wiring.indexOf("await deleteBlobAfterSuccess(task);", sendIdx);
  ok(sendIdx > 0 && delIdx > sendIdx, "5 chat blob deleted after send, not after upload");
  ok(wiring.includes("persistTaskProgress(task, { media_id: mediaId"),
    "5 chat_media persists media_id before send");
  ok(wiring.includes("let mediaUrl = p.media_url") && wiring.includes("media_url: mediaUrl"),
    "5 media_upload reuses persisted url on retry");

  // 6) Async isOnline awaited; queued only on real enqueue.
  const wiringQ = await import(pathToFileURL(path.join(root, "mobile/src/chatQueueWiring.js")).href);
  const chatQ = await import(pathToFileURL(path.join(root, "mobile/src/chatOfflineQueue.js")).href);
  let sends = 0;
  const screenQueue = wiringQ.createScreenQueue({
    storage: chatQ.memoryStorage(), countryCode: "SA", convoId: "c1", userId: "u6",
    isOnline: async () => false,
    send: async () => { sends += 1; return true; },
  });
  const res = await screenQueue.sendOrQueue({
    receiver_id: "u2", text: "hi", client_message_id: "cm_fix_0001",
  });
  ok(sends === 0 && res.queued === true, "6 async offline probe queues, no live send");
  const flushRes = await screenQueue.flush();
  ok(flushRes.skipped === "offline" && sends === 0, "6 flush honours async offline");
  const chatScreen = read("mobile/src/screens/ChatScreen.js");
  ok(chatScreen.includes("queued: queuedForRetry === true")
    && !chatScreen.includes("queued: true }"),
    "6 ChatScreen queued:true only after successful enqueue");

  // 2/3/4) PostScreen publish/draft queue contracts.
  const post = read("mobile/src/screens/PostScreen.js");
  const submit = post.slice(post.indexOf("const submit = async"));
  ok(submit.indexOf('makeClientId("publish")') > 0
    && submit.indexOf('makeClientId("publish")') < submit.indexOf("await persistDraft("),
    "2 publishKey minted before persistDraft");
  ok(submit.includes("...(auctionPayload ? { auction: auctionPayload } : {}),\n            ...identifierPayload,"),
    "3 queued publish keeps auction + VIN/IMEI payload");
  ok(wiring.includes('...("vin" in p ? { vin: p.vin } : {})')
    && wiring.includes('...("imei" in p ? { imei: p.imei } : {})'),
    "3 publish executor forwards vin/imei incl. explicit null");
  ok(post.includes("client_draft_id: clientDraftId,\n                base_version:"),
    "4 queued draft_save carries client_draft_id");
  ok(wiring.includes("client_draft_id: p.client_draft_id || undefined"),
    "4 draft_save executor sends client_draft_id on create");

  // 8) Copy-listing navigation route allowlisted.
  const detail = read("mobile/src/screens/ListingDetailScreen.js");
  const navRoutes = detail.match(/const NAV_ROUTES = \[([^\]]+)\]/)[1];
  ok(navRoutes.includes('"ListingDetail"'), "8 ListingDetail in NAV_ROUTES (copy button)");

  // 9) Guest intent watch/bid/apply/viewing: stash + replay.
  for (const action of ["watch", "apply", "viewing"]) {
    ok(new RegExp(`gateGuest\\("${action}"[,)]`).test(detail),
      `9 guest ${action} stashes pending intent`);
  }
  ok(detail.includes('gateGuest(action || "bid", { amount })'),
    "9 guest bid stashes pending intent with amount");
  ok(/\["offer", "report", "favorite", "follow",\s*"viewing", "watch", "bid", "apply"\]\.includes\(resume\)/.test(detail),
    "9 resume effect replays watch/bid/apply/viewing");
  for (const fn of ["watch: () =>", "bid: () =>", "apply: () =>", "viewing: () =>"]) {
    ok(detail.includes(fn), `9 resume action ${fn} defined`);
  }
  ok(!detail.includes("!isOwner && user && canOfferOrAlert"),
    "9 watch button visible to guests (gated, not hidden)");

  console.log(`\n${passed} passed, 0 failed`);
})().catch((e) => { console.error(e); process.exit(1); });
