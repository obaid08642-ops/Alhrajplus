import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { Icon } from "@/components/ui";
import { tr } from "@/contexts/I18nContext";
import useFocusTrap from "@/hooks/useFocusTrap";
import {
    SHORTCUTS, SHORTCUT_ROUTES, resolveShortcut,
} from "@/lib/keyboardShortcuts";

// Global web keyboard shortcuts (search / post / navigation / help).
// Disabled while typing or while a modal dialog is open (see
// lib/keyboardShortcuts). Discoverable three ways: the "?" key, the
// floating keyboard button (desktop only), and this help dialog.
// Mount once inside Layout in App.js (lazy chunk, off entry).
export default function KeyboardShortcuts() {
    const navigate = useNavigate();
    const [helpOpen, setHelpOpen] = useState(false);
    const trapRef = useFocusTrap(() => setHelpOpen(false), helpOpen);

    useEffect(() => {
        const onKey = (event) => {
            if (helpOpen && event.key === "Escape") {
                setHelpOpen(false);
                return;
            }
            const dialogOpen = helpOpen ||
                document.querySelector('[role="dialog"][aria-modal="true"]') !== null;
            const action = resolveShortcut(event, { dialogOpen });
            if (!action) return;
            event.preventDefault();
            if (action === "help") {
                setHelpOpen(true);
                return;
            }
            if (action === "search") {
                const input = document.querySelector(
                    '[data-testid="search-page-input"], ' +
                    '[data-testid="search-input"]');
                if (input) {
                    input.focus();
                    input.select?.();
                } else {
                    navigate("/search");
                }
                return;
            }
            const route = SHORTCUT_ROUTES[action];
            if (route) navigate(route);
        };
        document.addEventListener("keydown", onKey);
        return () => document.removeEventListener("keydown", onKey);
    }, [navigate, helpOpen]);

    return (
        <>
            <button
                type="button"
                data-testid="keyboard-shortcuts-btn"
                aria-label={tr("اختصارات لوحة المفاتيح")}
                title={tr("اختصارات لوحة المفاتيح")}
                className="hidden lg:inline-flex fixed bottom-6 start-6 z-[70] min-w-11 min-h-11 items-center justify-center rounded-full bg-[var(--surface)] border border-[var(--border)] text-[var(--text-muted)] shadow-lg hover:bg-[var(--surface-elevated)]"
                onClick={() => setHelpOpen(true)}
            >
                <Icon name="keyboard" aria-hidden="true" className="w-5 h-5" />
            </button>
            {helpOpen && (
                <div className="fixed inset-0 z-[90] flex items-center justify-center bg-[var(--media-overlay)] px-4 py-6">
                    <div
                        ref={trapRef}
                        role="dialog"
                        aria-modal="true"
                        aria-label={tr("اختصارات لوحة المفاتيح")}
                        data-testid="keyboard-shortcuts-dialog"
                        className="w-full max-w-md bg-[var(--surface)] rounded-3xl border border-[var(--border)] p-6 shadow-2xl"
                    >
                        <div className="flex items-center gap-3 mb-4">
                            <h2 className="flex-1 font-arabic font-bold text-lg text-[var(--text)]">
                                {tr("اختصارات لوحة المفاتيح")}
                            </h2>
                            <button
                                type="button"
                                data-testid="keyboard-shortcuts-close"
                                aria-label={tr("إغلاق")}
                                className="min-w-11 min-h-11 inline-flex items-center justify-center rounded-full text-[var(--text-muted)] hover:bg-[var(--surface-elevated)]"
                                onClick={() => setHelpOpen(false)}
                            >
                                <Icon name="close" aria-hidden="true" className="w-5 h-5" />
                            </button>
                        </div>
                        <ul className="space-y-2">
                            {SHORTCUTS.map((shortcut) => (
                                <li
                                    key={`${shortcut.keys}-${shortcut.action}`}
                                    className="flex items-center gap-3 text-sm font-arabic-body text-[var(--text)]"
                                >
                                    <kbd
                                        dir="ltr"
                                        className="min-w-14 text-center px-2 py-1 rounded-lg bg-[var(--surface-elevated)] border border-[var(--border)] font-bold text-xs"
                                    >
                                        {shortcut.keys}
                                    </kbd>
                                    <span>{tr(shortcut.labelAr)}</span>
                                </li>
                            ))}
                        </ul>
                        <p className="mt-4 text-xs text-[var(--text-muted)] font-arabic-body">
                            {tr("تعمل الاختصارات فقط عندما لا تكون تكتب في حقل نصي.")}
                        </p>
                    </div>
                </div>
            )}
        </>
    );
}
