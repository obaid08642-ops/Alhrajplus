// S11 private chat media: short-lived HMAC-signed URLs served by the
// Worker (GET /api/chat/media/{id}?v=main|thumb&exp=…&sig=…) instead of
// permanent public R2 links. A leaked link dies within minutes, and
// the serving route re-checks that a non-deleted chat message still
// references the asset, so delete-for-all invalidates outstanding
// links immediately. Signing key = SESSION_SIGNING_KEY (owner-planted
// secret, never in git); absent/short key = url:null, never fabricated.

export const CHAT_MEDIA_TTL_MS = 5 * 60_000;
const ID_RE = /^[A-Za-z0-9_-]{1,128}$/;

const enc = new TextEncoder();
function b64url(bytes) {
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
}
async function hmacHex(key, message) {
  const cryptoKey = await crypto.subtle.importKey(
    "raw", enc.encode(key), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("HMAC", cryptoKey, enc.encode(message));
  return b64url(new Uint8Array(sig));
}
export function chatMediaKeyOk(key) {
  return typeof key === "string" && key.length >= 16;
}
const payload = (mediaId, variant, exp, country) =>
  `chat-media:v1:${mediaId}:${variant}:${exp}:${country}`;

/** Signed relative URL for one chat media asset variant, or null. */
export async function signChatMediaUrl(
  key, mediaId, variant = "main", now = Date.now(), country = "") {
  if (!chatMediaKeyOk(key) || !ID_RE.test(mediaId ?? "")) return null;
  if (variant !== "main" && variant !== "thumb") return null;
  if (!/^[A-Z]{2}$/.test(country)) return null;
  if (!Number.isSafeInteger(now) || now <= 0) return null;
  const exp = now + CHAT_MEDIA_TTL_MS;
  const sig = await hmacHex(key, payload(mediaId, variant, exp, country));
  return `/api/chat/media/${mediaId}?v=${variant}&c=${country}&exp=${exp}&sig=${sig}`;
}

/** Constant-time-ish verification; expired/tampered/wrong-variant fails. */
export async function verifyChatMediaSignature(
  key, mediaId, variant, exp, sig, now = Date.now(), country = "") {
  if (!chatMediaKeyOk(key) || !ID_RE.test(mediaId ?? "")) return false;
  if (!/^[A-Z]{2}$/.test(country)) return false;
  if (variant !== "main" && variant !== "thumb") return false;
  if (!Number.isSafeInteger(exp) || exp <= now || exp > now + CHAT_MEDIA_TTL_MS + 60_000) {
    return false;
  }
  if (typeof sig !== "string" || !/^[A-Za-z0-9_-]{20,128}$/.test(sig)) return false;
  const expected = await hmacHex(key, payload(mediaId, variant, exp, country));
  if (expected.length !== sig.length) return false;
  let diff = 0;
  for (let i = 0; i < expected.length; i += 1) {
    diff |= expected.charCodeAt(i) ^ sig.charCodeAt(i);
  }
  return diff === 0;
}
