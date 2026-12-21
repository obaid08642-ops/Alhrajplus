import { useEffect, useState } from "react";
import { getFeatureFlags } from "./api";

export const DEFAULT_FEATURE_FLAGS = Object.freeze({
  image_search: true,
  voice_search: true,
  pwa_install: true,
  premium_navigation: true,
  // KYC badge: OFF pending owner legal sign-off; check === true.
  kyc_identity_verification: false,
});

// Only real booleans from the server may override a default. A malformed
// payload (string "false", 1, 0, null, array, prototype keys) must never
// flip a flag -- above all the legal-gated KYC flag.
export function sanitizeFeatureFlags(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const clean = {};
  for (const [key, value] of Object.entries(raw)) {
    if (typeof value !== "boolean") continue;
    if (key === "__proto__" || key === "constructor" || key === "prototype") continue;
    clean[key] = value;
  }
  return clean;
}

export function useFeatureFlags() {
  const [flags, setFlags] = useState(DEFAULT_FEATURE_FLAGS);

  useEffect(() => {
    let active = true;
    getFeatureFlags()
      .then((payload) => {
        if (active && payload?.flags && typeof payload.flags === "object") {
          setFlags({ ...DEFAULT_FEATURE_FLAGS, ...sanitizeFeatureFlags(payload.flags) });
        }
      })
      .catch(() => {});
    return () => { active = false; };
  }, []);

  return flags;
}
