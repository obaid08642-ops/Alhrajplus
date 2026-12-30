// S26 crash reporting seam — honest by construction.
//
// No crash SDK is bundled and no DSN is committed: inventing either
// would swallow reports into a void while claiming coverage. When
// the owner creates the crash-reporting project, sets
// EXPO_PUBLIC_SENTRY_DSN at build time, and adds the SDK, it
// registers a capture function on global.__SHAARY_CRASH_CAPTURE__
// (or via registerCrashCapture) and every captureException call site
// starts reporting with no further code change. Until then captures
// are counted locally and reported as { reported: false }.
import Constants from "expo-constants";

let captureFn = null;
let droppedCount = 0;

export function crashReportingState() {
  let dsn = "";
  try { dsn = Constants.expoConfig?.extra?.crashReportingDsn || ""; }
  catch (_) { dsn = ""; }
  const hasCapture = typeof captureFn === "function"
    || (typeof global !== "undefined"
      && typeof global.__SHAARY_CRASH_CAPTURE__ === "function");
  return {
    configured: Boolean(dsn) && hasCapture,
    dsnPresent: Boolean(dsn),
    capturePresent: hasCapture,
    dropped: droppedCount,
  };
}

export function registerCrashCapture(fn) {
  captureFn = typeof fn === "function" ? fn : null;
  return crashReportingState();
}

export function captureException(error, context) {
  const fn = captureFn
    || (typeof global !== "undefined" ? global.__SHAARY_CRASH_CAPTURE__ : null);
  if (typeof fn !== "function") {
    droppedCount += 1;
    return { reported: false, reason: "crash_reporting_not_configured" };
  }
  try {
    // Context is caller-supplied: strip anything that looks like a
    // credential before it can leave the device.
    const safeContext = {};
    if (context && typeof context === "object") {
      for (const [key, value] of Object.entries(context).slice(0, 20)) {
        if (/token|secret|password|authorization|cookie/i.test(key)) continue;
        if (typeof value === "string") safeContext[key] = value.slice(0, 256);
        else if (typeof value === "number" || typeof value === "boolean") {
          safeContext[key] = value;
        }
      }
    }
    fn(error, safeContext);
    return { reported: true };
  } catch (_) {
    droppedCount += 1;
    return { reported: false, reason: "capture_failed" };
  }
}
