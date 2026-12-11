// Seller operations bits (competitor-gap batch 3, slice C).
//
// Mobile mirror of web components/seller/SellerOpsBits.js +
// components/listings/QualityScore.js: quality summary + live
// pre-publish panel, rejection reason + appeal form, still-available
// reconfirm prompt, confirmed-available badge and the reporter
// timeline/SLA. Used by the seller dashboard, my-listings, my-reports,
// post/edit, listing cards and detail so they never diverge.
// Unknown codes render nothing invented (labelKey -> null).
import { useEffect, useRef, useState } from "react";
import {
    View, Text, TextInput, TouchableOpacity, StyleSheet, Alert,
    ActivityIndicator,
} from "react-native";
import { CheckCircle2, Clock, Gauge, TriangleAlert } from "lucide-react-native";
import api, { formatApiError } from "../api";
import { colors, radius } from "../theme";
import { useI18n } from "../I18nContext";
import {
    APPEAL_DENY_LABELS, APPEAL_STATUS_LABELS, QUALITY_COMPONENT_LABELS,
    QUALITY_GRADE_LABELS, QUALITY_TIP_LABELS, RECONFIRM_REASON_LABELS,
    REJECTION_REASON_LABELS, REPORT_STATUS_LABELS, confirmedAvailableAt,
    gradeForScore, isAppealable, isRejectedListing, labelKey,
    reportSlaState,
} from "../sellerOps";

export function useDateFmtMobile() {
    const { lang } = useI18n();
    const locale = { ar: "ar-SA", fr: "fr-FR", ur: "ur-PK", hi: "hi-IN", bn: "bn-BD" }[lang] || "en-US";
    return (value, withTime = false) => {
        if (!value) return "";
        const d = new Date(value);
        if (!Number.isFinite(d.getTime())) return "";
        try {
            return withTime ? d.toLocaleString(locale) : d.toLocaleDateString(locale);
        } catch (_) {
            return withTime ? d.toLocaleString() : d.toLocaleDateString();
        }
    };
}

const toneFor = (score) => (score >= 70
    ? { bg: "rgba(16,185,129,0.15)", fg: "#047857" }
    : score >= 50
        ? { bg: "rgba(245,158,11,0.15)", fg: "#B45309" }
        : { bg: "rgba(239,68,68,0.12)", fg: "#B91C1C" });

/** Compact quality chip + tip list for owner surfaces. */
export function QualitySummaryMobile({ score, grade, tips }) {
    const { t } = useI18n();
    if (typeof score !== "number" || !Number.isFinite(score)) return null;
    const gradeKey = labelKey(QUALITY_GRADE_LABELS, grade || gradeForScore(score));
    const tipKeys = (Array.isArray(tips) ? tips : [])
        .map((x) => labelKey(QUALITY_TIP_LABELS, x)).filter(Boolean);
    const tone = toneFor(score);
    return (
        <View testID="quality-summary">
            <View style={[s.chip, { backgroundColor: tone.bg, alignSelf: "flex-start" }]}>
                <Gauge size={12} color={tone.fg} />
                <Text style={[s.chipText, { color: tone.fg }]}>
                    {t("جودة الإعلان")}: {score}/100{gradeKey ? ` — ${t(gradeKey)}` : ""}
                </Text>
            </View>
            {tipKeys.map((k) => (
                <Text key={k} style={s.tipText}>• {t(k)}</Text>
            ))}
        </View>
    );
}

/** Buyer-facing freshness badge; renders only with a fresh stamp.
 *  Pass the whole listing (server confirmed_available_at wins, owner
 *  payloads fall back to the same 14-day rule) or an explicit `at`. */
export function ConfirmedAvailableBadgeMobile({ listing, at, compact = false }) {
    const { t } = useI18n();
    const fmt = useDateFmtMobile();
    const stamp = at || confirmedAvailableAt(listing);
    if (!stamp) return null;
    return (
        <View testID="confirmed-available-badge"
            style={[s.chip, { backgroundColor: "rgba(16,185,129,0.15)", alignSelf: "flex-start", marginTop: compact ? 3 : 6 }]}>
            <CheckCircle2 size={compact ? 10 : 12} color="#047857" />
            <Text style={[s.chipText, { color: "#047857", fontSize: compact ? 9 : 11 }]}>
                {t("أكّد البائع التوفر")}{compact ? "" : ` · ${fmt(stamp)}`}
            </Text>
        </View>
    );
}

