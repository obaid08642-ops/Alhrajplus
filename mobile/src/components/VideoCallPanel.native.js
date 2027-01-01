// Competitor-grade mobile video-call surface (FaceTime/WhatsApp class):
// full-bleed remote, tap-to-swap PiP local, identity/status/quality bar,
// bottom icon dock. Presentational: NativeVoiceCall owns the
// RTCPeerConnection and signaling. Honest limits: screen share and
// background blur need native modules not in the bundle, so those dock
// buttons render disabled with a note instead of faking the feature;
// TURN status is surfaced, never hidden.
import React, { useCallback, useRef, useState } from "react";
import { View, Text, Pressable, StyleSheet } from "react-native";
import { RTCView } from "react-native-webrtc";
import {
    Mic, MicOff, Phone, PhoneOff, Video, VideoOff, SwitchCamera,
    Volume2, VolumeX, MonitorUp, Sparkles, Minimize2, ShieldCheck, Signal,
} from "lucide-react-native";
import { turnStatus } from "../chatClientState";
import { useI18n } from "../I18nContext";
import { colors } from "../theme";
import { useThemeMode } from "../ThemeContext";

function field(obj, key) {
  try { return obj?.[key]; } catch (_) { return undefined; }
}
function recordOf(v) {
  return v && typeof v === "object" && !Array.isArray(v) ? v : {};
}
function plainCopyOf(v) {
  const rec = recordOf(v);
  const out = {};
  let keys = [];
  try { keys = Object.keys(rec).slice(0, 200); } catch (_) { keys = []; }
  for (const key of keys) out[key] = field(rec, key);
  return out;
}
function safeHookValue(fn) {
  try { return fn(); } catch (_) { return null; }
}
function textOf(v, max = 500) {
  if (typeof v === "string") return v.slice(0, max);
  if (typeof v === "number" && Number.isFinite(v)) return String(v).slice(0, max);
  return "";
}
function idOf(v) {
  const s = textOf(v, 200).trim();
  return s || "";
}
function rowsOf(v) {
  if (!Array.isArray(v)) return [];
  const out = [];
  for (const row of v.slice(0, 500)) {
    if (row && typeof row === "object" && !Array.isArray(row)) out.push(plainCopyOf(row));
  }
  return out;
}
function itemsOf(data) {
  return rowsOf(field(data, "items"));
}
function finiteOf(v, fallback = 0) {
  try {
    const num = typeof v === "number" || typeof v === "string" ? Number(v) : NaN;
    return Number.isFinite(num) ? num : fallback;
  } catch (_) { return fallback; }
}
function numberTextOf(v) {
  return finiteOf(v, 0).toLocaleString("en-US");
}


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

