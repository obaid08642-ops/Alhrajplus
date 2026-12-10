import { useCallback, useEffect, useState } from "react";
import { View, Text, TouchableOpacity, ScrollView, StyleSheet, Alert, TextInput, Share } from "react-native";
import api from "../api";
import { theme } from "../theme";
import { useI18n } from "../I18nContext";
import { useSafeAreaInsets } from "react-native-safe-area-context";

/**
 * Phase 5 slice 5A (mobile): «ملف سيارتي» — same logic as web: // i18n-data: tr()/t() key, translated in dictionary
 * my cars, timeline records, document expiries + reminders, opt-in
 * share report, sell-from-file. Owner-reported, never verified.
 */
const DOC_LABELS = { registration: "الاستمارة", inspection: "الفحص الدوري", insurance: "التأمين" }; // i18n-data: tr()/t() key, translated in dictionary
const KIND_LABELS = {
    service: "صيانة", repair: "إصلاح", accident: "حادث", // i18n-data: tr()/t() key, translated in dictionary
    mileage: "عداد", document: "مستند", other: "أخرى", // i18n-data: tr()/t() key, translated in dictionary
};

export function CarFileTrustBlockMobile({ carFile }) {
    const { t } = useI18n();
    if (!carFile) return null;
    const docs = carFile.documents || {};
    return (
        <View style={styles.trustBox}>
            <Text style={styles.trustTitle}>{t("سجل صيانة موثق من المالك")}</Text>
            <Text style={styles.muted}>{t("بيانات سجلها المالك في ملف سيارته — ليست فحصًا من المنصة")}</Text>
            <Text style={styles.line}>
                {carFile.service_records_count} {t("سجل صيانة")}
                {carFile.last_service_date ? ` · ${t("آخر صيانة")}: ${carFile.last_service_date}` : ""}
                {" · "}{carFile.accidents_count === 0
                    ? t("لا حوادث مسجلة من المالك")
                    : `${carFile.accidents_count} ${t("حادث مسجل من المالك")}`}
            </Text>
            {Object.entries(DOC_LABELS).map(([key, label]) => {
                const doc = docs[key] || {};
                return (
                    <Text key={key} style={styles.line}>
                        {t(label)}: {doc.status === "valid" ? t("سارية")
                            : doc.status === "expiring" ? t("تنتهي قريبًا")
                            : doc.status === "expired" ? t("منتهية") : t("غير مسجلة")}
                        {doc.expiry ? ` (${doc.expiry})` : ""}
                    </Text>
                );
            })}
        </View>
    );
}

