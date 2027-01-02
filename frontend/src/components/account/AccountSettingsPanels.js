import { useCallback, useEffect, useRef, useState } from "react";
import {
    User, Mail, Lock, Link2, Shield, Globe, Download, Trash2,
    Camera, Eye, EyeOff, Ban,
} from "lucide-react";
import api from "@/lib/api";
import { tr } from "@/contexts/I18nContext";
import { useAuth } from "@/contexts/AuthContext";
import { useCountry } from "@/contexts/CountryContext";
import { toast } from "sonner";
import { confirmDialog } from "@/lib/appDialog";
import { formatAuthError } from "@/lib/authErrors";
import { cleanCapabilities } from "@/lib/authCapabilities";
import { validateNewPassword, PASSWORD_MAX } from "@/lib/passwordPolicy";
import { uploadSignedFile } from "@/lib/signedUpload";
import { Skeleton, HoldToConfirmButton } from "@/components/ui";

// S10 (U-120): unified account settings. Each identity control lives
// exactly once, here: name, avatar, email, password, linked login
// identities, privacy (presence / phone visibility / blocked list),
// browsing-vs-account country, data export, and safe deletion
// (server re-authentication + 48h cancel window). Profile: activity.

const card = "bg-[var(--surface)] rounded-[20px] border border-[var(--border)] p-5 mb-6";
const head = "flex items-center gap-2 mb-3";
const title = "font-arabic font-black text-base text-[var(--text)]";
const muted = "text-xs text-[var(--text-muted)] font-arabic-body";
const btn = "bg-[var(--primary)] text-[var(--primary-fg)] rounded-full px-4 py-2 text-xs font-arabic font-bold disabled:opacity-50 min-h-12 inline-flex items-center justify-center";
const ghost = "rounded-full px-3 py-1.5 text-xs font-arabic font-bold border border-[var(--border)] text-[var(--text-muted)] disabled:opacity-50 min-h-12 inline-flex items-center justify-center";
const danger = "rounded-full px-3 py-1.5 text-xs font-arabic font-bold bg-[var(--danger)]/10  text-[var(--danger)] disabled:opacity-50 min-h-12 inline-flex items-center justify-center";
const field = "w-full bg-[var(--surface-elevated)] rounded-xl border border-[var(--border)] px-3 py-2 text-sm text-[var(--text)] outline-none focus:border-[var(--focus-ring)] focus:ring-2 focus:ring-[var(--focus-ring)]/30 min-h-12";

const isRecord = (v) => !!v && typeof v === "object" && !Array.isArray(v);
const safeText = (v, cap) => (typeof v === "string" ? v.slice(0, cap) : "");
const errText = (e, fb) => formatAuthError(e, tr, fb);
const cleanEmail = (v) => {
    const x = safeText(v, 254).trim();
    return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(x) ? x : "";
};

function Notice({ text, testid }) {
    if (!text) return null;
    return <p role="status" data-testid={testid} className="text-xs font-arabic-body text-[var(--text)] mt-2">{safeText(text, 400)}</p>;
}

/* ── Identity: display name + avatar ─────────────────────────────── */
export function IdentityPanel() {
    const { user, updateUser } = useAuth();
    const [name, setName] = useState("");
    const [busy, setBusy] = useState("");
    const [notice, setNotice] = useState("");
    const fileRef = useRef(null);
    useEffect(() => {
        setName(safeText(user?.name || user?.display_name, 80));
    }, [user?.id]); // eslint-disable-line react-hooks/exhaustive-deps
    if (!isRecord(user)) return null;
    const avatar = safeText(user.avatar_url, 500);

    const saveName = async () => {
        const clean = name.trim();
        if (busy || clean.length < 2 || clean.length > 80) {
            setNotice(tr("أدخل اسماً صحيحاً لا يتجاوز 80 حرفاً."));
            return;
        }
        setBusy("name"); setNotice("");
        try {
            const { data } = await api.put("/auth/me", { name: clean });
            updateUser(isRecord(data) ? data : { name: clean, display_name: clean });
            toast.success(tr("تم حفظ الاسم"));
        } catch (e) { setNotice(errText(e, tr("تعذر حفظ الاسم"))); }
        finally { setBusy(""); }
    };
    const uploadAvatar = async (file) => {
        if (!file || busy) return;
        if (!/^image\/(jpeg|png|webp)$/.test(file.type || "")
            || file.size > 5 * 1024 * 1024) {
            setNotice(tr("اختر صورة JPG أو PNG أو WebP بحجم لا يتجاوز 5 ميجابايت."));
            return;
        }
        setBusy("avatar"); setNotice("");
        try {
            const out = await uploadSignedFile({
                api, file, kind: "image", scope: "avatar",
            });
            const url = safeText(out?.url, 500);
            if (!url.startsWith("https://")) throw new Error("upload_failed");
            const { data } = await api.put("/users/me", { avatar_url: url });
            updateUser(isRecord(data) ? data : { avatar_url: url });
            toast.success(tr("تم تحديث الصورة"));
        } catch (e) { setNotice(errText(e, tr("تعذر رفع الصورة"))); }
        finally { setBusy(""); }
    };
    const removeAvatar = async () => {
        if (busy) return;
        setBusy("avatar"); setNotice("");
        try {
            const { data } = await api.put("/users/me", { avatar_url: "" });
            updateUser(isRecord(data) ? data : { avatar_url: null });
            toast.success(tr("تم حذف الصورة"));
        } catch (e) { setNotice(errText(e, tr("تعذر حذف الصورة"))); }
        finally { setBusy(""); }
    };

    return (
        <section className={card} data-testid="identity-panel" id="identity">
            <div className={head}><User className="w-5 h-5 text-[var(--primary-text)]" /><h3 className={title}>{tr("الاسم والصورة")}</h3></div>
            <div className="flex items-center gap-4 mb-4">
                {avatar ? (
                    <img src={avatar} alt="" loading="lazy" decoding="async" width={64} height={64} className="w-16 h-16 rounded-full object-cover" data-testid="identity-avatar" />
                ) : (
                    <div className="w-16 h-16 rounded-full bg-[var(--primary)] text-[var(--primary-fg)] flex items-center justify-center font-black text-2xl font-arabic">
                        {safeText(user.name, 80)[0] || ""}
                    </div>
                )}
                <div className="flex flex-wrap gap-2">
                    <button type="button" data-testid="avatar-upload-btn" disabled={!!busy}
                        onClick={() => fileRef.current && fileRef.current.click()} className={ghost}>
                        <Camera className="w-4 h-4 inline ms-1" />{busy === "avatar" ? tr("جاري التحميل...") : tr("تغيير الصورة")}
                    </button>
                    {avatar && (
                        <button type="button" data-testid="avatar-remove-btn" disabled={!!busy}
                            onClick={removeAvatar} className={danger}>{tr("حذف الصورة")}</button>
                    )}
                    <input ref={fileRef} type="file" accept="image/jpeg,image/png,image/webp"
                        data-testid="avatar-file" className="hidden"
                        onChange={(e) => { uploadAvatar(e.target.files && e.target.files[0]); e.target.value = ""; }} />
                </div>
            </div>
            <label className={muted} htmlFor="identity-name">{tr("الاسم الظاهر")}</label>
            <div className="flex gap-2 mt-1">
                <input id="identity-name" data-testid="identity-name" value={name}
                    maxLength={80} autoComplete="name"
                    onChange={(e) => setName(e.target.value.slice(0, 80))}
                    className={field} />
                <button type="button" data-testid="identity-name-save" disabled={!!busy}
                    onClick={saveName} className={btn}>{busy === "name" ? tr("جاري التحميل...") : tr("حفظ")}</button>
            </div>
            <Notice text={notice} testid="identity-notice" />
        </section>
    );
}

