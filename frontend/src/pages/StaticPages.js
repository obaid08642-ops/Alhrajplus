import { Link, useNavigate } from "react-router-dom";
import { ArrowLeft, ChevronLeft, Bell, Globe, Shield, FileText, Info, Mail, HelpCircle, Lock, Trash2, Moon } from "lucide-react";
import { useAuth } from "@/contexts/AuthContext";
import { useTheme } from "@/contexts/ThemeContext";
import { useI18n, tr } from "@/contexts/I18nContext";
import { useEffect, useState } from "react";
import api from "@/lib/api";
import NotificationsPanel from "@/components/NotificationsPanel";
import { SessionsPanel, ResendVerificationButton } from "@/components/account/AccountPanels";
import { toast } from "sonner";

function MfaSecurityPanel() {
    const { tr } = useI18n();
    const [status, setStatus] = useState(null);
    const [setup, setSetup] = useState(null);
    const [code, setCode] = useState("");
    const [notice, setNotice] = useState("");
    const [busy, setBusy] = useState(false);
    const refresh = async () => { try { const { data } = await api.get("/auth/mfa/status"); setStatus(data); } catch { setStatus(null); } };
    useEffect(() => { refresh(); }, []);
    const enroll = async () => { setBusy(true); setNotice(""); try { const { data } = await api.post("/auth/mfa/enroll"); setSetup(data); } catch (e) { setNotice(e.response?.data?.detail || tr("تعذر بدء التحقق الثنائي")); } finally { setBusy(false); } };
    const verify = async () => { setBusy(true); setNotice(""); try { const { data } = await api.post("/auth/mfa/enroll/verify", { code }); setSetup({ ...setup, recovery_codes: data.recovery_codes, done: true }); setCode(""); await refresh(); } catch (e) { setNotice(e.response?.data?.detail || tr("رمز التحقق غير صحيح")); } finally { setBusy(false); } };
    const regenerate = async () => { setBusy(true); setNotice(""); try { const { data } = await api.post("/auth/mfa/recovery-codes", { code }); setSetup({ recovery_codes: data.recovery_codes, done: true }); setCode(""); await refresh(); setNotice(tr("تم إنشاء رموز استرداد جديدة")); } catch (e) { setNotice(e.response?.data?.detail || tr("أدخل رمز التحقق الحالي")); } finally { setBusy(false); } };
    const disable = async () => { setBusy(true); setNotice(""); try { await api.post("/auth/mfa/disable", { code }); setCode(""); setSetup(null); await refresh(); setNotice(tr("تم تعطيل التحقق الثنائي. سجّل الدخول مرة أخرى.")); } catch (e) { setNotice(e.response?.data?.detail || tr("رمز التحقق غير صحيح")); } finally { setBusy(false); } };
    return <section className="bg-[var(--surface)] rounded-2xl border border-[var(--border)] p-4 mb-3" data-testid="mfa-security-panel"><div className="flex items-center gap-3 mb-2"><Shield className="w-5 h-5 text-[var(--primary)]" /><div><h2 className="font-arabic font-bold text-sm text-[var(--text)]">{tr("التحقق بخطوتين")}</h2><p className="text-xs text-[var(--text-muted)] font-arabic-body">{status?.enabled ? tr("مفعّل لحماية تسجيل الدخول") : tr("أضف تطبيق مصادقة لحماية حسابك")}</p></div></div>{notice && <p className="text-xs text-[var(--danger)] mb-2">{notice}</p>}{setup?.recovery_codes ? <div className="rounded-xl bg-[var(--warning)]/10 p-3 text-xs text-[var(--text)]"><b>{tr("احفظ رموز الاسترداد الآن؛ لن تظهر مرة أخرى.")}</b><p className="mt-2 break-all font-mono">{setup.recovery_codes.join(" · ")}</p></div> : setup ? <div className="space-y-2"><p className="text-xs text-[var(--text-muted)]">{tr("أضف هذا المفتاح في تطبيق المصادقة ثم أدخل الرمز:")}</p><code className="block break-all rounded-lg bg-[var(--surface-elevated)] p-2 text-xs">{setup.secret}</code><input value={code} onChange={(e) => setCode(e.target.value)} placeholder={tr("رمز من 6 أرقام")} className="w-full rounded-xl bg-[var(--surface-elevated)] border border-[var(--border)] px-3 py-2 text-sm" /><button disabled={busy} onClick={verify} className="bg-[var(--primary)] text-[var(--primary-fg)] px-4 py-2 rounded-xl text-xs font-bold">{tr("تأكيد وتفعيل")}</button></div> : status?.enabled ? <><div className="flex gap-2"><input value={code} onChange={(e) => setCode(e.target.value)} placeholder={tr("رمز للتحكم بالحماية")} className="flex-1 rounded-xl bg-[var(--surface-elevated)] border border-[var(--border)] px-3 py-2 text-sm" /><button disabled={busy} onClick={regenerate} className="border border-[var(--border)] px-3 rounded-xl text-xs font-bold text-[var(--text)]" data-testid="mfa-regenerate-recovery">{tr("إنشاء رموز جديدة")}</button><button disabled={busy} onClick={disable} className="text-red-600 border border-red-500/40 px-3 rounded-xl text-xs font-bold">{tr("تعطيل")}</button></div><p className="text-[11px] text-[var(--text-muted)] font-arabic-body mt-2" data-testid="mfa-recovery-remaining">{tr("رموز الاسترداد المتبقية")}: {status.recovery_codes_remaining ?? "—"}</p></> : <button disabled={busy} onClick={enroll} className="bg-[var(--primary)] text-[var(--primary-fg)] px-4 py-2 rounded-xl text-xs font-bold">{tr("تفعيل التحقق بخطوتين")}</button>}</section>;
}

