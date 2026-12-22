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

const MAX_WARNING_CODES = 50;
const MAX_ID_LENGTH = 128;
const MAX_DRAFT_LENGTH = 10000;

// Ids arrive as strings or numbers depending on the payload lane; a
// numeric sender_id compared strictly against a string currentUserId
// flagged the user's own message as incoming. Malformed ids (empty,
// whitespace/control/bidi text, unbounded) are not usable ids.
function safeId(value) {
    if (typeof value === "number") {
        return Number.isFinite(value) ? value : null;
    }
    if (typeof value !== "string" || !value || value.length > MAX_ID_LENGTH
        || /[\s\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/.test(value)) {
        return null;
    }
    return value;
}

function sameId(a, b) {
    const left = safeId(a);
    const right = safeId(b);
    return left !== null && right !== null && String(left) === String(right);
}

function isDeletedFlag(value) {
    return value === true || value === 1
        || (typeof value === "string"
            && ["true", "1", "yes"].includes(value.trim().toLowerCase()));
}

export function safetyWarningCodes(message) {
    try {
        if (!message || typeof message !== "object" || Array.isArray(message)
            || isDeletedFlag(message.deleted)) return [];
        const codes = Array.isArray(message.safety_warning_codes)
            ? message.safety_warning_codes
            : (Array.isArray(message.safety_warnings)
                ? message.safety_warnings.map(
                    (w) => (typeof w === "string" ? w : w?.code))
                : []);
        return [...new Set(codes.slice(0, MAX_WARNING_CODES).filter(
            (c) => typeof c === "string" && Object.hasOwn(WARNING_LABELS, c)))];
    } catch (_) {
        return [];
    }
}

export default function ChatSafetyBanner({ messages, currentUserId }) {
    const [dismissedFor, setDismissedFor] = useState(null);
    const [reportedFor, setReportedFor] = useState(null);
    const [busy, setBusy] = useState(false);

    const flagged = useMemo(() => {
        let latest = null;
        const codeSet = new Set();
        for (const m of (Array.isArray(messages) ? messages : [])) {
            if (!m || typeof m !== "object" || sameId(m.sender_id, currentUserId)) {
                continue;
            }
            const codes = safetyWarningCodes(m);
            if (!codes.length) continue;
            latest = m;
            for (const code of codes) codeSet.add(code);
        }
        if (!latest) return null;
        return { latest, codes: [...codeSet] };
    }, [messages, currentUserId]);

    const latestId = safeId(flagged?.latest?.id);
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
            try { toast.success(tr("تم استلام بلاغك")); } catch (_) {}
        } catch (_) {
            try { toast.error(tr("تعذر إرسال البلاغ")); } catch (_) {}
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
                            className="inline-flex min-h-11 items-center gap-1.5 rounded-full bg-red-600 text-white text-xs font-arabic font-bold px-3 py-1.5 disabled:opacity-50"
                        >
                            <Flag className="w-3.5 h-3.5" />
                            {tr("إبلاغ عن الرسالة")}
                        </button>
                        <Link
                            to="/safety"
                            data-testid="chat-safety-centre-link"
                            className="inline-flex min-h-11 items-center text-xs font-arabic font-bold text-[var(--primary)] underline underline-offset-2"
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
                    className="inline-flex min-h-11 min-w-11 items-center justify-center text-[var(--text-muted)] shrink-0"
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
const BLOCK_LABELS = {
    external_link: () => tr("رابط خارجي"),
    phone_number: () => tr("رقم هاتف"),
    otp_code: () => tr("رمز تحقق"),
};

// Only known block codes may render. An unknown server code was shown
// raw and unbounded (control/bidi text, and inside the chip testid).
function safeBlockedCodes(codes) {
    if (!Array.isArray(codes)) return [];
    return [...new Set(codes.slice(0, MAX_WARNING_CODES).filter(
        (c) => typeof c === "string" && Object.hasOwn(BLOCK_LABELS, c)))];
}

export function parseChatBlocked(error) {
    try {
        const detail = error?.response?.data?.detail;
        if (!detail || typeof detail !== "object" || Array.isArray(detail)
            || detail.code !== "chat_message_blocked") return null;
        return { ...detail, blocked_codes: safeBlockedCodes(detail.blocked_codes) };
    } catch (_) {
        return null;
    }
}

export function ChatBlockedNotice({ blocked, draftText, receiverId, onDismiss }) {
    const [appealRecord, setAppealRecord] = useState({ key: null, state: null });
    if (!blocked || typeof blocked !== "object" || Array.isArray(blocked)) return null;
    const blockedCodes = safeBlockedCodes(blocked.blocked_codes);
    const safeDraft = typeof draftText === "string"
        ? draftText.slice(0, MAX_DRAFT_LENGTH) : "";
    const safeReceiverId = safeId(receiverId);
    // Appeal state belongs to one blocked draft: a new block (or an
    // edited draft) must not inherit a previous "sent"/"busy" state.
    const appealKey = `${blockedCodes.join(",")}|${safeReceiverId ?? ""}|${safeDraft}`;
    const appealState = appealRecord.key === appealKey ? appealRecord.state : null;
    const setAppealState = (state) => setAppealRecord({ key: appealKey, state });
    const appeal = async () => {
        if (appealState === "busy" || appealState === "sent") return;
        setAppealState("busy");
        try {
            await api.post("/chat/safety/appeal", {
                text: safeDraft,
                receiver_id: safeReceiverId,
            });
            setAppealState("sent");
            try { toast.success(tr("تم إرسال طلب المراجعة — لم تُرسل الرسالة")); } catch (_) {}
        } catch (_) {
            setAppealState("error");
            try { toast.error(tr("تعذر إرسال طلب المراجعة")); } catch (_) {}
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
                                {BLOCK_LABELS[code]()}
                            </span>
                        ))}
                    </div>
                    <div className="flex flex-wrap items-center gap-2 mt-2.5">
                        <button
                            type="button"
                            onClick={appeal}
                            disabled={appealState === "busy" || appealState === "sent"}
                            data-testid="chat-blocked-appeal-btn"
                            className="inline-flex min-h-11 items-center rounded-full bg-[var(--surface-elevated)] border border-red-500/40 text-xs font-arabic font-bold px-3 py-1.5 disabled:opacity-50"
                        >
                            {appealState === "sent"
                                ? tr("تم إرسال طلب المراجعة")
                                : tr("أعتقد أن الحظر خطأ — طلب مراجعة")}
                        </button>
                        <Link
                            to="/safety"
                            className="inline-flex min-h-11 items-center text-xs font-arabic font-bold text-[var(--primary)] underline underline-offset-2"
                        >
                            {tr("اقرأ إرشادات السلامة")}
                        </Link>
                    </div>
                </div>
                <button
                    type="button"
                    onClick={() => {
                        if (typeof onDismiss === "function") {
                            try { onDismiss(); } catch (_) {}
                        }
                    }}
                    aria-label={tr("إخفاء التحذير")}
                    data-testid="chat-blocked-dismiss-btn"
                    className="inline-flex min-h-11 min-w-11 items-center justify-center text-[var(--text-muted)] shrink-0"
                >
                    <X className="w-4 h-4" />
                </button>
            </div>
        </div>
    );
}
