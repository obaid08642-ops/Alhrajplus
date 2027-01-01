import { useRef, useState } from "react";
import { ActivityIndicator, StyleSheet, Text, TouchableOpacity, View } from "react-native";
import { Camera, DefaultLight, FilamentScene, FilamentView, Model } from "react-native-filament";
import { RotateCcw, RotateCw, X, ZoomIn, ZoomOut } from "lucide-react-native";
import { useI18n, tr as globalTr } from "../I18nContext";
import { useThemeMode } from "../ThemeContext";

function isGlb(url) {
  return typeof url === "string" && /\.glb(?:[?#]|$)/i.test(url);
}
function field(obj, key) {
  try { return obj?.[key]; } catch (_) { return undefined; }
}
export function modelTextOf(t, key) {
  if (typeof t !== "function") return key;
  try { const v = t(key); return typeof v === "string" && v ? v.slice(0, 500) : key; } catch (_) { return key; }
}
export function tr(key) {
  return modelTextOf(globalTr, key);
}
export function modelCloseOf(onClose) {
  return typeof onClose === "function" ? onClose : undefined;
}
export function modelBgOf(palette) {
  const bg = palette && typeof palette === "object" && !Array.isArray(palette) ? field(palette, "bg") : null;
  return typeof bg === "string" && bg.length <= 64 && /^[#a-zA-Z0-9(),. %]+$/.test(bg) ? bg : palette.brandBlack;
}
export function modelUrlOf(url) {
  if (typeof url !== "string") return null;
  const u = url.trim();
  if (!u || u.length > 2048 || /[\s\u0000-\u001f\u007f\\]/.test(u)) return null;
  if (/^https?:\/\//i.test(u)) return u;
  if (u.startsWith("//")) return null;
  const colon = u.indexOf(":");
  const slash = u.search(/[/?#]/);
  if (colon !== -1 && (slash === -1 || colon < slash)) return null;
  return u;
}


function NativeModelScene(props) { const { palette } = useThemeMode(); const styles = makeStyles_styles(palette);
  const url = field(props, "url");
  const rawRotation = field(props, "rotation");
  const rawDistance = field(props, "cameraDistance");
  const rotation = typeof rawRotation === "number" && Number.isFinite(rawRotation) ? rawRotation : 0;
  const cameraDistance = typeof rawDistance === "number" && Number.isFinite(rawDistance)
    ? Math.min(10, Math.max(1.5, rawDistance)) : 4;
  return <FilamentView style={styles.viewer}>
    <DefaultLight intensity={100000} />
    <Model source={{ uri: url }} castShadow receiveShadow transformToUnitCube rotate={[0, rotation, 0]} />
    <Camera cameraPosition={[0, 0.15, cameraDistance]} cameraTarget={[0, 0, 0]} near={0.05} far={1000} />
  </FilamentView>;
}

export default function Model3DViewerMobile(props) { 
  const url = field(props, "url");
  const onClose = field(props, "onClose");
  let i18n = null;
  try { i18n = useI18n(); } catch (_) { i18n = null; }
  const t = field(i18n, "t");
  const tr = (key) => modelTextOf(t, key);
  let theme = null;
  try { theme = useThemeMode(); } catch (_) { theme = null; }
  const palette = field(theme, "palette");
  const styles = makeStyles_styles(palette);
  const [rotation, setRotation] = useState(0);
  const [cameraDistance, setCameraDistance] = useState(4);
  const closeRef = useRef(false);
  const [closing, setClosing] = useState(false);
  const safeClose = () => {
    if (closeRef.current) return; // double-tap guard
    closeRef.current = true;
    setClosing(true);
    try {
      if (typeof onClose === "function") onClose();
    } catch (_) { closeRef.current = false; setClosing(false); }
  };
  const rotateBy = (delta) => setRotation((value) => {
    const base = typeof value === "number" && Number.isFinite(value) ? value : 0;
    return (base + delta) % (Math.PI * 2);
  });
  const zoomBy = (delta) => setCameraDistance((value) => {
    const base = typeof value === "number" && Number.isFinite(value) ? value : 4;
    return Math.min(10, Math.max(1.5, base + delta));
  });
  const cleanUrl = modelUrlOf(url);
  if (!cleanUrl) return null;

  const supported = isGlb(cleanUrl);
  return <View style={[styles.root, { backgroundColor: modelBgOf(palette) }]}>
    {supported ? <FilamentScene fallback={<View style={styles.center} accessibilityRole="progressbar"><ActivityIndicator size="large" color={palette.onMedia} /></View>}><NativeModelScene url={cleanUrl} rotation={rotation} cameraDistance={cameraDistance} /></FilamentScene> : <View style={styles.center}><Text style={styles.unsupportedTitle}>{tr("صيغة نموذج ثلاثي الأبعاد غير مدعومة")}</Text><Text style={styles.unsupportedText}>{tr("العارض الأصلي يدعم ملفات GLB فقط. أعد رفع النموذج بصيغة GLB.")}</Text></View>}
    {supported && <View style={styles.controls}>
      <TouchableOpacity onPress={() => rotateBy(-Math.PI / 8)} style={styles.control} accessibilityRole="button" accessibilityLabel={tr("تدوير النموذج لليسار")}><RotateCcw size={20} color={palette.onMedia} /></TouchableOpacity>
      <TouchableOpacity onPress={() => rotateBy(Math.PI / 8)} style={styles.control} accessibilityRole="button" accessibilityLabel={tr("تدوير النموذج لليمين")}><RotateCw size={20} color={palette.onMedia} /></TouchableOpacity>
      <TouchableOpacity onPress={() => zoomBy(-0.5)} style={styles.control} accessibilityRole="button" accessibilityLabel={tr("تكبير النموذج")} disabled={cameraDistance <= 1.5} accessibilityState={{ disabled: cameraDistance <= 1.5 }}><ZoomIn size={20} color={palette.onMedia} /></TouchableOpacity>
      <TouchableOpacity onPress={() => zoomBy(0.5)} style={styles.control} accessibilityRole="button" accessibilityLabel={tr("تصغير النموذج")} disabled={cameraDistance >= 10} accessibilityState={{ disabled: cameraDistance >= 10 }}><ZoomOut size={20} color={palette.onMedia} /></TouchableOpacity>
    </View>}
    <TouchableOpacity onPress={safeClose} style={styles.close} accessibilityRole="button" accessibilityLabel={tr("إغلاق")} disabled={closing} accessibilityState={{ disabled: closing, busy: closing }}> <X size={22} color={palette.onMedia} /> </TouchableOpacity>
    <View style={styles.hint}><Text style={styles.hintText}>{supported ? tr("استخدم أزرار التدوير والتكبير للتحكم بالنموذج") : tr("استخدم ملف GLB للعرض الأصلي")}</Text></View>
  </View>;
}

const makeStyles_styles = (palette) => StyleSheet.create({
  root: { flex: 1 }, viewer: { flex: 1, backgroundColor: palette.brandBlack }, center: { flex: 1, alignItems: "center", justifyContent: "center", padding: 28, backgroundColor: palette.brandBlack }, controls: { position: "absolute", bottom: 78, alignSelf: "center", flexDirection: "row", gap: 10 }, control: { width: 44, height: 44, borderRadius: 21, backgroundColor: palette.mediaOverlay, alignItems: "center", justifyContent: "center" }, unsupportedTitle: { color: palette.onMedia, fontSize: 18, fontWeight: "800", textAlign: "center" }, unsupportedText: { color: palette.onMedia, opacity: 0.8, marginTop: 10, textAlign: "center", lineHeight: 20 }, close: { position: "absolute", top: 48, right: 18, width: 44, height: 44, borderRadius: 22, backgroundColor: palette.mediaOverlay, alignItems: "center", justifyContent: "center" }, hint: { position: "absolute", bottom: 30, alignSelf: "center", backgroundColor: palette.mediaOverlay, paddingHorizontal: 14, paddingVertical: 8, borderRadius: 20 }, hintText: { color: palette.onMedia, fontSize: 12, fontWeight: "800", textAlign: "center" },
});
