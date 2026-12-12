import { useCallback, useEffect, useState } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router-dom";
import api from "@/lib/api";
import { useI18n } from "@/contexts/I18nContext";
import { Car, Plus, BellRing, Share2, Tag, Trash2, Wrench } from "lucide-react";
import { toast } from "sonner";
import { carInsights } from "@/lib/carInsights";

/**
 * Phase 5 slice 5A (web): «ملف سيارتي» — my cars, timeline records, // i18n-data: tr()/t() key, translated in dictionary
 * document expiries + reminders, opt-in share report, sell-from-file.
 * Also hosts the public read-only report (CarReportPage below).
 */
const DOC_LABELS = { registration: "الاستمارة", inspection: "الفحص الدوري", insurance: "التأمين" }; // i18n-data: tr()/t() key, translated in dictionary
const KIND_LABELS = {
    service: "صيانة", repair: "إصلاح", accident: "حادث", // i18n-data: tr()/t() key, translated in dictionary
    mileage: "عداد", document: "مستند", other: "أخرى", // i18n-data: tr()/t() key, translated in dictionary
};
const inputCls = "w-full rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-sm font-arabic";

function useCatalog(params) {
    const [entries, setEntries] = useState([]);
    const key = JSON.stringify(params);
    useEffect(() => {
        let alive = true;
        api.get("/meta/catalog/cars", { params: JSON.parse(key) })
            .then(({ data }) => { if (alive) setEntries(data.entries || []); })
            .catch(() => { if (alive) setEntries([]); });
        return () => { alive = false; };
    }, [key]);
    return entries;
}

function CarForm({ onSaved }) {
    const { tr } = useI18n();
    const [form, setForm] = useState({ brand: "", model: "", trim: "", year: "", mileage_km: "", plate: "" });
    const brands = useCatalog({});
    const models = useCatalog(form.brand ? { brand: form.brand } : { brand: "__none__" });
    const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.value }));
    const submit = async () => {
        try {
            await api.post("/users/me/cars", { payload: {
                ...form, year: Number(form.year) || null,
                mileage_km: form.mileage_km ? Number(form.mileage_km) : null,
            }});
            toast.success(tr("تم إنشاء ملف السيارة"));
            onSaved();
        } catch (e) {
            toast.error(e.response?.data?.detail || tr("تعذر إنشاء ملف السيارة"));
        }
    };
    return (
        <div className="rounded-2xl border border-[var(--border)] p-4 space-y-3">
            <h2 className="font-arabic font-black flex items-center gap-2">
                <Plus className="w-4 h-4" />{tr("أضف سيارتك")}
            </h2>
            <div className="grid grid-cols-2 gap-2">
                <select aria-label={tr("الماركة")} className={inputCls} value={form.brand} onChange={set("brand")}>
                    <option value="">{tr("الماركة")}</option>
                    {brands.map((b) => <option key={b.key} value={b.key}>{b.label}</option>)}
                </select>
                <select aria-label={tr("الموديل")} className={inputCls} value={form.model} onChange={set("model")} disabled={!form.brand}>
                    <option value="">{tr("الموديل")}</option>
                    {models.map((m) => <option key={m.key} value={m.key}>{m.label}</option>)}
                </select>
                <input aria-label={tr("الفئة (اختياري)")} className={inputCls} placeholder={tr("الفئة (اختياري)")} value={form.trim} onChange={set("trim")} />
                <input aria-label={tr("سنة الصنع")} className={inputCls} placeholder={tr("سنة الصنع")} inputMode="numeric" value={form.year} onChange={set("year")} />
                <input aria-label={tr("الممشى الحالي (كم)")} className={inputCls} placeholder={tr("الممشى الحالي (كم)")} inputMode="numeric" value={form.mileage_km} onChange={set("mileage_km")} />
                <input aria-label={tr("رقم اللوحة (خاص، لا يظهر أبدًا)")} className={inputCls} placeholder={tr("رقم اللوحة (خاص، لا يظهر أبدًا)")} value={form.plate} onChange={set("plate")} />
            </div>
            <button onClick={submit} className="rounded-xl bg-sky-500 text-white font-arabic font-bold px-4 py-2 text-sm">
                {tr("إنشاء الملف")}
            </button>
        </div>
    );
}

