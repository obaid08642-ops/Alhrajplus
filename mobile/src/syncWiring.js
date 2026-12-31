// S21 — global sync coordinator (mobile). Twin of
// frontend/src/lib/syncWiring.js: drains the unified outbox and
// every legacy per-conversation chat queue for the signed-in
// account on app start, NetInfo regain, and AppState foreground —
// not only while the owning screen is open.
import { AppState } from "react-native";
import AsyncStorage from "@react-native-async-storage/async-storage";
import api from "./api";
import { uploadSignedUri } from "./signedUpload";
import { getMediaBlob, deleteMediaBlob, clearMediaBlobs } from "./mediaBlobStore";
import { createChatOfflineQueue } from "./chatOfflineQueue";
import { subscribeConnectivity, fetchConnectivity } from "./connectivity";
import { setImageDataSaver } from "./imageUrl";
import {
  createSyncEngine, classifyNetwork, deriveSyncBanner, purgePrivateKeys,
} from "./syncEngine";
import { clearPublicSnapshots } from "./publicSnapshot";

const storageAdapter = {
  getItem: (k) => AsyncStorage.getItem(k),
  setItem: (k, v) => AsyncStorage.setItem(k, v),
  removeItem: (k) => AsyncStorage.removeItem(k),
  keys: () => AsyncStorage.getAllKeys(),
};

let engine = null;
let identity = null;
let timer = null;
let bound = false;
let manualDataSaver = false;
let lastNet = { online: null, type: null, cellularGeneration: null };
const listeners = new Set();
let lastSnapshot = { state: "online", pending: 0, dead: 0, network: "online", dataSaver: false };
AsyncStorage.getItem("hp_data_saver").then((v) => { manualDataSaver = v === "1"; }).catch(() => {});

export function currentNetwork() {
  return classifyNetwork({
    online: lastNet.online,
    type: lastNet.type,
    // Real generation from NetInfo (connectivity.js): 4g/5g is not
    // weak, unknown generation is not fabricated as 3g.
    effectiveType: lastNet.type === "cellular"
      ? (lastNet.cellularGeneration || undefined) : undefined,
    manualDataSaver,
  });
}
export function setManualDataSaver(on) {
  manualDataSaver = on === true;
  AsyncStorage.setItem("hp_data_saver", manualDataSaver ? "1" : "0").catch(() => {});
  refreshSnapshot().catch(() => {});
  if (!manualDataSaver) flushSyncNow().catch(() => {});
}
export function isDataSaverOn() { return currentNetwork().dataSaver; }

async function legacyChatKeys() {
  if (!identity) return [];
  const enc = encodeURIComponent(String(identity.userId)).replace(/_/g, "%5F");
  // Every country segment for THIS user (see web mirror): queues
  // minted under a browsing-country key still drain under the account.
  const re = new RegExp(`^hp_chat_outbox_[a-z]{2}_u${enc.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}_`);
  try {
    const keys = await AsyncStorage.getAllKeys();
    return keys.filter((k) => re.test(k) && !k.endsWith(":dead") && !k.endsWith("_fallback"));
  } catch (_) { return []; }
}

async function refreshSnapshot() {
  const net = currentNetwork();
  let pending = 0; let dead = 0; let syncing = false; let storageError = false;
  let corrupt = false;
  if (engine) {
    const s = await engine.snapshot();
    pending = s.pending; dead = s.dead; syncing = s.syncing;
    storageError = s.storageError; corrupt = s.corrupt === true;
  }
  for (const key of await legacyChatKeys()) {
    // Through the queue itself: counts are the salvaged truth and a
    // corrupt legacy store is quarantined + flagged here instead of
    // the old JSON.parse-or-zero silent miscount.
    try {
      const q = createChatOfflineQueue({ storage: storageAdapter, storageKey: key });
      pending += (await q.list()).length;
      dead += (await q.listDead()).length;
      if ((await q.checkCorruption()).corrupt) corrupt = true;
    } catch (_) {}
  }
  setImageDataSaver(net.dataSaver);
  const banner = deriveSyncBanner({ network: net.state, pending, dead, syncing, storageError, corrupt });
  lastSnapshot = { ...banner, network: net.state, dataSaver: net.dataSaver, corrupt };
  for (const fn of [...listeners]) { try { fn(lastSnapshot); } catch (_) {} }
  return lastSnapshot;
}
export function subscribeSync(fn) {
  if (typeof fn !== "function") return () => {};
  listeners.add(fn);
  try { fn(lastSnapshot); } catch (_) {}
  return () => listeners.delete(fn);
}
export function getSyncSnapshot() { return lastSnapshot; }

