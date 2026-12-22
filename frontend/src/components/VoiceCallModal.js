import { useCallback, useEffect, useRef, useState } from "react";
import { MessageCircle, Mic, MicOff, Phone, PhoneOff, ShieldCheck, UserRound, Volume2, VolumeX } from "lucide-react";
import { tr } from "@/contexts/I18nContext";
import api from "@/lib/api";
import VideoCallPanel from "@/components/VideoCallPanel";

const DEFAULT_ICE_SERVERS = [{ urls: "stun:stun.l.google.com:19302" }];

// Mirrors backend chat_upgrade.classify_call_quality thresholds.
export function classifyCallQuality(lossPct, jitterMs, rttMs) {
    const num = (v) => (typeof v === "number" && Number.isFinite(v) ? v : null);
    const [loss, jitter, rtt] = [num(lossPct), num(jitterMs), num(rttMs)];
    if ((loss !== null && loss >= 8) || (jitter !== null && jitter >= 80) || (rtt !== null && rtt >= 600)) return "poor";
    if ((loss !== null && loss >= 3) || (jitter !== null && jitter >= 40) || (rtt !== null && rtt >= 300)) return "fair";
    return "good";
}

function makeCallId() {
    return `call_${Date.now()}_${Math.random().toString(36).slice(2, 9)}`;
}

// Server/user payloads are not trusted shapes: a non-string name rendered
// directly crashes React, so names degrade to empty instead.
function safeText(v) {
    return typeof v === "string" && v.trim() ? v : "";
}

function CallControl({ label, onClick, children, tone = "neutral", disabled = false }) {
    const tones = {
        neutral: "bg-white/10 text-white hover:bg-white/15",
        active: "bg-[#8bd9f4] text-[#07152f] hover:bg-[#a8e7fb]",
        accept: "bg-emerald-500 text-white hover:bg-emerald-400",
        end: "bg-red-500 text-white hover:bg-red-400",
    };
    const handler = typeof onClick === "function" ? onClick : undefined;
    return <button type="button" onClick={handler} disabled={disabled || !handler} className={`h-20 rounded-[22px] ${tones[tone] || tones.neutral} disabled:opacity-40 transition-colors flex flex-col items-center justify-center gap-1.5 shadow-lg`} aria-label={label}>
        {children}
        <span className="text-[11px] font-semibold">{label}</span>
    </button>;
}

