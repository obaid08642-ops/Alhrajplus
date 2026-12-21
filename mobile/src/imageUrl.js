// Listing photos are stored as full-size originals (Cloudinary or R2).
// Card/list surfaces only need a small rendition: for Cloudinary
// delivery URLs, insert a width-limited auto-format/quality transform
// so lists stop downloading multi-MB originals per card. Any other URL
// (R2, local file://, data:, already-transformed Cloudinary) is
// returned untouched — never guess at a provider we do not own.
const _TRANSFORM_SEG = /^[a-z]{1,3}_[^/]+$/;

export function thumbUrl(uri, width = 600) {
  if (!uri || typeof uri !== "string") return uri;
  let parsed;
  try {
    parsed = new URL(uri);
  } catch (_) {
    return uri;
  }
  if (parsed.protocol !== "https:" || parsed.hostname !== "res.cloudinary.com") {
    return uri;
  }
  const parts = parsed.pathname.split("/").filter(Boolean);
  // /<cloud>/image/upload/<...>
  if (parts.length < 4 || parts[1] !== "image" || parts[2] !== "upload") {
    return uri;
  }
  const next = parts[3];
  if (next.includes(",") || _TRANSFORM_SEG.test(next)) return uri;
  // Bool/string widths are malformed (true became w_80, "600" was
  // coerced); only a finite number sizes the thumb, else default.
  const w = typeof width === "number" && Number.isFinite(width)
    ? Math.max(80, Math.min(1600, Math.round(width) || 600))
    : 600;
  parts.splice(3, 0, `w_${w},c_limit,q_auto,f_auto`);
  parsed.pathname = "/" + parts.join("/");
  return parsed.toString();
}
