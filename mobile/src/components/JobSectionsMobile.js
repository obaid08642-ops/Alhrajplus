import { useEffect, useState } from "react";
import { View, Text, TouchableOpacity, Modal, TextInput, ScrollView, StyleSheet, Alert, Linking, Image } from "react-native";
import * as DocumentPicker from "expo-document-picker";
import api from "../api";
import { theme } from "../theme";
import { useAuth } from "../AuthContext";
import { useI18n } from "../I18nContext";
import { buildSpecRows } from "./ListingSpecsMobile";
import { thumbUrl } from "../imageUrl";
import PriceDisplay from "./PriceDisplay";
import { applicationPageParams, applicationPageState } from "../cursorPaging";

/**
 * Phase 4 slices 4J-2/4J-3 (mobile): job/seeker detail sections +
 * apply modal, same logic as web JobSections. Salary honest block,
 * deadline countdown, skills/benefits chips, employer card with
 * other jobs; seeker expected salary/availability/portfolio, contact
 * private (in-app chat first). Apply = CV file upload or saved
 * resume + cover note + <=2 screening answers. No seeker fee.
 */

export const APPLICATION_STATUS = {
    submitted: "تم الإرسال", // i18n-data: source key rendered via tr()/t() or test fixture
    viewed: "تم الاطّلاع", // i18n-data: source key rendered via tr()/t() or test fixture
    shortlisted: "القائمة المختصرة", // i18n-data: source key rendered via tr()/t() or test fixture
    rejected: "غير مختار", // i18n-data: source key rendered via tr()/t() or test fixture
    hired: "تم القبول", // i18n-data: source key rendered via tr()/t() or test fixture
};

export function isJobListing(listing) {
    return listing?.category === "jobs";
}
export function isSeekerListing(listing) {
    const cf = listing?.custom_fields || {};
    return isJobListing(listing)
        && (cf.post_type === "seeker" || listing.subcategory === "job_seeker");
}

function chipsFrom(rows, key) {
    const row = rows.find((r) => r.key === key);
    if (!row) return [];
    return String(row.value).split(/،|,/).map((s) => s.trim()).filter(Boolean); // i18n-data: source key rendered via tr()/t() or test fixture
}

