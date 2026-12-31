import { useEffect, useMemo, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { Icon } from "../components/ui";
import api from "@/lib/api";
import { tr } from "@/contexts/I18nContext";
import { toast } from "sonner";
import { parseChatBlockedError, chatAppealPayload } from "@/lib/reportReasons";
import ReportDialog from "@/components/ReportDialog";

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
        return Number.isSafeInteger(value) && value >= 0 ? value : null;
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
        const out = [];
        for (const c of codes.slice(0, MAX_WARNING_CODES * 4)) {
            if (typeof c === "string" && Object.hasOwn(WARNING_LABELS, c)
                && !out.includes(c)) out.push(c);
            if (out.length >= MAX_WARNING_CODES) break;
        }
        return out;
    } catch (_) {
        return [];
    }
}

// S32a: always-on proactive note (the flagged banner below only
// fires after a risky message arrives; deposit/payment-link scams
// start before any flag). Same copy as the phone-reveal warning.
export function ChatSafetyNote() {
    return (
        <p data-testid="chat-payment-safety-note" role="note" className="mx-3 mt-2 rounded-xl border border-[var(--warning)]/40 bg-[var(--warning)]/10 px-3 py-2 text-[11px] leading-5 font-bold font-arabic text-[var(--warning)]">{tr("تنبيه أمان: شاري بيع مباشر فقط — لا تدفع عربونًا ولا تفتح روابط دفع أو أكواد QR يرسلها البائع، وقابل البائع وافحص السلعة قبل أي دفع.")}</p>
    );
}

export default function ChatSafetyBanner({ messages, currentUserId }) {
    const [dismissedFor, setDismissedFor] = useState(null);
    const [reportedFor, setReportedFor] = useState(null);
    const [reportOpen, setReportOpen] = useState(false);
    const mountedRef = useRef(true);
    useEffect(() => {
        mountedRef.current = true;
        return () => { mountedRef.current = false; };
    }, []);

    const flagged = useMemo(() => {
        let latest = null;
        const codeSet = new Set();
        // Only the newest rows can be the latest flag; scanning an
        // unbounded history on every render freezes long chats.
        const rows = Array.isArray(messages) ? messages.slice(-1000) : [];
        for (const m of rows) {
            try {
                if (!m || typeof m !== "object" || Array.isArray(m)
                    || sameId(m.sender_id, currentUserId)) {
                    continue;
                }
                const codes = safetyWarningCodes(m);
                if (!codes.length) continue;
                latest = m;
                for (const code of codes) codeSet.add(code);
            } catch (_) { /* one malformed row never hides the rest */ }
        }
        if (!latest) return null;
        return { latest, codes: [...codeSet] };
    }, [messages, currentUserId]);

    let latestId = null;
    let latestSender = null;
    try {
        latestId = safeId(flagged?.latest?.id);
        latestSender = safeId(flagged?.latest?.sender_id);
    } catch (_) { latestId = null; latestSender = null; }
    const flagKey = latestId ?? `${latestSender ?? ""}:${flagged?.codes?.join(",") ?? ""}`;
    if (!flagged || dismissedFor === flagKey) return null;

    // U-017: confirm dialog first (reason + optional details +
    // context preview); cancelling it sends zero requests.
    const submitReport = async (reason, details) => {
        await api.post(
            `/chat/messages/${encodeURIComponent(latestId)}/report`,
            { reason, details: [details,
                `safety_warning:${flagged.codes.join(",")}`]
                .filter(Boolean).join(" ").slice(0, 1000) });
        if (mountedRef.current) setReportedFor(latestId);
        try { toast.success(tr("تم استلام بلاغك")); } catch (_) {}
    };

    return (
        <div
            role="alert"
            data-testid="chat-safety-banner"
            className="mx-3 mt-3 rounded-2xl border border-[var(--warning)]/40 bg-[var(--warning)]/10 p-3 text-[var(--text)]"
        >
            <div className="flex items-start gap-2">
                <Icon name="shieldAlert" className="w-5 h-5 text-[var(--warning)] shrink-0 mt-0.5" />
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
                                className="text-[13px] font-arabic font-bold rounded-full bg-[var(--warning)]/15 text-[var(--warning)] px-2 py-0.5"
                            >
                                {WARNING_LABELS[code]()}
                            </span>
                        ))}
                    </div>
                    <div className="flex flex-wrap items-center gap-2 mt-2.5">
                        <button
                            type="button"
                            onClick={() => setReportOpen(true)}
                            disabled={latestId === null || reportedFor === latestId}
                            data-testid="chat-safety-report-btn"
                            className="inline-flex min-h-12 items-center gap-1.5 rounded-full bg-[var(--danger)] text-[var(--on-danger)] text-xs font-arabic font-bold px-3 py-1.5 disabled:opacity-50"
                        >
                            <Icon name="flag" className="w-3.5 h-3.5" />
                            {tr("إبلاغ عن الرسالة")}
                        </button>
                        <Link
                            to="/safety"
                            data-testid="chat-safety-centre-link"
                            className="inline-flex min-h-12 items-center text-xs font-arabic font-bold text-[var(--primary-text)] underline underline-offset-2"
                        >
                            {tr("اقرأ إرشادات السلامة")}
                        </Link>
                    </div>
                </div>
                <ReportDialog open={reportOpen}
                    title={tr("إبلاغ عن الرسالة")} initialReason="scam"
                    contextPreview={typeof flagged.latest?.text === "string"
                        ? flagged.latest.text
                        : (typeof flagged.latest?.body === "string"
                            ? flagged.latest.body : "")}
                    onClose={() => setReportOpen(false)}
                    onSubmit={submitReport} />
                <button
                    type="button"
                    onClick={() => setDismissedFor(flagKey)}
                    aria-label={tr("إخفاء التحذير")}
                    data-testid="chat-safety-dismiss-btn"
                    className="inline-flex min-h-12 min-w-12 items-center justify-center text-[var(--text-muted)] shrink-0"
                >
                    <Icon name="close" className="w-4 h-4" />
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
    // Flat production body {detail, code, blocked_codes} and the
    // legacy nested {detail:{code,blocked_codes}} both parse.
    const parsed = parseChatBlockedError(error);
    if (!parsed) return null;
    return { ...parsed, blocked_codes: safeBlockedCodes(parsed.blocked_codes) };
}