/** Live pre-publish quality score (POST /listings/quality-score).
 *  Debounced, stale responses dropped, failure never blocks posting. */
export function QualityScorePanelMobile({ draft, countryCode }) {
    const { t } = useI18n();
    const [result, setResult] = useState(null);
    const [failed, setFailed] = useState(false);
    const seqRef = useRef(0);
    const draftKey = JSON.stringify(draft || {});

    useEffect(() => {
        const seq = ++seqRef.current;
        const tid = setTimeout(() => {
            let body;
            try { body = JSON.parse(draftKey); } catch (_) { return; }
            api.post("/listings/quality-score",
                { ...body, country_code: countryCode || undefined })
                .then(({ data }) => {
                    if (seqRef.current !== seq) return;
                    setResult(data || null); setFailed(false);
                })
                .catch(() => {
                    if (seqRef.current !== seq) return;
                    setFailed(true);
                });
        }, 600);
        return () => clearTimeout(tid);
    }, [draftKey, countryCode]);

    if (!result && !failed) return null;
    if (!result) {
        return (
            <Text testID="quality-score-unavailable" style={s.mutedNote}>
                {t("تعذر حساب جودة الإعلان الآن — يمكنك المتابعة والنشر كالمعتاد.")}
            </Text>
        );
    }
    const score = typeof result.score === "number" ? result.score : 0;
    const gradeKey = labelKey(QUALITY_GRADE_LABELS, result.grade);
    const tone = toneFor(score);
    const rows = (Array.isArray(result.breakdown) ? result.breakdown : [])
        .filter((c) => c && c.max_points > 0);
    const tipKeys = (Array.isArray(result.tips) ? result.tips : [])
        .map((x) => labelKey(QUALITY_TIP_LABELS, x)).filter(Boolean);
    return (
        <View testID="quality-score-panel" style={s.panel}>
            <View style={s.rowWrap}>
                <Gauge size={16} color={colors.primaryHover} />
                <Text style={s.panelTitle}>{t("جودة الإعلان")}</Text>
                <Text testID="quality-score-value" style={s.scoreValue}>{score}/100</Text>
                {!!gradeKey && <Text style={s.gradeText}>{t(gradeKey)}</Text>}
            </View>
            <View style={s.barTrack}>
                <View style={[s.barFill, {
                    width: `${Math.max(0, Math.min(100, score))}%`,
                    backgroundColor: tone.fg,
                }]} />
            </View>
            {rows.map((c) => {
                const k = labelKey(QUALITY_COMPONENT_LABELS, c.key);
                const tip = labelKey(QUALITY_TIP_LABELS, c.tip_key);
                return (
                    <View key={c.key} style={s.breakdownRow}>
                        <Text style={s.breakdownLabel}>
                            {k ? t(k) : c.key}
                            {tip ? <Text style={s.mutedInline}> — {t(tip)}</Text> : null}
                        </Text>
                        <Text style={s.breakdownPoints}>{c.points}/{c.max_points}</Text>
                    </View>
                );
            })}
            {tipKeys.length > 0 && (
                <Text style={s.mutedNote}>
                    {t("لتحسين إعلانك")}: {tipKeys.map((k) => t(k)).join(" · ")}
                </Text>
            )}
            <Text style={s.finePrint}>
                {t("درجة إرشادية من اكتمال ما كتبته فقط؛ ليست تحققًا ولا تضمن ترتيبًا.")}
            </Text>
        </View>
    );
}

