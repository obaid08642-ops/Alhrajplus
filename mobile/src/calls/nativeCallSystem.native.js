import { Platform } from "react-native";
import RNCallKeep, { AudioSessionCategoryOption, AudioSessionMode, CONSTANTS } from "react-native-callkeep";

const subscribers = new Set();
const knownCalls = new Map();
let initialized = false;
let initializing = null;
let listenersAttached = false;

const MAX_SUBSCRIBERS = 64;
const MAX_KNOWN_CALLS = 32;
const fieldOf = (obj, key) => {
  try { return obj !== null && typeof obj === "object" ? obj[key] : undefined; }
  catch (_) { return undefined; }
};
const isRecord = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
// Labels/names/handles are short display strings; a bool/object/huge
// value must fall back instead of reaching CallKit verbatim.
const textOf = (value, fallback, max = 200) => (
  typeof value === "string" && value.trim().length > 0 && value.length <= max
    ? value : fallback
);
const callIdOf = (value) => textOf(value, "", 256);
const platformOf = () => {
  try { return typeof Platform?.OS === "string" ? Platform.OS : ""; }
  catch (_) { return ""; }
};
const finiteOf = (value) => (typeof value === "number" && Number.isFinite(value)
  ? value : 0);

function callKeepOptions(labels = {}) {
  const source = isRecord(labels) ? labels : {};
  let categoryOptions = 0;
  let mode;
  try {
    categoryOptions = finiteOf(AudioSessionCategoryOption?.allowBluetooth)
      | finiteOf(AudioSessionCategoryOption?.allowBluetoothA2DP)
      | finiteOf(AudioSessionCategoryOption?.defaultToSpeaker);
    mode = AudioSessionMode?.voiceChat;
  } catch (_) { categoryOptions = 0; mode = undefined; }
  return {
  ios: {
    appName: textOf(fieldOf(source, "appName"), "Shaary"),
    supportsVideo: true,
    maximumCallGroups: "1",
    maximumCallsPerCallGroup: "1",
    includesCallsInRecents: true,
    audioSession: {
      categoryOptions,
      mode,
    },
  },
  android: {
    alertTitle: textOf(fieldOf(source, "alertTitle"), "Call account permission"),
    alertDescription: textOf(fieldOf(source, "alertDescription"), "Shaary needs permission to show and manage voice calls."),
    cancelButton: textOf(fieldOf(source, "cancelButton"), "Cancel"),
    okButton: textOf(fieldOf(source, "okButton"), "Continue"),
    additionalPermissions: [],
    foregroundService: {
      channelId: "shaary_calls",
      channelName: textOf(fieldOf(source, "channelName"), "Voice calls"),
      notificationTitle: textOf(fieldOf(source, "notificationTitle"), "A Shaary voice call is active"),
    },
  },
  };
}

function emit(event) {
  // Snapshot: a subscriber unsubscribing/subscribing mid-emit must not
  // skip or double-deliver to the rest.
  for (const callback of [...subscribers].slice(0, MAX_SUBSCRIBERS)) {
    try { callback(Object.freeze({ ...event })); } catch (_) {}
  }
}

function attachListeners() {
  if (listenersAttached) return;
  listenersAttached = true;
  const on = (name, handler) => {
    try { RNCallKeep.addEventListener(name, handler); } catch (_) {}
  };
  // Native payloads can be null/malformed; destructuring them in the
  // handler signature used to throw inside the native callback.
  on("answerCall", (payload) => {
    const callId = callIdOf(fieldOf(payload, "callUUID"));
    // Mark answered BEFORE emitting so end-handlers can tell a
    // rejected ringing call from an answered-then-ended one.
    const known = knownCalls.get(callId);
    if (known) rememberCall(callId, { ...known, answered: true });
    emit({ type: "answer", callId, call: knownCalls.get(callId) });
  });
  on("endCall", (payload) => {
    const callId = callIdOf(fieldOf(payload, "callUUID"));
    emit({ type: "end", callId, call: knownCalls.get(callId) });
  });
  on("didPerformSetMutedCallAction", (payload) => {
    const callId = callIdOf(fieldOf(payload, "callUUID"));
    emit({ type: "mute", callId, muted: fieldOf(payload, "muted") === true, call: knownCalls.get(callId) });
  });
  on("didResetProvider", () => {
    for (const [callId, call] of [...knownCalls.entries()].slice(0, MAX_KNOWN_CALLS)) {
      emit({ type: "reset", callId, call });
    }
    knownCalls.clear();
  });
}

