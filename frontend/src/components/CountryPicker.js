import { useEffect, useState } from "react";
import { tr, useI18n } from "@/contexts/I18nContext";
import useFocusTrap from "../hooks/useFocusTrap";
import { useCountry } from "@/contexts/CountryContext";
import { useEscapeKey } from "../hooks/useEscapeKey";
import { Icon } from "../components/ui";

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
// useFocusTrap reads ref.current once on mount, and this picker is
// mounted once in App while closed (renders null) — wiring the trap in
// the always-mounted component would capture a null root and never
// activate. The wrapper mounts the dialog subtree only while open, so
// the trap, initial focus and focus-restore all engage per opening.
export default function CountryPicker() {
    const { showPicker } = useCountry();
    if (!showPicker) return null;
    return <CountryPickerDialog />;
}

function CountryPickerDialog() {
    const { COUNTRIES, country, setCountry, showPicker, dismissPicker } = useCountry();
    const { lang } = useI18n();
    const dialogRef = useFocusTrap();
    const [selected, setSelected] = useState(country || "");
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState("");
    // COUNTRIES is context data: one malformed entry (null, object code,
    // object name) must not crash the modal or render "[object Object]".
    const safeCountries = (Array.isArray(COUNTRIES) ? COUNTRIES : []).filter((c) =>
        c && typeof c === "object" && typeof c.code === "string"
        && /^[A-Za-z]{2,3}$/.test(c.code)
        && (typeof c.name_ar === "string" || typeof c.name_en === "string"));

    // Mounted once in App (renders null until showPicker), so the initial
    // useState captures the country at first mount — before detection may
    // resolve, and stale after the country changes elsewhere. Re-sync on
    // every open so Apply never silently reverts to an old selection.
    useEffect(() => {
        if (!showPicker) return;
        const valid = safeCountries.some(c => c.code === country);
        setSelected(valid ? country : "");
    }, [showPicker, country]); // eslint-disable-line react-hooks/exhaustive-deps

    useEscapeKey(dismissPicker, showPicker);

    if (!showPicker) return null;

    const submit = async (codeArg) => {
        const chosen = typeof codeArg === "string" ? codeArg : selected;
        // A rejected save used to escape as an unhandled rejection with
        // the modal silently staying open; surface it and keep the
        // selection so the user can retry. Guard double-submit too:
        // `disabled` alone does not stop a queued second click handler.
        if (saving || !safeCountries.some((c) => c.code === chosen)) return;
        setSaving(true);
        setError("");
        try {
            await setCountry(chosen);
            dismissPicker();
        } catch (_) {
            setError(tr("تعذر حفظ التفضيل — حاول مجدداً"));
        } finally {
            setSaving(false);
        }
    };

    return (
        <div role="presentation"
            data-testid="country-picker-modal"
            className="fixed inset-0 z-[100] bg-[var(--media-overlay)] backdrop-blur-sm flex items-center justify-center p-4"
            onClick={(e) => { if (e.target === e.currentTarget) dismissPicker(); }}
        >
            <div ref={dialogRef} role="dialog" aria-modal="true" aria-label={tr("اختر دولتك")} className="w-full max-w-md max-h-[92dvh] overflow-y-auto bg-[var(--surface)] rounded-3xl border border-[var(--border)] p-6 shadow-2xl relative">
                <button
                    type="button"
                    data-testid="country-picker-close"
                    onClick={dismissPicker}
                    className="absolute top-3 left-3 w-12 h-12 rounded-full hover:bg-[var(--surface-elevated)] flex items-center justify-center text-[var(--text-muted)]"
                    aria-label={tr("إغلاق")}
                >
                    <Icon name="close" className="w-4 h-4" />
                </button>
                <div className="text-center mb-4">
                    <Icon name="globe" className="w-12 h-12 mx-auto mb-2 text-[var(--primary-text)]" />
                    <h2 className="font-arabic font-bold text-xl text-[var(--text)] mb-1">{tr("اختر دولتك")}</h2>
                    <p className="font-arabic-body text-sm text-[var(--text-muted)]">{tr("لعرض الإعلانات المتاحة في بلدك")}</p>
                </div>

                <div className="grid grid-cols-2 gap-2 max-h-[50vh] overflow-y-auto pe-1 mb-4">
                    {safeCountries.map(c => (
                        <button
                            type="button"
                            key={c.code}
                            data-testid={`country-opt-${c.code}`}
                            aria-pressed={selected === c.code}
                            onClick={() => { setSelected(c.code); submit(c.code); }}
                            className={`flex items-center gap-2 p-3 rounded-xl border text-start transition-all ${
                                selected === c.code
                                    ? "border-[var(--primary)] bg-[var(--primary)]/10"
                                    : "border-[var(--border)] hover:border-[var(--primary)]/50 bg-[var(--surface-elevated)]"
                            }`}
                        >
                            <span className="text-2xl shrink-0" aria-hidden="true">{typeof c.flag === "string" ? c.flag.slice(0, 8) : ""}</span>
                            <span className="font-arabic-body text-sm text-[var(--text)] flex-1 truncate">{(lang === "ar" ? (c.name_ar || c.name_en) : (c.name_en || c.name_ar)).slice(0, 80)}</span>
                        </button>
                    ))}
                </div>

                {error && <p role="alert" className="mb-3 text-center text-sm font-arabic-body text-[var(--danger)]">{error}</p>}
                <button
                    type="button"
                    data-testid="country-picker-submit"
                    onClick={() => submit()}
                    disabled={saving || !selected}
                    className="w-full py-3 rounded-2xl bg-[var(--primary)] text-[var(--primary-fg)] font-bold font-arabic disabled:opacity-60"
                >
                    {saving ? tr("جاري الحفظ...") : tr("تطبيق")}
                </button>
            </div>
        </div>
    );
}
