import { StyleSheet, Text, TouchableOpacity, View } from "react-native";
import { X } from "lucide-react-native";
import { useI18n, tr as globalTr } from "../I18nContext";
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



export function modelTextOf(t, key) {
  const safeKey = textOf(key, 500);
  if (typeof t !== "function") return safeKey;
  try { const v = t(safeKey); return typeof v === "string" && v ? textOf(v, 500) : safeKey; } catch (_) { return safeKey; }
}
export function tr(key) {
  return modelTextOf(globalTr, key);
}
export function modelCloseOf(onClose) {
  return typeof onClose === "function" ? onClose : undefined;
}

export default function Model3DViewerMobileWeb(props) { const { palette } = useThemeMode(); const styles = makeStyles_styles(palette);
  let onClose;
  try { onClose = recOf(props).onClose; } catch (_) { onClose = undefined; }
  let i18n = null;
  try { i18n = useI18n(); } catch (_) { i18n = null; } // guarded hook
  const t = (key) => modelTextOf(recOf(i18n).t, key);
  const closeOnce = () => { // double-tap guard + guarded callback
    if (!tapGuard("model3d-web-close")) return;
    try { fnOf(modelCloseOf(onClose))(); } catch (_) {}
  };
  return <View style={styles.root}>
    <Text style={styles.title}>{t("نموذج ثلاثي الأبعاد")}</Text>
    <Text style={styles.text} accessibilityLiveRegion="polite">{t("عرض النموذج ثلاثي الأبعاد متاح في تطبيق الجوال الأصلي.")}</Text>
    <TouchableOpacity onPress={closeOnce} style={styles.close} accessibilityRole="button" accessibilityLabel={t("إغلاق")}><X size={22} color={palette.onMedia} /></TouchableOpacity>
  </View>;
}

const makeStyles_styles = (palette) => StyleSheet.create({
  root: { flex: 1, backgroundColor: palette.brandBlack, alignItems: "center", justifyContent: "center", padding: 28 },
  title: { color: palette.onMedia, fontSize: 20, fontWeight: "800" },
  text: { color: palette.onMedia, opacity: 0.8, marginTop: 10, textAlign: "center" },
  close: { position: "absolute", top: 48, right: 18, width: 44, height: 44, borderRadius: 22, backgroundColor: palette.mediaOverlay, alignItems: "center", justifyContent: "center" },
});
