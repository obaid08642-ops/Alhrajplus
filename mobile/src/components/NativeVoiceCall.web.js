import { Modal, StyleSheet, Text, TouchableOpacity, View } from "react-native";
import { useI18n } from "../I18nContext";
import { useThemeMode } from "../ThemeContext";
// --- watch-0527 hardening helpers (correct-data behaviour preserved) ---
const recOf = (v) => (v && typeof v === "object" && !Array.isArray(v) ? v : {});
const arrOf = (v) => (Array.isArray(v) ? v : []);
const textOf = (v, cap = 200) => (typeof v === "string" || typeof v === "number"
  ? String(v).replace(/[\u0000-\u001F\u007F]/g, " ").slice(0, cap) : "");
const finiteOf = (v, fb = 0) => { const n = Number(v); return Number.isFinite(n) ? n : fb; };
const clampOf = (v, lo, hi) => Math.min(hi, Math.max(lo, finiteOf(v, lo)));
const countOf = (v) => Math.round(clampOf(v, 0, 1000000000));
const idOf = (v) => { const s = textOf(v, 128).trim(); return s && !/[\s/\\?#]/.test(s) ? s : ""; };
const rowsOf = (v, key = "id") => { // non-array/null-row/duplicate/missing-id sanitization
  const seen = new Set(); const out = [];
  for (const row of arrOf(v)) {
    if (!row || typeof row !== "object" || Array.isArray(row)) continue;
    const k = idOf(row[key]);
    if (!k || seen.has(k)) continue; seen.add(k);
    out.push(row); if (out.length >= 500) break;
  }
  return out;
};
const tOf = (fn) => (typeof fn === "function"
  ? (s) => { try { const r = fn(s); return typeof r === "string" && r ? r.slice(0, 500) : textOf(s, 500); } catch { return textOf(s, 500); } }
  : (s) => textOf(s, 500));
const fnOf = (fn) => (typeof fn === "function" ? fn : () => {});
const urlOf = (v) => { // scheme whitelist: unknown never opened raw
  const u = textOf(v, 2048).trim();
  return /^(https?:\/\/|tel:|mailto:)/i.test(u) ? u : "";
};
// double-tap guard: same action key inside the window is dropped
const lastTapAt = new Map();
const tapGuard = (key, ms = 600) => {
  const now = Date.now();
  if (now - (lastTapAt.get(key) || 0) < ms) return false;
  lastTapAt.set(key, now); return true;
};


// Mobile web export is a development-preview target; the production website
// owns browser calling separately. Keep this fallback free of embedded browser
// and native modules so the mobile application has a single native call path.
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
    const capSafe = Math.round(clampOf(cap, 1, 2000)); // input cap clamp
    return (key) => {
        const safeKey = textOf(key, capSafe);
        try {
            const value = typeof tRaw === "function" ? tRaw(safeKey) : null;
            return typeof value === "string" && value
                ? textOf(value, capSafe) : safeKey;
        } catch (_) {
            return safeKey;
        }
    };
}
export default function NativeVoiceCallWeb(props = {}) { const { palette } = useThemeMode(); const styles = makeStyles_styles(palette);
  const t = safeT(useI18n, 500);
  // Throwing prop getters / omitted or null props are a malformed
  // payload (hidden modal, default title), not a crash. A non-string
  // name (object child) or huge name must not crash/flood the title,
  // and a non-function or throwing onClose must not crash the press.
  const visible = field(props, "visible") === true; // strict flag whitelist
  const rawName = field(props, "name");
  const name = textOf(rawName, 120).trim() || "Shaary"; // capped, control-stripped
  const onClose = fnOf(field(props, "onClose"));
  const close = () => {
    if (!tapGuard("voice-web-close")) return; // double-tap guard
    try { onClose({ signalAlreadySent: false }); } catch (_) {}
  };
  return <Modal visible={visible} animationType="slide" onRequestClose={close}>
    <View style={styles.page}>
      <Text style={styles.title}>{name}</Text>
      <Text style={styles.text} accessibilityLiveRegion="polite">{t("المكالمات الصوتية متاحة في تطبيق الجوال الأصلي.")}</Text>
      <TouchableOpacity style={styles.button} onPress={close} accessibilityRole="button" accessibilityLabel={t("إغلاق")}>
        <Text style={styles.buttonText}>{t("إغلاق")}</Text>
      </TouchableOpacity>
    </View>
  </Modal>;
}

const makeStyles_styles = (palette) => StyleSheet.create({
  page: { flex: 1, alignItems: "center", justifyContent: "center", padding: 28, backgroundColor: palette.brandBlack },
  title: { color: palette.onMedia, fontSize: 26, fontWeight: "800", textAlign: "center" },
  text: { color: palette.onMedia, opacity: 0.8, marginTop: 12, textAlign: "center" },
  button: { marginTop: 28, paddingHorizontal: 24, paddingVertical: 14, borderRadius: 16, backgroundColor: palette.notify },
  buttonText: { color: palette.onNotify, fontWeight: "700" },
});
