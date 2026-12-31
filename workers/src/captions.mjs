// Caption-track (WebVTT) contract for recorded listing/reel video.
//
// The web player renders <track kind="captions"> and mobile renders a
// synced overlay, both from captions_url / video_captions[] supplied
// by the seller. No caption generation exists (the transcribe
// contract stays honestly disabled without a provider), so this
// module only validates and projects seller-supplied .vtt sources:
// https or same-origin path, no credentials, no whitespace/backslash,
// path must end in .vtt (query allowed for signed CDN URLs).
// Anything else is dropped on read and rejected on write, never
// echoed into a player where it could become a tracking/script URL.

export const MAX_VIDEO_CAPTIONS = 5;

export function sanitizeCaptionUrl(raw) {
  if (typeof raw !== 'string') return null;
  const s = raw.trim();
  if (!s || s.length > 2048 || /[\s\\]/.test(s)) return null;
  const path = s.split(/[?#]/)[0];
  if (!/\.vtt$/i.test(path)) return null;
  if (s.startsWith('/')) {
    if (s.startsWith('//') || s.includes('..')) return null;
    return s;
  }
  try {
    const u = new URL(s);
    if (u.protocol !== 'https:' || u.username || u.password) return null;
    return u.href;
  } catch { return null; }
}

// Positional array aligned with videos[]: entry i captions video i,
// null = that video has no captions. Trailing nulls trimmed.
export function sanitizeVideoCaptions(raw) {
  if (!Array.isArray(raw)) return [];
  const out = raw.slice(0, MAX_VIDEO_CAPTIONS)
    .map((v) => sanitizeCaptionUrl(v));
  while (out.length && out[out.length - 1] === null) out.pop();
  return out;
}

export function captionsFromAttrs(attrs) {
  const a = attrs && typeof attrs === 'object' && !Array.isArray(attrs)
    ? attrs : {};
  const video_captions = sanitizeVideoCaptions(a.video_captions);
  const captions_url = sanitizeCaptionUrl(a.captions_url)
    || video_captions.find(Boolean) || null;
  return { captions_url, video_captions };
}

// Write gate for listing create/edit. Sources, in order: top-level
// body fields win over attrs. Returns { error } with a stable code
// when a non-empty supplied value is unusable (silent dropping on
// write would tell the seller captions saved when they did not),
// otherwise mutates attrs to the sanitized positional form.
export function applyCaptionsToAttrs(body, attrs) {
  const b = body && typeof body === 'object' ? body : {};
  const has = (o, k) => Object.prototype.hasOwnProperty.call(o, k)
    && o[k] !== undefined;
  const rawList = has(b, 'video_captions') ? b.video_captions
    : has(attrs, 'video_captions') ? attrs.video_captions : undefined;
  const rawSingle = has(b, 'captions_url') ? b.captions_url
    : has(attrs, 'captions_url') ? attrs.captions_url : undefined;
  if (rawList !== undefined && rawList !== null) {
    if (!Array.isArray(rawList) || rawList.length > MAX_VIDEO_CAPTIONS) {
      return { error: 'video_captions_invalid' };
    }
    for (const v of rawList) {
      if (v === null || v === '') continue;
      if (!sanitizeCaptionUrl(v)) return { error: 'video_captions_invalid' };
    }
  }
  if (rawSingle !== undefined && rawSingle !== null && rawSingle !== ''
      && !sanitizeCaptionUrl(rawSingle)) {
    return { error: 'captions_url_invalid' };
  }
  const video_captions = sanitizeVideoCaptions(rawList);
  const captions_url = sanitizeCaptionUrl(rawSingle)
    || video_captions.find(Boolean) || null;
  if (video_captions.length) attrs.video_captions = video_captions;
  else delete attrs.video_captions;
  if (captions_url) attrs.captions_url = captions_url;
  else delete attrs.captions_url;
  return { error: null };
}
