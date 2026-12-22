// Competitor-grade mobile video-call surface (FaceTime/WhatsApp class):
// full-bleed remote, tap-to-swap PiP local, identity/status/quality bar,
// bottom icon dock. Presentational: NativeVoiceCall owns the
// RTCPeerConnection and signaling. Honest limits: screen share and
// background blur need native modules not in the bundle, so those dock
// buttons render disabled with a note instead of faking the feature;
// TURN status is surfaced, never hidden.
import React, { useState } from "react";
import { View, Text, Pressable, StyleSheet } from "react-native";
import { RTCView } from "react-native-webrtc";
import {
    Mic, MicOff, Phone, PhoneOff, Video, VideoOff, SwitchCamera,
    Volume2, VolumeX, MonitorUp, Sparkles, Minimize2, ShieldCheck, Signal,
} from "lucide-react-native";
import { turnStatus } from "../chatClientState";
import { useI18n } from "../I18nContext";

const statusLabels = (t) => ({
    outgoing: t("جارٍ الاتصال…"),
    incoming: t("مكالمة فيديو واردة"),
    connecting: t("جارٍ التوصيل…"),
    connected: t("متصل"),
    reconnecting: t("إعادة توصيل…"),
    ended: t("انتهت المكالمة"),
    rejected: t("تم رفض المكالمة"),
    missed: t("مكالمة فائتة"),
    failed: t("فشلت المكالمة"),
});

function DockButton({ testID, label, onPress, active, danger, accept, disabled, children }) {
    return (
        <Pressable testID={testID} onPress={onPress} disabled={disabled}
            accessibilityRole="button" accessibilityLabel={label}
            accessibilityState={{ disabled: Boolean(disabled), selected: Boolean(active) }}
            style={({ pressed }) => [
                styles.dockBtn,
                danger && styles.dockDanger,
                accept && styles.dockAccept,
                active && styles.dockActive,
                disabled && styles.dockDisabled,
                pressed && styles.dockPressed,
            ]}>
            {children}
            <Text numberOfLines={1} style={[styles.dockLabel, active && styles.dockLabelActive]}>
                {label}
            </Text>
        </Pressable>
    );
}