/** Rejection reason + appeal state/form for one own listing. */
export function AppealBlockMobile({ listing, onDone }) {
    const { t } = useI18n();
    const fmt = useDateFmtMobile();
    const [open, setOpen] = useState(false);
    const [message, setMessage] = useState("");
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState("");
    const [sent, setSent] = useState(false);
    if (!isRejectedListing(listing)) return null;
    const reasonKey = labelKey(REJECTION_REASON_LABELS, listing.rejection_reason_code);
    const appealKey = labelKey(APPEAL_STATUS_LABELS,
        sent ? "pending" : listing.appeal_status);
    const denyKey = labelKey(APPEAL_DENY_LABELS, listing.appeal_decision_reason_code);
    const submit = async () => {
        if (message.trim().length < 10) {
            setError(t("اكتب شرحًا للاستئناف لا يقل عن 10 أحرف"));
            return;
        }
        setBusy(true); setError("");
        try {
            await api.post(`/listings/${listing.id}/appeal`, { message: message.trim() });
            setSent(true); setOpen(false);
            onDone?.();
        } catch (e) {
            setError(formatApiError(e) || t("تعذر إرسال الاستئناف"));
        } finally { setBusy(false); }
    };
    return (
        <View testID={`appeal-block-${listing.id}`} style={s.dangerPanel}>
            <View style={s.rowWrap}>
                <View style={[s.chip, { backgroundColor: "rgba(239,68,68,0.12)" }]}>
                    <TriangleAlert size={12} color="#B91C1C" />
                    <Text style={[s.chipText, { color: "#B91C1C" }]}>{t("مرفوض")}</Text>
                </View>
                {!!reasonKey && (
                    <Text style={s.strongText}>{t("سبب الرفض")}: {t(reasonKey)}</Text>
                )}
                {!!listing.rejected_at && <Text style={s.mutedInline}>{fmt(listing.rejected_at)}</Text>}
            </View>
            {!!listing.rejection_reason_note && (
                <Text style={s.bodyText}>{listing.rejection_reason_note}</Text>
            )}
            {!!appealKey && (
                <Text testID={`appeal-status-${listing.id}`} style={s.appealStatus}>
                    {t(appealKey)}{denyKey ? ` — ${t(denyKey)}` : ""}
                </Text>
            )}
            {!!listing.appeal_decision_note && (
                <Text style={s.mutedNote}>{listing.appeal_decision_note}</Text>
            )}
            {isAppealable(listing) && !sent && !open && (
                <TouchableOpacity testID={`appeal-open-${listing.id}`}
                    onPress={() => setOpen(true)} style={s.primaryBtn}>
                    <Text style={s.primaryBtnText}>{t("استئناف قرار الرفض")}</Text>
                </TouchableOpacity>
            )}
            {open && (
                <View style={{ gap: 8 }}>
                    <Text style={s.strongText}>{t("اشرح لماذا يجب إعادة مراجعة إعلانك")}</Text>
                    <TextInput testID={`appeal-message-${listing.id}`}
                        value={message} onChangeText={setMessage}
                        multiline maxLength={1000} style={s.textArea} />
                    <View style={s.rowWrap}>
                        <TouchableOpacity testID={`appeal-submit-${listing.id}`}
                            disabled={busy || message.trim().length < 10}
                            onPress={submit}
                            style={[s.primaryBtn, (busy || message.trim().length < 10) && s.btnDisabled]}>
                            {busy
                                ? <ActivityIndicator size="small" color="#fff" />
                                : <Text style={s.primaryBtnText}>{t("إرسال الاستئناف")}</Text>}
                        </TouchableOpacity>
                        <TouchableOpacity onPress={() => setOpen(false)} style={s.ghostBtn}>
                            <Text style={s.ghostBtnText}>{t("إلغاء")}</Text>
                        </TouchableOpacity>
                        <Text style={s.mutedInline}>{message.trim().length}/1000</Text>
                    </View>
                    <Text style={s.mutedNote}>
                        {t("الاستئناف مرة واحدة لكل رفض، ويبقى الإعلان مخفيًا حتى إعادة المراجعة.")}
                    </Text>
                </View>
            )}
            {!!error && <Text style={s.errorText}>{error}</Text>}
        </View>
    );
}

