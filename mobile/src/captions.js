// Mobile caption contract: seller-supplied WebVTT tracks
// (captions_url / video_captions[] from workers captions.mjs).
// expo-video has no sidecar .vtt API, so the player overlay fetches
// the track and renders the active cue synced to playback time.
// Pure parsing here; fetching/rendering in CaptionOverlay.

export function sanitizeCaptionUrl(raw) {
  if (typeof raw !== "string") return null;
  const s = raw.trim();
  if (!s || s.length > 2048 || /[\s\\]/.test(s)) return null;
  if (!/\.vtt$/i.test(s.split(/[?#]/)[0])) return null;
  if (s.startsWith("/")) {
    return s.startsWith("//") || s.includes("..") ? null : s;
  }
  try {
    const u = new URL(s);
    if (u.protocol !== "https:" || u.username || u.password) return null;
    return u.href;
  } catch (_) { return null; }
}

function parseTimestamp(raw) {
  const m = /^(?:(\d+):)?([0-5]?\d):([0-5]?\d)(?:\.(\d{1,3}))?$/
    .exec(String(raw || "").trim());
  if (!m) return null;
  const ms = Number((m[4] || "0").padEnd(3, "0"));
  return Number(m[1] || 0) * 3600 + Number(m[2]) * 60
    + Number(m[3]) + ms / 1000;
}

// Bounded WebVTT parse: header required, NOTE/STYLE/REGION blocks
// skipped, cue settings ignored, markup stripped to plain text.
export function parseWebVtt(text) {
  if (typeof text !== "string" || text.length > 512 * 1024) return [];
  const body = text.replace(/^\uFEFF/, "");
  if (!/^WEBVTT(\s|$)/.test(body)) return [];
  const cues = [];
  for (const block of body.split(/\r?\n\r?\n/)) {
    if (cues.length >= 1000) break;
    const lines = block.split(/\r?\n/).filter((l) => l.trim() !== "");
    if (!lines.length) continue;
    if (/^(WEBVTT|NOTE|STYLE|REGION)(\s|$)/.test(lines[0])) continue;
    const timing = lines.findIndex((l) => l.includes("-->"));
    if (timing < 0) continue;
    const [startRaw, endPart] = lines[timing].split("-->");
    const start = parseTimestamp(startRaw);
    const end = parseTimestamp(String(endPart || "").trim().split(/\s+/)[0]);
    if (start === null || end === null || end <= start) continue;
    const cueText = lines.slice(timing + 1).join("\n")
      .replace(/<[^>]*>/g, "").trim().slice(0, 500);
    if (cueText) cues.push({ start, end, text: cueText });
  }
  return cues.sort((a, b) => a.start - b.start);
}

export function cueAt(cues, seconds) {
  if (!Array.isArray(cues) || typeof seconds !== "number"
      || !Number.isFinite(seconds) || seconds < 0) return null;
  for (const cue of cues) {
    if (seconds >= cue.start && seconds < cue.end) return cue;
    if (cue.start > seconds) break;
  }
  return null;
}
