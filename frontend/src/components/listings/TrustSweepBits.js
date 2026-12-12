import { useState } from "react";
import { BadgeCheck, Camera, HandCoins, ShieldCheck } from "lucide-react";
import { toast } from "sonner";
import api, { formatApiError } from "@/lib/api";
import { tr } from "@/contexts/I18nContext";
import {
    VERIFICATION_LEVEL_LABELS, VERIFICATION_STATUS_LABELS,
    labelOf, possessionFresh,
} from "@/lib/trustSweep";

// Final sweep Phase B detail bits: fresh possession badge (honest
// basis), public minimum-offer floor, seller verification levels,
// and owner actions (possession challenge, offer to interested).

const fmtDate = (iso) => {
    if (!iso) return "";
    const d = new Date(iso);
    return Number.isNaN(d.getTime()) ? "" : d.toLocaleString();
};

const inputCls = "w-full bg-[var(--surface-elevated)] rounded-xl px-3 py-3 border border-[var(--border)] text-[var(--text)] outline-none focus:border-[var(--primary)] mb-3";
const primaryBtn = "w-full bg-[var(--primary)] text-[var(--primary-fg)] rounded-xl py-3 font-black disabled:opacity-60 min-h-11";
const ghostBtn = "w-full border border-[var(--border)] text-[var(--text)] rounded-xl py-2.5 font-black disabled:opacity-60 min-h-11";

export function PossessionBadge({ listing }) {
    if (!possessionFresh(listing)) return null;
    return (
        <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 px-2 py-0.5 text-[10px] font-black font-arabic">
            <BadgeCheck className="w-3 h-3" />
            {tr("صورة حيازة حديثة")}
        </span>
    );
}

export function TrustDetailBlocks({ listing }) {
    const possession = possessionFresh(listing)
        ? listing.possession : null;
    const minOffer = listing?.min_offer;
    const verification = listing?.seller_verification;
    if (!possession && !minOffer && !verification) return null;
    return (
        <div className="space-y-3">
            {possession && (
                <section className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4 font-arabic">
                    <h3 className="flex items-center gap-2 font-black text-sm text-[var(--text)] mb-2">
                        <Camera className="w-4 h-4 text-emerald-600" />
                        {tr("صورة حيازة حديثة بتحدي رمز")}
                    </h3>
                    <img src={possession.photo_url} alt=""
                        className="w-full max-h-64 object-cover rounded-xl mb-2" />
                    <p className="text-sm text-[var(--text-muted)]">
                        {tr("صوّر البائع السلعة بجانب رمز لمرة واحدة بتاريخ")}
                        {" "}{fmtDate(possession.completed_at)}
                        {" — "}{tr("الشارة تنتهي")}
                        {" "}{fmtDate(possession.badge_expires_at)}
                        {". "}{possession.platform_ocr_verified
                            ? tr("قرأت المنصة الرمز داخل الصورة آليًا وطابقته مع رمز التحدي.")
                            : tr("المنصة تحققت من الرمز وملكية الرفع، ولم تقرأ الرمز داخل الصورة آليًا — عاين الصورة بنفسك.")}
                    </p>
                </section>
            )}
            {minOffer && (
                <section className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4 font-arabic">
                    <h3 className="flex items-center gap-2 font-black text-sm text-[var(--text)] mb-2">
                        <HandCoins className="w-4 h-4 text-[var(--primary)]" />
                        {tr("الحد الأدنى للعروض")}
                    </h3>
                    <p className="text-sm text-[var(--text-muted)]">
                        {tr("العروض الأقل من")}{" "}
                        <b className="text-[var(--text)]">
                            {Number(minOffer.amount).toLocaleString()}
                            {" "}{minOffer.currency_code || ""}</b>
                        {" "}{tr("تُرفض تلقائيًا دون إزعاج البائع.")}
                    </p>
                </section>
            )}
            {verification && (
                <section className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4 font-arabic">
                    <h3 className="flex items-center gap-2 font-black text-sm text-[var(--text)] mb-2">
                        <ShieldCheck className="w-4 h-4 text-[var(--primary)]" />
                        {tr("مستويات توثيق البائع")}
                    </h3>
                    <ul className="text-sm space-y-1.5">
                        {(verification.levels || []).map((level) => (
                            <li key={level.key}
                                className="flex flex-wrap gap-2">
                                <span className="font-black text-[var(--text)]">
                                    {tr(labelOf(
                                        VERIFICATION_LEVEL_LABELS,
                                        level.key) || level.key)}:
                                </span>
                                <span className={level.status === "verified"
                                    ? "text-emerald-600 font-bold"
                                    : "text-[var(--text-muted)]"}>
                                    {tr(labelOf(
                                        VERIFICATION_STATUS_LABELS,
                                        level.status) || level.status)}
                                </span>
                                {level.key === "licence"
                                    && level.number_masked && (
                                    <span dir="ltr"
                                        className="text-[var(--text-muted)]">
                                        {level.number_masked}</span>
                                )}
                            </li>
                        ))}
                    </ul>
                </section>
            )}
        </div>
    );
}

