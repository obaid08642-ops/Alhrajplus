// Adaptive call bitrate + voice-note speed (chat/calls audit
// 2026-12-28). The quality meter sampled loss/jitter/RTT every 3s but
// nothing acted on it, so a weak uplink kept sending full-rate video
// until it froze (WhatsApp/Telegram adapt instead). Cap the outgoing
// sender by quality tier; unknown quality never guesses a cap.
export function callBitrateCap(quality, video) {
    if (quality === "poor") return video ? 150000 : 16000;
    if (quality === "fair") return video ? 500000 : 32000;
    if (quality === "good") return video ? 1500000 : 64000;
    return null;
}

export async function applyBitrateCap(pc, quality) {
    const capVideo = callBitrateCap(quality, true);
    const capAudio = callBitrateCap(quality, false);
    if (capVideo === null || !pc || typeof pc.getSenders !== "function") return false;
    let applied = false;
    let senders = [];
    try { senders = pc.getSenders() || []; } catch (_) { return false; }
    for (const sender of senders) {
        const kind = sender?.track?.kind;
        if (kind !== "video" && kind !== "audio") continue;
        try {
            const params = sender.getParameters();
            if (!params.encodings?.length) params.encodings = [{}];
            params.encodings[0].maxBitrate = kind === "video" ? capVideo : capAudio;
            if (kind === "video") params.degradationPreference = "maintain-framerate";
            await sender.setParameters(params);
            applied = true;
        } catch (_) { /* sender gone / unsupported: keep call alive */ }
    }
    return applied;
}

// WhatsApp-style voice-note playback speeds.
export const VOICE_RATES = Object.freeze([1, 1.5, 2]);
export function nextVoiceRate(rate) {
    const i = VOICE_RATES.indexOf(rate);
    return VOICE_RATES[(i + 1) % VOICE_RATES.length];
}
