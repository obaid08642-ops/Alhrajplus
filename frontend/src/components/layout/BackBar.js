import { useLocation, useNavigate } from "react-router-dom";
import { Icon } from "@/components/ui";
import { tr, useI18n } from "@/contexts/I18nContext";

const HOME_PATHS = new Set(["/", "/sa", "/ae", "/kw", "/qa", "/bh", "/om", "/eg"]);

/**
 * Universal back affordance (owner report 2026-12-31: screens with
 * neither bottom navigation nor a back button). Rendered by Layout on
 * every non-home route and standalone on non-Layout routes (auth,
 * download, admin). History back when this tab has somewhere to go
 * back to; a deep-linked first page goes home instead of exiting.
 */
export default function BackBar() {
    const navigate = useNavigate();
    const location = useLocation();
    const { isRTL } = useI18n();
    if (HOME_PATHS.has(location.pathname)) return null;
    const goBack = () => {
        const idx = typeof window !== "undefined"
            ? window.history?.state?.idx : null;
        if (typeof idx === "number" && idx > 0) navigate(-1);
        else navigate("/");
    };
    return (
        <div className="mx-auto w-full max-w-7xl px-4 pt-3" dir={isRTL ? "rtl" : "ltr"}>
            <button type="button" onClick={goBack} data-testid="global-back-btn"
                aria-label={tr("العودة")}
                className="inline-flex min-h-11 items-center gap-1 rounded-pill border border-[var(--border)] bg-[var(--surface)] px-4 text-[13px] hover:border-[var(--primary-strong)] font-bold text-[var(--text)]">
                <span className={isRTL ? "rotate-180 inline-flex" : "inline-flex"} aria-hidden="true"><Icon name="chevronLeft" size={20} /></span>
                {tr("العودة")}
            </button>
        </div>
    );
}
