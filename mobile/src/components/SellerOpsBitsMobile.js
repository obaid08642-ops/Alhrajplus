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
import { showFeedback } from "../feedbackStore";
import {
    View, Text, TextInput, TouchableOpacity, StyleSheet, ActivityIndicator,
} from "react-native";
import { CheckCircle2, Clock, Gauge, TriangleAlert } from "lucide-react-native";
import api, { formatApiError } from "../api";
import { colors, radius } from "../theme";
import { useI18n } from "../I18nContext";
import {
    APPEAL_DENY_LABELS, APPEAL_STATUS_LABELS, DUPLICATE_REASON_LABELS,
    QUALITY_COMPONENT_LABELS,
    QUALITY_GRADE_LABELS, QUALITY_TIP_LABELS, RECONFIRM_REASON_LABELS,
    REJECTION_REASON_LABELS, REPORT_STATUS_LABELS, confirmedAvailableAt,
    gradeForScore, isAppealable, isRejectedListing, labelKey,
    reportSlaState,
} from "../sellerOps";
import { useThemeMode } from "../ThemeContext";
// --- watch-0442 hardening helpers (correct-data behaviour preserved) ---
const recOf = (v) => (v && typeof v === "object" && !Array.isArray(v) ? v : {});
const arrOf = (v) => (Array.isArray(v) ? v : []);
const textOf = (v, cap = 200) => (typeof v === "string" || typeof v === "number"
  ? String(v).replace(/[\u0000-\u001F\u007F]/g, " ").slice(0, cap) : "");
const finiteOf = (v, fb = 0) => { const n = Number(v); return Number.isFinite(n) ? n : fb; };
const clampOf = (v, lo, hi) => Math.min(hi, Math.max(lo, finiteOf(v, lo)));
const countOf = (v) => Math.round(clampOf(v, 0, 1000000000));
const pctOf = (v) => Math.round(clampOf(v, 0, 100));
const moneyOf = (v) => { const n = Number(String(v ?? "").replace(/[^0-9.]/g, ""));
  return Number.isFinite(n) && n >= 0 ? Math.min(n, 1000000000000) : null; };