export function JobDetailSectionsMobile({ listing, category, navigation, onApply }) {
    const { t, lang } = useI18n();
    const { user } = useAuth();
    const cf = listing.custom_fields || {};
    const seeker = isSeekerListing(listing);
    const isOwner = user && user.id === listing.user_id;
    const rows = buildSpecRows(category, listing.subcategory, cf, lang);
    const byKey = Object.fromEntries(rows.map((r) => [r.key, r]));
    const skills = [...chipsFrom(rows, "skills"),
        ...(cf.skills_other ? String(cf.skills_other).split(/،|,/).map((s) => s.trim()).filter(Boolean) : [])]; // i18n-data: source key rendered via tr()/t() or test fixture
    const benefits = chipsFrom(rows, "benefits");
    const [employer, setEmployer] = useState(null);
    const [applicants, setApplicants] = useState(null);
    const [applicantsHasMore, setApplicantsHasMore] = useState(false);
    const [questions, setQuestions] = useState(
        () => [...(listing.screening_questions || []), "", ""].slice(0, 2));
    const [savingQ, setSavingQ] = useState(false);

    useEffect(() => {
        if (seeker) return undefined;
        let active = true;
        api.get(`/employers/${listing.user_id}`,
            { params: { country_code: listing.country_code } })
            .then(({ data }) => { if (active) setEmployer(data); })
            .catch(() => {});
        return () => { active = false; };
    }, [listing.user_id, listing.country_code, seeker]);

    useEffect(() => {
        if (!isOwner || seeker) return undefined;
        let active = true;
        api.get(`/listings/${listing.id}/applications`,
            { params: applicationPageParams() })
            .then(({ data }) => {
                if (!active) return;
                const state = applicationPageState(data);
                setApplicants(state.items);
                setApplicantsHasMore(state.hasMore);
            })
            .catch(() => { if (active) setApplicants([]); });
        return () => { active = false; };
    }, [isOwner, seeker, listing.id]);

    const deadline = (() => {
        if (seeker || !cf.application_deadline) return null;
        const day = new Date(cf.application_deadline);
        if (Number.isNaN(day.getTime())) return null;
        const today = new Date(); today.setHours(0, 0, 0, 0);
        const target = new Date(day); target.setHours(0, 0, 0, 0);
        const days = Math.round((target - today) / 86400000);
        if (days < 0) return { text: t("انتهى موعد التقديم"), closed: true };
        if (days === 0) return { text: t("آخر يوم للتقديم اليوم"), closed: false };
        return { text: `${t("تبقّى")} ${days} ${t("يوم للتقديم")}`, closed: false };
    })();

    const sector = (category?.subcategories || [])
        .find((s) => s.key === listing.subcategory);
    const salaryModeNote = seeker ? t("الراتب المتوقع")
        : cf.salary_mode === "after_interview" ? t("الراتب يُحدد بعد المقابلة")
        : cf.salary_mode === "negotiable" ? t("الراتب قابل للتفاوض")
        : t("الراتب المعلن");
    const factKeys = seeker
        ? ["experience", "employment_type", "workplace_type", "education", "notice_period", "available_from"]
        : ["employment_type", "workplace_type", "experience", "education", "vacancies", "urgent_hiring"];
    const facts = factKeys.map((k) => byKey[k]).filter(Boolean);

    const saveQuestions = async () => {
        setSavingQ(true);
        try {
            await api.put(`/listings/${listing.id}/screening-questions`,
                { questions: questions.map((q) => q.trim()).filter(Boolean) });
            Alert.alert(t("تم"), t("تم حفظ أسئلة الفرز"));
        } catch (e) {
            Alert.alert(t("خطأ"), e.response?.data?.detail || t("تعذر الحفظ"));
        } finally { setSavingQ(false); }
    };

    return (
        <View testID="job-detail-sections">
            <View style={styles.chipRow}>
                <View style={styles.badge}>
                    <Text style={styles.badgeText}>
                        {seeker ? t("باحث عن عمل") : t("وظيفة شاغرة")}
                    </Text>
                </View>
                {!!sector && (
                    <View style={styles.sectorChip}>
                        <Text style={styles.sectorText}>
                            {sector.label || sector.name_ar || sector.key}
                        </Text>
                    </View>
                )}
                {!!deadline && (
                    <View style={[styles.deadlineChip, deadline.closed && styles.deadlineClosed]}>
                        <Text style={styles.deadlineText}>{deadline.text}</Text>
                    </View>
                )}
            </View>
            <View style={styles.salaryBox} testID="job-salary-block">
                <Text style={styles.salaryNote}>{salaryModeNote}</Text>
                <PriceDisplay listing={listing} size="detail" />
                {!!byKey.salary_includes && (
                    <Text style={styles.salaryIncludes}>{byKey.salary_includes.value}</Text>
                )}
            </View>
            {facts.length > 0 && (
                <View style={styles.factsGrid}>
                    {facts.map((fact) => (
                        <View key={fact.key} style={styles.factCell}>
                            <Text style={styles.factLabel}>{fact.label}</Text>
                            <Text style={styles.factValue}>{fact.value}</Text>
                        </View>
                    ))}
                </View>
            )}
            {skills.length > 0 && (
                <>
                    <Text style={styles.sectionTitle}>{t("المهارات")}</Text>
                    <View style={styles.chipRow}>
                        {skills.map((s) => (
                            <View key={s} style={styles.skillChip}>
                                <Text style={styles.skillText}>{s}</Text>
                            </View>
                        ))}
                    </View>
                </>
            )}
            {benefits.length > 0 && (
                <>
                    <Text style={styles.sectionTitle}>{t("المزايا")}</Text>
                    <View style={styles.chipRow}>
                        {benefits.map((b) => (
                            <View key={b} style={styles.benefitChip}>
                                <Text style={styles.benefitText}>{b}</Text>
                            </View>
                        ))}
                    </View>
                </>
            )}
            {seeker && !!cf.portfolio_url && (
                <TouchableOpacity onPress={() => Linking.openURL(cf.portfolio_url).catch(() => {})}>
                    <Text style={styles.portfolioLink}>{t("معرض الأعمال")}</Text>
                </TouchableOpacity>
            )}
            {seeker && listing.contact_hidden && !isOwner && (
                <Text style={styles.privacyNote}>
                    {t("بيانات تواصل الباحث خاصة — تواصل معه داخل المنصة أولًا")}
                </Text>
            )}
            {!seeker && !isOwner && (
                <>
                    <TouchableOpacity
                        testID="job-apply-btn"
                        disabled={deadline?.closed}
                        onPress={onApply}
                        style={[styles.applyBtn, deadline?.closed && { opacity: 0.5 }]}
                        activeOpacity={0.88}>
                        <Text style={styles.applyBtnText}>
                            {deadline?.closed ? t("انتهى موعد التقديم") : t("قدّم الآن")}
                        </Text>
                    </TouchableOpacity>
                    <Text style={styles.noFeeNote}>
                        {t("التقديم مجاني دائمًا — لا تدفع أي رسوم للتوظيف")}
                    </Text>
                </>
            )}

            {!seeker && employer && (
                <View testID="employer-card">
                    <Text style={styles.sectionTitle}>{t("جهة التوظيف")}</Text>
                    <TouchableOpacity
                        style={styles.employerCard}
                        onPress={() => navigation.navigate("Company",
                            { employerId: listing.user_id })}>
                        {employer.avatar_url
                            ? <Image source={{ uri: thumbUrl(employer.avatar_url, 200) }} style={styles.employerAvatar} />
                            : <View style={styles.employerAvatarFallback}>
                                <Text style={styles.employerAvatarText}>{(employer.name || "U")[0]}</Text>
                            </View>}
                        <View style={{ flex: 1 }}>
                            <Text style={styles.employerName}>{employer.name}</Text>
                            <Text style={styles.employerMeta}>
                                {[byKey.employer_type?.value,
                                    byKey.company_size
                                        ? `${t("حجم الشركة")}: ${byKey.company_size.value}` : null,
                                    employer.city,
                                    `${employer.active_jobs_count} ${t("وظيفة مفتوحة")}`,
                                ].filter(Boolean).join(" · ")}
                            </Text>
                        </View>
                        <Text style={styles.chevron}>›</Text>
                    </TouchableOpacity>
                    {(employer.active_jobs || [])
                        .filter((j) => j.id !== listing.id).length > 0 && (
                        <>
                            <Text style={styles.subTitle}>{t("وظائف أخرى من نفس الجهة")}</Text>
                            {employer.active_jobs
                                .filter((j) => j.id !== listing.id).slice(0, 4)
                                .map((j) => (
                                    <TouchableOpacity key={j.id} style={styles.otherJob}
                                        onPress={() => navigation.push("ListingDetail", { id: j.id })}>
                                        <Text style={styles.otherJobTitle} numberOfLines={1}>{j.title}</Text>
                                        <Text style={styles.employerMeta}>{j.city || ""}</Text>
                                    </TouchableOpacity>
                                ))}
                        </>
                    )}
                </View>
            )}

            {isOwner && !seeker && (
                <View testID="job-owner-panel">
                    <Text style={styles.sectionTitle}>
                        {t("المتقدمون")}{applicants ? ` (${applicants.length}${applicantsHasMore ? "+" : ""})` : ""}
                    </Text>
                    <TouchableOpacity style={styles.applyBtn}
                        onPress={() => navigation.navigate("MyApplications", { tab: "inbox" })}>
                        <Text style={styles.applyBtnText}>{t("إدارة المتقدمين")}</Text>
                    </TouchableOpacity>
                    <Text style={styles.subTitle}>{t("أسئلة فرز للمتقدمين")}</Text>
                    <Text style={styles.privacyNote}>
                        {t("سؤالان كحد أقصى — يجيب عنهما المتقدم قبل إرسال طلبه")}
                    </Text>
                    {[0, 1].map((i) => (
                        <TextInput key={i} value={questions[i]} maxLength={300}
                            onChangeText={(v) => setQuestions((q) =>
                                q.map((x, j) => (j === i ? v : x)))}
                            placeholder={`${t("سؤال الفرز")} ${i + 1}`}
                            placeholderTextColor={theme.colors.textMuted}
                            style={styles.input} />
                    ))}
                    <TouchableOpacity style={styles.secondaryBtn}
                        disabled={savingQ} onPress={saveQuestions}>
                        <Text style={styles.secondaryBtnText}>
                            {savingQ ? t("جارٍ الحفظ...") : t("حفظ الأسئلة")}
                        </Text>
                    </TouchableOpacity>
                </View>
            )}
        </View>
    );
}

