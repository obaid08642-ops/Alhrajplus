import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import api from "@/lib/api";
import { useI18n } from "@/contexts/I18nContext";
import { confirmDialog } from "@/lib/appDialog";

// S17 employer profile, wired to GET/PUT/DELETE /users/me/employer
// (backend existed with no UI). Honest labelling: this is the
// employer's own declared company card -- saving it never creates a
// "verified company" badge.
const FIELDS = [
    ["company_name", "اسم الشركة", 120, true], // i18n-data: label key, translated at render via tr()/t()
    ["sector", "القطاع", 80, false], // i18n-data: label key, translated at render via tr()/t()
    ["employer_type", "نوع جهة التوظيف", 40, false], // i18n-data: label key, translated at render via tr()/t()
    ["company_size", "حجم الشركة", 40, false], // i18n-data: label key, translated at render via tr()/t()
    ["logo_url", "رابط الشعار", 2048, false], // i18n-data: label key, translated at render via tr()/t()
];

export default function EmployerProfilePanel() {
    const { tr } = useI18n();
    const [form, setForm] = useState(null);
    const [busy, setBusy] = useState(false);
    const [loaded, setLoaded] = useState(false);

    const load = useCallback(async () => {
        try {
            const { data } = await api.get("/users/me/employer");
            const p = data && typeof data === "object" ? data : {};
            setForm({
                company_name: p.company_name || "",
                about: p.about || "",
                employer_type: p.employer_type || "",
                company_size: p.company_size || "",
                sector: p.sector || "",
                logo_url: p.logo_url || "",
                city_id: p.city_id || "",
            });
        } catch (_) {
            setForm({
                company_name: "", about: "", employer_type: "",
                company_size: "", sector: "", logo_url: "", city_id: "",
            });
        } finally { setLoaded(true); }
    }, []);
    useEffect(() => { load(); }, [load]);

    if (!loaded || !form) return null;

    const save = async (e) => {
        e.preventDefault();
        if (form.company_name.trim().length < 2) {
            toast.error(tr("أدخل اسم الشركة"));
            return;
        }
        setBusy(true);
        try {
            await api.put("/users/me/employer", {
                company_name: form.company_name.trim(),
                about: form.about.slice(0, 2000),
                employer_type: form.employer_type.trim() || null,
                company_size: form.company_size.trim() || null,
                sector: form.sector.trim() || null,
                logo_url: form.logo_url.trim() || null,
                city_id: form.city_id || null,
            });
            toast.success(tr("تم حفظ ملف صاحب العمل"));
            load();
        } catch (_) {
            toast.error(tr("تعذر حفظ ملف صاحب العمل"));
        } finally { setBusy(false); }
    };

    const remove = async () => {
        if (!await confirmDialog(tr("حذف ملف صاحب العمل؟ لن تُحذف إعلانات الوظائف المنشورة."))) return;
        setBusy(true);
        try {
            await api.delete("/users/me/employer");
            toast.success(tr("تم حذف ملف صاحب العمل"));
            load();
        } catch (_) {
            toast.error(tr("تعذر حذف ملف صاحب العمل"));
        } finally { setBusy(false); }
    };

    const inputCls = "w-full min-h-12 bg-[var(--surface-elevated)] rounded-xl px-3 py-2.5 text-sm border border-[var(--border)] text-[var(--text)] outline-none focus:border-[var(--primary)] font-arabic-body";
    return (
        <section data-testid="employer-profile-panel"
            className="mb-6 rounded-3xl border border-[var(--border)] bg-[var(--surface)] p-4 sm:p-6">
            <h2 className="font-arabic font-black text-lg text-[var(--text)]">{tr("ملف صاحب العمل")}</h2>
            <p className="text-xs text-[var(--text-muted)] font-arabic-body mt-1 mb-4">
                {tr("بطاقة شركتك كما تعلنها أنت، وتظهر مع إعلانات الوظائف. الحفظ لا يعني توثيقاً من المنصة.")}
            </p>
            <form onSubmit={save} className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                {FIELDS.map(([key, label, max, required]) => (
                    <label key={key} className="block">
                        <span className="block text-xs font-bold text-[var(--text)] mb-1 font-arabic">{tr(label)}{required ? " *" : ""}</span>
                        <input data-testid={`employer-${key}`} value={form[key]} maxLength={max}
                            onChange={(e) => setForm({ ...form, [key]: e.target.value.slice(0, max) })}
                            className={inputCls} />
                    </label>
                ))}
                <label className="block sm:col-span-2">
                    <span className="block text-xs font-bold text-[var(--text)] mb-1 font-arabic">{tr("نبذة عن الشركة")}</span>
                    <textarea data-testid="employer-about" value={form.about} rows={3} maxLength={2000}
                        onChange={(e) => setForm({ ...form, about: e.target.value.slice(0, 2000) })}
                        className={inputCls} />
                </label>
                <div className="sm:col-span-2 flex flex-wrap gap-2">
                    <button type="submit" data-testid="employer-save" disabled={busy}
                        className="bg-[var(--primary)] text-[var(--primary-fg)] rounded-xl px-5 py-2.5 font-arabic font-bold text-sm disabled:opacity-50">
                        {busy ? tr("جارٍ الحفظ...") : tr("حفظ الملف")}
                    </button>
                    <button type="button" data-testid="employer-delete" disabled={busy} onClick={remove}
                        className="rounded-xl px-5 py-2.5 font-arabic font-bold text-sm bg-[var(--danger)]/10 text-[var(--danger)] disabled:opacity-50">
                        {tr("حذف الملف")}
                    </button>
                </div>
            </form>
        </section>
    );
}
