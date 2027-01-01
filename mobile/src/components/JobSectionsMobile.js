import { useEffect, useRef, useState } from "react";
import { showFeedback } from "../feedbackStore";
import { View, Text, TouchableOpacity, Pressable, Modal, TextInput, ScrollView, StyleSheet, Linking, Image } from "react-native";
import * as DocumentPicker from "expo-document-picker";
import api from "../api";
import { uploadSignedUri } from "../signedUpload";
import { theme } from "../theme";
import { useAuth } from "../AuthContext";
import { useI18n } from "../I18nContext";
import { buildSpecRows } from "./ListingSpecsMobile";
import { thumbUrl } from "../imageUrl";
import PriceDisplay from "./PriceDisplay";
import { applicationPageParams, applicationPageState } from "../cursorPaging";
import { useThemeMode } from "../ThemeContext";

/**
 * Phase 4 slices 4J-2/4J-3 (mobile): job/seeker detail sections +
 * apply modal, same logic as web JobSections. Salary honest block,
 * deadline countdown, skills/benefits chips, employer card with
 * other jobs; seeker expected salary/availability/portfolio, contact
 * private (in-app chat first). Apply = CV file upload or saved
 * resume + cover note + <=2 screening answers. No seeker fee.
 */


// Malformed props/contexts/rows (throwing getters, null, huge or
// wrong-typed values) must degrade per-field, never crash a screen;
// callbacks/api/navigation/alerts are best-effort, lists bounded.
const safeGet = (o, k) => { try { return o == null ? undefined : o[k]; } catch { return undefined; } };
const recOf = (v) => (v && typeof v === "object" && !Array.isArray(v) ? v : {});
const strOf = (v, max = 500) => (typeof v === "string" ? v.slice(0, max)
    : (typeof v === "number" && Number.isFinite(v) ? String(v).slice(0, max) : ""));
const idOf = (v) => strOf(v, 128) || "0";
const numOf = (v) => {
    const n = typeof v === "number" ? v
        : (typeof v === "string" && v.trim() ? Number(v) : NaN);
    return Number.isFinite(n) ? n : null;
};
const clampOf = (v, lo, hi, fallback = null) => {
    const n = numOf(v);
    return n == null ? fallback : Math.min(hi, Math.max(lo, n));
};
const listOf = (v, scan = 200, show = 50) => {
    if (!Array.isArray(v)) return [];
    let len = 0;
    try { len = Math.min(v.length, scan); } catch { return []; }
    const out = [];
    for (let i = 0; i < len && out.length < show; i++) {
        let x; try { x = v[i]; } catch { continue; }
        out.push(x);
    }
    return out;
};
const callOf = (fn, ...args) => {
    try { return typeof fn === "function" ? fn(...args) : undefined; }
    catch { return undefined; }
};
const callbackOf = (fn, owner, ...args) => {
    try {
        if (typeof fn !== "function") return false;
        const r = fn.call(owner, ...args);
        if (r && typeof r.catch === "function") r.catch(() => {});
        return true;
    } catch { return false; }
};
const hookI18n = () => {
    try { return recOf(useI18n()); } catch { return {}; }
};
const makeTr = (i18n) => (key, max = 500) => {
    const k = strOf(key, max);
    try {
        const fn = safeGet(i18n, "t");
        const r = typeof fn === "function" ? fn.call(i18n, k) : k;
        return typeof r === "string" && r ? r.slice(0, max) : k;
    } catch { return k; }
};
const alertOf = (msg, msg2) => (msg2 === undefined
    ? showFeedback(strOf(msg, 1000))
    : showFeedback(strOf(msg, 200), strOf(msg2, 1000)));
const reqOf = (method, ...args) => {
    try {
        const fn = safeGet(api, method);
        if (typeof fn !== "function") return Promise.reject(new Error(method));
        return Promise.resolve(fn.call(api, ...args));
    } catch (e) { return Promise.reject(e); }
};
const detailOf = (e) => strOf(safeGet(safeGet(safeGet(e, "response"), "data"), "detail"), 500);
const dateOf = (v, dateOnly = false) => {
    try {
        if (typeof v !== "string" && typeof v !== "number") return "";
        const d = new Date(typeof v === "string" ? v.slice(0, 128) : v);
        if (!Number.isFinite(d.getTime())) return "";
        const r = dateOnly ? d.toLocaleDateString() : d.toLocaleString();
        return typeof r === "string" ? r.slice(0, 64) : "";
    } catch { return ""; }
};
const spreadOf = (v) => {
    const src = recOf(v); const out = {};
    let keys = [];
    try { keys = Object.keys(src).slice(0, 200); } catch { return out; }
    for (const k of keys) out[k] = safeGet(src, k);
    return out;
};
const boundedSetter = (setter, max) => (v) => {
    try { setter(strOf(v, max)); } catch { /* best-effort */ }
};
const safeSet = (setter, v) => { try { setter(v); } catch { /* best-effort */ } };
const navOf = (navigation, method, ...args) =>
    callbackOf(safeGet(navigation, method), navigation, ...args);
const moneyOf = (v) => {
    const n = clampOf(v, -1000000000000, 1000000000000);
    return n == null ? "" : n.toLocaleString();
};

const hookAuth = () => {
    try { return recOf(useAuth()); } catch { return {}; }
};
const splitChips = (v) => strOf(v, 4000).split(/،|,/).slice(0, 100) // i18n-data: Arabic comma is a list separator, not UI copy
    .map((x) => strOf(x, 100).trim()).filter(Boolean).slice(0, 50);
const urlOf = (v) => {
    const u = strOf(v, 2048);
    return /^https?:\/\//i.test(u) ? u : "";
};

export const APPLICATION_STATUS = {
    submitted: "تم الإرسال", // i18n-data: source key rendered via tr()/t() or test fixture
    viewed: "تم الاطّلاع", // i18n-data: source key rendered via tr()/t() or test fixture
    shortlisted: "القائمة المختصرة", // i18n-data: source key rendered via tr()/t() or test fixture
    rejected: "غير مختار", // i18n-data: source key rendered via tr()/t() or test fixture
    hired: "تم القبول", // i18n-data: source key rendered via tr()/t() or test fixture
    withdrawn: "مسحوب", // i18n-data: source key rendered via tr()/t() or test fixture
};

