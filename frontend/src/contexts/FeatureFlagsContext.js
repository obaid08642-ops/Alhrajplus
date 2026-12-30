import { createContext, useContext, useEffect, useMemo, useState } from "react";
import { getFeatureFlags } from "@/lib/api";

export const DEFAULT_FEATURE_FLAGS = Object.freeze({
    image_search: false, // S14: no free provider; no promise button
    voice_search: true,
    pwa_install: true,
    premium_navigation: true,
    // KYC badge: OFF pending owner legal sign-off; check === true.
    kyc_identity_verification: false,
});

const FeatureFlagsContext = createContext(
    Object.freeze({ flags: DEFAULT_FEATURE_FLAGS, ready: false }));

// Only real booleans may override a default: a malformed payload value such
// as "false", 0 or null must never flip a flag (above all the KYC gate,
// which stays off until legal sign-off), and prototype keys are not flags.
const MAX_FLAG_KEYS = 256;
const isRecord = (v) => {
    try { return !!v && typeof v === "object" && !Array.isArray(v); }
    catch (_) { return false; }
};
const safeGet = (o, k) => { try { return o?.[k]; } catch (_) { return undefined; } };
// Flag names are identifiers: bounded, no whitespace/control characters,
// never prototype machinery.
const safeFlagName = (v) => (typeof v === "string" && v.length <= 64
    && /^[A-Za-z][A-Za-z0-9_-]*(\.[A-Za-z0-9_-]+)*$/.test(v)
    && v !== "__proto__" && v !== "constructor" && v !== "prototype" ? v : null);

function sanitizeFeatureFlags(payloadFlags) {
    const flags = { ...DEFAULT_FEATURE_FLAGS };
    if (!isRecord(payloadFlags)) return Object.freeze(flags);
    // Known defaults first, getter-isolated, so a flood of junk keys can
    // never starve a real flag (above all the KYC gate) out of the cap.
    for (const name of Object.keys(DEFAULT_FEATURE_FLAGS)) {
        const value = safeGet(payloadFlags, name);
        if (typeof value === "boolean") flags[name] = value;
    }
    let examined = 0;
    try {
        for (const name in payloadFlags) {
            if (examined >= MAX_FLAG_KEYS) break;
            examined += 1;
            if (!Object.prototype.hasOwnProperty.call(payloadFlags, name)) continue;
            if (!safeFlagName(name)) continue;
            const value = safeGet(payloadFlags, name);
            if (typeof value === "boolean") flags[name] = value;
        }
    } catch (_) { /* hostile proxy/enumeration: keep what was validated */ }
    // Frozen: one consumer must not flip a flag for every other consumer.
    return Object.freeze(flags);
}

export function FeatureFlagsProvider({ children }) {
    const [flags, setFlags] = useState(DEFAULT_FEATURE_FLAGS);
    const [ready, setReady] = useState(false);

    useEffect(() => {
        let active = true;
        // A hung flags request must not leave ready=false (and every
        // gated surface waiting) forever; a late answer still applies.
        const readyTimer = setTimeout(() => { if (active) setReady(true); }, 8000);
        // Promise.resolve().then(...) also absorbs a synchronous throw
        // or a non-promise return from getFeatureFlags.
        Promise.resolve()
            .then(() => getFeatureFlags())
            .then((payload) => {
                if (active) {
                    setFlags(sanitizeFeatureFlags(safeGet(payload, "flags")));
                }
            })
            .catch(() => {})
            .finally(() => {
                clearTimeout(readyTimer);
                if (active) setReady(true);
            });
        return () => { active = false; clearTimeout(readyTimer); };
    }, []);

    const value = useMemo(() => Object.freeze({ flags, ready }), [flags, ready]);
    return <FeatureFlagsContext.Provider value={value}>{children}</FeatureFlagsContext.Provider>;
}

const FLAGS_FALLBACK = Object.freeze({ flags: DEFAULT_FEATURE_FLAGS, ready: false });

// A context value is only trusted as-is when every flag in it is an own
// boolean under a safe name (exactly what the provider publishes). Any
// other shape -- a poisoned or hand-rolled provider whose flags carry
// "true"/1 for a gate such as KYC -- is re-sanitized before any consumer
// can read it, so direct flags[...] readers fail closed too, not only
// useFeatureFlag callers.
function isCleanFlags(flags) {
    if (!isRecord(flags)) return false;
    for (const name of Object.keys(DEFAULT_FEATURE_FLAGS)) {
        if (typeof safeGet(flags, name) !== "boolean") return false;
    }
    let examined = 0;
    try {
        for (const name in flags) {
            if (examined > MAX_FLAG_KEYS + 16) return false;
            examined += 1;
            if (!Object.prototype.hasOwnProperty.call(flags, name)) continue;
            if (!safeFlagName(name)
                || typeof safeGet(flags, name) !== "boolean") return false;
        }
    } catch (_) {
        return false;
    }
    return true;
}

export function useFeatureFlags() {
    const ctx = useContext(FeatureFlagsContext);
    if (!isRecord(ctx)) return FLAGS_FALLBACK;
    const flags = safeGet(ctx, "flags");
    const ready = safeGet(ctx, "ready");
    if (isCleanFlags(flags) && typeof ready === "boolean") return ctx;
    return Object.freeze({
        flags: sanitizeFeatureFlags(flags),
        ready: ready === true,
    });
}

export function useFeatureFlag(name) {
    const { flags } = useFeatureFlags();
    // Fail closed: only an own boolean true enables a flag, so unknown,
    // mistyped or prototype names ("toString", "constructor") stay off.
    // A hostile flags object must answer "off", never throw into render.
    if (safeFlagName(name) === null) return false;
    try {
        return Object.prototype.hasOwnProperty.call(flags, name)
            && safeGet(flags, name) === true;
    } catch (_) {
        return false;
    }
}
