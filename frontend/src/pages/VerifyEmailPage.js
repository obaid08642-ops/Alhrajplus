import { useRef, useState } from "react";
import { useSearchParams, Link } from "react-router-dom";
import { CheckCircle2, XCircle, Loader2, MailCheck } from "lucide-react";
import api from "@/lib/api";
import { tr } from "@/contexts/I18nContext";
import { useAuth } from "@/contexts/AuthContext";
import { formatAuthError } from "@/lib/authErrors";

// S10 (U-119): the verification link lands here (never raw API JSON)
// and the token is consumed only by an explicit button press via
// POST, so mail scanners / link previews cannot burn it. A consumed
// or expired link offers a working resend on the same page, in the
// user's UI language.

const cleanTokenParam = (v) => {
    if (typeof v !== "string") return null;
    const clean = v.trim();
    return clean.length > 0 && clean.length <= 4096
        && !/[\s\u0000-\u001f\u007f-\u009f\u061c\u200b-\u200f\u202a-\u202e\u2060\u2066-\u2069\ufeff]/.test(clean)
        ? clean : null;
};
const cleanEmail = (v) => {
    const x = typeof v === "string" ? v.trim().slice(0, 254) : "";
    return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(x) ? x : "";
};

export default function VerifyEmailPage() {
    const [params] = useSearchParams();
    const token = cleanTokenParam(params.get("token"));
    const { user } = useAuth();
    const [state, setState] = useState(token ? "confirm" : "err");
    const [msg, setMsg] = useState(token ? "" : tr("رابط غير صالح"));
    const [email, setEmail] = useState(
        user && typeof user === "object" ? cleanEmail(user.email) : "");
    const [resendBusy, setResendBusy] = useState(false);
    const [resendMsg, setResendMsg] = useState("");
    const busyRef = useRef(false);

    const confirm = async () => {
        if (!token || busyRef.current) return;
        busyRef.current = true;
        setState("loading");
        try {
            await api.post("/auth/verify-email", { token });
            setState("ok");
            setMsg(tr("تم تأكيد بريدك الإلكتروني بنجاح."));
        } catch (e) {
            setState("err");
            setMsg(formatAuthError(e, tr, "تعذر تأكيد البريد")); // i18n-data: Arabic source key, translated via t()/tr() at render
        } finally { busyRef.current = false; }
    };

    const resend = async (e) => {
        e.preventDefault();
        const clean = cleanEmail(email);
        if (!clean) { setResendMsg(tr("أدخل بريداً إلكترونياً صحيحاً")); return; }
        if (busyRef.current) return;
        busyRef.current = true;
        setResendBusy(true);
        setResendMsg("");
        try {
            const { data } = await api.post("/auth/resend-verification",
                { email: clean });
            setResendMsg(data && data.already_verified === true
                ? tr("بريدك موثّق بالفعل")
                : tr("إذا كان البريد مسجلاً وغير موثّق، فسيصلك رابط تحقق جديد."));
        } catch (err) {
            setResendMsg(formatAuthError(err, tr, "تعذر إرسال رسالة التحقق")); // i18n-data: Arabic source key, translated via t()/tr() at render
        } finally { busyRef.current = false; setResendBusy(false); }
    };

    return (
        <div className="min-h-screen flex items-center justify-center bg-[var(--bg)] px-4 py-10">
            <div className="w-full max-w-md bg-[var(--surface)] rounded-[20px] border border-[var(--border)] p-6 sm:p-10 shadow-2xl text-center">
                {state === "confirm" && (
                    <>
                        <MailCheck className="w-16 h-16 text-[var(--primary-text)] mx-auto mb-4" />
                        <h1 className="font-arabic font-black text-2xl text-[var(--text)] mb-2">{tr("تأكيد البريد الإلكتروني")}</h1>
                        <p className="font-arabic-body text-sm text-[var(--text-muted)] mb-6">{tr("اضغط الزر التالي لتأكيد بريدك. لن يُستهلك الرابط قبل تأكيدك.")}</p>
                        <button type="button" data-testid="verify-email-confirm" onClick={confirm} className="bg-[var(--primary)] text-[var(--primary-fg)] px-6 py-2.5 rounded-full font-arabic font-bold text-sm">{tr("تأكيد بريدي")}</button>
                    </>
                )}
                {state === "loading" && (
                    <>
                        <Loader2 className="w-16 h-16 text-[var(--primary-text)] mx-auto mb-4 animate-spin" />
                        <p className="font-arabic font-bold text-[var(--text)]">{tr("جاري تأكيد بريدك الإلكتروني...")}</p>
                    </>
                )}
                {state === "ok" && (
                    <>
                        <CheckCircle2 className="w-20 h-20 text-[var(--success)] mx-auto mb-4" />
                        <h1 className="font-arabic font-black text-2xl text-[var(--text)] mb-2">{tr("تم تأكيد البريد")}</h1>
                        <p className="font-arabic-body text-sm text-[var(--text-muted)] mb-6">{msg}</p>
                        <Link to="/" className="inline-block bg-[var(--primary)] text-[var(--primary-fg)] px-6 py-2.5 rounded-full font-arabic font-bold text-sm">{tr("الذهاب للرئيسية")}</Link>
                    </>
                )}
                {state === "err" && (
                    <>
                        <XCircle className="w-20 h-20 text-[var(--danger)] mx-auto mb-4" />
                        <h1 className="font-arabic font-black text-2xl text-[var(--text)] mb-2">{tr("رابط غير صالح")}</h1>
                        <p className="font-arabic-body text-sm text-[var(--text-muted)] mb-6">{msg}</p>
                        <form onSubmit={resend} className="space-y-3 text-start">
                            <input
                                aria-label={tr("البريد الإلكتروني")}
                                data-testid="verify-resend-email"
                                type="email" autoComplete="email" required
                                value={email}
                                onChange={(e) => setEmail(e.target.value.slice(0, 254))}
                                placeholder={tr("البريد الإلكتروني")}
                                className="w-full bg-[var(--surface-elevated)] rounded-xl border border-[var(--border)] px-3 py-3 text-sm text-[var(--text)] outline-none focus:border-[var(--primary)]"
                            />
                            <button type="submit" data-testid="verify-resend-btn" disabled={resendBusy} className="w-full bg-[var(--primary)] text-[var(--primary-fg)] py-3 rounded-xl font-arabic font-bold text-sm disabled:opacity-50">
                                {resendBusy ? tr("جاري التحميل...") : tr("إعادة إرسال رابط التحقق")}
                            </button>
                            {resendMsg && <p role="status" data-testid="verify-resend-msg" className="text-xs font-arabic-body text-[var(--text)] text-center">{resendMsg}</p>}
                        </form>
                        <Link to="/login" className="inline-block mt-4 text-sm text-[var(--primary-text)] font-bold font-arabic-body">{tr("العودة لتسجيل الدخول")}</Link>
                    </>
                )}
            </div>
        </div>
    );
}
