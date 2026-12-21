import { useRef } from "react";
import { View, Text, TouchableOpacity, Modal, StyleSheet } from "react-native";
import { colors } from "../theme";
import { useI18n } from "../I18nContext";

// QR scanner for the deal-receipt code (payload:
// alhrajplus://deal-receipt/{id}?code={code}). expo-camera is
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

export function qrPermissionGrantedOf(permission) {
    return !!permission && typeof permission === "object"
        && permission.granted === true;
}

export function qrScanEventCodeOf(event) {
    if (!event || typeof event !== "object" || Array.isArray(event)) return "";
    return extractReceiptCode(event.data);
}


function ScannerInner({ CameraView, useCameraPermissions, onCode, onClose }) {
    const { t } = useI18n();
    const scannedRef = useRef(false);
    const hookResult = useCameraPermissions();
    const permission = Array.isArray(hookResult) ? hookResult[0] : null;
    const requestPermission = Array.isArray(hookResult) ? hookResult[1] : null;
    const safeClose = () => {
        if (typeof onClose === "function") onClose();
    };
    if (!qrPermissionGrantedOf(permission)) {
        return (
            <View style={s.center} testID="qr-scan-permission">
                <Text style={s.body}>{t("امسح رمز QR")}</Text>
                <TouchableOpacity style={s.btn} accessibilityRole="button" testID="qr-scan-permission-btn"
                    accessibilityLabel={t("امسح رمز QR")}
                    onPress={() => {
                        if (typeof requestPermission !== "function") return;
                        try {
                            const pending = requestPermission();
                            if (pending && typeof pending.catch === "function") {
                                pending.catch(() => {});
                            }
                        } catch (_) { /* permission UI stays up */ }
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
                onBarcodeScanned={(event) => {
                    if (scannedRef.current) return;
                    const code = qrScanEventCodeOf(event);
                    if (!code || typeof onCode !== "function") return;
                    scannedRef.current = true;
                    onCode(code);
                }} />
            <TouchableOpacity style={[s.btn, s.close]} accessibilityRole="button"
                accessibilityLabel={t("إلغاء")} onPress={safeClose} testID="qr-scan-cancel-btn">
                <Text style={s.btnText}>{t("إلغاء")}</Text>
            </TouchableOpacity>
        </View>
    );
}

export default function QrScanModalMobile({ visible, onCode, onClose }) {
    const { t } = useI18n();
    if (!qrScanVisibleOf(visible)) return null;
    const safeClose = () => {
        if (typeof onClose === "function") onClose();
    };
    let camera = null;
    try {
        // eslint-disable-next-line global-require
        camera = require("expo-camera");
    } catch (_) { camera = null; }
    return (
        <Modal visible animationType="slide" onRequestClose={safeClose}>
            {camera && (typeof camera.CameraView === "function"
                || (camera.CameraView && typeof camera.CameraView === "object"))
                && typeof camera.useCameraPermissions === "function" ? (
                <ScannerInner CameraView={camera.CameraView}
                    useCameraPermissions={camera.useCameraPermissions}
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

const s = StyleSheet.create({
    fill: { flex: 1 },
    center: { flex: 1, alignItems: "center", justifyContent: "center", padding: 24, gap: 12, backgroundColor: colors.bg },
    body: { fontSize: 14, color: colors.text, textAlign: "center" },
    btn: { minHeight: 44, justifyContent: "center", paddingHorizontal: 18, borderRadius: 999, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.surface },
    btnText: { fontSize: 13, fontWeight: "800", color: colors.text },
    close: { position: "absolute", bottom: 32, alignSelf: "center" },
});