export function isJobListing(listing) {
    return strOf(safeGet(listing, "category"), 64) === "jobs";
}
export function isSeekerListing(listing) {
    const cf = recOf(safeGet(listing, "custom_fields"));
    return isJobListing(listing)
        && (strOf(safeGet(cf, "post_type"), 32) === "seeker"
            || strOf(safeGet(listing, "subcategory"), 64)
                === "job_seeker");
}

function chipsFrom(rows, key) {
    const row = listOf(rows, 200, 100)
        .find((r) => strOf(safeGet(recOf(r), "key"), 64) === key);
    if (!row) return [];
    return splitChips(safeGet(recOf(row), "value"));
}

export function JobDetailSectionsMobile(props) { const { palette } = useThemeMode(); const styles = makeStyles_styles(palette);
    const i18n = hookI18n();
    const tr = makeTr(i18n);
    const lang = strOf(safeGet(i18n, "lang"), 16) || "ar";
    const user = safeGet(hookAuth(), "user");
    const p = recOf(props);
    const listing = recOf(safeGet(p, "listing"));
    const category = safeGet(p, "category");
    const navigation = safeGet(p, "navigation");
    const onApply = safeGet(p, "onApply");
    const listingId = idOf(safeGet(listing, "id"));
    const listingUserId = idOf(safeGet(listing, "user_id"));
    const subcategory = strOf(safeGet(listing, "subcategory"), 64);
    const countryCode = strOf(safeGet(listing, "country_code"), 8);
    const cf = recOf(safeGet(listing, "custom_fields"));
    const seeker = isSeekerListing(listing);
    const userId = safeGet(user, "id");
    const isOwner = Boolean(user) && userId != null
        && String(userId) === listingUserId;
    const rowsRaw = callOf(buildSpecRows, category, subcategory, cf, lang);
    const rows = listOf(rowsRaw, 200, 100).map((r) => {
        const row = recOf(r);
        return { key: strOf(safeGet(row, "key"), 64),
            label: strOf(safeGet(row, "label"), 200),
            value: strOf(safeGet(row, "value")) };
    }).filter((r) => r.key);
    const byKey = {};
    for (const r of rows) byKey[r.key] = r;
    const skillsOther = safeGet(cf, "skills_other")
        ? strOf(safeGet(cf, "skills_other"), 4000).split(/،|,/).slice(0, 100).map((x) => strOf(x, 100).trim()).filter(Boolean) // i18n-data: source key rendered via tr()/t() or test fixture
        : [];
    const skills = [...chipsFrom(rows, "skills"), ...skillsOther]
        .slice(0, 50);
    const benefits = chipsFrom(rows, "benefits");
    const [employer, setEmployer] = useState(null);
    const [applicants, setApplicants] = useState(null);
    const [applicantsHasMore, setApplicantsHasMore] = useState(false);
    const [questions, setQuestions] = useState(
        () => [...listOf(safeGet(listing, "screening_questions"),
            10, 2).map((q) => strOf(q, 300)), "", ""].slice(0, 2));
    const [savingQ, setSavingQ] = useState(false);
    // S32c: free screening templates fill an empty slot only.
    const [screeningTemplates, setScreeningTemplates] = useState([]);
    useEffect(() => {
        if (!isOwner || seeker) return undefined;
        let active = true;
        reqOf("get", "/ai/buying-agent/sectors/jobs")
            .then((res) => {
                if (!active) return;
                const rows = listOf(safeGet(safeGet(res, "data"),
                    "screening_templates"), 50, 12)
                    .map((x) => recOf(x));
                safeSet(setScreeningTemplates, rows);
            }).catch(() => {});
        return () => { active = false; };
    }, [isOwner, seeker]);
    const savingRef = useRef(false);
    const cleanEmployer = employer == null ? null : recOf(employer);
    const employerName = strOf(safeGet(cleanEmployer, "name"), 200);
    const employerCity = strOf(safeGet(cleanEmployer, "city"), 100);
    const employerAvatarRaw = urlOf(
        safeGet(cleanEmployer, "avatar_url"));
    const employerAvatar = employerAvatarRaw
        ? urlOf(callOf(thumbUrl, employerAvatarRaw, 200))
            || employerAvatarRaw : "";
    const activeJobsCount = clampOf(
        safeGet(cleanEmployer, "active_jobs_count"), 0, 1000000, 0);
    const otherJobs = listOf(safeGet(cleanEmployer, "active_jobs"),
        200, 50).map((j) => {
            const row = recOf(j);
            return { id: idOf(safeGet(row, "id")),
                title: strOf(safeGet(row, "title")),
                city: strOf(safeGet(row, "city"), 100) };
        }).filter((j) => j.id !== listingId).slice(0, 4);
    const applicantsCount = applicants == null ? null
        : listOf(applicants, 500, 500).length;
    const hasMore = applicantsHasMore === true;
    const isSavingQ = savingQ === true;
    const cleanQuestions = [0, 1].map((i) =>
        strOf(listOf(questions, 10, 10)[i], 300));
    const portfolioUrl = urlOf(safeGet(cf, "portfolio_url"));
    const contactHidden = safeGet(listing, "contact_hidden") === true;

    useEffect(() => {
        if (seeker) return undefined;
        let active = true;
        reqOf("get", `/employers/${listingUserId}`,
            { params: { country_code: countryCode } })
            .then((res) => {
                if (active) {
                    safeSet(setEmployer,
                        recOf(safeGet(res, "data")));
                }
            })
            .catch(() => {});
        return () => { active = false; };
    }, [listingUserId, countryCode, seeker]);

    useEffect(() => {
        if (!isOwner || seeker) return undefined;
        let active = true;
        const params = recOf(callOf(applicationPageParams));
        reqOf("get", `/listings/${listingId}/applications`,
            { params })
            .then((res) => {
                if (!active) return;
                const state = recOf(callOf(applicationPageState,
                    safeGet(res, "data")));
                safeSet(setApplicants,
                    listOf(safeGet(state, "items"), 500, 100));
                safeSet(setApplicantsHasMore,
                    safeGet(state, "hasMore") === true);
            })
            .catch(() => { if (active) safeSet(setApplicants, []); });
        return () => { active = false; };
    }, [isOwner, seeker, listingId]);

    const deadline = (() => {
        const raw = safeGet(cf, "application_deadline");
        if (seeker || !raw) return null;
        if (typeof raw !== "string" && typeof raw !== "number") {
            return null;
        }
        const day = new Date(
            typeof raw === "string" ? raw.slice(0, 128) : raw);
        if (!Number.isFinite(day.getTime())) return null;
        const today = new Date(); today.setHours(0, 0, 0, 0);
        const target = new Date(day); target.setHours(0, 0, 0, 0);
        const days = Math.round((target - today) / 86400000);
        if (!Number.isFinite(days) || Math.abs(days) > 36500) {
            return null;
        }
        if (days < 0) return { text: tr("انتهى موعد التقديم"), closed: true };
        if (days === 0) return { text: tr("آخر يوم للتقديم اليوم"), closed: false };
        return { text: `${tr("تبقّى")} ${days} ${tr("يوم للتقديم")}`, closed: false };
    })();

    const sectorRaw = listOf(safeGet(category, "subcategories"),
        200, 100).find((x) =>
            strOf(safeGet(recOf(x), "key"), 64) === subcategory);
    const sector = sectorRaw ? recOf(sectorRaw) : null;
    const sectorLabel = sector
        ? strOf(safeGet(sector, "label"), 100)
            || strOf(safeGet(sector, "name_ar"), 100)
            || strOf(safeGet(sector, "key"), 64) : "";
    const salaryMode = strOf(safeGet(cf, "salary_mode"), 32);
    const salaryModeNote = seeker ? tr("الراتب المتوقع")
        : salaryMode === "after_interview" ? tr("الراتب يُحدد بعد المقابلة")
        : salaryMode === "negotiable" ? tr("الراتب قابل للتفاوض")
        : tr("الراتب المعلن");
    const factKeys = seeker
        ? ["experience", "employment_type", "workplace_type", "education", "notice_period", "available_from"]
        : ["employment_type", "workplace_type", "experience", "education", "vacancies", "urgent_hiring"];
    const facts = factKeys.map((k) => byKey[k]).filter(Boolean);
    const badgeText = seeker ? tr("باحث عن عمل") : tr("وظيفة شاغرة");
    const salaryIncludes = byKey.salary_includes
        ? byKey.salary_includes.value : "";
    const skillsTitle = tr("المهارات");
    const benefitsTitle = tr("المزايا");
    const portfolioLabel = tr("معرض الأعمال");
    const privacyText = tr("بيانات تواصل الباحث خاصة — تواصل معه داخل المنصة أولًا");
    const applyLabel = deadline && deadline.closed
        ? tr("انتهى موعد التقديم") : tr("قدّم الآن");
    const noFeeText = tr("التقديم مجاني دائمًا — لا تدفع أي رسوم للتوظيف");
    const employerTitle = tr("جهة التوظيف");
    const employerMeta = [
        byKey.employer_type ? byKey.employer_type.value : null,
        byKey.company_size
            ? `${tr("حجم الشركة")}: ${byKey.company_size.value}` : null,
        employerCity || null,
        `${activeJobsCount} ${tr("وظيفة مفتوحة")}`,
    ].filter(Boolean).join(" · ").slice(0, 500);
    const otherJobsTitle = tr("وظائف أخرى من نفس الجهة");
    const applicantsTitle = tr("المتقدمون")
        + (applicantsCount != null
            ? ` (${applicantsCount}${hasMore ? "+" : ""})` : "");
    const manageLabel = tr("إدارة المتقدمين");
    const questionsTitle = tr("أسئلة فرز للمتقدمين");
    const questionsNote = tr("سؤالان كحد أقصى — يجيب عنهما المتقدم قبل إرسال طلبه");
    const questionPlaceholder = tr("سؤال الفرز");
    const saveLabel = isSavingQ ? tr("جارٍ الحفظ...") : tr("حفظ الأسئلة");

    const saveQuestions = async () => {
        if (savingRef.current) return;
        savingRef.current = true;
        safeSet(setSavingQ, true);
        try {
            await reqOf("put",
                `/listings/${listingId}/screening-questions`,
                { questions: cleanQuestions
                    .map((q) => q.trim()).filter(Boolean) });
            alertOf(tr("تم"), tr("تم حفظ أسئلة الفرز"));
        } catch (e) {
            alertOf(tr("خطأ"), detailOf(e) || tr("تعذر الحفظ"));
        } finally {
            savingRef.current = false;
            safeSet(setSavingQ, false);
        }
    };
    const openPortfolio = () => {
        if (!portfolioUrl) return;
        callbackOf(safeGet(Linking, "openURL"), Linking, portfolioUrl);
    };
    const applyOf = () => callbackOf(onApply);
    const updateQuestion = (i, v) => {
        try {
            setQuestions((q) => {
                const base = [0, 1].map((j) =>
                    strOf(listOf(q, 10, 10)[j], 300));
                base[i] = strOf(v, 300);
                return base;
            });
        } catch { /* best-effort */ }
    };

    return (
        <View testID="job-detail-sections" accessibilityRole="text"
            accessibilityLabel={badgeText}>
            <View style={styles.chipRow}>
                <View style={styles.badge} accessibilityRole="text"
                    accessibilityLabel={badgeText}>
                    <Text style={styles.badgeText}
                        accessibilityRole="text"
                        accessibilityLabel={badgeText}>
                        {badgeText}
                    </Text>
                </View>
                {!!sectorLabel && (
                    <View style={styles.sectorChip}
                        accessibilityRole="text"
                        accessibilityLabel={sectorLabel}>
                        <Text style={styles.sectorText}
                            accessibilityRole="text"
                            accessibilityLabel={sectorLabel}>
                            {sectorLabel}
                        </Text>
                    </View>
                )}
                {!!deadline && (
                    <View style={[styles.deadlineChip, deadline.closed && styles.deadlineClosed]}
                        accessibilityRole="text"
                        accessibilityLabel={deadline.text}>
                        <Text style={styles.deadlineText}
                            accessibilityRole="text"
                            accessibilityLabel={deadline.text}>
                            {deadline.text}</Text>
                    </View>
                )}
            </View>
            <View style={styles.salaryBox} testID="job-salary-block"
                accessibilityRole="text"
                accessibilityLabel={salaryModeNote}>
                <Text style={styles.salaryNote} accessibilityRole="text"
                    accessibilityLabel={salaryModeNote}>
                    {salaryModeNote}</Text>
                <PriceDisplay listing={listing} size="detail" />
                {!!salaryIncludes && (
                    <Text style={styles.salaryIncludes}
                        accessibilityRole="text"
                        accessibilityLabel={salaryIncludes}>
                        {salaryIncludes}</Text>
                )}
            </View>
            {facts.length > 0 && (
                <View style={styles.factsGrid}>
                    {facts.map((fact) => (
                        <View key={fact.key} style={styles.factCell}
                            accessibilityRole="text"
                            accessibilityLabel={fact.label}>
                            <Text style={styles.factLabel}
                                accessibilityRole="text"
                                accessibilityLabel={fact.label}>
                                {fact.label}</Text>
                            <Text style={styles.factValue}
                                accessibilityRole="text"
                                accessibilityLabel={fact.value}>
                                {fact.value}</Text>
                        </View>
                    ))}
                </View>
            )}
            {skills.length > 0 && (
                <>
                    <Text style={styles.sectionTitle}
                        accessibilityRole="header"
                        accessibilityLabel={skillsTitle}>
                        {skillsTitle}</Text>
                    <View style={styles.chipRow}>
                        {skills.map((sk, i) => (
                            <View key={sk + "-" + i}
                                style={styles.skillChip}
                                accessibilityRole="text"
                                accessibilityLabel={sk}>
                                <Text style={styles.skillText}
                                    accessibilityRole="text"
                                    accessibilityLabel={sk}>{sk}</Text>
                            </View>
                        ))}
                    </View>
                </>
            )}
            {benefits.length > 0 && (
                <>
                    <Text style={styles.sectionTitle}
                        accessibilityRole="header"
                        accessibilityLabel={benefitsTitle}>
                        {benefitsTitle}</Text>
                    <View style={styles.chipRow}>
                        {benefits.map((b, i) => (
                            <View key={b + "-" + i}
                                style={styles.benefitChip}
                                accessibilityRole="text"
                                accessibilityLabel={b}>
                                <Text style={styles.benefitText}
                                    accessibilityRole="text"
                                    accessibilityLabel={b}>{b}</Text>
                            </View>
                        ))}
                    </View>
                </>
            )}
            {seeker && !!portfolioUrl && (
                <TouchableOpacity onPress={openPortfolio}
                    accessibilityRole="link"
                    accessibilityLabel={portfolioLabel}>
                    <Text style={styles.portfolioLink}
                        accessibilityRole="text"
                        accessibilityLabel={portfolioLabel}>
                        {portfolioLabel}</Text>
                </TouchableOpacity>
            )}
            {seeker && contactHidden && !isOwner && (
                <Text style={styles.privacyNote}
                    accessibilityRole="text"
                    accessibilityLabel={privacyText}>
                    {privacyText}
                </Text>
            )}
            {!seeker && !isOwner && (
                <>
                    <TouchableOpacity
                        testID="job-apply-btn"
                        accessibilityRole="button"
                        accessibilityLabel={applyLabel}
                        accessibilityState={{
                            disabled: Boolean(deadline && deadline.closed) }}
                        disabled={Boolean(deadline && deadline.closed)}
                        onPress={applyOf}
                        style={[styles.applyBtn, deadline && deadline.closed && { opacity: 0.5 }]}
                        activeOpacity={0.88}>
                        <Text style={styles.applyBtnText}
                            accessibilityRole="text"
                            accessibilityLabel={applyLabel}>
                            {applyLabel}
                        </Text>
                    </TouchableOpacity>
                    <Text style={styles.noFeeNote}
                        accessibilityRole="text"
                        accessibilityLabel={noFeeText}>
                        {noFeeText}
                    </Text>
                </>
            )}

            {!seeker && cleanEmployer && (
                <View testID="employer-card" accessibilityRole="text"
                    accessibilityLabel={employerTitle}>
                    <Text style={styles.sectionTitle}
                        accessibilityRole="header"
                        accessibilityLabel={employerTitle}>
                        {employerTitle}</Text>
                    <TouchableOpacity
                        style={styles.employerCard}
                        accessibilityRole="button"
                        accessibilityLabel={employerName}
                        onPress={() => navOf(navigation, "navigate",
                            "Company",
                            { employerId: listingUserId })}>
                        {employerAvatar
                            ? <Image source={{ uri: employerAvatar }} style={styles.employerAvatar} accessibilityRole="image" accessibilityLabel={employerName} />
                            : <View style={styles.employerAvatarFallback}
                                accessibilityRole="text"
                                accessibilityLabel={employerName}>
                                <Text style={styles.employerAvatarText}
                                    accessibilityRole="text"
                                    accessibilityLabel={employerName}>
                                    {(employerName || "U").slice(0, 1)}</Text>
                            </View>}
                        <View style={{ flex: 1 }}>
                            <Text style={styles.employerName}
                                accessibilityRole="text"
                                accessibilityLabel={employerName}>
                                {employerName}</Text>
                            <Text style={styles.employerMeta}
                                accessibilityRole="text"
                                accessibilityLabel={employerMeta}>
                                {employerMeta}
                            </Text>
                        </View>
                        <Text style={styles.chevron}
                            accessibilityRole="text"
                            accessibilityLabel={employerName}>›</Text>
                    </TouchableOpacity>
                    {otherJobs.length > 0 && (
                        <>
                            <Text style={styles.subTitle}
                                accessibilityRole="header"
                                accessibilityLabel={otherJobsTitle}>
                                {otherJobsTitle}</Text>
                            {otherJobs.map((j) => (
                                <TouchableOpacity key={j.id} style={styles.otherJob}
                                    accessibilityRole="button"
                                    accessibilityLabel={j.title}
                                    onPress={() => navOf(navigation,
                                        "push", "ListingDetail",
                                        { id: j.id })}>
                                    <Text style={styles.otherJobTitle} numberOfLines={1}
                                        accessibilityRole="text"
                                        accessibilityLabel={j.title}>
                                        {j.title}</Text>
                                    <Text style={styles.employerMeta}
                                        accessibilityRole="text"
                                        accessibilityLabel={j.city}>
                                        {j.city}</Text>
                                </TouchableOpacity>
                            ))}
                        </>
                    )}
                </View>
            )}

            {isOwner && !seeker && (
                <View testID="job-owner-panel" accessibilityRole="text"
                    accessibilityLabel={applicantsTitle}>
                    <Text style={styles.sectionTitle}
                        accessibilityRole="header"
                        accessibilityLabel={applicantsTitle}>
                        {applicantsTitle}
                    </Text>
                    <TouchableOpacity style={styles.applyBtn}
                        accessibilityRole="button"
                        accessibilityLabel={manageLabel}
                        onPress={() => navOf(navigation, "navigate",
                            "MyApplications", { tab: "inbox" })}>
                        <Text style={styles.applyBtnText}
                            accessibilityRole="text"
                            accessibilityLabel={manageLabel}>
                            {manageLabel}</Text>
                    </TouchableOpacity>
                    <Text style={styles.subTitle}
                        accessibilityRole="header"
                        accessibilityLabel={questionsTitle}>
                        {questionsTitle}</Text>
                    <Text style={styles.privacyNote}
                        accessibilityRole="text"
                        accessibilityLabel={questionsNote}>
                        {questionsNote}
                    </Text>
                    <View style={styles.chipRow} testID="screening-templates">
                        {listOf(screeningTemplates, 50, 12).map((tpl) => {
                            const row = recOf(tpl);
                            const label = strOf(lang === "ar"
                                ? safeGet(row, "label_ar")
                                : safeGet(row, "label_en"), 80);
                            if (!label) return null;
                            return (
                                <TouchableOpacity
                                    key={strOf(safeGet(row, "id"), 64) || label}
                                    style={styles.sectorChip}
                                    accessibilityRole="button"
                                    accessibilityLabel={label}
                                    onPress={() => {
                                        const slot = cleanQuestions
                                            .findIndex((v) => !v.trim());
                                        if (slot >= 0) updateQuestion(slot,
                                            strOf(lang === "ar"
                                                ? safeGet(row, "question_ar")
                                                : safeGet(row, "question_en"), 300));
                                    }}>
                                    <Text style={styles.sectorText}>{label}</Text>
                                </TouchableOpacity>
                            );
                        })}
                    </View>
                    {[0, 1].map((i) => (
                        <TextInput key={i} value={cleanQuestions[i]}
                            maxLength={300}
                            accessibilityRole="text"
                            accessibilityLabel={
                                `${questionPlaceholder} ${i + 1}`}
                            onChangeText={(v) => updateQuestion(i, v)}
                            placeholder={`${questionPlaceholder} ${i + 1}`}
                            placeholderTextColor={safeGet(safeGet(theme, "colors"), "textMuted")}
                            style={styles.input} />
                    ))}
                    <TouchableOpacity style={styles.secondaryBtn}
                        accessibilityRole="button"
                        accessibilityLabel={saveLabel}
                        accessibilityState={{
                            disabled: isSavingQ, busy: isSavingQ }}
                        disabled={isSavingQ} onPress={saveQuestions}>
                        <Text style={styles.secondaryBtnText}
                            accessibilityRole="text"
                            accessibilityLabel={saveLabel}>
                            {saveLabel}
                        </Text>
                    </TouchableOpacity>
                </View>
            )}
        </View>
    );
}

