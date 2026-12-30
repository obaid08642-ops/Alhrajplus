import { useEffect, useRef, useState } from "react";
import { Gauge } from "lucide-react";
import api from "@/lib/api";
import { tr } from "@/contexts/I18nContext";
import {
    QUALITY_COMPONENT_LABELS, QUALITY_GRADE_LABELS, QUALITY_TIP_LABELS,
    labelKey,
} from "@/lib/sellerOps";

// Batch 3 slice B: live pre-publish quality score (POST
// /listings/quality-score). Debounced, stale responses dropped, and a
// failure never blocks posting — it only hides the coaching card.
// The score is computed from what the seller filled in; it is not a
// ranking input and not a verification claim.

export default function QualityScorePanel({ draft, countryCode }) {
    const [result, setResult] = useState(null);
    const [failed, setFailed] = useState(false);
    const seqRef = useRef(0);
    let draftKey = "{}";
    try { draftKey = JSON.stringify(draft && typeof draft === "object" && !Array.isArray(draft) ? draft : {}); } catch (_) { draftKey = "{}"; }
    const safeCountry = typeof countryCode === "string" && /^[A-Za-z]{2}$/.test(countryCode) ? countryCode.toUpperCase() : undefined;

    useEffect(() => {
        const seq = ++seqRef.current;
        const tid = setTimeout(() => {
            let body;
            try { body = JSON.parse(draftKey); } catch (_) { return; }
            api.post("/listings/quality-score",
                { ...body, country_code: safeCountry })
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
    }, [draftKey, safeCountry]);

    if (!result && !failed) return null;
    if (!result) {
        return (
            <p data-testid="quality-score-unavailable"
                className="mt-3 text-xs font-arabic-body text-[var(--text-muted)]">
                {tr("تعذر حساب جودة الإعلان الآن — يمكنك المتابعة والنشر كالمعتاد.")}
            </p>
        );
    }
    if (typeof result !== "object" || Array.isArray(result)) return null;
    const score = Number.isFinite(result.score) ? Math.max(0, Math.min(100, Math.round(result.score))) : 0;
    const gradeKey = labelKey(QUALITY_GRADE_LABELS, result.grade);
    const barTone = score >= 70 ? "bg-[var(--success)]"
        : score >= 50 ? "bg-[var(--warning)]" : "bg-[var(--danger)]";
    const seenKeys = new Set();
    const rows = (Array.isArray(result.breakdown) ? result.breakdown : [])
        .filter((c) => c && typeof c === "object" && !Array.isArray(c)
            && typeof c.key === "string" && c.key.length <= 64 && !seenKeys.has(c.key) && seenKeys.add(c.key)
            && Number.isFinite(c.points) && Number.isFinite(c.max_points) && c.max_points > 0 && c.max_points <= 1000)
        .slice(0, 20)
        .map((c) => ({ ...c, points: Math.max(0, Math.min(c.max_points, Math.round(c.points))), max_points: Math.round(c.max_points) }));
    const tipKeys = [...new Set((Array.isArray(result.tips) ? result.tips : [])
        .map((t) => labelKey(QUALITY_TIP_LABELS, t)).filter(Boolean))].slice(0, 10);
    return (
        <div data-testid="quality-score-panel"
            className="mt-3 rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-3 space-y-2">
            <div className="flex flex-wrap items-center gap-2">
                <Gauge className="w-4 h-4 text-[var(--primary-text)] shrink-0" aria-hidden="true" />
                <span className="font-arabic font-bold text-sm text-[var(--text)]">
                    {tr("جودة الإعلان")}
                </span>
                <span className="font-latin font-black text-lg text-[var(--text)]" data-testid="quality-score-value">
                    {score}/100
                </span>
                {gradeKey && (
                    <span className="text-xs font-arabic font-bold text-[var(--primary-text)]">
                        {tr(gradeKey)}
                    </span>
                )}
            </div>
            <div className="h-2 rounded-full bg-[var(--surface-elevated)] overflow-hidden" dir="ltr" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={score}>
                <div className={`h-full rounded-full transition-all duration-500 ${barTone}`}
                    style={{ width: `${Math.max(0, Math.min(100, score))}%` }} />
            </div>
            {rows.length > 0 && (
                <ul className="grid grid-cols-1 sm:grid-cols-2 gap-x-4 gap-y-1">
                    {rows.map((c) => {
                        const k = labelKey(QUALITY_COMPONENT_LABELS, c.key);
                        const tip = labelKey(QUALITY_TIP_LABELS, c.tip_key);
                        return (
                            <li key={c.key} className="flex items-baseline justify-between gap-2 text-xs font-arabic-body">
                                <span className="text-[var(--text)]">
                                    {k ? tr(k) : c.key}
                                    {tip ? <span className="text-[var(--text-muted)]"> — {tr(tip)}</span> : null}
                                </span>
                                <span className="font-latin text-[var(--text-muted)] shrink-0">
                                    {c.points}/{c.max_points}
                                </span>
                            </li>
                        );
                    })}
                </ul>
            )}
            {tipKeys.length > 0 && (
                <p className="text-xs font-arabic-body text-[var(--text-muted)]">
                    {tr("لتحسين إعلانك")}: {tipKeys.map((k) => tr(k)).join(" · ")}
                </p>
            )}
            <p className="text-xs font-arabic-body text-[var(--text-muted)]">
                {tr("درجة إرشادية من اكتمال ما كتبته فقط؛ ليست تحققًا ولا تضمن ترتيبًا.")}
            </p>
        </div>
    );
}
