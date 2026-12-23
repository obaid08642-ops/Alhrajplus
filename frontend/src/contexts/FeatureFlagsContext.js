import { createContext, useContext, useEffect, useMemo, useState } from "react";
import { getFeatureFlags } from "@/lib/api";

export const DEFAULT_FEATURE_FLAGS = Object.freeze({
    image_search: true,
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
    && /^[A-Za-z][A-Za-z0-9_.-]*$/.test(v)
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

export function useFeatureFlags() {
    const ctx = useContext(FeatureFlagsContext);
    return isRecord(ctx) && isRecord(safeGet(ctx, "flags"))
        && typeof safeGet(ctx, "ready") === "boolean" ? ctx : FLAGS_FALLBACK;
}

export function useFeatureFlag(name) {
    const { flags } = useFeatureFlags();
    // Fail closed: only an own boolean true enables a flag, so unknown,
    // mistyped or prototype names ("toString", "constructor") stay off.
    return safeFlagName(name) !== null
        && Object.prototype.hasOwnProperty.call(flags, name)
        && safeGet(flags, name) === true;
}
