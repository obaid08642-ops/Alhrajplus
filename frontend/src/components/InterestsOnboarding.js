import { useEffect, useState } from "react";
import { Icon } from "@/components/ui";
import api from "@/lib/api";
import { useAuth } from "@/contexts/AuthContext";
import { useCountry } from "@/contexts/CountryContext";
import { useI18n, tr } from "@/contexts/I18nContext";
import { getAnalyticsConsent } from "@/lib/analytics";
import {
    INTERESTS_MAX, cleanInterestSlugs, readGuestInterests,
    writeGuestInterests, markInterestsPickerDone,
    shouldShowInterestsPicker, interestsPickerDone,
} from "@/lib/interests";

// Onboarding interest picker: shown once (dismissible, never blocks
// browsing), picks feed the free recommendation ranking only — they
// are NOT category follows and subscribe to no alerts. Guests keep
// picks on-device per country; signed-in users persist them on the
// account. Mount once inside Layout in App.js (lazy chunk).
export default function InterestsOnboarding() {
    const { user, loading } = useAuth();
    const { country } = useCountry();
    const { lang } = useI18n();
    const cc = typeof country === "string" ? country : country?.code || "";
    const [categories, setCategories] = useState([]);
    const [accountSlugs, setAccountSlugs] = useState(null);
    const [selected, setSelected] = useState([]);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState("");
    const [dismissed, setDismissed] = useState(false);

    const storage = typeof window !== "undefined"
        ? window.localStorage : null;
    // Sequence after the cookie-consent banner: both anchored to the
    // same bottom spot, and this card (higher z) covered consent on
    // first visit, making consent unanswerable.
    const [consentDecided, setConsentDecided] = useState(
        () => getAnalyticsConsent() !== null);
    useEffect(() => {
        const onConsent = () => setConsentDecided(true);
        window.addEventListener("hp-analytics-consent", onConsent);
        return () => window.removeEventListener("hp-analytics-consent", onConsent);
    }, []);
    const open = consentDecided && !loading && !dismissed && shouldShowInterestsPicker({
        storage, country: cc, user: user || null, accountSlugs,
    });

    useEffect(() => {
        if (!cc || loading) return undefined;
        let cancelled = false;
        if (user && !interestsPickerDone(storage, cc)) {
            api.get("/users/me/interests")
                .then(({ data }) => {
                    if (!cancelled) {
                        setAccountSlugs(cleanInterestSlugs(
                            data?.category_slugs));
                    }
                })
                .catch(() => { /* keep null: a failed fetch is not "no interests" */ });
        } else {
            setAccountSlugs(null);
        }
        return () => { cancelled = true; };
    }, [cc, user, loading, storage]);

    useEffect(() => {
        if (!open || categories.length) return undefined;
        let cancelled = false;
        api.get("/meta/categories", { params: { lang, view: "summary" } })
            .then(({ data }) => {
                if (cancelled) return;
                const items = Array.isArray(data?.items) ? data.items
                    : Array.isArray(data) ? data : [];
                setCategories(items
                    .filter((c) => c && typeof c.key === "string" &&
                        c.key !== "all")
                    .slice(0, 24));
            })
            .catch(() => { if (!cancelled) setCategories([]); });
        return () => { cancelled = true; };
    }, [open, categories.length, lang]);

    if (!open || !categories.length) return null;

    const skip = () => {
        markInterestsPickerDone(storage, cc);
        setDismissed(true);
    };
    const toggle = (slug) => {
        setSelected((prev) => (prev.includes(slug)
            ? prev.filter((s) => s !== slug)
            : prev.length >= INTERESTS_MAX ? prev : [...prev, slug]));
    };
    const save = async () => {
        if (busy || !selected.length) return;
        setBusy(true);
        setError("");
        try {
            if (user) {
                await api.put("/users/me/interests",
                    { category_slugs: selected });
                setAccountSlugs(selected);
            } else {
                writeGuestInterests(storage, cc, selected);
            }
            markInterestsPickerDone(storage, cc);
            setDismissed(true);
            // Let the recommended rail pick the new interests up.
            try {
                window.dispatchEvent(new CustomEvent(
                    "shaary:interests-changed"));
            } catch (_) { /* older browser: next visit still applies */ }
        } catch (_) {
            setError(tr("تعذر حفظ اهتماماتك، حاول مرة أخرى"));
        } finally {
            setBusy(false);
        }
    };

    return (
        <div
            role="dialog"
            aria-label={tr("ما الذي يهمك؟")}
            data-testid="interests-onboarding"
            className="fixed inset-x-3 bottom-[calc(124px+env(safe-area-inset-bottom))] lg:bottom-6 z-[80] mx-auto max-w-xl bg-[var(--surface)] rounded-3xl border border-[var(--border)] p-5 shadow-2xl"
        >
            <div className="flex items-start gap-3 mb-2">
                <span className="w-11 h-11 rounded-full bg-[var(--primary)] text-[var(--primary-fg)] flex items-center justify-center shrink-0">
                    <Icon name="sparkles" aria-hidden="true" className="w-5 h-5" />
                </span>
                <div className="flex-1 min-w-0">
                    <h2 className="font-arabic font-black text-lg text-[var(--text)]">
                        {tr("ما الذي يهمك؟")}
                    </h2>
                    <p className="text-sm text-[var(--text-muted)] font-arabic-body">
                        {tr("اختر فئاتك المفضلة وسنرتب لك المقترحات بناءً عليها. لن تصلك تنبيهات بسبب هذا الاختيار.")}
                    </p>
                </div>
                <button
                    type="button"
                    onClick={skip}
                    data-testid="interests-skip-x"
                    aria-label={tr("تخطي")}
                    className="min-w-11 min-h-11 inline-flex items-center justify-center rounded-full text-[var(--text-muted)] hover:bg-[var(--surface-elevated)]"
                >
                    <Icon name="close" aria-hidden="true" className="w-5 h-5" />
                </button>
            </div>
            <div className="flex flex-wrap gap-2 my-4">
                {categories.map((cat) => {
                    const active = selected.includes(cat.key);
                    return (
                        <button
                            key={cat.key}
                            type="button"
                            data-testid={`interest-chip-${cat.key}`}
                            aria-pressed={active}
                            className={`min-h-11 px-4 rounded-full border text-sm font-arabic font-bold hover:opacity-90 ${active
                                ? "bg-[var(--primary)] text-[var(--primary-fg)] border-[var(--primary)]"
                                : "bg-[var(--surface-elevated)] text-[var(--text)] border-[var(--border)]"}`}
                            onClick={() => toggle(cat.key)}
                        >
                            {cat.name || cat.name_ar || cat.key}
                        </button>
                    );
                })}
            </div>
            {error && (
                <p role="alert" className="text-sm text-[var(--danger)] font-arabic-body mb-3">
                    {error}
                </p>
            )}
            <div className="flex gap-2">
                <button
                    type="button"
                    onClick={skip}
                    data-testid="interests-skip"
                    className="min-h-12 px-5 rounded-full border-2 border-[var(--border-strong)] bg-[var(--surface)] text-[var(--text)] font-arabic font-bold text-sm hover:bg-[var(--surface-elevated)]"
                >
                    {tr("تخطي")}
                </button>
                <button
                    type="button"
                    onClick={save}
                    disabled={busy || !selected.length}
                    data-testid="interests-save"
                    className="flex-1 min-h-12 px-5 rounded-full bg-[var(--primary)] text-[var(--on-primary)] font-arabic font-bold text-sm disabled:opacity-50 hover:bg-[var(--primary-hover)]"
                >
                    {busy ? tr("جاري التحميل...") : tr("حفظ اهتماماتي")}
                </button>
            </div>
        </div>
    );
}