/* ── Email change: code to the NEW address (link-contact) ─────── */
export function EmailChangePanel() {
    const { user, updateUser } = useAuth();
    const [newEmail, setNewEmail] = useState("");
    const [code, setCode] = useState("");
    const [stage, setStage] = useState("entry");
    const [busy, setBusy] = useState(false);
    const [notice, setNotice] = useState("");
    const [cap, setCap] = useState(null);
    const [cooldown, setCooldown] = useState(0);
    useEffect(() => {
        let cancelled = false;
        api.get("/auth/providers")
            .then(({ data }) => { if (!cancelled) setCap(cleanCapabilities(data)); })
            .catch(() => { if (!cancelled) setCap(cleanCapabilities(null)); });
        return () => { cancelled = true; };
    }, []);
    useEffect(() => {
        if (!cooldown) return undefined;
        const t = setInterval(() => setCooldown((v) => Math.max(0, v - 1)), 1000);
        return () => clearInterval(t);
    }, [cooldown > 0]); // eslint-disable-line react-hooks/exhaustive-deps
    if (!isRecord(user)) return null;
    if (!cap || !cap.loaded) return null;
    if (!cap.emailOtp) {
        return (
            <section className={card} data-testid="email-change-unavailable" id="email">
                <div className={head}><Mail className="w-5 h-5 text-[var(--primary-text)]" /><h3 className={title}>{tr("البريد الإلكتروني")}</h3></div>
                <p className={muted}>
                    {tr("البريد الحالي")}: <span dir="ltr">{safeText(user.email, 254) || "—"}</span>
                </p>
                <p className={`${muted} mt-1`}>{tr("تغيير البريد غير مفعّل حالياً على الخادم.")}</p>
            </section>
        );
    }

    const requestCode = async () => {
        const clean = cleanEmail(newEmail);
        if (!clean) { setNotice(tr("أدخل بريداً إلكترونياً صحيحاً")); return; }
        if (clean === cleanEmail(user.email)) {
            setNotice(tr("هذا هو بريدك الحالي بالفعل."));
            return;
        }
        if (busy || cooldown > 0) return;
        setBusy(true); setNotice("");
        try {
            await api.post("/auth/otp/request", {
                channel: "email", identifier: clean,
                country: safeText(user.country_code, 2) || "SA",
                purpose: "verify_contact",
            });
            setStage("confirm");
            setCooldown(60);
            setNotice(tr("أُرسل رمز التأكيد إلى بريدك الجديد."));
        } catch (e) { setNotice(errText(e, tr("تعذر إرسال الرمز"))); }
        finally { setBusy(false); }
    };
    const confirm = async () => {
        const clean = cleanEmail(newEmail);
        if (!clean || !/^\d{4,10}$/.test(code.trim())) {
            setNotice(tr("أدخل رمز التأكيد المرسل إلى بريدك الجديد."));
            return;
        }
        if (busy) return;
        setBusy(true); setNotice("");
        try {
            const body = { kind: "email", email: clean, code: code.trim() };
            const { data } = await api.post("/auth/me/link-contact", body);
            updateUser(isRecord(data?.user) ? data.user
                : { email: clean, email_verified: true });
            setStage("entry"); setCode(""); setNewEmail("");
            toast.success(tr("تم تغيير البريد وتوثيقه"));
        } catch (e) { setNotice(errText(e, tr("تعذر تغيير البريد"))); }
        finally { setBusy(false); }
    };

    return (
        <section className={card} data-testid="email-change-panel" id="email">
            <div className={head}><Mail className="w-5 h-5 text-[var(--primary-text)]" /><h3 className={title}>{tr("البريد الإلكتروني")}</h3></div>
            <p className={muted}>
                {tr("البريد الحالي")}: <span dir="ltr">{safeText(user.email, 254) || "—"}</span>
                {" · "}{user.email_verified === true ? tr("موثّق") : tr("غير موثّق")}
            </p>
            <p className={`${muted} mt-1`}>{tr("لتغيير البريد نرسل رمز تأكيد إلى البريد الجديد، ولا يتم التغيير قبل إدخاله.")}</p>
            <div className="space-y-2 mt-3">
                <input aria-label={tr("البريد الجديد")} data-testid="email-change-new"
                    type="email" autoComplete="email" value={newEmail}
                    disabled={stage === "confirm"}
                    onChange={(e) => setNewEmail(e.target.value.slice(0, 254))}
                    placeholder={tr("البريد الجديد")} className={field} />
                {stage === "entry" ? (
                    <button type="button" data-testid="email-change-request" disabled={busy}
                        onClick={requestCode} className={btn}>
                        {busy ? tr("جاري التحميل...") : tr("إرسال رمز التأكيد إلى البريد الجديد")}
                    </button>
                ) : (
                    <>
                        <input aria-label={tr("رمز التأكيد")} data-testid="email-change-code"
                            inputMode="numeric" autoComplete="one-time-code" value={code}
                            onChange={(e) => setCode(e.target.value.replace(/\D/g, "").slice(0, 10))}
                            placeholder={tr("رمز التأكيد")} className={field} />
                        <div className="flex flex-wrap gap-2">
                            <button type="button" data-testid="email-change-confirm" disabled={busy}
                                onClick={confirm} className={btn}>
                                {busy ? tr("جاري التحميل...") : tr("تأكيد تغيير البريد")}
                            </button>
                            <button type="button" data-testid="email-change-resend"
                                disabled={busy || cooldown > 0}
                                onClick={() => { setStage("entry"); }}
                                className={ghost}>
                                {cooldown > 0 ? `${tr("إعادة إرسال الرمز")} (${cooldown})` : tr("إعادة إرسال الرمز")}
                            </button>
                            <button type="button" disabled={busy}
                                onClick={() => { setStage("entry"); setCode(""); }}
                                className={ghost}>{tr("إلغاء")}</button>
                        </div>
                    </>
                )}
            </div>
            <Notice text={notice} testid="email-change-notice" />
        </section>
    );
}

