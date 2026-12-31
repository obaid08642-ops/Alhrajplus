import { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { Icon } from "../../components/ui";
import api from "@/lib/api";
import { tr } from "@/contexts/I18nContext";
import { DUPLICATE_REASON_LABELS, labelKey } from "@/lib/sellerOps";

// Pre-publish duplicate warning (POST /listings/duplicate-check):
// compares the draft with the seller's OWN live listings only.
// Advisory — never blocks publishing; a failure renders nothing.
export default function DuplicateWarningPanel({ draft, countryCode }) {
    const [matches, setMatches] = useState([]);
    const seqRef = useRef(0);
    let draftKey = "{}";
    try { draftKey = JSON.stringify(draft && typeof draft === "object" && !Array.isArray(draft) ? draft : {}); } catch (_) { draftKey = "{}"; }
    const safeCountry = typeof countryCode === "string" && /^[A-Za-z]{2}$/.test(countryCode) ? countryCode.toUpperCase() : undefined;

    useEffect(() => {
        const seq = ++seqRef.current;
        let body;
        try { body = JSON.parse(draftKey); } catch (_) { return undefined; }
        if (!body.title || String(body.title).trim().length < 8) {
            setMatches([]);
            return undefined;
        }
        const tid = setTimeout(() => {
            api.post("/listings/duplicate-check",
                { ...body, country_code: safeCountry })
                .then(({ data }) => {
                    if (seqRef.current !== seq) return;
                    setMatches(Array.isArray(data?.matches) ? data.matches : []);
                })
                .catch(() => {
                    if (seqRef.current !== seq) return;
                    setMatches([]);
                });
        }, 700);
        return () => clearTimeout(tid);
    }, [draftKey, safeCountry]);

    const rows = matches
        .filter((m) => m && typeof m === "object" && !Array.isArray(m)
            && typeof m.id === "string" && m.id.length <= 128
            && !/[\s/?#]/.test(m.id))
        .slice(0, 5);
    if (!rows.length) return null;
    return (
        <div data-testid="duplicate-warning-panel" role="alert"
            className="mt-3 rounded-2xl border border-[var(--warning)]/50 bg-[var(--warning)]/5 p-3 space-y-2">
            <div className="flex items-center gap-2">
                <Icon name="triangleAlert" className="w-4 h-4 text-[var(--warning)] shrink-0" aria-hidden="true" />
                <span className="font-arabic font-bold text-sm text-[var(--text)]">
                    {tr("يبدو أن لديك إعلانًا مشابهًا منشورًا بالفعل")}
                </span>
            </div>
            <ul className="space-y-1">
                {rows.map((m) => {
                    const reasons = [...new Set((Array.isArray(m.reasons) ? m.reasons : [])
                        .map((r) => labelKey(DUPLICATE_REASON_LABELS, r)).filter(Boolean))];
                    const sim = Number.isFinite(m.similarity)
                        ? Math.max(0, Math.min(100, Math.round(m.similarity))) : null;
                    return (
                        <li key={m.id} className="flex flex-wrap items-baseline gap-x-2 text-xs font-arabic-body">
                            <Link to={`/listing/${encodeURIComponent(m.id)}`}
                                className="font-bold text-[var(--primary-text)] hover:underline">
                                {typeof m.title === "string" ? m.title.slice(0, 200) : m.id}
                            </Link>
                            {sim != null && (
                                <span className="text-[var(--text-muted)]">
                                    {tr("تشابه")} <span className="font-latin">{sim}%</span>
                                </span>
                            )}
                            {reasons.length > 0 && (
                                <span className="text-[var(--text-muted)]">
                                    {reasons.map((k) => tr(k)).join(" · ")}
                                </span>
                            )}
                        </li>
                    );
                })}
            </ul>
            <p className="text-xs font-arabic-body text-[var(--text-muted)]">
                {tr("قد يُرفض الإعلان المكرر — عدّل إعلانك الحالي بدل نشر نسخة ثانية، أو تابع النشر إن كان منتجًا مختلفًا.")}
            </p>
        </div>
    );
}
