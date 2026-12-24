// Harajplus signature notification sound.
// Three-tone ascending pattern (E5 → A5 → C#6) gives a recognizable, premium
// "ding" — distinct from generic WhatsApp/Skype tones. Uses Web Audio API so
// there's no MP3 to download and no codec mismatch across browsers.
//
// Singleton AudioContext is created lazily on first user interaction (modern
// browsers block autoplay before any gesture).

let _ctx = null;

function ctxState(ctx) {
    try { return ctx.state; } catch (_) { return ""; }
}
function usableCtx(ctx) {
    try {
        return Boolean(ctx) && typeof ctx.createOscillator === "function" &&
            typeof ctx.createGain === "function";
    } catch (_) { return false; }
}

function getCtx() {
    if (typeof window === "undefined") return null;
    // A closed (or broken) cached context must never silence the sound
    // forever: drop it and create a fresh one on this call.
    if (_ctx && (!usableCtx(_ctx) || ctxState(_ctx) === "closed")) _ctx = null;
    if (_ctx) return _ctx;
    // Try both constructors: a present-but-broken AudioContext (throws on
    // construction, or is created already closed) must not shadow a
    // working webkitAudioContext fallback forever.
    let ctors;
    try { ctors = [window.AudioContext, window.webkitAudioContext]; }
    catch (_) { return null; }
    for (const C of ctors) {
        if (typeof C !== "function") continue;
        let created = null;
        try { created = new C(); } catch (_) { created = null; }
        // Cache only a usable, non-closed context; a broken one is
        // retried (via the next constructor) instead of silencing us.
        if (usableCtx(created) && ctxState(created) !== "closed") {
            _ctx = created;
            return _ctx;
        }
    }
    return null;
}

function vibrateOnce() {
    try {
        // Respect an explicit reduced-motion preference for the haptic
        // buzz; the audible tone is unaffected.
        try {
            if (typeof window !== "undefined" &&
                typeof window.matchMedia === "function" &&
                window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
        } catch (_) {}
        if (navigator.vibrate && document.visibilityState === "visible") {
            navigator.vibrate([40, 60, 40]);
        }
    } catch (_) {}
}

/**
 * Play the signature Harajplus notification sound.
 * @param {object} opts { volume?: number 0-1 (default 0.18), variant?: "ding"|"alert" }
 */
export function playNotificationSound(opts = {}) {
    try {
        const ctx = getCtx();
        if (!ctx) { vibrateOnce(); return; }
        const state = ctxState(ctx);
        if (state === "suspended" || state === "interrupted") {
            try {
                const resumed = ctx.resume();
                if (resumed && typeof resumed.catch === "function") resumed.catch(() => {});
            } catch (_) {}
        }
        // Array.isArray throws on a revoked Proxy: malformed options must
        // fall back to defaults, not silence the sound entirely.
        let options = {};
        try {
            if (opts && typeof opts === "object" && !Array.isArray(opts)) options = opts;
        } catch (_) { options = {}; }
        // Read each option in isolation: a throwing getter falls back to
        // the default for that option instead of silencing the sound.
        let rawVolume, variant;
        try { rawVolume = options.volume; } catch (_) { rawVolume = undefined; }
        try { variant = options.variant; } catch (_) { variant = undefined; }
        const vol = typeof rawVolume === "number" && Number.isFinite(rawVolume)
            ? Math.min(0.4, Math.max(0, rawVolume))
            : 0.18;
        // exponentialRampToValueAtTime rejects 0/NaN, so a muted volume
        // skips the tones entirely instead of throwing mid-arpeggio.
        if (vol <= 0) { vibrateOnce(); return; }
        // Normalize the variant so " ALERT " or a zero-width/bidi mark
        // inside the word still selects the alert pattern instead of
        // silently degrading to the ding.
        const kind = typeof variant === "string"
            ? variant.slice(0, 32)
                .replace(/[\u0000-\u001F\u007F\u200B\u200E\u200F\u202A-\u202E\u2060-\u2064\u2066-\u2069\uFEFF]/g, "")
                .trim().toLowerCase()
            : "";
        // Ding: E5, A5, C#6 — pleasing major-triad arpeggio. Alert sits a
        // third higher (A5, C#6, E6) so the two are actually distinct.
        const tones = kind === "alert" ? [880, 1108.73, 1318.51] : [659.25, 880, 1108.73];
        // A missing/throwing destination would make every tone fail at
        // connect() after creating its nodes; bail to vibration only.
        let destination;
        try { destination = ctx.destination; } catch (_) { destination = null; }
        if (!destination || (typeof destination !== "object" && typeof destination !== "function")) {
            vibrateOnce();
            return;
        }
        let now;
        try { now = ctx.currentTime; } catch (_) { now = NaN; }
        const base = typeof now === "number" && Number.isFinite(now) && now >= 0 ? now : 0;
        tones.forEach((freq, i) => {
            // Per-tone isolation: one failing node never kills the rest.
            try {
                const t0 = base + i * 0.10;
                const o = ctx.createOscillator();
                const g = ctx.createGain();
                o.type = "sine";
                o.frequency.setValueAtTime(freq, t0);
                g.gain.setValueAtTime(0.0001, t0);
                // Quick attack, smooth decay.
                g.gain.exponentialRampToValueAtTime(vol, t0 + 0.018);
                g.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.32);
                o.connect(g);
                g.connect(destination);
                // Release nodes after playback instead of retaining them.
                try {
                    o.onended = () => {
                        try { o.disconnect(); } catch (_) {}
                        try { g.disconnect(); } catch (_) {}
                    };
                } catch (_) {}
                o.start(t0);
                o.stop(t0 + 0.35);
            } catch (_) { /* skip this tone */ }
        });
    } catch (_) {}
    vibrateOnce();
}