export function ApplyModalMobile({ listing, visible, onClose, navigation }) {
    const { t } = useI18n();
    const { user } = useAuth();
    const cf = listing.custom_fields || {};
    const questions = (listing.screening_questions || []).slice(0, 2);
    const [savedResume, setSavedResume] = useState(undefined);
    const [file, setFile] = useState(null);
    const [coverNote, setCoverNote] = useState("");
    const [answers, setAnswers] = useState(() => questions.map(() => ""));
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState("");
    const [done, setDone] = useState(null);

    useEffect(() => {
        if (!visible || !user) return undefined;
        let active = true;
        api.get("/users/me/resume")
            .then(({ data }) => { if (active) setSavedResume(data || null); })
            .catch(() => { if (active) setSavedResume(null); });
        return () => { active = false; };
    }, [visible, user]);

    const pickCv = async () => {
        try {
        const result = await DocumentPicker.getDocumentAsync({
            type: ["application/pdf", "application/msword",
                "application/vnd.openxmlformats-officedocument.wordprocessingml.document"],
            copyToCacheDirectory: true,
        });
        if (!result.canceled && result.assets?.[0]) setFile(result.assets[0]);
        } catch (_) {}
    };

    const uploadCv = async (f) => {
        if (f.size && f.size > 10 * 1024 * 1024) {
            throw new Error(t("السيرة الذاتية أكبر من 10 ميجابايت"));
        }
        const fd = new FormData();
        fd.append("file", {
            uri: f.uri, name: f.name || "resume.pdf",
            type: f.mimeType || "application/pdf",
        });
        fd.append("folder", "resumes");
        fd.append("resource_type", "raw");
        const { data: out } = await api.post("/media/upload", fd,
            { timeout: 120000 });
        if (!out.url) throw new Error(t("تعذر رفع السيرة الذاتية"));
        return out.url;
    };

    const submit = async () => {
        if (!user) { onClose(); navigation.navigate("Login"); return; }
        if (questions.some((_, i) => !answers[i]?.trim())) {
            setError(t("أجب عن أسئلة صاحب العمل قبل التقديم"));
            return;
        }
        setBusy(true); setError("");
        try {
            let resumeUrl = null;
            let resumeName = "";
            if (file) {
                resumeUrl = await uploadCv(file);
                resumeName = file.name || "";
                // D3: persist the freshly uploaded CV as the saved resume so
                // the next apply modal prefills it (GET /users/me/resume).
                // Best-effort — a failed save must not block the application,
                // which already carries resume_url itself.
                try {
                    const { data: saved } = await api.put("/users/me/resume", {
                        resume_url: resumeUrl,
                        file_name: resumeName || "resume",
                        mime_type: file.mimeType || "application/pdf",
                    });
                    if (saved?.resume) setSavedResume(saved.resume);
                } catch (_) { /* application below still submits */ }
            }
            const { data } = await api.post(
                `/listings/${listing.id}/applications`, {
                    cover_note: coverNote,
                    resume_url: resumeUrl,
                    resume_file_name: resumeName,
                    screening_answers: answers,
                    country_code: listing.country_code,
                });
            setDone(data);
        } catch (e) {
            setError(e.response?.data?.detail || e.message || t("تعذر إرسال الطلب"));
        } finally { setBusy(false); }
    };

    return (
        <Modal visible={visible} transparent animationType="slide"
            onRequestClose={onClose}>
            <View style={styles.modalBg}>
                <ScrollView style={styles.sheet} contentContainerStyle={{ padding: 20 }}>
                    <View style={styles.sheetHeader}>
                        <View style={{ flex: 1 }}>
                            <Text style={styles.sheetTitle}>{t("قدّم الآن")}</Text>
                            <Text style={styles.employerMeta}>{listing.title}</Text>
                        </View>
                        <TouchableOpacity onPress={onClose} hitSlop={8}>
                            <Text style={styles.closeText}>×</Text>
                        </TouchableOpacity>
                    </View>
                    {done ? (
                        <View testID="apply-done" style={{ alignItems: "center", paddingVertical: 20 }}>
                            <Text style={styles.doneTitle}>
                                {done.already_applied
                                    ? t("سبق أن قدّمت على هذه الوظيفة")
                                    : t("تم إرسال طلبك بنجاح")}
                            </Text>
                            <Text style={styles.privacyNote}>
                                {t("تابع حالة طلبك من «تقديماتي» — سنعلمك عند أي تغيير")}
                            </Text>
                            <TouchableOpacity style={[styles.applyBtn, { alignSelf: "stretch" }]}
                                onPress={() => { onClose(); navigation.navigate("MyApplications"); }}>
                                <Text style={styles.applyBtnText}>{t("تقديماتي")}</Text>
                            </TouchableOpacity>
                        </View>
                    ) : (
                        <>
                            <Text style={styles.fieldLabel}>
                                {t("السيرة الذاتية")}
                                {cf.cv_required === false ? ` (${t("اختيارية")})` : ""}
                            </Text>
                            {!!savedResume && !file && (
                                <Text style={styles.privacyNote}>
                                    {t("سنستخدم سيرتك المحفوظة")}: {savedResume.file_name || t("السيرة الذاتية")}
                                </Text>
                            )}
                            <TouchableOpacity style={styles.uploadBox} onPress={pickCv}
                                testID="apply-cv-input">
                                <Text style={styles.uploadText} numberOfLines={1}>
                                    {file ? file.name : t("ارفع سيرتك الذاتية (PDF)")}
                                </Text>
                            </TouchableOpacity>
                            {questions.map((q, i) => (
                                <View key={i}>
                                    <Text style={styles.fieldLabel}>{q}</Text>
                                    <TextInput value={answers[i]} maxLength={1000}
                                        onChangeText={(v) => setAnswers((a) =>
                                            a.map((x, j) => (j === i ? v : x)))}
                                        placeholderTextColor={theme.colors.textMuted}
                                        style={styles.input} />
                                </View>
                            ))}
                            <Text style={styles.fieldLabel}>{t("رسالة تعريفية اختيارية")}</Text>
                            <TextInput value={coverNote} maxLength={5000} multiline
                                onChangeText={setCoverNote}
                                placeholder={t("عرّف بنفسك باختصار...")}
                                placeholderTextColor={theme.colors.textMuted}
                                style={[styles.input, { minHeight: 80, textAlignVertical: "top" }]} />
                            {!!error && <Text style={styles.errorText}>{error}</Text>}
                            <TouchableOpacity style={[styles.applyBtn, busy && { opacity: 0.6 }]}
                                disabled={busy} onPress={submit} testID="apply-submit">
                                <Text style={styles.applyBtnText}>
                                    {busy ? t("جارٍ الإرسال...") : t("إرسال الطلب")}
                                </Text>
                            </TouchableOpacity>
                            <Text style={styles.noFeeNote}>
                                {t("التقديم مجاني دائمًا — لا تدفع أي رسوم للتوظيف")}
                            </Text>
                        </>
                    )}
                </ScrollView>
            </View>
        </Modal>
    );
}