function Modal({ title, onClose, children }) {
    return (
        <div className="fixed inset-0 z-50 bg-black/60 flex items-end sm:items-center justify-center p-3"
            role="dialog" aria-modal="true" aria-label={title}>
            <div className="w-full max-w-md max-h-[92dvh] overflow-y-auto bg-[var(--surface)] rounded-3xl border border-[var(--border)] shadow-2xl p-5 font-arabic">
                <div className="flex items-center justify-between mb-3">
                    <h3 className="font-black text-[var(--text)]">{title}</h3>
                    <button type="button" onClick={onClose}
                        className="text-[var(--text-muted)] text-xl min-w-11 min-h-11"
                        aria-label={tr("إغلاق")}>×</button>
                </div>
                {children}
            </div>
        </div>
    );
}

async function uploadPossessionPhoto(file) {
    const { data: sig } = await api.get("/cloudinary/signature", {
        params: { resource_type: "image", folder: "listings" },
    });
    const fd = new FormData();
    fd.append("file", file);
    fd.append("api_key", sig.api_key);
    fd.append("timestamp", sig.timestamp);
    fd.append("signature", sig.signature);
    fd.append("folder", sig.folder);
    const resp = await fetch(
        `https://api.cloudinary.com/v1_1/${sig.cloud_name}/image/upload`,
        { method: "POST", body: fd });
    if (!resp.ok) throw new Error("upload_failed");
    const out = await resp.json();
    return out.secure_url;
}

export function PossessionAction({ listing }) {
    const [open, setOpen] = useState(false);
    const [challenge, setChallenge] = useState(null);
    const [photoUrl, setPhotoUrl] = useState("");
    const [busy, setBusy] = useState(false);
    if (listing.status !== "active") return null;

    const start = async () => {
        setBusy(true);
        try {
            const { data } = await api.post(
                `/listings/${listing.id}/possession-challenge`, {});
            setChallenge(data);
        } catch (err) {
            toast.error(formatApiError(err.response?.data?.detail)
                || tr("تعذر بدء التحدي"));
        } finally { setBusy(false); }
    };

    const complete = async (e) => {
        e.preventDefault();
        setBusy(true);
        try {
            await api.post(
                `/listings/${listing.id}/possession-challenge/complete`,
                { code: challenge.code, photo_url: photoUrl });
            toast.success(tr("ظهرت شارة الحيازة الحديثة على إعلانك"));
            setOpen(false);
            window.location.reload();
        } catch (err) {
            toast.error(formatApiError(err.response?.data?.detail)
                || tr("تعذر إكمال التحدي"));
        } finally { setBusy(false); }
    };

    return (
        <>
            <button type="button" onClick={() => setOpen(true)}
                className="bg-emerald-500/10 hover:bg-emerald-500/20 text-emerald-700 dark:text-emerald-300 rounded-full px-3 py-1.5 text-xs font-bold font-arabic flex items-center gap-1 min-h-11">
                <Camera className="w-3 h-3" />
                {tr("تحدي الحيازة بالصورة")}
            </button>
            {possessionFresh(listing) && (
                <button type="button" disabled={busy}
                    onClick={async () => {
                        setBusy(true);
                        try {
                            await api.delete(
                                `/listings/${listing.id}/possession-challenge`);
                            toast.success(tr("تم التحديث"));
                            window.location.reload();
                        } catch (err) {
                            toast.error(formatApiError(
                                err.response?.data?.detail)
                                || tr("تعذر التحديث"));
                        } finally { setBusy(false); }
                    }}
                    className="bg-red-500/10 hover:bg-red-500/20 text-red-700 dark:text-red-300 rounded-full px-3 py-1.5 text-xs font-bold font-arabic flex items-center gap-1 min-h-11">
                    {tr("إلغاء شارة الحيازة")}
                </button>
            )}
            {open && (
                <Modal title={tr("تحدي الحيازة بالصورة")}
                    onClose={() => setOpen(false)}>
                    {!challenge ? (
                        <>
                            <p className="text-sm text-[var(--text-muted)] mb-3">
                                {tr("سنعطيك رمزًا لمرة واحدة: اكتبه على ورقة وصوّر السلعة بجانبه ثم ارفع الصورة خلال ٣٠ دقيقة. الشارة حديثة لأسبوع واحد فقط.")}
                            </p>
                            <button type="button" disabled={busy}
                                onClick={start} className={primaryBtn}>
                                {tr("ابدأ التحدي وأظهر الرمز")}</button>
                        </>
                    ) : (
                        <form onSubmit={complete}>
                            <p className="text-sm text-[var(--text-muted)] mb-2">
                                {tr("اكتب هذا الرمز على ورقة بجانب السلعة وصوّرهما معًا")}:
                            </p>
                            <p dir="ltr"
                                className="text-center text-3xl font-black tracking-[0.3em] text-[var(--text)] mb-3">
                                {challenge.code}</p>
                            <label className="block text-sm font-bold text-[var(--text)] mb-3">
                                {tr("صورة السلعة مع الرمز")}
                                <input type="file" accept="image/*"
                                    className="mt-1 w-full text-sm"
                                    onChange={async (e) => {
                                        const file = e.target.files?.[0];
                                        if (!file) return;
                                        setBusy(true);
                                        try {
                                            setPhotoUrl(
                                                await uploadPossessionPhoto(file));
                                        } catch (_) {
                                            toast.error(tr("تعذر رفع الصورة — الصق رابطها بدلًا من ذلك"));
                                        } finally { setBusy(false); }
                                    }} />
                            </label>
                            <input dir="ltr" value={photoUrl}
                                onChange={(e) => setPhotoUrl(e.target.value)}
                                placeholder="https://…"
                                aria-label={tr("رابط الصورة")}
                                className={inputCls} />
                            <button type="submit"
                                disabled={busy || !photoUrl}
                                className={primaryBtn}>
                                {tr("إرسال الصورة وإظهار الشارة")}</button>
                        </form>
                    )}
                </Modal>
            )}
        </>
    );
}

