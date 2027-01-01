import { useCallback, useEffect, useRef, useState } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router-dom";
import api from "@/lib/api";
import { useI18n } from "@/contexts/I18nContext";
import { useAuth } from "@/contexts/AuthContext";
import { Car, Plus, BellRing, Share2, Tag, Trash2, Wrench } from "lucide-react";
import { toast } from "sonner";
import { carInsights } from "@/lib/carInsights";
import { Skeleton } from "@/components/ui";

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

const BIDI_RE = /[\u202a-\u202e\u2066-\u2069\u200b-\u200f\u061c\ufeff\u{e0000}-\u{e007f}]/gu;
function safeStr(v, max = 300) { try { if (typeof v !== "string") return ""; return v.replace(BIDI_RE, "").replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, "").slice(0, max); } catch (_) { return ""; } }
function safeNum(v, max = 1e15) { try { if (typeof v === "boolean" || v == null || typeof v === "object") return 0; const n = Number(v); return Number.isFinite(n) && n > 0 ? Math.min(n, max) : 0; } catch (_) { return 0; } }
function safeId(v) { try { const s = typeof v === "number" && Number.isFinite(v) ? String(v) : typeof v === "string" ? v : ""; return /^[A-Za-z0-9_-]{1,64}$/.test(s) && s !== "__proto__" && s !== "constructor" && s !== "prototype" ? s : null; } catch (_) { return null; } }
function isObj(v) { try { return !!v && typeof v === "object" && !Array.isArray(v); } catch (_) { return false; } }
function safeDateStr(v) { try { const s = safeStr(v, 32).slice(0, 10); if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return ""; const d = new Date(s + "T00:00:00Z"); return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s ? s : ""; } catch (_) { return ""; } }
function errMsg(e, fallback) { try { const d = e?.response?.data?.detail; return safeStr(d, 1000) || fallback; } catch (_) { return fallback; } }
function cleanRecords(raw) {
    const out = [], seen = new Set();
    if (!Array.isArray(raw)) return out;
    for (const r of raw.slice(0, 500)) { try {
        if (!isObj(r)) continue;
        const id = safeId(r.id); if (!id || seen.has(id)) continue;
        seen.add(id);
        out.push({ id, kind: Object.prototype.hasOwnProperty.call(KIND_LABELS, r.kind) ? r.kind : "other",
            title: safeStr(r.title, 500), date: safeDateStr(r.date),
            mileage_km: safeNum(r.mileage_km, 1e9) || null, cost: safeNum(r.cost) || null });
    } catch (_) {} }
    return out;
}
function cleanCar(raw) {
    try {
        if (!isObj(raw)) return null;
        const id = safeId(raw.id); if (!id) return null;
        const yearN = Math.floor(safeNum(raw.year, 2100));
        const documents = {};
        for (const k of Object.keys(DOC_LABELS)) {
            const doc = isObj(raw.documents) && isObj(raw.documents[k]) ? raw.documents[k] : {};
            documents[k] = { expiry: safeDateStr(doc.expiry) || null };
        }
        const reminders = [];
        for (const r of (Array.isArray(raw.reminders) ? raw.reminders : []).slice(0, 50)) { try {
            if (!isObj(r)) continue;
            reminders.push({ type: r.type === "document" ? "document" : "service",
                document: Object.prototype.hasOwnProperty.call(DOC_LABELS, r.document) ? r.document : "registration",
                status: r.status === "expired" ? "expired" : "soon", expiry: safeDateStr(r.expiry) });
        } catch (_) {} }
        const share = isObj(raw.share) ? raw.share : {};
        const token = safeStr(share.token, 512);
        return { id, brand: safeStr(raw.brand, 200), model: safeStr(raw.model, 200),
            trim: safeStr(raw.trim, 200), year: yearN >= 1900 ? yearN : null,
            mileage_km: safeNum(raw.mileage_km, 1e9) || null, documents, reminders,
            records: cleanRecords(raw.records),
            summary: { service_records_count: safeNum(isObj(raw.summary) ? raw.summary.service_records_count : 0, 1e9) },
            share: { enabled: share.enabled === true && !!token && !/[\s]/.test(token), token } };
    } catch (_) { return null; }
}
function cleanCars(raw) {
    const out = [], seen = new Set();
    if (!Array.isArray(raw)) return out;
    for (const it of raw.slice(0, 200)) { const c = cleanCar(it);
        if (c && !seen.has(c.id)) { seen.add(c.id); out.push(c); } }
    return out;
}
function cleanCatalog(raw) {
    const out = [], seen = new Set();
    if (!Array.isArray(raw)) return out;
    for (const e of raw.slice(0, 1000)) { try {
        if (!isObj(e)) continue;
        const key = safeStr(e.key, 200), label = safeStr(e.label, 300);
        if (!key || !label || key === "__proto__" || seen.has(key)) continue;
        seen.add(key); out.push({ key, label });
    } catch (_) {} }
    return out;
}