function CarCard({ car: summaryCar, onChanged }) {
    const { tr } = useI18n();
    const navigate = useNavigate();
    const [open, setOpen] = useState(false);
    // Round16-D: the list endpoint returns SUMMARY cars (no
    // records, no share token, no plate/VIN). Records/share only
    // exist on the detail endpoint — fetch it on expand and render
    // from the merged detail, or the expanded card showed an empty
    // record list and a token-less share URL.
    const [detail, setDetail] = useState(null);
    const [detailLoading, setDetailLoading] = useState(false);
    const car = detail || summaryCar;
    const [record, setRecord] = useState({ kind: "service", title: "", date: "", mileage_km: "", cost: "" });
    const [docs, setDocs] = useState(() => Object.fromEntries(
        Object.keys(DOC_LABELS).map((k) => [k, summaryCar.documents?.[k]?.expiry || ""])));
    const loadDetail = async () => {
        setDetailLoading(true);
        try {
            const { data } = await api.get(`/users/me/cars/${summaryCar.id}`);
            setDetail(data);
            setDocs(Object.fromEntries(Object.keys(DOC_LABELS).map(
                (k) => [k, data.documents?.[k]?.expiry || ""])));
            return data;
        } catch (e) {
            toast.error(e.response?.data?.detail || tr("حدث خطأ"));
            return null;
        } finally { setDetailLoading(false); }
    };
    const toggleOpen = () => {
        if (!open && !detail) loadDetail();
        setOpen(!open);
    };

    const call = async (fn, okMsg) => {
        try {
            await fn(); if (okMsg) toast.success(tr(okMsg));
            // Refresh the detail (records/share token) as well as
            // the summary list — the list alone cannot show them.
            if (open) await loadDetail();
            onChanged();
        }
        catch (e) { toast.error(e.response?.data?.detail || tr("حدث خطأ")); }
    };
    const sell = async () => {
        try {
            await api.post(`/users/me/cars/${car.id}/sell-draft`, { payload: {} });
            toast.success(tr("تم تجهيز مسودة إعلان من ملف سيارتك"));
            navigate("/post");
        } catch (e) { toast.error(e.response?.data?.detail || tr("حدث خطأ")); }
    };
    const shareUrl = car.share?.enabled
        ? `${window.location.origin}/car-report/${car.id}?token=${encodeURIComponent(car.share.token)}` : "";

    return (
        <div className="rounded-2xl border border-[var(--border)] p-4 space-y-3">
            <button className="w-full text-start flex items-center gap-3" onClick={toggleOpen}>
                <Car className="w-8 h-8 text-sky-500" />
                <span className="flex-1">
                    <span className="block font-arabic font-black">
                        {car.brand} {car.model} {car.trim || ""} {car.year}
                    </span>
                    <span className="block text-xs font-arabic text-[var(--text-muted)]">
                        {car.mileage_km ? `${car.mileage_km.toLocaleString()} ${tr("كم")}` : tr("الممشى غير مسجل")}
                        {" · "}{car.summary?.service_records_count || 0} {tr("سجل صيانة")}
                    </span>
                </span>
                {car.reminders?.length > 0 && (
                    <span className="rounded-full bg-amber-500/15 text-amber-600 text-xs font-arabic font-bold px-2 py-1 flex items-center gap-1">
                        <BellRing className="w-3.5 h-3.5" />{car.reminders.length}
                    </span>
                )}
            </button>

            {car.reminders?.map((r, i) => (
                <p key={i} className="text-xs font-arabic font-bold text-amber-600">
                    {r.type === "document"
                        ? `${tr(DOC_LABELS[r.document])} ${r.status === "expired" ? tr("منتهية") : tr("تنتهي قريبًا")} (${r.expiry})`
                        : tr("موعد الصيانة القادمة اقترب")}
                </p>
            ))}

            {open && detailLoading && !detail && (
                <p className="text-sm font-arabic text-[var(--text-muted)]">{tr("جارٍ التحميل...")}</p>
            )}
            {open && detail && (
                <div className="space-y-4">
                    <div className="grid grid-cols-3 gap-2">
                        {Object.entries(DOC_LABELS).map(([key, label]) => (
                            <label key={key} className="text-xs font-arabic font-bold space-y-1">
                                {tr(label)} — {tr("تاريخ الانتهاء")}
                                <input type="date" className={inputCls} value={docs[key]}
                                    onChange={(e) => setDocs({ ...docs, [key]: e.target.value })} />
                            </label>
                        ))}
                    </div>
                    <button className="rounded-xl border border-[var(--border)] font-arabic font-bold px-3 py-1.5 text-xs"
                        onClick={() => call(() => api.put(`/users/me/cars/${car.id}`, {
                            payload: { documents: Object.fromEntries(
                                Object.entries(docs).map(([k, v]) => [k, { expiry: v || null }])) },
                        }), "تم حفظ المستندات" /* i18n-data: tr() key */)}>
                        {tr("حفظ المستندات")}
                    </button>

                    {(() => { const ins = carInsights(car); return (
                    <div data-testid={`car-insights-${car.id}`} className="rounded-2xl bg-[var(--surface-elevated)] p-3 space-y-1">
                        <h3 className="font-arabic font-black text-sm">{tr("رؤى سيارتي")}</h3>
                        {ins.ageYears && <p className="text-xs font-arabic">{tr("عمر السيارة")}: {ins.ageYears} {tr("سنة")}</p>}
                        {ins.avgKmPerYear && <p className="text-xs font-arabic">{tr("متوسط الممشى السنوي")}: {ins.avgKmPerYear.toLocaleString()} {tr("كم")}</p>}
                        {ins.lastService && <p className="text-xs font-arabic">{tr("آخر صيانة")}: {ins.lastService}</p>}
                        {ins.totalRecordedCost && <p className="text-xs font-arabic">{tr("إجمالي تكاليف السجلات")}: {ins.totalRecordedCost.toLocaleString()}</p>}
                        {!ins.ageYears && !ins.lastService && <p className="text-xs font-arabic text-[var(--text-muted)]">{tr("لا بيانات كافية بعد")}</p>}
                    </div>); })()}

                    <div className="space-y-2">
                        <h3 className="font-arabic font-black text-sm flex items-center gap-2">
                            <Wrench className="w-4 h-4" />{tr("سجل السيارة")}
                        </h3>
                        {(car.records || []).map((r) => (
                            <div key={r.id} className="flex items-center gap-2 text-sm font-arabic border-b border-[var(--border)] pb-1">
                                <span className="rounded-full bg-[var(--surface-elevated)] px-2 py-0.5 text-xs font-bold">{tr(KIND_LABELS[r.kind] || r.kind)}</span>
                                <span className="flex-1">{r.title} <span className="text-[var(--text-muted)] text-xs">{r.date}{r.mileage_km ? ` · ${r.mileage_km.toLocaleString()} ${tr("كم")}` : ""}</span></span>
                                <button aria-label={tr("حذف")} onClick={() => call(
                                    () => api.delete(`/users/me/cars/${car.id}/records/${r.id}`))}>
                                    <Trash2 className="w-4 h-4 text-red-500" />
                                </button>
                            </div>
                        ))}
                        <div className="grid grid-cols-2 gap-2">
                            <select aria-label={tr("نوع السجل")} className={inputCls} value={record.kind}
                                onChange={(e) => setRecord({ ...record, kind: e.target.value })}>
                                {Object.entries(KIND_LABELS).map(([k, v]) =>
                                    <option key={k} value={k}>{tr(v)}</option>)}
                            </select>
                            <input aria-label={tr("عنوان السجل (مثال: تغيير زيت)")} className={inputCls} placeholder={tr("عنوان السجل (مثال: تغيير زيت)")}
                                value={record.title} onChange={(e) => setRecord({ ...record, title: e.target.value })} />
                            <input aria-label={tr("التاريخ")} type="date" className={inputCls} value={record.date}
                                onChange={(e) => setRecord({ ...record, date: e.target.value })} />
                            <input aria-label={tr("الممشى عند السجل")} className={inputCls} placeholder={tr("الممشى عند السجل")} inputMode="numeric"
                                value={record.mileage_km} onChange={(e) => setRecord({ ...record, mileage_km: e.target.value })} />
                        </div>
                        <button className="rounded-xl bg-sky-500 text-white font-arabic font-bold px-3 py-1.5 text-xs"
                            onClick={() => call(() => api.post(`/users/me/cars/${car.id}/records`, {
                                payload: { ...record,
                                    mileage_km: record.mileage_km ? Number(record.mileage_km) : null,
                                    date: record.date || null },
                            }), "تمت إضافة السجل" /* i18n-data: tr() key */)}>
                            {tr("إضافة سجل")}
                        </button>
                    </div>

                    <div className="flex flex-wrap gap-2">
                        <button onClick={sell} className="rounded-xl bg-emerald-500 text-white font-arabic font-bold px-4 py-2 text-sm flex items-center gap-2">
                            <Tag className="w-4 h-4" />{tr("بيع هذه السيارة")}
                        </button>
                        <button className="rounded-xl border border-[var(--border)] font-arabic font-bold px-4 py-2 text-sm flex items-center gap-2"
                            onClick={() => call(() => api.put(`/users/me/cars/${car.id}/share`,
                                { enabled: !car.share?.enabled }))}>
                            <Share2 className="w-4 h-4" />
                            {car.share?.enabled ? tr("إيقاف مشاركة التقرير") : tr("مشاركة تقرير التاريخ")}
                        </button>
                        <button className="rounded-xl border border-red-300 text-red-500 font-arabic font-bold px-4 py-2 text-sm"
                            onClick={() => call(() => api.delete(`/users/me/cars/${car.id}`), "تم حذف ملف السيارة" /* i18n-data: tr() key */)}>
                            {tr("حذف الملف")}
                        </button>
                    </div>
                    {shareUrl && (
                        <input aria-label={tr("رابط المشاركة")} readOnly className={inputCls} value={shareUrl}
                            onFocus={(e) => e.target.select()} />
                    )}
                </div>
            )}
        </div>
    );
}

