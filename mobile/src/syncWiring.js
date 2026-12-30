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
let lastNet = { online: null, type: null };
const listeners = new Set();
let lastSnapshot = { state: "online", pending: 0, dead: 0, network: "online", dataSaver: false };
AsyncStorage.getItem("hp_data_saver").then((v) => { manualDataSaver = v === "1"; }).catch(() => {});

export function currentNetwork() {
  return classifyNetwork({
    online: lastNet.online,
    type: lastNet.type,
    effectiveType: lastNet.type === "cellular" ? "3g" : undefined,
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
  const prefix = `hp_chat_outbox_${String(identity.countryCode).toLowerCase()}_u${enc}_`;
  try {
    const keys = await AsyncStorage.getAllKeys();
    return keys.filter((k) => k.startsWith(prefix) && !k.endsWith(":dead") && !k.endsWith("_fallback"));
  } catch (_) { return []; }
}

async function refreshSnapshot() {
  const net = currentNetwork();
  let pending = 0; let dead = 0; let syncing = false; let storageError = false;
  if (engine) {
    const s = await engine.snapshot();
    pending = s.pending; dead = s.dead; syncing = s.syncing; storageError = s.storageError;
  }
  for (const key of await legacyChatKeys()) {
    try {
      const raw = JSON.parse((await AsyncStorage.getItem(key)) || "[]");
      if (Array.isArray(raw)) pending += raw.length;
      const rawDead = JSON.parse((await AsyncStorage.getItem(`${key}:dead`)) || "[]");
      if (Array.isArray(rawDead)) dead += rawDead.length;
    } catch (_) {}
  }
  setImageDataSaver(net.dataSaver);
  const banner = deriveSyncBanner({ network: net.state, pending, dead, syncing, storageError });
  lastSnapshot = { ...banner, network: net.state, dataSaver: net.dataSaver };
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
      });
      mediaId = out.media?.id || null;
      if (!mediaId) throw new Error("upload_failed");
      await deleteMediaBlob(task.blob_ref);
    }
    await api.post("/chat/send", {
      receiver_id: p.receiver_id, listing_id: p.listing_id || null,
      kind: p.location ? "location" : kind, text: p.text || "",
      media_id: mediaId, location: p.location || null,
      reply_to: p.reply_to ? { id: p.reply_to } : null,
      client_message_id: task.idempotency_key,
    });
    return { ok: true };
  },
  async media_upload(task) {
    const p = task.payload;
    const rec = task.blob_ref ? await getMediaBlob(task.blob_ref) : null;
    if (!rec) { const e = new Error("media_blob_missing"); e.permanent = true; throw e; }
    const out = await uploadSignedUri({
      api, uri: rec.uri, kind: p.kind || "image", scope: p.scope || "listing",
      mimeType: rec.type || p.mime_type,
      width: p.width || undefined, height: p.height || undefined,
      durationMs: p.duration_ms || undefined,
    });
    await deleteMediaBlob(task.blob_ref);
    if (p.local_draft_key && out.url) {
      try {
        const snap = JSON.parse((await AsyncStorage.getItem(p.local_draft_key)) || "null");
        if (snap && snap.form) {
          const field = p.kind === "video" ? "videos" : "images";
          const arr = Array.isArray(snap.form[field]) ? snap.form[field] : [];
          if (!arr.includes(out.url)) snap.form[field] = [...arr, out.url];
          await AsyncStorage.setItem(p.local_draft_key, JSON.stringify(snap));
        }
      } catch (_) {}
    }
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
        country_code: p.country_code || undefined, payload: p.draft_payload,
      });
      meta = { id: data?.id, version: data?.version };
    }
    if (p.local_draft_key && meta?.id) {
      try {
        const snap = JSON.parse((await AsyncStorage.getItem(p.local_draft_key)) || "null");
        if (snap) { snap.meta = meta; await AsyncStorage.setItem(p.local_draft_key, JSON.stringify(snap)); }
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
export async function purgePrivateDataOnLogout() {
  stopSyncCoordinator();
  const removed = await purgePrivateKeys(storageAdapter);
  await clearMediaBlobs();
  lastSnapshot = { state: "online", pending: 0, dead: 0, network: currentNetwork().state, dataSaver: manualDataSaver };
  for (const fn of [...listeners]) { try { fn(lastSnapshot); } catch (_) {} }
  return removed;
}
