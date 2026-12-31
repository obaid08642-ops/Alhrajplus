import { useRef, useState } from "react";
import { useSearchParams, Link } from "react-router-dom";
import { CheckCircle2, XCircle, Loader2, Trash2 } from "lucide-react";
import api from "@/lib/api";
import { tr } from "@/contexts/I18nContext";
import { formatAuthError } from "@/lib/authErrors";

// S10 unified deletion contract: the emailed cancel link lands here
// (/cancel-deletion?token=...) and the emailed confirm link here
// (/delete-account?token=...). The token is consumed only by an
// explicit button press, so mail scanners cannot burn it. Cancel
// posts to the single POST /auth/me/cancel-deletion.

const cleanTokenParam = (v) => {
    if (typeof v !== "string") return null;
    const clean = v.trim();
    return clean.length >= 16 && clean.length <= 256
        && !/[\s\u0000-\u001f\u007f-\u009f\u061c\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/.test(clean)
        ? clean : null;
};

export default function CancelDeletionPage({ mode = "cancel" }) {
    const [params] = useSearchParams();
    const token = cleanTokenParam(params.get("token"));
    const [state, setState] = useState(token ? "confirm" : "err");
    const [msg, setMsg] = useState(token ? "" : tr("رابط غير صالح"));
    const busyRef = useRef(false);
    const isCancel = mode !== "confirm-delete";

    const submit = async () => {
        if (!token || busyRef.current) return;
        busyRef.current = true;
        setState("loading");
        try {
            if (isCancel) {
                await api.post("/auth/me/cancel-deletion",
                    { confirm: true, token });
                setMsg(tr("تم إلغاء طلب الحذف؛ حسابك باقٍ. سجّل الدخول من جديد."));
            } else {
                await api.post("/auth/me/delete/confirm", { token });
                setMsg(tr("تم استلام طلب حذف الحساب. يمكنك إلغاؤه خلال 48 ساعة."));
            }
            setState("ok");
        } catch (e) {
            setState("err");
            setMsg(formatAuthError(e, tr, tr("تعذر تنفيذ الطلب")));
        } finally { busyRef.current = false; }
    };

    return (
        <main className="max-w-md mx-auto px-4 py-16 text-center">
            <div className="bg-[var(--surface)] rounded-3xl border border-[var(--border)] p-6">
                {state === "ok"
                    ? <CheckCircle2 className="w-12 h-12 mx-auto text-[var(--success)]" />
                    : state === "err"
                        ? <XCircle className="w-12 h-12 mx-auto text-[var(--danger)]" />
                        : <Trash2 className="w-12 h-12 mx-auto text-[var(--primary-text)]" />}
                <h1 className="font-arabic font-black text-lg text-[var(--text)] mt-4">
                    {isCancel
                        ? tr("إلغاء طلب حذف الحساب")
                        : tr("تأكيد حذف الحساب")}
                </h1>
                <p className="text-sm text-[var(--text-muted)] font-arabic-body mt-2">
                    {msg || (isCancel
                        ? tr("اضغط الزر لإلغاء طلب الحذف واستعادة حسابك.")
                        : tr("اضغط الزر لتأكيد حذف حسابك. يمكنك الإلغاء خلال 48 ساعة."))}
                </p>
                {state === "confirm" && (
                    <button type="button" onClick={submit}
                        data-testid={isCancel
                            ? "cancel-deletion-confirm"
                            : "delete-confirm-btn"}
                        className="mt-5 bg-[var(--primary)] text-[var(--primary-fg)] rounded-full px-6 py-3 text-sm font-arabic font-bold min-h-12">
                        {isCancel
                            ? tr("إلغاء طلب الحذف")
                            : tr("تأكيد الحذف")}
                    </button>
                )}
                {state === "loading" && (
                    <Loader2 className="w-6 h-6 mx-auto mt-5 animate-spin text-[var(--primary-text)]" />
                )}
                <p className="mt-5 flex items-center justify-center gap-4">
                    <Link to="/login" data-testid="cancel-deletion-login"
                        className="inline-flex min-h-11 items-center text-sm font-arabic font-bold text-[var(--primary-text)]">
                        {tr("تسجيل الدخول")}
                    </Link>
                    <Link to="/" data-testid="cancel-deletion-home"
                        className="inline-flex min-h-11 items-center text-sm font-arabic font-bold text-[var(--primary-text)]">
                        {tr("الرئيسية")}
                    </Link>
                </p>
            </div>
        </main>
    );
}
