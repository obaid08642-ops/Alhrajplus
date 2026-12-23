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

export function normalizeNetState(state) {
  if (!state || typeof state !== "object") {
    return { online: null, type: null };
  }
  const connected = state.isConnected;
  const reachable = state.isInternetReachable;
  let online = null;
  if (connected === false || reachable === false) online = false;
  else if (connected === true && reachable !== false) online = true;
  return {
    online,
    type: typeof state.type === "string" ? state.type : null,
  };
}

export function hasNetInfo() {
  return Boolean(NetInfo && typeof NetInfo.addEventListener === "function");
}

// Subscribe to connectivity changes. Returns an unsubscribe function;
// without NetInfo it is a no-op and the listener is never called
// with a fabricated state.
export function subscribeConnectivity(listener, netInfo = NetInfo) {
  if (typeof listener !== "function") return () => {};
  if (!netInfo || typeof netInfo.addEventListener !== "function") {
    return () => {};
  }
  let unsub = null;
  try {
    unsub = netInfo.addEventListener((state) => {
      try { listener(normalizeNetState(state)); } catch (_) {}
    });
  } catch (_) {
    return () => {};
  }
  return () => { try { if (unsub) unsub(); } catch (_) {} };
}

export async function fetchConnectivity(netInfo = NetInfo) {
  if (!netInfo || typeof netInfo.fetch !== "function") {
    return { online: null, type: null };
  }
  try {
    return normalizeNetState(await netInfo.fetch());
  } catch (_) {
    return { online: null, type: null };
  }
}
