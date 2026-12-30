import { useEffect, useState } from "react";
import { getFeatureFlags } from "./api";

export const DEFAULT_FEATURE_FLAGS = Object.freeze({
  image_search: false, // S14: no free provider; no promise button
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

// A fetch that never settles (dead connection at cold start, hung
// proxy) used to wedge flagsInFlight forever: every later mount
// joined the same dead promise, so server flags -- including a
// legal-gated flag being turned OFF server-side -- could never
// arrive for the life of the process. Bound the wait; on timeout
// the caller degrades to defaults and the next mount refetches.
export const FEATURE_FLAGS_FETCH_TIMEOUT_MS = 8000;

function fetchFeatureFlags() {
  // Every mounted consumer used to fire its own request on the same
  // screen mount. Share one in-flight fetch; once it settles the next
  // mount refetches, so flag changes still arrive.
  if (!flagsInFlight) {
    const request = Promise.resolve()
      .then(() => getFeatureFlags())
      .then((payload) => {
        try {
          return payload?.flags;
        } catch (_) {
          return undefined;
        }
      });
    let timer = null;
    const bounded = Promise.race([
      request,
      new Promise((resolve) => {
        timer = setTimeout(() => resolve(undefined),
          FEATURE_FLAGS_FETCH_TIMEOUT_MS);
        // Node/test runtimes: never keep the process alive for flags.
        if (timer && typeof timer.unref === "function") timer.unref();
      }),
    ]);
    flagsInFlight = bounded;
    const clear = () => {
      if (timer) clearTimeout(timer);
      // Identity check: a late settle of a timed-out request must
      // not clear a newer fetch that replaced it.
      if (flagsInFlight === bounded) flagsInFlight = null;
    };
    bounded.then(clear, clear);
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