/* ── Password change (only when the server confirms it works) ───── */
export function PasswordChangePanel() {
    const [cap, setCap] = useState(null);
    const [hasPassword, setHasPassword] = useState(null);
    const [current, setCurrent] = useState("");
    const [next, setNext] = useState("");
    const [confirmPw, setConfirmPw] = useState("");
    const [busy, setBusy] = useState(false);
    const [notice, setNotice] = useState("");
    useEffect(() => {
        let cancelled = false;
        api.get("/auth/providers")
            .then(({ data }) => { if (!cancelled) setCap(cleanCapabilities(data)); })
            .catch(() => { if (!cancelled) setCap(cleanCapabilities(null)); });
        api.get("/auth/me/identities")
            .then(({ data }) => {
                if (cancelled) return;
                const rows = isRecord(data) && Array.isArray(data.identities)
                    ? data.identities.filter(isRecord) : [];
                setHasPassword(rows.some((r) => r.provider === "password"));
            })
            .catch(() => { if (!cancelled) setHasPassword(false); });
        return () => { cancelled = true; };
    }, []);
    if (!cap || !cap.loaded || hasPassword === null) return null;
    if (!cap.passwordLogin || !hasPassword) {
        return (
            <section className={card} data-testid="password-change-unavailable" id="password">
                <div className={head}><Lock className="w-5 h-5 text-[var(--primary-text)]" /><h3 className={title}>{tr("كلمة المرور")}</h3></div>
                <p className={muted}>{tr("الدخول بكلمة المرور غير مفعّل حالياً؛ حسابك يعمل برمز البريد ووسائل الدخول المرتبطة.")}</p>
            </section>
        );
    }
    const submit = async () => {
        const pwError = validateNewPassword(next);
        if (pwError) { setNotice(tr(pwError)); return; }
        if (next !== confirmPw) { setNotice(tr("كلمتا المرور غير متطابقتين")); return; }
        if (!current) { setNotice(tr("أدخل كلمة المرور الحالية أولاً.")); return; }
        if (busy) return;
        setBusy(true); setNotice("");
        try {
            await api.post("/auth/me/password", {
                current_password: current, new_password: next,
            });
            setCurrent(""); setNext(""); setConfirmPw("");
            toast.success(tr("تم تغيير كلمة المرور"));
        } catch (e) { setNotice(errText(e, tr("تعذر تغيير كلمة المرور"))); }
        finally { setBusy(false); }
    };
    return (
        <section className={card} data-testid="password-change-panel" id="password">
            <div className={head}><Lock className="w-5 h-5 text-[var(--primary-text)]" /><h3 className={title}>{tr("كلمة المرور")}</h3></div>
            <div className="space-y-2">
                <input aria-label={tr("كلمة المرور الحالية")} data-testid="password-change-current"
                    type="password" autoComplete="current-password" value={current}
                    maxLength={PASSWORD_MAX}
                    onChange={(e) => setCurrent(e.target.value.slice(0, PASSWORD_MAX))}
                    placeholder={tr("كلمة المرور الحالية")} className={field} />
                <input aria-label={tr("كلمة المرور الجديدة")} data-testid="password-change-new"
                    type="password" autoComplete="new-password" value={next}
                    maxLength={PASSWORD_MAX}
                    onChange={(e) => setNext(e.target.value.slice(0, PASSWORD_MAX))}
                    placeholder={tr("كلمة المرور الجديدة")} className={field} />
                <input aria-label={tr("تأكيد كلمة المرور")} data-testid="password-change-confirm"
                    type="password" autoComplete="new-password" value={confirmPw}
                    maxLength={PASSWORD_MAX}
                    onChange={(e) => setConfirmPw(e.target.value.slice(0, PASSWORD_MAX))}
                    placeholder={tr("تأكيد كلمة المرور")} className={field} />
                <button type="button" data-testid="password-change-submit" disabled={busy}
                    onClick={submit} className={btn}>
                    {busy ? tr("جاري التحميل...") : tr("تغيير كلمة المرور")}
                </button>
            </div>
            <Notice text={notice} testid="password-change-notice" />
        </section>
    );
}