export default function VoiceCallModal({ socket, convoId, other, user, start = false, video = false, onStarted, onActiveChange }) {
    const [call, setCall] = useState(null);
    const [status, setStatus] = useState("idle");
    const [muted, setMuted] = useState(false);
    const [error, setError] = useState("");
    const [elapsed, setElapsed] = useState(0);
    const [minimized, setMinimized] = useState(false);
    const [speakerEnabled, setSpeakerEnabled] = useState(true);
    const [quality, setQuality] = useState(null);
    const [cameraOn, setCameraOn] = useState(true);
    const [facing, setFacing] = useState("user");
    const [sharing, setSharing] = useState(false);
    const [blurPreview, setBlurPreview] = useState(false);
    const screenTrackRef = useRef(null);
    const [iceResponse, setIceResponse] = useState(null);
    const localVideoRef = useRef(null);
    const remoteVideoRef = useRef(null);
    const videoMode = Boolean(video || call?.video);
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
    const ringContextRef = useRef(null);
    const ringTimerRef = useRef(null);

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
            context.resume?.().catch(() => {});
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
        try { screenTrackRef.current?.stop?.(); } catch (_) {}
        screenTrackRef.current = null; setSharing(false); setBlurPreview(false);
        if (notify && call?.call_id && call?.peer_id) {
            socket?.send({ type: "call_hangup", to: call.peer_id, convo_id: call.convo_id, call_id: call.call_id });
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
        setIceResponse(null);
        setMuted(false);
        setError("");
        setElapsed(0);
        setMinimized(false);
        setSpeakerEnabled(true);
        setQuality(null);
        roleRef.current = null;
        iceRestartsRef.current = 0;
        callRef.current = null;
        startedAtRef.current = null;
        stopRing();
        onActiveChange?.(false);
    }, [call, onActiveChange, socket, stopRing]);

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
        const tick = () => setElapsed(Math.max(0, Math.floor((Date.now() - startedAtRef.current) / 1000)));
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
                stats.forEach((r) => {
                    if (r.type === "inbound-rtp" && r.kind === "audio") {
                        const total = (r.packetsLost || 0) + (r.packetsReceived || 0);
                        if (total > 0) loss = ((r.packetsLost || 0) / total) * 100;
                        if (typeof r.jitter === "number") jitter = r.jitter * 1000;
                    }
                    if (r.type === "candidate-pair" && r.state === "succeeded"
                        && typeof r.currentRoundTripTime === "number") {
                        rtt = r.currentRoundTripTime * 1000;
                    }
                });
                if (!cancelled && (loss !== null || jitter !== null || rtt !== null)) setQuality(classifyCallQuality(loss, jitter, rtt));
            } catch (_) {}
        };
        sample();
        const timer = setInterval(sample, 3000);
        return () => { cancelled = true; clearInterval(timer); };
    }, [status]);

    const buildPeer = useCallback(async (callInfo) => {
        if (pcRef.current) return pcRef.current;
        const wantVideo = Boolean(callInfo?.video);
        const stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: wantVideo ? { facingMode: "user" } : false });
        if (wantVideo && localVideoRef.current) localVideoRef.current.srcObject = stream;
        streamRef.current = stream;
        if (iceServersRef.current === DEFAULT_ICE_SERVERS) {
            try {
                const { data } = await api.get("/voice/ice-servers");
                setIceResponse(data || null);
                if (Array.isArray(data?.ice_servers) && data.ice_servers.length) iceServersRef.current = data.ice_servers;
            } catch (_) { /* A direct STUN fallback remains available. */ }
        }
        const pc = new RTCPeerConnection({ iceServers: iceServersRef.current });
        stream.getTracks().forEach((track) => pc.addTrack(track, stream));
        pc.ontrack = (event) => {
            const [remote] = event.streams || [];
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
            if (event.candidate) socket?.send({
                type: "call_ice", to: callInfo.peer_id, convo_id: callInfo.convo_id,
                call_id: callInfo.call_id, data: event.candidate,
            });
        };
        pc.onconnectionstatechange = async () => {
            if (pc.connectionState === "connected") { setStatus("connected"); setError(""); iceRestartsRef.current = 0; }
            if (pc.connectionState === "disconnected") setStatus("reconnecting");
            if (pc.connectionState === "closed") setStatus("ended");
            if (["disconnected", "failed"].includes(pc.connectionState)
                && roleRef.current === "caller" && callRef.current
                && iceRestartsRef.current < 3) {
                // WhatsApp/FaceTime-style recovery: ICE restart offer
                // instead of dropping the call on a network blip.
                iceRestartsRef.current += 1;
                setStatus("reconnecting");
                try {
                    pc.restartIce?.();
                    const offer = await pc.createOffer({ iceRestart: true, offerToReceiveAudio: true });
                    await pc.setLocalDescription(offer);
                    socket?.send({ type: "call_offer", to: callRef.current.peer_id, convo_id: callRef.current.convo_id, call_id: callRef.current.call_id, data: offer });
                } catch (_) {}
            } else if (pc.connectionState === "failed") {
                setStatus("failed");
                setError(tr("تعذر إكمال المكالمة. تحقق من اتصال الإنترنت وحاول مرة أخرى."));
            }
        };
        pcRef.current = pc;
        for (const candidate of pendingIceRef.current.splice(0)) {
            try { await pc.addIceCandidate(candidate); } catch (_) {}
        }
        return pc;
    }, [socket]);

    const startOutgoing = useCallback(async () => {
        if (!other?.id || !convoId || !user?.id) return;
        const callInfo = { call_id: makeCallId(), convo_id: convoId, peer_id: other.id, peer_name: safeText(other.name), video: Boolean(video) };
        roleRef.current = "caller";
        callRef.current = callInfo;
        setCall(callInfo);
        setStatus("calling");
        setError("");
        setMinimized(false);
        onActiveChange?.(true);
        try {
            const pc = await buildPeer(callInfo);
            socket?.send({ type: "call_invite", to: other.id, convo_id: convoId, call_id: callInfo.call_id, data: { caller_name: safeText(user.name), video: Boolean(video) } });
            const offer = await pc.createOffer({ offerToReceiveAudio: true, offerToReceiveVideo: Boolean(video) });
            await pc.setLocalDescription(offer);
            socket?.send({ type: "call_offer", to: other.id, convo_id: convoId, call_id: callInfo.call_id, data: offer });
        } catch (_) {
            setError(tr("تعذر الوصول إلى الميكروفون أو بدء المكالمة"));
            setStatus("failed");
        }
    }, [buildPeer, convoId, onActiveChange, other, socket, user, video]);

    useEffect(() => {
        if (start && !call && status === "idle") {
            startOutgoing();
            onStarted?.();
        }
    }, [call, onStarted, start, startOutgoing, status]);

    useEffect(() => {
        if (!socket?.subscribe || !user?.id) return undefined;
        const acceptEvent = (event) => {
            if (!event || event.from === user.id || (convoId && event.convo_id !== convoId)) return;
            const info = { call_id: event.call_id, convo_id: event.convo_id, peer_id: event.from, peer_name: safeText(other?.name) || tr("مكالمة واردة"), video: event.type === "call_invite" ? Boolean(event.data?.video) : Boolean(call?.video) };
            if (event.type === "call_invite") {
                roleRef.current = "receiver";
                callRef.current = info;
                setCall(info);
                setStatus("incoming");
                setMinimized(false);
                onActiveChange?.(true);
            } else if (event.type === "call_offer") {
                if (pcRef.current && call?.call_id === event.call_id) {
                    // ICE-restart renegotiation from the caller.
                    roleRef.current = "receiver";
                    pcRef.current.setRemoteDescription(event.data)
                        .then(() => pcRef.current.createAnswer())
                        .then(async (answer) => {
                            await pcRef.current.setLocalDescription(answer);
                            socket?.send({ type: "call_answer", to: event.from, convo_id: event.convo_id, call_id: event.call_id, data: answer });
                        }).catch(() => {});
                } else pendingOfferRef.current = event;
            } else if (event.type === "call_ice") {
                const candidate = event.data;
                if (pcRef.current) pcRef.current.addIceCandidate(candidate).catch(() => {});
                else pendingIceRef.current.push(candidate);
            } else if (event.type === "call_answer" && pcRef.current && event.call_id === call?.call_id) {
                pcRef.current.setRemoteDescription(event.data).then(() => setStatus("connected")).catch(() => {});
            } else if (event.type === "call_reject" && event.call_id === call?.call_id) {
                setError(tr("تم رفض المكالمة"));
                setStatus("failed");
                try { pcRef.current?.close(); } catch (_) {}
                streamRef.current?.getTracks?.().forEach((track) => track.stop());
            } else if (event.type === "call_hangup" && event.call_id === call?.call_id) {
                cleanup(false);
            }
        };
        const offs = ["call_invite", "call_offer", "call_answer", "call_ice", "call_reject", "call_hangup"].map((type) => socket.subscribe(type, acceptEvent));
        return () => offs.forEach((off) => off?.());
    }, [call?.call_id, cleanup, convoId, onActiveChange, other?.name, socket, user?.id]);

    const acceptIncoming = async () => {
        if (!call) return;
        setStatus("connecting");
        setError("");
        try {
            const pc = await buildPeer(call);
            const offer = pendingOfferRef.current;
            if (!offer) {
                setError(tr("انتظر عرض المكالمة ثم حاول مرة أخرى"));
                setStatus("incoming");
                return;
            }
            await pc.setRemoteDescription(offer.data);
            const answer = await pc.createAnswer();
            await pc.setLocalDescription(answer);
            socket?.send({ type: "call_answer", to: call.peer_id, convo_id: call.convo_id, call_id: call.call_id, data: answer });
            setStatus("connected");
        } catch (_) {
            setError(tr("تعذر قبول المكالمة"));
            setStatus("failed");
        }
    };

    const rejectIncoming = () => {
        if (!call) return;
        socket?.send({ type: "call_reject", to: call.peer_id, convo_id: call.convo_id, call_id: call.call_id, data: {} });
        cleanup(false);
    };

    const toggleMute = () => {
        const next = !muted;
        streamRef.current?.getAudioTracks?.().forEach((track) => { track.enabled = !next; });
        setMuted(next);
    };

    const toggleCamera = () => {
        const next = !cameraOn;
        streamRef.current?.getVideoTracks?.().forEach((track) => { track.enabled = next; });
        setCameraOn(next);
    };

    const switchCamera = async () => {
        const next = facing === "user" ? "environment" : "user";
        const track = streamRef.current?.getVideoTracks?.()[0];
        try { await track?.applyConstraints?.({ facingMode: next }); setFacing(next); } catch (_) {}
    };

    // Screen share: replace the outgoing video track, restore camera on
    // stop (browser chrome stop included via track.onended). Honest error
    // when getDisplayMedia is unavailable (mobile browsers).
    const toggleShare = useCallback(async () => {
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
            const track = display.getVideoTracks()[0];
            screenTrackRef.current = track;
            track.onended = () => { toggleShareRef.current?.(); };
            await sender.replaceTrack(track);
            setSharing(true); setError("");
        } catch (_) {
            setError(tr("تعذر بدء مشاركة الشاشة"));
        }
    }, [sharing]);
    const toggleShareRef = useRef(null);
    toggleShareRef.current = toggleShare;

    const toggleSpeaker = useCallback(async () => {
        const audio = audioRef.current;
        const next = !speakerEnabled;
        if (!audio) return;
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
        }
    }, [speakerEnabled]);

    const label = status === "incoming" ? tr("مكالمة واردة")
        : status === "reconnecting" ? tr("جارٍ إعادة الاتصال")
        : status === "connected" ? tr("متصل")
            : status === "failed" ? tr("فشلت المكالمة")
                : status === "ended" ? tr("انتهت المكالمة")
                    : tr("جاري الاتصال");
    const peerName = safeText(other?.name) || safeText(call?.peer_name);
    const duration = `${String(Math.floor(elapsed / 60)).padStart(2, "0")}:${String(elapsed % 60).padStart(2, "0")}`;

    if (!call && status === "idle") return null;

    if (videoMode && call && !minimized) {
        const panelStatus = status === "calling" ? "outgoing" : status;
        return (
            <div className="fixed inset-0 z-[100] overflow-hidden bg-[#07152f] text-white">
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
                {error && <p className="text-xs text-red-200 mt-4">{error}</p>}
            </div>
        );
    }

    if (minimized && call) {
        return <div className="fixed bottom-5 inset-x-4 z-[100] mx-auto max-w-md rounded-2xl border border-white/15 bg-[#0b1f42]/95 px-3 py-2 text-white shadow-2xl backdrop-blur" role="dialog" aria-label={tr("مكالمة جارية")}>
            <audio ref={audioRef} autoPlay playsInline />
            <div className="flex items-center gap-2">
                <button type="button" onClick={() => setMinimized(false)} className="min-w-0 flex-1 text-start px-2 py-1" aria-label={tr("العودة إلى المكالمة")}>
                    <span className="block truncate text-sm font-bold">{peerName || tr("مكالمة صوتية")}</span>
                    <span className="block text-xs text-[#8bd9f4]">{label}{(status === "connected" || status === "reconnecting") ? ` · ${duration}` : ""}</span>
                </button>
                <button type="button" onClick={toggleMute} className={`h-10 w-10 rounded-xl grid place-items-center ${muted ? "bg-[#8bd9f4] text-[#07152f]" : "bg-white/10 text-white"}`} aria-label={muted ? tr("تشغيل الميكروفون") : tr("كتم الميكروفون")}>{muted ? <MicOff className="w-4 h-4" /> : <Mic className="w-4 h-4" />}</button>
                <button type="button" onClick={() => cleanup(true)} className="h-10 w-10 rounded-xl bg-red-500 text-white grid place-items-center" aria-label={tr("إنهاء المكالمة")}><PhoneOff className="w-4 h-4" /></button>
            </div>
        </div>;
    }

    return (
        <div className="fixed inset-0 z-[100] overflow-hidden bg-[#07152f] text-white flex items-center justify-center p-4 font-arabic-body" role="dialog" aria-modal="true" aria-label={tr("مكالمة صوتية")}>
            <div className="absolute inset-0 bg-[radial-gradient(circle_at_50%_28%,rgba(79,182,230,.32),transparent_35%),linear-gradient(160deg,#0a1c3c,#07152f_70%)]" />
            <div className="absolute inset-x-0 top-[40%] h-24 opacity-20 bg-[radial-gradient(ellipse_at_center,rgba(79,182,230,.8)_1px,transparent_1px)] bg-[size:12px_18px]" />
            <audio ref={audioRef} autoPlay playsInline />
            <div className="relative w-full max-w-sm text-center py-8 px-5">
                <div className="inline-flex items-center gap-2 rounded-full border border-white/15 bg-white/5 px-4 py-2 text-xs text-slate-200"><ShieldCheck className="w-4 h-4 text-[#8bd9f4]" />{tr("مكالمة صوتية آمنة")}</div>
                <div className={`w-32 h-32 rounded-full mx-auto my-8 grid place-items-center bg-white/10 ring-1 ring-[#8bd9f4]/55 shadow-[0_0_0_18px_rgba(79,182,230,.09),0_0_40px_rgba(79,182,230,.22)] ${status === "calling" || status === "incoming" ? "animate-pulse" : ""}`}><UserRound className="w-14 h-14 text-[#8bd9f4]" /></div>
                <h2 className="text-2xl font-bold tracking-tight">{peerName || tr("مكالمة صوتية")}</h2>
                <p className="text-sm text-slate-300 mt-2">{label}{(status === "connected" || status === "reconnecting") ? ` · ${duration}` : ""}</p>
                {(status === "connected" || status === "reconnecting") && <div className="mt-4 flex items-center justify-center gap-2">
                    <span className="inline-flex items-center gap-2 rounded-full border border-[#2edca2]/35 bg-[#2edca2]/10 px-3 py-1.5 text-xs text-[#8cf0c6]"><span className="h-2 w-2 rounded-full bg-[#35e39e]" />{tr("اتصال محمي")}</span>
                    {quality && <span data-testid="call-quality" className={`inline-flex items-center gap-2 rounded-full border px-3 py-1.5 text-xs ${quality === "poor" ? "border-red-400/40 bg-red-500/10 text-red-200" : quality === "fair" ? "border-amber-400/40 bg-amber-500/10 text-amber-200" : "border-white/15 bg-white/5 text-slate-200"}`}>
                        <span className={`h-2 w-2 rounded-full ${quality === "poor" ? "bg-red-400" : quality === "fair" ? "bg-amber-400" : "bg-[#35e39e]"}`} />
                        {quality === "poor" ? tr("جودة الاتصال ضعيفة") : quality === "fair" ? tr("جودة الاتصال متوسطة") : tr("جودة الاتصال جيدة")}
                    </span>}
                </div>}
                {error && <p className="text-xs text-red-200 mt-4">{error}</p>}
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
                    <button type="button" onClick={() => setMinimized(true)} disabled={status === "failed" || status === "ended"} className="mt-7 inline-flex items-center gap-2 text-sm text-[#8bd9f4] disabled:opacity-40"><MessageCircle className="w-4 h-4" />{tr("العودة إلى المحادثة")}</button>
                </>}
            </div>
        </div>
    );
}
