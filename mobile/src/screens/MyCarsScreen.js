import { useCallback, useEffect, useState } from "react";
import { View, Text, TouchableOpacity, ScrollView, StyleSheet, Alert, TextInput, Share } from "react-native";
import api from "../api";
import { SITE_URL } from "../siteConfig";
import { theme } from "../theme";
import { useI18n } from "../I18nContext";
import { useAuth } from "../AuthContext";
import { carInsights } from "../carInsights";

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
    const { t } = useI18n();
    const { user } = useAuth();
    const [cars, setCars] = useState([]);
    const [error, setError] = useState("");
    const [form, setForm] = useState({ brand: "", model: "", year: "", mileage_km: "", plate: "" });
    const [recordTitle, setRecordTitle] = useState({});
    const [docExpiry, setDocExpiry] = useState({});
    // Round16-D: list cars are summaries (no records/share token);
    // detail is fetched on expand and merged over the summary.
    const [expanded, setExpanded] = useState({});
    const [details, setDetails] = useState({});

    const load = useCallback(async () => {
        try {
            const { data } = await api.get("/users/me/cars");
            setCars(data.cars || []); setError("");
        } catch (e) {
            setError(e.response?.data?.detail || t("تعذر تحميل البيانات"));
        }
    }, [t]);
    useEffect(() => { if (user) load(); }, [load, user]);

    const loadDetail = useCallback(async (carId) => {
        try {
            const { data } = await api.get(`/users/me/cars/${carId}`);
            setDetails((d) => ({ ...d, [carId]: data }));
            return data;
        } catch (e) {
            Alert.alert(t("خطأ"), e.response?.data?.detail || t("حدث خطأ"));
            return null;
        }
    }, [t]);
    const toggleExpand = (car) => {
        const next = !expanded[car.id];
        setExpanded((x) => ({ ...x, [car.id]: next }));
        if (next && !details[car.id]) loadDetail(car.id);
    };
    const call = async (fn, carId) => {
        try {
            await fn();
            if (carId && expanded[carId]) await loadDetail(carId);
            load();
        }
        catch (e) { Alert.alert(t("خطأ"), e.response?.data?.detail || t("حدث خطأ")); }
    };
    const sell = (car) => call(async () => {
        await api.post(`/users/me/cars/${car.id}/sell-draft`, { payload: {} });
        Alert.alert(t("تم"), t("تم تجهيز مسودة إعلان من ملف سيارتك"));
        navigation.navigate("Post");
    });
    const share = (summaryCar) => call(async () => {
        // Summary share has no token — work from the detail car.
        let car = details[summaryCar.id]
            || await loadDetail(summaryCar.id) || summaryCar;
        if (!car.share?.enabled || !car.share?.token) {
            const { data } = await api.put(`/users/me/cars/${car.id}/share`, { enabled: true });
            car = data;
            setDetails((d) => ({ ...d, [car.id]: data }));
        }
        const url = `${SITE_URL}/car-report/${car.id}?token=${encodeURIComponent(car.share.token)}`;
        await Share.share({ message: `${car.brand} ${car.model} ${car.year}\n${t("تقرير تاريخ السيارة")}: ${url}`, url });
    });
    const unshare = (car) => call(() =>
        api.put(`/users/me/cars/${car.id}/share`, { enabled: false }), car.id);

    if (!user) return (<View testID="my-cars-guest" style={{ flex: 1, alignItems: "center", justifyContent: "center", padding: 24, gap: 14 }}>
        <Text style={{ fontSize: 15, fontWeight: "700", textAlign: "center" }}>{t("يجب تسجيل الدخول أولاً")}</Text>
        <TouchableOpacity testID="my-cars-guest-login-btn" onPress={() => navigation.navigate("Login")} style={{ paddingHorizontal: 22, paddingVertical: 12, borderRadius: 12, backgroundColor: "#0B5FFF" }}>
            <Text style={{ color: "#fff", fontWeight: "800" }}>{t("تسجيل الدخول")}</Text>
        </TouchableOpacity>
    </View>);

    return (
        <ScrollView testID="my-cars-screen" style={styles.root} keyboardShouldPersistTaps="handled" contentContainerStyle={[styles.content, { paddingTop: 16 }]}>
            <Text style={styles.title}>{t("ملف سيارتي")}</Text>
            <Text style={styles.muted}>
                {t("سجل صيانة ومستندات سيارتك في مكان واحد، وتنبيه قبل انتهاء الاستمارة والفحص والتأمين، وبيع بضغطة واحدة بسجل يثق فيه المشتري")}
            </Text>
            {!!error && <Text style={styles.error}>{error}</Text>}
            {cars.length === 0 && !error && (
                <Text style={styles.line}>{t("لا توجد سيارات في ملفك بعد")}</Text>
            )}
            {cars.map((summaryCar) => {
                const car = details[summaryCar.id] || summaryCar;
                const isOpen = !!expanded[car.id];
                return (
                <View key={car.id} style={styles.card}>
                    <TouchableOpacity onPress={() => toggleExpand(summaryCar)}>
                    <Text style={styles.carTitle}>{car.brand} {car.model} {car.trim || ""} {car.year}</Text>
                    </TouchableOpacity>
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
                    {isOpen && !details[car.id] && (
                        <Text style={styles.muted}>{t("جارٍ التحميل...")}</Text>
                    )}
                    {isOpen && details[car.id] && (<>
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
                                [k, { expiry: docExpiry[`${car.id}:${k}`] || car.documents?.[k]?.expiry || null }])) } }), car.id)}>
                        <Text style={styles.btnText}>{t("حفظ المستندات")}</Text>
                    </TouchableOpacity>
                    {(() => { const ins = carInsights(car); return (
                    <View testID={`car-insights-${car.id}`}>
                        <Text style={styles.carTitle}>{t("رؤى سيارتي")}</Text>
                        {!!ins.ageYears && <Text style={styles.line}>{t("عمر السيارة")}: {ins.ageYears} {t("سنة")}</Text>}
                        {!!ins.avgKmPerYear && <Text style={styles.line}>{t("متوسط الممشى السنوي")}: {ins.avgKmPerYear.toLocaleString()} {t("كم")}</Text>}
                        {!!ins.lastService && <Text style={styles.line}>{t("آخر صيانة")}: {ins.lastService}</Text>}
                        {!!ins.totalRecordedCost && <Text style={styles.line}>{t("إجمالي تكاليف السجلات")}: {ins.totalRecordedCost.toLocaleString()}</Text>}
                        {!ins.ageYears && !ins.lastService && <Text style={styles.muted}>{t("لا بيانات كافية بعد")}</Text>}
                    </View>); })()}
                    {(car.records || []).map((r) => (
                        <View key={r.id} style={styles.row}>
                            <Text style={[styles.line, { flex: 1 }]}>
                                {t(KIND_LABELS[r.kind] || r.kind)} · {r.title} · {r.date}
                            </Text>
                            <TouchableOpacity testID={`car-record-delete-${r.id}`}
                                accessibilityLabel={t("حذف")}
                                onPress={() => call(() => api.delete(
                                    `/users/me/cars/${car.id}/records/${r.id}`), car.id)}>
                                <Text style={styles.error}>{t("حذف")}</Text>
                            </TouchableOpacity>
                        </View>
                    ))}
                    <View style={styles.row}>
                        <TextInput style={[styles.input, { flex: 1 }]}
                            placeholder={t("عنوان السجل (مثال: تغيير زيت)")}
                            value={recordTitle[car.id] || ""}
                            onChangeText={(v) => setRecordTitle({ ...recordTitle, [car.id]: v })} />
                        <TouchableOpacity style={styles.btn} onPress={() => call(() =>
                            api.post(`/users/me/cars/${car.id}/records`,
                                { payload: { kind: "service", title: recordTitle[car.id] || "" } }), car.id)}>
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
                        <TouchableOpacity style={styles.btn} testID={`car-delete-${car.id}`}
                            onPress={() => Alert.alert(t("حذف الملف"), t("تم حذف ملف السيارة"), [
                                { text: t("إلغاء"), style: "cancel" },
                                { text: t("حذف"), style: "destructive", onPress: () => call(async () => {
                                    await api.delete(`/users/me/cars/${car.id}`);
                                    setDetails((d) => { const n = { ...d }; delete n[car.id]; return n; });
                                }) },
                            ])}>
                            <Text style={[styles.btnText, styles.error]}>{t("حذف الملف")}</Text>
                        </TouchableOpacity>
                    </View>
                    </>)}
                </View>
                );
            })}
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
