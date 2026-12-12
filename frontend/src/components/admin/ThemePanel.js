import { useState, useEffect } from "react";
import api from "@/lib/api";
import { tr } from "@/contexts/I18nContext";

export default function ThemePanel() {
    const [theme, setTheme] = useState({});
    const [busy, setBusy] = useState(false);
    const [msg, setMsg] = useState("");
    useEffect(() => { api.get("/meta/theme").then(({ data }) => setTheme(data)); }, []);
    const save = async (e) => {
        e.preventDefault();
        setBusy(true); setMsg("");
        try {
            await api.post("/admin/theme", theme);
            setMsg(tr("تم الحفظ ✅ يرجى تحديث الصفحة لرؤية التغييرات"));
        } catch (_) { setMsg(tr("فشل الحفظ")); } finally { setBusy(false); }
    };
    return (
        <form onSubmit={save} className="bg-[var(--surface)] rounded-2xl p-5 border border-[var(--border)] space-y-4 max-w-2xl font-arabic-body">
            <h3 className="font-arabic font-bold text-lg text-[var(--text)]">{tr("تخصيص الهوية البصرية")}</h3>
            {msg && <div className="bg-[var(--primary)]/10 text-[var(--primary)] rounded-xl p-3 text-sm">{msg}</div>}
            <ColorField label={tr("اللون الأساسي")} value={theme.primary_color} onChange={(v) => setTheme({ ...theme, primary_color: v })} />
            <ColorField
                label={tr("لون شريط التنقل السفلي (اختياري — الافتراضي نفس اللون الأساسي)")}
                value={theme.nav_color || theme.primary_color}
                onChange={(v) => setTheme({ ...theme, nav_color: v })}
            />
            <ColorField label={tr("اللون الثانوي")} value={theme.secondary_color} onChange={(v) => setTheme({ ...theme, secondary_color: v })} />
            <ColorField label={tr("لون التمييز")} value={theme.accent_color} onChange={(v) => setTheme({ ...theme, accent_color: v })} />
            <div>
                <label className="block text-sm font-bold mb-1 text-[var(--text)]">{tr("اسم الموقع")}</label>
                <input aria-label={tr("اسم الموقع")} value={theme.site_name || ""} onChange={(e) => setTheme({ ...theme, site_name: e.target.value })} className="w-full bg-[var(--surface-elevated)] rounded-xl px-3 py-2 text-sm border border-[var(--border)] text-[var(--text)] outline-none" />
            </div>
            <div>
                <label className="block text-sm font-bold mb-1 text-[var(--text)]">{tr("شعار رئيسي")}</label>
                <input aria-label={tr("شعار رئيسي")} value={theme.tagline_ar || ""} onChange={(e) => setTheme({ ...theme, tagline_ar: e.target.value })} className="w-full bg-[var(--surface-elevated)] rounded-xl px-3 py-2 text-sm border border-[var(--border)] text-[var(--text)] outline-none" />
            </div>
            <button data-testid="save-theme-btn" disabled={busy} className="bg-[var(--primary)] text-[var(--primary-fg)] px-5 py-2 rounded-full font-arabic font-bold text-sm">{busy ? tr("جاري الحفظ...") : tr("حفظ")}</button>
        </form>
    );
}

function ColorField({ label, value, onChange }) {
    return (
        <div>
            <label className="block text-sm font-bold mb-1 text-[var(--text)]">{label}</label>
            <div className="flex items-center gap-2">
                <input aria-label={label} type="color" value={value || "#000000"} onChange={(e) => onChange(e.target.value)} className="w-12 h-10 rounded-xl border border-[var(--border)] cursor-pointer" />
                <input aria-label={label} value={value || ""} onChange={(e) => onChange(e.target.value)} className="flex-1 bg-[var(--surface-elevated)] rounded-xl px-3 py-2 text-sm border border-[var(--border)] text-[var(--text)] outline-none font-mono" />
            </div>
        </div>
    );
}
