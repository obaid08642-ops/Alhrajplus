import { useCallback, useEffect, useRef, useState } from "react";
import { MessageCircle, Mic, MicOff, Phone, PhoneOff, ShieldCheck, UserRound, Volume2, VolumeX } from "lucide-react";
import { tr } from "@/contexts/I18nContext";
import api from "@/lib/api";
import VideoCallPanel from "@/components/VideoCallPanel";
import { applyBitrateCap } from "@/lib/callQuality";
import { callStartErrorText } from "@/lib/callStartError";
import useFocusTrap from "@/hooks/useFocusTrap";

const DEFAULT_ICE_SERVERS = [{ urls: "stun:stun.l.google.com:19302" }];

// Mirrors backend chat_upgrade.classify_call_quality thresholds.
// No valid metric means unknown (null), never a fake "good" badge;
// negative/out-of-range samples are invalid, not excellent.
export function classifyCallQuality(lossPct, jitterMs, rttMs) {
    const num = (v, max) => (typeof v === "number" && Number.isFinite(v)
        && v >= 0 && v <= max ? v : null);
    const loss = num(lossPct, 100);
    const jitter = num(jitterMs, 10000);
    const rtt = num(rttMs, 60000);
    if (loss === null && jitter === null && rtt === null) return null;
    if ((loss !== null && loss >= 8) || (jitter !== null && jitter >= 80) || (rtt !== null && rtt >= 600)) return "poor";
    if ((loss !== null && loss >= 3) || (jitter !== null && jitter >= 40) || (rtt !== null && rtt >= 300)) return "fair";
    return "good";
}


// Malformed-payload guards: props, socket events, ICE/SDP payloads and
// stats may be null, objects, duplicated, or oversized.
const isRecord = (v) => !!v && typeof v === "object" && !Array.isArray(v);
const safeId = (v) => (typeof v === "string" ? v.trim().slice(0, 128)
    : typeof v === "number" && Number.isFinite(v) ? String(v).slice(0, 128) : "");
function normPerson(raw) {
    if (!isRecord(raw)) return { id: "", name: "" };
    return { id: safeId(raw.id), name: safeText(raw.name) };
}
function normIceServers(raw) {
    const out = [];
    for (const entry of Array.isArray(raw) ? raw : []) {
        if (!isRecord(entry)) continue;
        const urls = (Array.isArray(entry.urls) ? entry.urls : [entry.urls])
            .filter((u) => typeof u === "string" && u.trim())
            .map((u) => u.trim().slice(0, 500)).slice(0, 8);
        if (!urls.length) continue;
        const server = { urls: urls.length === 1 ? urls[0] : urls };
        if (typeof entry.username === "string" && entry.username) {
            server.username = entry.username.slice(0, 512);
        }
        if (typeof entry.credential === "string" && entry.credential) {
            server.credential = entry.credential.slice(0, 512);
        }
        out.push(server);
        if (out.length >= 10) break;
    }
    return out;
}
function normSdp(raw) {
    if (!isRecord(raw)) return null;
    if (!["offer", "answer", "pranswer", "rollback"].includes(raw.type)) return null;
    if (raw.type !== "rollback" && typeof raw.sdp !== "string") return null;
    return { type: raw.type,
        sdp: typeof raw.sdp === "string" ? raw.sdp.slice(0, 65536) : "" };
}
function normCandidate(raw) {
    if (!isRecord(raw) || typeof raw.candidate !== "string"
        || !raw.candidate) return null;
    const out = { candidate: raw.candidate.slice(0, 2048) };
    if (typeof raw.sdpMid === "string") out.sdpMid = raw.sdpMid.slice(0, 64);
    if (Number.isInteger(raw.sdpMLineIndex)
        && raw.sdpMLineIndex >= 0 && raw.sdpMLineIndex <= 1000) {
        out.sdpMLineIndex = raw.sdpMLineIndex;
    }
    if (typeof raw.usernameFragment === "string") {
        out.usernameFragment = raw.usernameFragment.slice(0, 256);
    }
    return out;
}
function sendSignal(socket, payload) {
    if (!isRecord(socket) || typeof socket.send !== "function") return false;
    try { socket.send(payload); return true; } catch (_) { return false; }
}

function makeCallId() {
    return `call_${Date.now()}_${Math.random().toString(36).slice(2, 9)}`;
}

// Server/user payloads are not trusted shapes: a non-string name rendered
// directly crashes React, so names degrade to empty instead.
function safeText(v) {
    return typeof v === "string" ? v.trim().slice(0, 100) : "";
}

function CallControl(props) {
    const label = safeText(props?.label);
    const { onClick, children } = isRecord(props) ? props : {};
    const tone = typeof props?.tone === "string" ? props.tone : "neutral";
    const disabled = props?.disabled === true;
    const tones = {
        neutral: "bg-[var(--media-overlay)] text-[var(--on-media)] hover:bg-[var(--media-overlay)]",
        active: "bg-[var(--on-media-accent)] text-[var(--brand-black)] hover:bg-[var(--on-media-accent)]",
        accept: "bg-[var(--success)] text-[var(--on-success)] hover:bg-[var(--success)]",
        end: "bg-[var(--danger)] text-[var(--on-danger)] hover:bg-[var(--danger)]",
    };
    const handler = typeof onClick === "function" ? onClick : undefined;
    return <button type="button" onClick={handler} disabled={disabled || !handler} className={`h-20 rounded-[22px] ${tones[tone] || tones.neutral} disabled:opacity-40 transition-colors flex flex-col items-center justify-center gap-1.5 shadow-lg`} aria-label={label}>
        {children}
        <span className="text-xs font-semibold">{label}</span>
    </button>;
}

