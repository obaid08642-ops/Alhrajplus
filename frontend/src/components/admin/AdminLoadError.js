import { tr } from "@/contexts/I18nContext";

// Explicit API-failure state for admin panels (audit 12c M2): a failed
// load must read as a failure with a retry, never as an endless
// spinner, an empty queue, or misleading zeros.
export default function AdminLoadError({ message, onRetry, testId }) {
    return (
        <div role="alert" data-testid={testId || "admin-load-error"}
            className="flex flex-wrap items-center gap-3 rounded-2xl border border-[var(--danger)]/40 bg-[var(--danger)]/10 px-4 py-3">
            <p className="flex-1 min-w-[200px] text-sm font-arabic-body font-bold text-[var(--danger)]">
                {message || tr("تعذر تحميل البيانات")}
            </p>
            {typeof onRetry === "function" && (
                <button type="button" onClick={onRetry}
                    data-testid="admin-load-retry"
                    className="min-h-[48px] px-4 rounded-xl bg-[var(--surface)] border border-[var(--border)] text-sm font-arabic font-bold text-[var(--text)]">
                    {tr("إعادة المحاولة")}
                </button>
            )}
        </div>
    );
}
