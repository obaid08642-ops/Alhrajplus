import { useRef, useState } from "react";
import useFocusTrap from "@/hooks/useFocusTrap";
import { Camera, Handshake, ShieldCheck } from "lucide-react";
import { toast } from "sonner";
import api, { formatApiError } from "@/lib/api";
import { uploadSignedFile } from "@/lib/signedUpload";
import { compressImageFile } from "@/lib/mediaCompression";
import { tr } from "@/contexts/I18nContext";
import { isOcrProviderUnavailable } from "@/lib/privacyAck";
import {
    VERIFICATION_LEVEL_LABELS, VERIFICATION_STATUS_LABELS,
    labelOf, possessionFresh,
} from "@/lib/trustSweep";

// Final sweep Phase B detail bits: public minimum-offer floor, seller
// verification levels, and owner actions (possession challenge, offer
// to interested). PossessionBadge lives in PossessionBadge.js (split
// for first-paint weight) and is re-exported here for compatibility.
export { PossessionBadge } from "@/components/listings/PossessionBadge";


// Malformed-payload guards: listing/possession/offer/verification
// payloads are not trusted shapes; object fields crash React render
// and NaN amounts must never render as a money floor.
const isRecord=(v)=>Boolean(v)&&typeof v==="object"&&!Array.isArray(v);
const safeText=(v,cap)=>{const t=typeof v==="string"?v:(typeof v==="number"&&Number.isFinite(v)?String(v):"");return t.slice(0,cap);};
const safeId=(v)=>safeText(v,128).trim();
const clampNum=(v,lo,hi)=>{const n=typeof v==="string"&&v.trim()?Number(v):v;
    return typeof n==="number"&&Number.isFinite(n)?Math.min(hi,Math.max(lo,n)):null;};