export function ApplyModalMobile(props) { const { palette } = useThemeMode(); const styles = makeStyles_styles(palette);
    const tr = makeTr(hookI18n());
    const user = safeGet(hookAuth(), "user");
    const p = recOf(props);
    const listing = recOf(safeGet(p, "listing"));
    const visible = safeGet(p, "visible") === true;
    const onClose = safeGet(p, "onClose");
    const navigation = safeGet(p, "navigation");
    const listingId = idOf(safeGet(listing, "id"));
    const listingTitle = strOf(safeGet(listing, "title"));
    const countryCode = strOf(safeGet(listing, "country_code"), 8);
    const cf = recOf(safeGet(listing, "custom_fields"));
    const questions = listOf(safeGet(listing, "screening_questions"),
        10, 2).map((q) => strOf(q, 300));
    const [savedResume, setSavedResume] = useState(undefined);
    const [file, setFile] = useState(null);
    const [coverNote, setCoverNote] = useState("");
    const [answers, setAnswers] = useState(
        () => questions.map(() => ""));
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState("");
    const [done, setDone] = useState(null);
    const busyRef = useRef(false);
    const pickRef = useRef(false);
    const cleanSavedResume = savedResume == null
        ? null : recOf(savedResume);
    const savedResumeName = strOf(
        safeGet(cleanSavedResume, "file_name"), 200);
    const cleanFile = file == null ? null : recOf(file);
    const fileName = strOf(safeGet(cleanFile, "name"), 200);
    const cleanCoverNote = strOf(coverNote, 5000);
    const cleanAnswers = questions.map((_, i) =>
        strOf(listOf(answers, 10, 10)[i], 1000));
    const isBusy = busy === true;
    const cleanError = strOf(error, 500);
    const cleanDone = done == null ? null : recOf(done);
    const alreadyApplied = safeGet(cleanDone, "already_applied") === true;
    const cvOptional = safeGet(cf, "cv_required") === false;
    const sheetTitle = tr("قدّم الآن");
    const closeLabel = sheetTitle;
    const doneTitle = alreadyApplied
        ? tr("سبق أن قدّمت على هذه الوظيفة")
        : tr("تم إرسال طلبك بنجاح");
    const doneNote = tr("تابع حالة طلبك من «تقديماتي» — سنعلمك عند أي تغيير");
    const myAppsLabel = tr("تقديماتي");
    const cvLabel = tr("السيرة الذاتية")
        + (cvOptional ? ` (${tr("اختيارية")})` : "");
    const savedResumeLine = cleanSavedResume && !cleanFile
        ? tr("سنستخدم سيرتك المحفوظة") + ": "
            + (savedResumeName || tr("السيرة الذاتية")) : "";
    const uploadLabel = cleanFile && fileName
        ? fileName : tr("ارفع سيرتك الذاتية (PDF)");
    const coverLabel = tr("رسالة تعريفية اختيارية");
    const coverPlaceholder = tr("عرّف بنفسك باختصار...");
    const submitLabel = isBusy
        ? tr("جارٍ الإرسال...") : tr("إرسال الطلب");
    const noFeeText = tr("التقديم مجاني دائمًا — لا تدفع أي رسوم للتوظيف");
    const closeOf = () => callbackOf(onClose);

    useEffect(() => {
        if (!visible || !user) return undefined;
        let active = true;
        reqOf("get", "/users/me/resume")
            .then((res) => {
                if (active) {
                    const data = safeGet(res, "data");
                    safeSet(setSavedResume,
                        data == null ? null : recOf(data));
                }
            })
            .catch(() => { if (active) safeSet(setSavedResume, null); });
        return () => { active = false; };
    }, [visible, user]);

    const pickCv = async () => {
        if (pickRef.current) return;
        pickRef.current = true;
        try {
            const fn = safeGet(DocumentPicker, "getDocumentAsync");
            if (typeof fn !== "function") return;
            const result = recOf(await fn.call(DocumentPicker, {
                type: ["application/pdf", "application/msword",
                    "application/vnd.openxmlformats-officedocument.wordprocessingml.document"],
                copyToCacheDirectory: true,
            }));
            const asset = listOf(safeGet(result, "assets"), 10, 1)[0];
            if (safeGet(result, "canceled") !== true && asset) {
                const a = recOf(asset);
                safeSet(setFile, {
                    uri: strOf(safeGet(a, "uri"), 2048),
                    name: strOf(safeGet(a, "name"), 200),
                    size: clampOf(safeGet(a, "size"),
                        0, 1000000000),
                    mimeType: strOf(safeGet(a, "mimeType"), 100),
                });
            }
        } catch { /* picker is best-effort */ }
        finally { pickRef.current = false; }
    };

    const uploadCv = async (f) => {
        const clean = recOf(f);
        const size = clampOf(safeGet(clean, "size"), 0, 1000000000);
        if (size && size > 10 * 1024 * 1024) {
            throw new Error(tr("السيرة الذاتية أكبر من 10 ميجابايت"));
        }
        const rawMime = strOf(safeGet(clean, "mimeType"), 100)
            .toLowerCase();
        const fileName = strOf(safeGet(clean, "name"), 200);
        const mimeType = ["application/pdf", "application/msword",
            "application/vnd.openxmlformats-officedocument.wordprocessingml.document"]
            .includes(rawMime) ? rawMime
            : (/\.docx$/i.test(fileName)
                ? "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
                : /\.doc$/i.test(fileName) ? "application/msword"
                : "application/pdf");
        const out = recOf(await uploadSignedUri({
            api, uri: strOf(safeGet(clean, "uri"), 2048),
            kind: "document", scope: "listing", mimeType,
        }));
        const uploadedUrl = urlOf(safeGet(out, "url"))
            || strOf(safeGet(out, "url"), 2048);
        if (!uploadedUrl) {
            throw new Error(tr("تعذر رفع السيرة الذاتية"));
        }
        return uploadedUrl;
    };

    const submit = async () => {
        if (busyRef.current) return;
        if (!user) {
            closeOf();
            navOf(navigation, "navigate", "Login");
            return;
        }
        if (questions.some((_, i) => !cleanAnswers[i].trim())) {
            safeSet(setError, tr("أجب عن أسئلة صاحب العمل قبل التقديم"));
            return;
        }
        busyRef.current = true;
        safeSet(setBusy, true);
        safeSet(setError, "");
        try {
            let resumeUrl = null;
            let resumeName = "";
            if (cleanFile) {
                resumeUrl = await uploadCv(cleanFile);
                resumeName = fileName;
                // D3: persist the freshly uploaded CV as the saved resume so
                // the next apply modal prefills it (GET /users/me/resume).
                // Best-effort — a failed save must not block the application,
                // which already carries resume_url itself.
                try {
                    const res = await reqOf("put", "/users/me/resume", {
                        resume_url: resumeUrl,
                        file_name: resumeName || "resume",
                        mime_type: strOf(
                            safeGet(cleanFile, "mimeType"), 100)
                            || "application/pdf",
                    });
                    const saved = recOf(safeGet(res, "data"));
                    const savedResumeRow = safeGet(saved, "resume");
                    if (savedResumeRow) {
                        safeSet(setSavedResume, recOf(savedResumeRow));
                    }
                } catch { /* application below still submits */ }
            }
            const res = await reqOf("post",
                `/listings/${listingId}/applications`, {
                    cover_note: cleanCoverNote,
                    resume_url: resumeUrl,
                    resume_file_name: resumeName,
                    screening_answers: cleanAnswers,
                    country_code: countryCode,
                });
            const data = safeGet(res, "data");
            safeSet(setDone, data == null ? {} : recOf(data));
        } catch (e) {
            safeSet(setError, detailOf(e)
                || strOf(safeGet(e, "message"), 500)
                || tr("تعذر إرسال الطلب"));
        } finally {
            busyRef.current = false;
            safeSet(setBusy, false);
        }
    };
    const updateAnswer = (i, v) => {
        try {
            setAnswers((a) => {
                const base = questions.map((_, j) =>
                    strOf(listOf(a, 10, 10)[j], 1000));
                base[i] = strOf(v, 1000);
                return base;
            });
        } catch { /* best-effort */ }
    };

    return (
        <Modal visible={visible} transparent animationType="slide"
            onRequestClose={closeOf}>
            <View style={styles.modalBg}>
                <Pressable accessibilityRole="button" accessibilityLabel="إغلاق" onPress={closeOf} style={{ position: "absolute", top: 0, bottom: 0, start: 0, end: 0 }} />
                <ScrollView style={styles.sheet} contentContainerStyle={{ padding: 20 }}>
                    <View style={styles.sheetHeader}>
                        <View style={{ flex: 1 }}>
                            <Text style={styles.sheetTitle}
                                accessibilityRole="header"
                                accessibilityLabel={sheetTitle}>
                                {sheetTitle}</Text>
                            <Text style={styles.employerMeta}
                                accessibilityRole="text"
                                accessibilityLabel={listingTitle}>
                                {listingTitle}</Text>
                        </View>
                        <TouchableOpacity onPress={closeOf} hitSlop={8}
                            accessibilityRole="button"
                            accessibilityLabel={closeLabel}>
                            <Text style={styles.closeText}
                                accessibilityRole="text"
                                accessibilityLabel={closeLabel}>×</Text>
                        </TouchableOpacity>
                    </View>
                    {cleanDone ? (
                        <View testID="apply-done" style={{ alignItems: "center", paddingVertical: 20 }}
                            accessibilityRole="text"
                            accessibilityLabel={doneTitle}>
                            <Text style={styles.doneTitle}
                                accessibilityRole="header"
                                accessibilityLabel={doneTitle}>
                                {doneTitle}
                            </Text>
                            <Text style={styles.privacyNote}
                                accessibilityRole="text"
                                accessibilityLabel={doneNote}>
                                {doneNote}
                            </Text>
                            <TouchableOpacity style={[styles.applyBtn, { alignSelf: "stretch" }]}
                                accessibilityRole="button"
                                accessibilityLabel={myAppsLabel}
                                onPress={() => {
                                    closeOf();
                                    navOf(navigation, "navigate",
                                        "MyApplications");
                                }}>
                                <Text style={styles.applyBtnText}
                                    accessibilityRole="text"
                                    accessibilityLabel={myAppsLabel}>
                                    {myAppsLabel}</Text>
                            </TouchableOpacity>
                        </View>
                    ) : (
                        <>
                            <Text style={styles.fieldLabel}
                                accessibilityRole="text"
                                accessibilityLabel={cvLabel}>
                                {cvLabel}
                            </Text>
                            {!!savedResumeLine && (
                                <Text style={styles.privacyNote}
                                    accessibilityRole="text"
                                    accessibilityLabel={savedResumeLine}>
                                    {savedResumeLine}
                                </Text>
                            )}
                            <TouchableOpacity style={styles.uploadBox} onPress={pickCv}
                                accessibilityRole="button"
                                accessibilityLabel={uploadLabel}
                                testID="apply-cv-input">
                                <Text style={styles.uploadText} numberOfLines={1}
                                    accessibilityRole="text"
                                    accessibilityLabel={uploadLabel}>
                                    {uploadLabel}
                                </Text>
                            </TouchableOpacity>
                            {questions.map((q, i) => (
                                <View key={i}>
                                    <Text style={styles.fieldLabel}
                                        accessibilityRole="text"
                                        accessibilityLabel={q}>{q}</Text>
                                    <TextInput value={cleanAnswers[i]}
                                        maxLength={1000}
                                        accessibilityRole="text"
                                        accessibilityLabel={q}
                                        onChangeText={(v) =>
                                            updateAnswer(i, v)}
                                        placeholderTextColor={safeGet(safeGet(theme, "colors"), "textMuted")}
                                        style={styles.input} />
                                </View>
                            ))}
                            <Text style={styles.fieldLabel}
                                accessibilityRole="text"
                                accessibilityLabel={coverLabel}>
                                {coverLabel}</Text>
                            <TextInput value={cleanCoverNote}
                                maxLength={5000} multiline
                                accessibilityRole="text"
                                accessibilityLabel={coverLabel}
                                onChangeText={boundedSetter(
                                    setCoverNote, 5000)}
                                placeholder={coverPlaceholder}
                                placeholderTextColor={safeGet(safeGet(theme, "colors"), "textMuted")}
                                style={[styles.input, { minHeight: 80, textAlignVertical: "top" }]} />
                            {!!cleanError && <Text style={styles.errorText}
                                accessibilityRole="alert"
                                accessibilityLabel={cleanError}>
                                {cleanError}</Text>}
                            <TouchableOpacity style={[styles.applyBtn, isBusy && { opacity: 0.6 }]}
                                accessibilityRole="button"
                                accessibilityLabel={submitLabel}
                                accessibilityState={{
                                    disabled: isBusy, busy: isBusy }}
                                disabled={isBusy} onPress={submit}
                                testID="apply-submit">
                                <Text style={styles.applyBtnText}
                                    accessibilityRole="text"
                                    accessibilityLabel={submitLabel}>
                                    {submitLabel}
                                </Text>
                            </TouchableOpacity>
                            <Text style={styles.noFeeNote}
                                accessibilityRole="text"
                                accessibilityLabel={noFeeText}>
                                {noFeeText}
                            </Text>
                        </>
                    )}
                </ScrollView>
            </View>
        </Modal>
    );
}

