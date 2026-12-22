// Phase 4 web video-call panel. Presentational: VoiceCallModal owns
// RTCPeerConnection/signaling; this renders state + controls and
// surfaces honest TURN status. testIDs are the Maestro/Playwright hooks.
import React from "react";
import { turnStatus } from "@/lib/chatClientState";

const LABELS = {
    outgoing: "جارٍ الاتصال…", incoming: "مكالمة فيديو واردة",
    connecting: "جارٍ التوصيل…", connected: "متصل",
    reconnecting: "إعادة توصيل…", ended: "انتهت المكالمة",
    rejected: "تم رفض المكالمة", missed: "مكالمة فائتة", failed: "فشلت المكالمة",
};

export default function VideoCallPanel({ call, iceResponse, localRef, remoteRef,
    onAccept, onReject, onHangup, onToggleMute, onToggleCamera, onSwitchCamera }) {
    if (!call || call.status === "idle") return null;
    const turn = turnStatus(iceResponse);
    const inCall = ["connecting", "connected", "reconnecting"].includes(call.status);
    const btn = (testId, label, onClick, show = true) => (show ? (
        <button key={testId} type="button" data-testid={testId} onClick={onClick}
            aria-label={label}>{label}</button>) : null);
    return (
        <div data-testid="video-call-panel" role="dialog" aria-label="مكالمة فيديو">
            <video ref={remoteRef} data-testid="video-call-remote" autoPlay playsInline />
            <video ref={localRef} data-testid="video-call-local" autoPlay playsInline muted />
            <p data-testid="video-call-status">{LABELS[call.status] || call.status}</p>
            {!turn.configured && (
                <p data-testid="video-call-turn-note">
                    TURN غير مهيأ بعد: قد تفشل المكالمة على بعض الشبكات (STUN فقط)
                </p>)}
            {btn("video-call-accept", "قبول", onAccept, call.status === "incoming")}
            {btn("video-call-reject", "رفض", onReject, call.status === "incoming")}
            {btn("video-call-mute", call.muted ? "إلغاء الكتم" : "كتم", onToggleMute, inCall)}
            {btn("video-call-camera", call.cameraOn ? "إيقاف الكاميرا" : "تشغيل الكاميرا",
                onToggleCamera, inCall && call.video)}
            {btn("video-call-switch", "تبديل الكاميرا", onSwitchCamera, inCall && call.video)}
            {btn("video-call-hangup", "إنهاء", onHangup,
                inCall || call.status === "outgoing")}
        </div>
    );
}
