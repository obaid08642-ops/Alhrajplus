import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ActivityIndicator, Modal, Platform, Pressable, StyleSheet, Text, TouchableOpacity, View } from "react-native";
import { MessageCircle, Mic, MicOff, Phone, PhoneOff, ShieldCheck, Volume2 } from "lucide-react-native";
import { mediaDevices, RTCPeerConnection, RTCIceCandidate, RTCSessionDescription } from "react-native-webrtc";
import { setAudioModeAsync } from "expo-audio";
import api from "../api";
import VideoCallPanel from "./VideoCallPanel";
import { useI18n } from "../I18nContext";
import { applyBitrateCap } from "../callQuality";
import {
  endNativeCall,
  markNativeCallConnected,
  setNativeCallMuted,
  setNativeCallSpeaker,
  showOutgoingNativeCall,
} from "../calls/nativeCallSystem";
import { colors } from "../theme";
import { useThemeMode } from "../ThemeContext";
// --- watch-0512 hardening helpers (correct-data behaviour preserved) ---
const recOf = (v) => (v && typeof v === "object" && !Array.isArray(v) ? v : {});
const arrOf = (v) => (Array.isArray(v) ? v : []);
const textOf = (v, cap = 200) => (typeof v === "string" || typeof v === "number"
  ? String(v).replace(/[\u0000-\u001F\u007F]/g, " ").slice(0, cap) : "");
const finiteOf = (v, fb = 0) => { const n = Number(v); return Number.isFinite(n) ? n : fb; };
const clampOf = (v, lo, hi) => Math.min(hi, Math.max(lo, finiteOf(v, lo)));
const countOf = (v) => Math.round(clampOf(v, 0, 1000000000));
const pctOf = (v) => Math.round(clampOf(v, 0, 100));
const moneyOf = (v) => { const n = Number(String(v ?? "").replace(/[^0-9.]/g, ""));
  return Number.isFinite(n) && n >= 0 ? Math.min(n, 1000000000000) : null; };