export function OfferToInterestedAction({ listing }) {
    const [open, setOpen] = useState(false);
    const [percent, setPercent] = useState(10);
    const [message, setMessage] = useState("");
    const [busy, setBusy] = useState(false);
    if (listing.status !== "active"
        || (listing.listing_mode || "standard") !== "standard"
        || !listing.price) return null;

    const submit = async (e) => {
        e.preventDefault();
        setBusy(true);
        try {
            const { data } = await api.post(
                `/listings/${listing.id}/offer-to-interested`, {
                    discount_percent: Number(percent),
                    message,
                });
            toast.success(
                `${tr("أُرسل العرض إلى المهتمين")}: ${data.sent}`);
            setOpen(false);
        } catch (err) {
            toast.error(formatApiError(err.response?.data?.detail)
                || tr("تعذر إرسال العرض"));
        } finally { setBusy(false); }
    };

    return (
        <>
            <button type="button" onClick={() => setOpen(true)}
                className="bg-[var(--primary)]/10 hover:bg-[var(--primary)]/20 text-[var(--primary)] rounded-full px-3 py-1.5 text-xs font-bold font-arabic flex items-center gap-1 min-h-11">
                <HandCoins className="w-3 h-3" />
                {tr("عرض خاص للمهتمين")}
            </button>
            {open && (
                <Modal title={tr("عرض خاص للمهتمين")}
                    onClose={() => setOpen(false)}>
                    <form onSubmit={submit}>
                        <p className="text-sm text-[var(--text-muted)] mb-3">
                            {tr("يصل العرض فقط لمن فضّل إعلانك أو تابعه أو قدّم عرضًا عليه في دولتك — ليس إعلانًا عامًا. الدفع خارج المنصة.")}
                        </p>
                        <label className="block text-sm font-bold text-[var(--text)]">
                            {tr("نسبة الخصم ٪")}
                            <input type="number" min="1" max="90"
                                required value={percent}
                                onChange={(e) => setPercent(e.target.value)}
                                className={inputCls} />
                        </label>
                        <textarea aria-label={tr("رسالة للمهتمين (اختياري — دون بيانات تواصل)")} rows={2} maxLength={500}
                            value={message}
                            onChange={(e) => setMessage(e.target.value)}
                            placeholder={tr("رسالة للمهتمين (اختياري — دون بيانات تواصل)")}
                            className={inputCls} />
                        <button type="submit" disabled={busy}
                            className={primaryBtn}>
                            {tr("إرسال العرض للمهتمين")}</button>
                        <button type="button" disabled={busy}
                            onClick={() => setOpen(false)}
                            className={`${ghostBtn} mt-2`}>
                            {tr("إلغاء")}</button>
                    </form>
                </Modal>
            )}
        </>
    );
}
