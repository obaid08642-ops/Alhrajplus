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
