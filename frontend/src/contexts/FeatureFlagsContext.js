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

const FeatureFlagsContext = createContext({ flags: DEFAULT_FEATURE_FLAGS, ready: false });

// Only real booleans may override a default: a malformed payload value such
// as "false", 0 or null must never flip a flag (above all the KYC gate,
// which stays off until legal sign-off), and prototype keys are not flags.
function sanitizeFeatureFlags(payloadFlags) {
    const flags = { ...DEFAULT_FEATURE_FLAGS };
    if (!payloadFlags || typeof payloadFlags !== "object" || Array.isArray(payloadFlags)) {
        return flags;
    }
    for (const [name, value] of Object.entries(payloadFlags)) {
        if (name === "prototype" || name in Object.prototype) continue;
        if (typeof value === "boolean") flags[name] = value;
    }
    return flags;
}

export function FeatureFlagsProvider({ children }) {
    const [flags, setFlags] = useState(DEFAULT_FEATURE_FLAGS);
    const [ready, setReady] = useState(false);

    useEffect(() => {
        let active = true;
        getFeatureFlags()
            .then((payload) => {
                if (active) {
                    setFlags(sanitizeFeatureFlags(payload?.flags));
                }
            })
            .catch(() => {})
            .finally(() => { if (active) setReady(true); });
        return () => { active = false; };
    }, []);

    const value = useMemo(() => ({ flags, ready }), [flags, ready]);
    return <FeatureFlagsContext.Provider value={value}>{children}</FeatureFlagsContext.Provider>;
}

export function useFeatureFlag(name) {
    const { flags } = useContext(FeatureFlagsContext);
    // Fail closed: only an own boolean true enables a flag, so unknown,
    // mistyped or prototype names ("toString", "constructor") stay off.
    return typeof name === "string"
        && Object.prototype.hasOwnProperty.call(flags, name)
        && flags[name] === true;
}

export function useFeatureFlags() {
    return useContext(FeatureFlagsContext);
}
