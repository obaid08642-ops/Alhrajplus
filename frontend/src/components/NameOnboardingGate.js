import { useEffect, useRef, useState } from "react";
import { UserRound } from "lucide-react";
import api from "@/lib/api";
import { useAuth } from "@/contexts/AuthContext";
import { tr } from "@/contexts/I18nContext";
import { needsDisplayName, validateDisplayName } from "@/lib/displayNameGate";
import useFocusTrap from "@/hooks/useFocusTrap";

// New-user name onboarding. Email-OTP and some social signups create
// the account with an empty display_name and nothing ever asked for
// it, leaving the user nameless in chat, calls and listings with no
// way to fix it. This gate asks once per session (dismissible, never
// blocks browsing) and saves through the existing PUT /auth/me.
// Mount once inside Layout in App.js. Identity/colors unchanged:
// existing --primary/--surface/--text tokens only.
const SKIP_KEY = "shaary_name_gate_skipped";

export default function NameOnboardingGate() {
  const { user, loading, updateUser } = useAuth();
  const [value, setValue] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [skipped, setSkipped] = useState(() => {
    try { return sessionStorage.getItem(SKIP_KEY) === "1"; } catch (_) { return false; }
  });
  const inputRef = useRef(null);
  const open = !loading && !skipped && needsDisplayName(user);

  useEffect(() => {
    if (open && inputRef.current) inputRef.current.focus();
  }, [open]);

  const skip = () => {
    try { sessionStorage.setItem(SKIP_KEY, "1"); } catch (_) {}
    setSkipped(true);
  };
  const trapRef = useFocusTrap(skip, open);

  if (!open) return null;

  const save = async (e) => {
    e.preventDefault();
    if (busy) return;
    const verdict = validateDisplayName(value);
    if (!verdict.ok) { setError(tr(verdict.error)); return; }
    setBusy(true);
    setError("");
    try {
      await api.put("/auth/me", { name: verdict.name });
      updateUser({ name: verdict.name, display_name: verdict.name });
    } catch (_) {
      setError(tr("تعذر حفظ الاسم، حاول مرة أخرى"));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 z-[90] flex items-end sm:items-center justify-center bg-[var(--media-overlay)] px-4 py-6">
      <form
        ref={trapRef}
        onSubmit={save}
        role="dialog"
        aria-modal="true"
        aria-labelledby="name-gate-title"
        data-testid="name-onboarding-gate"
        className="shaary-sheet-enter w-full max-w-md bg-[var(--surface)] rounded-t-3xl sm:rounded-3xl border border-[var(--border)] p-6 shadow-2xl"
      >
        <div className="flex items-center gap-3 mb-2">
          <span className="w-11 h-11 rounded-full bg-[var(--primary)] text-[var(--primary-fg)] flex items-center justify-center shrink-0">
            <UserRound aria-hidden="true" className="w-5 h-5" />
          </span>
          <h2 id="name-gate-title" className="font-arabic font-black text-lg text-[var(--text)]">
            {tr("ما اسمك؟")}
          </h2>
        </div>
        <p className="text-sm text-[var(--text-muted)] font-arabic-body mb-4">
          {tr("سيظهر اسمك للبائعين والمشترين في المحادثات والمكالمات وإعلاناتك، وبدونه لن يعرف الطرف الآخر من يراسله.")}
        </p>
        <label htmlFor="name-gate-input" className="block text-xs font-arabic font-bold text-[var(--text)] mb-1">
          {tr("الاسم الكامل")}
        </label>
        <input
          ref={inputRef}
          id="name-gate-input"
          data-testid="name-gate-input"
          name="name"
          autoComplete="name"
          maxLength={80}
          value={value}
          onChange={(e) => setValue(e.target.value)}
          placeholder={tr("مثال: محمد العتيبي")}
          aria-invalid={error ? "true" : undefined}
          aria-describedby={error ? "name-gate-error" : undefined}
          className="w-full bg-[var(--surface-elevated)] rounded-xl border border-[var(--border)] px-3 py-3 text-sm text-[var(--text)] outline-none focus:border-[var(--primary)] font-arabic-body"
        />
        {error && (
          <p id="name-gate-error" role="alert" data-testid="name-gate-error"
             className="text-sm text-[var(--danger)] font-arabic-body mt-2">
            {error}
          </p>
        )}
        <button
          type="submit"
          data-testid="name-gate-save"
          disabled={busy}
          className="w-full mt-4 bg-[var(--primary)] text-[var(--primary-fg)] py-3 rounded-xl font-bold text-sm font-arabic disabled:opacity-50 min-h-12"
        >
          {busy ? tr("جاري التحميل...") : tr("حفظ")}
        </button>
        <button
          type="button"
          data-testid="name-gate-skip"
          onClick={skip}
          className="w-full mt-2 py-2.5 rounded-xl font-bold text-sm font-arabic text-[var(--text-muted)] min-h-12"
        >
          {tr("لاحقًا")}
        </button>
      </form>
    </div>
  );
}
