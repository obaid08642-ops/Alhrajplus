// S26 push-permission priming decision (pure, unit-tested).
//
// The OS permission prompt is one-shot on iOS: firing it cold at login
// (the old behaviour) burns it before the user knows why. The app now
// explains the value first (PushPermissionPriming banner) and only
// calls requestPermissionsAsync after an explicit tap. A dismissal is
// respected for REASK_MS, and a hard-denied permission (canAskAgain
// false) is never re-primed in-app — settings is the only path back.
export const PUSH_PRIMING_REASK_MS = 14 * 24 * 60 * 60 * 1000;
export const PUSH_PRIMING_DISMISSED_KEY = "hp_push_priming_dismissed_at";

export function decidePushPriming(input) {
  const o = input && typeof input === "object" ? input : {};
  if (!o.signedIn) return { show: false, reason: "guest" };
  if (o.isDevice === false) return { show: false, reason: "simulator" };
  const status = typeof o.permissionStatus === "string" ? o.permissionStatus : "";
  if (status === "granted") return { show: false, reason: "granted" };
  if (status === "denied" && o.canAskAgain === false) {
    return { show: false, reason: "denied_hard" };
  }
  if (status !== "undetermined" && status !== "denied") {
    return { show: false, reason: "unknown_status" };
  }
  const now = Number.isFinite(o.now) ? o.now : Date.now();
  const dismissedAt = Number.isFinite(o.dismissedAt) ? o.dismissedAt : 0;
  if (dismissedAt > 0 && now - dismissedAt < PUSH_PRIMING_REASK_MS) {
    return { show: false, reason: "dismissed_recently" };
  }
  return { show: true, reason: "prime" };
}

// Hard denial (canAskAgain false): the OS prompt can never fire
// again, so the only honest path is a device-settings link. Shown
// under the same dismissal respect as priming, never as a nag loop.
export function decidePushSettingsPrompt(input) {
  const o = input && typeof input === "object" ? input : {};
  if (!o.signedIn) return { show: false, reason: "guest" };
  if (o.isDevice === false) return { show: false, reason: "simulator" };
  if (o.permissionStatus !== "denied" || o.canAskAgain !== false) {
    return { show: false, reason: "not_hard_denied" };
  }
  const now = Number.isFinite(o.now) ? o.now : Date.now();
  const dismissedAt = Number.isFinite(o.dismissedAt) ? o.dismissedAt : 0;
  if (dismissedAt > 0 && now - dismissedAt < PUSH_PRIMING_REASK_MS) {
    return { show: false, reason: "dismissed_recently" };
  }
  return { show: true, reason: "denied_hard" };
}

// In-session push-token registration retry: a transient network /
// backend failure at login used to wait for the next cold launch,
// leaving the device unregistered for the whole session. Bounded
// backoff inside the session; null = stop (next launch/foreground
// explicit registration is the backstop, never an infinite loop).
export const PUSH_REGISTER_RETRY_DELAYS_MS = [5000, 15000, 45000, 120000];
export function pushRegisterRetryDelayMs(attempt) {
  if (!Number.isSafeInteger(attempt) || attempt < 0
    || attempt >= PUSH_REGISTER_RETRY_DELAYS_MS.length) return null;
  return PUSH_REGISTER_RETRY_DELAYS_MS[attempt];
}
