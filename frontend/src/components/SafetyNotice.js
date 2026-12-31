import { Link } from "react-router-dom";
import { Icon } from "../components/ui";
import { tr } from "@/contexts/I18nContext";

// Task B: canonical safety warning shown on detail / chat / posting
// surfaces. Wording mirrors backend/safety_copy.py NOTICE (legal
// position: intermediary only, never transfer deposit/money to a
// stranger, pay only at a public meeting).
export const SAFETY_NOTICE_AR =
    "تنبيه سلامة: لا تحوّل عربوناً أو أي مبلغ لشخص لا تعرفه أبداً، وادفع فقط عند المقابلة في مكان عام بعد معاينة السلعة. المنصة وسيط لربط الطرفين فقط، وليست طرفاً في البيع ولا تستلم أو تحتفظ بأموال الصفقات ولا تتحمّل مسؤولية الصفقات بين المستخدمين."; // i18n-data: t()/tr() key or canonical copy

export default function SafetyNotice({ compact = false, testId = "safety-notice" }) {
    return (
        <div
            role="note"
            data-testid={testId}
            className={`rounded-2xl border border-[var(--warning)]/40 bg-[var(--warning)]/10 text-[var(--text)] ${compact ? "p-2.5" : "p-3"}`}
        >
            <div className="flex items-start gap-2">
                <Icon name="shieldAlert" aria-hidden="true" className="w-4 h-4 text-[var(--warning)] shrink-0 mt-0.5" />
                <p className="text-xs font-arabic-body leading-relaxed flex-1">
                    {tr(SAFETY_NOTICE_AR)}{" "}
                    <Link
                        to="/safety"
                        data-testid={`${testId}-centre-link`}
                        className="font-arabic font-bold text-[var(--primary-text)] underline underline-offset-2 inline-flex items-center min-h-12 px-1 -my-3 align-middle"
                    >
                        {tr("مركز السلامة")}
                    </Link>
                </p>
            </div>
        </div>
    );
}