export default function MyCarsPage() {
    const { tr } = useI18n();
    const [cars, setCars] = useState([]);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState("");
    const load = useCallback(async () => {
        setLoading(true);
        try {
            const { data } = await api.get("/users/me/cars");
            setCars(data.cars || []); setError("");
        } catch (e) {
            setError(e.response?.data?.detail || tr("تعذر تحميل البيانات"));
        } finally { setLoading(false); }
    }, [tr]);
    useEffect(() => { load(); }, [load]);
    return (
        <main className="max-w-3xl mx-auto p-4 space-y-4">
            <h1 className="font-arabic font-black text-xl flex items-center gap-2">
                <Car className="w-6 h-6 text-sky-500" />{tr("ملف سيارتي")}
            </h1>
            <p className="text-sm font-arabic text-[var(--text-muted)]">
                {tr("سجل صيانة ومستندات سيارتك في مكان واحد، وتنبيه قبل انتهاء الاستمارة والفحص والتأمين، وبيع بضغطة واحدة بسجل يثق فيه المشتري")}
            </p>
            {loading && <p className="font-arabic text-sm">{tr("جارٍ التحميل...")}</p>}
            {error && <p className="font-arabic text-sm text-red-500">{error}</p>}
            {!loading && cars.length === 0 && (
                <p className="font-arabic text-sm">{tr("لا توجد سيارات في ملفك بعد")}</p>
            )}
            {cars.map((car) => <CarCard key={car.id} car={car} onChanged={load} />)}
            <CarForm onSaved={load} />
            <Link to="/category/cars" className="text-sm font-arabic font-bold text-sky-500 underline">
                {tr("تصفح السيارات المعروضة")}
            </Link>
        </main>
    );
}