// Persist upload progress into the queued task (media_id/url) so a
// retry reuses it; the blob itself is deleted only after the final
// send/attach succeeds, never right after the upload.
async function persistTaskProgress(task, patch) {
  try {
    if (engine && typeof engine.updateTaskPayload === "function") {
      await engine.updateTaskPayload(task.id, patch);
    }
  } catch (_) { /* blob kept; a retry may re-upload, never loses media */ }
}
async function deleteBlobAfterSuccess(task) {
  if (task.blob_ref) { try { await deleteMediaBlob(task.blob_ref); } catch (_) {} }
}

const executors = {
  async chat_text(task) {
    const p = task.payload;
    await api.post("/chat/send", {
      receiver_id: p.receiver_id, listing_id: p.listing_id || null,
      kind: "text", text: p.text || "",
      reply_to: p.reply_to ? { id: p.reply_to } : null,
      client_message_id: task.idempotency_key,
    });
    return { ok: true };
  },
  async chat_media(task) {
    const p = task.payload;
    let mediaId = p.media_id || null;
    const kind = p.kind || "image";
    if (!mediaId && task.blob_ref) {
      const rec = await getMediaBlob(task.blob_ref);
      if (!rec) { const e = new Error("media_blob_missing"); e.permanent = true; throw e; }
      const out = await uploadSignedUri({
        api, uri: rec.uri, kind, scope: "chat",
        mimeType: rec.type || p.mime_type, durationMs: p.duration_ms || undefined,
        width: p.width || undefined, height: p.height || undefined,
      });
      mediaId = out.media?.id || null;
      if (!mediaId) throw new Error("upload_failed");
      await persistTaskProgress(task, { media_id: mediaId, media_url: out.url || null });
    }
    await api.post("/chat/send", {
      receiver_id: p.receiver_id, listing_id: p.listing_id || null,
      kind: p.location ? "location" : kind, text: p.text || "",
      media_id: mediaId, location: p.location || null,
      voice_duration_ms: p.voice_duration_ms || p.duration_ms || null,
      reply_to: p.reply_to ? { id: p.reply_to } : null,
      client_message_id: task.idempotency_key,
    });
    await deleteBlobAfterSuccess(task);
    return { ok: true };
  },
  async media_upload(task) {
    const p = task.payload;
    // A previous attempt may already have uploaded: reuse the
    // persisted media_id/url instead of uploading a duplicate.
    let mediaUrl = p.media_url || p.url || null;
    if (!mediaUrl) {
      const rec = task.blob_ref ? await getMediaBlob(task.blob_ref) : null;
      if (!rec) { const e = new Error("media_blob_missing"); e.permanent = true; throw e; }
      const out = await uploadSignedUri({
        api, uri: rec.uri, kind: p.kind || "image", scope: p.scope || "listing",
        mimeType: rec.type || p.mime_type,
        width: p.width || undefined, height: p.height || undefined,
        durationMs: p.duration_ms || undefined,
      });
      if (!out.url) throw new Error("upload_failed");
      mediaUrl = out.url;
      await persistTaskProgress(task, { media_id: out.media?.id || null, media_url: mediaUrl });
    }
    if (p.local_draft_key && mediaUrl) {
      try {
        const snap = JSON.parse((await AsyncStorage.getItem(p.local_draft_key)) || "null");
        if (snap && snap.form) {
          const field = p.kind === "video" ? "videos" : "images";
          const arr = Array.isArray(snap.form[field]) ? snap.form[field] : [];
          if (!arr.includes(mediaUrl)) snap.form[field] = [...arr, mediaUrl];
          await AsyncStorage.setItem(p.local_draft_key, JSON.stringify(snap));
        }
      } catch (_) {}
    }
    await deleteBlobAfterSuccess(task);
    return { ok: true };
  },
  async draft_save(task) {
    const p = task.payload;
    let meta = null;
    if (p.draft_id) {
      const { data } = await api.put(`/users/me/listing-drafts/${p.draft_id}`, {
        payload: p.draft_payload, base_version: p.base_version,
        country_code: p.country_code || undefined,
      });
      meta = { id: p.draft_id, version: data?.version };
    } else {
      const { data } = await api.post("/users/me/listing-drafts", {
        kind: p.kind || "create", listing_id: p.listing_id || undefined,
        // Same client_draft_id the screen minted: idempotent create,
        // a retry can never fork a second draft.
        client_draft_id: p.client_draft_id || undefined,
        country_code: p.country_code || undefined, payload: p.draft_payload,
      });
      meta = { id: data?.id, version: data?.version,
        clientDraftId: data?.client_draft_id || p.client_draft_id || null };
    }
    if (p.local_draft_key && meta?.id) {
      try {
        const snap = JSON.parse((await AsyncStorage.getItem(p.local_draft_key)) || "null");
        if (snap) { snap.meta = { ...(snap.meta || {}), ...meta }; await AsyncStorage.setItem(p.local_draft_key, JSON.stringify(snap)); }
      } catch (_) {}
    }
    return { ok: true };
  },
  async publish(task) {
    const p = task.payload;
    let draftId = p.draft_id;
    if (!draftId && p.local_draft_key) {
      try {
        const snap = JSON.parse((await AsyncStorage.getItem(p.local_draft_key)) || "null");
        draftId = snap?.meta?.id || null;
      } catch (_) {}
    }
    if (!draftId) throw new Error("draft_not_saved_yet");
    await api.post(`/users/me/listing-drafts/${draftId}/publish`, {
      idempotency_key: task.idempotency_key,
      ...(p.auction ? { auction: p.auction } : {}),
      ...(p.defects_declaration ? { defects_declaration: p.defects_declaration } : {}),
      // Publish-time identifiers queued with the task (explicit
      // null = clear on edit, exactly like the online publish).
      ...("vin" in p ? { vin: p.vin } : {}),
      ...("imei" in p ? { imei: p.imei } : {}),
    });
    if (p.local_draft_key) { try { await AsyncStorage.removeItem(p.local_draft_key); } catch (_) {} }
    return { ok: true };
  },
};