export default function VideoCallPanel({ call, iceResponse, localStreamUrl,
    remoteStreamUrl, peerName, duration, quality, speakerEnabled,
    onAccept, onReject, onHangup, onToggleMute, onToggleCamera,
    onSwitchCamera, onToggleSpeaker, onMinimize }) {
    const { t } = useI18n();
    const [swapped, setSwapped] = useState(false);
    if (!call || call.status === "idle") return null;
    const turn = turnStatus(iceResponse);
    const inCall = ["connecting", "connected", "reconnecting"].includes(call.status);
    const ringing = call.status === "incoming" || call.status === "outgoing";
    const qualityLabel = quality === "poor" ? t("جودة الاتصال ضعيفة")
        : quality === "fair" ? t("جودة الاتصال متوسطة") : t("جودة الاتصال جيدة");
    const qualityColor = quality === "poor" ? "#F87171"
        : quality === "fair" ? "#FBBF24" : "#35E39E";
    const iconColor = (active) => (active ? "#07152F" : "#FFFFFF");
    return (
        <View testID="video-call-panel" style={styles.root}
            accessibilityLabel={t("مكالمة فيديو")}>
            {remoteStreamUrl ? (
                <RTCView testID="video-call-remote" streamURL={remoteStreamUrl}
                    objectFit="cover" style={swapped ? styles.pip : styles.main} />
            ) : (
                <View style={styles.avatarWrap}>
                    <View style={[styles.avatar, ringing && styles.avatarRinging]}>
                        <Text style={styles.avatarText}>
                            {(peerName || "?").trim().slice(0, 1).toUpperCase()}
                        </Text>
                    </View>
                </View>
            )}
            {localStreamUrl && call.cameraOn ? (
                <RTCView testID="video-call-local" streamURL={localStreamUrl}
                    objectFit="cover" mirror={call.facing === "user"}
                    style={swapped ? styles.main : styles.pip} />
            ) : null}
            <Pressable testID="video-call-pip" onPress={() => setSwapped((v) => !v)}
                accessibilityRole="button" accessibilityLabel={t("تبديل الصورة المصغرة")}
                style={styles.pipTouch} />
            <View style={styles.topBar}>
                <View style={styles.identity}>
                    <Text numberOfLines={1} style={styles.name}>
                        {peerName || t("مكالمة فيديو")}
                    </Text>
                    <Text testID="video-call-status" style={styles.status}>
                        {statusLabels(t)[call.status] || call.status}
                        {inCall && duration ? ` · ${duration}` : ""}
                    </Text>
                </View>
                <View style={styles.badges}>
                    <View style={styles.badge}>
                        <ShieldCheck size={13} color="#8BD9F4" />
                        <Text style={styles.badgeText}>{t("رقمك مخفي")}</Text>
                    </View>
                    {inCall ? (
                        <View testID="video-call-quality" style={styles.badge}>
                            <Signal size={13} color="#FFFFFF" />
                            <View style={[styles.dot, { backgroundColor: qualityColor }]} />
                            <Text style={styles.badgeText}>{qualityLabel}</Text>
                        </View>
                    ) : null}
                </View>
            </View>
            {call.status === "reconnecting" ? (
                <Text testID="video-call-reconnecting" style={styles.reconnect}>
                    {t("الاتصال ضعيف، جارٍ إعادة التوصيل…")}
                </Text>
            ) : null}
            {!turn.configured ? (
                <Text testID="video-call-turn-note" style={styles.turnNote}>
                    {t("TURN غير مهيأ بعد: قد تفشل المكالمة على بعض الشبكات (STUN فقط)")}
                </Text>
            ) : null}
            <View style={styles.dockWrap}>
                {call.status === "incoming" ? (
                    <View style={styles.incomingRow}>
                        <DockButton testID="video-call-reject" label={t("رفض")} danger
                            onPress={onReject}>
                            <PhoneOff size={24} color="#FFFFFF" />
                        </DockButton>
                        <DockButton testID="video-call-accept" label={t("قبول")} accept
                            onPress={onAccept}>
                            <Phone size={24} color="#FFFFFF" />
                        </DockButton>
                    </View>
                ) : (
                    <>
                        <View style={styles.dockRow}>
                            <DockButton testID="video-call-mute" active={call.muted}
                                label={call.muted ? t("إلغاء الكتم") : t("كتم")}
                                onPress={onToggleMute} disabled={!inCall}>
                                {call.muted ? <MicOff size={24} color={iconColor(call.muted)} />
                                    : <Mic size={24} color="#FFFFFF" />}
                            </DockButton>
                            <DockButton testID="video-call-camera" active={!call.cameraOn}
                                label={call.cameraOn ? t("إيقاف الكاميرا") : t("تشغيل الكاميرا")}
                                onPress={onToggleCamera} disabled={!inCall}>
                                {call.cameraOn ? <Video size={24} color="#FFFFFF" />
                                    : <VideoOff size={24} color="#07152F" />}
                            </DockButton>
                            <DockButton testID="video-call-switch" label={t("تبديل الكاميرا")}
                                onPress={onSwitchCamera} disabled={!inCall || !call.cameraOn}>
                                <SwitchCamera size={24} color="#FFFFFF" />
                            </DockButton>
                            {onToggleSpeaker ? (
                                <DockButton testID="video-call-speaker" active={speakerEnabled}
                                    label={t("مكبر الصوت")} onPress={onToggleSpeaker}
                                    disabled={!inCall}>
                                    {speakerEnabled
                                        ? <Volume2 size={24} color="#07152F" />
                                        : <VolumeX size={24} color="#FFFFFF" />}
                                </DockButton>
                            ) : null}
                            <DockButton testID="video-call-share" label={t("مشاركة الشاشة")}
                                disabled>
                                <MonitorUp size={24} color="#FFFFFF" />
                            </DockButton>
                            <DockButton testID="video-call-blur" label={t("تمويه الخلفية")}
                                disabled>
                                <Sparkles size={24} color="#FFFFFF" />
                            </DockButton>
                            {onMinimize ? (
                                <DockButton testID="video-call-minimize" label={t("تصغير")}
                                    onPress={onMinimize} disabled={!inCall}>
                                    <Minimize2 size={24} color="#FFFFFF" />
                                </DockButton>
                            ) : null}
                            <DockButton testID="video-call-hangup" label={t("إنهاء")} danger
                                onPress={onHangup}
                                disabled={!(inCall || call.status === "outgoing")}>
                                <PhoneOff size={24} color="#FFFFFF" />
                            </DockButton>
                        </View>
                        <Text testID="video-call-effects-note" style={styles.effectsNote}>
                            {t("مشاركة الشاشة وتمويه الخلفية يحتاجان وحدة أصلية غير مثبتة بعد")}
                        </Text>
                    </>
                )}
            </View>
        </View>
    );
}

