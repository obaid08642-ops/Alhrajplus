import { useEffect, useRef, useState } from "react";
import { View, Text, TouchableOpacity, Modal, StyleSheet } from "react-native";
import { colors } from "../theme";
import { useI18n } from "../I18nContext";
import { useThemeMode } from "../ThemeContext";

// QR scanner for the deal-receipt code (payload:
// shaary://deal-receipt/{id}?code={code}). expo-camera is
// required lazily so a build without the native module degrades to
// manual code entry instead of crashing.
const RECEIPT_CODE_MAX = 256;

function receiptCodeOf(value) {
    if (typeof value !== "string") return "";
    const code = value.trim();
    if (!code || code.length > RECEIPT_CODE_MAX) return "";
    if (/[\s\u0000-\u001f\u007f]/.test(code)) return "";
    return code;
}

export function extractReceiptCode(raw) {
    if (typeof raw !== "string") return "";
    const text = raw.trim();
    if (!text || text.length > 2048) return "";
    const match = text.match(/[#?&]code=([^&#\s]+)/);
    if (!match) {
        // A scanned URL without a code is not itself a receipt code;
        // never submit the whole untrusted payload as one.
        if (/^[a-z][a-z0-9+.-]*:/i.test(text)) return "";
        return receiptCodeOf(text);
    }
    // A scanned QR is untrusted input: a malformed % escape makes
    // decodeURIComponent throw URIError and crash the scanner.
    // Fall back to the raw captured value; the server validates it.
    let decoded;
    try { decoded = decodeURIComponent(match[1]); } catch (_) { decoded = match[1]; }
    return receiptCodeOf(decoded);
}

export function qrScanVisibleOf(visible) {
    return visible === true;
}

function field(obj, key) {
    try {
        return obj?.[key];
    } catch (_) {
        return undefined;
    }
}
function safeT(useI18nFn, cap) {
    // A missing/throwing i18n context (provider not yet mounted,
    // malformed value) degrades to the source Arabic label, never a
    // crash of the host screen. t throwing / returning a non-string
    // or a huge value likewise falls back instead of handing <Text>
    // an object child or an unbounded string.
    let i18n = null;
    try { i18n = useI18nFn(); } catch (_) { i18n = null; }
    const tRaw = field(i18n, "t");
    return (key) => {
        try {
            const value = typeof tRaw === "function" ? tRaw(key) : null;
            return typeof value === "string" && value ? value.slice(0, cap) : key;
        } catch (_) {
            return key;
        }
    };
}
export function qrPermissionGrantedOf(permission) {
    // A throwing granted/data getter is untrusted input: not granted
    // / no code, never a crash of the scanner.
    return !!permission && typeof permission === "object"
        && field(permission, "granted") === true;
}

export function qrScanEventCodeOf(event) {
    if (!event || typeof event !== "object" || Array.isArray(event)) return "";
    return extractReceiptCode(field(event, "data"));
}


function ScannerInner(props = {}) { const { palette } = useThemeMode(); const s = makeStyles_s(palette);
    // Omitted/null props, throwing prop getters, a missing/throwing
    // i18n context, and a throwing or non-function permission hook
    // (or throwing entries in its result) degrade to the permission
    // screen with the source Arabic copy, never a scanner crash.
    const CameraView = field(props, "CameraView");
    const useCameraPermissions = field(props, "useCameraPermissions");
    const onCode = field(props, "onCode");
    const onClose = field(props, "onClose");
    const t = safeT(useI18n, 500);
    const scannedRef = useRef(false);
    const closeRef = useRef(false);
    const permissionRef = useRef(false);
    const [requesting, setRequesting] = useState(false);
    let hookResult = null;
    try { hookResult = useCameraPermissions(); } catch (_) { hookResult = null; }
    let permission = null;
    let requestPermission = null;
    try {
        if (Array.isArray(hookResult)) {
            permission = field(hookResult, 0);
            requestPermission = field(hookResult, 1);
        }
    } catch (_) { permission = null; requestPermission = null; }
    const safeClose = () => {
        if (closeRef.current) return; // double-tap guard
        closeRef.current = true;
        try {
            if (typeof onClose === "function") onClose();
        } catch (_) { closeRef.current = false; }
    };
    const handleScan = (event) => {
        if (scannedRef.current) return;
        const code = qrScanEventCodeOf(event);
        if (!code || typeof onCode !== "function") return;
        scannedRef.current = true;
        try { onCode(code); } catch (_) { scannedRef.current = false; }
    };
    if (!qrPermissionGrantedOf(permission)) {
        return (
            <View style={s.center} testID="qr-scan-permission">
                <Text style={s.body}>{t("امسح رمز QR")}</Text>
                <TouchableOpacity style={s.btn} accessibilityRole="button" testID="qr-scan-permission-btn"
                    accessibilityLabel={t("امسح رمز QR")}
                    disabled={requesting}
                    accessibilityState={{ disabled: requesting, busy: requesting }}
                    onPress={() => {
                        if (typeof requestPermission !== "function") return;
                        if (permissionRef.current) return; // re-entry guard
                        permissionRef.current = true;
                        setRequesting(true);
                        const release = () => {
                            permissionRef.current = false;
                            setRequesting(false);
                        };
                        try {
                            const pending = requestPermission();
                            if (pending && typeof pending.then === "function") {
                                pending.then(release, release);
                            } else release();
                        } catch (_) { release(); /* permission UI stays up */ }
                    }}>
                    <Text style={s.btnText}>{t("امسح رمز QR")}</Text>
                </TouchableOpacity>
                <TouchableOpacity style={s.btn} accessibilityRole="button"
                    accessibilityLabel={t("إلغاء")} onPress={safeClose} testID="qr-scan-cancel-btn">
                    <Text style={s.btnText}>{t("إلغاء")}</Text>
                </TouchableOpacity>
            </View>
        );
    }
    return (
        <View style={s.fill} testID="qr-scan-camera">
            <CameraView style={s.fill} facing="back"
                barcodeScannerSettings={{ barcodeTypes: ["qr"] }}
                onBarcodeScanned={handleScan} />
            <TouchableOpacity style={[s.btn, s.close]} accessibilityRole="button"
                accessibilityLabel={t("إلغاء")} onPress={safeClose} testID="qr-scan-cancel-btn">
                <Text style={s.btnText}>{t("إلغاء")}</Text>
            </TouchableOpacity>
        </View>
    );
}

export default function QrScanModalMobile(props = {}) { const { palette } = useThemeMode(); const s = makeStyles_s(palette);
    // Omitted/null props, throwing prop getters, and a missing or
    // throwing i18n context are a hidden modal or the manual-entry
    // fallback with the source Arabic copy, not a crash. A throwing
    // getter on the lazily required camera module likewise degrades
    // to manual entry instead of taking the modal down.
    const visible = field(props, "visible");
    const onCode = field(props, "onCode");
    const onClose = field(props, "onClose");
    const t = safeT(useI18n, 500);
    // Hook before the conditional return (S27): useRef after
    // `if (!visible) return null` changed hook count on open and
    // crashed. Reset the double-tap guard on each open instead.
    const closeRef = useRef(false);
    const isVisible = qrScanVisibleOf(visible);
    useEffect(() => { if (isVisible) closeRef.current = false; }, [isVisible]);
    if (!isVisible) return null;
    const safeClose = () => {
        if (closeRef.current) return; // double-tap guard
        closeRef.current = true;
        try {
            if (typeof onClose === "function") onClose();
        } catch (_) { closeRef.current = false; }
    };
    let camera = null;
    try {
        // eslint-disable-next-line global-require
        camera = require("expo-camera");
    } catch (_) { camera = null; }
    const CameraView = field(camera, "CameraView");
    const useCameraPermissions = field(camera, "useCameraPermissions");
    return (
        <Modal visible animationType="slide" onRequestClose={safeClose} accessibilityViewIsModal>
            {CameraView && (typeof CameraView === "function"
                || (typeof CameraView === "object"))
                && typeof useCameraPermissions === "function" ? (
                <ScannerInner CameraView={CameraView}
                    useCameraPermissions={useCameraPermissions}
                    onCode={onCode} onClose={onClose} />
            ) : (
                <View style={s.center} testID="qr-scan-unavailable">
                    <Text style={s.body}>
                        {t("تعذر فتح الكاميرا — أدخل الرمز يدويًا")}
                    </Text>
                    <TouchableOpacity style={s.btn} accessibilityRole="button"
                        accessibilityLabel={t("إلغاء")} onPress={safeClose} testID="qr-scan-cancel-btn">
                        <Text style={s.btnText}>{t("إلغاء")}</Text>
                    </TouchableOpacity>
                </View>
            )}
        </Modal>
    );
}

const colorOf = (key, fallback) =>
    typeof colors?.[key] === "string" && colors[key] ? colors[key] : fallback;

const makeStyles_s = (palette) => StyleSheet.create({
    fill: { flex: 1 },
    center: { flex: 1, alignItems: "center", justifyContent: "center", padding: 24, gap: 12, backgroundColor: colorOf("bg", palette.surface) },
    body: { fontSize: 14, color: colorOf("text", palette.brandBlack), textAlign: "center" },
    btn: { minHeight: 44, justifyContent: "center", paddingHorizontal: 18, borderRadius: 999, borderWidth: 1, borderColor: colorOf("border", palette.border), backgroundColor: colorOf("surface", palette.surface) },
    btnText: { fontSize: 13, fontWeight: "700", color: colorOf("text", palette.brandBlack) },
    close: { position: "absolute", bottom: 32, alignSelf: "center" },
});