async function drainLegacyChatQueues() {
  for (const key of await legacyChatKeys()) {
    const q = createChatOfflineQueue({ storage: storageAdapter, storageKey: key });
    await q.flush(async (payload) => {
      await api.post("/chat/send", {
        ...payload, reply_to: payload.reply_to ? { id: payload.reply_to } : null,
      });
      return true;
    });
  }
}

export async function flushSyncNow() {
  if (!engine) return { sent: 0, remaining: 0 };
  const net = currentNetwork();
  if (net.state === "offline") { await refreshSnapshot(); return { sent: 0, remaining: lastSnapshot.pending, skipped: "offline" }; }
  const result = await engine.flush(executors, { online: true, deferHeavy: net.deferHeavyUpload });
  try { await drainLegacyChatQueues(); } catch (_) {}
  await refreshSnapshot();
  scheduleRetry();
  return result;
}
function scheduleRetry() {
  if (timer) { clearTimeout(timer); timer = null; }
  if (!engine) return;
  engine.snapshot().then((s) => {
    if (!s.pending) return;
    const due = s.nextRetryAt && s.nextRetryAt > Date.now() ? s.nextRetryAt - Date.now() : 15000;
    timer = setTimeout(() => { flushSyncNow().catch(() => {}); },
      Math.min(Math.max(due, 1000), 120000));
  }).catch(() => {});
}