const inputCls = "w-full min-h-12 rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-sm font-arabic";

function useCatalog(params) {
    const [entries, setEntries] = useState([]);
    const key = JSON.stringify(params);
    useEffect(() => {
        let alive = true;
        let params = {};
        try { params = JSON.parse(key); } catch (_) { params = {}; }
        api.get("/meta/catalog/cars", { params: isObj(params) ? params : {} })
            .then((res) => { if (alive) { try { setEntries(cleanCatalog(res?.data?.entries)); } catch (_) { setEntries([]); } } })
            .catch(() => { if (alive) setEntries([]); });
        return () => { alive = false; };
    }, [key]);
    return entries;
}

function CarForm({ onSaved }) {
    const { tr: rawTr } = useI18n();
    const tr = useCallback((v) => { try { const r = rawTr(v); return typeof r === "string" ? safeStr(r, 2000) : v; } catch (_) { return v; } }, [rawTr]);
    const [form, setForm] = useState({ brand: "", model: "", trim: "", year: "", mileage_km: "", plate: "" });
    const brands = useCatalog({});
    const models = useCatalog(form.brand ? { brand: form.brand } : { brand: "__none__" });
    const trims = useCatalog(form.brand && form.model
        ? { brand: form.brand, model: form.model } : { brand: "__none__" });
    const years = Array.from({ length: new Date().getFullYear() + 1 - 1980 + 1 },
        (_, i) => String(new Date().getFullYear() + 1 - i));
    const set = (k) => (e) => { let v = ""; try { v = safeStr(e?.target?.value, 200); } catch (_) { v = ""; }
        // Cascade reset: a model/trim from the previous brand must
        // never survive a brand change (stale cross-brand car file).
        setForm((f) => k === "brand" ? { ...f, brand: v, model: "", trim: "" }
            : k === "model" ? { ...f, model: v, trim: "" }
            : { ...f, [k]: v }); };
    const busyRef = useRef(false);
    const submit = async () => {
        if (busyRef.current) return;
        const yearN = Math.floor(safeNum(form.year, 2100));
        const mileage = safeNum(form.mileage_km, 1e9);
        const brand = safeStr(form.brand, 200), model = safeStr(form.model, 200);
        if (!brand || !model) { toast.error(tr("تعذر إنشاء ملف السيارة")); return; }
        busyRef.current = true;
        try {
            await api.post("/users/me/cars", { payload: {
                brand, model, trim: safeStr(form.trim, 200),
                plate: safeStr(form.plate, 64),
                year: yearN >= 1900 ? yearN : null,
                mileage_km: mileage || null,
            }});
            toast.success(tr("تم إنشاء ملف السيارة"));
            onSaved();
        } catch (e) {
            toast.error(errMsg(e, tr("تعذر إنشاء ملف السيارة")));
        } finally { busyRef.current = false; }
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
                <select aria-label={tr("الفئة (اختياري)")} className={inputCls} value={form.trim} onChange={set("trim")} disabled={!form.model || trims.length === 0}>
                    <option value="">{tr("الفئة (اختياري)")}</option>
                    {trims.map((t) => <option key={t.key} value={t.key}>{t.label}</option>)}
                </select>
                <select aria-label={tr("سنة الصنع")} className={inputCls} value={form.year} onChange={set("year")}>
                    <option value="">{tr("سنة الصنع")}</option>
                    {years.map((y) => <option key={y} value={y}>{y}</option>)}
                </select>
                <input aria-label={tr("الممشى الحالي (كم)")} className={inputCls} placeholder={tr("الممشى الحالي (كم)")} inputMode="numeric" value={form.mileage_km} onChange={set("mileage_km")} />
                <input aria-label={tr("رقم اللوحة (خاص، لا يظهر أبدًا)")} className={inputCls} placeholder={tr("رقم اللوحة (خاص، لا يظهر أبدًا)")} value={form.plate} onChange={set("plate")} />
            </div>
            <button type="button" onClick={submit} disabled={!form.brand || !form.model} className="min-h-12 rounded-xl bg-[var(--primary)] text-[var(--on-primary)] font-arabic font-bold px-4 py-2 text-sm disabled:opacity-50">
                {tr("إنشاء الملف")}
            </button>
        </div>
    );
}

