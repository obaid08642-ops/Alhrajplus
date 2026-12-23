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

// carFile is a server/owner payload: unbounded dates, counts or share
// tokens must never flood the detail page, smuggle control/bidi text, or
// build a giant report URL. Dates are bounded display strings, counts are
// capped, and share id/token are whitespace/control/bidi-free tokens.
const UNSAFE_CHARS = /[\u0000-\u001f\u007f-\u009f\u200e\u200f\u202a-\u202e\u2066-\u2069\ufeff]/;
const safeDate = (v) => {
    if (typeof v !== "string") return null;
    const s = v.trim();
    return s && s.length <= 32 && !UNSAFE_CHARS.test(s) ? s : null;
};
const safeToken = (v, max) => {
    const s = typeof v === "string" ? v.trim()
        : typeof v === "number" && Number.isFinite(v) ? String(v) : "";
    return s && s.length <= max && !/\s/.test(s) && !UNSAFE_CHARS.test(s) ? s : "";
};
const count = (v) => (typeof v === "number" && Number.isFinite(v) && v > 0
    ? Math.min(Math.floor(v), 1000000) : 0);

export default function CarFileTrustBlock({ carFile }) {
    const { tr } = useI18n();
    if (!carFile || typeof carFile !== "object" || Array.isArray(carFile)) return null;
    const docs = carFile.documents && typeof carFile.documents === "object" && !Array.isArray(carFile.documents) ? carFile.documents : {};
    const serviceCount = count(carFile.service_records_count);
    const accidentsCount = count(carFile.accidents_count);
    const lastService = safeDate(carFile.last_service_date);
    const shareRaw = carFile.share && typeof carFile.share === "object" && !Array.isArray(carFile.share)
        ? carFile.share : null;
    const shareId = shareRaw ? safeToken(shareRaw.car_id, 128) : "";
    const shareToken = shareRaw ? safeToken(shareRaw.token, 512) : "";
    const share = shareId && shareToken ? { car_id: shareId, token: shareToken } : null;
    return (
        <section className="rounded-2xl border border-[var(--border)] bg-[var(--surface-elevated)] p-4 space-y-3">
            <h3 className="font-arabic font-black text-sm flex items-center gap-2">
                <ShieldCheck aria-hidden="true" className="w-4 h-4 text-emerald-500" />
                {tr("سجل صيانة موثق من المالك")}
            </h3>
            <p className="text-xs font-arabic text-[var(--text-muted)]">
                {tr("بيانات سجلها المالك في ملف سيارته — ليست فحصًا من المنصة")}
            </p>
            <div className="flex flex-wrap gap-2 text-xs font-arabic font-bold">
                <span className="rounded-full bg-[var(--surface)] px-2.5 py-1 flex items-center gap-1">
                    <Wrench aria-hidden="true" className="w-3.5 h-3.5" />
                    {serviceCount} {tr("سجل صيانة")}
                </span>
                {lastService && (
                    <span className="rounded-full bg-[var(--surface)] px-2.5 py-1">
                        {tr("آخر صيانة")}: {lastService}
                    </span>
                )}
                <span className="rounded-full bg-[var(--surface)] px-2.5 py-1 flex items-center gap-1">
                    <TriangleAlert aria-hidden="true" className="w-3.5 h-3.5" />
                    {accidentsCount === 0
                        ? tr("لا حوادث مسجلة من المالك")
                        : `${accidentsCount} ${tr("حادث مسجل من المالك")}`}
                </span>
            </div>
            <div className="flex flex-wrap gap-2 text-xs font-arabic">
                {Object.entries(DOC_LABELS).map(([key, label]) => {
                    const doc = docs[key] && typeof docs[key] === "object" && !Array.isArray(docs[key]) ? docs[key] : {};
                    const ok = doc.status === "valid" || doc.status === "expiring";
                    return (
                        <span key={key}
                            className={`rounded-full px-2.5 py-1 flex items-center gap-1 ${ok ? "bg-emerald-500/10 text-emerald-600" : "bg-red-500/10 text-red-500"}`}>
                            <FileCheck2 aria-hidden="true" className="w-3.5 h-3.5" />
                            {tr(label)}: {doc.status === "valid" ? tr("سارية")
                                : doc.status === "expiring" ? tr("تنتهي قريبًا")
                                : doc.status === "expired" ? tr("منتهية") : tr("غير مسجلة")}
                            {safeDate(doc.expiry) ? ` (${safeDate(doc.expiry)})` : ""}
                        </span>
                    );
                })}
            </div>
            {share && (
                <a className="inline-flex min-h-12 items-center text-xs font-arabic font-bold text-sky-700 dark:text-sky-400 underline"
                    href={`/car-report/${encodeURIComponent(String(share.car_id))}?token=${encodeURIComponent(share.token)}`}>
                    {tr("عرض تقرير تاريخ السيارة الكامل")}
                </a>
            )}
        </section>
    );
}