const clampInt=(v,lo,hi,fb)=>{const n=clampNum(v,lo,hi);return n===null?fb:Math.floor(n);};
const safeUrl=(v)=>{const u=safeText(v,2000).trim();
    return /^https?:\/\//i.test(u)||u.startsWith("/")?u:"";};
const normPossession=(p)=>{
    if(!isRecord(p))return null;
    return{photo_url:safeUrl(p.photo_url),
        completed_at:safeText(p.completed_at,64),
        badge_expires_at:safeText(p.badge_expires_at,64),
        platform_ocr_verified:p.platform_ocr_verified===true};};
const normMinOffer=(m)=>{
    if(!isRecord(m))return null;
    const amount=clampNum(m.amount,0,1000000000000);
    if(amount===null||amount<=0)return null;
    const code=safeText(m.currency_code,12).trim();
    return{amount:Math.round(amount),
        currency_code:/^[A-Za-z]{2,12}$/.test(code)?code.toUpperCase():""};};
const normLevels=(v)=>{
    if(!Array.isArray(v))return[];
    const seen=new Set(),out=[];
    for(const level of v){
        if(!isRecord(level))continue;
        const key=safeText(level.key,64).trim();
        const status=safeText(level.status,64).trim();
        if((!key&&!status)||seen.has(key))continue;
        seen.add(key);
        out.push({key,status,number_masked:safeText(level.number_masked,64)});
        if(out.length>=12)break;}
    return out;};
const normChallenge=(d)=>isRecord(d)?{code:safeText(d.code,64).trim()}:null;
const normPercent=(v)=>{const n=clampNum(v,1,90);
    return n===null?null:Math.round(n);};
const normSent=(v)=>clampInt(v,0,1000000000,0);

const fmtDate = (iso) => {
    if (typeof iso !== "string" && typeof iso !== "number") return "";
    const d = new Date(iso);
    return Number.isNaN(d.getTime()) ? "" : d.toLocaleString();
};

const inputCls = "w-full bg-[var(--surface-elevated)] rounded-xl px-3 py-3 border border-[var(--border)] text-[var(--text)] outline-none focus:border-[var(--primary)] mb-3";
const primaryBtn = "w-full bg-[var(--primary)] text-[var(--primary-fg)] rounded-xl py-3 font-black disabled:opacity-60 min-h-[48px]";
const ghostBtn = "w-full border border-[var(--border)] text-[var(--text)] rounded-xl py-2.5 font-black disabled:opacity-60 min-h-[48px]";


export function TrustDetailBlocks({ listing }) {
    const safeListing = isRecord(listing) ? listing : {};
    const possession = possessionFresh(safeListing)
        ? normPossession(safeListing.possession) : null;
    const minOffer = normMinOffer(safeListing.min_offer);
    const levels = isRecord(safeListing.seller_verification)
        ? normLevels(safeListing.seller_verification.levels) : [];
    const verification = levels.length ? { levels } : null;
    if (!possession && !minOffer && !verification) return null;
    return (
        <div className="space-y-3">
            {possession && (
                <section className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4 font-arabic">
                    <h3 className="flex items-center gap-2 font-bold text-sm text-[var(--text)] mb-2">
                        <Camera className="w-4 h-4 text-[var(--success)]" />
                        {tr("صورة حيازة حديثة بتحدي رمز")}
                    </h3>
                    {possession.photo_url && (
                    <img src={possession.photo_url} alt="" loading="lazy" decoding="async" width={800} height={512}
                        className="w-full max-h-64 object-cover rounded-xl mb-2" />)}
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
                    <h3 className="flex items-center gap-2 font-bold text-sm text-[var(--text)] mb-2">
                        <Handshake className="w-4 h-4 text-[var(--primary-text)]" />
                        {tr("الحد الأدنى للعروض")}
                    </h3>
                    <p className="text-sm text-[var(--text-muted)]">
                        {tr("العروض الأقل من")}{" "}
                        <b className="text-[var(--text)]">
                            {minOffer.amount.toLocaleString()}
                            {" "}{minOffer.currency_code || ""}</b>
                        {" "}{tr("تُرفض تلقائيًا دون إزعاج البائع.")}
                    </p>
                </section>
            )}
            {verification && (
                <section className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4 font-arabic">
                    <h3 className="flex items-center gap-2 font-bold text-sm text-[var(--text)] mb-2">
                        <ShieldCheck className="w-4 h-4 text-[var(--primary-text)]" />
                        {tr("مستويات توثيق البائع")}
                    </h3>
                    <ul className="text-sm space-y-1.5">
                        {verification.levels.map((level) => (
                            <li key={level.key}
                                className="flex flex-wrap gap-2">
                                <span className="font-black text-[var(--text)]">
                                    {tr(safeText(labelOf(
                                        VERIFICATION_LEVEL_LABELS,
                                        level.key), 120) || level.key)}:
                                </span>
                                <span className={level.status === "verified"
                                    ? "text-[var(--success)] font-bold"
                                    : "text-[var(--text-muted)]"}>
                                    {tr(safeText(labelOf(
                                        VERIFICATION_STATUS_LABELS,
                                        level.status), 120) || level.status)}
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
    title = safeText(title, 200);
    const trapRef = useFocusTrap(onClose);
    return (
        <div role="presentation" className="fixed inset-0 z-[80] bg-[var(--media-overlay)] flex items-end sm:items-center justify-center p-3"
            onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
            <div role="dialog" aria-modal="true" aria-label={title} ref={trapRef} className="shaary-sheet-enter w-full max-w-md max-h-[92dvh] overflow-y-auto bg-[var(--surface)] rounded-t-3xl sm:rounded-3xl border border-[var(--border)] shadow-2xl p-5 font-arabic">
                <div className="flex items-center justify-between mb-3">
                    <h3 className="font-black text-[var(--text)]">{title}</h3>
                    <button type="button" onClick={onClose}
                        className="text-[var(--text-muted)] text-xl min-w-[48px] min-h-[48px]"
                        aria-label={tr("إغلاق")}>×</button>
                </div>
                {children}
            </div>
        </div>
    );
}

async function uploadPossessionPhoto(file) {
    // Re-encode like listing photos (EXIF stripped, signed mime
    // guaranteed); an unreadable photo fails closed.
    const compressed = await compressImageFile(file);
    if (!compressed || !compressed.file) throw new Error("upload_failed");
    const out = await uploadSignedFile({
        api, file: compressed.file, kind: "image", scope: "listing",
        thumbFile: compressed.thumbFile,
        width: compressed.width, height: compressed.height,
        dhash: compressed.dhash,
    });
    const url = safeUrl(isRecord(out) ? out.url : "");
    if (!url) throw new Error("upload_failed");
    return url;
}

export function PossessionAction({ listing }) {
    const [open, setOpen] = useState(false);
    const [challenge, setChallenge] = useState(null);
    const [photoUrl, setPhotoUrl] = useState("");
    const [busy, setBusy] = useState(false);
    const busyRef = useRef(false);
    const safeListing = isRecord(listing) ? listing : {};
    const listingId = safeId(safeListing.id);
    if (safeListing.status !== "active" || !listingId) return null;

    const start = async () => {
        if (busyRef.current) return;
        busyRef.current = true;
        setBusy(true);
        try {
            const { data } = await api.post(
                `/listings/${encodeURIComponent(listingId)}/possession-challenge`, {});
            setChallenge(normChallenge(data));
        } catch (err) {
            toast.error(formatApiError(err.response?.data?.detail)
                || tr("تعذر بدء التحدي"));
        } finally { busyRef.current = false; setBusy(false); }
    };

    const complete = async (e) => {
        e.preventDefault();
        const code = safeText(challenge?.code, 64).trim();
        const safePhotoUrl = safeUrl(photoUrl);
        if (!code || !safePhotoUrl || busyRef.current) return;
        busyRef.current = true;
        setBusy(true);
        try {
            await api.post(
                `/listings/${encodeURIComponent(listingId)}/possession-challenge/complete`,
                { code, photo_url: safePhotoUrl });
            toast.success(tr("ظهرت شارة الحيازة الحديثة على إعلانك"));
            setOpen(false);
            window.location.reload();
        } catch (err) {
            // OCR-required mode without a wired provider is an
            // honest server 501: say OCR is not enabled and no
            // badge was granted, never a generic failure.
            toast.error(isOcrProviderUnavailable(err)
                ? tr("التحقق الآلي من رمز الصورة (OCR) غير مفعّل حاليًا — لم تُمنح الشارة. حاول لاحقًا أو تواصل مع الدعم.")
                : formatApiError(err.response?.data?.detail)
                || tr("تعذر إكمال التحدي"));
        } finally { busyRef.current = false; setBusy(false); }
    };

    return (
        <>
            <button type="button" onClick={() => setOpen(true)}
                className="bg-[var(--success)]/10 hover:bg-[var(--success)]/20 text-[var(--success)] rounded-full px-3 py-1.5 text-xs font-bold font-arabic flex items-center gap-1 min-h-[48px]">
                <Camera className="w-3.5 h-3.5" />
                {tr("تحدي الحيازة بالصورة")}
            </button>
            {possessionFresh(safeListing) && (
                <button type="button" disabled={busy}
                    onClick={async () => {
                        if (busyRef.current) return;
                        busyRef.current = true;
                        setBusy(true);
                        try {
                            await api.delete(
                                `/listings/${encodeURIComponent(listingId)}/possession-challenge`);
                            toast.success(tr("تم التحديث"));
                            window.location.reload();
                        } catch (err) {
                            toast.error(formatApiError(
                                err.response?.data?.detail)
                                || tr("تعذر التحديث"));
                        } finally { busyRef.current = false; setBusy(false); }
                    }}
                    className="bg-[var(--danger)]/10 hover:bg-[var(--danger)]/20 text-[var(--danger)] rounded-full px-3 py-1.5 text-xs font-bold font-arabic flex items-center gap-1 min-h-[48px]">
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
                                        if (!file || busyRef.current
                                            || (file.type && !file.type.startsWith("image/"))) return;
                                        busyRef.current = true;
                                        setBusy(true);
                                        try {
                                            setPhotoUrl(
                                                await uploadPossessionPhoto(file));
                                        } catch (_) {
                                            toast.error(tr("تعذر رفع الصورة — الصق رابطها بدلًا من ذلك"));
                                        } finally { busyRef.current = false; setBusy(false); }
                                    }} />
                            </label>
                            <input dir="ltr" value={photoUrl}
                                onChange={(e) => setPhotoUrl(e.target.value.slice(0, 2000))}
                                placeholder="https://…"
                                aria-label={tr("رابط الصورة")}
                                className={inputCls} />
                            <button type="submit"
                                disabled={busy || !safeUrl(photoUrl)}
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
    const busyRef = useRef(false);
    const safeListing = isRecord(listing) ? listing : {};
    const listingId = safeId(safeListing.id);
    const price = clampNum(safeListing.price, 0, 1000000000000);
    if (safeListing.status !== "active"
        || (safeText(safeListing.listing_mode, 32) || "standard") !== "standard"
        || !listingId || price === null || price <= 0) return null;

    const submit = async (e) => {
        e.preventDefault();
        const discount = normPercent(percent);
        if (discount === null || busyRef.current) return;
        busyRef.current = true;
        setBusy(true);
        try {
            const { data } = await api.post(
                `/listings/${encodeURIComponent(listingId)}/offer-to-interested`, {
                    discount_percent: discount,
                    message: safeText(message, 500),
                });
            toast.success(
                `${tr("أُرسل العرض إلى المهتمين")}: ${normSent(data?.sent)}`);
            setOpen(false);
        } catch (err) {
            toast.error(formatApiError(err.response?.data?.detail)
                || tr("تعذر إرسال العرض"));
        } finally { busyRef.current = false; setBusy(false); }
    };

    return (
        <>
            <button type="button" onClick={() => setOpen(true)}
                className="bg-[var(--primary)]/10 hover:bg-[var(--primary)]/20 text-[var(--primary-text)] rounded-full px-3 py-1.5 text-xs font-bold font-arabic flex items-center gap-1 min-h-[48px]">
                <Handshake className="w-3.5 h-3.5" />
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
                            <input type="number" inputMode="numeric" min="1" max="90"
                                required value={percent}
                                onChange={(e) => setPercent(e.target.value)}
                                className={inputCls} />
                        </label>
                        <textarea aria-label={tr("رسالة للمهتمين (اختياري — دون بيانات تواصل)")} rows={2} maxLength={500}
                            value={message}
                            onChange={(e) => setMessage(e.target.value.slice(0, 500))}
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