export default function VoiceCallModal(props) {
    const socket = isRecord(props?.socket) ? props.socket : null;
    const convoId = safeId(props?.convoId);
    const other = normPerson(props?.other);
    const user = normPerson(props?.user);
    const start = props?.start === true;
    const video = props?.video === true;
    const onStarted = typeof props?.onStarted === "function"
        ? props.onStarted : null;
    const onActiveChange = typeof props?.onActiveChange === "function"
        ? props.onActiveChange : null;
    const [call, setCall] = useState(null);
    const [status, setStatus] = useState("idle");
    const [muted, setMuted] = useState(false);
    const [error, setError] = useState("");
    const [elapsed, setElapsed] = useState(0);
    const [minimized, setMinimized] = useState(false);
    // Full-screen call surface is modal: Tab must not escape into
    // the chat behind it. Escape deliberately does NOT hang up.
    const trapRef = useFocusTrap(undefined,
        !minimized && (Boolean(call) || status !== "idle"));
    const [speakerEnabled, setSpeakerEnabled] = useState(true);
    const [quality, setQuality] = useState(null);
    const [cameraOn, setCameraOn] = useState(true);
    const [peerMuted, setPeerMuted] = useState(false);
    const [peerCameraOn, setPeerCameraOn] = useState(true);
    const [facing, setFacing] = useState("user");
    const [sharing, setSharing] = useState(false);
    const [blurPreview, setBlurPreview] = useState(false);
    const screenTrackRef = useRef(null);
    const [iceResponse, setIceResponse] = useState(null);
    const localVideoRef = useRef(null);
    const remoteVideoRef = useRef(null);
    const videoMode = video || call?.video === true;
    const roleRef = useRef(null); // "caller" drives ICE restart
    const iceRestartsRef = useRef(0);
    const callRef = useRef(null);
    const startedAtRef = useRef(null);
    const pcRef = useRef(null);
    const streamRef = useRef(null);
    const audioRef = useRef(null);
    const pendingOfferRef = useRef(null);
    const pendingIceRef = useRef([]);
    const iceServersRef = useRef(DEFAULT_ICE_SERVERS);
    // S12 direct-first: TURN credentials are fetched/applied only
    // after direct ICE fails (relayActiveRef), never up front.
    const relayActiveRef = useRef(false);
    const disconnectTimerRef = useRef(null);
    const escalateRef = useRef(null);
    const ringContextRef = useRef(null);
    const ringTimerRef = useRef(null);
    const buildingRef = useRef(null);
    const generationRef = useRef(0);
    const startingRef = useRef(false);
    const startErrorRef = useRef(null);
    const acceptingRef = useRef(false);
    const shareBusyRef = useRef(false);
    const speakerBusyRef = useRef(false);
    const socketRef = useRef(null);
    socketRef.current = socket;
    const statusRef = useRef("idle");
    statusRef.current = status;

    const stopRing = useCallback(() => {
        if (ringTimerRef.current) clearInterval(ringTimerRef.current);
        ringTimerRef.current = null;
        try { ringContextRef.current?.close?.(); } catch (_) {}
        ringContextRef.current = null;
    }, []);

    const startRing = useCallback(() => {
        if (ringTimerRef.current || typeof window === "undefined") return;
        const Ctx = window.AudioContext || window.webkitAudioContext;
        if (!Ctx) return;
        try {
            const context = new Ctx();
            ringContextRef.current = context;
            // Browsers may create AudioContext in a suspended state after a
            // WebSocket event. Resume when policy allows; the in-call visual
            // and notification fallback remain available otherwise.
            try { Promise.resolve(context.resume?.()).catch(() => {}); } catch (_) {}
            const tone = () => {
                if (context.state === "closed") return;
                [0, 0.32].forEach((offset) => {
                    const oscillator = context.createOscillator();
                    const gain = context.createGain();
                    oscillator.frequency.value = 440;
                    gain.gain.setValueAtTime(0.0001, context.currentTime + offset);
                    gain.gain.exponentialRampToValueAtTime(0.07, context.currentTime + offset + 0.02);
                    gain.gain.exponentialRampToValueAtTime(0.0001, context.currentTime + offset + 0.24);
                    oscillator.connect(gain).connect(context.destination);
                    oscillator.start(context.currentTime + offset);
                    oscillator.stop(context.currentTime + offset + 0.27);
                });
            };
            tone();
            ringTimerRef.current = setInterval(tone, 2200);
        } catch (_) { stopRing(); }
    }, [stopRing]);

    const cleanup = useCallback((notify = false) => {
        generationRef.current += 1;
        buildingRef.current = null;
        startingRef.current = false;
        acceptingRef.current = false;
        shareBusyRef.current = false;
        speakerBusyRef.current = false;
        try { screenTrackRef.current?.stop?.(); } catch (_) {}
        screenTrackRef.current = null; setSharing(false); setBlurPreview(false);
        if (notify && call?.call_id && call?.peer_id) {
            sendSignal(socket, { type: "call_hangup", to: call.peer_id, convo_id: call.convo_id, call_id: call.call_id });
        }
        try { pcRef.current?.close(); } catch (_) {}
        pcRef.current = null;
        streamRef.current?.getTracks?.().forEach((track) => track.stop());
        streamRef.current = null;
        pendingOfferRef.current = null;
        pendingIceRef.current = [];
        setCall(null);
        setStatus("idle");
        setCameraOn(true);
        setPeerMuted(false);
        setPeerCameraOn(true);
        setIceResponse(null);
        setMuted(false);
        setError("");
        setElapsed(0);
        setMinimized(false);
        setSpeakerEnabled(true);
        setQuality(null);
        roleRef.current = null;
        iceRestartsRef.current = 0;
        relayActiveRef.current = false;
        iceServersRef.current = DEFAULT_ICE_SERVERS;
        if (disconnectTimerRef.current) {
            clearTimeout(disconnectTimerRef.current);
            disconnectTimerRef.current = null;
        }
        callRef.current = null;
        startedAtRef.current = null;
        stopRing();
        onActiveChange?.(false);
    }, [call, onActiveChange, socket, stopRing]);

    useEffect(() => () => {
        generationRef.current += 1;
        const active = callRef.current;
        if (active?.call_id && active?.peer_id) {
            sendSignal(socketRef.current, { type: "call_hangup",
                to: active.peer_id, convo_id: active.convo_id,
                call_id: active.call_id });
        }
        try { screenTrackRef.current?.stop?.(); } catch (_) {}
        try { pcRef.current?.close(); } catch (_) {}
        try {
            streamRef.current?.getTracks?.().forEach((t) => t.stop());
        } catch (_) {}
        stopRing();
    }, [stopRing]);

    useEffect(() => {
        if (status === "calling" || status === "incoming") startRing(); else stopRing();
        return stopRing;
    }, [startRing, status, stopRing]);

    useEffect(() => {
        if (status !== "connected" && status !== "reconnecting") {
            if (status !== "connecting") { setElapsed(0); startedAtRef.current = null; }
            return undefined;
        }
        if (!startedAtRef.current) startedAtRef.current = Date.now();
        const tick = () => setElapsed(Math.min(359999, Math.max(0, Math.floor((Date.now() - startedAtRef.current) / 1000))));
        tick();
        const timer = setInterval(tick, 1000);
        return () => clearInterval(timer);
    }, [status]);

    // Call-quality meter from getStats (loss/jitter/RTT), 3s cadence.
    useEffect(() => {
        if (status !== "connected" && status !== "reconnecting") return undefined;
        let cancelled = false;
        const sample = async () => {
            const pc = pcRef.current;
            if (!pc?.getStats) return;
            try {
                const stats = await pc.getStats();
                let loss = null; let jitter = null; let rtt = null;
                const count = (v) => (typeof v === "number"
                    && Number.isFinite(v) && v >= 0 ? v : 0);
                if (typeof stats?.forEach === "function") stats.forEach((r) => {
                    if (!isRecord(r)) return;
                    if (r.type === "inbound-rtp" && r.kind === "audio") {
                        const lost = count(r.packetsLost);
                        const total = lost + count(r.packetsReceived);
                        if (total > 0) loss = (lost / total) * 100;
                        if (typeof r.jitter === "number"
                            && Number.isFinite(r.jitter) && r.jitter >= 0) {
                            jitter = r.jitter * 1000;
                        }
                    }
                    if (r.type === "candidate-pair" && r.state === "succeeded"
                        && typeof r.currentRoundTripTime === "number"
                        && Number.isFinite(r.currentRoundTripTime)
                        && r.currentRoundTripTime >= 0) {
                        rtt = r.currentRoundTripTime * 1000;
                    }
                });
                if (!cancelled && (loss !== null || jitter !== null || rtt !== null)) {
                    const q = classifyCallQuality(loss, jitter, rtt);
                    setQuality(q);
                    applyBitrateCap(pc, q);
                }
            } catch (_) {}
        };
        sample();
        const timer = setInterval(sample, 3000);
        return () => { cancelled = true; clearInterval(timer); };
    }, [status]);

    const buildPeer = useCallback(async (callInfo) => {
        if (pcRef.current) return pcRef.current;
        if (buildingRef.current) return buildingRef.current;
        const gen = generationRef.current;
        const task = (async () => {
        const wantVideo = callInfo?.video === true;
        if (typeof navigator === "undefined"
            || typeof navigator.mediaDevices?.getUserMedia !== "function") {
            throw new Error("media-unavailable");
        }
        const stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: wantVideo ? { facingMode: "user" } : false });
        if (gen !== generationRef.current) {
            stream.getTracks().forEach((t) => t.stop());
            throw new Error("call-ended");
        }
        if (wantVideo && localVideoRef.current) localVideoRef.current.srcObject = stream;
        streamRef.current = stream;
        // Direct first (S12): STUN-only config; TURN is requested
        // with mode=relay only if direct ICE fails (see escalate).
        // Fetched per call so credentials/config never go stale
        // across calls in one session.
        try {
            const { data } = await api.get("/voice/ice-servers",
                { params: { mode: "direct" } });
            const servers = normIceServers(
                isRecord(data) ? data.ice_servers : null)
                .filter((srv) => (Array.isArray(srv.urls)
                    ? srv.urls : [srv.urls])
                    .every((u) => u.startsWith("stun:")));
            if (servers.length) iceServersRef.current = servers;
            if (gen === generationRef.current) {
                setIceResponse({ ice_servers: iceServersRef.current,
                    relay_configured: false });
            }
        } catch (_) { /* A direct STUN fallback remains available. */ }
        if (gen !== generationRef.current) {
            stream.getTracks().forEach((t) => t.stop());
            throw new Error("call-ended");
        }
        const pc = new RTCPeerConnection({ iceServers: iceServersRef.current });
        stream.getTracks().forEach((track) => pc.addTrack(track, stream));
        pc.ontrack = (event) => {
            const [remote] = Array.isArray(event?.streams) ? event.streams : [];
            if (audioRef.current && remote) {
                audioRef.current.srcObject = remote;
                audioRef.current.play?.().catch(() => {});
            }
            if (remoteVideoRef.current && remote) {
                remoteVideoRef.current.srcObject = remote;
                remoteVideoRef.current.play?.().catch(() => {});
            }
        };
        pc.onicecandidate = (event) => {
            if (event.candidate) sendSignal(socket, {
                type: "call_ice", to: callInfo.peer_id, convo_id: callInfo.convo_id,
                call_id: callInfo.call_id, data: event.candidate,
            });
        };
        // Direct-failure escalation: fetch TURN (mode=relay, capped
        // server-side at 995GB), apply it, then ICE-restart. The
        // caller re-offers (audio+video); the receiver asks the
        // caller to restart via call_renegotiate and applies relay
        // config before answering the restart offer.
        const escalate = async () => {
            if (gen !== generationRef.current || !callRef.current) return;
            if (iceRestartsRef.current >= 3) {
                setStatus("failed");
                setError(tr("تعذر إكمال المكالمة. تحقق من اتصال الإنترنت وحاول مرة أخرى."));
                return;
            }
            iceRestartsRef.current += 1;
            setStatus("reconnecting");
            try {
                if (!relayActiveRef.current) {
                    const { data } = await api.get("/voice/ice-servers",
                        { params: { mode: "relay" } });
                    const servers = normIceServers(
                        isRecord(data) ? data.ice_servers : null);
                    const hasTurn = servers.some((srv) =>
                        (Array.isArray(srv.urls) ? srv.urls : [srv.urls])
                            .some((u) => u.startsWith("turn")));
                    if (hasTurn && typeof pc.setConfiguration === "function") {
                        pc.setConfiguration({ iceServers: servers });
                        iceServersRef.current = servers;
                        relayActiveRef.current = true;
                        if (gen === generationRef.current) {
                            setIceResponse({ ice_servers: servers,
                                relay_configured: true });
                        }
                    }
                }
                if (gen !== generationRef.current || !callRef.current) return;
                if (roleRef.current === "caller") {
                    pc.restartIce?.();
                    const offer = await pc.createOffer({
                        iceRestart: true, offerToReceiveAudio: true,
                        offerToReceiveVideo: callRef.current.video === true,
                    });
                    await pc.setLocalDescription(offer);
                    if (gen !== generationRef.current) return;
                    sendSignal(socket, { type: "call_offer", to: callRef.current.peer_id, convo_id: callRef.current.convo_id, call_id: callRef.current.call_id, data: offer });
                } else {
                    sendSignal(socket, { type: "call_renegotiate",
                        to: callRef.current.peer_id,
                        convo_id: callRef.current.convo_id,
                        call_id: callRef.current.call_id,
                        data: { reason: "ice_restart_request" } });
                }
            } catch (_) {
                if (pc.connectionState === "failed") {
                    setStatus("failed");
                    setError(tr("تعذر إكمال المكالمة. تحقق من اتصال الإنترنت وحاول مرة أخرى."));
                }
            }
        };
        escalateRef.current = escalate;
        pc.onconnectionstatechange = () => {
            if (gen !== generationRef.current) return;
            if (pc.connectionState === "connected") {
                setStatus("connected"); setError("");
                iceRestartsRef.current = 0;
                if (disconnectTimerRef.current) {
                    clearTimeout(disconnectTimerRef.current);
                    disconnectTimerRef.current = null;
                }
            }
            if (pc.connectionState === "closed") setStatus("ended");
            if (pc.connectionState === "failed") { escalate(); return; }
            if (pc.connectionState === "disconnected") {
                // Grace period: a transient blip must not spend TURN.
                setStatus("reconnecting");
                if (!disconnectTimerRef.current) {
                    disconnectTimerRef.current = setTimeout(() => {
                        disconnectTimerRef.current = null;
                        if (gen === generationRef.current
                            && pc.connectionState !== "connected") {
                            escalate();
                        }
                    }, 5000);
                }
            }
        };
        pcRef.current = pc;
        // Queued candidates are flushed by acceptIncoming/answer
        // handling AFTER setRemoteDescription; flushing here (no
        // remote description yet) silently dropped every early
        // candidate on the callee side.
        if (gen !== generationRef.current) {
            try { pc.close(); } catch (_) {}
            stream.getTracks().forEach((t) => t.stop());
            if (pcRef.current === pc) pcRef.current = null;
            throw new Error("call-ended");
        }
        return pc;
        })();
        buildingRef.current = task;
        try { return await task; } finally {
            if (buildingRef.current === task) buildingRef.current = null;
        }
    }, [socket]);

    const startOutgoing = useCallback(async () => {
        if (startingRef.current || callRef.current) return;
        if (!other.id || !convoId || !user.id) return;
        startingRef.current = true;
        // Create the real backend call first: this is what rings the
        // callee (WS + closed-device push) and mints the call id all
        // signals must reference. A locally invented id never rang.
        let realCallId = "";
        let realConvoId = convoId;
        try {
            const { data } = await api.post("/voice/calls", {
                receiver_id: other.id,
                kind: video ? "video" : "audio",
                client_call_id: makeCallId(),
            });
            realCallId = safeId(data?.call?.id);
            realConvoId = safeId(data?.call?.conversation_id) || convoId;
        } catch (err) {
            // Busy/unavailable get their exact copy below; anything
            // else stays the generic failed-start message.
            startErrorRef.current = callStartErrorText(err);
        }
        if (!realCallId) {
            startingRef.current = false;
            setError(tr(startErrorRef.current || "تعذر بدء المكالمة"));
            startErrorRef.current = null;
            setStatus("failed");
            return;
        }
        const callInfo = { call_id: realCallId, convo_id: realConvoId, peer_id: other.id, peer_name: other.name, video };
        roleRef.current = "caller";
        callRef.current = callInfo;
        setCall(callInfo);
        setStatus("calling");
        setError("");
        setMinimized(false);
        onActiveChange?.(true);
        try {
            const pc = await buildPeer(callInfo);
            if (callRef.current !== callInfo) return;
            sendSignal(socket, { type: "call_invite", to: other.id, convo_id: convoId, call_id: callInfo.call_id, data: { caller_name: user.name, video } });
            const offer = await pc.createOffer({ offerToReceiveAudio: true, offerToReceiveVideo: video });
            await pc.setLocalDescription(offer);
            if (callRef.current !== callInfo) return;
            sendSignal(socket, { type: "call_offer", to: other.id, convo_id: convoId, call_id: callInfo.call_id, data: offer });
        } catch (_) {
            if (callRef.current === callInfo) {
                // Media/permission failure after the server call was
                // created: cancel it so the callee stops ringing.
                sendSignal(socket, { type: "call_hangup", to: other.id,
                    convo_id: callInfo.convo_id,
                    call_id: callInfo.call_id, data: {} });
                setError(tr("تعذر الوصول إلى الميكروفون أو بدء المكالمة"));
                setStatus("failed");
            }
        } finally { startingRef.current = false; }
    }, [buildPeer, convoId, onActiveChange, other.id, other.name,
        socket, user.id, user.name, video]);

    useEffect(() => {
        if (start && !call && status === "idle") {
            startOutgoing();
            onStarted?.();
        }
    }, [call, onStarted, start, startOutgoing, status]);

    useEffect(() => {
        if (!socket || typeof socket.subscribe !== "function"
            || !user.id) return undefined;
        const acceptEvent = (event) => {
            if (!isRecord(event)) return;
            const from = safeId(event.from);
            const eventCallId = safeId(event.call_id);
            const eventConvoId = safeId(event.convo_id);
            if (!from || !eventCallId || from === user.id) return;
            if (convoId && eventConvoId !== convoId) return;
            const activeId = callRef.current?.call_id || "";
            const info = { call_id: eventCallId, convo_id: eventConvoId,
                peer_id: from,
                peer_name: other.name || tr("مكالمة واردة"),
                video: event.type === "call_invite"
                    ? isRecord(event.data) && event.data.video === true
                    : call?.video === true };
            if (event.type === "call_invite") {
                // Never let a second invite hijack/replace an active call.
                if (callRef.current) return;
                roleRef.current = "receiver";
                callRef.current = info;
                setCall(info);
                setStatus("incoming");
                setMinimized(false);
                onActiveChange?.(true);
            } else if (event.type === "call_accept"
                && eventCallId === activeId) {
                // Server accepted (callee answered): stop ringback.
                if (roleRef.current === "caller") setStatus("connecting");
            } else if (event.type === "call_offer"
                || event.type === "call_renegotiate") {
                if (isRecord(event.data)
                    && event.data.reason === "ice_restart_request") {
                    // Receiver's direct path failed: caller escalates
                    // to TURN + ICE restart offer.
                    if (roleRef.current === "caller") {
                        escalateRef.current?.();
                    }
                    return;
                }
                const sdp = normSdp(event.data);
                if (!sdp || sdp.type !== "offer") return;
                if (pcRef.current && activeId === eventCallId) {
                    // ICE-restart renegotiation from the caller.
                    roleRef.current = "receiver";
                    const pc = pcRef.current;
                    (async () => {
                        // Apply relay config before answering a
                        // restart offer so our candidates can relay
                        // too (direct already failed on one side).
                        if (!relayActiveRef.current && pc.remoteDescription) {
                            try {
                                const { data } = await api.get(
                                    "/voice/ice-servers",
                                    { params: { mode: "relay" } });
                                const servers = normIceServers(
                                    isRecord(data) ? data.ice_servers : null);
                                if (servers.some((srv) => (Array.isArray(srv.urls)
                                    ? srv.urls : [srv.urls])
                                    .some((u) => u.startsWith("turn")))
                                    && typeof pc.setConfiguration === "function") {
                                    pc.setConfiguration({ iceServers: servers });
                                    relayActiveRef.current = true;
                                }
                            } catch (_) {}
                        }
                        return pc.setRemoteDescription(sdp);
                    })()
                        .then(() => pc.createAnswer())
                        .then(async (answer) => {
                            await pc.setLocalDescription(answer);
                            if (pcRef.current !== pc) return;
                            sendSignal(socket, { type: "call_answer", to: from, convo_id: eventConvoId, call_id: eventCallId, data: answer });
                        }).catch(() => {});
                } else if (!activeId || activeId === eventCallId) {
                    pendingOfferRef.current = { ...event, data: sdp,
                        from, call_id: eventCallId, convo_id: eventConvoId };
                }
            } else if (event.type === "call_ice") {
                if (activeId && activeId !== eventCallId) return;
                const candidate = normCandidate(event.data);
                if (!candidate) return;
                if (pcRef.current && activeId === eventCallId) {
                    pcRef.current.addIceCandidate(candidate).catch(() => {});
                } else if (pendingIceRef.current.length < 50) {
                    pendingIceRef.current.push(candidate);
                }
            } else if (event.type === "call_answer" && pcRef.current
                && eventCallId === activeId) {
                const sdp = normSdp(event.data);
                if (!sdp || sdp.type !== "answer") return;
                const pc = pcRef.current;
                pc.setRemoteDescription(sdp)
                    .then(async () => {
                        for (const c of pendingIceRef.current.splice(0, 50)) {
                            const norm = normCandidate(c);
                            if (norm) {
                                try { await pc.addIceCandidate(norm); } catch (_) {}
                            }
                        }
                        if (pcRef.current === pc) setStatus("connected");
                    }).catch(() => {});
            } else if (event.type === "call_mute"
                && eventCallId === activeId) {
                setPeerMuted(isRecord(event.data)
                    && event.data.muted === true);
            } else if (event.type === "call_video_toggle"
                && eventCallId === activeId) {
                setPeerCameraOn(!(isRecord(event.data)
                    && event.data.camera_on === false));
            } else if (event.type === "call_reject"
                && eventCallId === activeId) {
                setError(tr("تم رفض المكالمة"));
                setStatus("failed");
                try { pcRef.current?.close(); } catch (_) {}
                streamRef.current?.getTracks?.().forEach((track) => track.stop());
            } else if (event.type === "call_hangup"
                && eventCallId === activeId) {
                cleanup(false);
            }
        };
        // REST signal poll: covers a callee/caller whose socket is
        // down or who opened from a push notification. While the
        // socket is up it is the only path needed pre-accept
        // (invite/offer/answer/reject all arrive on it); after
        // accept a 5s safety poll catches a missed hangup/state.
        // Socket down (or unknown): 1s poll as before.
        // acceptEvent dedupes by call state.
        let afterSeq = 0;
        let polling = false;
        let lastPollAt = 0;
        const pollTimer = setInterval(async () => {
            const activeId = callRef.current?.call_id || "";
            if (!activeId || polling) return;
            const wsUp = socketRef.current?.connected === true;
            const accepted = ["connecting", "connected", "reconnecting"]
                .includes(statusRef.current);
            if (wsUp && !accepted) return;
            if (wsUp && Date.now() - lastPollAt < 5000) return;
            lastPollAt = Date.now();
            polling = true;
            try {
                const { data } = await api.get(
                    `/voice/calls/${activeId}/signals`,
                    { params: { after_seq: afterSeq }, retry: false });
                for (const sig of Array.isArray(data?.signals) ? data.signals : []) {
                    if (Number.isSafeInteger(sig?.seq)) {
                        afterSeq = Math.max(afterSeq, sig.seq);
                    }
                    const typeMap = { offer: "call_offer", answer: "call_answer",
                        ice: "call_ice", hangup: "call_hangup",
                        mute: "call_mute",
                        video_toggle: "call_video_toggle",
                        renegotiate: "call_renegotiate" };
                    if (typeMap[sig?.type] && sig.from_user_id !== user.id) {
                        acceptEvent({ type: typeMap[sig.type],
                            from: sig.from_user_id, call_id: activeId,
                            convo_id: convoId,
                            data: sig.payload?.data ?? sig.payload ?? {} });
                    }
                }
                // State rides the signals response (the server
                // already loaded the call row): one request per
                // 1s tick instead of two. The separate GET remains
                // only as a fallback for an older server.
                let state = data?.call?.state;
                if (typeof state !== "string") {
                    const { data: stateData } = await api.get(
                        `/voice/calls/${activeId}`, { retry: false });
                    state = stateData?.call?.state;
                }
                if (state === "rejected") {
                    acceptEvent({ type: "call_reject", from: other.id,
                        call_id: activeId, convo_id: convoId, data: {} });
                } else if (state === "accepted"
                    && roleRef.current === "caller") {
                    setStatus((prev) => (prev === "calling"
                        ? "connecting" : prev));
                } else if (["cancelled", "ended", "failed", "missed"].includes(state)) {
                    // Both roles: an unanswered outgoing call ends as
                    // missed at the ring timeout instead of ringing
                    // forever on the caller's screen.
                    if (state === "missed"
                        && roleRef.current === "caller") {
                        setError(tr("لم يتم الرد"));
                        setStatus("failed");
                        try { pcRef.current?.close(); } catch (_) {}
                        streamRef.current?.getTracks?.()
                            .forEach((track) => track.stop());
                    } else {
                        acceptEvent({ type: "call_hangup", from: other.id,
                            call_id: activeId, convo_id: convoId, data: {} });
                    }
                }
            } catch (_) { /* next tick retries */ }
            polling = false;
        }, 1000);
        const offs = ["call_invite", "call_offer", "call_answer", "call_ice", "call_reject", "call_hangup", "call_accept", "call_mute", "call_video_toggle", "call_renegotiate"]
            .map((type) => {
                try { return socket.subscribe(type, acceptEvent); }
                catch (_) { return null; }
            })
            .filter((off) => typeof off === "function");
        return () => { clearInterval(pollTimer); offs.forEach((off) => { try { off(); } catch (_) {} }); };
    }, [call?.call_id, call?.video, cleanup, convoId, onActiveChange,
        other.id, other.name, socket, user.id]);

    const acceptIncoming = async () => {
        if (!call || acceptingRef.current) return;
        if (callRef.current?.call_id !== call.call_id) return;
        const offer = pendingOfferRef.current;
        const sdp = isRecord(offer) && offer.call_id === call.call_id
            ? normSdp(offer.data) : null;
        if (!sdp || sdp.type !== "offer") {
            setError(tr("انتظر عرض المكالمة ثم حاول مرة أخرى"));
            setStatus("incoming");
            return;
        }
        acceptingRef.current = true;
        setStatus("connecting");
        setError("");
        let serverAccepted = false;
        try {
            // S12 P0: accept on the SERVER before answering. Without
            // it the call stayed "ringing", was swept to missed at
            // 45s mid-conversation, signals died with 409, busy
            // guard dropped, and the callee could not end it.
            await api.post(`/voice/calls/${call.call_id}/respond`,
                { action: "accept" });
            serverAccepted = true;
            if (callRef.current?.call_id !== call.call_id) return;
            const pc = await buildPeer(call);
            if (callRef.current?.call_id !== call.call_id) return;
            await pc.setRemoteDescription(sdp);
            for (const c of pendingIceRef.current.splice(0, 50)) {
                const norm = normCandidate(c);
                if (norm) {
                    try { await pc.addIceCandidate(norm); } catch (_) {}
                }
            }
            const answer = await pc.createAnswer();
            await pc.setLocalDescription(answer);
            if (callRef.current?.call_id !== call.call_id) return;
            pendingOfferRef.current = null;
            sendSignal(socket, { type: "call_answer", to: call.peer_id, convo_id: call.convo_id, call_id: call.call_id, data: answer });
            setStatus("connected");
        } catch (_) {
            if (callRef.current?.call_id === call.call_id) {
                if (serverAccepted) {
                    // End the accepted server call so neither side
                    // stays busy on a dead peer.
                    sendSignal(socket, { type: "call_hangup",
                        to: call.peer_id, convo_id: call.convo_id,
                        call_id: call.call_id, data: {} });
                }
                setError(tr("تعذر قبول المكالمة"));
                setStatus("failed");
            }
        } finally { acceptingRef.current = false; }
    };

    const rejectIncoming = () => {
        if (!call || callRef.current?.call_id !== call.call_id) return;
        sendSignal(socket, { type: "call_reject", to: call.peer_id, convo_id: call.convo_id, call_id: call.call_id, data: {} });
        cleanup(false);
    };

    const toggleMute = () => {
        const tracks = streamRef.current?.getAudioTracks?.() || [];
        if (!tracks.length) return;
        const next = !muted;
        tracks.forEach((track) => { track.enabled = !next; });
        setMuted(next);
        const active = callRef.current;
        if (active?.call_id && active?.peer_id) {
            sendSignal(socket, { type: "call_mute", to: active.peer_id,
                convo_id: active.convo_id, call_id: active.call_id,
                data: { muted: next } });
        }
    };

    const toggleCamera = () => {
        const tracks = streamRef.current?.getVideoTracks?.() || [];
        if (!tracks.length) return;
        const next = !cameraOn;
        tracks.forEach((track) => { track.enabled = next; });
        setCameraOn(next);
        const active = callRef.current;
        if (active?.call_id && active?.peer_id) {
            sendSignal(socket, { type: "call_video_toggle",
                to: active.peer_id, convo_id: active.convo_id,
                call_id: active.call_id, data: { camera_on: next } });
        }
    };

    const switchCamera = async () => {
        const next = facing === "user" ? "environment" : "user";
        const track = streamRef.current?.getVideoTracks?.()[0];
        if (!track || typeof track.applyConstraints !== "function") return;
        try { await track.applyConstraints({ facingMode: next }); setFacing(next); } catch (_) {}
    };

    // Screen share: replace the outgoing video track, restore camera on
    // stop (browser chrome stop included via track.onended). Honest error
    // when getDisplayMedia is unavailable (mobile browsers).
    const toggleShare = useCallback(async () => {
        if (shareBusyRef.current) return;
        shareBusyRef.current = true;
        try {
        const pc = pcRef.current;
        const sender = pc?.getSenders?.().find((x) => x.track?.kind === "video");
        if (!sender) { setError(tr("مشاركة الشاشة غير متاحة في هذا المتصفح")); return; }
        try {
            if (sharing) {
                const cam = streamRef.current?.getVideoTracks?.()[0] || null;
                await sender.replaceTrack(cam);
                try { screenTrackRef.current?.stop?.(); } catch (_) {}
                screenTrackRef.current = null; setSharing(false); return;
            }
            if (!navigator.mediaDevices?.getDisplayMedia) {
                setError(tr("مشاركة الشاشة غير متاحة في هذا المتصفح")); return;
            }
            const display = await navigator.mediaDevices.getDisplayMedia({ video: true });
            const track = display.getVideoTracks?.()[0];
            if (!track) throw new Error("no-screen-track");
            screenTrackRef.current = track;
            track.onended = () => {
                if (screenTrackRef.current === track) {
                    toggleShareRef.current?.();
                }
            };
            await sender.replaceTrack(track);
            setSharing(true); setError("");
        } catch (_) {
            setError(tr("تعذر بدء مشاركة الشاشة"));
        }
        } finally { shareBusyRef.current = false; }
    }, [sharing]);
    const toggleShareRef = useRef(null);
    toggleShareRef.current = toggleShare;

    const toggleSpeaker = useCallback(async () => {
        if (speakerBusyRef.current) return;
        const audio = audioRef.current;
        const next = !speakerEnabled;
        if (!audio) return;
        speakerBusyRef.current = true;
        try {
            // `setSinkId` is the browser-supported route selector.  Selecting
            // `default` requests the system's current speaker/output, while the
            // muted state provides an honest fallback on browsers without it.
            if (typeof audio.setSinkId === "function") await audio.setSinkId("default");
            audio.muted = !next;
            setSpeakerEnabled(next);
            setError("");
        } catch (_) {
            setError(tr("تعذر تغيير مخرج الصوت في هذا المتصفح. استخدم إعدادات الصوت في الجهاز."));
        } finally { speakerBusyRef.current = false; }
    }, [speakerEnabled]);

    const label = status === "incoming" ? tr("مكالمة واردة")
        : status === "reconnecting" ? tr("جارٍ إعادة الاتصال")
        : status === "connected" ? tr("متصل")
            : status === "failed" ? tr("فشلت المكالمة")
                : status === "ended" ? tr("انتهت المكالمة")
                    : tr("جاري الاتصال");
    const peerName = other.name || safeText(call?.peer_name);
    const duration = `${String(Math.floor(elapsed / 60)).padStart(2, "0")}:${String(elapsed % 60).padStart(2, "0")}`;

    if (!call && status === "idle") return null;

    if (videoMode && call && !minimized) {
        const panelStatus = status === "calling" ? "outgoing" : status;
        return (
            <div ref={trapRef} className="fixed inset-0 z-[100] overflow-hidden bg-[var(--brand-black)] text-[var(--on-media)]">
                {/* Live call audio: no caption track exists to attach. */}
                {/* eslint-disable-next-line jsx-a11y/media-has-caption */}
                <audio ref={audioRef} autoPlay playsInline />
                <VideoCallPanel
                    call={{ status: panelStatus, video: true, muted, cameraOn, facing }}
                    iceResponse={iceResponse}
                    localRef={localVideoRef}
                    remoteRef={remoteVideoRef}
                    onAccept={acceptIncoming}
                    onReject={rejectIncoming}
                    onHangup={() => cleanup(true)}
                    onToggleMute={toggleMute}
                    onToggleCamera={toggleCamera}
                    onSwitchCamera={switchCamera}
                    peerName={peerName}
                    duration={duration}
                    quality={quality}
                    speakerEnabled={speakerEnabled}
                    sharing={sharing}
                    blurPreview={blurPreview}
                    onToggleSpeaker={toggleSpeaker}
                    onToggleShare={toggleShare}
                    onToggleBlur={() => setBlurPreview((v) => !v)}
                    onMinimize={() => setMinimized(true)}
                />
                {(peerMuted || !peerCameraOn) && <div className="absolute top-4 inset-x-0 z-10 flex items-center justify-center gap-2 pointer-events-none">
                    {peerMuted && <span data-testid="peer-muted" className="inline-flex items-center gap-2 rounded-full bg-[var(--media-overlay)] px-3 py-1.5 text-xs text-[var(--on-media)]"><MicOff className="w-4 h-4" />{tr("كتم الميكروفون")}</span>}
                    {!peerCameraOn && <span data-testid="peer-camera-off" className="inline-flex items-center gap-2 rounded-full bg-[var(--media-overlay)] px-3 py-1.5 text-xs text-[var(--on-media)]">{tr("إيقاف الكاميرا")}</span>}
                </div>}
                {error && <p className="text-xs text-[var(--on-media)] mt-4">{error}</p>}
            </div>
        );
    }

    if (minimized && call) {
        return <div className="fixed bottom-[calc(124px+env(safe-area-inset-bottom))] lg:bottom-5 inset-x-4 z-[100] mx-auto max-w-md rounded-2xl border border-[var(--border-strong)] bg-[var(--brand-black)] px-3 py-2 text-[var(--on-media)] shadow-2xl backdrop-blur" role="dialog" aria-label={tr("مكالمة جارية")}>
            {/* Live call audio: no caption track exists to attach. */}
            {/* eslint-disable-next-line jsx-a11y/media-has-caption */}
            <audio ref={audioRef} autoPlay playsInline />
            <div className="flex items-center gap-2">
                <button type="button" onClick={() => setMinimized(false)} className="min-h-[48px] min-w-0 flex-1 text-start px-2 py-1" aria-label={tr("العودة إلى المكالمة")}>
                    <span className="block truncate text-sm font-bold">{peerName || tr("مكالمة صوتية")}</span>
                    <span className="block text-xs text-[var(--on-media-accent)]">{label}{(status === "connected" || status === "reconnecting") ? ` · ${duration}` : ""}</span>
                </button>
                <button type="button" onClick={toggleMute} className={`h-12 w-12 rounded-xl grid place-items-center ${muted ? "bg-[var(--on-media-accent)] text-[var(--brand-black)]" : "bg-[var(--media-overlay)] text-[var(--on-media)]"}`} aria-label={muted ? tr("تشغيل الميكروفون") : tr("كتم الميكروفون")}>{muted ? <MicOff className="w-4 h-4" /> : <Mic className="w-4 h-4" />}</button>
                <button type="button" onClick={() => cleanup(true)} className="h-12 w-12 rounded-xl bg-[var(--danger)] text-[var(--on-danger)] grid place-items-center" aria-label={tr("إنهاء المكالمة")}><PhoneOff className="w-4 h-4" /></button>
            </div>
        </div>;
    }

    return (
        <div ref={trapRef} className="fixed inset-0 z-[100] overflow-hidden bg-[var(--brand-black)] text-[var(--on-media)] flex items-center justify-center p-4 font-arabic-body" role="dialog" aria-modal="true" aria-label={tr("مكالمة صوتية")}>
            <div className="absolute inset-0 bg-[var(--brand-black)]" />
            <div className="absolute inset-x-0 top-[40%] h-24 opacity-20 bg-[var(--brand-black)] bg-[size:12px_18px]" />
            {/* Live call audio: no caption track exists to attach. */}
            {/* eslint-disable-next-line jsx-a11y/media-has-caption */}
            <audio ref={audioRef} autoPlay playsInline />
            <div className="relative w-full max-w-sm text-center py-8 px-5">
                <div className="inline-flex items-center gap-2 rounded-full border border-[var(--border-strong)] bg-[var(--media-overlay)] px-4 py-2 text-xs text-[var(--on-media)]"><ShieldCheck className="w-4 h-4 text-[var(--on-media-accent)]" />{tr("مكالمة صوتية آمنة")}</div>
                <div className={`w-32 h-32 rounded-full mx-auto my-8 grid place-items-center bg-[var(--media-overlay)] ring-1 ring-[var(--on-media-accent)]/55 shadow-2xl ${status === "calling" || status === "incoming" ? "animate-pulse" : ""}`}><UserRound className="w-14 h-14 text-[var(--on-media-accent)]" /></div>
                <h2 className="text-2xl font-bold tracking-tight">{peerName || tr("مكالمة صوتية")}</h2>
                <p className="text-sm text-[var(--on-media-muted)] mt-2">{label}{(status === "connected" || status === "reconnecting") ? ` · ${duration}` : ""}</p>
                {(status === "connected" || status === "reconnecting") && <div className="mt-4 flex items-center justify-center gap-2">
                    <span className="inline-flex items-center gap-2 rounded-full border border-[var(--success)]/35 bg-[var(--success)]/10 px-3 py-1.5 text-xs text-[var(--lime)]"><span className="h-2 w-2 rounded-full bg-[var(--success)]" />{tr("اتصال محمي")}</span>
                    {peerMuted && <span data-testid="peer-muted" className="inline-flex items-center gap-2 rounded-full border border-[var(--border-strong)] bg-[var(--media-overlay)] px-3 py-1.5 text-xs text-[var(--on-media)]"><MicOff className="w-4 h-4" />{tr("كتم الميكروفون")}</span>}
                    {quality && <span data-testid="call-quality" className={`inline-flex items-center gap-2 rounded-full border px-3 py-1.5 text-xs ${quality === "poor" ? "border-[var(--on-media-danger)]/40 bg-[var(--on-media-danger)]/10 text-[var(--on-media-danger)]" : quality === "fair" ? "border-[var(--on-media-warning)]/40 bg-[var(--on-media-warning)]/10 text-[var(--on-media-warning)]" : "border-[var(--border-strong)] bg-[var(--media-overlay)] text-[var(--on-media-success)]"}`}>
                        <span className={`h-2 w-2 rounded-full ${quality === "poor" ? "bg-[var(--danger)]" : quality === "fair" ? "bg-[var(--warning)]" : "bg-[var(--success)]"}`} />
                        {quality === "poor" ? tr("جودة الاتصال ضعيفة") : quality === "fair" ? tr("جودة الاتصال متوسطة") : tr("جودة الاتصال جيدة")}
                    </span>}
                </div>}
                {error && <p className="text-xs text-[var(--on-media)] mt-4">{error}</p>}
                {status === "incoming" ? <div className="grid grid-cols-2 gap-4 mt-10 max-w-[300px] mx-auto">
                    <CallControl label={tr("قبول")} onClick={acceptIncoming} tone="accept"><Phone className="w-6 h-6" /></CallControl>
                    <CallControl label={tr("رفض")} onClick={rejectIncoming} tone="end"><PhoneOff className="w-6 h-6" /></CallControl>
                </div> : <>
                    <div className="grid grid-cols-2 gap-3 mt-10 max-w-[340px] mx-auto">
                        <CallControl label={muted ? tr("تشغيل") : tr("كتم")} onClick={toggleMute} tone={muted ? "active" : "neutral"} disabled={status === "failed" || status === "ended"}>{muted ? <MicOff className="w-6 h-6" /> : <Mic className="w-6 h-6" />}</CallControl>
                        <CallControl label={tr("مكبر الصوت")} onClick={toggleSpeaker} tone={speakerEnabled ? "active" : "neutral"} disabled={status === "failed" || status === "ended"}>{speakerEnabled ? <Volume2 className="w-6 h-6" /> : <VolumeX className="w-6 h-6" />}</CallControl>
                        <CallControl label={tr("المحادثة")} onClick={() => setMinimized(true)} tone="neutral" disabled={status === "failed" || status === "ended"}><MessageCircle className="w-6 h-6" /></CallControl>
                        <CallControl label={tr("إنهاء")} onClick={() => cleanup(true)} tone="end"><PhoneOff className="w-6 h-6" /></CallControl>
                    </div>
                    <button type="button" onClick={() => setMinimized(true)} disabled={status === "failed" || status === "ended"} className="mt-7 inline-flex min-h-[48px] items-center gap-2 px-3 text-sm text-[var(--on-media-accent)] disabled:opacity-40"><MessageCircle className="w-4 h-4" />{tr("العودة إلى المحادثة")}</button>
                </>}
            </div>
        </div>
    );
}