function CarCard({ car: summaryCar, onChanged }) {
    const { tr: rawTr } = useI18n();
    const tr = useCallback((v) => { try { const r = rawTr(v); return typeof r === "string" ? safeStr(r, 2000) : v; } catch (_) { return v; } }, [rawTr]);
    const navigate = useNavigate();
    const [open, setOpen] = useState(false);
    // Round16-D: the list endpoint returns SUMMARY cars (no
    // records, no share token, no plate/VIN). Records/share only
    // exist on the detail endpoint — fetch it on expand and render
    // from the merged detail, or the expanded card showed an empty
    // record list and a token-less share URL.
    const [detail, setDetail] = useState(null);
    const [detailLoading, setDetailLoading] = useState(false);
    const car = cleanCar(detail || summaryCar) || cleanCar(summaryCar) || { id: safeId(summaryCar?.id) || "", brand: "", model: "", trim: "", year: null, mileage_km: null, documents: {}, reminders: [], records: [], summary: { service_records_count: 0 }, share: { enabled: false, token: "" } };
    const [record, setRecord] = useState({ kind: "service", title: "", date: "", mileage_km: "", cost: "" });
    const [docs, setDocs] = useState(() => Object.fromEntries(
        Object.keys(DOC_LABELS).map((k) => [k, safeDateStr(isObj(summaryCar?.documents) && isObj(summaryCar.documents[k]) ? summaryCar.documents[k].expiry : "")])));
    const busyRef = useRef(false);
    const loadDetail = async () => {
        const cid = safeId(summaryCar?.id);
        if (!cid) return null;
        setDetailLoading(true);
        try {
            const res = await api.get(`/users/me/cars/${cid}`);
            const data = cleanCar(res?.data);
            if (!data || data.id !== cid) { toast.error(tr("حدث خطأ")); return null; }
            setDetail(data);
            setDocs(Object.fromEntries(Object.keys(DOC_LABELS).map(
                (k) => [k, data.documents[k]?.expiry || ""])));
            return data;
        } catch (e) {
            toast.error(errMsg(e, tr("حدث خطأ")));
            return null;
        } finally { setDetailLoading(false); }
    };
    const toggleOpen = () => {
        if (!open && !detail) loadDetail();
        setOpen(!open);
    };

    const call = async (fn, okMsg) => {
        if (busyRef.current || !safeId(car.id)) return;
        busyRef.current = true;
        try {
            await fn(); if (okMsg) toast.success(tr(okMsg));
            // Refresh the detail (records/share token) as well as
            // the summary list — the list alone cannot show them.
            if (open) await loadDetail();
            onChanged();
        }
        catch (e) { toast.error(errMsg(e, tr("حدث خطأ"))); }
        finally { busyRef.current = false; }
    };
    const sell = async () => {
        if (busyRef.current || !safeId(car.id)) return;
        busyRef.current = true;
        try {
            await api.post(`/users/me/cars/${car.id}/sell-draft`, { payload: {} });
            toast.success(tr("تم تجهيز مسودة إعلان من ملف سيارتك"));
            navigate("/post");
        } catch (e) { toast.error(errMsg(e, tr("حدث خطأ"))); }
        finally { busyRef.current = false; }
    };
    const shareUrl = car.share?.enabled
        ? `${window.location.origin}/car-report/${car.id}?token=${encodeURIComponent(car.share.token)}` : "";

    return (
        <div className="rounded-2xl border border-[var(--border)] p-4 space-y-3">
            <button type="button" className="w-full text-start flex items-center gap-3" onClick={toggleOpen}>
                <Car className="w-8 h-8 text-[var(--primary-text)]" />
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
                    <span className="rounded-full bg-[var(--warning)]/15 text-[var(--warning)] text-xs font-arabic font-bold px-2 py-1 flex items-center gap-1">
                        <BellRing className="w-4 h-4" />{car.reminders.length}
                    </span>
                )}
            </button>

            {car.reminders?.map((r, i) => (
                <p key={i} className="text-xs font-arabic font-bold text-[var(--warning)]">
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
                    <button type="button" className="min-h-11 rounded-xl border border-[var(--border)] font-arabic font-bold px-3 py-1.5 text-xs"
                        onClick={() => call(() => api.put(`/users/me/cars/${car.id}`, {
                            payload: { documents: Object.fromEntries(
                                Object.keys(DOC_LABELS).map((k) => [k, { expiry: safeDateStr(docs[k]) || null }])) },
                        }), "تم حفظ المستندات" /* i18n-data: tr() key */)}>
                        {tr("حفظ المستندات")}
                    </button>

                    {(() => { let ins = {}; try { const raw = carInsights(car); if (isObj(raw)) ins = { ageYears: safeNum(raw.ageYears, 200) || null, avgKmPerYear: safeNum(raw.avgKmPerYear, 1e9) || null, lastService: safeDateStr(raw.lastService) || safeStr(raw.lastService, 100) || null, totalRecordedCost: safeNum(raw.totalRecordedCost) || null }; } catch (_) { ins = {}; } return (
                    <div data-testid={`car-insights-${car.id}`} className="rounded-2xl bg-[var(--surface-elevated)] p-3 space-y-1">
                        <h3 className="font-arabic font-bold text-sm">{tr("رؤى سيارتي")}</h3>
                        {ins.ageYears && <p className="text-xs font-arabic">{tr("عمر السيارة")}: {ins.ageYears} {tr("سنة")}</p>}
                        {ins.avgKmPerYear && <p className="text-xs font-arabic">{tr("متوسط الممشى السنوي")}: {ins.avgKmPerYear.toLocaleString()} {tr("كم")}</p>}
                        {ins.lastService && <p className="text-xs font-arabic">{tr("آخر صيانة")}: {ins.lastService}</p>}
                        {ins.totalRecordedCost && <p className="text-xs font-arabic">{tr("إجمالي تكاليف السجلات")}: {ins.totalRecordedCost.toLocaleString()}</p>}
                        {!ins.ageYears && !ins.lastService && <p className="text-xs font-arabic text-[var(--text-muted)]">{tr("لا بيانات كافية بعد")}</p>}
                    </div>); })()}

                    <div className="space-y-2">
                        <h3 className="font-arabic font-bold text-sm flex items-center gap-2">
                            <Wrench className="w-4 h-4" />{tr("سجل السيارة")}
                        </h3>
                        {(car.records || []).map((r) => (
                            <div key={r.id} className="flex items-center gap-2 text-sm font-arabic border-b border-[var(--border)] pb-1">
                                <span className="rounded-full bg-[var(--surface-elevated)] px-2 py-0.5 text-xs font-bold">{tr(KIND_LABELS[r.kind] || r.kind)}</span>
                                <span className="flex-1">{r.title} <span className="text-[var(--text-muted)] text-xs">{r.date}{r.mileage_km ? ` · ${r.mileage_km.toLocaleString()} ${tr("كم")}` : ""}</span></span>
                                <button type="button" aria-label={tr("حذف")} onClick={() => call(
                                    () => api.delete(`/users/me/cars/${car.id}/records/${r.id}`))}>
                                    <Trash2 className="w-4 h-4 text-[var(--danger)]" />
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
                        <button type="button" className="min-h-11 rounded-xl bg-[var(--primary)] text-[var(--on-primary)] font-arabic font-bold px-3 py-1.5 text-xs"
                            onClick={() => call(() => api.post(`/users/me/cars/${car.id}/records`, {
                                payload: { kind: Object.prototype.hasOwnProperty.call(KIND_LABELS, record.kind) ? record.kind : "other",
                                    title: safeStr(record.title, 500), cost: safeNum(record.cost) || null,
                                    mileage_km: safeNum(record.mileage_km, 1e9) || null,
                                    date: safeDateStr(record.date) || null },
                            }), "تمت إضافة السجل" /* i18n-data: tr() key */)}>
                            {tr("إضافة سجل")}
                        </button>
                    </div>

                    <div className="flex flex-wrap gap-2">
                        <button type="button" onClick={sell} className="rounded-xl bg-[var(--success)] text-[var(--on-success)] font-arabic font-bold px-4 py-2 text-sm flex items-center gap-2">
                            <Tag className="w-4 h-4" />{tr("بيع هذه السيارة")}
                        </button>
                        <button type="button" className="rounded-xl border border-[var(--border)] font-arabic font-bold px-4 py-2 text-sm flex items-center gap-2"
                            onClick={() => call(() => api.put(`/users/me/cars/${car.id}/share`,
                                { enabled: !car.share?.enabled }))}>
                            <Share2 className="w-4 h-4" />
                            {car.share?.enabled ? tr("إيقاف مشاركة التقرير") : tr("مشاركة تقرير التاريخ")}
                        </button>
                        <button type="button" className="rounded-xl border border-[var(--danger)] text-[var(--danger)] font-arabic font-bold px-4 py-2 text-sm"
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
    const { tr: rawTr } = useI18n();
    const { user, loading: authLoading } = useAuth();
    const tr = useCallback((v) => { try { const r = rawTr(v); return typeof r === "string" ? safeStr(r, 2000) : v; } catch (_) { return v; } }, [rawTr]);
    const [cars, setCars] = useState([]);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState("");
    const loadGenRef = useRef(0);
    const load = useCallback(async () => {
        if (authLoading || !user) { setLoading(false); return; }
        const gen = ++loadGenRef.current;
        setLoading(true);
        try {
            const res = await api.get("/users/me/cars");
            if (gen !== loadGenRef.current) return;
            let cleaned = [];
            try { cleaned = cleanCars(res?.data?.cars); } catch (_) { cleaned = []; }
            setCars(cleaned); setError("");
        } catch (e) {
            if (gen !== loadGenRef.current) return;
            setError(errMsg(e, tr("تعذر تحميل البيانات")));
        } finally { if (gen === loadGenRef.current) setLoading(false); }
    }, [tr, user, authLoading]);
    useEffect(() => { load(); }, [load]);
    // Guest gate (defect-hunt 2026-12-31): mobile already gates this
    // screen; web showed the add-car form to guests and every submit
    // failed, next to a load error and an empty-state message.
    if (authLoading) return <main className="max-w-3xl mx-auto px-3 sm:px-6 py-6" role="status" aria-label={tr("جارٍ التحميل...")} data-testid="my-cars-skeleton"><Skeleton variant="list" lines={4} /></main>;
    if (!user) return (
        <main className="max-w-xl mx-auto px-4 py-16 text-center font-arabic-body" data-testid="my-cars-guest">
            <Car className="w-10 h-10 mx-auto mb-3 text-[var(--text-muted)]" />
            <h1 className="font-arabic font-black text-xl text-[var(--text)] mb-2">{tr("ملف سيارتي")}</h1>
            <p className="text-sm text-[var(--text-muted)] mb-5">{tr("سجل صيانة ومستندات سيارتك في مكان واحد، وتنبيه قبل انتهاء الاستمارة والفحص والتأمين، وبيع بضغطة واحدة بسجل يثق فيه المشتري")}</p>
            <Link to={`/login?returnTo=${encodeURIComponent("/my-cars")}`} data-testid="my-cars-guest-login-btn" className="inline-block bg-[var(--primary)] text-[var(--primary-fg)] px-6 py-2.5 rounded-full font-arabic font-bold text-sm">{tr("تسجيل الدخول")}</Link>
        </main>
    );
    return (
        <main className="max-w-3xl mx-auto p-4 space-y-4">
            <h1 className="font-arabic font-black text-xl flex items-center gap-2">
                <Car className="w-6 h-6 text-[var(--primary-text)]" />{tr("ملف سيارتي")}
            </h1>
            <p className="text-sm font-arabic text-[var(--text-muted)]">
                {tr("سجل صيانة ومستندات سيارتك في مكان واحد، وتنبيه قبل انتهاء الاستمارة والفحص والتأمين، وبيع بضغطة واحدة بسجل يثق فيه المشتري")}
            </p>
            {loading && <p className="font-arabic text-sm">{tr("جارٍ التحميل...")}</p>}
            {error && <p className="font-arabic text-sm text-[var(--danger)]">{error}</p>}
            {!loading && !error && cars.length === 0 && (
                <p className="font-arabic text-sm">{tr("لا توجد سيارات في ملفك بعد")}</p>
            )}
            {cars.map((car) => <CarCard key={car.id} car={car} onChanged={load} />)}
            <CarForm onSaved={load} />
            <Link to="/category/cars" className="text-sm font-arabic font-bold text-[var(--primary-text)] underline">
                {tr("تصفح السيارات المعروضة")}
            </Link>
        </main>
    );
}

export function CarReportPage() {
    const { tr: rawTr } = useI18n();
    const tr = useCallback((v) => { try { const r = rawTr(v); return typeof r === "string" ? safeStr(r, 2000) : v; } catch (_) { return v; } }, [rawTr]);
    const { carId } = useParams();
    const [params] = useSearchParams();
    const [report, setReport] = useState(null);
    const [error, setError] = useState("");
    useEffect(() => {
        let cancelled = false;
        const cid = safeId(carId);
        let token = "";
        try { token = safeStr(params.get("token") || "", 512); } catch (_) { token = ""; }
        if (!cid) { setError(tr("تقرير السيارة غير متاح")); return undefined; }
        api.get(`/cars/${cid}/report`, { params: { token } })
            .then((res) => { if (!cancelled) { const cleaned = cleanCar(res?.data);
                if (cleaned) setReport(cleaned); else setError(tr("تقرير السيارة غير متاح")); } })
            .catch(() => { if (!cancelled) setError(tr("تقرير السيارة غير متاح")); });
        return () => { cancelled = true; };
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