/* ── Linked login identities ─────────────────────────────────────── */
const PROVIDER_LABELS = {
    google: "Google", apple: "Apple", x: "X", snapchat: "Snapchat",
    telegram_otp: "Telegram", email_otp: "البريد الإلكتروني", // i18n-data: Arabic source key, translated via t()/tr() at render
    password: "كلمة المرور", phone_otp: "رقم الجوال", // i18n-data: Arabic source key, translated via t()/tr() at render
};
export function IdentitiesPanel() {
    const [rows, setRows] = useState(null);
    const [error, setError] = useState("");
    const [busy, setBusy] = useState("");
    // Unlink re-auth: the server answers a bare unlink with
    // 403 reauth_required + the proof methods this account has
    // (current_password / otp_code / mfa_code); the form below
    // collects exactly one and retries with it.
    const [reauth, setReauth] = useState(null);
    const [reauthPw, setReauthPw] = useState("");
    const [reauthCode, setReauthCode] = useState("");
    const [reauthMfa, setReauthMfa] = useState("");
    const [reauthNotice, setReauthNotice] = useState("");
    const load = useCallback(async () => {
        setError("");
        try {
            const { data } = await api.get("/auth/me/identities");
            const list = isRecord(data) && Array.isArray(data.identities)
                ? data.identities.filter(isRecord).slice(0, 32) : [];
            setRows(list);
        } catch (e) { setRows(null); setError(errText(e, tr("تعذر تحميل طرق الدخول"))); }
    }, []);
    useEffect(() => { load(); }, [load]);
    const reauthOf = (e) => {
        const data = isRecord(e?.response?.data) ? e.response.data : null;
        const code = safeText(data?.code || data?.detail, 64);
        if (!data || (code !== "reauth_required" && code !== "reauth_failed")) return null;
        const methods = Array.isArray(data.methods)
            ? data.methods.filter((m) => ["current_password", "otp_code", "mfa_code"].includes(m))
            : [];
        return {
            methods,
            channel: ["email", "telegram"].includes(data.channel) ? data.channel : "",
            destinationMasked: safeText(data.destination_masked, 120),
        };
    };
    const unlink = async (row) => {
        const id = safeText(row.id, 128);
        if (!id || busy || (rows && rows.length <= 1)) return;
        let confirmed = false;
        try {
            confirmed = await confirmDialog(
                tr("فصل طريقة الدخول هذه؟ لن تستطيع الدخول بها بعد الآن."));
        } catch (_) { confirmed = false; }
        if (!confirmed) return;
        setBusy(id);
        try {
            await api.post("/auth/me/unlink-identity", { identity_id: id });
            toast.success(tr("تم فصل طريقة الدخول"));
            await load();
        } catch (e) {
            const gate = reauthOf(e);
            if (gate && gate.methods.length) {
                setReauthPw(""); setReauthCode(""); setReauthMfa("");
                setReauthNotice("");
                setReauth({ identityId: id, ...gate });
            } else {
                // Includes reauth_no_method (social-only): the mapped
                // message tells the user to link a method first.
                toast.error(errText(e, tr("تعذر فصل طريقة الدخول")));
            }
        }
        finally { setBusy(""); }
    };
    const sendReauthCode = async () => {
        if (busy || !reauth) return;
        const otpRow = (rows || []).find((r) => reauth.channel === "telegram"
            ? r.provider === "telegram_otp" : r.provider === "email_otp");
        const identifier = safeText(otpRow?.provider_subject || otpRow?.email, 254);
        if (!identifier) {
            setReauthNotice(tr("تعذر إرسال رمز التحقق")); return;
        }
        setBusy("reauth-code"); setReauthNotice("");
        try {
            await api.post("/auth/otp/request", {
                channel: reauth.channel || "email",
                identifier, purpose: "verify_contact",
            });
            setReauthNotice(tr("أرسلنا رمز إعادة التأكيد. أدخله ثم أكّد الحذف."));
        } catch (e) { setReauthNotice(errText(e, tr("تعذر إرسال رمز التحقق"))); }
        finally { setBusy(""); }
    };
    const submitReauth = async () => {
        if (busy || !reauth) return;
        const body = { identity_id: reauth.identityId };
        if (reauthPw) body.current_password = reauthPw;
        if (reauthCode.trim()) body.code = reauthCode.trim();
        if (reauthMfa.trim()) body.mfa_code = reauthMfa.trim();
        if (!body.current_password && !body.code && !body.mfa_code) {
            setReauthNotice(tr("يلزم تأكيد هويتك قبل هذا التغيير.")); return;
        }
        setBusy("reauth"); setReauthNotice("");
        try {
            await api.post("/auth/me/unlink-identity", body);
            setReauth(null); setReauthPw(""); setReauthCode(""); setReauthMfa("");
            toast.success(tr("تم فصل طريقة الدخول"));
            await load();
        } catch (e) {
            const gate = reauthOf(e);
            if (gate && gate.methods.length) {
                setReauth((prev) => prev ? { ...prev, ...gate } : prev);
            }
            setReauthNotice(errText(e, tr("تعذر فصل طريقة الدخول")));
        }
        finally { setBusy(""); }
    };
    return (
        <section className={card} data-testid="identities-panel" id="identities">
            <div className={head}><Link2 className="w-5 h-5 text-[var(--primary-text)]" /><h3 className={title}>{tr("طرق الدخول المرتبطة")}</h3></div>
            {rows === null && !error && <div data-testid="settings-loading" role="status" aria-label={tr("جاري التحميل...")}><Skeleton variant="list" lines={3} /></div>}
            {error && (
                <div className="flex items-center gap-2">
                    <p className="text-xs font-arabic-body text-[var(--danger)] flex-1">{error}</p>
                    <button type="button" onClick={load} className={ghost}>{tr("إعادة المحاولة")}</button>
                </div>
            )}
            {rows && rows.length === 0 && !error && (
                <p className={muted}>{tr("لا توجد طرق دخول مرتبطة ظاهرة.")}</p>
            )}
            <div className="space-y-2">
                {(rows || []).map((row) => {
                    const provider = safeText(row.provider, 32);
                    const label = PROVIDER_LABELS[provider]
                        ? tr(PROVIDER_LABELS[provider]) : provider;
                    const subject = safeText(row.email || row.provider_subject, 120);
                    const last = rows.length <= 1;
                    return (
                        <div key={safeText(row.id, 128) || provider}
                            data-testid={`identity-${provider}`}
                            className="flex items-center gap-3 rounded-2xl border border-[var(--border)] p-3">
                            <div className="flex-1 min-w-0">
                                <p className="font-arabic font-bold text-sm text-[var(--text)]">{label}</p>
                                {subject && <p className={muted} dir="ltr">{subject}</p>}
                                {last && <p className={muted}>{tr("آخر طريقة دخول في حسابك؛ اربط طريقة أخرى قبل فصلها.")}</p>}
                            </div>
                            <button type="button" disabled={!!busy || last}
                                data-testid={`identity-unlink-${provider}`}
                                onClick={() => unlink(row)} className={danger}>
                                {tr("فصل")}
                            </button>
                        </div>
                    );
                })}
            </div>
            {reauth && (
                <div className="space-y-2 mt-3 rounded-2xl border border-[var(--border)] p-3"
                    data-testid="unlink-reauth-panel" role="group"
                    aria-label={tr("يلزم تأكيد هويتك قبل هذا التغيير.")}>
                    <p className={muted}>{tr("يلزم تأكيد هويتك قبل هذا التغيير.")}</p>
                    {reauth.methods.includes("current_password") && (
                        <input aria-label={tr("كلمة المرور الحالية")} data-testid="unlink-reauth-password"
                            type="password" autoComplete="current-password" value={reauthPw}
                            maxLength={PASSWORD_MAX}
                            onChange={(e) => setReauthPw(e.target.value.slice(0, PASSWORD_MAX))}
                            placeholder={tr("كلمة المرور الحالية")} className={field} />
                    )}
                    {reauth.methods.includes("otp_code") && (
                        <>
                            <input aria-label={tr("رمز التأكيد")} data-testid="unlink-reauth-code"
                                type="text" inputMode="numeric" autoComplete="one-time-code"
                                value={reauthCode} maxLength={12}
                                onChange={(e) => setReauthCode(e.target.value.replace(/\D/g, "").slice(0, 12))}
                                placeholder={tr("رمز التأكيد")} className={field} />
                            <button type="button" data-testid="unlink-reauth-send-code"
                                disabled={!!busy} onClick={sendReauthCode} className={`${ghost} hover:bg-[var(--surface-elevated)]`}>
                                {tr("إرسال رمز إعادة التأكيد")}
                                {reauth.destinationMasked ? ` (${reauth.destinationMasked})` : ""}
                            </button>
                        </>
                    )}
                    {reauth.methods.includes("mfa_code") && (
                        <input aria-label={tr("رمز التحقق بخطوتين")} data-testid="unlink-reauth-mfa"
                            type="text" autoComplete="one-time-code" value={reauthMfa}
                            maxLength={32}
                            onChange={(e) => setReauthMfa(e.target.value.slice(0, 32))}
                            placeholder={tr("رمز التحقق بخطوتين")} className={field} />
                    )}
                    <div className="flex gap-2">
                        <button type="button" data-testid="unlink-reauth-submit"
                            disabled={!!busy} onClick={submitReauth} className={`${btn} hover:bg-[var(--primary-hover)]`}>
                            {busy === "reauth" ? tr("جاري التحميل...") : tr("تأكيد")}
                        </button>
                        <button type="button" data-testid="unlink-reauth-cancel"
                            disabled={!!busy} className={`${ghost} hover:bg-[var(--surface-elevated)]`}
                            onClick={() => { setReauth(null); setReauthPw(""); setReauthCode(""); setReauthMfa(""); setReauthNotice(""); }}>
                            {tr("إلغاء")}
                        </button>
                    </div>
                    <Notice text={reauthNotice} testid="unlink-reauth-notice" />
                </div>
            )}
            <p className={`${muted} mt-3`}>
                {tr("لربط بريد جديد استخدم قسم البريد أعلاه. ربط تيليجرام يتم من شاشة الدخول بنفس الحساب.")}
            </p>
        </section>
    );
}