/** Still-available prompt for one due listing (dashboard/my-listings). */
export function ReconfirmPromptMobile({ item, onDone }) {
    const { t } = useI18n();
    const fmt = useDateFmtMobile();
    const [busy, setBusy] = useState("");
    const [error, setError] = useState("");
    const [done, setDone] = useState("");
    if (!item?.id) return null;
    const reasonKey = labelKey(RECONFIRM_REASON_LABELS, item.reason);
    const act = async (action) => {
        setBusy(action); setError("");
        try {
            await api.post(`/listings/${item.id}/reconfirm`, { action });
            setDone(action);
            onDone?.(item.id, action);
        } catch (e) {
            setError(formatApiError(e) || t("تعذر تنفيذ الإجراء"));
        } finally { setBusy(""); }
    };
    const confirmSold = () => Alert.alert(
        t("تعليم هذا الإعلان كمباع؟ سيختفي من نتائج البحث."), "",
        [
            { text: t("إلغاء"), style: "cancel" },
            { text: t("تم البيع"), style: "destructive", onPress: () => act("sold") },
        ]);
    if (done) {
        return (
            <Text testID={`reconfirm-done-${item.id}`} style={s.doneText}>
                {done === "sold" ? t("تم تعليمه كمباع") : t("تم تأكيد التوفر — شكرًا لك")}
            </Text>
        );
    }
    return (
        <View testID={`reconfirm-prompt-${item.id}`} style={s.warnPanel}>
            <View style={s.rowWrap}>
                <Clock size={14} color="#B45309" />
                <Text style={s.strongText}>
                    {t("هل ما زال هذا الإعلان متاحًا؟")}
                    {reasonKey ? <Text style={s.mutedInline}> ({t(reasonKey)})</Text> : null}
                </Text>
            </View>
            <Text style={s.mutedNote}>
                {item.last_confirmed_at ? `${t("آخر تأكيد")}: ${fmt(item.last_confirmed_at)}` : ""}
                {item.expires_at ? ` · ${t("ينتهي في")} ${fmt(item.expires_at)}` : ""}
                {item.grace_ends_at
                    ? ` · ${t("أجب قبل")} ${fmt(item.grace_ends_at)} ${t("وإلا انتهى الإعلان تلقائيًا")}`
                    : ""}
            </Text>
            <View style={s.rowWrap}>
                <TouchableOpacity testID={`reconfirm-available-${item.id}`}
                    disabled={!!busy} onPress={() => act("still_available")}
                    style={[s.successBtn, !!busy && s.btnDisabled]}>
                    {busy === "still_available"
                        ? <ActivityIndicator size="small" color="#fff" />
                        : <Text style={s.primaryBtnText}>{t("ما زال متاحًا")}</Text>}
                </TouchableOpacity>
                <TouchableOpacity testID={`reconfirm-sold-${item.id}`}
                    disabled={!!busy} onPress={confirmSold}
                    style={[s.ghostBtn, !!busy && s.btnDisabled]}>
                    <Text style={s.ghostBtnText}>{t("تم البيع")}</Text>
                </TouchableOpacity>
            </View>
            {!!error && <Text style={s.errorText}>{error}</Text>}
        </View>
    );
}

/** Reporter-facing status timeline + SLA line. */
export function ReportTimelineMobile({ report }) {
    const { t } = useI18n();
    const fmt = useDateFmtMobile();
    const sla = reportSlaState(report);
    const entries = Array.isArray(report?.timeline) ? report.timeline : [];
    return (
        <View testID={`report-timeline-${report?.id}`} style={{ gap: 6 }}>
            {entries.map((e, i) => {
                const k = labelKey(REPORT_STATUS_LABELS, e.status);
                return (
                    <View key={`${e.status}-${i}`} style={s.timelineRow}>
                        <View style={[s.timelineDot, {
                            backgroundColor: i === entries.length - 1
                                ? colors.primaryHover : colors.border,
                        }]} />
                        <Text style={s.strongText}>{k ? t(k) : e.status}</Text>
                        <Text style={s.mutedInline}>{fmt(e.at, true)}</Text>
                    </View>
                );
            })}
            {sla && (sla.targetHours != null || sla.dueAt) && (
                <View style={s.rowWrap}>
                    <Clock size={12} color={colors.textMuted} />
                    <Text style={s.mutedNote}>
                        {sla.targetHours != null
                            ? `${t("الهدف الزمني للمراجعة")}: ${sla.targetHours} ${t("ساعة")}` : ""}
                        {sla.dueAt ? ` · ${t("الموعد المستهدف")}: ${fmt(sla.dueAt, true)}` : ""}
                    </Text>
                    {sla.overdue && (
                        <View testID={`report-overdue-${report.id}`}
                            style={[s.chip, { backgroundColor: "rgba(239,68,68,0.12)" }]}>
                            <Text style={[s.chipText, { color: "#B91C1C" }]}>
                                {t("تجاوز الموعد المستهدف")}
                            </Text>
                        </View>
                    )}
                </View>
            )}
        </View>
    );
}

