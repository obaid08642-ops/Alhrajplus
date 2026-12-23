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
// flip a flag -- above all the legal-gated KYC flag. Only the known
// default keys are read at all: enumerating a hostile payload let a
// throwing getter crash the caller, let a huge key set be scanned in
// full, and let unknown/huge keys pollute the flags object consumers
// trust. A throwing getter on a known key skips just that flag.
export function sanitizeFeatureFlags(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const clean = {};
  for (const key of Object.keys(DEFAULT_FEATURE_FLAGS)) {
    let value;
    try {
      value = raw[key];
    } catch (_) {
      continue;
    }
    if (typeof value === "boolean") clean[key] = value;
  }
  return clean;
}

export function useFeatureFlags() {
  const [flags, setFlags] = useState(DEFAULT_FEATURE_FLAGS);

  useEffect(() => {
    let active = true;
    // getFeatureFlags() throwing synchronously (or returning a
    // non-promise) used to crash the effect -- and the screen --
    // instead of degrading to defaults like a rejected fetch does.
    Promise.resolve()
      .then(() => getFeatureFlags())
      .then((payload) => {
        let rawFlags;
        try {
          rawFlags = payload?.flags;
        } catch (_) {
          return;
        }
        if (active && rawFlags && typeof rawFlags === "object") {
          setFlags({ ...DEFAULT_FEATURE_FLAGS, ...sanitizeFeatureFlags(rawFlags) });
        }
      })
      .catch(() => {});
    return () => { active = false; };
  }, []);

  return flags;
}