function DockButton(props) { const { palette } = useThemeMode(); const styles = makeStyles_styles(palette);
    const testID = textOf(field(props, "testID"), 100) || undefined;
    const label = textOf(field(props, "label"), 200);
    const onPress = field(props, "onPress");
    const active = field(props, "active") === true;
    const danger = field(props, "danger") === true;
    const accept = field(props, "accept") === true;
    const disabled = field(props, "disabled") === true || typeof onPress !== "function";
    const children = field(props, "children");
    const pressRef = useRef(0);
    const pressOnce = () => {
        if (disabled) return;
        const now = Date.now();
        if (now - pressRef.current < 600) return; // double-tap accept/hangup guard
        pressRef.current = now;
        try {
            const result = onPress();
            if (result && typeof result.catch === "function") result.catch(() => {});
        } catch (_) {}
    };
    return (
        <Pressable testID={testID} onPress={pressOnce} disabled={disabled}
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

export default function VideoCallPanel(props) { const { palette } = useThemeMode(); const styles = makeStyles_styles(palette);
    const rawCall = field(props, "call");
    const call = rawCall && typeof rawCall === "object" && !Array.isArray(rawCall) ? plainCopyOf(rawCall) : null;
    const iceResponse = field(props, "iceResponse");
    const localStreamUrl = textOf(field(props, "localStreamUrl"), 2000);
    const remoteStreamUrl = textOf(field(props, "remoteStreamUrl"), 2000);
    const peerName = textOf(field(props, "peerName"), 200).trim();
    const duration = textOf(field(props, "duration"), 50);
    const quality = textOf(field(props, "quality"), 50);
    const speakerEnabled = field(props, "speakerEnabled") === true;
    const onAccept = field(props, "onAccept");
    const onReject = field(props, "onReject");
    const onHangup = field(props, "onHangup");
    const onToggleMute = field(props, "onToggleMute");
    const onToggleCamera = field(props, "onToggleCamera");
    const onSwitchCamera = field(props, "onSwitchCamera");
    const onToggleSpeaker = field(props, "onToggleSpeaker");
    const onMinimize = field(props, "onMinimize");
    const tRaw = field(safeHookValue(useI18n), "t");
    const t = useCallback((v) => { try { const r = typeof tRaw === "function" ? tRaw(v) : v; return typeof r === "string" && r ? r.slice(0, 500) : v; } catch (_) { return v; } }, [tRaw]);
    const [swapped, setSwapped] = useState(false);
    const status = textOf(field(call, "status"), 50);
    if (!call || status === "idle" || !status) return null;
    const muted = field(call, "muted") === true;
    const cameraOn = field(call, "cameraOn") === true;
    const facing = textOf(field(call, "facing"), 50);
    let turn = {};
    try { turn = recordOf(turnStatus(iceResponse)); } catch (_) { turn = {}; }
    const turnConfigured = field(turn, "configured") === true;
    const inCall = ["connecting", "connected", "reconnecting"].includes(status);
    const ringing = status === "incoming" || status === "outgoing";
    const qualityLabel = quality === "poor" ? t("جودة الاتصال ضعيفة")
        : quality === "fair" ? t("جودة الاتصال متوسطة") : t("جودة الاتصال جيدة");
    const qualityColor = quality === "poor" ? palette.danger
        : quality === "fair" ? palette.warning : palette.success;
    const iconColor = (active) => (active ? colors.brandBlack : colors.surface);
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
                            {(peerName || "?").slice(0, 1).toUpperCase()}
                        </Text>
                    </View>
                </View>
            )}
            {localStreamUrl && cameraOn ? (
                <RTCView testID="video-call-local" streamURL={localStreamUrl}
                    objectFit="cover" mirror={facing === "user"}
                    style={swapped ? styles.main : styles.pip} />
            ) : null}
            <Pressable testID="video-call-pip" onPress={() => setSwapped((v) => !v)}
                accessibilityRole="button" accessibilityLabel={t("تبديل الصورة المصغرة")}
                accessibilityState={{ selected: swapped }}
                style={styles.pipTouch} />
            <View style={styles.topBar}>
                <View style={styles.identity}>
                    <Text numberOfLines={1} style={styles.name}>
                        {peerName || t("مكالمة فيديو")}
                    </Text>
                    <Text testID="video-call-status" style={styles.status} accessibilityLiveRegion="polite">
                        {textOf(field(statusLabels(t), status), 200) || t("مكالمة فيديو")}
                        {inCall && duration ? ` · ${duration}` : ""}
                    </Text>
                </View>
                <View style={styles.badges}>
                    <View style={styles.badge}>
                        <ShieldCheck size={16} color={palette.primaryTint} />
                        <Text style={styles.badgeText}>{t("رقمك مخفي")}</Text>
                    </View>
                    {inCall ? (
                        <View testID="video-call-quality" style={styles.badge}>
                            <Signal size={16} color={palette.onMedia} />
                            <View style={[styles.dot, { backgroundColor: qualityColor }]} />
                            <Text style={styles.badgeText}>{qualityLabel}</Text>
                        </View>
                    ) : null}
                </View>
            </View>
            {status === "reconnecting" ? (
                <Text testID="video-call-reconnecting" style={styles.reconnect}>
                    {t("الاتصال ضعيف، جارٍ إعادة التوصيل…")}
                </Text>
            ) : null}
            {!turnConfigured ? (
                <Text testID="video-call-turn-note" style={styles.turnNote}>
                    {t("TURN غير مهيأ بعد: قد تفشل المكالمة على بعض الشبكات (STUN فقط)")}
                </Text>
            ) : null}
            <View style={styles.dockWrap}>
                {status === "incoming" ? (
                    <View style={styles.incomingRow}>
                        <DockButton testID="video-call-reject" label={t("رفض")} danger
                            onPress={onReject}>
                            <PhoneOff size={26} color={palette.onMedia} />
                        </DockButton>
                        <DockButton testID="video-call-accept" label={t("قبول")} accept
                            onPress={onAccept}>
                            <Phone size={26} color={palette.onMedia} />
                        </DockButton>
                    </View>
                ) : (
                    <>
                        <View style={styles.dockRow}>
                            <DockButton testID="video-call-mute" active={muted}
                                label={muted ? t("إلغاء الكتم") : t("كتم")}
                                onPress={onToggleMute} disabled={!inCall}>
                                {muted ? <MicOff size={26} color={iconColor(muted)} />
                                    : <Mic size={26} color={palette.onMedia} />}
                            </DockButton>
                            <DockButton testID="video-call-camera" active={!cameraOn}
                                label={cameraOn ? t("إيقاف الكاميرا") : t("تشغيل الكاميرا")}
                                onPress={onToggleCamera} disabled={!inCall}>
                                {cameraOn ? <Video size={26} color={palette.onMedia} />
                                    : <VideoOff size={26} color={palette.brandBlack} />}
                            </DockButton>
                            <DockButton testID="video-call-switch" label={t("تبديل الكاميرا")}
                                onPress={onSwitchCamera} disabled={!inCall || !cameraOn}>
                                <SwitchCamera size={26} color={palette.onMedia} />
                            </DockButton>
                            {typeof onToggleSpeaker === "function" ? (
                                <DockButton testID="video-call-speaker" active={speakerEnabled}
                                    label={t("مكبر الصوت")} onPress={onToggleSpeaker}
                                    disabled={!inCall}>
                                    {speakerEnabled
                                        ? <Volume2 size={26} color={palette.brandBlack} />
                                        : <VolumeX size={26} color={palette.onMedia} />}
                                </DockButton>
                            ) : null}
                            <DockButton testID="video-call-share" label={t("مشاركة الشاشة")}
                                disabled>
                                <MonitorUp size={26} color={palette.onMedia} />
                            </DockButton>
                            <DockButton testID="video-call-blur" label={t("تمويه الخلفية")}
                                disabled>
                                <Sparkles size={26} color={palette.onMedia} />
                            </DockButton>
                            {typeof onMinimize === "function" ? (
                                <DockButton testID="video-call-minimize" label={t("تصغير")}
                                    onPress={onMinimize} disabled={!inCall}>
                                    <Minimize2 size={26} color={palette.onMedia} />
                                </DockButton>
                            ) : null}
                            <DockButton testID="video-call-hangup" label={t("إنهاء")} danger
                                onPress={onHangup}
                                disabled={!(inCall || status === "outgoing")}>
                                <PhoneOff size={26} color={palette.onMedia} />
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

const makeStyles_styles = (palette) => StyleSheet.create({
    root: { flex: 1, backgroundColor: palette.brandBlack, overflow: "hidden" },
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
        justifyContent: "center", backgroundColor: palette.onMediaSoft,
        borderWidth: 1, borderColor: palette.primaryTintBg,
    },
    avatarRinging: { borderWidth: 3, borderColor: palette.primaryTint },
    avatarText: { color: palette.primaryTint, fontSize: 52, fontWeight: "700" },
    topBar: {
        position: "absolute", top: 0, left: 0, right: 0, zIndex: 10,
        flexDirection: "row", justifyContent: "space-between",
        paddingHorizontal: 20, paddingTop: 52, paddingBottom: 16,
        backgroundColor: palette.mediaOverlay,
    },
    identity: { flex: 1, minWidth: 0 },
    name: { color: palette.onMedia, fontSize: 20, fontWeight: "700" },
    status: { color: palette.onMedia, opacity: 0.8, fontSize: 14, marginTop: 2 },
    badges: { alignItems: "flex-end", gap: 6 },
    badge: {
        flexDirection: "row", alignItems: "center", gap: 5,
        borderWidth: 1, borderColor: palette.onMediaSoft,
        backgroundColor: palette.mediaOverlay, borderRadius: 999,
        paddingHorizontal: 9, paddingVertical: 4,
    },
    badgeText: { color: palette.onMedia, fontSize: 12 },
    dot: { width: 8, height: 8, borderRadius: 4 },
    reconnect: {
        position: "absolute", top: 150, alignSelf: "center", zIndex: 10,
        backgroundColor: palette.warningBg, color: palette.warning,
        borderRadius: 999, paddingHorizontal: 12, paddingVertical: 5,
        fontSize: 12, fontWeight: "700", overflow: "hidden",
    },
    turnNote: {
        position: "absolute", top: 186, left: 20, right: 140, zIndex: 10,
        backgroundColor: palette.mediaOverlay, color: palette.lime,
        borderRadius: 12, paddingHorizontal: 10, paddingVertical: 7, fontSize: 12,
    },
    dockWrap: {
        position: "absolute", left: 0, right: 0, bottom: 0, zIndex: 10,
        paddingHorizontal: 14, paddingBottom: 30, paddingTop: 14,
        backgroundColor: palette.mediaOverlay,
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
        backgroundColor: palette.onMediaSoft,
    },
    dockDanger: { backgroundColor: palette.notify },
    dockAccept: { backgroundColor: palette.success },
    dockActive: { backgroundColor: palette.primaryTint },
    dockDisabled: { opacity: 0.38 },
    dockPressed: { transform: [{ scale: 0.94 }] },
    dockLabel: { color: palette.onMedia, fontSize: 12, fontWeight: "700", maxWidth: 54 },
    dockLabelActive: { color: palette.onBubbleOwn },
    effectsNote: {
        color: palette.onMedia, opacity: 0.8, fontSize: 12, textAlign: "center", marginTop: 9,
    },
});
