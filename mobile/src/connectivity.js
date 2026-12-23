// Offline awareness (audit gap: no NetInfo anywhere, so the app
// could not tell "offline" from "server error").
//
// Uses @react-native-community/netinfo when installed (declared in
// package.json; native rebuild required after install). The require
// is guarded so unit tests / web / a stale native binary degrade to
// "unknown" instead of crashing — never to a false "online".
//
// State: { online: true|false|null, type: string|null }
// online=null means unknown (no NetInfo); UI must not claim offline.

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
  if (!state || typeof state !== "object" || Array.isArray(state)) {
    return { online: null, type: null };
  }
  const connected = safeGet(state, "isConnected");
  const reachable = safeGet(state, "isInternetReachable");
  let online = null;
  if (connected === false || reachable === false) online = false;
  else if (connected === true && reachable !== false) online = true;
  const rawType = safeGet(state, "type");
  const type = typeof rawType === "string" && rawType.length > 0 &&
    rawType.length <= MAX_TYPE_CHARS && !/[\s\u0000-\u001f\u007f]/.test(rawType)
    ? rawType : null;
  return { online, type };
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
  try {
    unsub = netInfo.addEventListener((state) => {
      let normalized;
      try { normalized = normalizeNetState(state); }
      catch (_) { normalized = { online: null, type: null }; }
      try { listener(normalized); } catch (_) {}
    });
  } catch (_) {
    return () => {};
  }
  let done = false;
  return () => {
    if (done) return;
    done = true;
    const fn = unsub;
    unsub = null;
    try { if (typeof fn === "function") fn(); } catch (_) {}
  };
}

export async function fetchConnectivity(netInfo = NetInfo) {
  if (!netInfo || typeof safeGet(netInfo, "fetch") !== "function") {
    return { online: null, type: null };
  }
  try {
    return normalizeNetState(await netInfo.fetch());
  } catch (_) {
    return { online: null, type: null };
  }
}