export function MyCarsScreen({ navigation }) {
    const insets = useSafeAreaInsets();
    const { t } = useI18n();
    const [cars, setCars] = useState([]);
    const [error, setError] = useState("");
    const [form, setForm] = useState({ brand: "", model: "", year: "", mileage_km: "", plate: "" });
    const [recordTitle, setRecordTitle] = useState({});
    const [docExpiry, setDocExpiry] = useState({});

    const load = useCallback(async () => {
        try {
            const { data } = await api.get("/users/me/cars");
            setCars(data.cars || []); setError("");
        } catch (e) {
            setError(e.response?.data?.detail || t("تعذر تحميل البيانات"));
        }
    }, [t]);
    useEffect(() => { load(); }, [load]);

    const call = async (fn) => {
        try { await fn(); load(); }
        catch (e) { Alert.alert(t("خطأ"), e.response?.data?.detail || t("حدث خطأ")); }
    };
    const sell = (car) => call(async () => {
        await api.post(`/users/me/cars/${car.id}/sell-draft`, { payload: {} });
        Alert.alert(t("تم"), t("تم تجهيز مسودة إعلان من ملف سيارتك"));
        navigation.navigate("Post");
    });
    const share = (car) => call(async () => {
        if (!car.share?.enabled) {
            const { data } = await api.put(`/users/me/cars/${car.id}/share`, { enabled: true });
            car = data;
        }
        const url = `https://alhraj.online/car-report/${car.id}?token=${encodeURIComponent(car.share.token)}`;
        await Share.share({ message: `${car.brand} ${car.model} ${car.year}\n${t("تقرير تاريخ السيارة")}: ${url}`, url });
    });
    const unshare = (car) => call(() =>
        api.put(`/users/me/cars/${car.id}/share`, { enabled: false }));

    return (
        <ScrollView style={styles.root} contentContainerStyle={[styles.content, { paddingTop: insets.top + 16 }]}>
            <Text style={styles.title}>{t("ملف سيارتي")}</Text>
            <Text style={styles.muted}>
                {t("سجل صيانة ومستندات سيارتك في مكان واحد، وتنبيه قبل انتهاء الاستمارة والفحص والتأمين، وبيع بضغطة واحدة بسجل يثق فيه المشتري")}
            </Text>
            {!!error && <Text style={styles.error}>{error}</Text>}
            {cars.length === 0 && !error && (
                <Text style={styles.line}>{t("لا توجد سيارات في ملفك بعد")}</Text>
            )}
            {cars.map((car) => (
                <View key={car.id} style={styles.card}>
                    <Text style={styles.carTitle}>{car.brand} {car.model} {car.trim || ""} {car.year}</Text>
                    <Text style={styles.muted}>
                        {car.mileage_km ? `${car.mileage_km.toLocaleString()} ${t("كم")}` : t("الممشى غير مسجل")}
                        {" · "}{car.summary?.service_records_count || 0} {t("سجل صيانة")}
                    </Text>
                    {(car.reminders || []).map((r, i) => (
                        <Text key={i} style={styles.reminder}>
                            {r.type === "document"
                                ? `${t(DOC_LABELS[r.document])} ${r.status === "expired" ? t("منتهية") : t("تنتهي قريبًا")} (${r.expiry})`
                                : t("موعد الصيانة القادمة اقترب")}
                        </Text>
                    ))}
                    {Object.entries(DOC_LABELS).map(([key, label]) => (
                        <View key={key} style={styles.row}>
                            <Text style={styles.line}>{t(label)} — {t("تاريخ الانتهاء")}</Text>
                            <TextInput style={styles.input} placeholder="YYYY-MM-DD"
                                value={docExpiry[`${car.id}:${key}`] ?? (car.documents?.[key]?.expiry || "")}
                                onChangeText={(v) => setDocExpiry({ ...docExpiry, [`${car.id}:${key}`]: v })} />
                        </View>
                    ))}
                    <TouchableOpacity style={styles.btn} onPress={() => call(() =>
                        api.put(`/users/me/cars/${car.id}`, { payload: { documents:
                            Object.fromEntries(Object.keys(DOC_LABELS).map((k) =>
                                [k, { expiry: docExpiry[`${car.id}:${k}`] || car.documents?.[k]?.expiry || null }])) } }))}>
                        <Text style={styles.btnText}>{t("حفظ المستندات")}</Text>
                    </TouchableOpacity>
                    {(car.records || []).map((r) => (
                        <Text key={r.id} style={styles.line}>
                            {t(KIND_LABELS[r.kind] || r.kind)} · {r.title} · {r.date}
                        </Text>
                    ))}
                    <View style={styles.row}>
                        <TextInput style={[styles.input, { flex: 1 }]}
                            placeholder={t("عنوان السجل (مثال: تغيير زيت)")}
                            value={recordTitle[car.id] || ""}
                            onChangeText={(v) => setRecordTitle({ ...recordTitle, [car.id]: v })} />
                        <TouchableOpacity style={styles.btn} onPress={() => call(() =>
                            api.post(`/users/me/cars/${car.id}/records`,
                                { payload: { kind: "service", title: recordTitle[car.id] || "" } }))}>
                            <Text style={styles.btnText}>{t("إضافة سجل")}</Text>
                        </TouchableOpacity>
                    </View>
                    <View style={styles.row}>
                        <TouchableOpacity style={[styles.btn, styles.sellBtn]} onPress={() => sell(car)}>
                            <Text style={styles.btnText}>{t("بيع هذه السيارة")}</Text>
                        </TouchableOpacity>
                        <TouchableOpacity style={styles.btn} onPress={() => share(car)}>
                            <Text style={styles.btnText}>{t("مشاركة تقرير التاريخ")}</Text>
                        </TouchableOpacity>
                        {!!car.share?.enabled && (
                            <TouchableOpacity style={styles.btn} onPress={() => unshare(car)}>
                                <Text style={styles.btnText}>{t("إيقاف مشاركة التقرير")}</Text>
                            </TouchableOpacity>
                        )}
                    </View>
                </View>
            ))}
            <View style={styles.card}>
                <Text style={styles.carTitle}>{t("أضف سيارتك")}</Text>
                {["brand", "model", "year", "mileage_km", "plate"].map((key) => (
                    <TextInput key={key} style={styles.input}
                        placeholder={t({ brand: "الماركة", model: "الموديل", year: "سنة الصنع",
                            mileage_km: "الممشى الحالي (كم)", // i18n-data: tr()/t() key, translated in dictionary
                            plate: "رقم اللوحة (خاص، لا يظهر أبدًا)" /* i18n-data: t() key */ }[key])}
                        value={form[key]}
                        onChangeText={(v) => setForm({ ...form, [key]: v })} />
                ))}
                <TouchableOpacity style={[styles.btn, styles.sellBtn]} onPress={() => call(() =>
                    api.post("/users/me/cars", { payload: { ...form,
                        year: Number(form.year) || null,
                        mileage_km: form.mileage_km ? Number(form.mileage_km) : null } }))}>
                    <Text style={styles.btnText}>{t("إنشاء الملف")}</Text>
                </TouchableOpacity>
            </View>
        </ScrollView>
    );
}

const styles = StyleSheet.create({
    root: { flex: 1, backgroundColor: theme.colors.bg },
    content: { padding: 16, gap: 12 },
    title: { fontSize: 20, fontWeight: "900", color: theme.colors.text },
    carTitle: { fontSize: 16, fontWeight: "800", color: theme.colors.text },
    muted: { fontSize: 13, color: theme.colors.textMuted },
    line: { fontSize: 13, color: theme.colors.text },
    error: { fontSize: 13, color: "#dc2626" },
    reminder: { fontSize: 13, fontWeight: "700", color: "#d97706" },
    card: { borderWidth: 1, borderColor: theme.colors.border, borderRadius: 16, padding: 14, gap: 8 },
    trustBox: { borderWidth: 1, borderColor: theme.colors.border, borderRadius: 16, padding: 14, gap: 6, marginVertical: 8 },
    trustTitle: { fontSize: 15, fontWeight: "900", color: theme.colors.text },
    row: { flexDirection: "row", alignItems: "center", gap: 8 },
    input: { borderWidth: 1, borderColor: theme.colors.border, borderRadius: 10, paddingHorizontal: 10, paddingVertical: 8, color: theme.colors.text, minWidth: 130 },
    btn: { borderWidth: 1, borderColor: theme.colors.border, borderRadius: 10, paddingHorizontal: 12, paddingVertical: 8 },
    sellBtn: { backgroundColor: "#10b981", borderColor: "#10b981" },
    btnText: { fontWeight: "800", color: theme.colors.text, fontSize: 13 },
});