const s = StyleSheet.create({
    chip: {
        flexDirection: "row", alignItems: "center", gap: 4,
        borderRadius: 999, paddingHorizontal: 8, paddingVertical: 3,
    },
    chipText: { fontSize: 11, fontWeight: "800" },
    tipText: { fontSize: 11, color: colors.textMuted, marginTop: 4 },
    panel: {
        marginTop: 12, borderWidth: 1, borderColor: colors.border,
        backgroundColor: colors.surface, borderRadius: radius.lg || 16,
        padding: 12, gap: 8,
    },
    dangerPanel: {
        borderWidth: 1, borderColor: "rgba(239,68,68,0.4)",
        backgroundColor: "rgba(239,68,68,0.05)", borderRadius: 16,
        padding: 12, gap: 8,
    },
    warnPanel: {
        borderWidth: 1, borderColor: "rgba(245,158,11,0.5)",
        backgroundColor: "rgba(245,158,11,0.05)", borderRadius: 16,
        padding: 12, gap: 8,
    },
    rowWrap: { flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 8 },
    panelTitle: { fontSize: 14, fontWeight: "800", color: colors.text },
    scoreValue: { fontSize: 18, fontWeight: "900", color: colors.text },
    gradeText: { fontSize: 12, fontWeight: "800", color: colors.primaryHover },
    barTrack: {
        height: 8, borderRadius: 999, backgroundColor: colors.surfaceElevated,
        overflow: "hidden", flexDirection: "row",
    },
    barFill: { height: "100%", borderRadius: 999 },
    breakdownRow: {
        flexDirection: "row", justifyContent: "space-between",
        alignItems: "baseline", gap: 8,
    },
    breakdownLabel: { flex: 1, fontSize: 11, color: colors.text },
    breakdownPoints: { fontSize: 11, color: colors.textMuted },
    mutedNote: { fontSize: 11, color: colors.textMuted, lineHeight: 16 },
    mutedInline: { fontSize: 11, color: colors.textMuted },
    finePrint: { fontSize: 10, color: colors.textMuted, lineHeight: 14 },
    strongText: { fontSize: 12, fontWeight: "800", color: colors.text },
    bodyText: { fontSize: 12, color: colors.text, lineHeight: 17 },
    appealStatus: { fontSize: 12, fontWeight: "800", color: colors.primaryHover },
    errorText: { fontSize: 12, color: "#B91C1C" },
    doneText: { fontSize: 12, fontWeight: "800", color: "#047857" },
    primaryBtn: {
        backgroundColor: colors.primaryHover, borderRadius: 12,
        paddingHorizontal: 12, paddingVertical: 8, alignSelf: "flex-start",
    },
    successBtn: {
        backgroundColor: "#059669", borderRadius: 12,
        paddingHorizontal: 12, paddingVertical: 8,
    },
    primaryBtnText: { color: "#fff", fontSize: 12, fontWeight: "800" },
    ghostBtn: {
        borderWidth: 1, borderColor: colors.border, backgroundColor: colors.surface,
        borderRadius: 12, paddingHorizontal: 12, paddingVertical: 8,
    },
    ghostBtnText: { color: colors.text, fontSize: 12, fontWeight: "800" },
    btnDisabled: { opacity: 0.5 },
    textArea: {
        borderWidth: 1, borderColor: colors.border, backgroundColor: colors.surface,
        borderRadius: 12, paddingHorizontal: 12, paddingVertical: 8,
        fontSize: 14, color: colors.text, minHeight: 76, textAlignVertical: "top",
    },
    timelineRow: { flexDirection: "row", alignItems: "center", gap: 8 },
    timelineDot: { width: 8, height: 8, borderRadius: 999 },
});
