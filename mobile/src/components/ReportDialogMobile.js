import { useEffect, useRef, useState } from "react";
import {
  Modal, Pressable, ScrollView, StyleSheet, Text, TextInput, TouchableOpacity, View,
} from "react-native";
import { useI18n } from "../I18nContext";
import {
  REPORT_REASONS, REPORT_REASON_LABELS, normalizeReportReason,
} from "../reportReasons";
import { useThemeMode } from "../ThemeContext";

// S08-C: one confirm + canonical reason + optional details dialog for
// every mobile report entry point. onSubmit(reason, details) must
// throw on failure: the dialog stays open and shows the error.
export default function ReportDialogMobile(props) { const { palette } = useThemeMode(); const styles = makeStyles_styles(palette);
  const visible = props?.visible === true;
  const title = typeof props?.title === "string" ? props.title : "";
  const initialReason = props?.initialReason;
  const initialDetails = typeof props?.initialDetails === "string" ? props.initialDetails.slice(0, 1000) : "";
  const contextPreview = typeof props?.contextPreview === "string" ? props.contextPreview.trim().slice(0, 500) : "";
  const onClose = typeof props?.onClose === "function" ? props.onClose : () => {};
  const onSubmit = typeof props?.onSubmit === "function" ? props.onSubmit : null;
  let t = (s) => s;
  try {
    const ctx = useI18n();
    if (ctx && typeof ctx.t === "function") t = ctx.t;
  } catch (_) { /* Arabic source strings still render */ }
  const [reason, setReason] = useState(() => normalizeReportReason(initialReason));
  const [details, setDetails] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const busyRef = useRef(false);

  useEffect(() => {
    if (visible) {
      setReason(normalizeReportReason(initialReason));
      setDetails(initialDetails);
      setError("");
    }
  }, [visible, initialReason, initialDetails]);

  if (!visible) return null;

  const submit = async () => {
    if (busyRef.current || !onSubmit) return;
    busyRef.current = true;
    setBusy(true); setError("");
    try {
      await onSubmit(normalizeReportReason(reason),
        details.trim().slice(0, 1000));
      onClose();
    } catch (_) {
      setError(t("تعذر إرسال البلاغ"));
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  };

  return (
    <Modal visible transparent animationType="fade" onRequestClose={onClose}>
      <View style={styles.backdrop} testID="report-dialog">
        <Pressable accessibilityRole="button" accessibilityLabel="إغلاق" onPress={onClose} style={{ position: "absolute", top: 0, bottom: 0, start: 0, end: 0 }} />
        <ScrollView style={styles.cardScroll} contentContainerStyle={styles.card}>
          <Text style={styles.title}>{title || t("إبلاغ")}</Text>
          <Text style={styles.label}>{t("اختر سبب الإبلاغ")}</Text>
          <View style={styles.chips}>
            {REPORT_REASONS.map((code) => (
              <TouchableOpacity key={code} disabled={busy}
                onPress={() => setReason(code)}
                accessibilityRole="button"
                accessibilityLabel={t(REPORT_REASON_LABELS[code])}
                accessibilityState={{ selected: reason === code, disabled: busy }}
                testID={`report-reason-${code}`}
                style={[styles.chip, reason === code && styles.chipActive]}>
                <Text style={[styles.chipText,
                  reason === code && styles.chipTextActive]}>
                  {t(REPORT_REASON_LABELS[code])}
                </Text>
              </TouchableOpacity>
            ))}
          </View>
          <View style={styles.contextBox} testID="report-context-snapshot">
            <Text style={styles.contextTitle}>{t("لقطة السياق التي ستُرفق بالبلاغ")}</Text>
            {!!contextPreview && <Text style={styles.contextText}>{contextPreview}</Text>}
            <Text style={styles.contextText}>{t("سيحفظ النظام نسخة من المحتوى المُبلَّغ عنه وقت الإرسال ليراها المراجع، حتى لو حُذف أو عُدّل لاحقًا.")}</Text>
          </View>
          <Text style={styles.label}>{t("تفاصيل")} ({t("اختياري")})</Text>
          <TextInput value={details} maxLength={1000} multiline
            onChangeText={(v) => setDetails(String(v).slice(0, 1000))}
            accessibilityLabel={t("تفاصيل")} placeholder={t("تفاصيل")}
            placeholderTextColor={palette.textMuted} testID="report-details-input"
            style={styles.input} />
          {!!error && (
            <Text style={styles.error} accessibilityRole="alert"
              testID="report-dialog-error">{error}</Text>
          )}
          <View style={styles.actions}>
            <TouchableOpacity disabled={busy} onPress={submit}
              accessibilityRole="button" accessibilityLabel={t("إرسال البلاغ")}
              accessibilityState={{ disabled: busy, busy }}
              testID="report-submit-btn"
              style={[styles.submit, busy && { opacity: 0.5 }]}>
              <Text style={styles.submitText}>
                {busy ? t("جارٍ الإرسال...") : t("إرسال البلاغ")}
              </Text>
            </TouchableOpacity>
            <TouchableOpacity disabled={busy} onPress={onClose}
              testID="report-cancel-btn"
              accessibilityRole="button" accessibilityLabel={t("إلغاء")}
              style={styles.cancel}>
              <Text style={styles.cancelText}>{t("إلغاء")}</Text>
            </TouchableOpacity>
          </View>
        </ScrollView>
      </View>
    </Modal>
  );
}

const makeStyles_styles = (palette) => StyleSheet.create({
  backdrop: {
    flex: 1, backgroundColor: palette.mediaOverlay,
    alignItems: "center", justifyContent: "center", padding: 16,
  },
  cardScroll: { width: "100%", maxWidth: 440, maxHeight: "92%" },
  card: {
    backgroundColor: palette.surface,
    borderRadius: 24, padding: 20,
  },
  title: { fontSize: 18, fontWeight: "900", color: palette.brandBlack, textAlign: "right" },
  contextBox: {
    borderWidth: 1, borderColor: palette.border, borderRadius: 12,
    backgroundColor: palette.surfaceElevated, padding: 10, marginTop: 12,
  },
  contextTitle: { fontSize: 12, fontWeight: "700", color: palette.brandBlack, textAlign: "right" },
  contextText: { fontSize: 12, color: palette.textMuted, marginTop: 4, textAlign: "right", lineHeight: 17 },
  label: {
    fontSize: 14, fontWeight: "800", color: palette.text,
    textAlign: "right", marginTop: 16, marginBottom: 8,
  },
  chips: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  chip: {
    minHeight: 48, justifyContent: "center", borderRadius: 999,
    borderWidth: 1, borderColor: palette.border, paddingHorizontal: 12,
  },
  chipActive: { backgroundColor: palette.danger, borderColor: palette.danger },
  chipText: { fontSize: 14, fontWeight: "700", color: palette.brandBlack },
  chipTextActive: { color: palette.onMedia },
  input: {
    borderWidth: 1, borderColor: palette.border, borderRadius: 12,
    paddingHorizontal: 12, paddingVertical: 10, minHeight: 72,
    color: palette.brandBlack, textAlign: "right",
  },
  error: { color: palette.danger, fontSize: 14, fontWeight: "700", marginTop: 10, textAlign: "right" },
  actions: { flexDirection: "row", gap: 10, marginTop: 16 },
  submit: {
    flex: 1, minHeight: 48, borderRadius: 12, backgroundColor: palette.danger,
    alignItems: "center", justifyContent: "center",
  },
  submitText: { color: palette.onMedia, fontWeight: "900" },
  cancel: {
    minHeight: 48, borderRadius: 12, borderWidth: 1, borderColor: palette.border,
    paddingHorizontal: 18, alignItems: "center", justifyContent: "center",
  },
  cancelText: { color: palette.brandBlack, fontWeight: "800" },
});