const idOf = (v) => { const s = textOf(v, 128).trim(); return s && !/[\s/\\?#]/.test(s) ? s : ""; };
const encId = (v) => encodeURIComponent(idOf(v));
const langOf = (v) => (["ar","en","fr","tr","hi","ur","bn","auto"].includes(v) ? v : "ar");
const dateTextOf = (v) => { // invalid date: no display
  if (!v) return ""; const d = new Date(v);
  return Number.isNaN(d.getTime()) ? "" : d.toLocaleDateString();
};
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
const stringsOf = (v, cap = 128) => { // deduped capped string list
  const seen = new Set(); const out = [];
  for (const x of arrOf(v)) { const s = textOf(x, cap).trim();
    if (s && !seen.has(s)) { seen.add(s); out.push(s); } if (out.length >= 100) break; }
  return out;
};
const tOf = (fn) => (typeof fn === "function"
  ? (s) => { try { const r = fn(s); return typeof r === "string" ? r : textOf(s, 500); } catch { return textOf(s, 500); } }
  : (s) => textOf(s, 500));
const fnOf = (fn) => (typeof fn === "function" ? fn : () => {});
const labelOf = (map, key, fallback = "") => // whitelist: unknown never rendered raw
  (Object.prototype.hasOwnProperty.call(recOf(map), key) ? textOf(map[key], 200) : fallback);
const paletteOf = (p) => ({ bg: colors.surface, surface: colors.surface, text: colors.brandBlack,
  textMuted: colors.textMuted, border: colors.border, ...recOf(p) });
// double-tap / in-flight action guard, keyed per action
const inflightKeys = new Set();
const onceAsync = async (key, fn) => {
  if (!key || inflightKeys.has(key)) return undefined;
  inflightKeys.add(key);
  try { return await fn(); } finally { inflightKeys.delete(key); }
};
let lastNavAt = 0; let lastNavKey = "";
const goNav = (navigation, route, params) => { // route whitelist + double-tap nav guard
  if (!NAV_ROUTES.includes(route)) return;
  const now = Date.now(); const k = route + JSON.stringify(recOf(params));
  if (k === lastNavKey && now - lastNavAt < 600) return;
  lastNavKey = k; lastNavAt = now;
  try { navigation?.navigate?.(route, params); } catch {}
};

const NAV_ROUTES = [];

const safeColors = { bg: colors.surface, background: colors.surface, surface: colors.surface,
  surfaceCard: colors.surface, surfaceElevated: colors.surfaceSunken, border: colors.border,
  text: colors.brandBlack, textMuted: colors.textMuted, primary: colors.success, primaryHover: colors.success,
  primaryFg: colors.surface, accent: colors.warning, secondary: colors.brandBlack, danger: colors.danger,
  success: colors.success, ...recOf(colors) };

const safeRadius = { lg: 16, ...recOf(radius) };


export function useDateFmtMobile() {
    const lang = langOf(recOf(useI18n()).lang);
    const locale = labelOf({ ar: "ar-SA", fr: "fr-FR", ur: "ur-PK", hi: "hi-IN", bn: "bn-BD" }, lang, "en-US"); // language whitelist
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
    ? { bg: colors.successBg, fg: colors.success }
    : score >= 50
        ? { bg: colors.warningBg, fg: colors.warning }
        : { bg: colors.dangerBg, fg: colors.danger });

/** Compact quality chip + tip list for owner surfaces. */
export function QualitySummaryMobile(props) { const { palette } = useThemeMode(); const s = makeStyles_s(palette);  const safeProps = recOf(props); const score = safeProps.score; const grade = textOf(safeProps.grade, 40); const tips = arrOf(safeProps.tips);
    const t = tOf(recOf(useI18n()).t);
    if (typeof score !== "number" || !Number.isFinite(score)) return null;
    const gradeKey = labelKey(QUALITY_GRADE_LABELS, grade || gradeForScore(score));
    const tipKeys = stringsOf(tips.map((x) => labelKey(QUALITY_TIP_LABELS, x)).filter(Boolean), 200);
    const tone = toneFor(pctOf(score));
    return (
        <View testID="quality-summary" accessibilityRole="summary" accessibilityLabel={`${t("جودة الإعلان")}: ${pctOf(score)}/100`}>
            <View style={[s.chip, { backgroundColor: tone.bg, alignSelf: "flex-start" }]}>
                <Gauge size={16} color={tone.fg} />
                <Text style={[s.chipText, { color: tone.fg }]}>
                    {t("جودة الإعلان")}: {pctOf(score)}/100{gradeKey ? ` — ${t(gradeKey)}` : ""}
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
export function ConfirmedAvailableBadgeMobile(props) { const { palette } = useThemeMode(); const s = makeStyles_s(palette);  const safeProps = recOf(props); const listing = recOf(safeProps.listing); const at = safeProps.at; const compact = !!safeProps.compact;
    const t = tOf(recOf(useI18n()).t);
    const fmt = useDateFmtMobile();
    const stamp = at || (() => { try { return confirmedAvailableAt(listing); } catch { return null; } })();
    if (!stamp || !dateTextOf(stamp)) return null; // invalid date: no display
    return (
        <View testID="confirmed-available-badge"
            style={[s.chip, { backgroundColor: palette.successBg, alignSelf: "flex-start", marginTop: compact ? 3 : 6 }]}>
            <CheckCircle2 size={compact ? 10 : 12} color={palette.success} />
            <Text style={[s.chipText, { color: palette.success, fontSize: compact ? 11 : 12 }]}>
                {t("أكّد البائع التوفر")}{compact ? "" : ` · ${fmt(stamp)}`}
            </Text>
        </View>
    );
}

/** Live pre-publish quality score (POST /listings/quality-score).
 *  Debounced, stale responses dropped, failure never blocks posting. */
export function QualityScorePanelMobile(props) { const { palette } = useThemeMode(); const s = makeStyles_s(palette);  const safeProps = recOf(props); const draft = recOf(safeProps.draft); const countryCode = idOf(safeProps.countryCode);
    const t = tOf(recOf(useI18n()).t);
    const [result, setResult] = useState(null);
    const [failed, setFailed] = useState(false);
    const seqRef = useRef(0);
    const draftKey = (() => { try { return textOf(JSON.stringify(draft), 20000); } catch { return "{}"; } })();

    useEffect(() => {
        const seq = ++seqRef.current;
        const tid = setTimeout(() => {
            let body;
            try { body = JSON.parse(draftKey); } catch (_) { return; }
            api.post("/listings/quality-score",
                { ...recOf(body), country_code: countryCode || undefined })
                .then((res) => { const data = recOf(recOf(res).data);
                    if (seqRef.current !== seq) return;
                    setResult(data); setFailed(false);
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
    const score = pctOf(recOf(result).score);
    const gradeKey = labelKey(QUALITY_GRADE_LABELS, textOf(recOf(result).grade, 40));
    const tone = toneFor(score);
    const rows = rowsOf(recOf(result).breakdown, "key").filter((c) => finiteOf(c.max_points) > 0);
    const tipKeys = stringsOf(arrOf(recOf(result).tips).map((x) => labelKey(QUALITY_TIP_LABELS, x)).filter(Boolean), 200);
    return (
        <View testID="quality-score-panel" style={s.panel} accessibilityLiveRegion="polite">
            <View style={s.rowWrap}>
                <Gauge size={18} color={palette.primaryHover} />
                <Text style={s.panelTitle}>{t("جودة الإعلان")}</Text>
                <Text testID="quality-score-value" style={s.scoreValue}>{score}/100</Text>
                {!!gradeKey && <Text style={s.gradeText}>{t(gradeKey)}</Text>}
            </View>
            <View style={s.barTrack}>
                <View style={[s.barFill, {
                    width: `${pctOf(score)}%`,
                    backgroundColor: tone.fg,
                }]} />
            </View>
            {rows.map((c) => {
                const k = labelKey(QUALITY_COMPONENT_LABELS, c.key);
                const tip = labelKey(QUALITY_TIP_LABELS, c.tip_key);
                return (
                    <View key={idOf(c.key)} style={s.breakdownRow}>
                        <Text style={s.breakdownLabel}>
                            {k ? t(k) : t("جودة الإعلان")}
                            {tip ? <Text style={s.mutedInline}> — {t(tip)}</Text> : null}
                        </Text>
                        <Text style={s.breakdownPoints}>{countOf(c.points)}/{countOf(c.max_points)}</Text>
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

/** Pre-publish duplicate warning (POST /listings/duplicate-check):
 *  own live listings only, advisory, failure renders nothing. */
export function DuplicateWarningPanelMobile(props) { const { palette } = useThemeMode(); const s = makeStyles_s(palette);  const safeProps = recOf(props); const draft = recOf(safeProps.draft); const countryCode = idOf(safeProps.countryCode);
    const t = tOf(recOf(useI18n()).t);
    const [matches, setMatches] = useState([]);
    const seqRef = useRef(0);
    const draftKey = (() => { try { return textOf(JSON.stringify(draft), 20000); } catch { return "{}"; } })();
    useEffect(() => {
        const seq = ++seqRef.current;
        let body;
        try { body = JSON.parse(draftKey); } catch (_) { return undefined; }
        if (!body.title || String(body.title).trim().length < 8) { setMatches([]); return undefined; }
        const tid = setTimeout(() => {
            api.post("/listings/duplicate-check",
                { ...recOf(body), country_code: countryCode || undefined })
                .then((res) => { if (seqRef.current !== seq) return;
                    const data = recOf(recOf(res).data);
                    setMatches(arrOf(data.matches)); })
                .catch(() => { if (seqRef.current === seq) setMatches([]); });
        }, 700);
        return () => clearTimeout(tid);
    }, [draftKey, countryCode]);
    const rows = rowsOf(matches).slice(0, 5);
    if (!rows.length) return null;
    return (
        <View testID="duplicate-warning-panel" style={s.panel} accessibilityLiveRegion="polite">
            <View style={s.rowWrap}>
                <TriangleAlert size={18} color={palette.warning || palette.primaryHover} />
                <Text style={s.panelTitle}>{t("يبدو أن لديك إعلانًا مشابهًا منشورًا بالفعل")}</Text>
            </View>
            {rows.map((m) => {
                const reasons = stringsOf(arrOf(m.reasons)
                    .map((r) => labelKey(DUPLICATE_REASON_LABELS, r)).filter(Boolean), 200);
                return (
                    <Text key={idOf(m.id)} style={s.mutedNote}>
                        {textOf(m.title, 200) || idOf(m.id)}
                        {Number.isFinite(m.similarity) ? ` · ${t("تشابه")} ${pctOf(m.similarity)}%` : ""}
                        {reasons.length ? ` · ${reasons.map((k) => t(k)).join(" · ")}` : ""}
                    </Text>
                );
            })}
            <Text style={s.mutedNote}>
                {t("قد يُرفض الإعلان المكرر — عدّل إعلانك الحالي بدل نشر نسخة ثانية، أو تابع النشر إن كان منتجًا مختلفًا.")}
            </Text>
        </View>
    );
}

/** Rejection reason + appeal state/form for one own listing. */
export function AppealBlockMobile(props) { const { palette } = useThemeMode(); const s = makeStyles_s(palette);  const safeProps = recOf(props); const listing = recOf(safeProps.listing); const onDone = fnOf(safeProps.onDone);
    const t = tOf(recOf(useI18n()).t);
    const fmt = useDateFmtMobile();
    const [open, setOpen] = useState(false);
    const [message, setMessage] = useState("");
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState("");
    const [sent, setSent] = useState(false);
    if (!idOf(listing.id) || !(() => { try { return isRejectedListing(listing); } catch { return false; } })()) return null; // missing-id: no action
    const reasonKey = labelKey(REJECTION_REASON_LABELS, listing.rejection_reason_code);
    const appealKey = labelKey(APPEAL_STATUS_LABELS,
        sent ? "pending" : listing.appeal_status);
    const denyKey = labelKey(APPEAL_DENY_LABELS, listing.appeal_decision_reason_code);
    const submit = async () => { if (busy) return; // double-tap act guard
        if (message.trim().length < 10) {
            setError(t("اكتب شرحًا للاستئناف لا يقل عن 10 أحرف"));
            return;
        }
        setBusy(true); setError("");
        try {
            await api.post(`/listings/${encId(listing.id)}/appeal`, { message: textOf(message, 1000).trim() });
            setSent(true); setOpen(false);
            onDone?.();
        } catch (e) {
            setError(textOf((() => { try { return formatApiError(e); } catch { return ""; } })(), 300) || t("تعذر إرسال الاستئناف"));
        } finally { setBusy(false); }
    };
    return (
        <View testID={`appeal-block-${idOf(listing.id)}`} style={s.dangerPanel}>
            <View style={s.rowWrap}>
                <View style={[s.chip, { backgroundColor: palette.dangerBg }]}>
                    <TriangleAlert size={16} color={palette.danger} />
                    <Text style={[s.chipText, { color: palette.danger }]}>{t("مرفوض")}</Text>
                </View>
                {!!reasonKey && (
                    <Text style={s.strongText}>{t("سبب الرفض")}: {t(reasonKey)}</Text>
                )}
                {!!listing.rejected_at && <Text style={s.mutedInline}>{fmt(listing.rejected_at)}</Text>}
            </View>
            {!!listing.rejection_reason_note && (
                <Text style={s.bodyText}>{textOf(listing.rejection_reason_note, 1000)}</Text>
            )}
            {!!appealKey && (
                <Text testID={`appeal-status-${idOf(listing.id)}`} style={s.appealStatus}>
                    {t(appealKey)}{denyKey ? ` — ${t(denyKey)}` : ""}
                </Text>
            )}
            {!!listing.appeal_decision_note && (
                <Text style={s.mutedNote}>{textOf(listing.appeal_decision_note, 1000)}</Text>
            )}
            {isAppealable(listing) && !sent && !open && (
                <TouchableOpacity testID={`appeal-open-${idOf(listing.id)}`}
                    onPress={() => setOpen(true)} style={s.primaryBtn}>
                    <Text style={s.primaryBtnText}>{t("استئناف قرار الرفض")}</Text>
                </TouchableOpacity>
            )}
            {open && (
                <View style={{ gap: 8 }}>
                    <Text style={s.strongText}>{t("اشرح لماذا يجب إعادة مراجعة إعلانك")}</Text>
                    <TextInput testID={`appeal-message-${idOf(listing.id)}`}
                        value={message} onChangeText={(v) => setMessage(textOf(v, 1000))} accessibilityLabel={t("اشرح لماذا يجب إعادة مراجعة إعلانك")}
                        multiline maxLength={1000} style={s.textArea} />
                    <View style={s.rowWrap}>
                        <TouchableOpacity testID={`appeal-submit-${idOf(listing.id)}`}
                            disabled={busy || message.trim().length < 10}
                            onPress={submit}
                            style={[s.primaryBtn, (busy || message.trim().length < 10) && s.btnDisabled]}>
                            {busy
                                ? <ActivityIndicator size="small" color={palette.onPrimary} />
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
            {!!error && <Text accessibilityLiveRegion="polite" style={s.errorText}>{textOf(error, 300)}</Text>}
        </View>
    );
}

/** Still-available prompt for one due listing (dashboard/my-listings). */
export function ReconfirmPromptMobile(props) { const { palette } = useThemeMode(); const s = makeStyles_s(palette);  const safeProps = recOf(props); const item = recOf(safeProps.item); const onDone = fnOf(safeProps.onDone);
    const t = tOf(recOf(useI18n()).t);
    const fmt = useDateFmtMobile();
    const [busy, setBusy] = useState("");
    const [error, setError] = useState("");
    const [done, setDone] = useState("");
    if (!idOf(item.id)) return null; // missing-id: no action
    const reasonKey = labelKey(RECONFIRM_REASON_LABELS, item.reason);
    const act = async (action) => { if (busy || !["still_available","sold"].includes(action)) return; // action whitelist + double-tap act guard
        setBusy(action); setError("");
        try {
            await api.post(`/listings/${encId(item.id)}/reconfirm`, { action });
            setDone(action);
            onDone(idOf(item.id), action);
        } catch (e) {
            setError(textOf((() => { try { return formatApiError(e); } catch { return ""; } })(), 300) || t("تعذر تنفيذ الإجراء"));
        } finally { setBusy(""); }
    };
    const confirmSold = () => showFeedback(
        t("تعليم هذا الإعلان كمباع؟ سيختفي من نتائج البحث."), "",
        [
            { text: t("إلغاء"), style: "cancel" },
            { text: t("تم البيع"), style: "destructive", onPress: () => act("sold") },
        ]);
    if (done) {
        return (
            <Text testID={`reconfirm-done-${idOf(item.id)}`} style={s.doneText}>
                {done === "sold" ? t("تم تعليمه كمباع") : t("تم تأكيد التوفر — شكرًا لك")}
            </Text>
        );
    }
    return (
        <View testID={`reconfirm-prompt-${idOf(item.id)}`} style={s.warnPanel}>
            <View style={s.rowWrap}>
                <Clock size={16} color={palette.warning} />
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
                <TouchableOpacity testID={`reconfirm-available-${idOf(item.id)}`}
                    disabled={!!busy} onPress={() => act("still_available")}
                    style={[s.successBtn, !!busy && s.btnDisabled]}>
                    {busy === "still_available"
                        ? <ActivityIndicator size="small" color={palette.onSuccess} />
                        : <Text style={[s.primaryBtnText, { color: palette.onSuccess }]}>{t("ما زال متاحًا")}</Text>}
                </TouchableOpacity>
                <TouchableOpacity testID={`reconfirm-sold-${idOf(item.id)}`}
                    disabled={!!busy} onPress={confirmSold}
                    style={[s.ghostBtn, !!busy && s.btnDisabled]}>
                    <Text style={s.ghostBtnText}>{t("تم البيع")}</Text>
                </TouchableOpacity>
            </View>
            {!!error && <Text accessibilityLiveRegion="polite" style={s.errorText}>{textOf(error, 300)}</Text>}
        </View>
    );
}

/** Reporter-facing status timeline + SLA line. */
export function ReportTimelineMobile(props) { const { palette } = useThemeMode(); const s = makeStyles_s(palette);  const report = recOf(recOf(props).report);
    const t = tOf(recOf(useI18n()).t);
    const fmt = useDateFmtMobile();
    const sla = recOf((() => { try { return reportSlaState(report); } catch { return {}; } })());
    const entries = rowsOf(report.timeline, "status");
    return (
        <View testID={`report-timeline-${idOf(report.id)}`} style={{ gap: 6 }}>
            {entries.map((e, i) => {
                const k = labelKey(REPORT_STATUS_LABELS, textOf(e.status, 40));
                return (
                    <View key={`${idOf(e.status)}-${i}`} style={s.timelineRow}>
                        <View style={[s.timelineDot, {
                            backgroundColor: i === entries.length - 1
                                ? palette.primaryHover : palette.border,
                        }]} />
                        <Text style={s.strongText}>{k ? t(k) : t("حالة البلاغ")}</Text>
                        <Text style={s.mutedInline}>{fmt(e.at, true)}</Text>
                    </View>
                );
            })}
            {sla && (sla.targetHours != null || sla.dueAt) && (
                <View style={s.rowWrap}>
                    <Clock size={16} color={palette.textMuted} />
                    <Text style={s.mutedNote}>
                        {sla.targetHours != null
                            ? `${t("الهدف الزمني للمراجعة")}: ${countOf(sla.targetHours)} ${t("ساعة")}` : ""}
                        {sla.dueAt ? ` · ${t("الموعد المستهدف")}: ${fmt(sla.dueAt, true)}` : ""}
                    </Text>
                    {sla.overdue && (
                        <View testID={`report-overdue-${idOf(report.id)}`}
                            style={[s.chip, { backgroundColor: palette.dangerBg }]}>
                            <Text style={[s.chipText, { color: palette.danger }]}>
                                {t("تجاوز الموعد المستهدف")}
                            </Text>
                        </View>
                    )}
                </View>
            )}
        </View>
    );
}

const makeStyles_s = (palette) => StyleSheet.create({
    chip: {
        flexDirection: "row", alignItems: "center", gap: 4,
        borderRadius: 999, paddingHorizontal: 8, paddingVertical: 3,
    },
    chipText: { fontSize: 12, fontWeight: "700" },
    tipText: { fontSize: 12, color: palette.textMuted, marginTop: 4 },
    panel: {
        marginTop: 12, borderWidth: 1, borderColor: palette.border,
        backgroundColor: palette.surface, borderRadius: safeRadius.lg || 16,
        padding: 12, gap: 8,
    },
    dangerPanel: {
        borderWidth: 1, borderColor: palette.dangerBg,
        backgroundColor: palette.dangerBg, borderRadius: 16,
        padding: 12, gap: 8,
    },
    warnPanel: {
        borderWidth: 1, borderColor: palette.warningBg,
        backgroundColor: palette.warningBg, borderRadius: 16,
        padding: 12, gap: 8,
    },
    rowWrap: { flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 8 },
    panelTitle: { fontSize: 14, fontWeight: "700", color: palette.text },
    scoreValue: { fontSize: 18, fontWeight: "900", color: palette.text },
    gradeText: { fontSize: 12, fontWeight: "700", color: palette.primaryText },
    barTrack: {
        height: 8, borderRadius: 999, backgroundColor: palette.surfaceElevated,
        overflow: "hidden", flexDirection: "row",
    },
    barFill: { height: "100%", borderRadius: 999 },
    breakdownRow: {
        flexDirection: "row", justifyContent: "space-between",
        alignItems: "baseline", gap: 8,
    },
    breakdownLabel: { flex: 1, fontSize: 12, color: palette.text },
    breakdownPoints: { fontSize: 12, color: palette.textMuted },
    mutedNote: { fontSize: 12, color: palette.textMuted, lineHeight: 16 },
    mutedInline: { fontSize: 12, color: palette.textMuted },
    finePrint: { fontSize: 12, color: palette.textMuted, lineHeight: 14 },
    strongText: { fontSize: 12, fontWeight: "700", color: palette.text },
    bodyText: { fontSize: 12, color: palette.text, lineHeight: 17 },
    appealStatus: { fontSize: 12, fontWeight: "700", color: palette.primaryText },
    errorText: { fontSize: 12, color: palette.danger },
    doneText: { fontSize: 12, fontWeight: "700", color: palette.success },
    primaryBtn: { minHeight: 44, justifyContent: "center",
        backgroundColor: palette.primaryHover, borderRadius: 12,
        paddingHorizontal: 12, paddingVertical: 8, alignSelf: "flex-start",
    },
    successBtn: { minHeight: 44, justifyContent: "center",
        backgroundColor: palette.success, borderRadius: 12,
        paddingHorizontal: 12, paddingVertical: 8,
    },
    primaryBtnText: { color: palette.onPrimary, fontSize: 12, fontWeight: "700" },
    ghostBtn: { minHeight: 44, justifyContent: "center",
        borderWidth: 1, borderColor: palette.border, backgroundColor: palette.surface,
        borderRadius: 12, paddingHorizontal: 12, paddingVertical: 8,
    },
    ghostBtnText: { color: palette.text, fontSize: 12, fontWeight: "700" },
    btnDisabled: { opacity: 0.5 },
    textArea: {
        borderWidth: 1, borderColor: palette.border, backgroundColor: palette.surface,
        borderRadius: 12, paddingHorizontal: 12, paddingVertical: 8,
        fontSize: 14, color: palette.text, minHeight: 76, textAlignVertical: "top",
    },
    timelineRow: { flexDirection: "row", alignItems: "center", gap: 8 },
    timelineDot: { width: 8, height: 8, borderRadius: 999 },
});