export function startSyncCoordinator({ userId, countryCode } = {}) {
  if (!userId || !countryCode) { stopSyncCoordinator(); return null; }
  if (identity && String(identity.userId) === String(userId)
    && String(identity.countryCode).toLowerCase() === String(countryCode).toLowerCase()
    && engine) return engine;
  identity = { userId, countryCode };
  engine = createSyncEngine({ storage: storageAdapter, countryCode, userId });
  engine.subscribe(() => { refreshSnapshot().catch(() => {}); });
  if (!bound) {
    bound = true;
    subscribeConnectivity((s) => {
      lastNet = s;
      refreshSnapshot().catch(() => {});
      if (s.online === true) flushSyncNow().catch(() => {});
    });
    fetchConnectivity().then((s) => { lastNet = s; refreshSnapshot().catch(() => {}); }).catch(() => {});
    try {
      AppState.addEventListener("change", (state) => {
        if (state === "active") flushSyncNow().catch(() => {});
      });
    } catch (_) {}
  }
  refreshSnapshot().catch(() => {});
  flushSyncNow().catch(() => {});
  return engine;
}
export function stopSyncCoordinator() {
  engine = null; identity = null;
  if (timer) { clearTimeout(timer); timer = null; }
}
export async function enqueueSyncTask(task) {
  if (!engine) return { ok: false, reason: "no_session" };
  const r = await engine.enqueue(task);
  await refreshSnapshot();
  if (r.ok) flushSyncNow().catch(() => {});
  return r;
}
export async function listDeadSyncTasks() { return engine ? engine.listDead() : []; }
export async function retryDeadSyncTask(id) {
  if (!engine) return { ok: false, reason: "no_session" };
  const r = await engine.retryDead(id);
  await refreshSnapshot();
  if (r.ok) flushSyncNow().catch(() => {});
  return r;
}
export async function discardDeadSyncTask(id) {
  if (!engine) return false;
  const task = (await engine.listDead()).find((t) => t.id === id);
  const ok = await engine.discardDead(id);
  if (ok && task?.blob_ref) await deleteMediaBlob(task.blob_ref);
  await refreshSnapshot();
  return ok;
}
// Legacy per-conversation chat dead letters: counted in the banner
// snapshot for a long time but with no UI to retry/discard them
// (only sync-engine dead letters had rows). Keys are re-validated
// against the signed-in identity prefix on every op — a stale key
// from another account/country can never be acted on here.
async function deadChatQueueFor(key) {
  if (typeof key !== "string" || !key) return null;
  const keys = await legacyChatKeys();
  if (!keys.includes(key)) return null;
  return createChatOfflineQueue({ storage: storageAdapter, storageKey: key });
}
export async function listDeadChatMessages() {
  const out = [];
  for (const key of await legacyChatKeys()) {
    try {
      const q = createChatOfflineQueue({ storage: storageAdapter, storageKey: key });
      for (const item of await q.listDead()) {
        out.push({
          key, client_msg_id: item.client_msg_id,
          text: typeof item.text === "string" ? item.text.slice(0, 200) : "",
          created_at: item.created_at || 0, attempts: item.attempts || 0,
        });
      }
    } catch (_) { /* one bad queue never hides the rest */ }
  }
  return out.sort((a, b) => a.created_at - b.created_at).slice(0, 50);
}
export async function retryDeadChatMessage(key, clientMsgId) {
  const q = await deadChatQueueFor(key);
  if (!q) return { ok: false, reason: "not_found" };
  const r = await q.retryDead(clientMsgId);
  await refreshSnapshot();
  if (r.ok) flushSyncNow().catch(() => {});
  return r;
}
export async function discardDeadChatMessage(key, clientMsgId) {
  const q = await deadChatQueueFor(key);
  if (!q) return false;
  const ok = await q.discardDead(clientMsgId);
  await refreshSnapshot();
  return ok;
}
// Banner recovery action for quarantined corruption (sync engine +
// every legacy chat queue of this identity). Quarantine copies are
// retained; only the flag clears and salvaged state is persisted.
export async function recoverSyncCorruption() {
  let ok = true;
  if (engine) {
    const r = await engine.recoverCorruption().catch(() => ({ ok: false }));
    if (!r.ok) ok = false;
  }
  for (const key of await legacyChatKeys()) {
    try {
      const q = createChatOfflineQueue({ storage: storageAdapter, storageKey: key });
      const r = await q.recoverCorruption();
      if (!r.ok) ok = false;
    } catch (_) { ok = false; }
  }
  await refreshSnapshot();
  return { ok };
}
export async function purgePrivateDataOnLogout() {
  stopSyncCoordinator();
  // Public home/search snapshots clear on logout too (owner rule):
  // the next account on this device starts from live data.
  await clearPublicSnapshots().catch(() => {});
  const removed = await purgePrivateKeys(storageAdapter);
  await clearMediaBlobs();
  lastSnapshot = { state: "online", pending: 0, dead: 0, network: currentNetwork().state, dataSaver: manualDataSaver };
  for (const fn of [...listeners]) { try { fn(lastSnapshot); } catch (_) {} }
  return removed;
}
