import { useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { ShieldAlert, Flag, X } from "lucide-react";
import api from "@/lib/api";
import { tr } from "@/contexts/I18nContext";
import { toast } from "sonner";

// Slice B (competitor gap batch 1): chat scam-warning banner.
// The server flags risky incoming messages (safety_warnings on the
// message payload — payment/delivery links, QR, OTP/code request,
// advance transfer, early off-platform move) without ever blocking
// them; this banner surfaces the flags with a one-tap report button
// and a link to the safety centre.

const WARNING_LABELS = {
    payment_link: () => tr("رابط دفع أو توصيل مشبوه"),
    qr_code: () => tr("طلب مسح رمز QR"),
    otp_code: () => tr("طلب رمز تحقق أو كود"),
    advance_payment: () => tr("طلب عربون أو تحويل مقدم"),
    off_platform_early: () => tr("طلب الانتقال خارج المنصة مبكراً"),
};

export function safetyWarningCodes(message) {
    if (!message || message.deleted) return [];
    const codes = Array.isArray(message.safety_warning_codes)
        ? message.safety_warning_codes
        : (Array.isArray(message.safety_warnings)
            ? message.safety_warnings.map((w) => w?.code)
            : []);
    return codes.filter((c) => typeof c === "string"
        && Object.hasOwn(WARNING_LABELS, c));
}

export default function ChatSafetyBanner({ messages, currentUserId }) {
    const [dismissedFor, setDismissedFor] = useState(null);
    const [reportedFor, setReportedFor] = useState(null);
    const [busy, setBusy] = useState(false);

    const flagged = useMemo(() => {
        const incoming = (Array.isArray(messages) ? messages : []).filter(
            (m) => m && m.sender_id !== currentUserId
                && safetyWarningCodes(m).length > 0);
        if (!incoming.length) return null;
        const codes = [...new Set(
            incoming.flatMap((m) => safetyWarningCodes(m)))];
        return { latest: incoming[incoming.length - 1], codes };
    }, [messages, currentUserId]);

    const latestId = (typeof flagged?.latest?.id === "string"
        && flagged.latest.id)
        || (typeof flagged?.latest?.id === "number"
            && Number.isFinite(flagged.latest.id))
        ? flagged.latest.id : null;
    const flagKey = latestId ?? flagged?.codes?.join(",");
    if (!flagged || dismissedFor === flagKey) return null;

    const report = async () => {
        if (busy || latestId === null || reportedFor === latestId) return;
        setBusy(true);
        try {
            await api.post(
                `/chat/messages/${encodeURIComponent(latestId)}/report`,
                { reason: `scam_safety_warning:${flagged.codes.join(",")}` });
            setReportedFor(latestId);
            toast.success(tr("تم استلام بلاغك"));
        } catch (_) {
            toast.error(tr("تعذر إرسال البلاغ"));
        } finally {
            setBusy(false);
        }
    };

    return (
        <div
            role="alert"
            data-testid="chat-safety-banner"
            className="mx-3 mt-3 rounded-2xl border border-amber-500/40 bg-amber-500/10 p-3 text-[var(--text)]"
        >
            <div className="flex items-start gap-2">
                <ShieldAlert className="w-5 h-5 text-amber-600 shrink-0 mt-0.5" />
                <div className="flex-1 min-w-0">
                    <div className="font-arabic font-bold text-sm">
                        {tr("تحذير سلامة: قد تكون هذه المحادثة محاولة احتيال")}
                    </div>
                    <p className="text-xs font-arabic-body text-[var(--text-muted)] mt-0.5">
                        {tr("لا ترسل مالاً أو رمز تحقق، ولا تفتح روابط دفع أو توصيل خارج المنصة.")}
                    </p>
                    <div className="flex flex-wrap gap-1.5 mt-2">
                        {flagged.codes.map((code) => (
                            <span
                                key={code}
                                data-testid={`chat-safety-flag-${code}`}
                                className="text-[11px] font-arabic font-bold rounded-full bg-amber-500/15 text-amber-700 dark:text-amber-300 px-2 py-0.5"
                            >
                                {WARNING_LABELS[code]()}
                            </span>
                        ))}
                    </div>
                    <div className="flex flex-wrap items-center gap-2 mt-2.5">
                        <button
                            type="button"
                            onClick={report}
                            disabled={busy || latestId === null || reportedFor === latestId}
                            data-testid="chat-safety-report-btn"
                            className="inline-flex items-center gap-1.5 rounded-full bg-red-600 text-white text-xs font-arabic font-bold px-3 py-1.5 disabled:opacity-50"
                        >
                            <Flag className="w-3.5 h-3.5" />
                            {tr("إبلاغ عن الرسالة")}
                        </button>
                        <Link
                            to="/safety"
                            data-testid="chat-safety-centre-link"
                            className="text-xs font-arabic font-bold text-[var(--primary)] underline underline-offset-2"
                        >
                            {tr("اقرأ إرشادات السلامة")}
                        </Link>
                    </div>
                </div>
                <button
                    type="button"
                    onClick={() => setDismissedFor(flagKey)}
                    aria-label={tr("إخفاء التحذير")}
                    data-testid="chat-safety-dismiss-btn"
                    className="text-[var(--text-muted)] shrink-0"
                >
                    <X className="w-4 h-4" />
                </button>
            </div>
        </div>
    );
}

// Task B: hard-block verdict (422 from /chat/send or message_edited).
// Appeal-safe UX: clear reason, the draft stays in the input for
// edit & resend, and a false-positive review request that never
// sends the message as-is.
export function parseChatBlocked(error) {
    const detail = error?.response?.data?.detail;
    if (!detail || typeof detail !== "object"
        || detail.code !== "chat_message_blocked") return null;
    return detail;
}

const BLOCK_LABELS = {
    external_link: () => tr("رابط خارجي"),
    phone_number: () => tr("رقم هاتف"),
    otp_code: () => tr("رمز تحقق"),
};

export function ChatBlockedNotice({ blocked, draftText, receiverId, onDismiss }) {
    const [appealState, setAppealState] = useState(null);
    if (!blocked || typeof blocked !== "object") return null;
    const blockedCodes = [...new Set(
        (Array.isArray(blocked.blocked_codes)
            ? blocked.blocked_codes : [])
            .filter((c) => typeof c === "string" && c))];
    const appeal = async () => {
        if (appealState === "busy" || appealState === "sent") return;
        setAppealState("busy");
        try {
            await api.post("/chat/safety/appeal", {
                text: typeof draftText === "string" ? draftText : "",
                receiver_id: (typeof receiverId === "string" && receiverId)
                    || (typeof receiverId === "number"
                        && Number.isFinite(receiverId))
                    ? receiverId : null,
            });
            setAppealState("sent");
            toast.success(tr("تم إرسال طلب المراجعة — لم تُرسل الرسالة"));
        } catch (_) {
            setAppealState("error");
            toast.error(tr("تعذر إرسال طلب المراجعة"));
        }
    };
    return (
        <div
            role="alert"
            data-testid="chat-blocked-notice"
            className="mx-3 mt-3 rounded-2xl border border-red-500/40 bg-red-500/10 p-3 text-[var(--text)]"
        >
            <div className="flex items-start gap-2">
                <ShieldAlert className="w-5 h-5 text-red-600 shrink-0 mt-0.5" />
                <div className="flex-1 min-w-0">
                    <div className="font-arabic font-bold text-sm">
                        {tr("لم تُرسل الرسالة: محتوى محظور في المحادثة")}
                    </div>
                    <p className="text-xs font-arabic-body text-[var(--text-muted)] mt-0.5">
                        {tr("عدّل الرسالة في خانة الكتابة دون المحتوى المحظور ثم أعد الإرسال.")}
                    </p>
                    <div className="flex flex-wrap gap-1.5 mt-2">
                        {blockedCodes.map((code) => (
                            <span
                                key={code}
                                data-testid={`chat-blocked-code-${code}`}
                                className="text-[11px] font-arabic font-bold rounded-full bg-red-500/15 text-red-700 dark:text-red-300 px-2 py-0.5"
                            >
                                {Object.hasOwn(BLOCK_LABELS, code)
                                ? BLOCK_LABELS[code]() : code}
                            </span>
                        ))}
                    </div>
                    <div className="flex flex-wrap items-center gap-2 mt-2.5">
                        <button
                            type="button"
                            onClick={appeal}
                            disabled={appealState === "busy" || appealState === "sent"}
                            data-testid="chat-blocked-appeal-btn"
                            className="rounded-full bg-[var(--surface-elevated)] border border-red-500/40 text-xs font-arabic font-bold px-3 py-1.5 disabled:opacity-50"
                        >
                            {appealState === "sent"
                                ? tr("تم إرسال طلب المراجعة")
                                : tr("أعتقد أن الحظر خطأ — طلب مراجعة")}
                        </button>
                        <Link
                            to="/safety"
                            className="text-xs font-arabic font-bold text-[var(--primary)] underline underline-offset-2"
                        >
                            {tr("اقرأ إرشادات السلامة")}
                        </Link>
                    </div>
                </div>
                <button
                    type="button"
                    onClick={onDismiss}
                    aria-label={tr("إخفاء التحذير")}
                    data-testid="chat-blocked-dismiss-btn"
                    className="text-[var(--text-muted)] shrink-0"
                >
                    <X className="w-4 h-4" />
                </button>
            </div>
        </div>
    );
}