/* ── Privacy: presence, phone visibility, blocked list ──────────── */
export function PrivacyPanel() {
    const { user, updateUser } = useAuth();
    const [busy, setBusy] = useState("");
    const [notice, setNotice] = useState("");
    const [blocked, setBlocked] = useState(null);
    const [blockedError, setBlockedError] = useState("");
    const loadBlocked = useCallback(async () => {
        setBlockedError("");
        try {
            const { data } = await api.get("/blocks");
            const list = Array.isArray(data) ? data
                : isRecord(data) && Array.isArray(data.items) ? data.items
                : isRecord(data) && Array.isArray(data.blocked) ? data.blocked
                : [];
            setBlocked(list.filter(isRecord).slice(0, 200));
        } catch (e) {
            setBlocked(null);
            setBlockedError(errText(e, tr("تعذر تحميل قائمة المحظورين")));
        }
    }, []);
    useEffect(() => { loadBlocked(); }, [loadBlocked]);
    if (!isRecord(user)) return null;
    const presence = ["everyone", "contacts", "nobody"]
        .includes(user.presence_visibility) ? user.presence_visibility : "everyone";
    const showPhone = user.show_phone !== false;

    const setPresence = async (value) => {
        if (busy) return;
        setBusy("presence"); setNotice("");
        try {
            const { data } = await api.put("/auth/me", { presence_visibility: value });
            updateUser(isRecord(data) ? data : { presence_visibility: value });
            toast.success(tr("تم حفظ إعداد الحضور"));
        } catch (e) { setNotice(errText(e, tr("تعذر حفظ إعداد الحضور"))); }
        finally { setBusy(""); }
    };
    const togglePhone = async () => {
        if (busy) return;
        const next = !showPhone;
        setBusy("phone"); setNotice("");
        try {
            const { data } = await api.put("/users/me", { show_phone: next });
            updateUser(isRecord(data) ? data : { show_phone: next });
            toast.success(next ? tr("رقم جوالك ظاهر الآن") : tr("رقم جوالك مخفي الآن"));
        } catch (e) { setNotice(errText(e, tr("تعذر تحديث إظهار الجوال"))); }
        finally { setBusy(""); }
    };
    const unblock = async (row) => {
        const id = safeText(row.user_id || row.id || row.blocked_id, 128);
        if (!id || busy) return;
        setBusy(id);
        try {
            await api.delete(`/blocks/${encodeURIComponent(id)}`);
            setBlocked((list) => (list || []).filter(
                (x) => safeText(x.user_id || x.id || x.blocked_id, 128) !== id));
            toast.success(tr("تم إلغاء الحظر"));
        } catch (e) { toast.error(errText(e, tr("تعذر إلغاء الحظر"))); }
        finally { setBusy(""); }
    };

    return (
        <section className={card} data-testid="privacy-panel" id="privacy">
            <div className={head}><Shield className="w-5 h-5 text-[var(--primary-text)]" /><h3 className={title}>{tr("الخصوصية")}</h3></div>
            <label className={muted} htmlFor="presence-select">{tr("من يرى حضورك (متصل الآن)")}</label>
            <select id="presence-select" data-testid="presence-select" value={presence}
                disabled={!!busy} onChange={(e) => setPresence(e.target.value)}
                className={`${field} mt-1`}>
                <option value="everyone">{tr("الجميع")}</option>
                <option value="contacts">{tr("جهات اتصالي فقط")}</option>
                <option value="nobody">{tr("لا أحد")}</option>
            </select>
            <div className="flex items-center gap-3 mt-4">
                {showPhone
                    ? <Eye className="w-5 h-5 text-[var(--primary-text)]" />
                    : <EyeOff className="w-5 h-5 text-[var(--text-muted)]" />}
                <div className="flex-1">
                    <p className="font-arabic font-bold text-sm text-[var(--text)]">
                        {showPhone ? tr("رقم الجوال ظاهر للمشترين") : tr("رقم الجوال مخفي عن المشترين")}
                    </p>
                    <p className={muted}>{tr("يُحفظ هذا الاختيار في حسابك ويظهر على كل أجهزتك.")}</p>
                </div>
                <button type="button" data-testid="toggle-phone-visibility" disabled={!!busy}
                    onClick={togglePhone} className={ghost}>
                    {showPhone ? tr("إخفاء") : tr("إظهار")}
                </button>
            </div>
            <div className="mt-5">
                <p className="font-arabic font-bold text-sm text-[var(--text)] flex items-center gap-2">
                    <Ban className="w-4 h-4 text-[var(--danger)]" />{tr("المستخدمون المحظورون")}
                </p>
                {blocked === null && !blockedError && <div data-testid="blocked-loading" role="status" aria-label={tr("جاري التحميل...")}><Skeleton variant="list" lines={2} /></div>}
                {blockedError && (
                    <div className="flex items-center gap-2 mt-2">
                        <p className="text-xs font-arabic-body text-[var(--danger)] flex-1">{blockedError}</p>
                        <button type="button" onClick={loadBlocked} className={ghost}>{tr("إعادة المحاولة")}</button>
                    </div>
                )}
                {blocked && blocked.length === 0 && !blockedError && (
                    <p className={`${muted} mt-2`}>{tr("لا يوجد مستخدمون محظورون.")}</p>
                )}
                <div className="space-y-2 mt-2">
                    {(blocked || []).map((row) => {
                        const id = safeText(row.user_id || row.id || row.blocked_id, 128);
                        return (
                            <div key={id} data-testid={`blocked-${id}`}
                                className="flex items-center gap-3 rounded-2xl border border-[var(--border)] p-3">
                                <p className="flex-1 font-arabic font-bold text-sm text-[var(--text)]">
                                    {safeText(row.name || row.display_name, 80) || tr("مستخدم")}
                                </p>
                                <button type="button" disabled={!!busy}
                                    data-testid={`unblock-${id}`}
                                    onClick={() => unblock(row)} className={ghost}>
                                    {tr("إلغاء الحظر")}
                                </button>
                            </div>
                        );
                    })}
                </div>
            </div>
            <Notice text={notice} testid="privacy-notice" />
        </section>
    );
}

