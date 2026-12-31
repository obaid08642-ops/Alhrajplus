import { useEffect, useState } from "react";
import { WifiOff, RefreshCw, AlertTriangle } from "lucide-react";
import { tr } from "@/contexts/I18nContext";
import { toast } from "sonner";
import {
    subscribeSync, flushSyncNow, listDeadSyncTasks,
    retryDeadSyncTask, discardDeadSyncTask,
} from "@/lib/syncWiring";

// S21 global sync banner: offline / weak / syncing / pending /
// dead-letter / storage-error states from the sync coordinator,
// with a live region and explicit retry/discard for dead letters.
// Hidden only when online with nothing pending or dead.
export default function OfflineBanner() {
    const [snap, setSnap] = useState(null);
    const [guestOffline, setGuestOffline] = useState(
        () => typeof navigator !== "undefined" && navigator.onLine === false);
    useEffect(() => {
        const off = () => setGuestOffline(true);
        const on = () => setGuestOffline(false);
        window.addEventListener("offline", off);
        window.addEventListener("online", on);
        return () => { window.removeEventListener("offline", off); window.removeEventListener("online", on); };
    }, []);
    const [dead, setDead] = useState([]);
    useEffect(() => subscribeSync(setSnap), []);
    useEffect(() => {
        if (snap?.state === "dead_letter") {
            listDeadSyncTasks().then(setDead).catch(() => setDead([]));
        } else setDead([]);
    }, [snap?.state, snap?.dead]);
    const effective = snap && snap.state !== "online" ? snap
        : guestOffline ? { state: "offline", pending: 0, dead: 0 } : null;
    if (!effective) return null;
    const n = effective.pending || 0;
    const labels = {
        offline: tr("لا يوجد اتصال بالإنترنت — ستُستأنف المزامنة عند عودة الاتصال"),
        weak: tr("اتصال ضعيف — فعّلنا توفير البيانات وتأجيل الرفع الثقيل"),
        syncing: tr("جارٍ مزامنة {n} عنصر…").replace("{n}", String(n)),
        pending: tr("بانتظار المزامنة: {n} عنصر").replace("{n}", String(n)),
        dead_letter: tr("تعذّر إرسال {n} عنصر — راجعه وأعد المحاولة أو احذفه").replace("{n}", String(effective.dead || 0)),
        storage_error: tr("مساحة التخزين ممتلئة — لم يُحفظ آخر عنصر على الجهاز"),
    };
    const label = labels[effective.state] || labels.offline;
    const Icon = effective.state === "dead_letter" || effective.state === "storage_error"
        ? AlertTriangle : effective.state === "syncing" ? RefreshCw : WifiOff;
    return (
        <div data-testid="offline-banner" data-state={effective.state} role="alert"
            aria-live="polite" aria-label={label}
            className="flex flex-wrap items-center gap-2 bg-[var(--warning)] px-4 py-2.5 text-[var(--on-warning)]">
            <Icon className="h-4 w-4 shrink-0" aria-hidden="true" />
            <p className="flex-1 text-xs font-bold font-arabic-body">{label}</p>
            {(effective.state === "pending" || effective.state === "weak") && (
                <button type="button" onClick={() => flushSyncNow().catch(() => toast.error(tr("تعذر تنفيذ الإجراء")))}
                    className="min-h-[44px] rounded bg-[var(--media-overlay)] px-3 text-xs font-bold">
                    {tr("مزامنة الآن")}
                </button>
            )}
            {effective.state === "dead_letter" && dead.slice(0, 3).map((t) => (
                <span key={t.id} className="flex items-center gap-1">
                    <button type="button" onClick={() => retryDeadSyncTask(t.id).catch(() => toast.error(tr("تعذر تنفيذ الإجراء")))}
                        className="min-h-[44px] rounded bg-[var(--media-overlay)] px-3 text-xs font-bold">
                        {tr("إعادة المحاولة")}
                    </button>
                    <button type="button" onClick={() => discardDeadSyncTask(t.id).catch(() => toast.error(tr("تعذر تنفيذ الإجراء")))}
                        className="min-h-[44px] rounded bg-[var(--media-overlay)] px-3 text-xs font-bold">
                        {tr("حذف")}
                    </button>
                </span>
            ))}
        </div>
    );
}
