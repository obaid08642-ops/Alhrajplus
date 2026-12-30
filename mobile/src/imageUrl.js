// Listing photos are stored as full-size originals (Cloudinary or R2).
// Card/list surfaces only need a small rendition: for Cloudinary
// delivery URLs, insert a width-limited auto-format/quality transform
// so lists stop downloading multi-MB originals per card. Any other URL
// (R2, local file://, data:, already-transformed Cloudinary) is
// returned untouched — never guess at a provider we do not own.
const _TRANSFORM_SEG = /^(?:w|h|c|q|f|ar|g|x|y|z|r|e|l|u|t|dpr|fl|so|eo|du|vc|ac|br|fps|ki|sp|dn|pg|bo|bg|cs|dl|fn|im|ls|oc|oh|ow|pa|pr|rt|sk|vs|if)_[^/]+$/;

// S21 data saver flag, set by syncWiring from NetInfo/manual toggle.
let _dataSaver = false;
export function setImageDataSaver(on) { _dataSaver = on === true; }
export function thumbUrl(uri, width = 600) {
  if (!uri || typeof uri !== "string") return uri;
  // Malformed/hostile strings are returned untouched, never scanned or
  // normalized into a trusted delivery URL: oversized URIs, raw spaces/
  // controls/backslashes (the URL parser silently strips or rewrites
  // them), and anything beyond a generous real listing-photo length.
  if (uri.length > 8192
      || /[\u0000-\u0020\u007f\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff\\]/.test(uri)) return uri;
  let parsed;
  try {
    parsed = new URL(uri);
  } catch (_) {
    return uri;
  }
  if (parsed.protocol !== "https:" || parsed.hostname !== "res.cloudinary.com") {
    return uri;
  }
  // Embedded credentials or a non-default port are never part of a real
  // Cloudinary delivery URL; transforming would propagate the secret
  // into every card's image loader and logs.
  if (parsed.username || parsed.password || parsed.port) return uri;
  if (/[?&](?:__cld_token__|signature)=/.test(parsed.search)) return uri;
  if (parsed.pathname.includes("//")) return uri;
  const parts = parsed.pathname.split("/").filter(Boolean);
  if (!/^[A-Za-z0-9_-]+$/.test(parts[0] || "")) return uri;
  // /<cloud>/image/upload/<...>
  if (parts.length < 4 || parts.length > 64
      || parts[1] !== "image" || parts[2] !== "upload") {
    return uri;
  }
  const next = parts[3];
  // A signed delivery segment (s--...--) covers the exact path after
  // it: inserting a transform in front breaks the signature (403).
  // An oversized next segment is not a real file/transform either.
  if (next.length > 512 || /^s--[^/]+--$/.test(next)
      || next.includes(",") || _TRANSFORM_SEG.test(next)) return uri;
  // Versioned delivery (/upload/v1700/<transform>/file) hid an
  // existing transform behind the version segment: inserting ours in
  // front chained a second transform instead of leaving the
  // already-transformed URL untouched as documented above.
  const afterVersion = /^v\d+$/.test(next) ? parts[4] : null;
  if (afterVersion && (afterVersion.length > 512
      || /^s--[^/]+--$/.test(afterVersion)
      || afterVersion.includes(",") || _TRANSFORM_SEG.test(afterVersion))) {
    return uri;
  }
  // Bool/string widths are malformed (true became w_80, "600" was
  // coerced); only a finite positive number sizes the thumb, else
  // default (a negative width used to clamp to the 80px floor).
  let w = typeof width === "number" && Number.isFinite(width) && width > 0
    ? Math.max(80, Math.min(1600, Math.round(width) || 600))
    : 600;
  if (_dataSaver) w = Math.min(w, 400);
  parts.splice(3, 0, `w_${w},c_limit,${_dataSaver ? "q_auto:low" : "q_auto"},f_auto`);
  parsed.pathname = "/" + parts.join("/");
  return parsed.toString();
}
