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
  // Array.isArray on a revoked proxy throws; a malformed payload must
  // degrade to defaults, never crash the caller.
  let isArray;
  try {
    isArray = Array.isArray(raw);
  } catch (_) {
    return {};
  }
  if (!raw || typeof raw !== "object" || isArray) return {};
  const clean = {};
  for (const key of Object.keys(DEFAULT_FEATURE_FLAGS)) {
    let value;
    try {
      // Own keys only: an inherited boolean (prototype chain) is not a
      // server decision and must not flip a flag -- above all KYC.
      if (!Object.prototype.hasOwnProperty.call(raw, key)) continue;
      value = raw[key];
    } catch (_) {
      continue;
    }
    if (typeof value === "boolean") clean[key] = value;
  }
  return clean;
}

let flagsInFlight = null;

function fetchFeatureFlags() {
  // Every mounted consumer used to fire its own request on the same
  // screen mount. Share one in-flight fetch; once it settles the next
  // mount refetches, so flag changes still arrive.
  if (!flagsInFlight) {
    flagsInFlight = Promise.resolve()
      .then(() => getFeatureFlags())
      .then((payload) => {
        try {
          return payload?.flags;
        } catch (_) {
          return undefined;
        }
      });
    const clear = () => { flagsInFlight = null; };
    flagsInFlight.then(clear, clear);
  }
  return flagsInFlight;
}

export function useFeatureFlags() {
  const [flags, setFlags] = useState(DEFAULT_FEATURE_FLAGS);

  useEffect(() => {
    let active = true;
    // getFeatureFlags() throwing synchronously (or returning a
    // non-promise) used to crash the effect -- and the screen --
    // instead of degrading to defaults like a rejected fetch does.
    fetchFeatureFlags()
      .then((rawFlags) => {
        if (!active || !rawFlags || typeof rawFlags !== "object") return;
        const clean = sanitizeFeatureFlags(rawFlags);
        // No real change: keep the frozen defaults identity instead of
        // re-rendering every consumer with an equal copy.
        const changed = Object.keys(clean).some(
          (key) => clean[key] !== DEFAULT_FEATURE_FLAGS[key]);
        if (changed) {
          // Frozen like the defaults: a consumer mutating the shared
          // flags object must not flip a flag for the whole tree.
          setFlags(Object.freeze({ ...DEFAULT_FEATURE_FLAGS, ...clean }));
        }
      })
      .catch(() => {});
    return () => { active = false; };
  }, []);

  return flags;
}
