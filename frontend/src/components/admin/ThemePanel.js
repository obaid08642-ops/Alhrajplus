import { useState, useEffect, useRef } from "react";
import api, { clearSemiStaticCache } from "@/lib/api";
import { tr } from "@/contexts/I18nContext";
import AdminLoadError from "@/components/admin/AdminLoadError";

const cleanText = (v, max) => (typeof v === "string"
    ? v.replace(/[\u0000-\u001F\u007F\u200B-\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/g, "").slice(0, max)
    : "");
const safeColor = (v, fallback) => (typeof v === "string" && /^#[0-9a-fA-F]{6}$/.test(v.trim())
    ? v.trim().toLowerCase() : fallback);
// Identity defaults live in the token file, not as hex literals here
// (batch-5 sweep): resolve the CSS variable the identity defines.
const tokenColor = (name) => {
    try {
        const v = getComputedStyle(document.documentElement)
            .getPropertyValue(name).trim();
        if (/^#[0-9a-fA-F]{6}$/.test(v)) return v.toLowerCase();
    } catch (_) { /* no DOM/computed style: named fallback below */ }
    return "black";
};
// Identity defaults (seed DEFAULT_THEME): a var() fallback is not a
// color value -- the color input rendered black, the text input
// showed a truncated "var(--b", and saving posted the var() string.
// Nav/secondary have no fields: clients deliberately ignore both
// (theme-aware identity tokens; see ThemeContext), so offering the
// controls promised a recolor that never happened.
const safeTheme = (data) => {
    const t = data && typeof data === "object" && !Array.isArray(data) ? data : {};
    const primary = safeColor(t.primary_color, tokenColor("--primary"));
    return {
        primary_color: primary,
        nav_color: safeColor(t.nav_color, primary),
        secondary_color: safeColor(t.secondary_color, tokenColor("--brand-black")),
        accent_color: safeColor(t.accent_color, tokenColor("--accent")),
        site_name: cleanText(t.site_name, 80),
        tagline_ar: cleanText(t.tagline_ar, 160),
    };
};

export default function ThemePanel() {
    const [theme, setTheme] = useState(() => safeTheme(null));
    const [busy, setBusy] = useState(false);
    const [msg, setMsg] = useState("");
    const [loadError, setLoadError] = useState("");
    const [loaded, setLoaded] = useState(false);
    const [reloadTick, setReloadTick] = useState(0);
    const busyRef = useRef(false);
    useEffect(() => {
        let cancelled = false;
        setLoadError("");
        api.get("/meta/theme", { semiStatic: "refresh" })
            .then(({ data }) => { if (!cancelled) { setTheme(safeTheme(data)); setLoaded(true); } })
            .catch(() => { if (!cancelled) setLoadError(tr("تعذر تحميل البيانات")); });
        return () => { cancelled = true; };
    }, [reloadTick]);
    const patch = (key, value) => setTheme((prev) => ({ ...prev, [key]: value }));
    const save = async (e) => {
        e.preventDefault();
        if (busyRef.current || !loaded) return;
        busyRef.current = true;
        setBusy(true); setMsg("");
        try {
            await api.post("/admin/theme", safeTheme(theme));
            // The public theme read is semi-static cached: drop it
            // so the next mount/reload shows the saved theme.
            clearSemiStaticCache();
            setMsg(tr("تم الحفظ يرجى تحديث الصفحة لرؤية التغييرات"));
        } catch (_) { setMsg(tr("فشل الحفظ")); } finally { busyRef.current = false; setBusy(false); }
    };
    return (
        <form onSubmit={save} className="bg-[var(--surface)] rounded-2xl p-5 border border-[var(--border)] space-y-4 max-w-2xl font-arabic-body">
            <h3 className="font-arabic font-bold text-lg text-[var(--text)]">{tr("تخصيص الهوية البصرية")}</h3>
            {msg && <div role="status" className="bg-[var(--primary)]/10 text-[var(--primary-text)] rounded-xl p-3 text-sm">{msg}</div>}
            {loadError && <AdminLoadError message={loadError} onRetry={() => setReloadTick((t) => t + 1)} testId="theme-load-error" />}
            <ColorField label={tr("اللون الأساسي")} value={theme.primary_color} onChange={(v) => patch("primary_color", v)} />
            <ColorField label={tr("لون التمييز")} value={theme.accent_color} onChange={(v) => patch("accent_color", v)} />
            <div>
                <label className="block text-sm font-bold mb-1 text-[var(--text)]">{tr("اسم الموقع")}</label>
                <input aria-label={tr("اسم الموقع")} maxLength={80} value={theme.site_name || ""} onChange={(e) => patch("site_name", cleanText(e.target.value, 80))} className="w-full min-h-[48px] bg-[var(--surface-elevated)] rounded-xl px-3 py-2 text-sm border border-[var(--border)] text-[var(--text)] outline-none focus-visible:ring-2 focus-visible:ring-[var(--primary)]" />
            </div>
            <div>
                <label className="block text-sm font-bold mb-1 text-[var(--text)]">{tr("شعار رئيسي")}</label>
                <input aria-label={tr("شعار رئيسي")} maxLength={160} value={theme.tagline_ar || ""} onChange={(e) => patch("tagline_ar", cleanText(e.target.value, 160))} className="w-full min-h-[48px] bg-[var(--surface-elevated)] rounded-xl px-3 py-2 text-sm border border-[var(--border)] text-[var(--text)] outline-none focus-visible:ring-2 focus-visible:ring-[var(--primary)]" />
            </div>
            <button type="submit" data-testid="save-theme-btn" disabled={busy || !loaded} aria-busy={busy} className="min-h-[48px] bg-[var(--primary)] text-[var(--primary-fg)] px-5 py-2 rounded-full font-arabic font-bold text-sm disabled:opacity-50 focus-visible:ring-2 focus-visible:ring-[var(--primary)]">{busy ? tr("جاري الحفظ...") : tr("حفظ")}</button>
        </form>
    );
}

function ColorField({ label, value, onChange }) {
    const safe = safeColor(value, tokenColor("--brand-black"));
    return (
        <div>
            <label className="block text-sm font-bold mb-1 text-[var(--text)]">{label}</label>
            <div className="flex items-center gap-2">
                <input aria-label={label} type="color" value={safe} onChange={(e) => onChange(safeColor(e.target.value, safe))} className="w-12 h-12 min-h-[48px] rounded-xl border border-[var(--border)] cursor-pointer focus-visible:ring-2 focus-visible:ring-[var(--primary)]" />
                <input aria-label={label} maxLength={7} value={typeof value === "string" ? value.slice(0, 7) : ""} onChange={(e) => onChange(cleanText(e.target.value, 7))} className="flex-1 min-h-[48px] bg-[var(--surface-elevated)] rounded-xl px-3 py-2 text-sm border border-[var(--border)] text-[var(--text)] outline-none font-mono focus-visible:ring-2 focus-visible:ring-[var(--primary)]" />
            </div>
        </div>
    );
}
