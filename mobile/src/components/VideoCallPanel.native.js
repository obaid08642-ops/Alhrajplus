// Phase 4 mobile video-call panel. Presentational: NativeVoiceCall
// owns RTCPeerConnection/signaling (react-native-webrtc already in the
// bundle); this renders RTCView surfaces + controls and honest TURN
// status. testIDs are the Maestro hooks.
import React from "react";
import { View, Text, Pressable } from "react-native";
import { RTCView } from "react-native-webrtc";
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

export default function VideoCallPanel({ call, iceResponse, localStreamUrl,
    remoteStreamUrl, onAccept, onReject, onHangup, onToggleMute,
    onToggleCamera, onSwitchCamera }) {
    const { t } = useI18n();
    if (!call || call.status === "idle") return null;
    const turn = turnStatus(iceResponse);
    const inCall = ["connecting", "connected", "reconnecting"].includes(call.status);
    const btn = (testID, label, onPress, show = true) => (show ? (
        <Pressable key={testID} testID={testID} onPress={onPress}
            accessibilityLabel={label}><Text>{label}</Text></Pressable>) : null);
    return (
        <View testID="video-call-panel">
            {remoteStreamUrl ? (
                <RTCView testID="video-call-remote" streamURL={remoteStreamUrl}
                    objectFit="cover" />) : null}
            {localStreamUrl && call.cameraOn ? (
                <RTCView testID="video-call-local" streamURL={localStreamUrl}
                    objectFit="cover" mirror={call.facing === "user"} />) : null}
            <Text testID="video-call-status">{statusLabels(t)[call.status] || call.status}</Text>
            {!turn.configured ? (
                <Text testID="video-call-turn-note">
                    {t("TURN غير مهيأ بعد: قد تفشل المكالمة على بعض الشبكات (STUN فقط)")}
                </Text>) : null}
            {btn("video-call-accept", t("قبول"), onAccept, call.status === "incoming")}
            {btn("video-call-reject", t("رفض"), onReject, call.status === "incoming")}
            {btn("video-call-mute", call.muted ? t("إلغاء الكتم") : t("كتم"), onToggleMute, inCall)}
            {btn("video-call-camera", call.cameraOn ? t("إيقاف الكاميرا") : t("تشغيل الكاميرا"),
                onToggleCamera, inCall && call.video)}
            {btn("video-call-switch", t("تبديل الكاميرا"), onSwitchCamera, inCall && call.video)}
            {btn("video-call-hangup", t("إنهاء"), onHangup,
                inCall || call.status === "outgoing")}
        </View>
    );
}
