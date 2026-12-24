import { useEffect, useRef, useState } from "react";
import { useSearchParams, Link } from "react-router-dom";
import { CheckCircle2, XCircle, Loader2 } from "lucide-react";
import api from "@/lib/api";
import { tr } from "@/contexts/I18nContext";


// Server copy is untrusted display text: keep only a bounded string
// with control/bidi-override characters stripped, so a malformed or
// spoofed message/detail (e.g. a FastAPI 422 detail array) can never
// crash rendering or visually impersonate other UI text.
const BAD_CHARS = /[\u0000-\u001f\u007f-\u009f\u061c\u200b-\u200f\u202a-\u202e\u2060\u2066-\u2069\ufeff]/g;
const field = (o, k) => { try { return o?.[k]; } catch { return undefined; } };
const safeMsg = (v, fallback) => {
    if (typeof v !== "string") return fallback;
    const clean = v.replace(BAD_CHARS, "").trim().slice(0, 300);
    return clean || fallback;
};
const cleanTokenParam = (v) => {
    if (typeof v !== "string") return null;
    const clean = v.trim();
    return clean.length > 0 && clean.length <= 4096
        && !/[\s\u0000-\u001f\u007f-\u009f\u061c\u200b-\u200f\u202a-\u202e\u2060\u2066-\u2069\ufeff]/.test(clean)
        ? clean : null;
};

export default function VerifyEmailPage() {
    const [params] = useSearchParams();
    const token = params.get("token");
    const [state, setState] = useState("loading"); // loading | ok | err
    const [msg, setMsg] = useState("");

    // Single-flight per token: verification links are single-use, so
    // a StrictMode double-effect or remount must not burn the token
    // twice and flip a success into a false error. A settle from a
    // superseded token is ignored.
    const processed = useRef(null);
    useEffect(() => {
        const clean = cleanTokenParam(token);
        if (!clean) { setState("err"); setMsg(tr("رابط غير صالح")); return; }
        if (processed.current === clean) return;
        processed.current = clean;
        api.get(`/auth/verify-email?token=${encodeURIComponent(clean)}`)
            .then(({ data }) => {
                if (processed.current !== clean) return;
                setState("ok");
                setMsg(safeMsg(field(data, "message"), tr("تم التأكيد")));
            })
            .catch((e) => {
                if (processed.current !== clean) return;
                setState("err");
                setMsg(safeMsg(field(field(field(e, "response"), "data"), "detail"), tr("تعذر تأكيد البريد")));
            });
    }, [token]);

    return (
        <div className="min-h-screen flex items-center justify-center bg-[var(--bg)] px-4 py-10">
            <div className="w-full max-w-md bg-[var(--surface)] rounded-3xl border border-[var(--border)] p-6 sm:p-10 shadow-2xl text-center">
                {state === "loading" && (
                    <>
                        <Loader2 className="w-16 h-16 text-[var(--primary)] mx-auto mb-4 animate-spin" />
                        <p className="font-arabic font-bold text-[var(--text)]">{tr("جاري تأكيد بريدك الإلكتروني...")}</p>
                    </>
                )}
                {state === "ok" && (
                    <>
                        <CheckCircle2 className="w-20 h-20 text-emerald-500 mx-auto mb-4" />
                        <h1 className="font-arabic font-black text-2xl text-[var(--text)] mb-2">{tr("تم تأكيد البريد ✅")}</h1>
                        <p className="font-arabic-body text-sm text-[var(--text-muted)] mb-6">{msg}</p>
                        <Link to="/" className="inline-block bg-[var(--primary)] text-[var(--primary-fg)] px-6 py-2.5 rounded-full font-arabic font-bold text-sm">{tr("الذهاب للرئيسية")}</Link>
                    </>
                )}
                {state === "err" && (
                    <>
                        <XCircle className="w-20 h-20 text-red-500 mx-auto mb-4" />
                        <h1 className="font-arabic font-black text-2xl text-[var(--text)] mb-2">{tr("رابط غير صالح")}</h1>
                        <p className="font-arabic-body text-sm text-[var(--text-muted)] mb-6">{msg}</p>
                        <Link to="/login" className="inline-block bg-[var(--primary)] text-[var(--primary-fg)] px-6 py-2.5 rounded-full font-arabic font-bold text-sm">{tr("العودة لتسجيل الدخول")}</Link>
                    </>
                )}
            </div>
        </div>
    );
}
