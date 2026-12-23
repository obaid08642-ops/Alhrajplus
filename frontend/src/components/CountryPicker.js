import { useEffect, useState } from "react";
import { tr } from "@/contexts/I18nContext";
import { useCountry } from "@/contexts/CountryContext";
import { useEscapeKey } from "../hooks/useEscapeKey";
import { X, Globe } from "lucide-react";

/**
 * CountryPicker — global country selector modal.
 *
 * Opens on first visit (no country saved) OR when the user clicks the country
 * button in the TopBar via `openPicker()` from the context.
 *
 * Works for both anonymous and logged-in users. When logged in, the choice is
 * also synced to /users/me so push notifications / recommendations target the
 * right country.
 */
export default function CountryPicker() {
    const { COUNTRIES, country, setCountry, showPicker, dismissPicker } = useCountry();
    const [selected, setSelected] = useState(country || "");
    const [saving, setSaving] = useState(false);

    // Mounted once in App (renders null until showPicker), so the initial
    // useState captures the country at first mount — before detection may
    // resolve, and stale after the country changes elsewhere. Re-sync on
    // every open so Apply never silently reverts to an old selection.
    useEffect(() => {
        if (!showPicker) return;
        const valid = COUNTRIES.some(c => c.code === country);
        setSelected(valid ? country : "");
    }, [showPicker, country, COUNTRIES]);

    useEscapeKey(dismissPicker, showPicker);

    if (!showPicker) return null;

    const submit = async () => {
        setSaving(true);
        try {
            await setCountry(selected);
            dismissPicker();
        } finally {
            setSaving(false);
        }
    };

    return (
        <div
            data-testid="country-picker-modal"
            className="fixed inset-0 z-[100] bg-black/70 backdrop-blur-sm flex items-center justify-center p-4"
            onClick={(e) => { if (e.target === e.currentTarget) dismissPicker(); }}
        >
            <div role="dialog" aria-modal="true" aria-label={tr("اختر دولتك")} className="w-full max-w-md max-h-[92dvh] overflow-y-auto bg-[var(--surface)] rounded-3xl border border-[var(--border)] p-6 shadow-2xl relative">
                <button
                    data-testid="country-picker-close"
                    onClick={dismissPicker}
                    className="absolute top-3 left-3 w-10 h-10 rounded-full hover:bg-[var(--surface-elevated)] flex items-center justify-center text-[var(--text-muted)]"
                    aria-label={tr("إغلاق")}
                >
                    <X className="w-4 h-4" />
                </button>
                <div className="text-center mb-4">
                    <Globe className="w-12 h-12 mx-auto mb-2 text-[var(--primary)]" />
                    <h2 className="font-arabic font-bold text-xl text-[var(--text)] mb-1">{tr("اختر دولتك")}</h2>
                    <p className="font-arabic-body text-sm text-[var(--text-muted)]">{tr("لعرض الإعلانات المتاحة في بلدك")}</p>
                </div>

                <div className="grid grid-cols-2 gap-2 max-h-[50vh] overflow-y-auto pe-1 mb-4">
                    {COUNTRIES.map(c => (
                        <button
                            key={c.code}
                            data-testid={`country-opt-${c.code}`}
                            aria-pressed={selected === c.code}
                            onClick={() => setSelected(c.code)}
                            className={`flex items-center gap-2 p-3 rounded-xl border text-start transition-all ${
                                selected === c.code
                                    ? "border-[var(--primary)] bg-[var(--primary)]/10"
                                    : "border-[var(--border)] hover:border-[var(--primary)]/50 bg-[var(--surface-elevated)]"
                            }`}
                        >
                            <span className="text-2xl shrink-0" aria-hidden="true">{c.flag}</span>
                            <span className="font-arabic-body text-sm text-[var(--text)] flex-1 truncate">{c.name_ar}</span>
                        </button>
                    ))}
                </div>

                <button
                    data-testid="country-picker-submit"
                    onClick={submit}
                    disabled={saving || !selected}
                    className="w-full py-3 rounded-2xl bg-[var(--primary)] text-[var(--primary-fg)] font-bold font-arabic disabled:opacity-60"
                >
                    {saving ? tr("جاري الحفظ...") : tr("تطبيق")}
                </button>
            </div>
        </div>
    );
}
