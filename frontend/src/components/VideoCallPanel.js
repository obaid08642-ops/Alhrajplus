// Competitor-grade web video-call surface (FaceTime/WhatsApp class):
// full-bleed remote, tap-to-swap PiP local, top identity/status/quality
// bar, bottom icon dock. Presentational: VoiceCallModal owns the
// RTCPeerConnection, signaling, screen-share and preview-blur state.
// Honest limits: blur is local-preview only (labelled as such), screen
// share needs getDisplayMedia, TURN status is surfaced, never faked.
import React, { useState } from "react";
import {
    Mic, MicOff, Phone, PhoneOff, Video, VideoOff, SwitchCamera,
    Volume2, VolumeX, MonitorUp, Sparkles, Minimize2, ShieldCheck,
    UserRound, Signal,
} from "lucide-react";
import { turnStatus } from "@/lib/chatClientState";
import { tr } from "@/contexts/I18nContext";

const isRecord = (v) => !!v && typeof v === "object" && !Array.isArray(v);
const safeText = (v) => (typeof v === "string" && v.trim() ? v
    : (typeof v === "number" && Number.isFinite(v) ? String(v) : ""));
const safeHandler = (v) => (typeof v === "function" ? v : undefined);
// Only a measured quality may be shown: an unknown/missing value must
// never render as a green "good connection" badge.
const safeQuality = (v) => (v === "poor" || v === "fair" || v === "good" ? v : null);

const statusLabels = () => ({
    outgoing: tr("جارٍ الاتصال…"),
    incoming: tr("مكالمة فيديو واردة"),
    connecting: tr("جارٍ التوصيل…"),
    connected: tr("متصل"),
    reconnecting: tr("إعادة توصيل…"),
    ended: tr("انتهت المكالمة"),
    rejected: tr("تم رفض المكالمة"),
    missed: tr("مكالمة فائتة"),
    failed: tr("فشلت المكالمة"),
});

function DockButton({ testId, label, onClick, active, danger, accept, disabled, children }) {
    const tone = danger
        ? "bg-[var(--danger)] text-[var(--on-danger)] hover:bg-[var(--danger)]"
        : accept
            ? "bg-[var(--success)] text-[var(--on-success)] hover:bg-[var(--success)]"
            : active
                ? "bg-[var(--on-media-accent)] text-[var(--brand-black)] hover:bg-[var(--on-media-accent)]"
                : "bg-[var(--media-overlay)] text-[var(--on-media)] hover:bg-[var(--media-overlay)] backdrop-blur";
    return (
        <button type="button" data-testid={testId} onClick={safeHandler(onClick)}
            disabled={disabled || !safeHandler(onClick)}
            aria-label={safeText(label)} aria-pressed={active === undefined ? undefined : Boolean(active)}
            title={safeText(label)}
            className={`flex h-14 w-14 flex-col items-center justify-center gap-0.5 rounded-full shadow-xl transition-all duration-200 hover:scale-105 active:scale-[0.97] disabled:opacity-40 ${tone}`}>
            {children}
            <span className="max-w-[52px] truncate text-[12px] font-semibold leading-none">{safeText(label)}</span>
        </button>
    );
}