/* ── Browsing country vs account country ─────────────────────────── */
const COUNTRY_NAMES = {
    SA: "السعودية", AE: "الإمارات", KW: "الكويت", QA: "قطر", // i18n-data: Arabic source key, translated via t()/tr() at render
    BH: "البحرين", OM: "عُمان", EG: "مصر", // i18n-data: Arabic source key, translated via t()/tr() at render
};
export function CountriesPanel() {
    const { user, updateUser, logout } = useAuth();
    const { country: browseCountry, setCountry, COUNTRIES } = useCountry();
    const [target, setTarget] = useState("");
    const [busy, setBusy] = useState(false);
    const [notice, setNotice] = useState("");
    if (!isRecord(user)) return null;
    const accountCountry = safeText(user.country_code, 2).toUpperCase();
    const options = (Array.isArray(COUNTRIES) ? COUNTRIES : [])
        .map((c) => safeText(c.code, 2)).filter((c) => COUNTRY_NAMES[c]);

    const transfer = async () => {
        if (!target || target === accountCountry || busy) return;
        let confirmed = false;
        try {
            confirmed = await confirmDialog(tr(
                "نقل حسابك إلى دولة أخرى يغيّر دولة حسابك، ويمسح مدينتك المحفوظة، ويوقف إعلاناتك النشطة في الدولة الحالية مؤقتًا، وستحتاج لتسجيل الدخول من جديد. متابعة؟")); // i18n-data: Arabic source key, translated via t()/tr() at render
        } catch (_) { confirmed = false; }
        if (!confirmed) return;
        setBusy(true); setNotice("");
        try {
            // country_code alone is only the BROWSE preference on the
            // server (gap-routes updateMe): sending it here claimed a
            // transfer that never happened. The account move needs
            // the explicit pair, confirmed by the dialog above.
            const { data } = await api.put("/users/me", {
                account_country_code: target,
                confirm_country_transfer: true,
            });
            if (!isRecord(data) || data.country_code !== target
                || data.account_country_transferred !== true) {
                throw new Error("country_transfer_unconfirmed");
            }
            setTarget("");
            toast.success(tr("تم نقل دولة الحساب"));
            // The server revokes every session on transfer (stale
            // country claim): sign out locally and land on login
            // instead of leaving a dead session behind.
            if (data.requires_relogin === true) {
                if (typeof logout === "function") await logout();
                window.location.href = "/login";
                return;
            }
            updateUser(data);
        } catch (e) { setNotice(errText(e, tr("تعذر نقل دولة الحساب"))); }
        finally { setBusy(false); }
    };

    return (
        <section className={card} data-testid="countries-panel" id="countries">
            <div className={head}><Globe className="w-5 h-5 text-[var(--primary-text)]" /><h3 className={title}>{tr("الدولة")}</h3></div>
            <label className={muted} htmlFor="browse-country-select">{tr("دولة التصفح")}</label>
            <select id="browse-country-select" data-testid="browse-country-select"
                value={browseCountry || accountCountry}
                onChange={(e) => setCountry(e.target.value)}
                className={`${field} mt-1`}>
                {options.map((code) => (
                    <option key={code} value={code}>{tr(COUNTRY_NAMES[code])}</option>
                ))}
            </select>
            <p className={`${muted} mt-1`}>
                {tr("دولة التصفح تغيّر الإعلانات المعروضة فقط، ولا تغيّر دولة حسابك أو مدينتك.")}
            </p>
            <p className="font-arabic font-bold text-sm text-[var(--text)] mt-4">
                {tr("دولة الحساب")}: {accountCountry ? tr(COUNTRY_NAMES[accountCountry] || accountCountry) : "—"}
            </p>
            <div className="flex gap-2 mt-2">
                <select aria-label={tr("نقل الحساب إلى دولة أخرى")}
                    data-testid="account-country-transfer" value={target}
                    onChange={(e) => setTarget(e.target.value)} className={field}>
                    <option value="">{tr("نقل الحساب إلى دولة أخرى")}</option>
                    {options.filter((c) => c !== accountCountry).map((code) => (
                        <option key={code} value={code}>{tr(COUNTRY_NAMES[code])}</option>
                    ))}
                </select>
                <button type="button" data-testid="account-country-transfer-btn"
                    disabled={!target || busy} onClick={transfer} className={btn}>
                    {busy ? tr("جاري التحميل...") : tr("نقل الحساب")}
                </button>
            </div>
            <Notice text={notice} testid="countries-notice" />
        </section>
    );
}

/* ── Data export ─────────────────────────────────────────────────── */
export async function downloadAccountExport() {
    const { data } = await api.get("/auth/me/export");
    const blob = data instanceof Blob ? data
        : new Blob([JSON.stringify(data, null, 2)],
            { type: "application/json" });
    const url = URL.createObjectURL(blob);
    try {
        const a = document.createElement("a");
        a.href = url;
        a.download = "shaary-my-data.json";
        document.body.appendChild(a);
        a.click();
        a.remove();
    } finally { URL.revokeObjectURL(url); }
}

