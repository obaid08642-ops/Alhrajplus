import { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { Icon } from "../../components/ui";
import api from "@/lib/api";
import { tr } from "@/contexts/I18nContext";
import {
    normalizeSellerTrust, trustMeaningLines, kycLockState,
    IDENTITY_BLOCKED_MEANING_KEY, KYC_LOCKED_REASON_KEY,
} from "@/lib/trust";
import TrustBadge from "@/components/listings/TrustBadge";

// S09 «بياناتي وشاراتي وخصوصيتي»: every badge the owner holds with // i18n-allow: S09 assertion/matcher/comment
// its written meaning, expiry, and how to cancel/delete it — only
// actions that really exist are offered; missing self-service
// deletion is stated honestly instead of faking a button.

const isRecord = (v) => Boolean(v) && typeof v === "object" && !Array.isArray(v);
const safeText = (v, cap) => (typeof v === "string" ? v.slice(0, cap) : "");
const safeDate = (v) => {
    if (typeof v !== "string" && typeof v !== "number") return "";
    const d = new Date(v);
    return Number.isNaN(d.getTime()) ? "" : d.toLocaleDateString();
};

function Row({ testid, title, state, meaning, expiry, cancel }) {
    return (
        <div data-testid={testid} className="rounded-2xl border border-[var(--border)] bg-[var(--surface-elevated)] p-3">
            <p className="text-sm font-arabic font-bold text-[var(--text)]">
                {title}
                {state ? <span className="text-xs font-arabic-body font-bold text-[var(--text-muted)]"> — {state}</span> : null}
            </p>
            {meaning && <p className="text-xs leading-6 font-arabic-body text-[var(--text-muted)] mt-1">{meaning}</p>}
            {expiry && (
                <p className="text-xs leading-6 font-arabic-body text-[var(--text-muted)]">
                    <span className="font-bold">{tr("الانتهاء:")}</span> {expiry}
                </p>
            )}
            {cancel && (
                <p className="text-xs leading-6 font-arabic-body text-[var(--text-muted)]">
                    <span className="font-bold">{tr("الإلغاء والحذف:")}</span> {cancel}
                </p>
            )}
        </div>
    );
}

export default function MyTrustDataPanel({ user, verification }) {
    const [trust, setTrust] = useState(null);
    const [kyc, setKyc] = useState(null);
    const seqRef = useRef(0);
    useEffect(() => {
        const seq = ++seqRef.current;
        api.get("/users/me/trust").then(({ data }) => {
            if (seqRef.current === seq) setTrust(isRecord(data) ? data : null);
        }).catch(() => { if (seqRef.current === seq) setTrust(null); });
        api.get("/users/me/kyc").then(({ data }) => {
            if (seqRef.current === seq) setKyc(isRecord(data) ? data : null);
        }).catch(() => { if (seqRef.current === seq) setKyc(null); });
    }, []);

    if (!isRecord(user)) return null;
    const phoneVerified = user.phone_verified === true;
    const emailVerified = user.email_verified === true;
    const identityVerified = isRecord(verification)
        ? verification.tier === "identity" : user.verified === true;
    const identityExpiry = isRecord(verification)
        ? safeDate(verification.identity_expires_at) : "";
    const identityExpired = isRecord(verification)
        && verification.identity_expired === true;
    const normTrust = normalizeSellerTrust(trust);
    const lock = kycLockState(kyc);
    const kycBadge = isRecord(kyc) && kyc.badge_active === true;
    const kycExpiry = isRecord(kyc) ? safeDate(kyc.badge_expires_at) : "";
    const kycPending = isRecord(kyc) && safeText(kyc.status, 32) === "pending";
    const meaningOf = (id) => {
        const line = trustMeaningLines(trust).find((l) => l.id === id);
        return line ? tr(line.key).replace("{n}", String(line.n ?? 0)) : "";
    };

    return (
        <section data-testid="my-trust-data-panel" className="bg-[var(--surface)] rounded-[20px] p-5 border border-[var(--border)] mb-6">
            <div className="flex items-center gap-3 mb-1">
                <Icon name="shield" className="w-6 h-6 text-[var(--primary-text)]" />
                <h3 className="font-arabic font-black text-base text-[var(--text)]">
                    {tr("بياناتي وشاراتي وخصوصيتي")}
                </h3>
                {normTrust && <TrustBadge trust={normTrust} />}
            </div>
            <p className="text-xs leading-6 text-[var(--text-muted)] font-arabic-body mb-3">
                {tr("ما يظهر للآخرين وما يبقى خاصًا، ومعنى كل شارة ومتى تنتهي وكيف تلغيها أو تحذفها.")}
            </p>
            <div className="grid gap-2">
                <Row testid="my-data-phone"
                    title={tr("جوال موثّق")}
                    state={phoneVerified ? tr("موثّق") : tr("غير مؤكد بعد")}
                    meaning={phoneVerified
                        ? meaningOf("phone_verified")
                            || tr("هاتف مؤكد: أثبت صاحب الحساب امتلاك الرقم نفسه وقت التأكيد — لا يثبت هويته الرسمية")
                        : tr("تأكيد الهاتف يثبت امتلاك الرقم فقط، ولا يثبت هويتك الرسمية.")}
                    expiry={tr("لا تاريخ انتهاء معلن؛ يبقى التأكيد مرتبطًا بهذا الرقم وينتهي عند تغيير الرقم حتى تؤكد الرقم الجديد")}
                    cancel={tr("إلغاء الظهور: أخفِ رقمك عن المشترين من زر إظهار/إخفاء الجوال أعلاه. حذف الرقم نفسه غير متاح ذاتيًا حاليًا؛ تغيير الرقم يلغي تأكيد الرقم القديم.")} />
                <Row testid="my-data-email"
                    title={tr("بريد موثّق")}
                    state={emailVerified ? tr("موثّق") : tr("غير مؤكد بعد")}
                    meaning={tr("بريد مؤكد: أثبت صاحب الحساب الوصول إلى بريده — لا يثبت هويته الرسمية")}
                    expiry={tr("يبقى مرتبطًا ببريدك الحالي وينتهي عند تغيير البريد حتى تؤكد البريد الجديد")}
                    cancel={tr("تغيير البريد من إعدادات الحساب يلغي تأكيد البريد القديم تلقائيًا.")} />
                <Row testid="my-data-identity"
                    title={tr("هوية موثّقة")}
                    state={identityVerified || kycBadge
                        ? tr("موثّق")
                        : identityExpired ? tr("انتهى توثيق الهوية") : tr("غير مؤكد بعد")}
                    meaning={identityVerified || kycBadge
                        ? tr("هوية رسمية رُوجعت مستنداتها وقت المراجعة — ليست ضمانًا للبائع أو لأي صفقة")
                        : `${tr(IDENTITY_BLOCKED_MEANING_KEY)} ${lock.known && lock.locked ? tr(KYC_LOCKED_REASON_KEY) : ""}`}
                    expiry={kycExpiry || identityExpiry
                        ? `${tr("سارٍ حتى")} ${kycExpiry || identityExpiry}`
                        : tr("لا شارة هوية سارية لديك حاليًا فلا تاريخ انتهاء لها")}
                    cancel={kycBadge || kycPending
                        ? tr("اسحب الموافقة من لوحة توثيق الهوية أدناه فيُحذف المستند وتُلغى الشارة")
                        : tr("لا مستند محفوظ لديك حاليًا فلا شيء لحذفه")} />
                {normTrust && (
                    <Row testid="my-data-trust-level"
                        title={tr("درجة الموثوقية")}
                        state={normTrust.score != null ? `${normTrust.score}/100` : ""}
                        meaning={meaningOf(`tier-${normTrust.tier}`)}
                        expiry={tr("يتغير المستوى تلقائيًا مع إشاراتك، والبلاغات المفتوحة قد تخفضه؛ لا يُشترى ولا يُلغى يدويًا")}
                        cancel={tr("لا زر حذف للمستوى؛ إغلاق الحساب من طلب حذف الحساب ينهي ظهوره")} />
                )}
                <Row testid="my-data-privacy"
                    title={tr("الخصوصية")}
                    meaning={`${tr("يظهر للآخرين: اسمك ومدينتك وشاراتك ومستوى ثقتك، ورقم هاتفك فقط إذا أبقيت إظهاره مفعّلًا.")} ${tr("يبقى خاصًا: بريدك ورقم مستندك وبيانات جلستك لا تظهر للمشترين.")}`}
                    cancel={tr("حذف الحساب وكل بياناته: من الإعدادات ← طلب حذف الحساب، ويُراجع الطلب قبل التنفيذ.")} />
            </div>
            <p className="mt-3 flex flex-wrap gap-3 text-xs font-arabic font-bold">
                <Link to="/settings" className="text-[var(--primary-text)] hover:underline inline-flex items-center min-h-12">{tr("الإعدادات")}</Link>
                <Link to="/privacy" className="text-[var(--primary-text)] hover:underline inline-flex items-center min-h-12">{tr("سياسة الخصوصية")}</Link>
            </p>
        </section>
    );
}