export default function VideoCallPanel({ call, iceResponse, localRef, remoteRef,
    peerName, duration, quality, speakerEnabled, sharing, blurPreview,
    onAccept, onReject, onHangup, onToggleMute, onToggleCamera,
    onSwitchCamera, onToggleSpeaker, onToggleShare, onToggleBlur, onMinimize }) {
    const [swapped, setSwapped] = useState(false);
    if (!isRecord(call) || typeof call.status !== "string" || call.status === "idle") return null;
    const turn = turnStatus(iceResponse);
    const inCall = ["connecting", "connected", "reconnecting"].includes(call.status);
    const ringing = call.status === "incoming" || call.status === "outgoing";
    const measuredQuality = safeQuality(quality);
    const qualityLabel = measuredQuality === "poor" ? tr("جودة الاتصال ضعيفة")
        : measuredQuality === "fair" ? tr("جودة الاتصال متوسطة") : tr("جودة الاتصال جيدة");
    const qualityDot = measuredQuality === "poor" ? "bg-[var(--danger)]"
        : measuredQuality === "fair" ? "bg-[var(--warning)]" : "bg-[var(--success)]";
    const safePeerName = safeText(peerName);
    const safeDuration = safeText(duration);
    const statusLabel = statusLabels()[call.status] || safeText(call.status);
    // Swap by layout only: refs/streams stay bound to their elements.
    const mainCls = "absolute inset-0 h-full w-full object-cover";
    const pipCls = "absolute end-4 top-20 z-20 aspect-[3/4] w-28 overflow-hidden rounded-2xl shadow-2xl ring-1 ring-[var(--border)]/30 sm:w-36";
    // Modal ownership + focus trap live on the VoiceCallModal
    // container; a nested aria-modal here double-declared it.
    return (
        <div data-testid="video-call-panel" role="dialog"
            aria-label={tr("مكالمة فيديو")}
            className="relative h-full w-full overflow-hidden bg-[var(--brand-black)] text-[var(--on-media)]">
            {/* Live WebRTC stream: no caption track exists to attach. */}
            {/* eslint-disable-next-line jsx-a11y/media-has-caption */}
            <video ref={remoteRef} data-testid="video-call-remote" autoPlay playsInline
                className={`${swapped ? pipCls : mainCls} object-cover`} />
            {(!call.cameraOn || ringing) && !swapped && (
                <div className="absolute inset-0 grid place-items-center bg-[var(--brand-black)]">
                    <div className={`grid h-36 w-36 place-items-center rounded-full bg-[var(--media-overlay)] ring-1 ring-[var(--on-media-accent)]/55 shadow-2xl ${ringing ? "animate-pulse" : ""}`}>
                        <UserRound className="h-16 w-16 text-[var(--on-media-accent)]" aria-hidden="true" />
                    </div>
                </div>
            )}
            <video ref={localRef} data-testid="video-call-local" autoPlay playsInline muted
                className={`${swapped ? mainCls : pipCls} object-cover ${blurPreview ? "blur-md" : ""}`} />
            <button type="button" data-testid="video-call-pip"
                onClick={() => setSwapped((v) => !v)}
                aria-label={tr("تبديل الصورة المصغرة")}
                className="absolute end-4 top-20 z-30 aspect-[3/4] w-28 rounded-2xl transition-transform duration-300 hover:scale-[1.03] sm:w-36">
                {blurPreview && !swapped && (
                    <span className="absolute inset-x-0 bottom-0 rounded-b-2xl bg-[var(--media-overlay)] px-1 py-0.5 text-[12px]">
                        {tr("تمويه المعاينة فقط")}
                    </span>
                )}
            </button>
            <div className="absolute inset-x-0 top-0 z-10 bg-[var(--media-overlay)] px-5 pb-10 pt-5">
                <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                        <h2 className="truncate text-xl font-bold tracking-tight">
                            {safePeerName || tr("مكالمة فيديو")}
                        </h2>
                        <p data-testid="video-call-status" aria-live="polite"
                            className="mt-0.5 text-sm text-[var(--on-media)]">
                            {statusLabel}
                            {inCall && safeDuration ? ` · ${safeDuration}` : ""}
                        </p>
                    </div>
                    <div className="flex shrink-0 flex-col items-end gap-1.5">
                        <span className="inline-flex items-center gap-1.5 rounded-full border border-[var(--border-strong)] bg-[var(--media-overlay)] px-2.5 py-1 text-[12px] backdrop-blur">
                            <ShieldCheck className="h-3.5 w-3.5 text-[var(--on-media-accent)]" aria-hidden="true" />
                            {tr("رقمك مخفي")}
                        </span>
                        {inCall && measuredQuality && (
                            <span data-testid="video-call-quality"
                                className="inline-flex items-center gap-1.5 rounded-full border border-[var(--border-strong)] bg-[var(--media-overlay)] px-2.5 py-1 text-[12px] backdrop-blur">
                                <Signal className="h-3.5 w-3.5" aria-hidden="true" />
                                <span className={`h-2 w-2 rounded-full ${qualityDot}`} />
                                {qualityLabel}
                            </span>
                        )}
                    </div>
                </div>
                {call.status === "reconnecting" && (
                    <p data-testid="video-call-reconnecting" role="status"
                        className="mt-3 inline-flex rounded-full bg-[var(--on-media-warning)] px-3 py-1 text-xs font-semibold text-[var(--brand-black)]">
                        {tr("الاتصال ضعيف، جارٍ إعادة التوصيل…")}
                    </p>
                )}
                {!turn.configured && (
                    <p data-testid="video-call-turn-note"
                        className="mt-3 max-w-md rounded-xl bg-[var(--media-overlay)] px-3 py-2 text-[12px] text-[var(--on-media-warning)] backdrop-blur">
                        {tr("TURN غير مهيأ بعد: قد تفشل المكالمة على بعض الشبكات (STUN فقط)")}
                    </p>
                )}
            </div>
            <div className="absolute inset-x-0 bottom-0 z-10 bg-[var(--media-overlay)] px-4 pb-6 pt-12">
                {call.status === "incoming" ? (
                    <div className="mx-auto flex max-w-xs items-end justify-between">
                        <DockButton testId="video-call-reject" label={tr("رفض")} danger
                            onClick={onReject}><PhoneOff className="h-6 w-6" aria-hidden="true" /></DockButton>
                        <DockButton testId="video-call-accept" label={tr("قبول")} accept
                            onClick={onAccept}><Phone className="h-6 w-6 animate-bounce" aria-hidden="true" /></DockButton>
                    </div>
                ) : (
                    <div className="mx-auto flex max-w-xl flex-wrap items-end justify-center gap-3">
                        <DockButton testId="video-call-mute" active={call.muted}
                            label={call.muted ? tr("إلغاء الكتم") : tr("كتم")}
                            onClick={onToggleMute} disabled={!inCall}>
                            {call.muted ? <MicOff className="h-6 w-6" aria-hidden="true" />
                                : <Mic className="h-6 w-6" aria-hidden="true" />}
                        </DockButton>
                        <DockButton testId="video-call-camera" active={!call.cameraOn}
                            label={call.cameraOn ? tr("إيقاف الكاميرا") : tr("تشغيل الكاميرا")}
                            onClick={onToggleCamera} disabled={!inCall}>
                            {call.cameraOn ? <Video className="h-6 w-6" aria-hidden="true" />
                                : <VideoOff className="h-6 w-6" aria-hidden="true" />}
                        </DockButton>
                        <DockButton testId="video-call-switch" label={tr("تبديل الكاميرا")}
                            onClick={onSwitchCamera} disabled={!inCall || !call.cameraOn}>
                            <SwitchCamera className="h-6 w-6" aria-hidden="true" />
                        </DockButton>
                        {safeHandler(onToggleSpeaker) && (
                            <DockButton testId="video-call-speaker" active={speakerEnabled}
                                label={tr("مكبر الصوت")} onClick={onToggleSpeaker} disabled={!inCall}>
                                {speakerEnabled ? <Volume2 className="h-6 w-6" aria-hidden="true" />
                                    : <VolumeX className="h-6 w-6" aria-hidden="true" />}
                            </DockButton>
                        )}
                        {safeHandler(onToggleShare) && (
                            <DockButton testId="video-call-share" active={sharing}
                                label={sharing ? tr("إيقاف المشاركة") : tr("مشاركة الشاشة")}
                                onClick={onToggleShare} disabled={!inCall}>
                                <MonitorUp className="h-6 w-6" aria-hidden="true" />
                            </DockButton>
                        )}
                        {safeHandler(onToggleBlur) && (
                            <DockButton testId="video-call-blur" active={blurPreview}
                                label={tr("تمويه المعاينة")} onClick={onToggleBlur} disabled={!inCall}>
                                <Sparkles className="h-6 w-6" aria-hidden="true" />
                            </DockButton>
                        )}
                        {safeHandler(onMinimize) && (
                            <DockButton testId="video-call-minimize" label={tr("تصغير")}
                                onClick={onMinimize} disabled={!inCall}>
                                <Minimize2 className="h-6 w-6" aria-hidden="true" />
                            </DockButton>
                        )}
                        <DockButton testId="video-call-hangup" label={tr("إنهاء")} danger
                            onClick={onHangup}>
                            <PhoneOff className="h-6 w-6" aria-hidden="true" />
                        </DockButton>
                    </div>
                )}
            </div>
        </div>
    );
}
