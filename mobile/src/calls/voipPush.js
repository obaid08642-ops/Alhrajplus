// S26 killed-app ringing seam: VoIP PushKit (iOS) / FCM data +
// full-screen intent (Android).
//
// What exists today: CallKit/ConnectionService UI via
// nativeCallSystem, the shaary_calls MAX channel, USE_FULL_SCREEN_INTENT
// + MANAGE_OWN_CALLS permissions, and a backend
// that stores token_kind='voip'|'fcm' separately from Expo tokens and
// refuses to send them down the Expo transport.
//
// UIBackgroundModes deliberately has NO "voip" entry until that
// module exists: declaring the mode without PushKit registration
// invites App Store rejection for an unused background mode. Re-add
// "voip" in app.json in the same change that lands PushKit.
//
// What does NOT exist yet (owner/platform, never faked here): the
// native PushKit/FCM module in the binary and the APNs VoIP / FCM
// server credentials. When the owner adds the native module it
// registers itself on global.__SHAARY_VOIP_PUSH__ with
// { register(onToken, onIncomingCall) }; until then this module
// reports { available: false } honestly and killed-app ringing stays
// on the Expo high-priority call push fallback.
import { Platform } from "react-native";
import api from "../api";
import { showIncomingNativeCall, endNativeCall } from "./nativeCallSystem";

const UNSAFE_CHARS = /[\u0000-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2060\ufeff]/g;
function clean(value, max) {
  return typeof value === "string"
    ? value.replace(UNSAFE_CHARS, "").slice(0, max).trim() : "";
}

// Pure payload validation (unit-tested): a VoIP/FCM wake payload is
// untrusted; only a well-formed call identity may raise CallKit, and
// iOS requires reporting the call immediately or the system kills the
// app's VoIP entitlement.
export function parseIncomingCallWake(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const data = raw.data && typeof raw.data === "object" ? raw.data : raw;
  const type = clean(data.type, 64);
  if (type && type !== "incoming_call") return null;
  const callId = clean(
    typeof data.call_id === "string" ? data.call_id
      : typeof data.callId === "string" ? data.callId : "", 256);
  if (!callId || /\s/.test(callId)) return null;
  return {
    callId,
    callerName: clean(
      typeof data.caller_name === "string" ? data.caller_name : "", 128)
      || "Shaary",
    hasVideo: data.call_kind === "video" || data.hasVideo === true,
    payload: {
      to: clean(typeof data.caller_id === "string" ? data.caller_id : "", 256),
      convo_id: clean(
        typeof data.conversation_id === "string" ? data.conversation_id
          : typeof data.convo_id === "string" ? data.convo_id : "", 256),
      call_id: callId,
      caller_name: clean(
        typeof data.caller_name === "string" ? data.caller_name : "", 128),
      hasVideo: data.call_kind === "video" || data.hasVideo === true,
    },
  };
}

const CALL_CANCEL_TYPES = new Set([
  "call_cancelled", "call_canceled", "call_cancel",
  "incoming_call_cancelled", "incoming_call_canceled",
  "call_ended", "missed_call",
]);
export function parseCallCancelWake(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return "";
  const data = raw.data && typeof raw.data === "object" ? raw.data : raw;
  const type = clean(data.type, 64);
  const state = clean(
    typeof data.state === "string" ? data.state
      : typeof data.status === "string" ? data.status : "", 64);
  const cancelled = CALL_CANCEL_TYPES.has(type)
    || (type === "incoming_call"
      && ["cancelled", "canceled", "ended", "missed", "rejected"]
        .includes(state));
  if (!cancelled) return "";
  const callId = clean(
    typeof data.call_id === "string" ? data.call_id
      : typeof data.callId === "string" ? data.callId : "", 256);
  return callId && !/\s/.test(callId) ? callId : "";
}

export function voipPushAvailability() {
  const native = typeof global !== "undefined"
    ? global.__SHAARY_VOIP_PUSH__ : null;
  if (native && typeof native.register === "function") {
    return { available: true, reason: "native_module" };
  }
  return {
    available: false,
    reason: Platform.OS === "ios"
      ? "pushkit_module_absent" : "fcm_module_absent",
  };
}

let registered = false;
export function registerVoipPush() {
  if (registered) return { available: true, reason: "already" };
  const availability = voipPushAvailability();
  if (!availability.available) return availability;
  try {
    global.__SHAARY_VOIP_PUSH__.register(
      async (token) => {
        // VoIP/FCM tokens are a different transport from Expo tokens;
        // the backend stores them under token_kind and never sends
        // them to exp.host.
        if (typeof token !== "string" || token.length < 8
          || token.length > 2048 || /\s/.test(token)) return;
        try {
          await api.post("/push/register", {
            expo_token: token,
            platform: Platform.OS === "ios" ? "ios" : "android",
            token_kind: Platform.OS === "ios" ? "voip" : "fcm",
          });
        } catch (_) { /* next launch re-registers */ }
      },
      async (rawPayload) => {
        // Remote cancel wake: dismiss ringing native UI instead
        // of leaving a ghost call after the caller hung up.
        const cancel = parseCallCancelWake(rawPayload);
        if (cancel) { endNativeCall(cancel, "remote"); return; }
        const wake = parseIncomingCallWake(rawPayload);
        if (!wake) return;
        await showIncomingNativeCall({
          callId: wake.callId,
          callerName: wake.callerName,
          handle: "Shaary",
          hasVideo: wake.hasVideo,
          payload: wake.payload,
        }).catch(() => {});
      },
    );
    registered = true;
    return { available: true, reason: "registered" };
  } catch (_) {
    return { available: false, reason: "native_register_failed" };
  }
}
