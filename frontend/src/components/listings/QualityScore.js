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
            <p data-testid="quality-score-unavailable"
                className="mt-3 text-[11px] font-arabic-body text-[var(--text-muted)]">
                {tr("تعذر حساب جودة الإعلان الآن — يمكنك المتابعة والنشر كالمعتاد.")}
            </p>
        );
    }
    const score = typeof result.score === "number" ? result.score : 0;
    const gradeKey = labelKey(QUALITY_GRADE_LABELS, result.grade);
    const barTone = score >= 70 ? "bg-[var(--success)]"
        : score >= 50 ? "bg-[var(--warning)]" : "bg-[var(--danger)]";
    const rows = (Array.isArray(result.breakdown) ? result.breakdown : [])
        .filter((c) => c && c.max_points > 0);
    const tipKeys = (Array.isArray(result.tips) ? result.tips : [])
        .map((t) => labelKey(QUALITY_TIP_LABELS, t)).filter(Boolean);
    return (
        <div data-testid="quality-score-panel"
            className="mt-3 rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-3 space-y-2">
            <div className="flex flex-wrap items-center gap-2">
                <Gauge className="w-4 h-4 text-[var(--primary)] shrink-0" />
                <span className="font-arabic font-bold text-sm text-[var(--text)]">
                    {tr("جودة الإعلان")}
                </span>
                <span className="font-latin font-black text-lg text-[var(--text)]" data-testid="quality-score-value">
                    {score}/100
                </span>
                {gradeKey && (
                    <span className="text-xs font-arabic font-bold text-[var(--primary)]">
                        {tr(gradeKey)}
                    </span>
                )}
            </div>
            <div className="h-2 rounded-full bg-[var(--surface-elevated)] overflow-hidden" dir="ltr">
                <div className={`h-full rounded-full transition-all duration-500 ${barTone}`}
                    style={{ width: `${Math.max(0, Math.min(100, score))}%` }} />
            </div>
            {rows.length > 0 && (
                <ul className="grid grid-cols-1 sm:grid-cols-2 gap-x-4 gap-y-1">
                    {rows.map((c) => {
                        const k = labelKey(QUALITY_COMPONENT_LABELS, c.key);
                        const tip = labelKey(QUALITY_TIP_LABELS, c.tip_key);
                        return (
                            <li key={c.key} className="flex items-baseline justify-between gap-2 text-[11px] font-arabic-body">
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
                <p className="text-[11px] font-arabic-body text-[var(--text-muted)]">
                    {tr("لتحسين إعلانك")}: {tipKeys.map((k) => tr(k)).join(" · ")}
                </p>
            )}
            <p className="text-[10px] font-arabic-body text-[var(--text-muted)]">
                {tr("درجة إرشادية من اكتمال ما كتبته فقط؛ ليست تحققًا ولا تضمن ترتيبًا.")}
            </p>
        </div>
    );
}
