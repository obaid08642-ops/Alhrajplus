// Caption-track source for recorded user media (jsx-a11y/
// media-has-caption). The backend does not generate or store caption
// files today, so most media arrives with no captions_url; when a
// payload does carry one (media.captions_url on chat media,
// captions_url / video_captions[] on listings and reels), the
// <track kind="captions"> element bound to this helper renders real
// captions. Returns undefined when no usable source exists, so the
// track element stays inert instead of pointing at a fake file.
export function captionTrackSrc(...candidates) {
    for (const raw of candidates) {
        if (typeof raw !== "string") continue;
        const s = raw.trim();
        if (!s || s.length > 2048 || /[\s\\]/.test(s)) continue;
        if (s.startsWith("/") && !s.startsWith("//")) return s;
        try {
            const u = new URL(s);
            if ((u.protocol !== "https:" && u.protocol !== "http:")
                || u.username || u.password) continue;
            return u.href;
        } catch (_) { /* not an absolute URL: skip */ }
    }
    return undefined;
}