const idOf = (v) => { const s = textOf(v, 128).trim(); return s && !/[\s/\\?#]/.test(s) ? s : ""; };
const encId = (v) => encodeURIComponent(idOf(v));
const langOf = (v) => (["ar","en","fr","tr","hi","ur","bn","auto"].includes(v) ? v : "ar"); // language whitelist
const dateTextOf = (v) => { // invalid date: no display
  if (!v) return ""; const d = new Date(v);
  return Number.isNaN(d.getTime()) ? "" : d.toLocaleDateString();
};
const dateTimeTextOf = (v) => { // invalid date: no display
  if (!v) return ""; const d = new Date(v);
  return Number.isNaN(d.getTime()) ? "" : d.toLocaleString();
};
const rowsOf = (v, key = "id") => { // non-array/null-row/duplicate/missing-id sanitization
  const seen = new Set(); const out = [];
  for (const row of arrOf(v)) {
    if (!row || typeof row !== "object" || Array.isArray(row)) continue;
    const k = idOf(row[key]);
    if (!k || seen.has(k)) continue; seen.add(k);
    out.push(row); if (out.length >= 500) break;
  }
  return out;
};
const stringsOf = (v, cap = 128) => { // deduped capped string list
  const seen = new Set(); const out = [];
  for (const x of arrOf(v)) { const s = textOf(x, cap).trim();
    if (s && !seen.has(s)) { seen.add(s); out.push(s); } if (out.length >= 100) break; }
  return out;
};
const tOf = (fn) => (typeof fn === "function"
  ? (s) => { try { const r = fn(s); return typeof r === "string" ? r : textOf(s, 500); } catch { return textOf(s, 500); } }
  : (s) => textOf(s, 500));
const fnOf = (fn) => (typeof fn === "function" ? fn : () => {});
const knownLabelOf = (map, key, fallback = "") => // whitelist: unknown never rendered raw
  (Object.prototype.hasOwnProperty.call(recOf(map), key) ? textOf(map[key], 200) : fallback);
const paletteOf = (p) => ({ bg: colors.surface, background: colors.surface, surface: colors.surface,
  surfaceCard: colors.surface, surfaceElevated: colors.surfaceSunken, border: colors.border,
  text: colors.brandBlack, textMuted: colors.textMuted, primary: colors.success, primaryHover: colors.success,
  primaryFg: colors.surface, accent: colors.warning, secondary: colors.brandBlack, danger: colors.danger,
  success: colors.success, ...recOf(p) });
const insetsOf = (v) => { const r = recOf(v); return {
  top: clampOf(r.top, 0, 200), bottom: clampOf(r.bottom, 0, 200),
  left: clampOf(r.left, 0, 200), right: clampOf(r.right, 0, 200) }; };
const safeParse = (v, fallback) => { // corrupt storage: fallback, never throw
  try { const r = JSON.parse(textOf(v, 2000000) || "null"); return r ?? fallback; }
  catch { return fallback; }
};
const detailOf = (e) => textOf(recOf(recOf(recOf(e).response).data).detail, 500); // safe error, no raw e.response
const detailRecOf = (e) => recOf(recOf(recOf(recOf(e).response).data).detail);
const statusOf = (e) => countOf(recOf(recOf(e).response).status);
const urlOf = (v) => { // scheme whitelist: unknown never opened raw
  const u = textOf(v, 2048).trim();
  return /^(https?:\/\/|tel:|mailto:)/i.test(u) ? u : "";
};
const safeOpen = (linking, v) => {
  const u = urlOf(v); if (!u) return Promise.resolve(false);
  try { return Promise.resolve(linking?.openURL?.(u)).then(() => true).catch(() => false); }
  catch { return Promise.resolve(false); }
};
// double-tap guard: same action key inside the window is dropped
const lastTapAt = new Map();
const tapGuard = (key, ms = 600) => {
  const now = Date.now();
  if (now - (lastTapAt.get(key) || 0) < ms) return false;
  lastTapAt.set(key, now); return true;
};
let lastNavAt = 0; let lastNavKey = "";
const goNav = (navigation, route, params) => { // route whitelist + double-tap nav guard
  if (!NAV_ROUTES.includes(route)) return;
  const now = Date.now(); const k = route + JSON.stringify(recOf(params));
  if (k === lastNavKey && now - lastNavAt < 600) return;
  lastNavKey = k; lastNavAt = now;
  try { navigation?.navigate?.(route, params); } catch {}
};

const NAV_ROUTES = [];


const DEFAULT_ICE_SERVERS = [{ urls: "stun:stun.l.google.com:19302" }];

// Mirrors backend chat_upgrade.classify_call_quality thresholds.
function classifyCallQuality(lossPct, jitterMs, rttMs) {
  const num = v => (typeof v === "number" && Number.isFinite(v) ? v : null);
  const [loss, jitter, rtt] = [num(lossPct), num(jitterMs), num(rttMs)];
  if ((loss !== null && loss >= 8) || (jitter !== null && jitter >= 80) || (rtt !== null && rtt >= 600)) return "poor";
  if ((loss !== null && loss >= 3) || (jitter !== null && jitter >= 40) || (rtt !== null && rtt >= 300)) return "fair";
  return "good";
}


function signalPayload(type, to, convoId, callId, data = {}) {
  return { type, to, convo_id: convoId, call_id: callId, data };
}

/**
 * Native WebRTC audio-call proof of concept.
 *
 * It deliberately reuses the established authenticated chat-signaling contract
 * (`call_invite`, SDP offer/answer, ICE and hangup). Media stays peer-to-peer
 * with TURN fallback; the FastAPI service never sees the audio stream.
 */
export default function NativeVoiceCall({
  visible,
  video = false,
  role = "caller",
  to,
  convoId,
  callId,
  name,
  signalingEvents = [],
  onSignal,
  onClose,
  incomingAccepted = false,
  socketConnected = false,
  onAcceptIncoming,
  onRejectIncoming,
  systemMute = null,
}) { const { palette } = useThemeMode(); const styles = makeStyles_styles(palette);
  const t = tOf(recOf(useI18n()).t);
  visible = visible === true; video = video === true;
  role = role === "receiver" ? "receiver" : "caller"; // role whitelist
  to = idOf(to); convoId = idOf(convoId); callId = idOf(callId);
  name = textOf(name, 120); incomingAccepted = incomingAccepted === true;
  signalingEvents = arrOf(signalingEvents)
    .filter((e) => e && typeof e === "object" && !Array.isArray(e)).slice(0, 200);
  onSignal = fnOf(onSignal); onClose = fnOf(onClose);
  onAcceptIncoming = fnOf(onAcceptIncoming);
  onRejectIncoming = fnOf(onRejectIncoming);
  // System call-UI mute (CallKit / ConnectionService) forwarded by
  // ChatScreen: { call_id, muted, nonce }. Anything else is ignored.
  systemMute = systemMute && typeof systemMute === "object" && !Array.isArray(systemMute)
    ? { call_id: idOf(systemMute.call_id), muted: systemMute.muted === true,
        nonce: Number.isFinite(systemMute.nonce) ? systemMute.nonce : 0 }
    : null;
  const acceptOnce = () => { if (tapGuard("voice-accept")) onAcceptIncoming(); };
  const rejectOnce = () => { if (tapGuard("voice-reject")) onRejectIncoming(); };
  const peerRef = useRef(null);
  const streamRef = useRef(null);
  const pendingIceRef = useRef([]);
  const startedCallIdRef = useRef(null);
  const endedRef = useRef(false);
  const processedSignalsRef = useRef(new Set());
  const [peerReady, setPeerReady] = useState(false);
  const [state, setState] = useState("idle");
  const callStateRef = useRef("idle");
  callStateRef.current = state;
  const socketConnectedRef = useRef(false);
  socketConnectedRef.current = socketConnected === true;
  const [muted, setMuted] = useState(false);
  const mutedRef = useRef(false);
  const [speakerEnabled, setSpeakerEnabled] = useState(true);
  const [elapsedSeconds, setElapsedSeconds] = useState(0);
  const [relayConfigured, setRelayConfigured] = useState(null);
  const [quality, setQuality] = useState(null); // unknown until measured
  const [cameraOn, setCameraOn] = useState(true);
  const [peerMuted, setPeerMuted] = useState(false);
  const [peerCameraOn, setPeerCameraOn] = useState(true);
  const [facing, setFacing] = useState("user");
  const [localStreamUrl, setLocalStreamUrl] = useState(null);
  const [remoteStreamUrl, setRemoteStreamUrl] = useState(null);
  const [iceResponse, setIceResponse] = useState(null);
  const [minimized, setMinimized] = useState(false);
  const iceRestartsRef = useRef(0);
  // S12 direct-first: TURN fetched/applied only after direct fails.
  const relayActiveRef = useRef(false);
  const disconnectTimerRef = useRef(null);
  const escalateRef = useRef(null);
  const isIncomingPending = role === "receiver" && !incomingAccepted;
  const nativeCallLabels = useMemo(() => ({
    appName: "Shaary",
    alertTitle: t("إذن حساب الاتصال"),
    alertDescription: t("يحتاج شاري إذنًا لإظهار وإدارة المكالمات الصوتية الواردة."),
    cancelButton: t("إلغاء"),
    okButton: t("متابعة"),
    channelName: t("المكالمات الصوتية"),
    notificationTitle: t("مكالمة صوتية جارية في شاري"),
  }), [t]);

  const emit = useCallback((type, data = {}) => {
    if (!to || !convoId || !callId) return;
    if (!["call_invite", "call_offer", "call_answer", "call_ice",
      "call_hangup", "call_reject", "call_accept", "call_mute",
      "call_video_toggle",
      "call_renegotiate"].includes(type)) return; // signal whitelist
    onSignal(signalPayload(type, to, convoId, callId, recOf(data)));
  }, [callId, convoId, onSignal, to]);

  const stopMedia = useCallback(() => {
    try { streamRef.current?.getTracks?.().forEach(track => track.stop()); } catch (_) {}
    streamRef.current = null;
    try { peerRef.current?.close?.(); } catch (_) {}
    peerRef.current = null;
    pendingIceRef.current = [];
    setPeerReady(false);
    setLocalStreamUrl(null);
    setRemoteStreamUrl(null);
  }, []);

  const resetAudioMode = useCallback(() => {
    setAudioModeAsync({
      allowsRecording: false,
      playsInSilentMode: true,
      ...(Platform.OS === "android" ? { shouldRouteThroughEarpiece: false } : {}),
    }).catch(() => {});
  }, []);

  const closeLocal = useCallback((notify = true) => {
    if (endedRef.current) return;
    endedRef.current = true;
    if (notify) emit("call_hangup");
    endNativeCall(callId, notify ? "local" : "remote");
    stopMedia();
    resetAudioMode();
    setState("ended");
    onClose({ signalAlreadySent: notify === true });
  }, [callId, emit, onClose, resetAudioMode, stopMedia]);

  const flushPendingIce = useCallback(async () => {
    const peer = peerRef.current;
    if (!peer?.remoteDescription) return;
    while (pendingIceRef.current.length) {
      const candidate = pendingIceRef.current.shift();
      try { await peer.addIceCandidate(new RTCIceCandidate(candidate)); } catch (_) {}
    }
  }, []);

  const applyRelayConfig = useCallback(async (peer) => {
    if (relayActiveRef.current || !peer) return false;
    try {
      const { data } = await api.get("/voice/ice-servers",
        { params: { mode: "relay" } });
      const servers = arrOf(recOf(data).ice_servers)
        .filter((r) => r && typeof r === "object" && !Array.isArray(r))
        .map((r) => ({ ...r, urls: stringsOf(
          Array.isArray(r.urls) ? r.urls : [r.urls], 512)
          .filter((u) => /^(stun|turn|turns):/i.test(u)) }))
        .filter((r) => r.urls.length).slice(0, 10);
      const hasTurn = servers.some((srv) => srv.urls
        .some((u) => /^turns?:/i.test(u)));
      if (hasTurn && typeof peer.setConfiguration === "function") {
        peer.setConfiguration({ iceServers: servers });
        relayActiveRef.current = true;
        setRelayConfigured(true);
        setIceResponse(recOf(data));
        return true;
      }
    } catch (_) {}
    return false;
  }, []);

  const acceptOffer = useCallback(async (offer, renegotiate = false) => {
    const peer = peerRef.current;
    offer = recOf(offer);
    // Initial offer: receiver only. Renegotiate (ICE restart / media
    // change) may come from either side once a peer exists.
    if (!peer || typeof offer.sdp !== "string" || !offer.sdp
        || (role !== "receiver" && !renegotiate)) return;
    // ICE-restart renegotiation arrives with a remoteDescription already
    // set; only a stable-state duplicate offer is ignored.
    if (peer.remoteDescription && peer.signalingState === "stable"
        && peer.remoteDescription.sdp === offer.sdp) return;
    try {
      // Restart offer (remoteDescription already set) means direct
      // failed on the caller side: apply TURN before answering so
      // our candidates can relay too.
      if (peer.remoteDescription) await applyRelayConfig(peer);
      await peer.setRemoteDescription(new RTCSessionDescription(offer));
      await flushPendingIce();
      const answer = await peer.createAnswer();
      await peer.setLocalDescription(answer);
      emit("call_answer", peer.localDescription);
      setState("connecting");
    } catch (_) {
      setState("failed");
    }
  }, [applyRelayConfig, emit, flushPendingIce, role]);

  const consumeSignal = useCallback(async (event) => {
    event = recOf(event);
    if (!event.call_id || event.call_id !== callId) return false;
    if (!["call_offer", "call_answer", "call_ice", "call_reject",
      "call_hangup", "call_invite", "call_mute", "call_video_toggle",
      "call_renegotiate"].includes(event.type)) return true; // unknown signal dropped
    if (event.type === "call_mute") {
      setPeerMuted(recOf(event.data).muted === true);
      return true;
    }
    if (event.type === "call_video_toggle") {
      setPeerCameraOn(recOf(event.data).camera_on !== false);
      return true;
    }
    const peer = peerRef.current;
    if (!peer) return false;
    if (event.type === "call_offer" || event.type === "call_renegotiate") {
      if (recOf(event.data).reason === "ice_restart_request") {
        if (role === "caller") escalateRef.current?.();
        return true;
      }
      await acceptOffer(event.data, event.type === "call_renegotiate");
      return true;
    }
    if (event.type === "call_answer" && role === "caller"
        && (!peer.remoteDescription || peer.signalingState === "have-local-offer")) {
      try {
        if (typeof recOf(event.data).sdp !== "string") return true;
        await peer.setRemoteDescription(new RTCSessionDescription(recOf(event.data)));
        await flushPendingIce();
        setState("connecting");
      } catch (_) { setState("failed"); }
      return true;
    }
    if (event.type === "call_ice" && event.data) {
      if (!peer.remoteDescription) { if (pendingIceRef.current.length < 100) pendingIceRef.current.push(recOf(event.data)); } // ICE queue cap
      else {
        try { await peer.addIceCandidate(new RTCIceCandidate(recOf(event.data))); } catch (_) {}
      }
      return true;
    }
    if (event.type === "call_reject") {
      closeLocal(false);
      return true;
    }
    if (event.type === "call_hangup") {
      closeLocal(false);
      return true;
    }
    // An invitation is a session announcement; the SDP offer follows on the
    // same authenticated channel and is handled by the next queued signal.
    return true;
  }, [acceptOffer, callId, closeLocal, flushPendingIce, role]);

  useEffect(() => {
    if (!visible || !peerReady) return undefined;
    let cancelled = false;
    (async () => {
      for (const [index, event] of signalingEvents.entries()) {
        if (cancelled || !event || event.call_id !== callId) continue;
        // Index in the key: mute/camera toggles repeat identical
        // payloads (true -> false -> true) and must each apply.
        const key = textOf(event._nativeSignalId, 128) || textOf(`${event.type}:${event.call_id}:${index}:${JSON.stringify(recOf(event.data))}`, 2000);
        if (processedSignalsRef.current.has(key)) continue;
        const consumed = await consumeSignal(event);
        if (consumed) processedSignalsRef.current.add(key);
      }
    })();
    return () => { cancelled = true; };
  }, [callId, consumeSignal, peerReady, signalingEvents, visible]);

  // REST signal poll: while the socket is up it delivers
  // offer/answer/ICE/reject/hangup, so pre-accept polling is pure
  // amplification; after accept a 5s safety poll catches a missed
  // hangup/state. Socket down (or unknown): 1s poll, so a
  // push-opened call still learns everything from the call row.
  useEffect(() => {
    if (!visible || !callId) return undefined;
    let afterSeq = 0;
    let polling = false;
    let lastPollAt = 0;
    const timer = setInterval(async () => {
      if (polling) return;
      const wsUp = socketConnectedRef.current === true;
      const accepted = ["connecting", "connected", "reconnecting"]
        .includes(callStateRef.current);
      if (wsUp && !accepted) return;
      if (wsUp && Date.now() - lastPollAt < 5000) return;
      lastPollAt = Date.now();
      polling = true;
      try {
        const { data } = await api.get(
          `/voice/calls/${encId(callId)}/signals`,
          { params: { after_seq: afterSeq }, retry: false });
        for (const sig of arrOf(recOf(data).signals)) {
          if (Number.isSafeInteger(sig?.seq)) {
            afterSeq = Math.max(afterSeq, sig.seq);
          }
          const mapped = { offer: "call_offer", answer: "call_answer",
            ice: "call_ice", hangup: "call_hangup", mute: "call_mute",
            video_toggle: "call_video_toggle",
            renegotiate: "call_renegotiate" }[sig?.type];
          if (mapped && sig.from_user_id && sig.from_user_id !== to) {
            // Own signals echo back in the persisted log; skip by
            // checking the peer id is the sender.
            continue;
          }
          if (mapped) {
            await consumeSignal({ type: mapped, call_id: callId,
              from: sig.from_user_id,
              data: recOf(sig.payload).data || recOf(sig.payload) });
          }
        }
        // State rides the signals response: one request per 1s
        // tick instead of two; separate GET only for old servers.
        let state = recOf(data).call?.state;
        if (typeof state !== "string") {
          const { data: stateData } = await api.get(
            `/voice/calls/${encId(callId)}`, { retry: false });
          state = recOf(stateData).call?.state;
        }
        if (state === "accepted" && role === "caller") {
          setState((prev) => (prev === "ringing" ? "connecting" : prev));
        } else if (state === "rejected"
            || ["cancelled", "ended", "failed", "missed"].includes(state)) {
          // Both roles: unanswered outgoing ends missed at ring
          // timeout instead of ringing forever on the caller.
          closeLocal(false);
        }
      } catch (_) { /* next tick retries */ }
      polling = false;
    }, 1000);
    return () => clearInterval(timer);
  }, [visible, callId, consumeSignal, closeLocal, role, to]);

  useEffect(() => {
    if (!visible || !callId || isIncomingPending || startedCallIdRef.current === callId) return undefined;
    startedCallIdRef.current = callId;
    endedRef.current = false;
    mutedRef.current = false;
    setMuted(false);
    setCameraOn(true);
    setPeerMuted(false);
    setPeerCameraOn(true);
    setSpeakerEnabled(true);
    setElapsedSeconds(0);
    setState("preparing");
    setPeerReady(false);
    relayActiveRef.current = false;
    iceRestartsRef.current = 0;
    processedSignalsRef.current = new Set();

    let active = true;
    (async () => {
      try {
        // Direct first (S12): STUN-only; TURN only after direct ICE
        // fails. An ICE-config fetch failure must not kill the call:
        // fall back to the built-in STUN server (web parity).
        let safeIceServers = DEFAULT_ICE_SERVERS;
        try {
          const { data } = await api.get("/voice/ice-servers",
            { params: { mode: "direct" } });
          const iceServers = arrOf(recOf(data).ice_servers)
            .filter((r) => r && typeof r === "object" && !Array.isArray(r))
            .map((r) => ({ ...r, urls: stringsOf(Array.isArray(r.urls) ? r.urls : [r.urls], 512)
              .filter((u) => /^stun:/i.test(u)) }))
            .filter((r) => r.urls.length).slice(0, 10);
          if (iceServers.length) safeIceServers = iceServers;
          if (!active) return;
          setRelayConfigured(false);
          setIceResponse(recOf(data));
        } catch (_) { /* direct STUN fallback stays */ }
        if (!active) return;
        await setAudioModeAsync({
          allowsRecording: true,
          playsInSilentMode: true,
          ...(Platform.OS === "android" ? { shouldRouteThroughEarpiece: false } : {}),
        });
        const peer = new RTCPeerConnection({ iceServers: safeIceServers });
        peerRef.current = peer;
        // peerReady is set only after local tracks are added below:
        // announcing ready first let a queued offer be answered
        // with no tracks (one-way/silent media).
        peer.ontrack = (event) => {
          const [remote] = arrOf(recOf(event).streams);
          if (remote?.toURL) setRemoteStreamUrl(remote.toURL());
        };
        peer.onicecandidate = ({ candidate }) => {
          if (!candidate) return;
          emit("call_ice", typeof candidate.toJSON === "function" ? candidate.toJSON() : candidate);
        };
        // Direct-failure escalation: apply TURN, then caller
        // re-offers (audio+video); receiver requests restart.
        const escalate = async () => {
          if (!active || peerRef.current !== peer) return;
          if (iceRestartsRef.current >= 3) { setState("failed"); return; }
          iceRestartsRef.current += 1;
          setState("reconnecting");
          try {
            await applyRelayConfig(peer);
            if (!active || peerRef.current !== peer) return;
            if (role === "caller") {
              peer.restartIce?.();
              const offer = await peer.createOffer({
                iceRestart: true, offerToReceiveAudio: true,
                offerToReceiveVideo: Boolean(video) });
              await peer.setLocalDescription(offer);
              emit("call_offer", peer.localDescription);
            } else {
              emit("call_renegotiate", { reason: "ice_restart_request" });
            }
          } catch (_) {
            if (peer.connectionState === "failed") setState("failed");
          }
        };
        escalateRef.current = escalate;
        peer.onconnectionstatechange = () => {
          if (!active || !peerRef.current || peerRef.current !== peer) return;
          if (peer.connectionState === "connected") {
            markNativeCallConnected(callId);
            iceRestartsRef.current = 0;
            if (disconnectTimerRef.current) {
              clearTimeout(disconnectTimerRef.current);
              disconnectTimerRef.current = null;
            }
            setState("connected");
          } else if (peer.connectionState === "failed") {
            escalate();
          } else if (peer.connectionState === "disconnected") {
            // Grace: transient blip must not spend TURN.
            setState("reconnecting");
            if (!disconnectTimerRef.current) {
              disconnectTimerRef.current = setTimeout(() => {
                disconnectTimerRef.current = null;
                if (active && peerRef.current === peer
                    && peer.connectionState !== "connected") escalate();
              }, 5000);
            }
          }
        };
        const stream = await mediaDevices.getUserMedia({ audio: true, video: video ? { facingMode: "user" } : false });
        if (!active) {
          arrOf(stream?.getTracks?.()).forEach(track => { try { track?.stop?.(); } catch (_) {} });
          return;
        }
        streamRef.current = stream;
        // A system-UI mute that landed before media was ready must
        // still silence the track we are about to send.
        arrOf(stream?.getAudioTracks?.()).forEach(track => { track.enabled = !mutedRef.current; });
        if (video && stream.toURL) setLocalStreamUrl(stream.toURL());
        arrOf(stream?.getTracks?.()).slice(0, 8).forEach(track => peer.addTrack(track, stream));
        setPeerReady(true);

        if (role === "caller") {
          showOutgoingNativeCall({ callId, calleeName: name, handle: "Shaary", hasVideo: Boolean(video), labels: nativeCallLabels }).catch(() => {});
          emit("call_invite", { caller_name: name || "Shaary", video: Boolean(video) });
          const offer = await peer.createOffer({ offerToReceiveAudio: true, offerToReceiveVideo: Boolean(video) });
          await peer.setLocalDescription(offer);
          emit("call_offer", peer.localDescription);
          setState("ringing");
        } else {
          setState("connecting");
        }
      } catch (_) {
        if (active) {
          // Media/permission/ICE failure after the server call
          // exists (ringing or accepted): end it server-side so
          // the peer stops ringing and neither side stays busy.
          emit("call_hangup");
          setState("failed");
        }
      }
    })();

    return () => {
      active = false;
      if (!visible) {
        stopMedia();
        resetAudioMode();
      }
    };
  }, [applyRelayConfig, callId, emit, isIncomingPending, name, nativeCallLabels, resetAudioMode, role, stopMedia, visible, video]);

  useEffect(() => {
    if (state !== "connected" && state !== "reconnecting") return undefined;
    const timer = setInterval(() => setElapsedSeconds(seconds => Math.min(countOf(seconds) + 1, 86400)), 1000);
    return () => clearInterval(timer);
  }, [state]);

  // Call-quality meter from getStats (loss/jitter/RTT), 3s cadence.
  useEffect(() => {
    if (state !== "connected" && state !== "reconnecting") return undefined;
    let cancelled = false;
    const sample = async () => {
      const peer = peerRef.current;
      if (!peer?.getStats) return;
      try {
        const stats = await peer.getStats();
        let loss = null; let jitter = null; let rtt = null;
        const rows = typeof stats.forEach === "function" ? [] : (stats || []);
        if (typeof stats.forEach === "function") stats.forEach(r => rows.push(r));
        rows.slice(0, 500).forEach(rawRow => { const r = recOf(rawRow);
          if (r.type === "inbound-rtp" && (r.kind === "audio" || r.mediaType === "audio")) {
            const total = countOf(r.packetsLost) + countOf(r.packetsReceived);
            if (total > 0) loss = pctOf((countOf(r.packetsLost) / total) * 100);
            if (typeof r.jitter === "number") jitter = clampOf(r.jitter * 1000, 0, 100000);
          }
          if (r.type === "candidate-pair" && r.state === "succeeded"
              && typeof r.currentRoundTripTime === "number") rtt = clampOf(r.currentRoundTripTime * 1000, 0, 100000);
        });
        if (!cancelled) {
          const q = classifyCallQuality(loss, jitter, rtt);
          setQuality(q);
          applyBitrateCap(peer, q);
        }
      } catch (_) {}
    };
    sample();
    const timer = setInterval(sample, 3000);
    return () => { cancelled = true; clearInterval(timer); };
  }, [state]);

  // System call-UI mute button: apply to the real audio track, mirror
  // in-app state, and tell the peer — it used to be dropped, so the
  // track stayed live while the system UI showed muted. The ref guard
  // also absorbs the echo of our own setNativeCallMuted (iOS), so the
  // peer never gets a duplicate call_mute for one tap.
  useEffect(() => {
    if (!visible || !callId || !systemMute || systemMute.call_id !== callId) return;
    const nextMuted = systemMute.muted;
    streamRef.current?.getAudioTracks?.().forEach(track => { track.enabled = !nextMuted; });
    if (mutedRef.current === nextMuted) { setMuted(nextMuted); return; }
    mutedRef.current = nextMuted;
    setMuted(nextMuted);
    emit("call_mute", { muted: nextMuted });
  }, [callId, emit, systemMute?.call_id, systemMute?.muted, systemMute?.nonce, visible]);

  useEffect(() => { if (!visible) setMinimized(false); }, [visible]);

  const toggleMute = () => {
    if (!tapGuard("voice-mute", 400)) return; // double-tap guard
    const nextMuted = !muted;
    streamRef.current?.getAudioTracks?.().forEach(track => { track.enabled = !nextMuted; });
    setNativeCallMuted(callId, nextMuted);
    mutedRef.current = nextMuted;
    setMuted(nextMuted);
    emit("call_mute", { muted: nextMuted });
  };

  const toggleCamera = () => {
    if (!tapGuard("voice-camera", 400)) return; // double-tap guard
    const next = !cameraOn;
    streamRef.current?.getVideoTracks?.().forEach(track => { track.enabled = next; });
    setCameraOn(next);
    emit("call_video_toggle", { camera_on: next });
  };

  const switchCamera = () => {
    if (!tapGuard("voice-switch", 400)) return; // double-tap guard
    const track = streamRef.current?.getVideoTracks?.()[0];
    try { track?._switchCamera?.(); setFacing(facing === "user" ? "environment" : "user"); } catch (_) {}
  };

  const toggleSpeaker = () => {
    if (!tapGuard("voice-speaker", 400)) return; // double-tap guard
    const next = !speakerEnabled;
    setSpeakerEnabled(next);
    setNativeCallSpeaker(callId, next);
    setAudioModeAsync({
      allowsRecording: true,
      playsInSilentMode: true,
      shouldRouteThroughEarpiece: !next,
    }).catch(() => {});
  };

  const status = {
    incoming: t("مكالمة واردة"),
    idle: t("جاري تجهيز المكالمة"),
    preparing: t("جاري تجهيز المكالمة"),
    ringing: t("جاري الاتصال"),
    connecting: t("جاري الاتصال"),
    reconnecting: `${t("جارٍ إعادة الاتصال")} · ${String(Math.floor(elapsedSeconds / 60)).padStart(2, "0")}:${String(elapsedSeconds % 60).padStart(2, "0")}`,
    connected: `${t("متصل")} · ${String(Math.floor(elapsedSeconds / 60)).padStart(2, "0")}:${String(elapsedSeconds % 60).padStart(2, "0")}`,
    failed: t("تعذر الاتصال"),
    ended: t("انتهت المكالمة"),
  }[isIncomingPending ? "incoming" : state] || t("جاري تجهيز المكالمة");

  // Minimized bar lives OUTSIDE the Modal: minimizing must reveal
  // the chat behind it (it used to render inside the still-visible
  // Modal, so "minimize" changed nothing on mobile). Mute/end stay
  // reachable here like the web minimized bar.
  const minimizedBar = visible && minimized ? (
    <View style={styles.minimizedBar} testID="call-minimized-bar">
      <Pressable testID="call-minimized-return" onPress={() => setMinimized(false)}
        accessibilityRole="button" accessibilityLabel={t("العودة إلى المكالمة")}
        style={styles.minimizedMain}>
        <Text style={styles.minimizedText} numberOfLines={1}>{name || t(video ? "مكالمة فيديو" : "مكالمة صوتية")} · {status}</Text>
      </Pressable>
      <Pressable onPress={toggleMute} accessibilityRole="button"
        accessibilityLabel={muted ? t("تشغيل الميكروفون") : t("كتم الميكروفون")} style={({ pressed }) => [styles.minimizedBtn, pressed && { opacity: 0.7 }]}>
        {muted ? <MicOff size={20} color={palette.brandBlack} /> : <Mic size={20} color={palette.text} />}
      </Pressable>
      <Pressable onPress={() => closeLocal(true)} accessibilityRole="button"
        accessibilityLabel={t("إنهاء المكالمة")} style={({ pressed }) => [styles.minimizedBtn, styles.minimizedEnd, pressed && { opacity: 0.7 }]}>
        <PhoneOff size={20} color={palette.onMedia} />
      </Pressable>
    </View>
  ) : null;

  if (video) {
    const panelStatus = isIncomingPending ? "incoming"
      : state === "ringing" || state === "preparing" || state === "idle" ? (role === "caller" ? "outgoing" : "connecting")
      : state;
    return <>{minimizedBar}<Modal visible={visible && !minimized} animationType="slide" onRequestClose={() => closeLocal(true)} statusBarTranslucent>
      <View style={styles.page}>
        <VideoCallPanel
          call={{ status: panelStatus, video: true, muted, cameraOn, facing }}
          iceResponse={iceResponse}
          localStreamUrl={localStreamUrl}
          remoteStreamUrl={remoteStreamUrl}
          onAccept={acceptOnce}
          onReject={rejectOnce}
          onHangup={() => closeLocal(true)}
          onToggleMute={toggleMute}
          onToggleCamera={toggleCamera}
          onSwitchCamera={switchCamera}
          peerName={name}
          duration={`${String(Math.floor(elapsedSeconds / 60)).padStart(2, "0")}:${String(elapsedSeconds % 60).padStart(2, "0")}`}
          quality={quality}
          speakerEnabled={speakerEnabled}
          onToggleSpeaker={toggleSpeaker}
          onMinimize={() => setMinimized(true)}
        />
        {(peerMuted || !peerCameraOn) && <View style={styles.peerBadge} testID="peer-call-state">
          {peerMuted && <Text style={styles.peerBadgeText}>{t("كتم الميكروفون")}</Text>}
          {!peerCameraOn && <Text style={styles.peerBadgeText}>{t("إيقاف الكاميرا")}</Text>}
        </View>}
        {relayConfigured === false && <Text style={styles.warning}>{t("قد تمنع بعض الشبكات الاتصال المباشر. يلزم TURN لاتصال موثوق على جميع الشبكات.")}</Text>}
      </View>
    </Modal></>;
  }

  return <>{minimizedBar}<Modal visible={visible && !minimized} animationType="slide" onRequestClose={() => closeLocal(true)} statusBarTranslucent>
    <View style={styles.page}>
      <View style={styles.securePill}><ShieldCheck size={18} color={palette.primaryTint} /><Text style={styles.secureText}>{t("مكالمة صوتية آمنة")}</Text></View>
      <View style={[styles.avatarHalo, (state === "ringing" || isIncomingPending) && styles.ringing]}>
        <View style={styles.avatar}><Text style={styles.avatarText}>{(name || "?").trim().slice(0, 1).toUpperCase()}</Text></View>
      </View>
      <Text style={styles.name} numberOfLines={2}>{name || t("مكالمة صوتية")}</Text>
      <Text style={styles.status} accessibilityLiveRegion="polite">{status}</Text>
      {peerMuted && (state === "connected" || state === "reconnecting") && <View style={styles.badge} testID="peer-muted"><MicOff size={16} color={palette.primaryTintBg} /><Text style={styles.badgeText}>{t("كتم الميكروفون")}</Text></View>}
      {!isIncomingPending && (state === "connected" || state === "reconnecting") && <View style={styles.badge}><View style={[styles.dot, { backgroundColor: quality === "poor" ? palette.danger : quality === "fair" ? palette.warning : palette.success }]} /><Text style={styles.badgeText}>{t("اتصال محمي")} · {quality === "poor" ? t("جودة الاتصال ضعيفة") : quality === "fair" ? t("جودة الاتصال متوسطة") : t("جودة الاتصال جيدة")}</Text></View>}
      {isIncomingPending ? <View style={styles.incomingControls}>
        <TouchableOpacity onPress={acceptOnce} style={[styles.incomingControl, styles.acceptControl]} accessibilityRole="button" accessibilityLabel={t("قبول")}>
          <Phone size={28} color={palette.onMedia} /><Text style={styles.controlText}>{t("قبول")}</Text>
        </TouchableOpacity>
        <TouchableOpacity onPress={rejectOnce} style={[styles.incomingControl, styles.endControl]} accessibilityRole="button" accessibilityLabel={t("رفض")}>
          <PhoneOff size={28} color={palette.onMedia} /><Text style={styles.controlText}>{t("رفض")}</Text>
        </TouchableOpacity>
      </View> : <>
        {relayConfigured === false && <Text style={styles.warning}>{t("قد تمنع بعض الشبكات الاتصال المباشر. يلزم TURN لاتصال موثوق على جميع الشبكات.")}</Text>}
        <View style={styles.controls}>
          <TouchableOpacity onPress={toggleMute} disabled={state === "failed" || state === "ended"} style={[styles.control, muted && styles.controlActive, (state === "failed" || state === "ended") && styles.controlDisabled]} accessibilityRole="button" accessibilityLabel={muted ? t("تشغيل الميكروفون") : t("كتم الميكروفون")}>
            {muted ? <MicOff size={26} color={palette.brandBlack} /> : <Mic size={26} color={palette.onMedia} />}
            <Text style={[styles.controlText, muted && styles.controlTextActive]}>{muted ? t("تشغيل") : t("كتم")}</Text>
          </TouchableOpacity>
          <TouchableOpacity onPress={toggleSpeaker} disabled={state === "failed" || state === "ended"} style={[styles.control, speakerEnabled && styles.controlActive, (state === "failed" || state === "ended") && styles.controlDisabled]} accessibilityRole="button" accessibilityLabel={t("مكبر الصوت")}>
            <Volume2 size={26} color={speakerEnabled ? palette.brandBlack : palette.surface} />
            <Text style={[styles.controlText, speakerEnabled && styles.controlTextActive]}>{t("مكبر الصوت")}</Text>
          </TouchableOpacity>
          <Pressable onPress={() => setMinimized(true)} disabled={state === "failed" || state === "ended"} style={[styles.control, (state === "failed" || state === "ended") && styles.controlDisabled]} accessibilityRole="button" accessibilityLabel={t("العودة إلى المحادثة")}>
            <MessageCircle size={26} color={palette.onMedia} />
            <Text style={styles.controlText}>{t("المحادثة")}</Text>
          </Pressable>
          <TouchableOpacity onPress={() => closeLocal(true)} style={[styles.control, styles.endControl]} accessibilityRole="button" accessibilityLabel={t("إنهاء المكالمة")}>
            <PhoneOff size={26} color={palette.onMedia} /><Text style={styles.controlText}>{t("إنهاء")}</Text>
          </TouchableOpacity>
        </View>
      </>}
      {state === "preparing" && <ActivityIndicator color={palette.primaryTint} style={styles.loader} />}
    </View>
  </Modal></>;
}

const makeStyles_styles = (palette) => StyleSheet.create({
  peerBadge: { position: "absolute", top: 64, alignSelf: "center", zIndex: 30, flexDirection: "row", gap: 10, borderRadius: 99, backgroundColor: palette.mediaOverlay, paddingHorizontal: 14, paddingVertical: 7 },
  peerBadgeText: { color: palette.onMedia, fontSize: 12, fontWeight: "700" },
  minimizedBar: { position: "absolute", left: 16, right: 16, bottom: 110, zIndex: 30, borderRadius: 16, backgroundColor: palette.primaryTintBg, borderWidth: 1, borderColor: palette.onMediaSoft, paddingHorizontal: 10, paddingVertical: 8, flexDirection: "row", alignItems: "center", gap: 8 },
  minimizedMain: { flex: 1, minHeight: 48, justifyContent: "center", paddingHorizontal: 6 },
  minimizedBtn: { width: 48, height: 48, borderRadius: 12, alignItems: "center", justifyContent: "center", backgroundColor: palette.surface },
  minimizedEnd: { backgroundColor: palette.danger },
  minimizedText: { color: palette.text, fontSize: 14, fontWeight: "700" },
  page: { flex: 1, alignItems: "center", justifyContent: "center", paddingHorizontal: 28, backgroundColor: palette.brandBlack },
  securePill: { position: "absolute", top: 68, flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 15, paddingVertical: 9, borderRadius: 99, borderWidth: 1, borderColor: palette.onMediaSoft, backgroundColor: palette.onMediaSoft },
  secureText: { color: palette.onMedia, fontSize: 12, fontWeight: "700" },
  avatarHalo: { width: 150, height: 150, borderRadius: 75, alignItems: "center", justifyContent: "center", backgroundColor: palette.primaryTintBg, borderWidth: 18, borderColor: palette.primaryTintBg, marginBottom: 28 },
  ringing: { transform: [{ scale: 1.04 }] },
  avatar: { width: 110, height: 110, borderRadius: 55, alignItems: "center", justifyContent: "center", backgroundColor: palette.primary },
  avatarText: { color: palette.onPrimary, fontSize: 42, fontWeight: "800" },
  name: { color: palette.onMedia, fontSize: 27, fontWeight: "800", textAlign: "center" },
  status: { color: palette.onMedia, opacity: 0.75, fontSize: 16, marginTop: 10 },
  badge: { flexDirection: "row", alignItems: "center", gap: 7, marginTop: 17, paddingHorizontal: 13, paddingVertical: 8, borderRadius: 99, backgroundColor: palette.onMediaSoft },
  dot: { width: 7, height: 7, borderRadius: 4, backgroundColor: palette.primaryTint },
  badgeText: { color: palette.onMedia, fontSize: 12 },
  warning: { marginTop: 18, maxWidth: 330, color: palette.lime, fontSize: 12, lineHeight: 19, textAlign: "center" },
  controls: { flexDirection: "row", alignItems: "flex-end", justifyContent: "center", gap: 12, marginTop: 58 },
  incomingControls: { flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 28, marginTop: 58 },
  incomingControl: { width: 94, height: 94, borderRadius: 32, alignItems: "center", justifyContent: "center", gap: 6 },
  acceptControl: { backgroundColor: palette.success },
  control: { width: 72, height: 72, borderRadius: 23, alignItems: "center", justifyContent: "center", gap: 5, backgroundColor: palette.onMediaSoft },
  controlActive: { backgroundColor: palette.primaryTint },
  controlDisabled: { opacity: 0.4 },
  endControl: { backgroundColor: palette.notify },
  controlText: { color: palette.onMedia, fontSize: 12, fontWeight: "600" },
  controlTextActive: { color: palette.onBubbleOwn },
  loader: { position: "absolute", bottom: 36 },
});