export function CarReportPage() {
    const { tr } = useI18n();
    const { carId } = useParams();
    const [params] = useSearchParams();
    const [report, setReport] = useState(null);
    const [error, setError] = useState("");
    useEffect(() => {
        api.get(`/cars/${carId}/report`, { params: { token: params.get("token") || "" } })
            .then(({ data }) => setReport(data))
            .catch(() => setError(tr("تقرير السيارة غير متاح")));
    }, [carId, params, tr]);
    if (error) return <main className="max-w-3xl mx-auto p-4 font-arabic">{error}</main>;
    if (!report) return <main className="max-w-3xl mx-auto p-4 font-arabic">{tr("جارٍ التحميل...")}</main>;
    return (
        <main className="max-w-3xl mx-auto p-4 space-y-4">
            <h1 className="font-arabic font-black text-xl">
                {report.brand} {report.model} {report.trim || ""} {report.year}
            </h1>
            <p className="text-sm font-arabic text-[var(--text-muted)]">
                {tr("تقرير تاريخ سجله المالك — ليست فحصًا من المنصة")}
            </p>
            <div className="space-y-2">
                {(report.records || []).map((r, i) => (
                    <div key={i} className="flex gap-2 text-sm font-arabic border-b border-[var(--border)] pb-1">
                        <span className="rounded-full bg-[var(--surface-elevated)] px-2 py-0.5 text-xs font-bold">
                            {tr(KIND_LABELS[r.kind] || r.kind)}
                        </span>
                        <span className="flex-1">{r.title}
                            <span className="text-[var(--text-muted)] text-xs"> {r.date}</span>
                        </span>
                    </div>
                ))}
            </div>
        </main>
    );
}