const styles = StyleSheet.create({
    root: { flex: 1, backgroundColor: "#07152F", overflow: "hidden" },
    main: { position: "absolute", top: 0, left: 0, right: 0, bottom: 0 },
    pip: {
        position: "absolute", top: 96, end: 16, width: 112, height: 150,
        borderRadius: 18, overflow: "hidden", zIndex: 5,
    },
    pipTouch: {
        position: "absolute", top: 96, end: 16, width: 112, height: 150,
        borderRadius: 18, zIndex: 6,
    },
    avatarWrap: { flex: 1, alignItems: "center", justifyContent: "center" },
    avatar: {
        width: 144, height: 144, borderRadius: 72, alignItems: "center",
        justifyContent: "center", backgroundColor: "rgba(255,255,255,0.10)",
        borderWidth: 1, borderColor: "rgba(139,217,244,0.55)",
    },
    avatarRinging: { borderWidth: 3, borderColor: "#8BD9F4" },
    avatarText: { color: "#8BD9F4", fontSize: 52, fontWeight: "700" },
    topBar: {
        position: "absolute", top: 0, left: 0, right: 0, zIndex: 10,
        flexDirection: "row", justifyContent: "space-between",
        paddingHorizontal: 20, paddingTop: 52, paddingBottom: 16,
        backgroundColor: "rgba(0,0,0,0.35)",
    },
    identity: { flex: 1, minWidth: 0 },
    name: { color: "#FFFFFF", fontSize: 20, fontWeight: "700" },
    status: { color: "#CBD5E1", fontSize: 13, marginTop: 2 },
    badges: { alignItems: "flex-end", gap: 6 },
    badge: {
        flexDirection: "row", alignItems: "center", gap: 5,
        borderWidth: 1, borderColor: "rgba(255,255,255,0.25)",
        backgroundColor: "rgba(0,0,0,0.40)", borderRadius: 999,
        paddingHorizontal: 9, paddingVertical: 4,
    },
    badgeText: { color: "#FFFFFF", fontSize: 11 },
    dot: { width: 8, height: 8, borderRadius: 4 },
    reconnect: {
        position: "absolute", top: 150, alignSelf: "center", zIndex: 10,
        backgroundColor: "rgba(251,191,36,0.92)", color: "#451A03",
        borderRadius: 999, paddingHorizontal: 12, paddingVertical: 5,
        fontSize: 12, fontWeight: "700", overflow: "hidden",
    },
    turnNote: {
        position: "absolute", top: 186, left: 20, right: 140, zIndex: 10,
        backgroundColor: "rgba(0,0,0,0.50)", color: "#FDE68A",
        borderRadius: 12, paddingHorizontal: 10, paddingVertical: 7, fontSize: 11,
    },
    dockWrap: {
        position: "absolute", left: 0, right: 0, bottom: 0, zIndex: 10,
        paddingHorizontal: 14, paddingBottom: 30, paddingTop: 14,
        backgroundColor: "rgba(0,0,0,0.40)",
    },
    dockRow: {
        flexDirection: "row", flexWrap: "wrap", justifyContent: "center", gap: 10,
    },
    incomingRow: {
        flexDirection: "row", justifyContent: "space-between",
        paddingHorizontal: 36,
    },
    dockBtn: {
        width: 58, height: 58, borderRadius: 29, alignItems: "center",
        justifyContent: "center", gap: 2,
        backgroundColor: "rgba(255,255,255,0.14)",
    },
    dockDanger: { backgroundColor: "#EF4444" },
    dockAccept: { backgroundColor: "#10B981" },
    dockActive: { backgroundColor: "#8BD9F4" },
    dockDisabled: { opacity: 0.38 },
    dockPressed: { transform: [{ scale: 0.94 }] },
    dockLabel: { color: "#FFFFFF", fontSize: 8, fontWeight: "700", maxWidth: 54 },
    dockLabelActive: { color: "#07152F" },
    effectsNote: {
        color: "#94A3B8", fontSize: 10, textAlign: "center", marginTop: 9,
    },
});
