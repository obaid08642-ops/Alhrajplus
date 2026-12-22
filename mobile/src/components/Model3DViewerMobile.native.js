import { useState } from "react";
import { ActivityIndicator, StyleSheet, Text, TouchableOpacity, View } from "react-native";
import { Camera, DefaultLight, FilamentScene, FilamentView, Model } from "react-native-filament";
import { RotateCcw, RotateCw, X, ZoomIn, ZoomOut } from "lucide-react-native";
import { useI18n, tr as globalTr } from "../I18nContext";
import { useThemeMode } from "../ThemeContext";

function isGlb(url) {
  return typeof url === "string" && /\.glb(?:[?#]|$)/i.test(url);
}
export function modelTextOf(t, key) {
  if (typeof t !== "function") return key;
  try { const v = t(key); return typeof v === "string" && v ? v : key; } catch (_) { return key; }
}
export function tr(key) {
  return modelTextOf(globalTr, key);
}
export function modelCloseOf(onClose) {
  return typeof onClose === "function" ? onClose : undefined;
}
export function modelBgOf(palette) {
  const bg = palette && typeof palette === "object" && !Array.isArray(palette) ? palette.bg : null;
  return typeof bg === "string" && bg.length <= 64 && /^[#a-zA-Z0-9(),. %]+$/.test(bg) ? bg : "#111827";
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


function NativeModelScene({ url, rotation, cameraDistance }) {
  return <FilamentView style={styles.viewer}>
    <DefaultLight intensity={100000} />
    <Model source={{ uri: url }} castShadow receiveShadow transformToUnitCube rotate={[0, rotation, 0]} />
    <Camera cameraPosition={[0, 0.15, cameraDistance]} cameraTarget={[0, 0, 0]} near={0.05} far={1000} />
  </FilamentView>;
}

export default function Model3DViewerMobile(props) {
  const { url, onClose } = props && typeof props === "object" ? props : {};
  const i18n = useI18n();
  const t = i18n && typeof i18n === "object" ? i18n.t : null;
  const tr = (key) => modelTextOf(t, key);
  const theme = useThemeMode();
  const palette = theme && typeof theme === "object" ? theme.palette : null;
  const [rotation, setRotation] = useState(0);
  const [cameraDistance, setCameraDistance] = useState(4);
  const cleanUrl = modelUrlOf(url);
  if (!cleanUrl) return null;

  const supported = isGlb(cleanUrl);
  return <View style={[styles.root, { backgroundColor: modelBgOf(palette) }]}>
    {supported ? <FilamentScene fallback={<View style={styles.center}><ActivityIndicator size="large" color="#FFFFFF" /></View>}><NativeModelScene url={cleanUrl} rotation={rotation} cameraDistance={cameraDistance} /></FilamentScene> : <View style={styles.center}><Text style={styles.unsupportedTitle}>{tr("صيغة نموذج ثلاثي الأبعاد غير مدعومة")}</Text><Text style={styles.unsupportedText}>{tr("العارض الأصلي يدعم ملفات GLB فقط. أعد رفع النموذج بصيغة GLB.")}</Text></View>}
    {supported && <View style={styles.controls}>
      <TouchableOpacity onPress={() => setRotation(value => value - Math.PI / 8)} style={styles.control} accessibilityRole="button" accessibilityLabel={tr("تدوير النموذج لليسار")}><RotateCcw size={18} color="#FFFFFF" /></TouchableOpacity>
      <TouchableOpacity onPress={() => setRotation(value => value + Math.PI / 8)} style={styles.control} accessibilityRole="button" accessibilityLabel={tr("تدوير النموذج لليمين")}><RotateCw size={18} color="#FFFFFF" /></TouchableOpacity>
      <TouchableOpacity onPress={() => setCameraDistance(value => Math.max(1.5, value - 0.5))} style={styles.control} accessibilityRole="button" accessibilityLabel={tr("تكبير النموذج")}><ZoomIn size={18} color="#FFFFFF" /></TouchableOpacity>
      <TouchableOpacity onPress={() => setCameraDistance(value => Math.min(10, value + 0.5))} style={styles.control} accessibilityRole="button" accessibilityLabel={tr("تصغير النموذج")}><ZoomOut size={18} color="#FFFFFF" /></TouchableOpacity>
    </View>}
    <TouchableOpacity onPress={modelCloseOf(onClose)} style={styles.close} accessibilityRole="button" accessibilityLabel={tr("إغلاق")}> <X size={20} color="#FFFFFF" /> </TouchableOpacity>
    <View style={styles.hint}><Text style={styles.hintText}>{supported ? tr("استخدم أزرار التدوير والتكبير للتحكم بالنموذج") : tr("استخدم ملف GLB للعرض الأصلي")}</Text></View>
  </View>;
}

const styles = StyleSheet.create({
  root: { flex: 1 }, viewer: { flex: 1, backgroundColor: "#111827" }, center: { flex: 1, alignItems: "center", justifyContent: "center", padding: 28, backgroundColor: "#111827" }, controls: { position: "absolute", bottom: 78, alignSelf: "center", flexDirection: "row", gap: 10 }, control: { width: 44, height: 44, borderRadius: 21, backgroundColor: "rgba(0,0,0,.70)", alignItems: "center", justifyContent: "center" }, unsupportedTitle: { color: "#FFFFFF", fontSize: 18, fontWeight: "800", textAlign: "center" }, unsupportedText: { color: "#CBD5E1", marginTop: 10, textAlign: "center", lineHeight: 20 }, close: { position: "absolute", top: 48, right: 18, width: 44, height: 44, borderRadius: 22, backgroundColor: "rgba(0,0,0,.65)", alignItems: "center", justifyContent: "center" }, hint: { position: "absolute", bottom: 30, alignSelf: "center", backgroundColor: "rgba(0,0,0,.65)", paddingHorizontal: 14, paddingVertical: 8, borderRadius: 20 }, hintText: { color: "#FFFFFF", fontSize: 12, fontWeight: "800", textAlign: "center" },
});