export async function ensureNativeCallSystem(labels = {}) {
  if (initialized) return true;
  if (!initializing) {
    // Promise.resolve().then guards a synchronous throw from setup()
    // (missing native module) the same as a rejection.
    initializing = Promise.resolve()
      .then(() => RNCallKeep.setup(callKeepOptions(labels)))
      .then(() => {
        initialized = true;
        attachListeners();
        if (platformOf() === "android") {
          try { RNCallKeep.setAvailable(true); } catch (_) {}
        }
        return true;
      })
      .catch(() => false)
      .finally(() => { initializing = null; });
  }
  return initializing;
}

export function subscribeNativeCallEvents(callback) {
  if (typeof callback !== "function" || subscribers.size >= MAX_SUBSCRIBERS) {
    return () => {};
  }
  subscribers.add(callback);
  return () => { try { subscribers.delete(callback); } catch (_) {} };
}

function rememberCall(callId, call) {
  if (!knownCalls.has(callId) && knownCalls.size >= MAX_KNOWN_CALLS) {
    const oldest = knownCalls.keys().next().value;
    if (oldest !== undefined) knownCalls.delete(oldest);
  }
  knownCalls.set(callId, Object.freeze(call));
}

export async function showIncomingNativeCall(args) {
  const source = isRecord(args) ? args : {};
  const callId = callIdOf(fieldOf(source, "callId"));
  if (!callId || !(await ensureNativeCallSystem(fieldOf(source, "labels")))) return false;
  // Double-tap / duplicate push for the same call must not re-display.
  if (fieldOf(knownCalls.get(callId), "direction") === "incoming") return true;
  const callerName = textOf(fieldOf(source, "callerName"), "Shaary");
  const handle = textOf(fieldOf(source, "handle"), "Shaary");
  const rawPayload = fieldOf(source, "payload");
  const payload = isRecord(rawPayload) ? rawPayload : {};
  const hasVideo = fieldOf(source, "hasVideo") === true;
  rememberCall(callId, { direction: "incoming", callerName, handle, payload, hasVideo });
  try {
    RNCallKeep.displayIncomingCall(callId, handle, callerName, "generic", hasVideo, { payload });
    return true;
  } catch (_) {
    knownCalls.delete(callId);
    return false;
  }
}

export async function showOutgoingNativeCall(args) {
  const source = isRecord(args) ? args : {};
  const callId = callIdOf(fieldOf(source, "callId"));
  if (!callId || !(await ensureNativeCallSystem(fieldOf(source, "labels")))) return false;
  if (fieldOf(knownCalls.get(callId), "direction") === "outgoing") return true;
  const handle = textOf(fieldOf(source, "handle"), "Shaary");
  const calleeName = textOf(fieldOf(source, "calleeName"), handle);
  const hasVideo = fieldOf(source, "hasVideo") === true;
  rememberCall(callId, { direction: "outgoing", callerName: calleeName, handle, hasVideo });
  try {
    RNCallKeep.startCall(callId, handle, calleeName, "generic", hasVideo);
    if (platformOf() === "ios") RNCallKeep.reportConnectingOutgoingCallWithUUID(callId);
    return true;
  } catch (_) {
    knownCalls.delete(callId);
    return false;
  }
}

export function markNativeCallConnected(rawCallId) {
  const callId = callIdOf(rawCallId);
  if (!callId) return;
  const known = knownCalls.get(callId);
  if (known) rememberCall(callId, { ...known, answered: true, connected: true });
  try {
    if (platformOf() === "android") RNCallKeep.setCurrentCallActive(callId);
    else RNCallKeep.reportConnectedOutgoingCallWithUUID(callId);
  } catch (_) {}
}

export function endNativeCall(rawCallId, reason = "remote") {
  const callId = callIdOf(rawCallId);
  if (!callId) return;
  const safeReason = reason === "local" || reason === "failed" ? reason : "remote";
  try {
    if (safeReason === "local") RNCallKeep.endCall(callId);
    else {
      const reasons = fieldOf(CONSTANTS, "END_CALL_REASONS");
      const code = safeReason === "failed"
        ? fieldOf(reasons, "FAILED") : fieldOf(reasons, "REMOTE_ENDED");
      RNCallKeep.reportEndCallWithUUID(callId, code);
    }
  } catch (_) {}
  knownCalls.delete(callId);
}

export function setNativeCallMuted(rawCallId, muted) {
  const callId = callIdOf(rawCallId);
  if (!callId || platformOf() !== "ios") return;
  try { RNCallKeep.setMutedCall(callId, muted === true); } catch (_) {}
}

export function setNativeCallSpeaker(rawCallId, speakerEnabled) {
  const callId = callIdOf(rawCallId);
  if (!callId) return;
  // CallKeep maps this to the platform route on Android and iOS when the
  // native integration exposes it; expo-audio applies the same route request
  // from the call screen as a compatible fallback.
  try { RNCallKeep.toggleAudioRouteSpeaker(callId, speakerEnabled === true); } catch (_) {}
}
