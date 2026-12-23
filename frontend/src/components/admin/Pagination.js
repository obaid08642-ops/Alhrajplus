import { ChevronLeft, ChevronRight } from "lucide-react";
import { tr, useI18n } from "@/contexts/I18nContext";

/**
 * Shared admin pagination: honest page x of y from the server total,
 * prev/next disabled at the edges. Renders nothing for one page.
 */
const safeInt = (v, fallback) => {
    const n = Number(v);
    return Number.isFinite(n) ? Math.floor(n) : fallback;
};

export default function Pagination({ page, total, pageSize, onPage, testId }) {
    const { isRTL } = useI18n();
    // Server totals/page state can arrive malformed (NaN, negative,
    // pageSize 0 -> Infinity pages, page past the end -> "page 99 of 3",
    // non-function onPage -> throw on tap). Clamp everything to sane
    // integers and make the tap a no-op unless onPage is callable.
    const size = Math.min(Math.max(safeInt(pageSize, 20), 1), 1000);
    const count = Math.min(Math.max(safeInt(total, 0), 0), 1000000000);
    const pages = Math.max(1, Math.ceil(count / size));
    if (pages <= 1) return null;
    const current = Math.min(Math.max(safeInt(page, 0), 0), pages - 1);
    const go = typeof onPage === "function" ? onPage : () => {};
    const PrevIcon = isRTL ? ChevronRight : ChevronLeft;
    const NextIcon = isRTL ? ChevronLeft : ChevronRight;
    const btn = "inline-flex min-h-[48px] items-center gap-1 rounded-full border border-[var(--border)] bg-[var(--surface)] px-4 py-1.5 text-xs font-arabic font-bold text-[var(--text)] disabled:opacity-40";
    return (
        <div data-testid={typeof testId === "string" ? testId.slice(0, 100) : undefined} className="flex items-center justify-center gap-3 pt-2">
            <button type="button" className={btn} disabled={current <= 0}
                aria-label={tr("السابق")} onClick={() => go(current - 1)}>
                <PrevIcon className="w-4 h-4" aria-hidden="true" /> {tr("السابق")}
            </button>
            <span className="text-xs font-arabic-body text-[var(--text-muted)]" aria-live="polite">
                {tr("صفحة")} {current + 1} {tr("من")} {pages}
            </span>
            <button type="button" className={btn} disabled={current >= pages - 1}
                aria-label={tr("التالي")} onClick={() => go(current + 1)}>
                {tr("التالي")} <NextIcon className="w-4 h-4" aria-hidden="true" />
            </button>
        </div>
    );
}