const styles = StyleSheet.create({
    chipRow: { flexDirection: "row", flexWrap: "wrap", gap: 6, marginBottom: 10 },
    badge: { backgroundColor: "rgba(79,182,230,0.12)", borderRadius: 999, paddingHorizontal: 10, paddingVertical: 4 },
    badgeText: { color: theme.colors.primaryHover, fontWeight: "800", fontSize: 12 },
    sectorChip: { backgroundColor: theme.colors.surfaceElevated, borderRadius: 999, paddingHorizontal: 10, paddingVertical: 4 },
    sectorText: { color: theme.colors.text, fontWeight: "700", fontSize: 12 },
    deadlineChip: { backgroundColor: "#FEF3C7", borderRadius: 999, paddingHorizontal: 10, paddingVertical: 4 },
    deadlineClosed: { backgroundColor: "#FEE2E2" },
    deadlineText: { color: "#92400E", fontWeight: "800", fontSize: 12 },
    salaryBox: { backgroundColor: theme.colors.surfaceElevated, borderRadius: 16, padding: 14, marginBottom: 12 },
    salaryNote: { color: theme.colors.textMuted, fontSize: 11, marginBottom: 2 },
    salaryIncludes: { color: theme.colors.textMuted, fontSize: 12, marginTop: 4 },
    factsGrid: { flexDirection: "row", flexWrap: "wrap", gap: 8, marginBottom: 12 },
    factCell: { flexGrow: 1, flexBasis: "30%", backgroundColor: theme.colors.surfaceElevated, borderRadius: 12, paddingHorizontal: 10, paddingVertical: 8 },
    factLabel: { color: theme.colors.textMuted, fontSize: 11 },
    factValue: { color: theme.colors.text, fontWeight: "800", fontSize: 13 },
    sectionTitle: { color: theme.colors.text, fontWeight: "900", fontSize: 16, marginTop: 14, marginBottom: 8 },
    subTitle: { color: theme.colors.text, fontWeight: "800", fontSize: 14, marginTop: 14, marginBottom: 6 },
    skillChip: { backgroundColor: "rgba(79,182,230,0.12)", borderRadius: 999, paddingHorizontal: 10, paddingVertical: 4 },
    skillText: { color: theme.colors.primaryHover, fontWeight: "700", fontSize: 12 },
    benefitChip: { backgroundColor: "rgba(16,185,129,0.12)", borderRadius: 999, paddingHorizontal: 10, paddingVertical: 4 },
    benefitText: { color: "#047857", fontWeight: "700", fontSize: 12 },
    portfolioLink: { color: theme.colors.primaryHover, fontWeight: "800", fontSize: 14, marginTop: 6 },
    privacyNote: { color: theme.colors.textMuted, fontSize: 12, marginTop: 6 },
    applyBtn: { backgroundColor: theme.colors.primary, borderRadius: 16, paddingVertical: 14, alignItems: "center", marginTop: 12 },
    applyBtnText: { color: "#fff", fontWeight: "900", fontSize: 15 },
    noFeeNote: { color: theme.colors.textMuted, fontSize: 11, textAlign: "center", marginTop: 8 },
    employerCard: { flexDirection: "row", alignItems: "center", gap: 12, backgroundColor: theme.colors.surfaceElevated, borderRadius: 16, padding: 14 },
    employerAvatar: { width: 48, height: 48, borderRadius: 14 },
    employerAvatarFallback: { width: 48, height: 48, borderRadius: 14, backgroundColor: theme.colors.primary, alignItems: "center", justifyContent: "center" },
    employerAvatarText: { color: "#fff", fontWeight: "900", fontSize: 18 },
    employerName: { color: theme.colors.text, fontWeight: "900", fontSize: 15 },
    employerMeta: { color: theme.colors.textMuted, fontSize: 12, marginTop: 2 },
    chevron: { color: theme.colors.primary, fontSize: 20 },
    otherJob: { flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: 10, backgroundColor: theme.colors.surfaceElevated, borderRadius: 12, paddingHorizontal: 12, paddingVertical: 10, marginBottom: 6 },
    otherJobTitle: { color: theme.colors.text, fontWeight: "800", fontSize: 13, flex: 1 },
    input: { backgroundColor: theme.colors.surfaceElevated, borderRadius: 12, paddingHorizontal: 12, paddingVertical: 11, color: theme.colors.text, fontSize: 14, marginBottom: 10 },
    secondaryBtn: { backgroundColor: theme.colors.surfaceElevated, borderRadius: 12, paddingVertical: 11, alignItems: "center" },
    secondaryBtnText: { color: theme.colors.text, fontWeight: "800", fontSize: 13 },
    modalBg: { flex: 1, backgroundColor: "rgba(0,0,0,0.55)", justifyContent: "flex-end" },
    sheet: { backgroundColor: theme.colors.surface, borderTopStartRadius: 24, borderTopEndRadius: 24, maxHeight: "92%" },
    sheetHeader: { flexDirection: "row", alignItems: "flex-start", marginBottom: 14 },
    sheetTitle: { color: theme.colors.text, fontWeight: "900", fontSize: 18 },
    closeText: { color: theme.colors.textMuted, fontSize: 24, paddingHorizontal: 6 },
    doneTitle: { color: theme.colors.text, fontWeight: "900", fontSize: 16, marginBottom: 6 },
    fieldLabel: { color: theme.colors.text, fontWeight: "800", fontSize: 12, marginBottom: 6, marginTop: 8 },
    uploadBox: { borderWidth: 1, borderStyle: "dashed", borderColor: theme.colors.border, backgroundColor: theme.colors.surfaceElevated, borderRadius: 12, paddingHorizontal: 12, paddingVertical: 14, marginBottom: 6 },
    uploadText: { color: theme.colors.text, fontSize: 13 },
    errorText: { color: "#DC2626", fontSize: 12, marginVertical: 6 },
});