export function SettingsPage() {
    const { user, logout } = useAuth();
    const { themeMode, setThemeMode, isDark } = useTheme();
    const { t, lang, setLang, available, tr, isAutoLanguage } = useI18n();
    const nav = useNavigate();

    const languageLabel = (code) => ({
        auto: tr("تلقائي حسب الجهاز"),
        ar: tr("العربية"),
        en: "English",
        ur: "اردو",
        hi: "हिन्दी",
        bn: "বাংলা",
        fr: "Français",
    })[code] || code;

    const items = [
        { icon: Lock, label: tr("الأمان والخصوصية"), to: "#", desc: tr("كلمة المرور، حذف الحساب، البيانات") },
        { icon: HelpCircle, label: tr("المساعدة والدعم"), to: "/contact", desc: tr("تواصل معنا، الأسئلة الشائعة") },
        { icon: FileText, label: tr("الشروط والأحكام"), to: "/terms" },
        { icon: Shield, label: tr("سياسة الخصوصية"), to: "/privacy" },
        { icon: Info, label: tr("عن التطبيق"), to: "/about" },
    ];

    const deleteAccount = async () => {
        if (!window.confirm(tr("سيتم تعطيل حسابك. هل أنت متأكد؟"))) return;
        try {
            await api.post("/auth/request-account-deletion");
            toast.success(tr("تم استلام طلب حذف الحساب. سيتم مراجعته من قبل الإدارة خلال 48 ساعة."));
        } catch (_) { toast.error(tr("تعذر إرسال الطلب")); }
    };

    return (
        <div className="max-w-3xl mx-auto px-3 sm:px-6 py-4 pb-24">
            <div className="flex items-center gap-2 mb-5">
                <Link to="/profile" className="text-[var(--text-muted)]"><ArrowLeft className="w-5 h-5" /></Link>
                <h1 className="font-arabic font-black text-2xl text-[var(--text)]">{tr("الإعدادات")}</h1>
            </div>

            {/* Theme + Lang quick toggles */}
            <div className="bg-[var(--surface)] rounded-2xl p-4 border border-[var(--border)] mb-3">
                <div className="flex items-center justify-between py-2">
                    <div className="flex items-center gap-3">
                        <Moon className="w-5 h-5 text-[var(--primary)]" />
                        <span className="font-arabic font-bold text-sm text-[var(--text)]">{tr("الوضع الداكن")}</span>
                    </div>
                    <select value={themeMode === "system" ? (isDark ? "dark" : "light") : themeMode} onChange={(e) => setThemeMode(e.target.value)} data-testid="settings-theme-select" className="bg-[var(--surface-elevated)] rounded-xl px-3 py-1.5 text-xs border border-[var(--border)] text-[var(--text)] outline-none font-arabic-body">
                        <option value="light">{tr("فاتح")}</option>
                        <option value="dark">{tr("داكن")}</option>
                    </select>
                </div>
                <div className="flex items-center justify-between py-2 border-t border-[var(--border)]">
                    <div className="flex items-center gap-3">
                        <Globe className="w-5 h-5 text-[var(--primary)]" />
                        <span className="font-arabic font-bold text-sm text-[var(--text)]">{tr("اللغة")}</span>
                    </div>
                    <select value={isAutoLanguage ? "auto" : lang} onChange={(e) => setLang(e.target.value)} data-testid="settings-lang-select" className="bg-[var(--surface-elevated)] rounded-xl px-3 py-1.5 text-xs border border-[var(--border)] text-[var(--text)] outline-none font-arabic-body">
                        {available.map((l) => <option key={l} value={l}>{languageLabel(l)}</option>)}
                    </select>
                </div>
            </div>

            {user && <MfaSecurityPanel />}
            {user && <SessionsPanel />}
            {user && <ResendVerificationButton />}

            <div className="bg-[var(--surface)] rounded-2xl border border-[var(--border)] divide-y divide-[var(--border)] mb-3 overflow-hidden">
                {items.map((it) => (
                    <Link key={it.label} to={it.to} data-testid={`settings-${it.label}`} className="flex items-center gap-3 p-4 hover:bg-[var(--surface-elevated)]">
                        <it.icon className="w-5 h-5 text-[var(--primary)] shrink-0" />
                        <div className="flex-1">
                            <div className="font-arabic font-bold text-sm text-[var(--text)]">{it.label}</div>
                            {it.desc && <div className="text-xs text-[var(--text-muted)] font-arabic-body mt-0.5">{it.desc}</div>}
                        </div>
                        <ChevronLeft className="w-4 h-4 text-[var(--text-muted)] rotate-180" />
                    </Link>
                ))}
            </div>

            {user && <NotificationsPanel />}

            <button data-testid="delete-account-btn" onClick={deleteAccount} className="w-full bg-red-50 dark:bg-red-900/20 text-red-600 rounded-2xl p-4 font-arabic font-bold text-sm flex items-center justify-center gap-2">
                <Trash2 className="w-4 h-4" /> {tr("طلب حذف الحساب")}
            </button>
        </div>
    );
}