const makeStyles_styles = (palette) => StyleSheet.create({
    chipRow: { flexDirection: "row", flexWrap: "wrap", gap: 6, marginBottom: 10 },
    badge: { backgroundColor: palette.primaryTintBg, borderRadius: 999, paddingHorizontal: 10, paddingVertical: 4 },
    badgeText: { color: safeGet(safeGet(theme, "colors"), "primaryHover"), fontWeight: "700", fontSize: 12 },
    sectorChip: { backgroundColor: safeGet(safeGet(theme, "colors"), "surfaceElevated"), borderRadius: 999, paddingHorizontal: 10, paddingVertical: 4 },
    sectorText: { color: safeGet(safeGet(theme, "colors"), "text"), fontWeight: "700", fontSize: 12 },
    deadlineChip: { backgroundColor: palette.warningBg, borderRadius: 999, paddingHorizontal: 10, paddingVertical: 4 },
    deadlineClosed: { backgroundColor: palette.dangerBg },
    deadlineText: { color: palette.warning, fontWeight: "700", fontSize: 12 },
    salaryBox: { backgroundColor: safeGet(safeGet(theme, "colors"), "surfaceElevated"), borderRadius: 16, padding: 14, marginBottom: 12 },
    salaryNote: { color: safeGet(safeGet(theme, "colors"), "textMuted"), fontSize: 12, marginBottom: 2 },
    salaryIncludes: { color: safeGet(safeGet(theme, "colors"), "textMuted"), fontSize: 12, marginTop: 4 },
    factsGrid: { flexDirection: "row", flexWrap: "wrap", gap: 8, marginBottom: 12 },
    factCell: { flexGrow: 1, flexBasis: "30%", backgroundColor: safeGet(safeGet(theme, "colors"), "surfaceElevated"), borderRadius: 12, paddingHorizontal: 10, paddingVertical: 8 },
    factLabel: { color: safeGet(safeGet(theme, "colors"), "textMuted"), fontSize: 12 },
    factValue: { color: safeGet(safeGet(theme, "colors"), "text"), fontWeight: "700", fontSize: 14 },
    sectionTitle: { color: safeGet(safeGet(theme, "colors"), "text"), fontWeight: "900", fontSize: 16, marginTop: 14, marginBottom: 8 },
    subTitle: { color: safeGet(safeGet(theme, "colors"), "text"), fontWeight: "700", fontSize: 14, marginTop: 14, marginBottom: 6 },
    skillChip: { backgroundColor: palette.primaryTintBg, borderRadius: 999, paddingHorizontal: 10, paddingVertical: 4 },
    skillText: { color: safeGet(safeGet(theme, "colors"), "primaryHover"), fontWeight: "700", fontSize: 12 },
    benefitChip: { backgroundColor: palette.successBg, borderRadius: 999, paddingHorizontal: 10, paddingVertical: 4 },
    benefitText: { color: palette.success, fontWeight: "700", fontSize: 12 },
    portfolioLink: { color: safeGet(safeGet(theme, "colors"), "primaryHover"), fontWeight: "700", fontSize: 14, marginTop: 6 },
    privacyNote: { color: safeGet(safeGet(theme, "colors"), "textMuted"), fontSize: 12, marginTop: 6 },
    applyBtn: { backgroundColor: safeGet(safeGet(theme, "colors"), "primary"), borderRadius: 16, paddingVertical: 14, alignItems: "center", marginTop: 12 },
    applyBtnText: { color: palette.onMedia, fontWeight: "700", fontSize: 16 },
    noFeeNote: { color: safeGet(safeGet(theme, "colors"), "textMuted"), fontSize: 12, textAlign: "center", marginTop: 8 },
    employerCard: { flexDirection: "row", alignItems: "center", gap: 12, backgroundColor: safeGet(safeGet(theme, "colors"), "surfaceElevated"), borderRadius: 16, padding: 14 },
    employerAvatar: { width: 48, height: 48, borderRadius: 14 },
    employerAvatarFallback: { width: 48, height: 48, borderRadius: 14, backgroundColor: safeGet(safeGet(theme, "colors"), "primary"), alignItems: "center", justifyContent: "center" },
    employerAvatarText: { color: palette.onMedia, fontWeight: "900", fontSize: 18 },
    employerName: { color: safeGet(safeGet(theme, "colors"), "text"), fontWeight: "700", fontSize: 16 },
    employerMeta: { color: safeGet(safeGet(theme, "colors"), "textMuted"), fontSize: 12, marginTop: 2 },
    chevron: { color: safeGet(safeGet(theme, "colors"), "primary"), fontSize: 20 },
    otherJob: { flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: 10, backgroundColor: safeGet(safeGet(theme, "colors"), "surfaceElevated"), borderRadius: 12, paddingHorizontal: 12, paddingVertical: 10, marginBottom: 6 },
    otherJobTitle: { color: safeGet(safeGet(theme, "colors"), "text"), fontWeight: "700", fontSize: 14, flex: 1 },
    input: { backgroundColor: safeGet(safeGet(theme, "colors"), "surfaceElevated"), borderRadius: 12, paddingHorizontal: 12, paddingVertical: 11, color: safeGet(safeGet(theme, "colors"), "text"), fontSize: 16, marginBottom: 10 },
    secondaryBtn: { minHeight: 44, justifyContent: "center", backgroundColor: safeGet(safeGet(theme, "colors"), "surfaceElevated"), borderRadius: 12, paddingVertical: 11, alignItems: "center" },
    secondaryBtnText: { color: safeGet(safeGet(theme, "colors"), "text"), fontWeight: "700", fontSize: 14 },
    modalBg: { flex: 1, backgroundColor: palette.mediaOverlay, justifyContent: "flex-end" },
    sheet: { backgroundColor: safeGet(safeGet(theme, "colors"), "surface"), borderTopStartRadius: 24, borderTopEndRadius: 24, maxHeight: "92%" },
    sheetHeader: { flexDirection: "row", alignItems: "flex-start", marginBottom: 14 },
    sheetTitle: { color: safeGet(safeGet(theme, "colors"), "text"), fontWeight: "900", fontSize: 18 },
    closeText: { color: safeGet(safeGet(theme, "colors"), "textMuted"), fontSize: 26, paddingHorizontal: 6 },
    doneTitle: { color: safeGet(safeGet(theme, "colors"), "text"), fontWeight: "900", fontSize: 16, marginBottom: 6 },
    fieldLabel: { color: safeGet(safeGet(theme, "colors"), "text"), fontWeight: "700", fontSize: 12, marginBottom: 6, marginTop: 8 },
    uploadBox: { borderWidth: 1, borderStyle: "dashed", borderColor: safeGet(safeGet(theme, "colors"), "border"), backgroundColor: safeGet(safeGet(theme, "colors"), "surfaceElevated"), borderRadius: 12, paddingHorizontal: 12, paddingVertical: 14, marginBottom: 6 },
    uploadText: { color: safeGet(safeGet(theme, "colors"), "text"), fontSize: 14 },
    errorText: { color: palette.danger, fontSize: 12, marginVertical: 6 },
});
