// S21 — durable media blobs (mobile). No expo-file-system in the
// binary, so a picked asset URI (which the OS may reclaim after an
// app kill) is copied into AsyncStorage as a base64 data URI under
// a hard cap. Over-cap media is refused visibly by the caller —
// never queued with a reference that will silently rot.
import AsyncStorage from "@react-native-async-storage/async-storage";

export const MAX_BLOB_BYTES = 2 * 1024 * 1024;
const prefix = "hp_media_blob_";

function blobToDataUri(blob) {
  return new Promise((resolve, reject) => {
    try {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result || ""));
      reader.onerror = () => reject(new Error("read_failed"));
      reader.readAsDataURL(blob);
    } catch (e) { reject(e); }
  });
}
export async function putMediaBlobFromUri(id, uri, meta = {}) {
  if (typeof id !== "string" || !id || id.length > 200) return { ok: false, reason: "invalid" };
  if (typeof uri !== "string" || !uri) return { ok: false, reason: "invalid" };
  try {
    const res = await fetch(uri);
    const blob = await res.blob();
    if (!blob || !(blob.size > 0)) return { ok: false, reason: "invalid" };
    if (blob.size > MAX_BLOB_BYTES) return { ok: false, reason: "too_large" };
    const dataUri = await blobToDataUri(blob);
    if (!dataUri.startsWith("data:")) return { ok: false, reason: "invalid" };
    await AsyncStorage.setItem(prefix + id, JSON.stringify({
      uri: dataUri,
      type: typeof meta.type === "string" ? meta.type : (blob.type || ""),
      name: typeof meta.name === "string" ? meta.name.slice(0, 200) : "",
      saved_at: Date.now(),
    }));
    return { ok: true };
  } catch (_) { return { ok: false, reason: "storage" }; }
}
export async function getMediaBlob(id) {
  let raw = null;
  try {
    raw = await AsyncStorage.getItem(prefix + id);
    const rec = raw ? JSON.parse(raw) : null;
    if (!rec || typeof rec.uri !== "string" || !rec.uri.startsWith("data:")) {
      if (raw) await quarantineBlob(id, raw, "wrong_shape");
      return null;
    }
    return { uri: rec.uri, type: rec.type || "", name: rec.name || "" };
  } catch (_) {
    // Corrupt blob bytes are quarantined, not silently dropped: the
    // executor dead-letters visibly and the evidence stays on device
    // until logout purge (hp_media_blob_ prefix covers :corrupt).
    if (raw) await quarantineBlob(id, raw, "unparseable");
    return null;
  }
}
async function quarantineBlob(id, raw, reason) {
  try {
    await AsyncStorage.setItem(`${prefix}${id}:corrupt`, JSON.stringify({
      at: Date.now(), reason,
      truncated: raw.length > 262144, raw: raw.slice(0, 262144),
    }));
  } catch (_) { /* quarantine best-effort; dead-letter stays visible */ }
}
export async function deleteMediaBlob(id) {
  try { await AsyncStorage.removeItem(prefix + id); return true; } catch (_) { return false; }
}
export async function clearMediaBlobs() {
  try {
    const keys = await AsyncStorage.getAllKeys();
    const mine = keys.filter((k) => k.startsWith(prefix));
    if (mine.length) await AsyncStorage.multiRemove(mine);
    return true;
  } catch (_) { return false; }
}