export function StaticPage({ title, children }) {
    return (
        <div className="max-w-3xl mx-auto px-3 sm:px-6 py-4 pb-24">
            <Link to="/profile" className="text-sm text-[var(--text-muted)] hover:text-[var(--primary)] font-arabic-body inline-flex items-center gap-1 mb-3"><ArrowLeft className="w-4 h-4" />{tr(" العودة")}</Link>
            <h1 className="font-arabic font-black text-2xl sm:text-3xl text-[var(--text)] mb-5">{title}</h1>
            <div className="bg-[var(--surface)] rounded-3xl p-6 border border-[var(--border)] font-arabic-body text-sm text-[var(--text)] leading-relaxed space-y-4">
                {children}
            </div>
        </div>
    );
}

export function TermsPage() {
    return (
        <StaticPage title={tr("الشروط والأحكام")}>
            <p>{tr("أهلاً بك في الحراج بلس. باستخدامك هذا التطبيق فإنك توافق على الشروط التالية:")}</p>
            <p>{tr("1. الحراج بلس منصة وسيطة فقط لربط البائعين بالمشترين، ولا نتلقى أي مدفوعات أو نضمن أي صفقة.")}</p>
            <p>{tr("2. يلتزم البائع بصحة المعلومات والصور المعروضة، ويتحمل وحده مسؤولية محتوى إعلانه.")}</p>
            <p>{tr("3. يُمنع نشر أي محتوى مخالف للأنظمة أو الذوق العام، وستُحذف الإعلانات المخالفة فوراً.")}</p>
            <p>{tr("4. ننصح بعقد الصفقات في أماكن عامة آمنة، والتحقق من المنتج قبل الدفع.")}</p>
            <p>{tr("5. تحتفظ إدارة الحراج بلس بحقها في تعليق أو حذف أي حساب يخالف الشروط.")}</p>
        </StaticPage>
    );
}
export function PrivacyPage() {
    return (
        <StaticPage title={tr("سياسة الخصوصية")}>
            <p>{tr("نحرص على حماية بياناتك. إليك ما نجمعه وكيف نستخدمه:")}</p>
            <p>{tr("• البريد الإلكتروني ورقم الجوال — لإنشاء حسابك والتواصل معك.")}</p>
            <p>{tr("• الموقع الجغرافي — لعرض الإعلانات القريبة منك (اختياري).")}</p>
            <p>{tr("• الصور والوسائط — لرفع إعلاناتك فقط.")}</p>
            <p>{tr("• لا نبيع بياناتك لأي طرف ثالث.")}</p>
            <p>{tr("• يمكنك طلب حذف حسابك في أي وقت من الإعدادات.")}</p>
        </StaticPage>
    );
}
export function AboutPage() {
    return (
        <StaticPage title={tr("عن الحراج بلس")}>
            <div className="flex justify-center mb-4">
                <img src="/logo-haraj.png" alt="logo" className="w-24 h-24 object-contain" />
            </div>
            <p>{tr("الحراج بلس هي منصة بيع وشراء عربية حديثة لدول الخليج، مدعومة بالذكاء الاصطناعي لجعل عملية البيع والشراء أسرع وأذكى وأكثر أماناً.")}</p>
            <p>{tr("نهدف إلى ربط البائعين والمشترين في الخليج العربي عبر تجربة فاخرة وسلسة، مع ميزات حصرية مثل:")}</p>
            <ul className="list-disc ms-5 space-y-1">
                <li>{tr("اقتراح السعر بالذكاء الاصطناعي")}</li>
                <li>{tr("عارض صور احترافي وفيديو")}</li>
                <li>{tr("شات مباشر بكل الوسائط")}</li>
                <li>{tr("خرائط وإعلانات قريبة منك")}</li>
                <li>{tr("5+ لغات لخدمة كل المقيمين")}</li>
            </ul>
            <p className="text-center font-bold text-[var(--primary)] mt-4">{tr("الإصدار 1.5 — 2026")}</p>
        </StaticPage>
    );
}
export function ContactPage() {
    const [form, setForm] = useState({ subject: "", message: "" });
    const [busy, setBusy] = useState(false);
    const [ok, setOk] = useState(false);
    const submit = async (e) => {
        e.preventDefault(); setBusy(true);
        try {
            await api.post("/contact", form);
            setOk(true); setForm({ subject: "", message: "" });
        } catch (_) {} finally { setBusy(false); }
    };
    return (
        <StaticPage title={tr("تواصل معنا")}>
            <p className="font-bold">{tr("للأعمال والإعلان وطلبات الشراكة:")}</p>
            <p>📧 contact@alhraj.online</p>
            <p>📧 support@alhraj.online</p>
            <p>{tr("🌐 الموقع: alhraj.online")}</p>
            <p>{tr("💬 آلية التواصل: عند إرسال هذا النموذج تصلنا رسالتك على لوحة الإدارة وسيتم الرد على بريدك الإلكتروني خلال 24-48 ساعة. تأكد من إدخال بريد إلكتروني صحيح.")}</p>
            {ok ? (
                <div className="bg-[var(--success)]/10 text-[var(--success)] rounded-xl p-3 font-bold">{tr("✅ تم استلام رسالتك. سنرد عليك قريباً.")}</div>
            ) : (
                <form onSubmit={submit} className="space-y-3">
                    <input data-testid="contact-subject" required value={form.subject} onChange={(e) => setForm({ ...form, subject: e.target.value })} placeholder={tr("الموضوع")} className="w-full bg-[var(--surface-elevated)] rounded-xl px-3 py-2.5 text-sm border border-[var(--border)] text-[var(--text)] outline-none focus:border-[var(--primary)]" />
                    <textarea data-testid="contact-message" required rows={5} value={form.message} onChange={(e) => setForm({ ...form, message: e.target.value })} placeholder={tr("اكتب رسالتك...")} className="w-full bg-[var(--surface-elevated)] rounded-xl px-3 py-2.5 text-sm border border-[var(--border)] text-[var(--text)] outline-none focus:border-[var(--primary)]"></textarea>
                    <button data-testid="contact-send" disabled={busy} className="bg-[var(--primary)] text-[var(--primary-fg)] px-5 py-2.5 rounded-full font-bold text-sm font-arabic disabled:opacity-50">
                        {busy ? tr("جاري الإرسال...") : tr("إرسال")}
                    </button>
                </form>
            )}
        </StaticPage>
    );
}
