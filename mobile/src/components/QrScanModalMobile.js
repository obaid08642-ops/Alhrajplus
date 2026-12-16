import { View, Text, TouchableOpacity, Modal, StyleSheet } from "react-native";
import { colors } from "../theme";
import { useI18n } from "../I18nContext";

// QR scanner for the deal-receipt code (payload:
// alhrajplus://deal-receipt/{id}?code={code}). expo-camera is
// required lazily so a build without the native module degrades to
// manual code entry instead of crashing.
export function extractReceiptCode(raw) {
    const text = String(raw || "").trim();
    const match = text.match(/[?&]code=([^&\s]+)/);
    if (!match) return text;
    // A scanned QR is untrusted input: a malformed % escape makes
    // decodeURIComponent throw URIError and crash the scanner.
    // Fall back to the raw captured value; the server validates it.
    try { return decodeURIComponent(match[1]); } catch (_) { return match[1]; }
}

function ScannerInner({ CameraView, useCameraPermissions, onCode, onClose }) {
    const { t } = useI18n();
    const [permission, requestPermission] = useCameraPermissions();
    if (!permission?.granted) {
        return (
            <View style={s.center} testID="qr-scan-permission">
                <Text style={s.body}>{t("امسح رمز QR")}</Text>
                <TouchableOpacity style={s.btn} accessibilityRole="button" testID="qr-scan-permission-btn"
                    accessibilityLabel={t("امسح رمز QR")}
                    onPress={requestPermission}>
                    <Text style={s.btnText}>{t("امسح رمز QR")}</Text>
                </TouchableOpacity>
                <TouchableOpacity style={s.btn} accessibilityRole="button"
                    accessibilityLabel={t("إلغاء")} onPress={onClose} testID="qr-scan-cancel-btn">
                    <Text style={s.btnText}>{t("إلغاء")}</Text>
                </TouchableOpacity>
            </View>
        );
    }
    return (
        <View style={s.fill} testID="qr-scan-camera">
            <CameraView style={s.fill} facing="back"
                barcodeScannerSettings={{ barcodeTypes: ["qr"] }}
                onBarcodeScanned={({ data }) => onCode(extractReceiptCode(data))} />
            <TouchableOpacity style={[s.btn, s.close]} accessibilityRole="button"
                accessibilityLabel={t("إلغاء")} onPress={onClose} testID="qr-scan-cancel-btn">
                <Text style={s.btnText}>{t("إلغاء")}</Text>
            </TouchableOpacity>
        </View>
    );
}

export default function QrScanModalMobile({ visible, onCode, onClose }) {
    const { t } = useI18n();
    if (!visible) return null;
    let camera = null;
    try {
        // eslint-disable-next-line global-require
        camera = require("expo-camera");
    } catch (_) { camera = null; }
    return (
        <Modal visible animationType="slide" onRequestClose={onClose}>
            {camera?.CameraView && camera?.useCameraPermissions ? (
                <ScannerInner CameraView={camera.CameraView}
                    useCameraPermissions={camera.useCameraPermissions}
                    onCode={onCode} onClose={onClose} />
            ) : (
                <View style={s.center} testID="qr-scan-unavailable">
                    <Text style={s.body}>
                        {t("تعذر فتح الكاميرا — أدخل الرمز يدويًا")}
                    </Text>
                    <TouchableOpacity style={s.btn} accessibilityRole="button"
                        accessibilityLabel={t("إلغاء")} onPress={onClose} testID="qr-scan-cancel-btn">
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