export function ExportPanel() {
    const [busy, setBusy] = useState(false);
    const [notice, setNotice] = useState("");
    const run = async () => {
        if (busy) return;
        setBusy(true); setNotice("");
        try {
            await downloadAccountExport();
            toast.success(tr("تم تنزيل نسخة بياناتك"));
        } catch (e) { setNotice(errText(e, tr("تعذر تصدير البيانات"))); }
        finally { setBusy(false); }
    };
    return (
        <section className={card} data-testid="export-panel" id="export">
            <div className={head}><Download className="w-5 h-5 text-[var(--primary-text)]" /><h3 className={title}>{tr("نسخة من بياناتي")}</h3></div>
            <p className={muted}>{tr("نزّل ملفاً مقروءاً فيه بيانات حسابك وإعلاناتك ومحادثاتك.")}</p>
            <button type="button" data-testid="export-data-btn" disabled={busy}
                onClick={run} className={`${btn} mt-3`}>
                {busy ? tr("جاري التحميل...") : tr("تنزيل بياناتي")}
            </button>
            <Notice text={notice} testid="export-notice" />
        </section>
    );
}

/* ── Safe deletion: server re-auth + 48h cancel window ─────────── */
// Contract: POST /auth/request-account-deletion { confirm: true,
// current_password? | code? | mfa_code?, reason? } -- the server
// verifies exactly one proof (password when the account has one, a
// fresh OTP/email code, or an MFA code). Social-only accounts get
// 202 confirmation_required (method email_link: confirm from the
// verified inbox; method email_code: enter the emailed code here).
// On success the 48h cancel token is kept in sessionStorage so this
// tab can cancel via the single POST /auth/me/cancel-deletion; the
// same token is emailed (/cancel-deletion page). Status: GET
// /auth/me/deletion-status. Export first (ExportPanel above).
const CANCEL_TOKEN_KEY = "shaary_deletion_cancel_token";
const storedCancelToken = () => {
    try {
        const v = window.sessionStorage.getItem(CANCEL_TOKEN_KEY);
        return typeof v === "string" && v.length >= 16 && v.length <= 256
            ? v : "";
    } catch (_) { return ""; }
};
export function DeleteAccountPanel({ onDeleted }) {
    const { user } = useAuth();
    const [password, setPassword] = useState("");
    const [mfaCode, setMfaCode] = useState("");
    const [code, setCode] = useState("");
    const [reason, setReason] = useState("");
    const [confirmed, setConfirmed] = useState(false);
    const [busy, setBusy] = useState(false);
    const [notice, setNotice] = useState("");
    const [pending, setPending] = useState(null);
    // Which proofs this account has (null = not loaded yet). A
    // social-only account has none: submitting triggers the emailed
    // confirmation instead of a proof field.
    const [proofs, setProofs] = useState(null);
    const [otpTarget, setOtpTarget] = useState(null);
    const [awaitingEmail, setAwaitingEmail] = useState("");
    useEffect(() => {
        let cancelled = false;
        const token = storedCancelToken();
        const path = token
            ? `/auth/me/deletion-status?token=${encodeURIComponent(token)}`
            : "/auth/me/deletion-status";
        api.get(path)
            .then(({ data }) => {
                if (cancelled || !isRecord(data)) return;
                if (data.requested === true) {
                    setPending({
                        deadline: safeText(data.cancel_until, 64),
                        canCancel: data.can_cancel === true,
                    });
                }
            })
            .catch(() => {});
        api.get("/auth/me/identities")
            .then(({ data }) => {
                if (cancelled) return;
                const rows = isRecord(data) && Array.isArray(data.identities)
                    ? data.identities.filter(isRecord) : [];
                const otpRow = rows.find((r) => r.provider === "email_otp"
                    || r.provider === "telegram_otp");
                setProofs((prev) => ({
                    password: rows.some((r) => r.provider === "password"),
                    otp: !!otpRow,
                    mfa: prev ? prev.mfa : undefined,
                }));
                if (otpRow) {
                    setOtpTarget({
                        channel: otpRow.provider === "telegram_otp"
                            ? "telegram" : "email",
                        identifier: safeText(
                            otpRow.provider_subject || otpRow.email, 254),
                    });
                }
            })
            .catch(() => { if (!cancelled) setProofs({ password: true, otp: false }); });
        api.get("/auth/mfa/status")
            .then(({ data }) => {
                if (cancelled) return;
                setProofs((prev) => ({
                    password: prev ? prev.password : true,
                    otp: prev ? prev.otp : false,
                    mfa: isRecord(data) && data.enabled === true,
                }));
            })
            .catch(() => {});
        return () => { cancelled = true; };
    }, []);
    if (!isRecord(user) && !pending) return null;

    const cancelDeletion = async () => {
        if (busy) return;
        setBusy(true); setNotice("");
        try {
            const token = storedCancelToken();
            await api.post("/auth/me/cancel-deletion",
                token ? { confirm: true, token } : { confirm: true });
            try { window.sessionStorage.removeItem(CANCEL_TOKEN_KEY); }
            catch (_) {}
            setPending(null);
            toast.success(tr("تم إلغاء طلب الحذف؛ حسابك باقٍ."));
            window.location.reload();
        } catch (e) { setNotice(errText(e, tr("تعذر إلغاء طلب الحذف"))); }
        finally { setBusy(false); }
    };
    const sendOtpCode = async () => {
        if (busy || !otpTarget || !otpTarget.identifier) return;
        setBusy(true); setNotice("");
        try {
            await api.post("/auth/otp/request", {
                channel: otpTarget.channel,
                identifier: otpTarget.identifier,
                purpose: "verify_contact",
            });
            setNotice(tr("أرسلنا رمز إعادة التأكيد. أدخله ثم أكّد الحذف."));
        } catch (e) { setNotice(errText(e, tr("تعذر إرسال رمز التحقق"))); }
        finally { setBusy(false); }
    };
    const submit = async () => {
        const hasProof = !!password || !!mfaCode.trim() || !!code.trim();
        const needsProof = !proofs || proofs.password || proofs.otp
            || proofs.mfa;
        if (needsProof && !hasProof && awaitingEmail !== "email_code") {
            setNotice(tr("أعد تأكيد هويتك بكلمة المرور أو رمز التحقق بخطوتين قبل الحذف."));
            return;
        }
        if (confirmed !== true) {
            setNotice(tr("فعّل تأكيد فهمك لما سيُحذف قبل المتابعة."));
            return;
        }
        if (busy) return;
        let ok = false;
        try {
            ok = await confirmDialog(tr(
                "سيُعطَّل حسابك فوراً وتُنهى كل جلساتك، ويمكنك إلغاء الطلب خلال 48 ساعة. متابعة؟")); // i18n-data: Arabic source key, translated via t()/tr() at render
        } catch (_) { ok = false; }
        if (!ok) return;
        setBusy(true); setNotice("");
        try {
            const body = { confirm: true };
            if (password) body.current_password = password;
            if (mfaCode.trim()) body.mfa_code = mfaCode.trim();
            if (code.trim()) body.code = code.trim();
            if (reason.trim()) body.reason = reason.trim().slice(0, 500);
            const { data, status } = await api.post(
                "/auth/request-account-deletion", body);
            if (status === 202 || (isRecord(data)
                    && data.status === "confirmation_required")) {
                const method = isRecord(data) ? safeText(data.method, 32) : "";
                setAwaitingEmail(method || "email_link");
                setNotice(method === "email_code"
                    ? tr("أرسلنا رمز تأكيد الحذف إلى بريدك المؤكد. أدخله ثم أكّد الحذف.")
                    : tr("أرسلنا رابط تأكيد الحذف إلى بريدك المؤكد. افتحه وأكّد الحذف من هناك."));
                return;
            }
            const token = isRecord(data)
                ? safeText(data.cancel_token, 256) : "";
            if (token) {
                try {
                    window.sessionStorage.setItem(CANCEL_TOKEN_KEY, token);
                } catch (_) {}
            }
            setPassword(""); setMfaCode(""); setCode("");
            setPending({
                deadline: isRecord(data)
                    ? safeText(data.cancel_deadline, 64) : "",
                canCancel: true,
            });
            toast.success(tr("تم استلام طلب حذف الحساب. يمكنك إلغاؤه خلال 48 ساعة."));
            if (typeof onDeleted === "function") await onDeleted();
        } catch (e) { setNotice(errText(e, tr("تعذر إرسال طلب الحذف"))); }
        finally { setBusy(false); }
    };

    if (pending) {
        return (
            <section className={card} data-testid="delete-pending-panel" id="delete">
                <div className={head}><Trash2 className="w-5 h-5 text-[var(--danger)]" /><h3 className={title}>{tr("طلب حذف قيد التنفيذ")}</h3></div>
                <p className={muted}>
                    {tr("حسابك مجدول للحذف. يمكنك إلغاء الطلب خلال نافذة 48 ساعة من تقديمه.")}
                    {pending.deadline && <> {tr("الموعد النهائي")}: {pending.deadline}</>}
                </p>
                {pending.canCancel && (
                    <button type="button" data-testid="cancel-deletion-btn" disabled={busy}
                        onClick={cancelDeletion} className={`${btn} mt-3`}>
                        {busy ? tr("جاري التحميل...") : tr("إلغاء طلب الحذف")}
                    </button>
                )}
                <Notice text={notice} testid="delete-notice" />
            </section>
        );
    }
    const showPassword = !proofs || proofs.password;
    const showMfa = !proofs || proofs.mfa;
    const showCode = !proofs || proofs.otp || awaitingEmail === "email_code";
    return (
        <section className={card} data-testid="delete-account-panel" id="delete">
            <div className={head}><Trash2 className="w-5 h-5 text-[var(--danger)]" /><h3 className={title}>{tr("حذف الحساب")}</h3></div>
            <p className={muted}>
                {tr("يُعطَّل حسابك فوراً وتُنهى جلساتك، ثم تُحذف بياناتك الشخصية وإعلاناتك وصورك نهائياً بعد نافذة إلغاء مدتها 48 ساعة. قد تبقى سجلات محدودة يفرضها القانون. نزّل نسخة بياناتك أولاً إن أردت الاحتفاظ بها.")}
            </p>
            <div className="space-y-2 mt-3">
                <p className={muted}>{tr("أعد تأكيد هويتك قبل الحذف؛ وسيلة واحدة تكفي.")}</p>
                {showPassword && (
                    <input aria-label={tr("كلمة المرور الحالية")} data-testid="delete-password"
                        type="password" autoComplete="current-password" value={password}
                        maxLength={PASSWORD_MAX}
                        onChange={(e) => setPassword(e.target.value.slice(0, PASSWORD_MAX))}
                        placeholder={tr("كلمة المرور الحالية")} className={field} />
                )}
                {showMfa && (
                    <input aria-label={tr("رمز التحقق بخطوتين")} data-testid="delete-mfa-code"
                        type="text" autoComplete="one-time-code" value={mfaCode}
                        maxLength={32}
                        onChange={(e) => setMfaCode(e.target.value.slice(0, 32))}
                        placeholder={tr("رمز التحقق بخطوتين")} className={field} />
                )}
                {showCode && (
                    <input aria-label={tr("رمز التأكيد")} data-testid="delete-otp-code"
                        type="text" inputMode="numeric" autoComplete="one-time-code" value={code}
                        maxLength={12}
                        onChange={(e) => setCode(e.target.value.replace(/\D/g, "").slice(0, 12))}
                        placeholder={tr("رمز التأكيد")} className={field} />
                )}
                {proofs && proofs.otp && otpTarget && (
                    <button type="button" data-testid="delete-send-code" disabled={busy}
                        onClick={sendOtpCode} className={ghost}>
                        {tr("إرسال رمز إعادة التأكيد")}
                    </button>
                )}
                <input aria-label={tr("سبب الحذف (اختياري)")} data-testid="delete-reason"
                    value={reason} maxLength={500}
                    onChange={(e) => setReason(e.target.value.slice(0, 500))}
                    placeholder={tr("سبب الحذف (اختياري)")} className={field} />
                <label className="flex items-start gap-2 text-xs text-[var(--text-muted)] font-arabic-body">
                    <input type="checkbox" data-testid="delete-confirm-check"
                        checked={confirmed === true}
                        onChange={(e) => setConfirmed(e.target.checked === true)}
                        className="mt-0.5" />
                    <span>{tr("أفهم أن حسابي سيُعطَّل فوراً وأن الحذف نهائي بعد 48 ساعة ما لم ألغه.")}</span>
                </label>
                <HoldToConfirmButton data-testid="delete-account-btn" disabled={busy}
                    onConfirm={submit}
                    hint={tr("اضغط مطولاً للتأكيد")}
                    className="w-full bg-[var(--danger)]/10 text-[var(--danger)] rounded-2xl p-4 font-arabic font-bold text-sm flex items-center justify-center gap-2 disabled:opacity-50">
                    <Trash2 className="w-4 h-4" />{busy ? tr("جاري التحميل...") : tr("طلب حذف الحساب")}
                </HoldToConfirmButton>
            </div>
            <Notice text={notice} testid="delete-notice" />
        </section>
    );
}

export function AccountSettingsPanels({ onDeleted }) {
    return (
        <>
            <IdentityPanel />
            <EmailChangePanel />
            <PasswordChangePanel />
            <IdentitiesPanel />
            <PrivacyPanel />
            <CountriesPanel />
            <ExportPanel />
            <DeleteAccountPanel onDeleted={onDeleted} />
        </>
    );
}