export function ChatBlockedNotice({ blocked, draftText, receiverId, onDismiss }) {
    const [appealRecord, setAppealRecord] = useState({ key: null, state: null });
    const appealBusyRef = useRef(false);
    const mountedRef = useRef(true);
    useEffect(() => {
        mountedRef.current = true;
        return () => { mountedRef.current = false; };
    }, []);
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
        if (appealBusyRef.current || appealState === "busy" || appealState === "sent"
            || !safeDraft.trim()) return;
        appealBusyRef.current = true;
        setAppealState("busy");
        try {
            await api.post("/chat/safety/appeal",
                chatAppealPayload(blocked, safeDraft, safeReceiverId));
            if (mountedRef.current) setAppealState("sent");
            try { toast.success(tr("تم إرسال طلب المراجعة — لم تُرسل الرسالة")); } catch (_) {}
        } catch (_) {
            if (mountedRef.current) setAppealState("error");
            try { toast.error(tr("تعذر إرسال طلب المراجعة")); } catch (_) {}
        } finally {
            appealBusyRef.current = false;
        }
    };
    return (
        <div
            role="alert"
            data-testid="chat-blocked-notice"
            className="mx-3 mt-3 rounded-2xl border border-[var(--danger)]/40 bg-[var(--danger)]/10 p-3 text-[var(--text)]"
        >
            <div className="flex items-start gap-2">
                <Icon name="shieldAlert" className="w-5 h-5 text-[var(--danger)] shrink-0 mt-0.5" />
                <div className="flex-1 min-w-0">
                    <div className="font-arabic font-bold text-sm">
                        {tr("لم تُرسل الرسالة: محتوى محظور في المحادثة")}
                    </div>
                    <p className="text-xs font-arabic-body text-[var(--text-muted)] mt-0.5">
                        {typeof blocked.reason_ar === "string" && blocked.reason_ar
                            ? blocked.reason_ar.slice(0, 500)
                            : tr("عدّل الرسالة في خانة الكتابة دون المحتوى المحظور ثم أعد الإرسال.")}
                    </p>
                    <div className="flex flex-wrap gap-1.5 mt-2">
                        {blockedCodes.map((code) => (
                            <span
                                key={code}
                                data-testid={`chat-blocked-code-${code}`}
                                className="text-[13px] font-arabic font-bold rounded-full bg-[var(--danger)]/15 text-[var(--danger)] px-2 py-0.5"
                            >
                                {BLOCK_LABELS[code]()}
                            </span>
                        ))}
                    </div>
                    <div className="flex flex-wrap items-center gap-2 mt-2.5">
                        <button
                            type="button"
                            onClick={appeal}
                            aria-busy={appealState === "busy"}
                            disabled={appealState === "busy" || appealState === "sent" || !safeDraft.trim()}
                            data-testid="chat-blocked-appeal-btn"
                            className="inline-flex min-h-12 items-center rounded-full bg-[var(--surface-elevated)] border border-[var(--danger)]/40 text-xs font-arabic font-bold px-3 py-1.5 disabled:opacity-50"
                        >
                            {appealState === "sent"
                                ? tr("تم إرسال طلب المراجعة")
                                : tr("أعتقد أن الحظر خطأ — طلب مراجعة")}
                        </button>
                        <Link
                            to="/safety"
                            className="inline-flex min-h-12 items-center text-xs font-arabic font-bold text-[var(--primary-text)] underline underline-offset-2"
                        >
                            {tr("اقرأ إرشادات السلامة")}
                        </Link>
                    </div>
                    {appealState === "sent" && (
                        <p className="text-xs font-arabic font-bold text-[var(--success)] mt-2" role="status" data-testid="chat-blocked-appeal-result">
                            {tr("تم إرسال طلب المراجعة — لم تُرسل الرسالة")}
                        </p>
                    )}
                    {appealState === "error" && (
                        <p className="text-xs font-arabic font-bold text-[var(--danger)] mt-2" role="alert" data-testid="chat-blocked-appeal-error">
                            {tr("تعذر إرسال طلب المراجعة")}
                        </p>
                    )}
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
                    className="inline-flex min-h-12 min-w-12 items-center justify-center text-[var(--text-muted)] shrink-0"
                >
                    <Icon name="close" className="w-4 h-4" />
                </button>
            </div>
        </div>
    );
}
