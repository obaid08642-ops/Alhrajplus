import { useEffect, useRef, useState } from "react";
import {
  Modal, StyleSheet, Text, TextInput, TouchableOpacity, View,
} from "react-native";
import { useI18n } from "../I18nContext";
import {
  REPORT_REASONS, REPORT_REASON_LABELS, normalizeReportReason,
} from "../reportReasons";

// S08-C: one confirm + canonical reason + optional details dialog for
// every mobile report entry point. onSubmit(reason, details) must
// throw on failure: the dialog stays open and shows the error.
export default function ReportDialogMobile(props) {
  const visible = props?.visible === true;
  const title = typeof props?.title === "string" ? props.title : "";
  const initialReason = props?.initialReason;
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
      setDetails("");
      setError("");
    }
  }, [visible, initialReason]);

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
        <View style={styles.card}>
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
          <Text style={styles.label}>{t("تفاصيل")} ({t("اختياري")})</Text>
          <TextInput value={details} maxLength={1000} multiline
            onChangeText={(v) => setDetails(String(v).slice(0, 1000))}
            accessibilityLabel={t("تفاصيل")} placeholder={t("تفاصيل")}
            placeholderTextColor="#94A3B8" testID="report-details-input"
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
              accessibilityRole="button" accessibilityLabel={t("إلغاء")}
              style={styles.cancel}>
              <Text style={styles.cancelText}>{t("إلغاء")}</Text>
            </TouchableOpacity>
          </View>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: {
    flex: 1, backgroundColor: "rgba(0,0,0,0.55)",
    alignItems: "center", justifyContent: "center", padding: 16,
  },
  card: {
    width: "100%", maxWidth: 440, backgroundColor: "#fff",
    borderRadius: 24, padding: 20,
  },
  title: { fontSize: 18, fontWeight: "900", color: "#111827", textAlign: "right" },
  label: {
    fontSize: 12, fontWeight: "800", color: "#374151",
    textAlign: "right", marginTop: 14, marginBottom: 8,
  },
  chips: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  chip: {
    minHeight: 44, justifyContent: "center", borderRadius: 999,
    borderWidth: 1, borderColor: "#D1D5DB", paddingHorizontal: 12,
  },
  chipActive: { backgroundColor: "#DC2626", borderColor: "#DC2626" },
  chipText: { fontSize: 12, fontWeight: "800", color: "#111827" },
  chipTextActive: { color: "#fff" },
  input: {
    borderWidth: 1, borderColor: "#D1D5DB", borderRadius: 12,
    paddingHorizontal: 12, paddingVertical: 10, minHeight: 72,
    color: "#111827", textAlign: "right",
  },
  error: { color: "#DC2626", fontSize: 12, fontWeight: "700", marginTop: 10, textAlign: "right" },
  actions: { flexDirection: "row", gap: 10, marginTop: 16 },
  submit: {
    flex: 1, minHeight: 48, borderRadius: 12, backgroundColor: "#DC2626",
    alignItems: "center", justifyContent: "center",
  },
  submitText: { color: "#fff", fontWeight: "900" },
  cancel: {
    minHeight: 48, borderRadius: 12, borderWidth: 1, borderColor: "#D1D5DB",
    paddingHorizontal: 18, alignItems: "center", justifyContent: "center",
  },
  cancelText: { color: "#111827", fontWeight: "800" },
});
