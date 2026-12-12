import { ChevronLeft, ChevronRight } from "lucide-react";
import { tr, useI18n } from "@/contexts/I18nContext";

/**
 * Shared admin pagination: honest page x of y from the server total,
 * prev/next disabled at the edges. Renders nothing for one page.
 */
export default function Pagination({ page, total, pageSize, onPage, testId }) {
    const { isRTL } = useI18n();
    const pages = Math.max(1, Math.ceil((total || 0) / pageSize));
    if (pages <= 1) return null;
    const PrevIcon = isRTL ? ChevronRight : ChevronLeft;
    const NextIcon = isRTL ? ChevronLeft : ChevronRight;
    const btn = "inline-flex items-center gap-1 rounded-full border border-[var(--border)] bg-[var(--surface)] px-3 py-1.5 text-xs font-arabic font-bold text-[var(--text)] disabled:opacity-40";
    return (
        <div data-testid={testId} className="flex items-center justify-center gap-3 pt-2">
            <button type="button" className={btn} disabled={page <= 0}
                aria-label={tr("السابق")} onClick={() => onPage(page - 1)}>
                <PrevIcon className="w-4 h-4" /> {tr("السابق")}
            </button>
            <span className="text-xs font-arabic-body text-[var(--text-muted)]" aria-live="polite">
                {tr("صفحة")} {page + 1} {tr("من")} {pages}
            </span>
            <button type="button" className={btn} disabled={page >= pages - 1}
                aria-label={tr("التالي")} onClick={() => onPage(page + 1)}>
                {tr("التالي")} <NextIcon className="w-4 h-4" />
            </button>
        </div>
    );
}
