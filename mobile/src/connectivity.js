// Offline awareness (audit gap: no NetInfo anywhere, so the app
// could not tell "offline" from "server error").
//
// Uses @react-native-community/netinfo when installed (declared in
// package.json; native rebuild required after install). The require
// is guarded so unit tests / web / a stale native binary degrade to
// "unknown" instead of crashing — never to a false "online".
//
// State: { online: true|false|null, type: string|null,
//          cellularGeneration: "2g"|"3g"|"4g"|"5g"|null }
// online=null means unknown (no NetInfo); UI must not claim offline.
// cellularGeneration is NetInfo's details.cellularGeneration verbatim
// (whitelisted): a 4g/5g phone must never be classified as 3g/weak.

let NetInfo = null;
try {
  // eslint-disable-next-line global-require
  NetInfo = require("@react-native-community/netinfo").default;
} catch (_) {
  NetInfo = null;
}

// Hardening: a malformed NetInfo payload (throwing getters, a huge
// type string, a proxy) must degrade to "unknown" field by field,
// never crash the caller and never drop a connectivity event.
const MAX_TYPE_CHARS = 64;

function safeGet(obj, key) {
  try { return obj[key]; } catch (_) { return undefined; }
}

export function normalizeNetState(state) {
  // Array.isArray on a revoked proxy throws; a malformed payload
  // must degrade to "unknown", never crash a direct caller.
  let isArray = false;
  try { isArray = Array.isArray(state); } catch (_) { isArray = true; }
  if (!state || typeof state !== "object" || isArray) {
    return { online: null, type: null, cellularGeneration: null };
  }
  const connected = safeGet(state, "isConnected");
  const reachable = safeGet(state, "isInternetReachable");
  let online = null;
  if (connected === false || reachable === false) online = false;
  // Reachable=true already proves a connection even when the
  // isConnected field is missing/null (partial NetInfo payloads
  // used to report "unknown" and suppress the online state).
  else if (reachable === true || connected === true) online = true;
  const rawType = safeGet(state, "type");
  const type = typeof rawType === "string" && rawType.length > 0 &&
    rawType.length <= MAX_TYPE_CHARS
    && !/[\s\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/.test(rawType)
    ? rawType : null;
  // NetInfo: details.cellularGeneration is "2g"|"3g"|"4g"|"5g" on
  // cellular, absent otherwise. Whitelist only; anything else is
  // unknown (null), never a fabricated generation.
  const details = safeGet(state, "details");
  const rawGen = details && typeof details === "object" && !Array.isArray(details)
    ? safeGet(details, "cellularGeneration") : null;
  const cellularGeneration = ["2g", "3g", "4g", "5g"].includes(rawGen)
    ? rawGen : null;
  return { online, type, cellularGeneration };
}

export function hasNetInfo() {
  try {
    return Boolean(NetInfo && typeof NetInfo.addEventListener === "function");
  } catch (_) {
    return false;
  }
}

// Subscribe to connectivity changes. Returns an unsubscribe function;
// without NetInfo it is a no-op and the listener is never called
// with a fabricated state.
export function subscribeConnectivity(listener, netInfo = NetInfo) {
  if (typeof listener !== "function") return () => {};
  if (!netInfo || typeof safeGet(netInfo, "addEventListener") !== "function") {
    return () => {};
  }
  let unsub = null;
  let active = true;
  try {
    unsub = netInfo.addEventListener((state) => {
      if (!active) return;
      let normalized;
      try { normalized = normalizeNetState(state); }
      catch (_) { normalized = { online: null, type: null, cellularGeneration: null }; }
      try { listener(normalized); } catch (_) {}
    });
  } catch (_) {
    active = false;
    return () => {};
  }
  let done = false;
  return () => {
    if (done) return;
    done = true;
    active = false;
    const fn = unsub;
    unsub = null;
    try {
      if (typeof fn === "function") fn();
      else if (fn && typeof safeGet(fn, "remove") === "function") fn.remove();
    } catch (_) {}
  };
}

export async function fetchConnectivity(netInfo = NetInfo, options) {
  if (!netInfo || typeof safeGet(netInfo, "fetch") !== "function") {
    return { online: null, type: null, cellularGeneration: null };
  }
  const rawTimeout = options && typeof options === "object"
    ? safeGet(options, "timeoutMs") : undefined;
  const timeoutMs = typeof rawTimeout === "number"
    && Number.isFinite(rawTimeout) && rawTimeout > 0
    ? Math.min(60000, rawTimeout) : 10000;
  let timer = null;
  try {
    const state = await Promise.race([
      Promise.resolve().then(() => netInfo.fetch()),
      new Promise((resolve) => {
        timer = setTimeout(() => resolve(null), timeoutMs);
      }),
    ]);
    return normalizeNetState(state);
  } catch (_) {
    return { online: null, type: null, cellularGeneration: null };
  } finally {
    if (timer) clearTimeout(timer);
  }
}
