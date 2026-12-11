import { useI18n } from "@/contexts/I18nContext";
import { ShieldCheck, Wrench, FileCheck2, TriangleAlert } from "lucide-react";

/**
 * Phase 5 slice 5A: owner-reported car-file trust block on listing
 * detail. Labelled «من المالك» explicitly — never platform-verified. // i18n-data: tr()/t() key, translated in dictionary
 */
const DOC_LABELS = {
    registration: "الاستمارة", // i18n-data: tr()/t() key, translated in dictionary
    inspection: "الفحص الدوري", // i18n-data: tr()/t() key, translated in dictionary
    insurance: "التأمين", // i18n-data: tr()/t() key, translated in dictionary
};

export default function CarFileTrustBlock({ carFile }) {
    const { tr } = useI18n();
    if (!carFile) return null;
    const docs = carFile.documents || {};
    return (
        <section className="rounded-2xl border border-[var(--border)] bg-[var(--surface-elevated)] p-4 space-y-3">
            <h3 className="font-arabic font-black text-sm flex items-center gap-2">
                <ShieldCheck className="w-4 h-4 text-emerald-500" />
                {tr("سجل صيانة موثق من المالك")}
            </h3>
            <p className="text-xs font-arabic text-[var(--text-muted)]">
                {tr("بيانات سجلها المالك في ملف سيارته — ليست فحصًا من المنصة")}
            </p>
            <div className="flex flex-wrap gap-2 text-xs font-arabic font-bold">
                <span className="rounded-full bg-[var(--surface)] px-2.5 py-1 flex items-center gap-1">
                    <Wrench className="w-3.5 h-3.5" />
                    {carFile.service_records_count} {tr("سجل صيانة")}
                </span>
                {carFile.last_service_date && (
                    <span className="rounded-full bg-[var(--surface)] px-2.5 py-1">
                        {tr("آخر صيانة")}: {carFile.last_service_date}
                    </span>
                )}
                <span className="rounded-full bg-[var(--surface)] px-2.5 py-1 flex items-center gap-1">
                    <TriangleAlert className="w-3.5 h-3.5" />
                    {carFile.accidents_count === 0
                        ? tr("لا حوادث مسجلة من المالك")
                        : `${carFile.accidents_count} ${tr("حادث مسجل من المالك")}`}
                </span>
            </div>
            <div className="flex flex-wrap gap-2 text-xs font-arabic">
                {Object.entries(DOC_LABELS).map(([key, label]) => {
                    const doc = docs[key] || {};
                    const ok = doc.status === "valid" || doc.status === "expiring";
                    return (
                        <span key={key}
                            className={`rounded-full px-2.5 py-1 flex items-center gap-1 ${ok ? "bg-emerald-500/10 text-emerald-600" : "bg-red-500/10 text-red-500"}`}>
                            <FileCheck2 className="w-3.5 h-3.5" />
                            {tr(label)}: {doc.status === "valid" ? tr("سارية")
                                : doc.status === "expiring" ? tr("تنتهي قريبًا")
                                : doc.status === "expired" ? tr("منتهية") : tr("غير مسجلة")}
                            {doc.expiry ? ` (${doc.expiry})` : ""}
                        </span>
                    );
                })}
            </div>
            {carFile.share && (
                <a className="text-xs font-arabic font-bold text-sky-700 dark:text-sky-400 underline"
                    href={`/car-report/${carFile.share.car_id}?token=${encodeURIComponent(carFile.share.token)}`}>
                    {tr("عرض تقرير تاريخ السيارة الكامل")}
                </a>
            )}
        </section>
    );
}
